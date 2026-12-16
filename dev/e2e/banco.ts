// Cria (do zero) os bancos do teste de ponta a ponta: a unidade, com a carga de teste,
// e a estação, vazia (o cadastro chega pelo sync). Imprime as duas URLs.
// Uso: node dev/e2e/banco.ts [url do banco admin]
import { configurarNo, migrar } from '@envase/migrations';
import pg from 'pg';
import { semear } from '../../apps/core/test/semente.ts';

const [admin = 'postgres://envase:envase@localhost:5433/envase'] = process.argv.slice(2);

async function criar(nome: string, noId: string, tipo: 'unidade' | 'estacao'): Promise<string> {
  const a = new pg.Client({ connectionString: admin });
  await a.connect();
  await a.query(`drop database if exists ${nome} with (force)`);
  await a.query(`create database ${nome}`);
  await a.end();
  const url = new URL(admin);
  url.pathname = `/${nome}`;
  const c = new pg.Client({ connectionString: url.toString() });
  await c.connect();
  await migrar(c);
  await configurarNo(c, { noId, tipo });
  if (tipo === 'unidade') {
    await semear(c);
    await c.query('update reserva_op set fim = now()'); // a reserva vem do pedido real
  }
  await c.end();
  return url.toString();
}

console.log(await criar('envase_e2e_unidade', '0190a000-0000-7000-8000-0000000000a1', 'unidade'));
console.log(await criar('envase_e2e_estacao', '0190a000-0000-7000-8000-0000000000e1', 'estacao'));
