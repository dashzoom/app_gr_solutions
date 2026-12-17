import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configurarNo, migrar } from '../src/index.js';

// Postgres de desenvolvimento (npm run db:up). Sem ele, os testes são pulados.
const URL_ADMIN = process.env.TEST_DATABASE_URL ?? 'postgres://envase:envase@localhost:5433/envase';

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
const NO_UNIDADE = '0190a000-0000-7000-8000-00000000000a';
const NO_ESTACAO = '0190a000-0000-7000-8000-00000000000e';

/** Cria um banco novo, migrado, com a identidade do nó; devolve o cliente e a limpeza. */
async function bancoNovo(tipo: 'estacao' | 'unidade') {
  const nome = `envase_t_${Math.random().toString(36).slice(2, 10)}`;
  const admin = new pg.Client({ connectionString: URL_ADMIN });
  await admin.connect();
  await admin.query(`create database ${nome}`);
  const url = new URL(URL_ADMIN);
  url.pathname = `/${nome}`;
  const c = new pg.Client({ connectionString: url.toString() });
  await c.connect();
  await migrar(c);
  await configurarNo(c, { noId: tipo === 'unidade' ? NO_UNIDADE : NO_ESTACAO, tipo });
  return {
    c,
    async fim() {
      await c.end();
      await admin.query(`drop database ${nome}`);
      await admin.end();
    },
  };
}

