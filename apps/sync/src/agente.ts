// Os papéis do sync-agent. Estação: Subida (outbox → unidade) e DescidaFilho (puxa da
// unidade). Unidade: RecepcaoFilhos (aplica o que as estações sobem) e DescidaPai
// (responde aos pedidos de descida e avisa quando há novidade).
import {
  silencioso,
  type Barramento,
  type Registro,
  type Requisitante,
  type Respondedor,
} from '@envase/conector';
import { mensagens, topicos, uuidv7 } from '@envase/shared';
import type pg from 'pg';
import {
  aplicar,
  avancarCursor,
  cursorDoPai,
  destinoDoNo,
  itensDescida,
  marcarSubidos,
  pendentesSubida,
  ultimoSeqDescida,
} from './banco.js';

type Banco = Pick<pg.Pool, 'query' | 'connect'>;
const envelope = () => ({ ts: Date.now(), msg_id: uuidv7() });

function lerJson(payload: Buffer): unknown {
  try {
    return JSON.parse(payload.toString('utf8'));
  } catch {
    return undefined;
  }
}

/** Fila de uma tarefa por vez (os lotes de um nó são aplicados em ordem). */
class Fila {
  private ultima: Promise<unknown> = Promise.resolve();
  rodar<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.ultima.then(fn, fn);
    this.ultima = r.catch(() => undefined);
    return r;
  }
}

export interface OpcoesSubida {
  lote?: number;
  /** Sem confirmação nesse tempo, reenvia o lote. */
  ackTimeoutMs?: number;
  /** Período de verificação do outbox. */
  intervaloMs?: number;
  log?: Registro;
  agora?: () => number;
}

/** Envia o outbox ao pai, um lote por vez, e marca o que o pai confirmou. */
export class Subida {
  private readonly o: Required<OpcoesSubida>;
  private emVoo: { ate: number; desde: number } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly fila = new Fila();

  constructor(
    private readonly db: Banco,
    private readonly mqtt: Barramento,
    private readonly noId: string,
    opcoes: OpcoesSubida = {},
  ) {
    this.o = {
      lote: 100,
      ackTimeoutMs: 5000,
      intervaloMs: 1000,
      log: silencioso,
      agora: Date.now,
      ...opcoes,
    };
  }

  async iniciar(): Promise<void> {
    await this.mqtt.assinar(topicos.syncAck(this.noId), (p) => {
      const r = mensagens.syncAck.safeParse(lerJson(p));
      if (r.success) void this.aoConfirmar(r.data.ultimo_seq);
    });
    this.timer = setInterval(() => void this.verificar(), this.o.intervaloMs);
    void this.verificar();
  }

  parar(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Envia o próximo lote se não há um em voo (ou se o em voo expirou). */
  verificar(): Promise<void> {
    return this.fila.rodar(async () => {
      const e = this.emVoo;
      if (e && this.o.agora() - e.desde < this.o.ackTimeoutMs) return;
      if (e) this.o.log.erro(`sem confirmação do pai até o seq ${e.ate}: reenviando`);
      const itens = await pendentesSubida(this.db, this.o.lote);
      if (!itens.length) {
        this.emVoo = null;
        return;
      }
      const lote = mensagens.syncLote.parse({ ...envelope(), origem_no_id: this.noId, itens });
      await this.mqtt.publicar(topicos.syncUp(this.noId), lote, { qos: 1 });
      this.emVoo = { ate: itens.at(-1)!.seq, desde: this.o.agora() };
    });
  }

  aoConfirmar(ultimoSeq: number): Promise<void> {
    return this.fila
      .rodar(async () => {
        const n = await marcarSubidos(this.db, ultimoSeq);
        if (n) this.o.log.info(`subida: pai confirmou até o seq ${ultimoSeq} (${n} itens)`);
        this.emVoo = null;
      })
      .then(() => this.verificar());
  }
}

/** Unidade: aplica os lotes que as estações sobem e confirma com o cursor. */
export class RecepcaoFilhos {
  private readonly fila = new Fila();

