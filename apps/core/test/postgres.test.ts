import { configurarNo, migrar } from '@envase/migrations';
import { conferirSenha } from '@envase/shared';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CadastroPg,
  ProducoesPg,
  identificarEstacao,
  type IdentidadeEstacao,
} from '../src/adaptadores/postgres.js';
import { lerConfigClp, publicarConfigClp } from '../src/adaptadores/config-clp.js';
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

  it('CLP e Central da estação vêm do cadastro e vão retidos ao conn-clp', async () => {
    const acido = { unidade: 'u1', estacao: 'acido' };
    expect(await lerConfigClp(c, acido)).toEqual({ endereco: '192.168.11.10', db: 3, central: 1 });
    expect(await lerConfigClp(c, { unidade: 'u1', estacao: 'alcalinos' })).toMatchObject({
      central: 2,
    });
    expect(await lerConfigClp(c, { unidade: 'u1', estacao: 'nao-existe' })).toBeNull();
    await c.query(`update clp set ativo = false`);
    expect(await lerConfigClp(c, acido)).toBeNull();
    await c.query(`update clp set ativo = true`);

    const publicadas: { topico: string; payload: unknown; retain?: boolean }[] = [];
    const mqtt = {
      publicar: async (topico: string, payload: unknown, o: { retain?: boolean } = {}) => {
        publicadas.push({ topico, payload, retain: o.retain });
      },
    };
    const log = { info: () => undefined, erro: () => undefined };
    const parar = publicarConfigClp(c, mqtt, acido, log, { intervaloMs: 20 });
    await new Promise((r) => setTimeout(r, 120));
    parar();
    // publicada uma vez (sem mudança, não repete antes de repetirMs), retida
    expect(publicadas).toHaveLength(1);
    expect(publicadas[0]).toMatchObject({
      topico: 'u/u1/e/acido/clp/config',
      retain: true,
      payload: { clp: { endereco: '192.168.11.10', db: 3, central: 1 } },
    });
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
    expect(await cadastro.operador('C100')).not.toHaveProperty('senha_hash');
  });

  it('operador pelo PIN, com o hash da senha', async () => {
    const ana = await cadastro.operadorPorPin('1001');
    expect(ana).toMatchObject({ codigo: 'C100', pode_operar: true });
    expect(await conferirSenha('1234', ana!.senha_hash)).toBe(true);
    expect(await conferirSenha('4321', ana!.senha_hash)).toBe(false);
    expect(await cadastro.operadorPorPin('9999')).toBeNull();
  });

  it('OP, produto (com peso em número) e estrutura', async () => {
    expect(await cadastro.op('OP1')).toMatchObject({
      codigo: 'OP1',
      status: 'liberada',
      data_conclusao: null,
      descricao: 'Ácido 30% 5 L',
      quantidade: 100,
      lote_codigo: 'L-2612-01',
    });
    expect((await cadastro.op('OP1'))!.data_prevista).toBeInstanceOf(Date);
    expect(await cadastro.produto('E-5L')).toMatchObject({ tipo: 'embalagem', peso_nominal: 0.25 });
    expect((await cadastro.produto('P-ACIDO'))!.peso_nominal).toBeNull();
    const op = (await cadastro.op('OP1'))!.id;
    const acido = (await cadastro.produto('P-ACIDO'))!.id;
    const final = (await cadastro.produto('P-FINAL'))!.id;
    const estrutura = await cadastro.estrutura(op);
    expect(estrutura.map((p) => [p.codigo, p.tipo, p.peso_nominal, p.quantidade])).toEqual([
      ['E-5L', 'embalagem', 0.25, 100],
      ['P-ACIDO', 'granel', null, 500],
    ]);
    expect(estrutura.some((p) => p.id === acido)).toBe(true);
    expect(estrutura.some((p) => p.id === final)).toBe(false);
  });

  it('produtos nas válvulas da estação', async () => {
    expect(
      (await cadastro.produtosDaEstacao()).map((pv) => [pv.produto.codigo, pv.valvula.nome]),
    ).toEqual([['P-ACIDO', '101-Y-003']]);
    expect((await cadastro.embalagensDaEstacao()).map((p) => p.codigo)).toEqual(['E-20L', 'E-5L']);
  });

  it('parâmetros: padrão, da unidade e da estação (que vence)', async () => {
    expect((await cadastro.parametros())['operador.identificacao']).toBe('por_op');
    await c.query(
      `insert into parametro (unidade_id, estacao_id, chave, valor) values
         ($1, null, 'operador.identificacao', '"por_turno"'),
         ($1, null, 'op.confirmar_produto', 'false'),
         ($1, $2, 'op.confirmar_produto', 'true'),
         ($1, null, 'envase.reler', '"invalido"')`,
      [id.unidadeId, id.estacaoId],
    );
    const p = await cadastro.parametros();
    expect(p).toMatchObject({
      'operador.identificacao': 'por_turno',
      'op.confirmar_produto': true,
      'envase.reler': [],
    });
    const outra = new CadastroPg(c, { ...id, estacaoId: '0190a000-0000-7000-8000-000000000004' });
    expect((await outra.parametros())['op.confirmar_produto']).toBe(false);
    await c.query('update parametro set excluido_em = now()');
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

  it('reserva local, liberar a reserva e o acabado da OP', async () => {
    const op = (await cadastro.op('OP1'))!;
    expect(await cadastro.reservaLocal(op.id)).toBe('minha');
    const outra = new CadastroPg(c, { ...id, estacaoId: '0190a000-0000-7000-8000-000000000004' });
    expect(await outra.reservaLocal(op.id)).toBe('outra');
    // OP cancelada na estação: a reserva fecha, com quem liberou.
    await producoes.liberarReserva(op.id, '0190a000-0000-7000-8000-000000000010');
    expect(await cadastro.reservaLocal(op.id)).toBeNull();
    const r = await c.query(`select liberada_por from reserva_op where ordem_producao_id = $1`, [
      op.id,
    ]);
    expect(r.rows[0].liberada_por).toBe('0190a000-0000-7000-8000-000000000010');
    await c.query(
      `update reserva_op set fim = null, liberada_por = null where ordem_producao_id = $1`,
      [op.id],
    );
    expect(await cadastro.produtoPorId(op.produto_final_id)).toMatchObject({
      codigo: 'P-FINAL',
      tipo: 'acabado',
      peso_nominal: 5,
    });
    expect(await cadastro.estruturaProduto(op.produto_final_id)).toEqual([]);
  });

  it('registra o envase com os consumos numa transação, e tudo entra no outbox', async () => {
    const op = (await cadastro.op('OP1'))!;
    const acido = (await cadastro.produto('P-ACIDO'))!.id;
    const bombona = (await cadastro.produto('E-5L'))!.id;
    const envase = {
      ordem_producao_id: op.id,
      op_codigo: 'OP1',
      op_manual: false,
      produto_id: acido,
      embalagem_id: bombona,
      valvula_id: '0190a000-0000-7000-8000-000000000040',
      operador_id: '0190a000-0000-7000-8000-000000000010',
      peso_alvo: 5,
      peso_frasco: 0.05,
      peso_envasado: 5.002,
      tempo_envase: 6.5,
      fora_tolerancia: null,
      consumos: [
        { produto_id: acido, quantidade: 5.002, unidade_medida: 'kg' },
        { produto_id: bombona, quantidade: 1, unidade_medida: 'un' },
      ],
    };
    const p1 = await producoes.registrar(envase);
    const r = await c.query(
      `select status, op_codigo, op_manual, peso_envasado::float as peso,
              round(extract(epoch from fim - inicio)::numeric, 1)::float as duracao
         from producao where id = $1`,
      [p1],
    );
    expect(r.rows[0]).toEqual({
      status: 'concluido',
      op_codigo: 'OP1',
      op_manual: false,
      peso: 5.002,
      duracao: 6.5,
    });
    const consumos = await c.query(
      `select quantidade::float, unidade_medida from consumo where producao_id = $1 order by unidade_medida`,
      [p1],
    );
    expect(consumos.rows).toEqual([
      { quantidade: 5.002, unidade_medida: 'kg' },
      { quantidade: 1, unidade_medida: 'un' },
    ]);

    // OP manual: sem ordem_producao_id, só o código.
    await producoes.registrar({
      ...envase,
      ordem_producao_id: null,
      op_codigo: 'X-1',
      op_manual: true,
    });
    // Sem OP e sem ser manual, o banco recusa, e nada fica gravado (nem o consumo).
    await expect(
      producoes.registrar({ ...envase, ordem_producao_id: null, op_codigo: 'X-2' }),
    ).rejects.toThrow(/producao_op/);
    expect((await c.query(`select count(*)::int as n from consumo`)).rows[0].n).toBe(4);

    await producoes.evento('envase_bloqueado', { motivo: 'teste' });
    const out = await c.query(
      `select entidade, operacao, sobe, desce from sync_outbox
        where entidade in ('producao', 'consumo', 'evento') order by seq`,
    );
    const subida = { operacao: 'INSERT', sobe: true, desce: false };
    expect(out.rows).toEqual([
      { entidade: 'producao', ...subida },
      { entidade: 'consumo', ...subida },
      { entidade: 'consumo', ...subida },
      { entidade: 'producao', ...subida },
      { entidade: 'consumo', ...subida },
      { entidade: 'consumo', ...subida },
      { entidade: 'evento', ...subida },
    ]);
  });

  it('envases já feitos de uma OP nesta estação, pelo código', async () => {
    expect(await cadastro.envasesDaOp('OP1')).toEqual({ envases: 1, kg: 5.002 });
    expect(await cadastro.envasesDaOp('X-1')).toMatchObject({ envases: 1 });
    expect(await cadastro.envasesDaOp('X-2')).toEqual({ envases: 0, kg: 0 }); // não gravou
  });

  it('concluir a OP grava a conclusão e fecha a reserva desta estação', async () => {
    const op1 = '0190a000-0000-7000-8000-000000000030';
    expect(await cadastro.reservaLocal(op1)).toBe('minha');
    await producoes.concluirOp(op1);
    const r = await c.query<{ status: string; concluida: boolean }>(
      `select status, data_conclusao is not null as concluida from ordem_producao where id = $1`,
      [op1],
    );
    expect(r.rows[0]).toEqual({ status: 'concluida', concluida: true });
    expect(await cadastro.reservaLocal(op1)).toBeNull();
    expect((await cadastro.op('OP1'))?.data_conclusao).toBeInstanceOf(Date);
  });

  it('permissão pelo escopo, auditoria da estação e envase cancelado', async () => {
    const caio = '0190a000-0000-7000-8000-000000000012'; // supervisor da unidade
    const ana = '0190a000-0000-7000-8000-000000000010'; // operadora desta estação
    expect(await cadastro.temPermissao(caio, 'envase.cancelar')).toBe(true);
    expect(await cadastro.temPermissao(ana, 'envase.cancelar')).toBe(false);
    expect(await cadastro.temPermissao(ana, 'envase.operar')).toBe(true);

    const [p] = (
      await c.query<{ id: string }>(
        `select id from producao where op_codigo = 'OP1' and status = 'concluido'`,
      )
    ).rows;
    expect(await producoes.cancelar(p!.id)).toEqual({ op_codigo: 'OP1', peso_envasado: 5.002 });
    expect(await producoes.cancelar(p!.id)).toBeNull(); // já cancelado
    expect(await cadastro.envasesDaOp('OP1')).toEqual({ envases: 0, kg: 0 });
    const outra = new ProducoesPg(c, { ...id, estacaoId: '0190a000-0000-7000-8000-000000000004' });
    const [x] = (await c.query<{ id: string }>(`select id from producao where op_codigo = 'X-1'`))
      .rows;
    expect(await outra.cancelar(x!.id)).toBeNull(); // envase de outra estação

    await producoes.auditar({
      acao: 'envase.cancelar',
      usuario_id: caio,
      entidade: 'producao',
      registro_id: p!.id,
      depois: { motivo: 'teste' },
    });
    const a = await c.query(
      `select acao, escopo_tipo, escopo_id, antes, depois from auditoria order by ts desc limit 1`,
    );
    expect(a.rows[0]).toEqual({
      acao: 'envase.cancelar',
      escopo_tipo: 'estacao',
      escopo_id: id.estacaoId,
      antes: null,
      depois: { motivo: 'teste' },
    });
    const out = await c.query(
      `select entidade, operacao from sync_outbox where entidade in ('producao', 'auditoria')
        order by seq desc limit 2`,
    );
    expect(out.rows).toEqual([
      { entidade: 'auditoria', operacao: 'INSERT' },
      { entidade: 'producao', operacao: 'UPDATE' },
    ]);
  });
});
