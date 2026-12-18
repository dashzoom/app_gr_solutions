import { configurarNo, migrar } from '@envase/migrations';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { semear } from '../../core/test/semente.js';
import { dadosPg } from '../src/banco.js';
import type { DadosEstacao } from '../src/tela.js';

// As listas da tela contra o banco de verdade (npm run db:up): o SQL só falha no Postgres.
const URL_ADMIN = process.env.TEST_DATABASE_URL ?? 'postgres://envase:envase@localhost:5433/envase';
const NO_ESTACAO = '0190a000-0000-7000-8000-0000000000e1';
const ACIDO = '0190a000-0000-7000-8000-000000000003';

async function postgresDisponivel(): Promise<boolean> {
  const c = new pg.Client({ connectionString: URL_ADMIN, connectionTimeoutMillis: 1500 });
  try {
    await c.connect();
    await c.end();
    return true;
  } catch {
    return false;
  }
}

const disponivel = await postgresDisponivel();

describe.skipIf(!disponivel)('listas da tela no Postgres', () => {
  let admin: pg.Client;
  let pool: pg.Pool;
  let dados: DadosEstacao;
  const nome = `envase_t_${Math.random().toString(36).slice(2, 10)}`;
  const codigos = async (
    campo: 'produto' | 'embalagem',
    op: Parameters<DadosEstacao['opcoes']>[2],
  ) => (await dados.opcoes(ACIDO, campo, op)).map((o) => o.codigo);

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: URL_ADMIN });
    await admin.connect();
    await admin.query(`create database ${nome}`);
    const url = new URL(URL_ADMIN);
    url.pathname = `/${nome}`;
    pool = new pg.Pool({ connectionString: url.toString(), max: 2 });
    const c = await pool.connect();
    await migrar(c);
    await configurarNo(c, { noId: NO_ESTACAO, tipo: 'estacao' });
    await semear(c);
    // Estruturas: o 5 L com granel e embalagem; o 20 L só com o granel.
    await c.query(`
      insert into produto_estrutura (produto_id, componente_id, quantidade) values
        ('0190a000-0000-7000-8000-000000000022', '0190a000-0000-7000-8000-000000000020', 5),
        ('0190a000-0000-7000-8000-000000000022', '0190a000-0000-7000-8000-000000000021', 1),
        ('0190a000-0000-7000-8000-000000000024', '0190a000-0000-7000-8000-000000000020', 20)`);
    c.release();
    dados = dadosPg(pool, 'u1', 'acido', ['liberada']);
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`drop database if exists ${nome}`);
    await admin?.end();
  });

  it('produtos acabados: sem OP, com OP manual e com OP da integração', async () => {
    expect(await codigos('produto', null)).toEqual(['P-FINAL', 'P-FINAL20']);
    // A OP manual não tem id: a lista é a da estação (antes falhava no Postgres).
    expect(await codigos('produto', { codigo: 'OP-MANUAL', manual: true })).toEqual([
      'P-FINAL',
      'P-FINAL20',
    ]);
    expect(await codigos('produto', { codigo: 'OP1', manual: false })).toEqual(['P-FINAL']);
  });

  it('embalagens: da OP, da estrutura do acabado lido, ou as da estação', async () => {
    expect(await codigos('embalagem', { codigo: 'OP2', manual: false })).toEqual(['E-20L']);
    const manual = (acabado: string | null) => ({ codigo: 'OP-MANUAL', manual: true, acabado });
    expect(await codigos('embalagem', manual('P-FINAL'))).toEqual(['E-5L']);
    // A estrutura do 20 L não diz a embalagem: as vinculadas à estação.
    expect(await codigos('embalagem', manual('P-FINAL20'))).toEqual(['E-20L', 'E-5L']);
    expect(await codigos('embalagem', manual(null))).toEqual(['E-20L', 'E-5L']);
  });

  it('OPs prontas para a estação', async () => {
    const ops = await dados.opcoes(ACIDO, 'op', null);
    expect(ops.map((o) => o.codigo)).toEqual(expect.arrayContaining(['OP1', 'OP2', 'OP3']));
  });
});
