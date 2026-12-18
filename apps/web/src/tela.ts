// Estado vivo da tela de uma estação: o que chega pelo MQTT (estado do core, status dos
// conectores) e pelo banco (nome da estação, envases do dia). Avisa a cada mudança.
import type { Barramento, Registro } from '@envase/conector';
import { CONECTORES, mensagens, topicos, type EstacaoRef } from '@envase/shared';
import {
  montarPainel,
  type Entrada,
  type Hoje,
  type InfoEstacao,
  type Painel,
  type Registro as RegistroEnvase,
} from './painel.js';

/** Campos que têm lista para escolher na tela. */
export type CampoLista = 'op' | 'produto' | 'embalagem';
export const CAMPOS_LISTA: readonly CampoLista[] = ['op', 'produto', 'embalagem'];

export interface Opcao {
  codigo: string;
  descricao: string;
  /** Válvula, peso da embalagem, data prevista da OP... */
  detalhe: string;
  /** Só nas OPs: as colunas da tabela. */
  op?: InfoOp;
}

/** Uma OP disponível para a estação, como vem do ERP, e o que já foi feito aqui. */
export interface InfoOp {
  lote: string | null;
  /** Data prevista, ISO. */
  data_prevista: string | null;
  quantidade: number;
  embalagem: string | null;
  envases_previstos: number | null;
  kg_previsto: number | null;
  envases_feitos: number;
}

/** Um envase registrado, para as consultas. */
export interface EnvaseConsulta {
  id: string;
  inicio: string;
  op_codigo: string;
  op_manual: boolean;
  produto: string;
  embalagem: string;
  peso_envasado: number;
  tempo_envase: number | null;
  fora_tolerancia: 'alto' | 'baixo' | null;
  operador: string | null;
}

export type FiltroEnvases = 'op' | 'hoje' | 'semana';

/** Uma OP na consulta: da integração (liberada, em andamento, completa, concluída) ou manual. */
export interface OpConsulta {
  codigo: string;
  descricao: string;
  manual: boolean;
  lote: string | null;
  data_prevista: string | null;
  data_conclusao: string | null;
  quantidade: number | null;
  embalagem: string | null;
  envases_previstos: number | null;
  kg_previsto: number | null;
  envases_feitos: number;
  kg_feitos: number;
  primeiro_envase: string | null;
  ultimo_envase: string | null;
}

/** A OP em andamento, como vem do core. */
export interface OpAtual {
  codigo: string;
  manual: boolean;
  /** O produto acabado já lido (OP manual: a estrutura dele diz a embalagem). */
  acabado?: string | null;
}

export interface DadosEstacao {
  /** Nome da estação e da unidade; null se o cadastro ainda não chegou pelo sync. */
  info(): Promise<(InfoEstacao & { estacaoId: string }) | null>;
  hoje(estacaoId: string): Promise<Hoje>;
  /** O que o operador pode escolher num campo, conforme a OP em andamento. */
  opcoes(estacaoId: string, campo: CampoLista, op: OpAtual | null): Promise<Opcao[]>;
  /** Envases da OP nesta estação, do mais novo ao mais antigo. */
  registros(estacaoId: string, opCodigo: string): Promise<RegistroEnvase[]>;
  /** Consulta de envases desta estação. */
  envases(
    estacaoId: string,
    filtro: FiltroEnvases,
    opCodigo: string | null,
  ): Promise<EnvaseConsulta[]>;
  /**
   * OPs da estação no período [de, ate): as da integração com data prevista no período ou com
   * envases aqui no período, e as manuais com envases no período.
   */
  ops(estacaoId: string, de: Date, ate: Date): Promise<OpConsulta[]>;
}

export interface OpcoesTela {
  estacao: EstacaoRef;
  versao: string;
  log: Registro;
  /** Endereço da tela de gerenciamento; vazio enquanto não existe. */
  gerenciamento?: string;
  /** Endereço do agente de host; vazio se não houver. */
  agente?: string;
}

export class TelaEstacao {
  private entrada: Entrada;
  private estacaoId: string | null = null;
  private ouvintes = new Set<(p: Painel) => void>();
  /** Último envase e OP já vistos: mudou um dos dois, relê o banco. */
  private ultimoEnvase = '[null,null]';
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
      registros: [],
      gerenciamento: o.gerenciamento || null,
      agente: o.agente || null,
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
      // Envase novo ou outra OP: totais do dia e registros da OP saem do banco de novo.
      const envase = JSON.stringify([m.estado.ultimo_envase, m.estado.op?.codigo]);
      if (envase !== this.ultimoEnvase) {
        this.ultimoEnvase = envase;
        void this.atualizarHoje();
      }
      this.avisar();
    });
    // A Central do CLP desta estação, do cadastro (retido pelo core).
    await this.mqtt.assinar(topicos.clpConfig(e), (p) => {
      const m = this.ler(p, mensagens.clpConfig, 'clp/config');
      if (!m) return;
      this.entrada = { ...this.entrada, clp: m.clp };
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
      const op = this.entrada.estado?.op?.codigo;
      const [hoje, registros] = await Promise.all([
        this.dados.hoje(this.estacaoId),
        op ? this.dados.registros(this.estacaoId, op) : Promise.resolve([]),
      ]);
      this.entrada = { ...this.entrada, hoje, registros };
      this.avisar();
    } catch (e) {
      this.o.log.erro(`envases do dia: ${(e as Error).message}`);
    }
  }

  /** Consulta de envases: de uma OP (a em andamento, se não vier o código), do dia ou da semana. */
  async envases(filtro: FiltroEnvases, opCodigo?: string): Promise<EnvaseConsulta[]> {
    if (!this.estacaoId) return [];
    const op = opCodigo ?? this.entrada.estado?.op?.codigo ?? null;
    if (filtro === 'op' && !op) return [];
    return this.dados.envases(this.estacaoId, filtro, op);
  }

  /** Consulta de OPs da estação no período. */
  async ops(de: Date, ate: Date): Promise<OpConsulta[]> {
    if (!this.estacaoId) return [];
    return this.dados.ops(this.estacaoId, de, ate);
  }

  /** Lista de um campo agora (vazia se o cadastro da estação ainda não chegou). */
  async opcoes(campo: CampoLista): Promise<Opcao[]> {
    if (!this.estacaoId) return [];
    const e = this.entrada.estado;
    const op = e?.op
      ? { codigo: e.op.codigo, manual: e.op_manual, acabado: e.produto?.codigo ?? null }
      : null;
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
