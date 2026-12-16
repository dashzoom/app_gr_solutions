// Estado vivo da tela de uma estação: o que chega pelo MQTT (estado do core, status dos
// conectores) e pelo banco (nome da estação, envases do dia). Avisa a cada mudança.
import type { Barramento, Registro } from '@envase/conector';
import { CONECTORES, mensagens, topicos, type EstacaoRef } from '@envase/shared';
import { montarPainel, type Entrada, type Hoje, type InfoEstacao, type Painel } from './painel.js';

/** Campos que têm lista para escolher na tela. */
export type CampoLista = 'op' | 'produto' | 'embalagem';
export const CAMPOS_LISTA: readonly CampoLista[] = ['op', 'produto', 'embalagem'];

export interface Opcao {
  codigo: string;
  descricao: string;
  /** Válvula, peso da embalagem, data prevista da OP... */
  detalhe: string;
}

/** A OP em andamento, como vem do core. */
export interface OpAtual {
  codigo: string;
  manual: boolean;
}

export interface DadosEstacao {
  /** Nome da estação e da unidade; null se o cadastro ainda não chegou pelo sync. */
  info(): Promise<(InfoEstacao & { estacaoId: string }) | null>;
  hoje(estacaoId: string): Promise<Hoje>;
  /** O que o operador pode escolher num campo, conforme a OP em andamento. */
  opcoes(estacaoId: string, campo: CampoLista, op: OpAtual | null): Promise<Opcao[]>;
}

export interface OpcoesTela {
  estacao: EstacaoRef;
  versao: string;
  log: Registro;
}

export class TelaEstacao {
  private entrada: Entrada;
  private estacaoId: string | null = null;
  private ouvintes = new Set<(p: Painel) => void>();
  private ultimoEnvase = 'null';
  private buscando = false;

  constructor(
    private readonly mqtt: Barramento,
    private readonly dados: DadosEstacao,
    private readonly o: OpcoesTela,
  ) {
    this.entrada = {
      versao: o.versao,
      estacao: { codigo: o.estacao.estacao, nome: o.estacao.estacao, unidade: o.estacao.unidade },
      estado: null,
      status: {},
      hoje: null,
    };
  }

  async iniciar(): Promise<void> {
    const e = this.o.estacao;
    await this.mqtt.assinar(topicos.coreEstado(e), (p) => {
      const m = this.ler(p, mensagens.coreEstado, 'core/estado');
      if (!m) return;
      this.entrada = { ...this.entrada, estado: m.estado };
      // O core só publica depois de achar a estação no banco: o cadastro já chegou.
      if (!this.estacaoId) void this.atualizarCadastro();
      const envase = JSON.stringify(m.estado.ultimo_envase);
      if (envase !== this.ultimoEnvase) {
        this.ultimoEnvase = envase;
        void this.atualizarHoje();
      }
      this.avisar();
    });
    for (const c of CONECTORES) {
      await this.mqtt.assinar(topicos.status(e, c), (p) => {
        const m = this.ler(p, mensagens.status, `${c}/status`);
        if (!m) return;
        this.entrada = { ...this.entrada, status: { ...this.entrada.status, [c]: m } };
        this.avisar();
      });
    }
    await this.atualizarCadastro();
  }

  /** Busca de novo o nome e os totais do dia (o cadastro pode chegar depois; o dia vira). */
  async atualizarCadastro(): Promise<void> {
    if (this.buscando) return;
    this.buscando = true;
    try {
      const info = await this.dados.info();
      if (info) {
        const { estacaoId, ...resto } = info;
        this.estacaoId = estacaoId;
        this.entrada = { ...this.entrada, estacao: resto };
      }
    } catch (e) {
      this.o.log.erro(`cadastro da estação: ${(e as Error).message}`);
    } finally {
      this.buscando = false;
    }
    await this.atualizarHoje();
  }

  private async atualizarHoje(): Promise<void> {
    if (!this.estacaoId) return;
    try {
      this.entrada = { ...this.entrada, hoje: await this.dados.hoje(this.estacaoId) };
      this.avisar();
    } catch (e) {
      this.o.log.erro(`envases do dia: ${(e as Error).message}`);
    }
  }

  /** Lista de um campo agora (vazia se o cadastro da estação ainda não chegou). */
  async opcoes(campo: CampoLista): Promise<Opcao[]> {
    if (!this.estacaoId) return [];
    const e = this.entrada.estado;
    const op = e?.op ? { codigo: e.op.codigo, manual: e.op_manual } : null;
    return this.dados.opcoes(this.estacaoId, campo, op);
  }

  painel(): Painel {
    return montarPainel(this.entrada);
  }

  ouvir(fn: (p: Painel) => void): () => void {
    this.ouvintes.add(fn);
    return () => this.ouvintes.delete(fn);
  }

  private avisar(): void {
    const p = this.painel();
    for (const fn of this.ouvintes) fn(p);
  }

  private ler<T>(
    payload: Buffer,
    esquema: { safeParse(v: unknown): { success: true; data: T } | { success: false } },
    nome: string,
  ): T | null {
    try {
      const r = esquema.safeParse(JSON.parse(payload.toString('utf8')));
      if (r.success) return r.data;
    } catch {
      // cai no log abaixo
    }
    this.o.log.erro(`${nome}: mensagem inválida`);
    return null;
  }
}
