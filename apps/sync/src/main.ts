#!/usr/bin/env node
// sync-agent. O papel vem de no_local: estação (sobe o outbox e puxa da unidade) ou
// unidade (recebe das estações e responde à descida). Configuração por ambiente.
import { hostname } from 'node:os';
import { conectarMqtt, encerrarAoSinal, lerVersao, logConsole as log } from '@envase/conector';
import { segmento } from '@envase/shared';
import pg from 'pg';
import { z } from 'zod';
import { DescidaFilho, DescidaPai, RecepcaoFilhos, Subida } from './agente.js';
import { identidade } from './banco.js';

const versao = lerVersao(import.meta.url);

const esquema = z.object({
  UNIDADE: z.string().transform((v) => segmento(v)),
  DATABASE_URL: z.string().min(1),
  MQTT_URL: z.string().default('mqtt://127.0.0.1:1883'),
  MQTT_USUARIO: z.string().optional(),
  MQTT_SENHA: z.string().optional(),
});

async function main(): Promise<void> {
  const r = esquema.safeParse(process.env);
  if (!r.success)
    throw new Error(
      `configuração inválida: ${r.error.issues.map((i) => i.path.join('.')).join(', ')}`,
    );
  const cfg = r.data;
  const db = new pg.Pool({ connectionString: cfg.DATABASE_URL, max: 3 });
  db.on('error', (e) => log.erro(`Postgres: ${e.message}`));
  const no = await identidade(db);
  const mqtt = conectarMqtt({
    url: cfg.MQTT_URL,
    usuario: cfg.MQTT_USUARIO,
    senha: cfg.MQTT_SENHA,
    clientId: `sync-${no.noId}-${hostname()}`,
    topicoStatus: `device/${no.noId}/sync/status`,
    versao,
  });
  mqtt.cliente.on('error', (e) => log.erro(`MQTT: ${e.message}`));
  await new Promise<void>((resolve) => mqtt.cliente.once('connect', () => resolve()));
  log.info(`sync ${versao}: nó ${no.noId} (${no.tipo}), unidade ${cfg.UNIDADE}`);

  const paradas: (() => void)[] = [];
  if (no.tipo === 'estacao') {
    const subida = new Subida(db, mqtt, no.noId, { log });
    const descida = new DescidaFilho(db, mqtt, no.noId, cfg.UNIDADE, { log });
    await subida.iniciar();
    await descida.iniciar();
    paradas.push(
      () => subida.parar(),
      () => descida.parar(),
    );
  } else if (no.tipo === 'unidade') {
    // A subida da unidade ao global entra quando houver global.
    await new RecepcaoFilhos(db, mqtt, no.noId, log).iniciar();
    const descida = new DescidaPai(db, mqtt, no.noId, cfg.UNIDADE, { log });
    await descida.iniciar();
    paradas.push(() => descida.parar());
  } else {
    throw new Error('o sync-agent do global ainda não existe');
  }

  encerrarAoSinal(async () => {
    paradas.forEach((p) => p());
    await mqtt.encerrar().catch(() => undefined);
    await db.end();
  }, log);
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
