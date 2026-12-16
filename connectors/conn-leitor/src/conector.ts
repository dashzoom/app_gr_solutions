import { StatusConector, silencioso, type Barramento, type Registro } from '@envase/conector';
import { topicos, uuidv7, type EstacaoRef, type Mensagem } from '@envase/shared';
import type { AbrirFonte, Fonte } from './fonte.js';

export interface OpcoesConector {
  estacao: EstacaoRef;
  versao: string;
  /** Espera entre tentativas de abrir o leitor (desconectado, sem permissão...). */
  reabrirMs?: number;
  /** O mesmo código de novo dentro desta janela é ignorado (leitor em modo contínuo). */
  repetidoMs?: number;
  log?: Registro;
  agora?: () => number;
}

/**
 * conn-leitor: cada código lido vira leitor/leitura com tipo "desconhecido"; quem sabe
 * se é crachá, OP, produto ou embalagem é o core, pelo cadastro. Status ok enquanto o
 * leitor está aberto; sem_resposta quando some (desplugado), e tenta abrir de novo.
 */
export class ConectorLeitor {
  private readonly o: Required<OpcoesConector>;
  private readonly status: StatusConector;
  private fonte: Fonte | null = null;
  private timer: NodeJS.Timeout | null = null;
  private rodando = false;
  private ultimo = { codigo: '', em: 0 };

  constructor(
    private readonly abrir: AbrirFonte,
    private readonly mqtt: Barramento,
    opcoes: OpcoesConector,
  ) {
    this.o = { reabrirMs: 2000, repetidoMs: 1000, log: silencioso, agora: Date.now, ...opcoes };
    this.status = new StatusConector({
      mqtt,
      topico: topicos.status(this.o.estacao, 'leitor'),
      versao: this.o.versao,
      nome: 'Leitor',
      falhasParaSemResposta: 1,
      log: this.o.log,
      agora: this.o.agora,
    });
  }

  publicarStatus(): Promise<void> {
    return this.status.publicar();
  }

  async iniciar(): Promise<void> {
    this.rodando = true;
    await this.tentar();
  }

  async parar(): Promise<void> {
    this.rodando = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.fonte?.fechar();
    this.fonte = null;
  }

  private async tentar(): Promise<void> {
    if (!this.rodando) return;
    try {
      this.fonte = await this.abrir({
        aoLer: (c) =>
          void this.lido(c).catch((e: Error) => this.o.log.erro(`publicar: ${e.message}`)),
        aoFechar: (e) => void this.caiu(e),
      });
      await this.status.ok();
    } catch (e) {
      await this.caiu(e);
    }
  }

  private async caiu(e: unknown): Promise<void> {
    this.fonte = null;
    await this.status.falhou(e).catch(() => undefined);
    if (this.rodando && !this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.tentar();
      }, this.o.reabrirMs);
    }
  }

  async lido(codigo: string): Promise<void> {
    const agora = this.o.agora();
    if (codigo === this.ultimo.codigo && agora - this.ultimo.em < this.o.repetidoMs) return;
    this.ultimo = { codigo, em: agora };
    this.o.log.info(`lido: ${codigo}`);
    const m: Mensagem<'leitorLeitura'> = {
      ts: agora,
      msg_id: uuidv7(),
      valor: codigo,
      tipo: 'desconhecido',
      origem: 'leitor',
    };
    await this.mqtt.publicar(topicos.leitorLeitura(this.o.estacao), m, { qos: 1 });
  }
}
