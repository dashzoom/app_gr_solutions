// Cria (do zero) o banco do teste de ponta a ponta, migrado como estação e com a carga de teste.
// Uso: node dev/e2e/banco.ts <url do banco admin> <nome do banco>
import { configurarNo, migrar } from '@envase/migrations';
import pg from 'pg';
import { semear } from '../../apps/core/test/semente.ts';

const [admin = 'postgres://envase:envase@localhost:5433/envase', nome = 'envase_e2e'] =
  process.argv.slice(2);
const a = new pg.Client({ connectionString: admin });
await a.connect();
await a.query(`drop database if exists ${nome}`);
await a.query(`create database ${nome}`);
await a.end();

const url = new URL(admin);
url.pathname = `/${nome}`;
const c = new pg.Client({ connectionString: url.toString() });
await c.connect();
await migrar(c);
await configurarNo(c, { noId: '0190a000-0000-7000-8000-0000000000e1', tipo: 'estacao' });
await semear(c);
await c.end();
console.log(url.toString());
