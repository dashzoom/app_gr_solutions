#!/usr/bin/env node
// Telas do nó. Por enquanto, a tela de operação da estação (1024×600, toque).
// Configuração por variáveis de ambiente (ver config.ts).
import { hostname } from 'node:os';
import { conectarMqtt, encerrarAoSinal, lerVersao, logConsole as log } from '@envase/conector';
import { topicos } from '@envase/shared';
import pg from 'pg';
import { dadosPg } from './banco.js';
import { lerConfig } from './config.js';
import { VERSAO_TELAS } from './render.js';
import { criarServidor } from './servidor.js';
import { TelaEstacao } from './tela.js';

const versao = lerVersao(import.meta.url);

async function main(): Promise<void> {
  const cfg = lerConfig();
  const estacao = { unidade: cfg.UNIDADE, estacao: cfg.ESTACAO };
  const db = new pg.Pool({ connectionString: cfg.DATABASE_URL, max: 2 });
  db.on('error', (e) => log.erro(`Postgres: ${e.message}`));

  const topicoStatus = topicos.status(estacao, 'web');
  const mqtt = conectarMqtt({
    url: cfg.MQTT_URL,
    usuario: cfg.MQTT_USUARIO,
    senha: cfg.MQTT_SENHA,
    clientId: `web-${cfg.UNIDADE}-${cfg.ESTACAO}-${hostname()}`,
    topicoStatus,
    versao,
  });
  mqtt.cliente.on('connect', () => {
    log.info(`MQTT conectado em ${cfg.MQTT_URL}`);
    mqtt
      .publicar(
        topicoStatus,
        { estado: 'online', versao, ts: Date.now() },
        { qos: 1, retain: true },
      )
      .catch((e: Error) => log.erro(`status: ${e.message}`));
  });
  mqtt.cliente.on('error', (e) => log.erro(`MQTT: ${e.message}`));

  const tela = new TelaEstacao(
    mqtt,
    dadosPg(db, cfg.UNIDADE, cfg.ESTACAO, cfg.OP_STATUS_LIBERADOS),
    {
      estacao,
      versao: `${versao}-${VERSAO_TELAS}`,
      log,
      gerenciamento: cfg.GERENCIAMENTO_URL,
      agente: cfg.AGENTE_URL,
    },
  );
  await tela.iniciar();
  // O cadastro pode chegar depois pelo sync, e o total do dia zera à meia-noite.
  const relogio = setInterval(() => void tela.atualizarCadastro(), 60_000);

  const app = criarServidor({ estacao, tela, mqtt, log });
  const servidor = app.listen(cfg.PORTA, cfg.HOST, () =>
    log.info(`web ${versao}: estação ${cfg.ESTACAO} em http://${cfg.HOST}:${cfg.PORTA}`),
  );

  encerrarAoSinal(async () => {
    clearInterval(relogio);
    servidor.closeAllConnections();
    servidor.close();
    await mqtt.encerrar().catch(() => undefined);
    await db.end().catch(() => undefined);
  }, log);
}

main().catch((e: Error) => {
  log.erro(e.message);
  process.exit(1);
});
