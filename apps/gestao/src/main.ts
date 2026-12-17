#!/usr/bin/env node
// Gerenciamento da unidade (no IOT2050): estações, CLP, válvulas, embalagens, parâmetros e
// usuários, gravados no banco da unidade e descidos às estações pelo sync. Configuração por
// variáveis de ambiente (ver config.ts).
import { hostname } from 'node:os';
import {
  casaTopico,
  conectarMqtt,
  encerrarAoSinal,
  lerVersao,
  logConsole as log,
} from '@envase/conector';
import { topicos } from '@envase/shared';
import pg from 'pg';
import { GestaoPg } from './banco.js';
import { HorariosPg } from './horarios.js';
import { OpsPg } from './ops.js';
import { ProdutosPg } from './produtos.js';
import { lerConfig } from './config.js';
import { Monitor } from './monitor.js';
import { criarServidor } from './servidor.js';
import { Sessoes } from './sessao.js';
import { Trafego } from './trafego.js';

const versao = lerVersao(import.meta.url);

async function main(): Promise<void> {
  const cfg = lerConfig();
  const db = new pg.Pool({ connectionString: cfg.DATABASE_URL, max: 4 });
  db.on('error', (e) => log.erro(`Postgres: ${e.message}`));
  const dados = new GestaoPg(db, cfg.UNIDADE);
  const produtos = new ProdutosPg(db, dados);
  const horarios = new HorariosPg(db, dados);
  const ops = new OpsPg(db, dados);
  await dados.unidade(); // falha cedo se a unidade não estiver no banco

  const monitor = new Monitor(cfg.UNIDADE);
  const trafego = new Trafego(cfg.UNIDADE);
  const topicoStatus = `u/${cfg.UNIDADE}/gestao/status`;
  const mqtt = conectarMqtt({
    url: cfg.MQTT_URL,
    clientId: `gestao-${cfg.UNIDADE}-${hostname()}`,
    topicoStatus,
    versao,
  });
  mqtt.cliente.on('connect', () => {
    log.info(`MQTT conectado em ${cfg.MQTT_URL}`);
    // # alimenta o monitor de dados e comunicação; os status e o hardware também vão para o painel.
    mqtt.cliente.subscribe('#', { qos: 0 });
    mqtt
      .publicar(
        topicoStatus,
        { estado: 'online', versao, ts: Date.now() },
        { qos: 1, retain: true },
      )
      .catch((e: Error) => log.erro(`status: ${e.message}`));
  });
  mqtt.cliente.on('message', (topico, payload) => {
    if (monitor.topicos.some((f) => casaTopico(f, topico))) monitor.receber(topico, payload);
    if (!topico.startsWith('$')) trafego.receber(topico, payload);
  });
  mqtt.cliente.on('error', (e) => log.erro(`MQTT: ${e.message}`));

  const sessoes = new Sessoes(cfg.GESTAO_SEGREDO, cfg.GESTAO_SESSAO_MIN * 60_000);
  const app = criarServidor({
    produtos,
    horarios,
    ops,
    dados,
    sessoes,
    monitor,
    trafego: {
      trafego,
      pedirEspelho: (estacao, ate) =>
        mqtt.publicar(
          topicos.monitorPedido({ unidade: cfg.UNIDADE, estacao }),
          { ate },
          { qos: 0 },
        ),
    },
    log,
    operacaoUrl: cfg.OPERACAO_URL,
    agenteUrl: cfg.AGENTE_URL,
    versao,
  });
  const servidor = app.listen(cfg.PORTA, cfg.HOST, () =>
    log.info(`gestão ${versao}: unidade ${cfg.UNIDADE} em http://${cfg.HOST}:${cfg.PORTA}`),
  );

  encerrarAoSinal(async () => {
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
