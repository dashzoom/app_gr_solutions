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

/** Conecta ao broker com LWT retido e devolve um Barramento. */
export function conectarMqtt(
  o: OpcoesMqtt,
): Barramento & { cliente: MqttClient; encerrar(): Promise<void> } {
  const offline: Mensagem<'status'> = { estado: 'offline', versao: o.versao };
  const cliente = mqtt.connect(o.url, {
    clientId: o.clientId,
    username: o.usuario,
    password: o.senha,
    clean: true,
    reconnectPeriod: 2000,
    will: {
      topic: o.topicoStatus,
      payload: Buffer.from(JSON.stringify(offline)),
      qos: 1,
      retain: true,
    },
  });
  const assinaturas = new Map<string, (p: Buffer) => void>();

  cliente.on('message', (topico, payload) => assinaturas.get(topico)?.(payload));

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
    async encerrar() {
      await cliente.publishAsync(o.topicoStatus, JSON.stringify({ ...offline, ts: Date.now() }), {
        qos: 1,
        retain: true,
      });
      await cliente.endAsync();
    },
  };
}