describe.skipIf(!disponivel)('schema no nó unidade', () => {
  let db: Awaited<ReturnType<typeof bancoNovo>>;
  beforeAll(async () => {
    db = await bancoNovo('unidade');
  });
  afterAll(async () => db?.fim());

  const um = async <T extends pg.QueryResultRow>(sql: string, p: unknown[] = []) =>
    (await db.c.query<T>(sql, p)).rows[0]!;

  it('rodar de novo não aplica nada', async () => {
    const r = await migrar(db.c);
    expect(r.aplicadas).toEqual([]);
    expect(r.jaAplicadas).toEqual([
      '0001_fundacao.sql',
      '0002_modelo.sql',
      '0003_papeis_padrao.sql',
      '0004_parametros_consumo.sql',
      '0005_embalagem_estacao.sql',
      '0006_auditoria_ver.sql',
      '0007_no_estacao.sql',
      '0008_produtos.sql',
    ]);
  });

  it('recusa migration já aplicada que mudou', async () => {
    const nome = '0003_papeis_padrao.sql';
    const { checksum } = await um<{ checksum: string }>(
      'select checksum from schema_migracao where nome = $1',
      [nome],
    );
    await db.c.query(`update schema_migracao set checksum = 'x' where nome = $1`, [nome]);
    await expect(migrar(db.c)).rejects.toThrow(/foi alterada/);
    await db.c.query('update schema_migracao set checksum = $1 where nome = $2', [checksum, nome]);
  });

  it('gera UUID v7', async () => {
    const { id } = await um<{ id: string }>('select uuid_generate_v7()::text as id');
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]/);
  });

  it('a semente traz 5 papéis e 15 permissões, fora do outbox', async () => {
    expect((await um<{ n: string }>('select count(*) n from papel')).n).toBe('5');
    expect((await um<{ n: string }>('select count(*) n from permissao')).n).toBe('15');
    const { n } = await um<{ n: string }>(
      `select count(*) n from sync_outbox where entidade in ('papel', 'permissao', 'papel_permissao')`,
    );
    expect(n).toBe('0');
  });

  it('gravação local: versão 1, origem = este nó e outbox para os dois lados', async () => {
    const u = await um<{ id: string; versao: string; origem_no_id: string }>(
      `insert into unidade (codigo, nome) values ('piloto', 'Unidade piloto') returning *`,
    );
    expect(u.versao).toBe('1');
    expect(u.origem_no_id).toBe(NO_UNIDADE);
    const o = await um<{ operacao: string; sobe: boolean; desce: boolean; recebido_de: string }>(
      'select * from sync_outbox where registro_id = $1',
      [u.id],
    );
    expect(o).toMatchObject({ operacao: 'INSERT', sobe: true, desce: true, recebido_de: 'local' });

    await db.c.query(`update unidade set nome = 'Piloto' where id = $1`, [u.id]);
    const depois = await um<{ versao: string }>('select versao from unidade where id = $1', [u.id]);
    expect(depois.versao).toBe('2');
    const { n } = await um<{ n: string }>(
      'select count(*) n from sync_outbox where registro_id = $1',
      [u.id],
    );
    expect(n).toBe('2');
  });

  it('não deixa apagar: a exclusão é lógica', async () => {
    await expect(db.c.query(`delete from unidade where codigo = 'piloto'`)).rejects.toThrow(
      /exclusão física/,
    );
  });

  it('envase recebido de uma estação sobe ao global e não desce, mantendo a versão de origem', async () => {
    const u = await um<{ id: string }>(`select id from unidade where codigo = 'piloto'`);
    const ids = await um<{
      est: string;
      clp: string;
      prod: string;
      emb: string;
      op: string;
      val: string;
      usr: string;
    }>(
      `with clp as (insert into clp (unidade_id, nome, endereco) values ($1, 'CLP 1', '192.168.0.10') returning id),
            est as (insert into estacao (unidade_id, codigo, nome, clp_id, posicao_central)
                    select $1, 'est-01', 'Estação 1', id, 1 from clp returning id),
            prod as (insert into produto (unidade_id, codigo, descricao, tipo) values ($1, 'P1', 'Produto', 'granel') returning id),
            emb as (insert into produto (unidade_id, codigo, descricao, tipo) values ($1, 'E1', 'Frasco 1 L', 'embalagem') returning id),
            op as (insert into ordem_producao (unidade_id, codigo, produto_final_id, quantidade, status)
                   select $1, 'OP-1', id, 100, 'liberada' from prod returning id),
            val as (insert into valvula (clp_id, id_global, nome) select id, 1, 'V1' from clp returning id),
            usr as (insert into usuario (codigo, nome) values ('123', 'Operador') returning id)
       select est.id est, clp.id clp, prod.id prod, emb.id emb, op.id op, val.id val, usr.id usr
       from est, clp, prod, emb, op, val, usr`,
      [u.id],
    );

    await db.c.query('begin');
    await db.c.query(`set local envase.sync_origem = 'filho'`);
    const p = await um<{ id: string; versao: string; origem_no_id: string }>(
      `insert into producao (id, origem_no_id, versao, estacao_id, ordem_producao_id, produto_id, embalagem_id,
                             valvula_id, operador_id, peso_alvo, peso_envasado, status, op_codigo)
       values (uuid_generate_v7(), $1, 3, $2, $3, $4, $5, $6, $7, 1, 1.002, 'concluido', 'OP-1') returning *`,
      [NO_ESTACAO, ids.est, ids.op, ids.prod, ids.emb, ids.val, ids.usr],
    );
    await db.c.query('commit');

    expect(p.versao).toBe('3');
    expect(p.origem_no_id).toBe(NO_ESTACAO);
    const o = await um<{ sobe: boolean; desce: boolean; recebido_de: string }>(
      'select * from sync_outbox where registro_id = $1',
      [p.id],
    );
    expect(o).toMatchObject({ sobe: true, desce: false, recebido_de: 'filho' });
  });

  it('uma OP tem no máximo uma reserva aberta', async () => {
    const { op, est } = await um<{ op: string; est: string }>(
      `select (select id from ordem_producao where codigo = 'OP-1') op, (select id from estacao where codigo = 'est-01') est`,
    );
    await db.c.query('insert into reserva_op (ordem_producao_id, estacao_id) values ($1, $2)', [
      op,
      est,
    ]);
    await expect(
      db.c.query('insert into reserva_op (ordem_producao_id, estacao_id) values ($1, $2)', [
        op,
        est,
      ]),
    ).rejects.toThrow(/reserva_op_aberta/);
  });
});

