import { casaTopico, type Barramento, type Requisitante, type Respondedor } from '@envase/conector';

interface Props {
  responseTopic?: string;
  correlationData?: string;
}

/** Broker MQTT em memória, com curingas e requisição/resposta, para testes. */
export class BrokerMemoria {
  readonly clientes: ClienteMemoria[] = [];
  /** Devolve true para descartar a mensagem (simula perda). */
  descartar: (topico: string) => boolean = () => false;
  readonly entregues: string[] = [];

  cliente(): ClienteMemoria {
    const c = new ClienteMemoria(this);
    this.clientes.push(c);
    return c;
  }

  entregar(topico: string, payload: string, props: Props = {}): void {
    if (this.descartar(topico)) return;
    this.entregues.push(topico);
    setImmediate(() => this.clientes.forEach((c) => c.receber(topico, payload, props)));
  }
}

export class ClienteMemoria implements Barramento, Requisitante, Respondedor {
  private readonly subs = new Map<
    string,
    (payload: string, topico: string, props: Props) => void
  >();
  private readonly pendentes = new Map<string, { topico: string; fn: (r: unknown) => void }>();
  private seq = 0;

  constructor(private readonly broker: BrokerMemoria) {}

  async publicar(topico: string, payload: unknown): Promise<void> {
    this.broker.entregar(topico, JSON.stringify(payload));
  }

  async assinar(filtro: string, fn: (p: Buffer) => void): Promise<void> {
    this.subs.set(filtro, (p) => fn(Buffer.from(p)));
  }

  async atender(
    filtro: string,
    fn: (topico: string, pedido: unknown, topicoResposta: string) => Promise<unknown>,
  ) {
    this.subs.set(filtro, (p, topico, props) => {
      if (!props.responseTopic) return;
      void fn(topico, JSON.parse(p), props.responseTopic)
        .then((r) =>
          this.broker.entregar(props.responseTopic!, JSON.stringify(r), {
            correlationData: props.correlationData,
          }),
        )
        .catch(() => undefined); // recusado: sem resposta, como no broker real
    });
  }

  requisitar(
    topico: string,
    payload: unknown,
    o: { topicoResposta: string; timeoutMs: number },
  ): Promise<unknown> {
    const corr = `${Math.random()}-${++this.seq}`;
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.pendentes.delete(corr);
        resolve('sem_resposta');
      }, o.timeoutMs);
      this.pendentes.set(corr, {
        topico: o.topicoResposta,
        fn: (r) => {
          clearTimeout(t);
          resolve(r);
        },
      });
      this.broker.entregar(topico, JSON.stringify(payload), {
        responseTopic: o.topicoResposta,
        correlationData: corr,
      });
    });
  }

  receber(topico: string, payload: string, props: Props): void {
    const espera = props.correlationData ? this.pendentes.get(props.correlationData) : undefined;
    if (espera && espera.topico === topico) {
      this.pendentes.delete(props.correlationData!);
      espera.fn(JSON.parse(payload));
      return;
    }
    for (const [filtro, fn] of this.subs)
      if (casaTopico(filtro, topico)) fn(payload, topico, props);
  }
}
