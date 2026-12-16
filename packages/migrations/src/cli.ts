#!/usr/bin/env node
// Uso: DATABASE_URL=... NODE_ID=<uuid> NODE_TIPO=estacao|unidade|global [NODE_TROCAR=1] envase-migrate
import pg from 'pg';
import { configurarNo, migrar, type TipoNo } from './index.js';

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  const noId = process.env.NODE_ID;
  const tipo = (process.env.NODE_TIPO ?? 'estacao') as TipoNo;
  if (!url) throw new Error('defina DATABASE_URL');
  if (!noId) throw new Error('defina NODE_ID (UUID deste nó)');

  const cliente = new pg.Client({ connectionString: url });
  await cliente.connect();
  try {
    const r = await migrar(cliente);
    await configurarNo(cliente, { noId, tipo }, { trocar: process.env.NODE_TROCAR === '1' });
    console.log(`nó ${noId} (${tipo})`);
    console.log(`aplicadas: ${r.aplicadas.join(', ') || 'nenhuma'}`);
    console.log(`já estavam: ${r.jaAplicadas.length}`);
  } finally {
    await cliente.end();
  }
}

main().catch((erro: Error) => {
  console.error(erro.message);
  process.exitCode = 1;
});
