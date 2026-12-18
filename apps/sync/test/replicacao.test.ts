import { configurarNo, migrar } from '@envase/migrations';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { semear } from '../../core/test/semente.js';
import { DescidaFilho, DescidaPai, RecepcaoFilhos, Subida } from '../src/agente.js';
import { aplicar, cursor, destinoDoNo, itensDescida, pendentesSubida } from '../src/banco.js';
import { BrokerMemoria } from './broker.js';

// Dois bancos do Postgres de desenvolvimento (npm run db:up): uma unidade e uma estação.
const URL_ADMIN = process.env.TEST_DATABASE_URL ?? 'postgres://envase:envase@localhost:5433/envase';
const NO_UNIDADE = '0190a000-0000-7000-8000-0000000000a1';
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
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function ate(cond: () => Promise<boolean>, ms = 3000): Promise<void> {
  const fim = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > fim) throw new Error('condição não atingida');
    await esperar(20);
  }
}

describe.skipIf(!disponivel)('replicação estação ⇄ unidade', () => {
  let admin: pg.Client;
  const nomes: string[] = [];
  let unidade: pg.Pool;
  let estacao: pg.Pool;

  async function banco(noId: string, tipo: 'unidade' | 'estacao'): Promise<pg.Pool> {
    const nome = `envase_t_${Math.random().toString(36).slice(2, 10)}`;
    nomes.push(nome);
    await admin.query(`create database ${nome}`);
    const url = new URL(URL_ADMIN);
    url.pathname = `/${nome}`;
    const pool = new pg.Pool({ connectionString: url.toString(), max: 3 });
    const c = await pool.connect();
    await migrar(c);
    await configurarNo(c, { noId, tipo });
    c.release();
    return pool;
  }

  const um = async (db: pg.Pool, sql: string, p: unknown[] = []) =>
    (await db.query(sql, p)).rows[0];
  const conta = async (db: pg.Pool, sql: string, p: unknown[] = []) =>
    Number((await db.query(sql, p)).rows[0].n);

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: URL_ADMIN });
    await admin.connect();
    unidade = await banco(NO_UNIDADE, 'unidade');
    estacao = await banco(NO_ESTACAO, 'estacao');
    await semear(unidade); // cadastro da unidade: gravação local, vai para o outbox a descer
    // O nó da estação é a "acido" (como o envase-estacao-mqtt registra na instalação).
    await unidade.query(
      `insert into no_sistema (id, tipo, unidade_id, estacao_codigo)
       select $1, 'estacao', id, 'acido' from unidade where codigo = 'u1'`,
      [NO_ESTACAO],
    );
  });

  afterAll(async () => {
    await unidade?.end();
    await estacao?.end();
    for (const n of nomes) await admin.query(`drop database if exists ${n}`);
    await admin?.end();
  });

  it('a estação vazia puxa o cadastro da unidade, em páginas, com ids, versões e origem', async () => {
    const broker = new BrokerMemoria();
    const pai = new DescidaPai(unidade, broker.cliente(), NO_UNIDADE, 'u1');
    await pai.iniciar();
    const filho = new DescidaFilho(estacao, broker.cliente(), NO_ESTACAO, 'u1', { lote: 5 });
    await filho.puxar();
    pai.parar();

    const total = await conta(unidade, 'select count(*) as n from sync_outbox where desce');
    expect(total).toBeGreaterThan(20);
    expect(await cursor(estacao, NO_UNIDADE)).toBe(
      Number((await um(unidade, 'select max(seq) as s from sync_outbox where desce')).s),
    );
    for (const t of [
      'unidade',
      'estacao',
      'produto',
      'ordem_producao',
      'valvula',
      'valvula_produto',
      'reserva_op',
    ]) {
      const naUnidade = await conta(unidade, `select count(*) as n from ${t}`);
      expect(await conta(estacao, `select count(*) as n from ${t}`), t).toBe(naUnidade);
    }
    const u = await um(
      estacao,
      `select nome, versao, origem_no_id from usuario where codigo = 'C100'`,
    );
    expect(u).toEqual({ nome: 'Ana', versao: '1', origem_no_id: NO_UNIDADE });
    // Usuários e atribuições só onde valem: a Bia opera na alcalinos e não desce para a acido.
    const nomes = (await estacao.query('select nome from usuario order by nome')).rows;
    expect(nomes.map((l) => l.nome)).toEqual(['Ana', 'Caio', 'Duda']);
    expect(await conta(estacao, 'select count(*) as n from atribuicao')).toBe(3);
    // O que veio do pai não volta para ele, e a estação não tem filhos: outbox vazio.
    expect(await conta(estacao, 'select count(*) as n from sync_outbox')).toBe(0);
  });

  it('escopo da descida: quem ganha acesso depois chega; nó sem registro não recebe usuários; ninguém pede pelo outro', async () => {
    const BIA = '0190a000-0000-7000-8000-000000000011';
    const ACIDO = '0190a000-0000-7000-8000-000000000003';
    const broker = new BrokerMemoria();
    const pai = new DescidaPai(unidade, broker.cliente(), NO_UNIDADE, 'u1');
    await pai.iniciar();
    const filho = new DescidaFilho(estacao, broker.cliente(), NO_ESTACAO, 'u1', { lote: 3 });
    await filho.puxar();
    expect(await conta(estacao, `select count(*) as n from usuario where id = $1`, [BIA])).toBe(0);

    // Mudanças de quem não vale aqui não descem, mas o cursor anda.
    await unidade.query(`update usuario set nome = 'Bia S.' where id = $1`, [BIA]);
    await filho.puxar();
    expect(await cursor(estacao, NO_UNIDADE)).toBe(
      Number((await um(unidade, 'select max(seq) as s from sync_outbox where desce')).s),
    );
    expect(await conta(estacao, `select count(*) as n from usuario where id = $1`, [BIA])).toBe(0);

    // A Bia ganha um papel na acido: desce a atribuição e o usuário (como está agora).
    const papel = (await um(unidade, `select id from papel where nome = 'Operador'`)).id;
    await unidade.query(
      `insert into atribuicao (usuario_id, papel_id, escopo_tipo, escopo_id) values ($1, $2, 'estacao', $3)`,
      [BIA, papel, ACIDO],
    );
    await filho.puxar();
    expect((await um(estacao, `select nome from usuario where id = $1`, [BIA]))?.nome).toBe(
      'Bia S.',
    );
    expect(
      await conta(estacao, `select count(*) as n from atribuicao where usuario_id = $1`, [BIA]),
    ).toBe(1);

    // Nó sem registro: o resto desce, usuários e atribuições não.
    const outro = '0190a000-0000-7000-8000-0000000000e9';
    const pedido = (no: string) => ({
      ts: Date.now(),
      msg_id: crypto.randomUUID(),
      no_id: no,
      desde_seq: 0,
      limite: 1000,
    });
    const r = (await pai.responder(pedido(outro), `sync/resp/${outro}`)) as {
      itens: { entidade: string }[];
      ate_seq: number;
      ultimo_seq: number;
    };
    expect(r.itens.length).toBeGreaterThan(10);
    expect(r.itens.some((i) => i.entidade === 'usuario' || i.entidade === 'atribuicao')).toBe(
      false,
    );
    expect(r.ate_seq).toBe(r.ultimo_seq);
    // Pedido em nome de outro nó, com a resposta no próprio tópico: recusado.
    await expect(pai.responder(pedido(NO_ESTACAO), `sync/resp/${outro}`)).rejects.toThrow(
      /tópico de resposta/,
    );
    pai.parar();
  });

  it('reserva liberada por quem não vale aqui desce sem o usuário, e a descida não trava', async () => {
    const broker = new BrokerMemoria();
    const pai = new DescidaPai(unidade, broker.cliente(), NO_UNIDADE, 'u1');
    await pai.iniciar();
    const filho = new DescidaFilho(estacao, broker.cliente(), NO_ESTACAO, 'u1', { lote: 3 });
    await filho.puxar();

    // Um operador só da alcalinos libera uma reserva de lá (ex.: cancelou a OP).
    const alcalinos = (await um(unidade, `select id from estacao where codigo = 'alcalinos'`)).id;
    const papel = (await um(unidade, `select id from papel where nome = 'Operador'`)).id;
    const so = (
      await um(
        unidade,
        `insert into usuario (codigo, nome) values ('C-ALC', 'Só Alcalinos') returning id`,
      )
    ).id;
    await unidade.query(
      `insert into atribuicao (usuario_id, papel_id, escopo_tipo, escopo_id) values ($1, $2, 'estacao', $3)`,
      [so, papel, alcalinos],
    );
    const op = (await um(unidade, `select id from ordem_producao order by codigo limit 1`)).id;
    const reserva = (
      await um(
        unidade,
        `insert into reserva_op (ordem_producao_id, estacao_id, fim, liberada_por)
         values ($1, $2, now(), $3) returning id`,
        [op, alcalinos, so],
      )
    ).id;
    // A Ana (unidade) libera outra: ela vale na acido, então desce com ela.
    const ana = (await um(unidade, `select id from usuario where codigo = 'C100'`)).id;
    const daAna = (
      await um(
        unidade,
        `insert into reserva_op (ordem_producao_id, estacao_id, fim, liberada_por)
         values ($1, $2, now(), $3) returning id`,
        [op, alcalinos, ana],
      )
    ).id;

    await filho.puxar();
    pai.parar();
    expect(await cursor(estacao, NO_UNIDADE)).toBe(
      Number((await um(unidade, 'select max(seq) as s from sync_outbox where desce')).s),
    );
    const linha = (id: string) =>
      um(estacao, `select liberada_por, fim is not null as fim from reserva_op where id = $1`, [
        id,
      ]);
    expect(await linha(reserva)).toEqual({ liberada_por: null, fim: true });
    expect(await linha(daAna)).toEqual({ liberada_por: ana, fim: true });
    expect(await conta(estacao, `select count(*) as n from usuario where id = $1`, [so])).toBe(0);
    // Na unidade a linha fica com quem liberou.
    expect(
      (await um(unidade, `select liberada_por from reserva_op where id = $1`, [reserva]))
        .liberada_por,
    ).toBe(so);
  });

  it('linha que aponta para um usuário criado depois (página seguinte): o usuário vai antes', async () => {
    const broker = new BrokerMemoria();
    const pai = new DescidaPai(unidade, broker.cliente(), NO_UNIDADE, 'u1');
    await pai.iniciar();
    await new DescidaFilho(estacao, broker.cliente(), NO_ESTACAO, 'u1').puxar();

    // A reserva nasce antes do usuário que depois a libera; a linha desce como está agora.
    const acido = (await um(unidade, `select id from estacao where codigo = 'acido'`)).id;
    const u1 = (await um(unidade, `select id from unidade where codigo = 'u1'`)).id;
    const op = (
      await um(
        unidade,
        `select id from ordem_producao o where not exists (
           select 1 from reserva_op r where r.ordem_producao_id = o.id and r.fim is null)
         order by codigo limit 1`,
      )
    ).id;
    const reserva = (
      await um(
        unidade,
        `insert into reserva_op (ordem_producao_id, estacao_id) values ($1, $2) returning id`,
        [op, acido],
      )
    ).id;
    const novo = (
      await um(unidade, `insert into usuario (codigo, nome) values ('C-NOVO', 'Novo') returning id`)
    ).id;
    const papel = (await um(unidade, `select id from papel where nome = 'Operador'`)).id;
    await unidade.query(
      `insert into atribuicao (usuario_id, papel_id, escopo_tipo, escopo_id) values ($1, $2, 'unidade', $3)`,
      [novo, papel, u1],
    );
    await unidade.query(`update reserva_op set fim = now(), liberada_por = $2 where id = $1`, [
      reserva,
      novo,
    ]);

    // Uma página por item: a da reserva já leva o usuário.
    await new DescidaFilho(estacao, broker.cliente(), NO_ESTACAO, 'u1', { lote: 1 }).puxar();
    pai.parar();
    expect(
      (await um(estacao, `select liberada_por from reserva_op where id = $1`, [reserva]))
        .liberada_por,
    ).toBe(novo);
    expect((await um(estacao, `select nome from usuario where id = $1`, [novo])).nome).toBe('Novo');

    // Sem filtro de destino (o global), idem.
    const { itens } = await itensDescida(
      unidade,
      Number(
        (
          await um(
            unidade,
            `select seq from sync_outbox where entidade = 'reserva_op' and registro_id = $1 order by seq limit 1`,
            [reserva],
          )
        ).seq,
      ) - 1,
      1,
      null,
    );
    expect(itens.map((i) => i.entidade)).toEqual(['usuario', 'reserva_op']);
  });

  it('o que a estação muda (fechar a reserva) desce para as outras; lote com a reserva nova antes do fechamento da anterior', async () => {
    const broker = new BrokerMemoria();
    const pai = new DescidaPai(unidade, broker.cliente(), NO_UNIDADE, 'u1');
    await pai.iniciar();
    const puxar = () => new DescidaFilho(estacao, broker.cliente(), NO_ESTACAO, 'u1').puxar();
    await puxar();
    const acido = (await um(unidade, `select id from estacao where codigo = 'acido'`)).id;
    const semReserva = async () =>
      (
        await um(
          unidade,
          `select id from ordem_producao o where not exists (
             select 1 from reserva_op r where r.ordem_producao_id = o.id and r.fim is null)
           order by codigo limit 1`,
        )
      ).id;
    const abrir = async (op: string) =>
      (
        await um(
          unidade,
          `insert into reserva_op (ordem_producao_id, estacao_id) values ($1, $2) returning id`,
          [op, acido],
        )
      ).id as string;
    const fim = async (db: pg.Pool, id: string) =>
      (await um(db, `select fim is not null as f from reserva_op where id = $1`, [id])).f;

    // A estação fecha a reserva (Cancelar OP) e sobe a mudança; a unidade a aplica e ela
    // fica marcada para descer (antes parava na unidade).
    const op = await semReserva();
    const a = await abrir(op);
    await puxar();
    await estacao.query(`update reserva_op set fim = now() where id = $1`, [a]);
    const subida = (await pendentesSubida(estacao, 100)).filter((i) => i.registro_id === a);
    await aplicar(unidade, NO_ESTACAO, 'filho', subida);
    expect(await fim(unidade, a)).toBe(true);
    const desce = await um(
      unidade,
      `select desce, recebido_de from sync_outbox where registro_id = $1 order by seq desc limit 1`,
      [a],
    );
    expect(desce).toEqual({ desce: true, recebido_de: 'filho' });
    // A unidade abre outra reserva da OP; a estação recebe o próprio fechamento de volta
    // (mesma versão: ignorado) e a reserva nova, sem travar.
    const b = await abrir(op);
    await puxar();
    expect(await fim(estacao, b)).toBe(false);

    // Lote fora de ordem (o reparo da 0013 põe o fechamento no fim): a reserva nova esbarra
    // em reserva_op_aberta, volta para o fim e entra depois do fechamento da anterior.
    const op2 = await semReserva();
    const c = await abrir(op2);
    await puxar();
    const antes = await cursor(estacao, NO_UNIDADE);
    await unidade.query(`update reserva_op set fim = now() where id = $1`, [c]);
    const d = await abrir(op2);
    const { itens } = await itensDescida(unidade, antes, 1000, null);
    const lote = itens.filter((i) => i.registro_id === c || i.registro_id === d).reverse();
    expect(lote.map((i) => i.registro_id)).toEqual([d, c]);
    await aplicar(estacao, NO_UNIDADE, 'pai', lote);
    expect(await fim(estacao, c)).toBe(true);
    expect(await fim(estacao, d)).toBe(false);
    pai.parar();
  });

  it('IHM registrada antes da estação existir: ao cadastrar a estação, os usuários de antes descem', async () => {
    const NO_NOVA = '0190a000-0000-7000-8000-0000000000e7';
    const u1 = (await um(unidade, `select id from unidade where codigo = 'u1'`)).id;
    await unidade.query(
      `insert into no_sistema (id, tipo, unidade_id, estacao_codigo) values ($1, 'estacao', $2, 'nova')`,
      [NO_NOVA, u1],
    );
    expect(await destinoDoNo(unidade, NO_NOVA)).toBeNull();
    const ultimo = async () =>
      Number((await um(unidade, 'select max(seq) as s from sync_outbox where desce')).s);
    let desde = await ultimo();

    // Um usuário da unidade inteira, gravado enquanto a estação "nova" não existe: o nó
    // desconhecido não recebe usuários, e a fila anda.
    const papel = (await um(unidade, `select id from papel where nome = 'Operador'`)).id;
    const quem = (
      await um(
        unidade,
        `insert into usuario (codigo, nome) values ('C-ANTES', 'Antes') returning id`,
      )
    ).id;
    await unidade.query(
      `insert into atribuicao (usuario_id, papel_id, escopo_tipo, escopo_id) values ($1, $2, 'unidade', $3)`,
      [quem, papel, u1],
    );
    const antes = await itensDescida(unidade, desde, 1000, 'desconhecido');
    expect(antes.itens.some((i) => i.entidade === 'usuario')).toBe(false);
    desde = antes.ateSeq;

    // A estação é cadastrada: os acessos que valem nela voltam à fila, com o usuário atual.
    await unidade.query(
      `insert into estacao (unidade_id, codigo, nome) values ($1, 'nova', 'Nova')`,
      [u1],
    );
    const destino = await destinoDoNo(unidade, NO_NOVA);
    expect(destino).not.toBeNull();
    const { itens } = await itensDescida(unidade, desde, 1000, destino);
    expect(itens.find((i) => i.entidade === 'usuario' && i.registro_id === quem)).toMatchObject({
      payload: { nome: 'Antes' },
    });
    expect(itens.some((i) => i.entidade === 'atribuicao' && i.payload.usuario_id === quem)).toBe(
      true,
    );

    // Uma IHM registrada depois, para uma estação que já existe, também dispara o reenvio.
    desde = await ultimo();
    await unidade.query(
      `insert into no_sistema (tipo, unidade_id, estacao_codigo) values ('estacao', $1, 'nova')`,
      [u1],
    );
    expect(await ultimo()).toBeGreaterThan(desde);

    // A estação do teste (acido) fica em dia para os testes seguintes.
    const broker = new BrokerMemoria();
    const pai = new DescidaPai(unidade, broker.cliente(), NO_UNIDADE, 'u1');
    await pai.iniciar();
    await new DescidaFilho(estacao, broker.cliente(), NO_ESTACAO, 'u1').puxar();
    pai.parar();
  });

  it('item que aponta para um registro de página seguinte não trava a descida: espera e entra depois', async () => {
    const broker = new BrokerMemoria();
    const pai = new DescidaPai(unidade, broker.cliente(), NO_UNIDADE, 'u1');
    await pai.iniciar();
    const puxar = (lote: number) =>
      new DescidaFilho(estacao, broker.cliente(), NO_ESTACAO, 'u1', { lote }).puxar();
    await puxar(200);
    const u1 = (await um(unidade, `select id from unidade where codigo = 'u1'`)).id;

    // A estação nasce sem CLP; o CLP é cadastrado depois e ligado a ela. A linha atual da
    // estação (no item dela, mais antigo) já aponta para o CLP, que vem numa página seguinte.
    const est = (
      await um(
        unidade,
        `insert into estacao (unidade_id, codigo, nome) values ($1, 'pag', 'Pág') returning id`,
        [u1],
      )
    ).id;
    const clp = (
      await um(
        unidade,
        `insert into clp (unidade_id, nome, endereco) values ($1, 'CLP 2', '10.0.0.9') returning id`,
        [u1],
      )
    ).id;
    await unidade.query(`update estacao set clp_id = $2, posicao_central = 5 where id = $1`, [
      est,
      clp,
    ]);

    // Páginas de um item: a da estação espera (sync_pendente), a do CLP a destrava.
    const logs: string[] = [];
    const filho = new DescidaFilho(estacao, broker.cliente(), NO_ESTACAO, 'u1', {
      lote: 1,
      log: { info: () => undefined, erro: (m: string) => logs.push(m) },
    });
    await filho.puxar();
    pai.parar();
    expect(logs.some((m) => /esperando outro registro/.test(m))).toBe(true);
    expect(
      await um(estacao, `select clp_id, posicao_central from estacao where id = $1`, [est]),
    ).toEqual({ clp_id: clp, posicao_central: 5 });
    expect(await conta(estacao, 'select count(*) as n from sync_pendente')).toBe(0);
    expect(await cursor(estacao, NO_UNIDADE)).toBe(
      Number((await um(unidade, 'select max(seq) as s from sync_outbox where desce')).s),
    );
  });

  it('aplicar: o que espera fica em sync_pendente com o motivo, e versão nova do registro o substitui', async () => {
    const OUTRO = '0190a000-0000-7000-8000-0000000000e5';
    const fantasma = '0190a000-0000-7000-8000-0000000000ff';
    const u1 = (await um(unidade, `select id from unidade where codigo = 'u1'`)).id;
    const item = (versao: number, clp: string | null) => ({
      seq: 10 + versao,
      entidade: 'estacao',
      registro_id: '0190a000-0000-7000-8000-0000000000f1',
      operacao: 'UPDATE' as const,
      versao,
      payload: {
        id: '0190a000-0000-7000-8000-0000000000f1',
        origem_no_id: OUTRO,
        versao,
        unidade_id: u1,
        codigo: 'fantasma',
        nome: 'Fantasma',
        tipo: 'completa',
        clp_id: clp,
        posicao_central: clp ? 1 : null,
        ativa: true,
      },
    });
    const r = await aplicar(estacao, OUTRO, 'pai', [item(1, fantasma)]);
    expect(r).toMatchObject({ cursor: 11, aplicados: 0, pendentes: 1 });
    expect(r.erroPendente).toMatch(/foreign key|chave estrangeira/);
    // Chega a versão 2 sem o CLP: entra, e a pendente (mais velha) sai.
    const r2 = await aplicar(estacao, OUTRO, 'pai', [item(2, null)]);
    expect(r2).toMatchObject({ cursor: 12, pendentes: 0 });
    expect((await um(estacao, `select versao from estacao where codigo = 'fantasma'`)).versao).toBe(
      '2',
    );
  });

  it('aplicar de novo é inofensivo, e uma alteração na unidade desce com a versão nova', async () => {
    const destino = await destinoDoNo(unidade, NO_ESTACAO);
    expect(destino).toMatchObject({ estacaoId: '0190a000-0000-7000-8000-000000000003' });
    const { itens } = await itensDescida(unidade, 0, 1000, destino);
    const r = await aplicar(estacao, NO_UNIDADE, 'pai', itens);
    expect(r.aplicados).toBe(0);
    // Mesmo sem o cursor (reaplicação forçada), a versão igual não sobrescreve.
    await estacao.query('update sync_cursor set ultimo_seq = 0');
    const r2 = await aplicar(estacao, NO_UNIDADE, 'pai', itens);
    expect(r2).toMatchObject({ aplicados: 0, ignorados: itens.length });

    await unidade.query(`update produto set descricao = 'Ácido 32%' where codigo = 'P-ACIDO'`);
    const broker = new BrokerMemoria();
    const pai = new DescidaPai(unidade, broker.cliente(), NO_UNIDADE, 'u1', { avisoMs: 20 });
    const filho = new DescidaFilho(estacao, broker.cliente(), NO_ESTACAO, 'u1', {
      intervaloMs: 60_000,
    });
    await pai.iniciar();
    await filho.iniciar(); // o aviso retido da unidade dispara a descida
    await ate(
      async () =>
        (await um(estacao, `select versao from produto where codigo = 'P-ACIDO'`)).versao === '2',
    );
    expect(
      (await um(estacao, `select descricao from produto where codigo = 'P-ACIDO'`)).descricao,
    ).toBe('Ácido 32%');
    pai.parar();
    filho.parar();
  });

  it('a produção sobe da estação, a unidade aplica, repassa ao global e confirma', async () => {
    await estacao.query(`
      insert into producao (id, estacao_id, ordem_producao_id, produto_id, embalagem_id, valvula_id, operador_id, peso_alvo, op_codigo)
      values ('0190a000-0000-7000-8000-0000000000f1', '0190a000-0000-7000-8000-000000000003',
              '0190a000-0000-7000-8000-000000000030', '0190a000-0000-7000-8000-000000000020',
              '0190a000-0000-7000-8000-000000000021', '0190a000-0000-7000-8000-000000000040',
              '0190a000-0000-7000-8000-000000000010', 5, 'OP1');
      update producao set status = 'concluido', peso_envasado = 5.004, fim = now()
       where id = '0190a000-0000-7000-8000-0000000000f1';`);
    const broker = new BrokerMemoria();
    await new RecepcaoFilhos(unidade, broker.cliente(), NO_UNIDADE).iniciar();
    const subida = new Subida(estacao, broker.cliente(), NO_ESTACAO, { intervaloMs: 60_000 });
    await subida.iniciar();
    await ate(
      async () =>
        (await conta(
          estacao,
          'select count(*) as n from sync_outbox where enviado_pai_em is null',
        )) === 0,
    );
    subida.parar();

    const p = await um(
      unidade,
      `select status, peso_envasado::float as peso, versao, origem_no_id from producao where id = '0190a000-0000-7000-8000-0000000000f1'`,
    );
    expect(p).toEqual({ status: 'concluido', peso: 5.004, versao: '2', origem_no_id: NO_ESTACAO });
    // Na unidade, o que veio da estação entra no outbox para subir ao global, e não desce.
    const out = await unidade.query(
      `select recebido_de, sobe, desce, versao from sync_outbox where entidade = 'producao' order by seq`,
    );
    expect(out.rows).toEqual([
      { recebido_de: 'filho', sobe: true, desce: false, versao: '1' },
      { recebido_de: 'filho', sobe: true, desce: false, versao: '2' },
    ]);
    expect(await cursor(unidade, NO_ESTACAO)).toBeGreaterThan(0);
  });

  it('confirmação perdida: a estação reenvia e a unidade não duplica', async () => {
    await estacao.query(
      `insert into evento (estacao_id, tipo) values ('0190a000-0000-7000-8000-000000000003', 'teste_reenvio')`,
    );
    const broker = new BrokerMemoria();
    let perdidas = 0;
    broker.descartar = (t) => t.startsWith('sync/ack/') && perdidas++ === 0; // perde o 1º ack
    await new RecepcaoFilhos(unidade, broker.cliente(), NO_UNIDADE).iniciar();
    let agora = 0;
    const subida = new Subida(estacao, broker.cliente(), NO_ESTACAO, {
      intervaloMs: 60_000,
      ackTimeoutMs: 1000,
      agora: () => agora,
    });
    await subida.iniciar();
    await ate(async () => perdidas === 1);
    await esperar(50);
    expect(
      await conta(estacao, 'select count(*) as n from sync_outbox where enviado_pai_em is null'),
    ).toBe(1);
    agora += 1001;
    await subida.verificar(); // reenvia o mesmo lote
    await ate(
      async () =>
        (await conta(
          estacao,
          'select count(*) as n from sync_outbox where enviado_pai_em is null',
        )) === 0,
    );
    subida.parar();
    expect(
      await conta(unidade, `select count(*) as n from evento where tipo = 'teste_reenvio'`),
    ).toBe(1);
    expect(broker.entregues.filter((t) => t.startsWith('sync/up/'))).toHaveLength(2);
  });

  it('item gravado antes de uma coluna nova: insere com o default e o update mantém o local', async () => {
    const { itens } = await itensDescida(unidade, 0, 1000, null);
    const base = itens.find((i) => i.entidade === 'produto')!;
    const id = '0190a000-0000-7000-8000-0000000000f1';
    // Como no outbox de antes da 0008: sem a coluna origem.
    const antigo: Record<string, unknown> = { ...base.payload, id, codigo: 'P-ANTIGO', versao: 1 };
    delete antigo.origem;
    let seq = await cursor(estacao, NO_UNIDADE);
    const item = (payload: Record<string, unknown>, versao: number) => ({
      ...base,
      seq: ++seq,
      registro_id: id,
      versao,
      payload,
    });
    await aplicar(estacao, NO_UNIDADE, 'pai', [item(antigo, 1)]);
    expect(await um(estacao, `select origem from produto where id = $1`, [id])).toEqual({
      origem: 'manual',
    });
    await estacao.query(`update produto set origem = 'erp' where id = $1`, [id]);
    const r = await aplicar(estacao, NO_UNIDADE, 'pai', [
      item({ ...antigo, descricao: 'Antigo v3', versao: 3 }, 3),
    ]);
    expect(r.aplicados).toBe(1);
    expect(
      await um(estacao, `select origem, descricao, versao from produto where id = $1`, [id]),
    ).toEqual({ origem: 'erp', descricao: 'Antigo v3', versao: '3' });
  });

  it('estação nova recebe a linha como está agora: conversão de migration e lote fora de ordem', async () => {
    // Como uma migration: converte fora do outbox, sem mudar a versão.
    const c = await unidade.connect();
    await c.query('begin');
    await c.query(`set local envase.sync_origem = 'semente'`);
    await c.query(`update produto set descricao = 'Convertido' where codigo = 'P-ACIDO'`);
    await c.query('commit');
    c.release();
    const nova = await banco('0190a000-0000-7000-8000-0000000000e2', 'estacao');
    try {
      const { itens } = await itensDescida(unidade, 0, 1000, null);
      // Invertido: as OPs e estruturas chegam antes dos produtos, as válvulas antes da estação.
      const r = await aplicar(nova, NO_UNIDADE, 'pai', [...itens].reverse());
      expect(r.aplicados).toBeGreaterThan(0);
      expect(
        (await um(nova, `select descricao from produto where codigo = 'P-ACIDO'`)).descricao,
      ).toBe('Convertido');
      for (const t of ['produto', 'ordem_producao', 'valvula', 'estacao']) {
        expect(await conta(nova, `select count(*) as n from ${t}`)).toBe(
          await conta(unidade, `select count(*) as n from ${t}`),
        );
      }
    } finally {
      await nova.end();
    }
  });

  it('recusa entidade fora da replicação e não avança o cursor', async () => {
    const antes = await cursor(unidade, NO_ESTACAO);
    await expect(
      aplicar(unidade, NO_ESTACAO, 'filho', [
        {
          seq: antes + 1,
          entidade: 'no_local',
          registro_id: NO_ESTACAO,
          operacao: 'INSERT',
          versao: 1,
          payload: {},
        },
      ]),
    ).rejects.toThrow(/sem regra de replicação/);
    expect(await cursor(unidade, NO_ESTACAO)).toBe(antes);
  });
});
