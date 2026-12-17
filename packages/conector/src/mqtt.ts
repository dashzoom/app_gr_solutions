import { randomUUID } from 'node:crypto';
import mqtt, { type MqttClient } from 'mqtt';
import type { Mensagem } from '@envase/shared';
import type { Barramento } from './barramento.js';

export interface OpcoesMqtt {
  url: string;
  usuario?: string;
  senha?: string;
  clientId: string;
  /** Tópico de status: recebe o LWT offline e o online ao conectar. */
  topicoStatus: string;
  versao: string;
}

/** Requisição MQTT 5 (response topic + correlation data) com tempo limite. */
export interface Requisitante {
  /** A resposta (JSON) ou 'sem_resposta' se não vier em timeoutMs. */
  requisitar(
    topico: string,
    payload: unknown,
    o: { topicoResposta: string; timeoutMs: number },
  ): Promise<unknown>;
}

/** Atende requisições MQTT 5: a resposta vai ao response topic, com a mesma correlation data. */
export interface Respondedor {
  /** topico aceita + e #; fn recebe o tópico real, o JSON do pedido e o tópico da resposta. */
  atender(
    topico: string,
    fn: (topico: string, pedido: unknown, topicoResposta: string) => Promise<unknown>,
  ): Promise<void>;
}

export type ConexaoMqtt = Barramento &
  Requisitante &
  Respondedor & { cliente: MqttClient; encerrar(): Promise<void> };

/** O tópico casa com o filtro (com + e #)? */
export function casaTopico(filtro: string, topico: string): boolean {
  const f = filtro.split('/');
  const t = topico.split('/');
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') return true;
    if (i >= t.length || (f[i] !== '+' && f[i] !== t[i])) return false;
  }
  return f.length === t.length;
}

/** Conecta ao broker (MQTT 5) com LWT retido. */
export function conectarMqtt(o: OpcoesMqtt): ConexaoMqtt {
  const offline: Mensagem<'status'> = { estado: 'offline', versao: o.versao };
  const cliente = mqtt.connect(o.url, {
    clientId: o.clientId,
    username: o.usuario,
    password: o.senha,
    protocolVersion: 5,
    clean: true,
    reconnectPeriod: 2000,
    will: {
      topic: o.topicoStatus,
      payload: Buffer.from(JSON.stringify(offline)),
      qos: 1,
      retain: true,
    },
  });
  const assinaturas = new Map<
    string,
    (
      p: Buffer,
      topico: string,
      pacote: { properties?: { responseTopic?: string; correlationData?: Buffer } },
    ) => void
  >();
  const pendentes = new Map<string, (resposta: unknown) => void>();
  const respostasAssinadas = new Set<string>();

  cliente.on('message', (topico, payload, pacote) => {
    // Resposta: só no tópico de resposta (o próprio pedido pode voltar por outra assinatura).
    const correlacao = respostasAssinadas.has(topico)
      ? pacote.properties?.correlationData?.toString('utf8')
      : undefined;
    const esperando = correlacao ? pendentes.get(correlacao) : undefined;
    if (esperando) {
      pendentes.delete(correlacao!);
      try {
        esperando(JSON.parse(payload.toString('utf8')));
      } catch {
        esperando('sem_resposta');
      }
      return;
    }
    for (const [filtro, fn] of assinaturas)
      if (casaTopico(filtro, topico)) fn(payload, topico, pacote);
  });

  return {
    cliente,
    async publicar(topico, payload, opcoes = {}) {
      await cliente.publishAsync(topico, JSON.stringify(payload), {
        qos: opcoes.qos ?? 0,
        retain: opcoes.retain ?? false,
      });
    },
    async assinar(topico, fn) {
      assinaturas.set(topico, fn);
      await cliente.subscribeAsync(topico, { qos: 1 });
    },
    async atender(filtro, fn) {
      assinaturas.set(filtro, (payload, topico, pacote) => {
        const destino = pacote.properties?.responseTopic;
        const correlacao = pacote.properties?.correlationData;
        if (!destino) return;
        let pedido: unknown;
        try {
          pedido = JSON.parse(payload.toString('utf8'));
        } catch {
          return;
        }
        fn(topico, pedido, destino)
          .then((resposta) =>
            cliente.publishAsync(destino, JSON.stringify(resposta), {
              qos: 1,
              properties: correlacao ? { correlationData: correlacao } : {},
            }),
          )
          .catch(() => undefined);
      });
      await cliente.subscribeAsync(filtro, { qos: 1 });
    },
    async requisitar(topico, payload, { topicoResposta, timeoutMs }) {
      if (!respostasAssinadas.has(topicoResposta)) {
        await cliente.subscribeAsync(topicoResposta, { qos: 1 });
        respostasAssinadas.add(topicoResposta);
      }
      const correlacao = randomUUID();
      return new Promise<unknown>((resolve) => {
        const t = setTimeout(() => {
          pendentes.delete(correlacao);
          resolve('sem_resposta');
        }, timeoutMs);
        pendentes.set(correlacao, (r) => {
          clearTimeout(t);
          resolve(r);
        });
        cliente
          .publishAsync(topico, JSON.stringify(payload), {
            qos: 1,
            properties: {
              responseTopic: topicoResposta,
              correlationData: Buffer.from(correlacao),
            },
          })
          .catch(() => undefined); // sem broker: o tempo limite responde
      });
    },
    async encerrar() {
      await cliente.publishAsync(o.topicoStatus, JSON.stringify({ ...offline, ts: Date.now() }), {
        qos: 1,
        retain: true,
      });
      await cliente.endAsync();
    },
  };
}