  constructor(
    private readonly db: Banco,
    private readonly mqtt: Barramento,
    private readonly noId: string,
    private readonly log: Registro = silencioso,
  ) {}

  async iniciar(): Promise<void> {
    await this.mqtt.assinar('sync/up/+', (p) => {
      const r = mensagens.syncLote.safeParse(lerJson(p));
      if (!r.success) return this.log.erro(`lote inválido: ${r.error.message}`);
      void this.receber(r.data);
    });
  }

  receber(lote: { origem_no_id: string; itens: Parameters<typeof aplicar>[3] }): Promise<void> {
    return this.fila.rodar(async () => {
      try {
        const r = await aplicar(this.db, lote.origem_no_id, 'filho', lote.itens);
        if (r.aplicados)
          this.log.info(
            `recebido de ${lote.origem_no_id}: ${r.aplicados} itens até o seq ${r.cursor}`,
          );
        if (r.pendentes)
          this.log.erro(
            `recebido de ${lote.origem_no_id}: ${r.pendentes} item(ns) esperando outro registro (${r.erroPendente})`,
          );
        const ack = mensagens.syncAck.parse({
          ...envelope(),
          origem_no_id: this.noId,
          ultimo_seq: r.cursor,
        });
        await this.mqtt.publicar(topicos.syncAck(lote.origem_no_id), ack, { qos: 1 });
      } catch (e) {
        // Sem confirmação: o filho reenvia o lote depois do tempo limite.
        this.log.erro(`lote de ${lote.origem_no_id} não aplicado: ${(e as Error).message}`);
      }
    });
  }
}

export interface OpcoesDescidaPai {
  /** Período de verificação de itens novos para avisar os filhos. */
  avisoMs?: number;
  log?: Registro;
}

/** Unidade: responde aos pedidos de descida e avisa os filhos quando há novidade. */
export class DescidaPai {
  private ultimoAvisado = -1;
  /** Nós sem registro já avisados no log (uma vez cada). */
  private readonly semRegistro = new Set<string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: Banco,
    private readonly mqtt: Barramento & Respondedor,
    private readonly noId: string,
    private readonly unidade: string,
    private readonly o: OpcoesDescidaPai = {},
  ) {}

  async iniciar(): Promise<void> {
    await this.mqtt.atender(topicos.syncPull(this.unidade), (_t, pedido, resposta) =>
      this.responder(pedido, resposta),
    );
    this.timer = setInterval(() => void this.avisar(), this.o.avisoMs ?? 1000);
    await this.avisar();
  }

  parar(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * Responde ao pedido de descida de uma estação. A resposta só vai ao tópico do próprio nó
   * (a ACL do broker deixa cada estação ler só o seu): uma estação não pede pela outra.
   */
  async responder(pedido: unknown, topicoResposta?: string): Promise<unknown> {
    const p = mensagens.syncPullPedido.parse(pedido);
    if (topicoResposta !== undefined && topicoResposta !== topicos.syncResp(p.no_id)) {
      (this.o.log ?? silencioso).erro(
        `descida: pedido do nó ${p.no_id} com resposta em ${topicoResposta}: recusado`,
      );
      throw new Error('tópico de resposta não é o do nó');
    }
    const destino = (await destinoDoNo(this.db, p.no_id)) ?? 'desconhecido';
    if (destino === 'desconhecido' && !this.semRegistro.has(p.no_id)) {
      this.semRegistro.add(p.no_id);
      (this.o.log ?? silencioso).erro(
        `descida: nó ${p.no_id} sem estação registrada (envase-estacao-mqtt): desce sem usuários`,
      );
    }
    const { itens, ultimoSeq, ateSeq } = await itensDescida(
      this.db,
      p.desde_seq,
      p.limite,
      destino,
    );
    return mensagens.syncPullResposta.parse({
      ...envelope(),
      origem_no_id: this.noId,
      itens,
      ultimo_seq: ultimoSeq,
      ate_seq: ateSeq,
    });
  }

  async avisar(): Promise<void> {
    try {
      const seq = await ultimoSeqDescida(this.db);
      if (seq === this.ultimoAvisado) return;
      await this.mqtt.publicar(
        topicos.syncDown(this.unidade),
        { ...envelope(), ultimo_seq: seq },
        {
          qos: 0,
          retain: true,
        },
      );
      this.ultimoAvisado = seq;
    } catch (e) {
      (this.o.log ?? silencioso).erro(`aviso de descida: ${(e as Error).message}`);
    }
  }
}

export interface OpcoesDescidaFilho {
  lote?: number;
  timeoutMs?: number;
  /** Puxa também nesse período, mesmo sem aviso. */
  intervaloMs?: number;
  log?: Registro;
}

/** Estação: puxa da unidade o que veio depois do seu cursor e aplica. */
export class DescidaFilho {
  private readonly o: Required<OpcoesDescidaFilho>;
  private timer: NodeJS.Timeout | null = null;
  private readonly fila = new Fila();
  private puxando = false;

