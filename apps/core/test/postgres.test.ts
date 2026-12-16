import { configurarNo, migrar } from '@envase/migrations';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CadastroPg,
  ProducoesPg,
  identificarEstacao,
  type IdentidadeEstacao,
} from '../src/adaptadores/postgres.js';
import { semear } from './semente.js';

// Postgres de desenvolvimento (npm run db:up). Sem ele, os testes são pulados.
const URL_ADMIN = process.env.TEST_DATABASE_URL ?? 'postgres://envase:envase@localhost:5433/envase';
const NO_ESTACAO = '0190a000-0000-7000-8000-0000000000e1';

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
describe.skipIf(!disponivel)('adaptadores Postgres da estação', () => {
  let admin: pg.Client;
  let c: pg.Client;
  let nome: string;
  let id: IdentidadeEstacao;
  let cadastro: CadastroPg;
  let producoes: ProducoesPg;

  beforeAll(async () => {
    nome = `envase_t_${Math.random().toString(36).slice(2, 10)}`;
    admin = new pg.Client({ connectionString: URL_ADMIN });
    await admin.connect();
    await admin.query(`create database ${nome}`);
    const url = new URL(URL_ADMIN);
    url.pathname = `/${nome}`;
    c = new pg.Client({ connectionString: url.toString() });
    await c.connect();
    await migrar(c);
    await configurarNo(c, { noId: NO_ESTACAO, tipo: 'estacao' });
    await semear(c);
    id = await identificarEstacao(c, 'u1', 'acido');
    cadastro = new CadastroPg(c, id);
    producoes = new ProducoesPg(c, id);
  });

  afterAll(async () => {
    await c?.end();
    await admin?.query(`drop database if exists ${nome}`);
    await admin?.end();
  });

  it('identifica a estação pelos códigos', async () => {
    expect(id).toEqual({
      estacaoId: '0190a000-0000-7000-8000-000000000003',
      unidadeId: '0190a000-0000-7000-8000-000000000001',
    });
    await expect(identificarEstacao(c, 'u1', 'nenhuma')).rejects.toThrow(/não está no banco local/);
  });

  it('permissão de operar pelo escopo da atribuição', async () => {
    expect(await cadastro.operador('C100')).toMatchObject({
      nome: 'Ana',
      ativo: true,
      pode_operar: true,
    });
    expect((await cadastro.operador('C200'))!.pode_operar).toBe(false); // outra estação
    expect((await cadastro.operador('C300'))!.pode_operar).toBe(false); // supervisor não opera
    expect((await cadastro.operador('C400'))!.pode_operar).toBe(true); // escopo unidade
    expect(await cadastro.operador('C999')).toBeNull();
  });

  it('OP, produto (com peso em número) e estrutura', async () => {
    expect(await cadastro.op('OP1')).toMatchObject({
      codigo: 'OP1',
      status: 'liberada',
      data_conclusao: null,
    });
    expect(await cadastro.produto('E-5L')).toMatchObject({ tipo: 'embalagem', peso_nominal: 5 });
    expect((await cadastro.produto('P-ACIDO'))!.peso_nominal).toBeNull();
    const op = (await cadastro.op('OP1'))!.id;
    const acido = (await cadastro.produto('P-ACIDO'))!.id;
    const final = (await cadastro.produto('P-FINAL'))!.id;
    expect(await cadastro.naEstrutura(op, acido)).toBe(true);
    expect(await cadastro.naEstrutura(op, final)).toBe(false);
  });

  it('válvula atual do produto, só desta estação', async () => {
    const acido = (await cadastro.produto('P-ACIDO'))!.id;
    expect(await cadastro.valvulaComProduto(acido)).toEqual({
      id: '0190a000-0000-7000-8000-000000000040',
      id_global: 3,
      nome: '101-Y-003',
    });
    const outra = new CadastroPg(c, { ...id, estacaoId: '0190a000-0000-7000-8000-000000000004' });
    expect((await outra.valvulaComProduto(acido))!.id_global).toBe(9);
  });

  it('reserva local e parâmetros do DA-300', async () => {
    const op = (await cadastro.op('OP1'))!.id;
    expect(await cadastro.reservaLocal(op)).toBe('minha');
    const outra = new CadastroPg(c, { ...id, estacaoId: '0190a000-0000-7000-8000-000000000004' });
    expect(await outra.reservaLocal(op)).toBe('outra');
    expect(await outra.parametrosEnvase()).toEqual({});
    expect(await cadastro.parametrosEnvase()).toEqual({ valor_frasco: 0.05 });
  });

  it('abre, conclui e encerra produções, que entram no outbox', async () => {
    const op = (await cadastro.op('OP1'))!;
    const nova = {
      ordem_producao_id: op.id,
      produto_id: (await cadastro.produto('P-ACIDO'))!.id,
      embalagem_id: (await cadastro.produto('E-5L'))!.id,
      valvula_id: '0190a000-0000-7000-8000-000000000040',
      operador_id: '0190a000-0000-7000-8000-000000000010',
      peso_alvo: 5,
      peso_frasco: 0.05,
    };
    const p1 = await producoes.abrir(nova);
    await producoes.concluir(p1, {
      peso_envasado: 5.002,
      tempo_envase: 6.5,
      fora_tolerancia: null,
    });
    const r = await c.query(
      `select status, peso_envasado::float as peso, tempo_envase::float as tempo, fim is not null as fim, versao
         from producao where id = $1`,
      [p1],
    );
    expect(r.rows[0]).toEqual({
      status: 'concluido',
      peso: 5.002,
      tempo: 6.5,
      fim: true,
      versao: '2',
    });
    await expect(producoes.encerrar(p1, 'cancelado')).rejects.toThrow(/não está em andamento/);

    const p2 = await producoes.abrir(nova);
    await producoes.encerrar(p2, 'falha');
    await producoes.evento('envase_falha', { producao_id: p2, motivo: 'teste' });

    const out = await c.query(
      `select entidade, operacao, sobe, desce from sync_outbox
        where entidade in ('producao', 'evento') order by seq`,
    );
    expect(out.rows).toEqual([
      { entidade: 'producao', operacao: 'INSERT', sobe: true, desce: false },
      { entidade: 'producao', operacao: 'UPDATE', sobe: true, desce: false },
      { entidade: 'producao', operacao: 'INSERT', sobe: true, desce: false },
      { entidade: 'producao', operacao: 'UPDATE', sobe: true, desce: false },
      { entidade: 'evento', operacao: 'INSERT', sobe: true, desce: false },
    ]);
  });
});
