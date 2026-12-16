import {
  ErroModbus,
  analisarResposta,
  pedidoGravacao,
  pedidoLeitura,
  registrosDaResposta,
  type Pedido,
} from './rtu.js';

/** A serial (ou um par em memória nos testes). */
export interface Linha {
  enviar(dados: Buffer): Promise<void>;
  aoReceber(fn: (dados: Buffer) => void): void;
}

export interface OpcoesMestre {
  /** Espera máxima pela resposta completa. */
  timeoutMs?: number;
  /**
   * Silêncio entre uma transação e a próxima (o byte que sobra chega nesse tempo).
   * Sem ele o DA-300 perde o pedido seguinte e a leitura dobra de tempo (medido).
   */
  intervaloMs?: number;
}

const esperar = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Mestre Modbus RTU: uma transação por vez, na ordem de chegada. Antes de cada
 * pedido descarta o que estiver no buffer (lixo de respostas anteriores).
 */
export class MestreRtu {
  private recebido = Buffer.alloc(0);
  private aguardando: (() => void) | null = null;
  private fila: Promise<unknown> = Promise.resolve();
  private readonly timeoutMs: number;
  private readonly intervaloMs: number;

  constructor(
    private readonly linha: Linha,
    opcoes: OpcoesMestre = {},
  ) {
    this.timeoutMs = opcoes.timeoutMs ?? 500;
    this.intervaloMs = opcoes.intervaloMs ?? 15;
    linha.aoReceber((dados) => {
      this.recebido = Buffer.concat([this.recebido, dados]);
      this.aguardando?.();
    });
  }

  lerRegistros(id: number, inicio: number, quantidade: number): Promise<number[]> {
    return this.enfileirar(pedidoLeitura(id, inicio, quantidade)).then(registrosDaResposta);
  }

  async gravarRegistros(id: number, inicio: number, registros: readonly number[]): Promise<void> {
    await this.enfileirar(pedidoGravacao(id, inicio, registros));
  }

  private enfileirar(pedido: Pedido): Promise<Buffer> {
    const t = this.fila.then(() => this.transacao(pedido));
    this.fila = t.catch(() => undefined);
    return t;
  }

  private async transacao(pedido: Pedido): Promise<Buffer> {
    this.recebido = Buffer.alloc(0);
    try {
      await this.linha.enviar(pedido.quadro);
      const limite = Date.now() + this.timeoutMs;
      for (;;) {
        const a = analisarResposta(pedido, this.recebido);
        if (a.estado === 'ok') return Buffer.from(a.quadro);
        if (a.estado === 'erro') throw a.erro;
        const resta = limite - Date.now();
        if (resta <= 0) throw new ErroModbus('sem resposta (timeout)');
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, resta);
          this.aguardando = () => {
            clearTimeout(t);
            resolve();
          };
        });
        this.aguardando = null;
      }
    } finally {
      this.aguardando = null;
      await esperar(this.intervaloMs);
    }
  }
}