  constructor(
    private readonly db: Banco,
    private readonly mqtt: Barramento & Requisitante,
    private readonly noId: string,
    private readonly unidade: string,
    opcoes: OpcoesDescidaFilho = {},
  ) {
    this.o = { lote: 200, timeoutMs: 5000, intervaloMs: 10_000, log: silencioso, ...opcoes };
  }

  async iniciar(): Promise<void> {
    await this.mqtt.assinar(topicos.syncDown(this.unidade), (p) => {
      const r = mensagens.syncAviso.safeParse(lerJson(p));
      if (r.success) void this.puxar(r.data.ultimo_seq);
    });
    this.timer = setInterval(() => void this.puxar(), this.o.intervaloMs);
    void this.puxar();
  }

  parar(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Puxa até alcançar o pai. Com ateSeq (do aviso), não pede se já está em dia. */
  puxar(ateSeq?: number): Promise<void> {
    if (this.puxando) return Promise.resolve();
    return this.fila.rodar(async () => {
      this.puxando = true;
      try {
        for (;;) {
          const atual = await cursorDoPai(this.db);
          if (ateSeq !== undefined && atual.seq >= ateSeq) return;
          const pedido = mensagens.syncPullPedido.parse({
            ...envelope(),
            no_id: this.noId,
            desde_seq: atual.seq,
            limite: this.o.lote,
          });
          const r = await this.mqtt.requisitar(topicos.syncPull(this.unidade), pedido, {
            topicoResposta: topicos.syncResp(this.noId),
            timeoutMs: this.o.timeoutMs,
          });
          if (r === 'sem_resposta') return this.o.log.erro('descida: a unidade não respondeu');
          const resp = mensagens.syncPullResposta.parse(r);
          // ate_seq: até onde a unidade leu (o filtro de escopo pode ter tirado os últimos).
          const ate = resp.ate_seq ?? resp.itens.at(-1)?.seq ?? atual.seq;
          let cursor = atual.seq;
          if (resp.itens.length) {
            const a = await aplicar(this.db, resp.origem_no_id, 'pai', resp.itens);
            cursor = a.cursor;
            this.o.log.info(
              `descida: ${a.aplicados} itens aplicados até o seq ${a.cursor} de ${resp.ultimo_seq}`,
            );
            if (a.pendentes)
              this.o.log.erro(
                `descida: ${a.pendentes} item(ns) esperando outro registro (${a.erroPendente})`,
              );
          }
          if (ate > cursor) {
            await avancarCursor(this.db, resp.origem_no_id, ate);
            cursor = ate;
          }
          if (cursor >= resp.ultimo_seq || cursor <= atual.seq) return;
        }
      } catch (e) {
        this.o.log.erro(`descida: ${(e as Error).message}`);
      } finally {
        this.puxando = false;
      }
    });
  }
}
