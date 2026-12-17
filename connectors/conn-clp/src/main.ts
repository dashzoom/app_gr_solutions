#!/usr/bin/env node
// conn-clp: Central[n] da DB3 (S7 PUT/GET) ↔ MQTT. Configuração por variáveis de ambiente (ver config.ts).
import { hostname } from 'node:os';
import { conectarMqtt, encerrarAoSinal, lerVersao, logConsole as log } from '@envase/conector';
import { topicos } from '@envase/shared';
import { ClpS7 } from './clp.js';
import { ConectorClp } from './conector.js';
import { lerConfig } from './config.js';
import { ClienteS7 } from './s7/cliente.js';

const versao = lerVersao(import.meta.url);

async function main(): Promise<void> {
  const cfg = lerConfig();
  const estacao = { unidade: cfg.UNIDADE, estacao: cfg.ESTACAO };
  const cliente = new ClienteS7({
    host: cfg.CLP_HOST,
    porta: cfg.CLP_PORTA,
    rack: cfg.CLP_RACK,
    slot: cfg.CLP_SLOT,
    timeoutMs: cfg.CLP_TIMEOUT_MS,
  });
  const mqtt = conectarMqtt({
    url: cfg.MQTT_URL,
    usuario: cfg.MQTT_USUARIO,
    senha: cfg.MQTT_SENHA,
    clientId: `conn-clp-${cfg.UNIDADE}-${cfg.ESTACAO}-${hostname()}`,
    topicoStatus: topicos.status(estacao, 'clp'),
    versao,
  });
  const conector = new ConectorClp(new ClpS7(cliente), mqtt, {
    estacao,
    central: cfg.CENTRAL,
    versao,
    cicloMs: cfg.CICLO_MS,
    heartbeatMs: cfg.HEARTBEAT_MS,
    lifebitTimeoutMs: cfg.LIFEBIT_TIMEOUT_MS,
    comandoValidadeMs: cfg.COMANDO_VALIDADE_MS,
    balancaValidadeMs: cfg.BALANCA_VALIDADE_MS,
    log,
  });

  mqtt.cliente.on('connect', () => {
    log.info(`MQTT conectado em ${cfg.MQTT_URL}`);
    conector.publicarStatus().catch((e: Error) => log.erro(`status: ${e.message}`));
  });
  mqtt.cliente.on('error', (e) => log.erro(`MQTT: ${e.message}`));

  log.info(
    `conn-clp ${versao}: ${cfg.CLP_HOST}:${cfg.CLP_PORTA} rack ${cfg.CLP_RACK} slot ${cfg.CLP_SLOT}, Central[${cfg.CENTRAL}]`,
  );
  await conector.iniciar();

  encerrarAoSinal(async () => {
    await conector.parar();
    await mqtt.encerrar().catch(() => undefined);
    await cliente.fechar();
  }, log);
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
