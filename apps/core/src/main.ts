#!/usr/bin/env node
// Core do nó. O papel vem de no_local: na estação, o ciclo de envase; na unidade,
// a reserva de OP. Configuração por variáveis de ambiente (ver config.ts).
import { hostname } from 'node:os';
import {
  conectarMqtt,
  encerrarAoSinal,
  lerVersao,
  logConsole as log,
  type ConexaoMqtt,
} from '@envase/conector';
import { topicos } from '@envase/shared';
import pg from 'pg';
import { publicarConfigClp } from './adaptadores/config-clp.js';
import { ReservasMqtt, SaidasMqtt, ligarEntradas } from './adaptadores/mqtt.js';
import { CadastroPg, ProducoesPg, identificarEstacao } from './adaptadores/postgres.js';
import { lerConfig, type Config } from './config.js';
import { MotorEnvase } from './motor/motor.js';
import { decidirReserva } from './unidade/reservas.js';

const versao = lerVersao(import.meta.url);

async function main(): Promise<void> {
  const cfg = lerConfig();
  const db = new pg.Pool({ connectionString: cfg.DATABASE_URL, max: 4 });
  db.on('error', (e) => log.erro(`Postgres: ${e.message}`));
  const no = await db.query<{ tipo: string }>('select tipo from no_local');
  const tipo = no.rows[0]?.tipo;
  if (tipo !== 'estacao' && tipo !== 'unidade') {
    throw new Error(`nó sem identidade ou de tipo não suportado pelo core: ${tipo ?? 'nenhum'}`);
  }
  const estacao =
    tipo === 'estacao' ? { unidade: cfg.UNIDADE, estacao: cfg.ESTACAO ?? exigirEstacao() } : null;
  const topicoStatus = estacao ? topicos.status(estacao, 'core') : `u/${cfg.UNIDADE}/core/status`;
  const mqtt = conectarMqtt({
    url: cfg.MQTT_URL,
    usuario: cfg.MQTT_USUARIO,
    senha: cfg.MQTT_SENHA,
    clientId: `core-${cfg.UNIDADE}-${cfg.ESTACAO ?? 'unidade'}-${hostname()}`,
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

  const parar = estacao
    ? await iniciarEstacao(cfg, db, mqtt, estacao)
    : await iniciarUnidade(cfg, db, mqtt);

  encerrarAoSinal(async () => {
    parar();
    await mqtt.encerrar().catch(() => undefined);
    await db.end();
  }, log);
}

function exigirEstacao(): never {
  throw new Error('configuração inválida: ESTACAO é obrigatória num nó estação');
}

async function iniciarEstacao(
  cfg: Config,
  db: pg.Pool,
  mqtt: ConexaoMqtt,
  estacao: { unidade: string; estacao: string },
): Promise<() => void> {
  // O CLP e a Central do cadastro vão ao conn-clp já, mesmo antes de a estação chegar.
  const pararConfigClp = publicarConfigClp(db, mqtt, estacao, log);
  // Numa IHM nova, o cadastro chega pelo sync: espera em vez de sair.
  let id: Awaited<ReturnType<typeof identificarEstacao>>;
  for (let tentativa = 0; ; tentativa++) {
    try {
      id = await identificarEstacao(db, estacao.unidade, estacao.estacao);
      break;
    } catch (e) {
      if (tentativa === 0) log.erro(`${(e as Error).message}; aguardando a carga da unidade`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  const modelo = await db.query<{ modelo_etiqueta_id: string | null }>(
    `select modelo_etiqueta_id from impressora where estacao_id = $1 and excluido_em is null limit 1`,
    [id.estacaoId],
  );
  const motor = new MotorEnvase(
    new CadastroPg(db, id),
    new ProducoesPg(db, id),
    new ReservasMqtt(mqtt, estacao, id.estacaoId, cfg.RESERVA_TIMEOUT_MS, log),
    new SaidasMqtt(mqtt, estacao, modelo.rows[0]?.modelo_etiqueta_id ?? null, log),
    {
      opStatusLiberados: cfg.OP_STATUS_LIBERADOS,
      preparoTimeoutMs: cfg.PREPARO_TIMEOUT_MS,
      log,
    },
  );
  await motor.atualizarParametros();
  await ligarEntradas(mqtt, estacao, motor, log);
  const tick = setInterval(() => void motor.tick(), 100);
  log.info(
    `core ${versao}: estação ${estacao.estacao} da unidade ${estacao.unidade} (${id.estacaoId})`,
  );
  return () => {
    clearInterval(tick);
    pararConfigClp();
  };
}

async function iniciarUnidade(cfg: Config, db: pg.Pool, mqtt: ConexaoMqtt): Promise<() => void> {
  const u = await db.query<{ id: string }>(
    `select id from unidade where codigo = $1 and excluido_em is null`,
    [cfg.UNIDADE],
  );
  const unidadeId = u.rows[0]?.id;
  if (!unidadeId) throw new Error(`unidade "${cfg.UNIDADE}" não está no banco`);
  await mqtt.atender(topicos.opReserva(cfg.UNIDADE), async (_t, pedido) => {
    const r = await decidirReserva(db, unidadeId, pedido);
    log.info(`reserva: ${r.concedida ? 'concedida' : `recusada (${r.motivo})`}`);
    return r;
  });
  log.info(`core ${versao}: unidade ${cfg.UNIDADE} (${unidadeId})`);
  return () => undefined;
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
