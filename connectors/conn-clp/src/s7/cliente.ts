import { Socket } from 'node:net';
import {
  ErroS7,
  PDU_PADRAO,
  PORTA_S7,
  conferirConexaoAceita,
  lerRespostaEscrita,
  lerRespostaLeitura,
  lerRespostaSetup,
  maxEscrita,
  maxLeitura,
  pedidoConexao,
  pedidoEscrita,
  pedidoLeitura,
  pedidoSetup,
  separarQuadros,
  tsapsPara,
} from './protocolo.js';

export interface OpcoesClienteS7 {
  host: string;
  porta?: number;
  rack?: number;
  slot?: number;
  /** Tempo máximo de conexão e de cada transação. */
  timeoutMs?: number;
  /** PDU pedido na negociação; o CLP pode aceitar um menor. */
  pdu?: number;
}

/**
 * Cliente S7 (PUT/GET) mínimo: lê e grava bytes de DB não otimizada.
 * Uma transação por vez; falha de rede ou tempo esgotado fecha a conexão,
 * e a próxima chamada reconecta.
 */
export class ClienteS7 {
  private readonly o: Required<OpcoesClienteS7>;
  private socket: Socket | null = null;
  private conectando: Promise<void> | null = null;
  private buffer: Buffer = Buffer.alloc(0);
  private esperando: { resolver: (q: Buffer) => void; rejeitar: (e: Error) => void } | null = null;
  private fila: Promise<unknown> = Promise.resolve();
  private pduRef = 0;
  /** PDU negociado (válido depois de conectar). */
  pdu = 0;

  constructor(opcoes: OpcoesClienteS7) {
    this.o = { porta: PORTA_S7, rack: 0, slot: 1, timeoutMs: 1000, pdu: PDU_PADRAO, ...opcoes };
  }

  get conectado(): boolean {
    return this.socket !== null && this.conectando === null;
  }

  /** Lê tamanho bytes da DB a partir de inicio, em quantos pedidos o PDU exigir. */
  lerDb(db: number, inicio: number, tamanho: number): Promise<Buffer> {
    return this.emFila(async () => {
      await this.garantirConexao();
      const partes: Buffer[] = [];
      const max = maxLeitura(this.pdu);
      for (let feito = 0; feito < tamanho; feito += max) {
        const n = Math.min(max, tamanho - feito);
        const ref = this.proximaRef();
        const q = await this.transacao(
          pedidoLeitura(ref, { db, inicio: inicio + feito, tamanho: n }),
        );
        partes.push(lerRespostaLeitura(q, ref, n));
      }
      return Buffer.concat(partes);
    });
  }

  /** Grava dados na DB a partir de inicio. */
  gravarDb(db: number, inicio: number, dados: Uint8Array): Promise<void> {
    return this.emFila(async () => {
      await this.garantirConexao();
      const buf = Buffer.from(dados);
      const max = maxEscrita(this.pdu);
      for (let feito = 0; feito < buf.length; feito += max) {
        const parte = buf.subarray(feito, Math.min(buf.length, feito + max));
        const ref = this.proximaRef();
        lerRespostaEscrita(
          await this.transacao(pedidoEscrita(ref, db, inicio + feito, parte)),
          ref,
        );
      }
    });
  }

  async fechar(): Promise<void> {
    await this.fila.catch(() => undefined);
    this.derrubar(new ErroS7('conexão fechada'));
  }

  private emFila<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.fila.then(fn, fn);
    this.fila = r.catch(() => undefined);
    return r;
  }

  private proximaRef(): number {
    this.pduRef = (this.pduRef % 0xffff) + 1;
    return this.pduRef;
  }

  private garantirConexao(): Promise<void> {
    if (this.socket && !this.conectando) return Promise.resolve();
    this.conectando ??= this.conectar().finally(() => (this.conectando = null));
    return this.conectando;
  }

  private async conectar(): Promise<void> {
    const s = new Socket();
    s.setNoDelay(true);
    this.socket = s;
    this.buffer = Buffer.alloc(0);
    s.on('data', (d) => this.aoReceber(d));
    s.on('error', (e) => this.derrubar(new ErroS7(`rede: ${e.message}`)));
    s.on('close', () => this.derrubar(new ErroS7('conexão encerrada pelo CLP')));
    try {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(
          () => reject(new ErroS7(`sem conexão com ${this.o.host}:${this.o.porta}`)),
          this.o.timeoutMs,
        );
        s.once('error', (e) => {
          clearTimeout(t);
          reject(new ErroS7(`conexão com ${this.o.host}:${this.o.porta}: ${e.message}`));
        });
        s.connect(this.o.porta, this.o.host, () => {
          clearTimeout(t);
          resolve();
        });
      });
      conferirConexaoAceita(
        await this.transacao(pedidoConexao(tsapsPara(this.o.rack, this.o.slot))),
      );
      const ref = this.proximaRef();
      const pdu = lerRespostaSetup(await this.transacao(pedidoSetup(ref, this.o.pdu)), ref);
      if (pdu < 240) throw new ErroS7(`PDU negociado muito pequeno: ${pdu}`);
      this.pdu = pdu;
    } catch (e) {
      this.derrubar(e as Error);
      throw e;
    }
  }

  private transacao(pedido: Buffer): Promise<Buffer> {
    const s = this.socket;
    if (!s) return Promise.reject(new ErroS7('sem conexão'));
    return new Promise<Buffer>((resolve, reject) => {
      const t = setTimeout(() => {
        const e = new ErroS7(`o CLP não respondeu em ${this.o.timeoutMs} ms`);
        this.derrubar(e);
      }, this.o.timeoutMs);
      this.esperando = {
        resolver: (q) => {
          clearTimeout(t);
          resolve(q);
        },
        rejeitar: (e) => {
          clearTimeout(t);
          reject(e);
        },
      };
      s.write(pedido);
    });
  }

  private aoReceber(d: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, d]);
    let quadros: Buffer[];
    try {
      ({ quadros, resto: this.buffer } = separarQuadros(this.buffer));
    } catch (e) {
      this.derrubar(e as Error);
      return;
    }
    for (const q of quadros) {
      const w = this.esperando;
      this.esperando = null;
      if (w) w.resolver(q);
      // quadro sem pedido pendente: ignorado
    }
  }

  /** Fecha o socket e falha a transação pendente; a próxima chamada reconecta. */
  private derrubar(motivo: Error): void {
    const w = this.esperando;
    this.esperando = null;
    const s = this.socket;
    this.socket = null;
    this.pdu = 0;
    if (s) {
      s.removeAllListeners();
      s.on('error', () => undefined);
      s.destroy();
    }
    w?.rejeitar(motivo);
  }
}
