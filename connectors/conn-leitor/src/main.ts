#!/usr/bin/env node
// conn-leitor: leitor de código USB → MQTT. Configuração por variáveis de ambiente (ver config.ts).
import { hostname } from 'node:os';
import { conectarMqtt, encerrarAoSinal, lerVersao, logConsole as log } from '@envase/conector';
import { topicos } from '@envase/shared';
import { ConectorLeitor } from './conector.js';
import { lerConfig } from './config.js';
import { fonteSerial, fonteTeclado } from './fonte.js';

const versao = lerVersao(import.meta.url);

async function main(): Promise<void> {
  const cfg = lerConfig();
  const estacao = { unidade: cfg.UNIDADE, estacao: cfg.ESTACAO };
  const mqtt = conectarMqtt({
    url: cfg.MQTT_URL,
    usuario: cfg.MQTT_USUARIO,
    senha: cfg.MQTT_SENHA,
    clientId: `conn-leitor-${cfg.UNIDADE}-${cfg.ESTACAO}-${hostname()}`,
    topicoStatus: topicos.status(estacao, 'leitor'),
    versao,
  });
  const fonte =
    cfg.LEITOR_MODO === 'serial'
      ? fonteSerial(
          cfg.LEITOR_DISPOSITIVO === 'auto' ? '/dev/ttyACM0' : cfg.LEITOR_DISPOSITIVO,
          cfg.LEITOR_BAUD,
        )
      : fonteTeclado(cfg.LEITOR_DISPOSITIVO);
  const conector = new ConectorLeitor(fonte, mqtt, {
    estacao,
    versao,
    repetidoMs: cfg.LEITOR_REPETIDO_MS,
    log,
  });

  mqtt.cliente.on('connect', () => {
    log.info(`MQTT conectado em ${cfg.MQTT_URL}`);
    conector.publicarStatus().catch((e: Error) => log.erro(`status: ${e.message}`));
  });
  mqtt.cliente.on('error', (e) => log.erro(`MQTT: ${e.message}`));

  log.info(`conn-leitor ${versao}: ${cfg.LEITOR_MODO} ${cfg.LEITOR_DISPOSITIVO}`);
  await conector.iniciar();

  encerrarAoSinal(async () => {
    await conector.parar();
    await mqtt.encerrar().catch(() => undefined);
  }, log);
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