describe.skipIf(!disponivel)('schema no nó estação', () => {
  let db: Awaited<ReturnType<typeof bancoNovo>>;
  beforeAll(async () => {
    db = await bancoNovo('estacao');
  });
  afterAll(async () => db?.fim());

  it('cadastro recebido da unidade não volta para ela nem desce', async () => {
    await db.c.query('begin');
    await db.c.query(`set local envase.sync_origem = 'pai'`);
    const r = await db.c.query<{ id: string }>(
      `insert into unidade (id, origem_no_id, versao, codigo, nome)
       values (uuid_generate_v7(), $1, 7, 'piloto', 'Piloto') returning id`,
      [NO_UNIDADE],
    );
    await db.c.query('commit');
    const o = await db.c.query('select 1 from sync_outbox where registro_id = $1', [r.rows[0]!.id]);
    expect(o.rowCount).toBe(0);
    const v = await db.c.query<{ versao: string }>('select versao from unidade where id = $1', [
      r.rows[0]!.id,
    ]);
    expect(v.rows[0]!.versao).toBe('7');
  });

  it('o que a estação cria só sobe', async () => {
    const r = await db.c.query<{ id: string }>(
      `insert into evento (tipo, dados) values ('login', '{"ok": true}') returning id`,
    );
    const o = await db.c.query<{ sobe: boolean; desce: boolean }>(
      'select sobe, desce from sync_outbox where registro_id = $1',
      [r.rows[0]!.id],
    );
    expect(o.rows[0]).toEqual({ sobe: true, desce: false });
  });

  it('sem identidade configurada, recusa gravar', async () => {
    await db.c.query('begin');
    try {
      await db.c.query('delete from no_local');
      await expect(db.c.query(`insert into evento (tipo) values ('x')`)).rejects.toThrow(
        /no_local/,
      );
    } finally {
      await db.c.query('rollback');
    }
  });

  it('recusa trocar o NODE_ID sem pedir, e troca com trocar', async () => {
    const outro = '0190a000-0000-7000-8000-0000000000ff';
    await expect(configurarNo(db.c, { noId: outro, tipo: 'estacao' })).rejects.toThrow(/já é o nó/);
    await configurarNo(db.c, { noId: NO_ESTACAO, tipo: 'estacao' }); // mesmo valor: ok
    await configurarNo(db.c, { noId: outro, tipo: 'estacao' }, { trocar: true });
    const r = await db.c.query<{ no_id: string }>('select no_id from no_local');
    expect(r.rows[0]!.no_id).toBe(outro);
    await configurarNo(db.c, { noId: NO_ESTACAO, tipo: 'estacao' }, { trocar: true });
  });

  it('migra e configura com um usuário sem superusuário (como na IHM)', async () => {
    const sufixo = Math.random().toString(36).slice(2, 10);
    const papel = `envase_p_${sufixo}`;
    const nome = `envase_t_${sufixo}`;
    const admin = new pg.Client({ connectionString: URL_ADMIN });
    await admin.connect();
    await admin.query(`create role ${papel} login password 'x'`);
    await admin.query(`create database ${nome} owner ${papel}`);
    const url = new URL(URL_ADMIN);
    url.username = papel;
    url.password = 'x';
    url.pathname = `/${nome}`;
    const c = new pg.Client({ connectionString: url.toString() });
    await c.connect();
    try {
      await migrar(c);
      await configurarNo(c, { noId: NO_ESTACAO, tipo: 'estacao' });
      const r = await c.query<{ origem_no_id: string }>(
        `insert into evento (tipo) values ('x') returning origem_no_id`,
      );
      expect(r.rows[0]!.origem_no_id).toBe(NO_ESTACAO);
    } finally {
      await c.end();
      await admin.query(`drop database ${nome}`);
      await admin.query(`drop role ${papel}`);
      await admin.end();
    }
  });
});
