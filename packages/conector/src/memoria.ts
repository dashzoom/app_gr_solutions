import type { Barramento } from './barramento.js';
import type { Requisitante } from './mqtt.js';

export interface Publicada {
  topico: string;
  payload: unknown;
  qos?: 0 | 1;
  retain?: boolean;
}

/** Barramento em memória, para testes e simuladores: guarda o publicado e entrega comandos. */
export class BarramentoMemoria implements Barramento, Requisitante {
  publicadas: Publicada[] = [];
  assinaturas = new Map<string, (p: Buffer) => void>();
  requisicoes: { topico: string; payload: unknown; topicoResposta: string }[] = [];
  /** Resposta das requisições (padrão: ninguém responde). */
  responder: (topico: string, payload: unknown) => unknown = () => 'sem_resposta';

  async requisitar(topico: string, payload: unknown, o: { topicoResposta: string }) {
    this.requisicoes.push({ topico, payload, topicoResposta: o.topicoResposta });
    return this.responder(topico, payload);
  }

  async publicar(topico: string, payload: unknown, o: { qos?: 0 | 1; retain?: boolean } = {}) {
    this.publicadas.push({ topico, payload, ...o });
  }

  async assinar(topico: string, fn: (p: Buffer) => void) {
    this.assinaturas.set(topico, fn);
  }

  /** Publicações cujo tópico termina em sufixo. */
  em(sufixo: string): Publicada[] {
    return this.publicadas.filter((p) => p.topico.endsWith(sufixo));
  }

  /** Entrega payload (objeto vira JSON) a quem assinou topico; false se ninguém assinou. */
  entregar(topico: string, payload: unknown): boolean {
    const fn = this.assinaturas.get(topico);
    if (!fn) return false;
    fn(Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload)));
    return true;
  }
}
