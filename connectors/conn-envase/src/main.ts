#!/usr/bin/env node
// conn-envase: DA-300 (Modbus RTU) ↔ MQTT. Configuração por variáveis de ambiente (ver config.ts).
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { topicos } from '@envase/shared';
import { conectarMqtt } from './barramento-mqtt.js';
import { ConectorEnvase } from './conector.js';
import { lerConfig } from './config.js';
import { Da300 } from './da300.js';
import { abrirSerial } from './linha-serial.js';
import { MestreRtu } from './mestre.js';

const versao = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;

const log = {
  info: (m: string) => console.log(m),
  erro: (m: string) => console.error(m),
};

async function main(): Promise<void> {
  const cfg = lerConfig();
  const estacao = { unidade: cfg.UNIDADE, estacao: cfg.ESTACAO };
  const serial = await abrirSerial(cfg.DA300_PORTA, cfg.DA300_BAUD);
  const mestre = new MestreRtu(serial, { timeoutMs: cfg.DA300_TIMEOUT_MS });
  const mqtt = conectarMqtt({
    url: cfg.MQTT_URL,
    usuario: cfg.MQTT_USUARIO,
    senha: cfg.MQTT_SENHA,
    clientId: `conn-envase-${cfg.UNIDADE}-${cfg.ESTACAO}-${hostname()}`,
    topicoStatus: topicos.status(estacao, 'balanca'),
    versao,
  });
  const conector = new ConectorEnvase(new Da300(mestre, cfg.DA300_ID), mqtt, {
    estacao,
    versao,
    cicloMs: cfg.CICLO_MS,
    heartbeatMs: cfg.HEARTBEAT_MS,
    log,
  });

  mqtt.cliente.on('connect', () => {
    log.info(`MQTT conectado em ${cfg.MQTT_URL}`);
    conector.publicarStatus().catch((e: Error) => log.erro(`status: ${e.message}`));
  });
  mqtt.cliente.on('error', (e) => log.erro(`MQTT: ${e.message}`));

  log.info(`conn-envase ${versao}: ${cfg.DA300_PORTA} ${cfg.DA300_BAUD} id ${cfg.DA300_ID}`);
  await conector.iniciar();

  let saindo = false;
  const sair = async (sinal: string) => {
    if (saindo) return;
    saindo = true;
    log.info(`${sinal}: encerrando`);
    await conector.parar();
    await mqtt.encerrar().catch(() => undefined);
    await serial.fechar();
    process.exit(0);
  };
  process.on('SIGTERM', () => void sair('SIGTERM'));
  process.on('SIGINT', () => void sair('SIGINT'));
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
