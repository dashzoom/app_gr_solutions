#!/usr/bin/env node
// Core da estação: ciclo de envase. Configuração por variáveis de ambiente (ver config.ts).
import { hostname } from 'node:os';
import { conectarMqtt, encerrarAoSinal, lerVersao, logConsole as log } from '@envase/conector';
import { topicos } from '@envase/shared';
import pg from 'pg';
import { ReservasMqtt, SaidasMqtt, ligarEntradas } from './adaptadores/mqtt.js';
import { CadastroPg, ProducoesPg, identificarEstacao } from './adaptadores/postgres.js';
import { lerConfig } from './config.js';
import { MotorEnvase } from './motor/motor.js';

const versao = lerVersao(import.meta.url);

async function main(): Promise<void> {
  const cfg = lerConfig();
  const estacao = { unidade: cfg.UNIDADE, estacao: cfg.ESTACAO };
  const db = new pg.Pool({ connectionString: cfg.DATABASE_URL, max: 4 });
  db.on('error', (e) => log.erro(`Postgres: ${e.message}`));
  const id = await identificarEstacao(db, cfg.UNIDADE, cfg.ESTACAO);
  const modelo = await db.query<{ modelo_etiqueta_id: string | null }>(
    `select modelo_etiqueta_id from impressora where estacao_id = $1 and excluido_em is null limit 1`,
    [id.estacaoId],
  );

  const mqtt = conectarMqtt({
    url: cfg.MQTT_URL,
    usuario: cfg.MQTT_USUARIO,
    senha: cfg.MQTT_SENHA,
    clientId: `core-${cfg.UNIDADE}-${cfg.ESTACAO}-${hostname()}`,
    topicoStatus: topicos.status(estacao, 'core'),
    versao,
  });
  const motor = new MotorEnvase(
    new CadastroPg(db, id),
    new ProducoesPg(db, id),
    new ReservasMqtt(mqtt, estacao, id.estacaoId, cfg.RESERVA_TIMEOUT_MS, log),
    new SaidasMqtt(mqtt, estacao, modelo.rows[0]?.modelo_etiqueta_id ?? null, log),
    {
      opStatusLiberados: cfg.OP_STATUS_LIBERADOS,
      relerAposEnvase: cfg.RELER_APOS_ENVASE,
      preparoTimeoutMs: cfg.PREPARO_TIMEOUT_MS,
      envaseTimeoutMs: cfg.ENVASE_TIMEOUT_MS,
      log,
    },
  );

  mqtt.cliente.on('connect', () => {
    log.info(`MQTT conectado em ${cfg.MQTT_URL}`);
    mqtt
      .publicar(
        topicos.status(estacao, 'core'),
        { estado: 'online', versao, ts: Date.now() },
        {
          qos: 1,
          retain: true,
        },
      )
      .catch((e: Error) => log.erro(`status: ${e.message}`));
  });
  mqtt.cliente.on('error', (e) => log.erro(`MQTT: ${e.message}`));

  await ligarEntradas(mqtt, estacao, motor, log);
  const tick = setInterval(() => void motor.tick(), 100);
  log.info(`core ${versao}: estação ${cfg.ESTACAO} da unidade ${cfg.UNIDADE} (${id.estacaoId})`);

  encerrarAoSinal(async () => {
    clearInterval(tick);
    await mqtt.encerrar().catch(() => undefined);
    await db.end();
  }, log);
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
