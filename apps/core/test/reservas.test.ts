import { configurarNo, migrar } from '@envase/migrations';
import { uuidv7 } from '@envase/shared';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decidirReserva } from '../src/unidade/reservas.js';
import { semear } from './semente.js';

const URL_ADMIN = process.env.TEST_DATABASE_URL ?? 'postgres://envase:envase@localhost:5433/envase';
const UNIDADE = '0190a000-0000-7000-8000-000000000001';
const ACIDO = '0190a000-0000-7000-8000-000000000003';
const ALCALINOS = '0190a000-0000-7000-8000-000000000004';
const OP1 = '0190a000-0000-7000-8000-000000000030';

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
const pedido = (op: string, estacao: string) => ({
  ts: Date.now(),
  msg_id: uuidv7(),
  ordem_producao_id: op,
  estacao_id: estacao,
});

describe.skipIf(!disponivel)('reserva de OP na unidade', () => {
  let admin: pg.Client;
  let db: pg.Pool;
  let nome: string;

  beforeAll(async () => {
    nome = `envase_t_${Math.random().toString(36).slice(2, 10)}`;
    admin = new pg.Client({ connectionString: URL_ADMIN });
    await admin.connect();
    await admin.query(`create database ${nome}`);
    const url = new URL(URL_ADMIN);
    url.pathname = `/${nome}`;
    db = new pg.Pool({ connectionString: url.toString(), max: 4 });
    const c = await db.connect();
    await migrar(c);
    await configurarNo(c, { noId: '0190a000-0000-7000-8000-0000000000a1', tipo: 'unidade' });
    await semear(c);
    // A semente já reserva a OP1 na acido; começa sem reserva.
    await c.query(`update reserva_op set fim = now()`);
    c.release();
  });

  afterAll(async () => {
    await db?.end();
    await admin?.query(`drop database if exists ${nome}`);
    await admin?.end();
  });

  it('concede à primeira estação, de novo à mesma, e recusa a outra', async () => {
    const r1 = await decidirReserva(db, UNIDADE, pedido(OP1, ACIDO));
    expect(r1).toMatchObject({ concedida: true });
    const r2 = await decidirReserva(db, UNIDADE, pedido(OP1, ACIDO));
    expect(r2).toMatchObject({ concedida: true, reserva_id: r1.reserva_id });
    const r3 = await decidirReserva(db, UNIDADE, pedido(OP1, ALCALINOS));
    expect(r3).toMatchObject({ concedida: false, motivo: 'reservada na estação Ácido' });
    const abertas = await db.query(`select estacao_id from reserva_op where fim is null`);
    expect(abertas.rows).toEqual([{ estacao_id: ACIDO }]);
    // A reserva nova vai para o outbox, para descer às estações.
    const out = await db.query(
      `select desce from sync_outbox where entidade = 'reserva_op' and registro_id = $1`,
      [r1.reserva_id],
    );
    expect(out.rows).toEqual([{ desce: true }]);
  });

  it('pedidos simultâneos de duas estações: só uma ganha', async () => {
    await db.query(`update reserva_op set fim = now() where fim is null`);
    const rs = await Promise.all([
      decidirReserva(db, UNIDADE, pedido(OP1, ACIDO)),
      decidirReserva(db, UNIDADE, pedido(OP1, ALCALINOS)),
    ]);
    expect(rs.filter((r) => r.concedida)).toHaveLength(1);
    expect(
      (await db.query(`select count(*)::int as n from reserva_op where fim is null`)).rows[0].n,
    ).toBe(1);
  });

  it('recusa a OP programada para outra estação', async () => {
    await db.query(`update reserva_op set fim = now() where fim is null`);
    await db.query(
      `insert into programacao_op (ordem_producao_id, estacao_id, posicao) values ($1, $2, 1)`,
      [OP1, ALCALINOS],
    );
    expect(await decidirReserva(db, UNIDADE, pedido(OP1, ACIDO))).toMatchObject({
      concedida: false,
      motivo: 'programada para a estação Alcalinos',
    });
    expect(await decidirReserva(db, UNIDADE, pedido(OP1, ALCALINOS))).toMatchObject({
      concedida: true,
    });
    await db.query(`update reserva_op set fim = now() where fim is null`);
    await db.query(`update programacao_op set excluido_em = now()`);
  });

  it('recusa OP concluída, OP ou estação desconhecida e pedido inválido', async () => {
    expect(await decidirReserva(db, UNIDADE, pedido(uuidv7(), ACIDO))).toMatchObject({
      motivo: 'OP desconhecida na unidade',
    });
    expect(await decidirReserva(db, UNIDADE, pedido(OP1, uuidv7()))).toMatchObject({
      motivo: 'estação desconhecida ou inativa na unidade',
    });
    expect(await decidirReserva(db, UNIDADE, { qualquer: 1 })).toMatchObject({
      motivo: 'pedido inválido',
    });
    await db.query(`update reserva_op set fim = now() where fim is null`);
    await db.query(`update ordem_producao set data_conclusao = now() where id = $1`, [OP1]);
    expect(await decidirReserva(db, UNIDADE, pedido(OP1, ACIDO))).toMatchObject({
      concedida: false,
      motivo: 'OP já concluída',
    });
  });
});
