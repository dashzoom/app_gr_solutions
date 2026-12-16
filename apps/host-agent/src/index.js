'use strict';

const config = require('./config');
const log = require('./log');
const platforms = require('./platforms');
const { createActions } = require('./core/actions');
const host = require('./core/host');
const hardware = require('./core/hardware');
const hostname = require('./core/hostname');
const mqttAgent = require('./mqtt/agent');
const web = require('./web/server');

function main() {
  log.info('app', `Agente de host iniciando — device ${config.device_id} (${config.host_platform})`);

  const adapter = platforms.load(config.host_platform);
  const coletor = hardware.criarColetor({
    adapter,
    repoRoot: config.repo_root,
    lerVersao: () => host.getVersion(config.repo_root),
    deps: hardware.depsReais(host.run),
  });
  const trocaHostname = hostname.criarTrocaHostname({ deps: hostname.depsReais(host.run), log });
  // depois de trocar o hostname, coleta e publica na hora: o nome novo chega à
  // plataforma em segundos (o heartbeat do OEE Box também já leva)
  let agente = null;
  const aoTrocarHostname = () => { if (agente) agente.publicarHardware('hostname'); };
  const actions = createActions({ adapter, config, coletor, trocaHostname, aoTrocarHostname });

  agente = mqttAgent.start(actions, coletor);
  const mqttClient = agente.client;
  const { server } = web.start(actions);

  setupShutdown({ server, mqttClient });
}

function setupShutdown({ server, mqttClient }) {
  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    log.info('app', `recebido ${signal} — encerrando…`);
    if (server) server.close();
    if (mqttClient) mqttClient.end(true);
    setTimeout(() => process.exit(0), 500).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('uncaughtException', (err) => {
    log.error('app', `uncaught: ${err && err.stack ? err.stack : err}`);
  });
}

main();
