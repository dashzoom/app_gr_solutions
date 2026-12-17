import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { silencioso } from '@envase/conector';
import { configurarNo, migrar } from '@envase/migrations';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { semear } from '../../core/test/semente.js';
import { dadosPg } from '../../web/src/banco.js';
import { diferencas } from '../src/auditoria.js';
import { GestaoPg } from '../src/banco.js';
import { HorariosPg } from '../src/horarios.js';
import { OpsPg } from '../src/ops.js';
import { ProdutosPg } from '../src/produtos.js';
import { garantirAdmin } from '../src/inicial.js';
import { Monitor, resumirHardware } from '../src/monitor.js';
import { criarServidor } from '../src/servidor.js';
import { Sessoes } from '../src/sessao.js';
import { Trafego, classificar } from '../src/trafego.js';

// Postgres de desenvolvimento (npm run db:up). Sem ele, os testes de banco são pulados.
const URL_ADMIN = process.env.TEST_DATABASE_URL ?? 'postgres://envase:envase@localhost:5433/envase';
const NO_UNIDADE = '0190a000-0000-7000-8000-0000000000a1';
const ESTACAO_ACIDO = '0190a000-0000-7000-8000-000000000003';
const VALVULA_3 = '0190a000-0000-7000-8000-000000000040';
const P_ACIDO = '0190a000-0000-7000-8000-000000000020';
const P_FINAL = '0190a000-0000-7000-8000-000000000022';
const E_5L = '0190a000-0000-7000-8000-000000000021';
const E_20L = '0190a000-0000-7000-8000-000000000023';
const ANA = '0190a000-0000-7000-8000-000000000010';
const BIA = '0190a000-0000-7000-8000-000000000011';
const OP3 = '0190a000-0000-7000-8000-000000000032';
const OP1 = '0190a000-0000-7000-8000-000000000030';
const OP2 = '0190a000-0000-7000-8000-000000000031';
const ESTACAO_ALCALINOS = '0190a000-0000-7000-8000-000000000004';
const P_FINAL20 = '0190a000-0000-7000-8000-000000000024';

describe('sessões', () => {
  it('confere a assinatura e a validade', () => {
    let agora = 1_000_000;
    const s = new Sessoes('x'.repeat(32), 60_000, () => agora);
    const t = s.criar('u1', true);
    expect(s.ler(t)).toMatchObject({ usuarioId: 'u1', trocarSenha: true });
    const [corpo, assinatura] = t.split('.');
    const outro = Buffer.from(
      JSON.stringify({ usuarioId: 'u2', expira: agora + 60_000, trocarSenha: false }),
    ).toString('base64url');
    expect(s.ler(`${outro}.${assinatura}`)).toBeNull();
    expect(new Sessoes('y'.repeat(32), 60_000, () => agora).ler(t)).toBeNull();
    expect(s.ler(`${corpo}`)).toBeNull();
    agora += 60_001;
    expect(s.ler(t)).toBeNull();
  });
});

describe('monitor MQTT', () => {
  it('classifica os tópicos', () => {
    expect(classificar('sync/up/no1')).toEqual({ tipo: 'sync', estacao: '' });
    expect(classificar('device/no1/cmd/reiniciar')).toEqual({ tipo: 'agente', estacao: '' });
    expect(classificar('u/u1/e/acido/balanca/estado')).toEqual({
      tipo: 'equipamento',
      estacao: 'acido',
    });
    expect(classificar('u/u1/e/acido/core/status').tipo).toBe('status');
    expect(classificar('u/u1/gestao/status')).toEqual({ tipo: 'status', estacao: '' });
    expect(classificar('u/u1/e/acido/agente/hardware').tipo).toBe('hardware');
    expect(classificar('u/u1/op/reserva').tipo).toBe('operacao');
    expect(classificar('u/u1/e/acido/core/resposta').tipo).toBe('operacao');
  });

  it('guarda as últimas, mascara segredos, desembrulha o espelho e avisa quem ouve', () => {
    let agora = 1000;
    const t = new Trafego('u1', 3, () => agora);
    const ouvidas: string[] = [];
    const largar = t.ouvir((m) => ouvidas.push(m.topico));
    t.receber(
      'sync/down/u1',
      Buffer.from(JSON.stringify({ linhas: [{ login: 'ana', senha_hash: 'x', pin_hash: null }] })),
    );
    expect(t.recentes()[0]!.dados).toEqual({
      linhas: [{ login: 'ana', senha_hash: '•••', pin_hash: null }],
    });
    agora = 2000;
    t.receber(
      'u/u1/e/acido/monitor/espelho',
      Buffer.from(
        JSON.stringify({ topico: 'u/u1/e/acido/balanca/estado', dados: { peso: 5 }, tamanho: 12 }),
      ),
    );
    const esp = t.recentes()[1]!;
    expect(esp).toMatchObject({
      topico: 'u/u1/e/acido/balanca/estado',
      origem: 'espelho',
      estacao: 'acido',
      tipo: 'equipamento',
      tamanho: 12,
      dados: { peso: 5 },
    });
    expect(t.ultimasDe('acido')).toEqual({ balanca: 2000 });
    t.receber('u/u1/e/acido/monitor/pedido', Buffer.from('{"ate":1}')); // o próprio pedido: fora
    t.receber('u/u1/e/acido/leitor/leitura', Buffer.from('texto puro'));
    t.receber('u/u1/e/acido/core/status', Buffer.from(''));
    t.receber('u/u1/e/acido/clp/estado', Buffer.alloc(20_000, 'a'));
    expect(t.recentes().map((m) => m.topico)).toEqual([
      'u/u1/e/acido/leitor/leitura',
      'u/u1/e/acido/core/status',
      'u/u1/e/acido/clp/estado',
    ]);
    expect(t.recentes()[2]!.dados).toMatchObject({ cortado: true });
    expect(ouvidas).toHaveLength(5);
    largar();
    t.limpar();
    expect(t.recentes()).toEqual([]);
  });
});

describe('monitor das estações', () => {
  it('guarda o status de cada serviço e o resumo do hardware', () => {
    const m = new Monitor('u1');
    m.receber('u/u1/e/acido/core/status', JSON.stringify({ estado: 'online', ts: 5 }));
    m.receber('u/u1/e/acido/balanca/status', JSON.stringify({ estado: 'offline', ts: 6 }));
    m.receber('u/u1/e/acido/agente/status', ''); // retido apagado: ignora
    m.receber(
      'u/u1/e/acido/agente/hardware',
      JSON.stringify({
        coletado_em: 9,
        equipamento: { hostname: 'ihm-1', uptime_s: 100 },
        versao: { commit: 'abc' },
        recursos: {
          cpu_pct: 12,
          ram_total_mb: 2000,
          ram_usada_mb: 500,
          discos: [
            { ponto: '/', total_mb: 100, usado_mb: 90 },
            { ponto: '/userdata', total_mb: 1000, usado_mb: 250 },
          ],
          temperaturas_c: { cpu: 51.2, gpu: 49 },
        },
      }),
    );
    const s = m.estacao('acido');
    expect(s.servicos).toEqual({
      core: { estado: 'online', desde: 5 },
      balanca: { estado: 'offline', desde: 6 },
    });
    expect(s.hardware).toMatchObject({
      hostname: 'ihm-1',
      temperatura_c: 51.2,
      ram_pct: 25,
      disco_pct: 25,
      cpu_pct: 12,
    });
    expect(m.estacao('outra')).toEqual({ servicos: {}, hardware: null });
    expect(resumirHardware({})?.temperatura_c).toBeNull();
  });
});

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

/** Navegador mínimo: guarda os cookies e não segue redirecionamentos. */
class Navegador {
  private cookies = new Map<string, string>();
  constructor(private readonly base: string) {}

  get cookie(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async pedir(caminho: string, form?: Record<string, string | string[]>) {
    let body: string | undefined;
    if (form) {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(form))
        for (const x of Array.isArray(v) ? v : [v]) p.append(k, x);
      body = p.toString();
    }
    const r = await fetch(this.base + caminho, {
      method: form ? 'POST' : 'GET',
      redirect: 'manual',
      headers: {
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      body,
    });
    for (const c of r.headers.getSetCookie()) {
      const [par] = c.split(';');
      const [k, ...v] = par!.split('=');
      if (/Max-Age=0/.test(c)) this.cookies.delete(k!);
      else this.cookies.set(k!, v.join('='));
    }
    return { status: r.status, local: r.headers.get('location'), html: await r.text() };
  }
}

const disponivel = await postgresDisponivel();
describe.skipIf(!disponivel)('gerenciamento da unidade', () => {
  let admin: pg.Client;
  let db: pg.Pool;
  let nome: string;
  let dados: GestaoPg;
  let servidor: Server;
  let base: string;
  const trafego = new Trafego('u1');
  const pedidos: { estacao: string; ate: number }[] = [];

  beforeAll(async () => {
    nome = `envase_t_${Math.random().toString(36).slice(2, 10)}`;
    admin = new pg.Client({ connectionString: URL_ADMIN });
    await admin.connect();
    await admin.query(`create database ${nome}`);
    const url = new URL(URL_ADMIN);
    url.pathname = `/${nome}`;
    const c = new pg.Client({ connectionString: url.toString() });
    await c.connect();
    await migrar(c);
    await configurarNo(c, { noId: NO_UNIDADE, tipo: 'unidade' });
    await semear(c);
    await c.end();
    db = new pg.Pool({ connectionString: url.toString(), max: 4 });
    dados = new GestaoPg(db, 'u1');
    const app = criarServidor({
      produtos: new ProdutosPg(db, dados),
      horarios: new HorariosPg(db, dados),
      ops: new OpsPg(db, dados),
      dados,
      sessoes: new Sessoes('s'.repeat(32), 3_600_000),
      monitor: new Monitor('u1'),
      trafego: {
        trafego,
        pedirEspelho: async (estacao, ate) => {
          pedidos.push({ estacao, ate });
        },
      },
      log: silencioso,
      operacaoUrl: 'http://127.0.0.1:8080/',
      versao: 'teste',
    });
    servidor = app.listen(0, '127.0.0.1');
    await new Promise((r) => servidor.once('listening', r));
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    servidor?.close();
    await db?.end();
    await admin?.query(`drop database if exists ${nome} with (force)`);
    await admin?.end();
  });

  const linhas = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows;

  it('admin inicial: criado uma vez, entra e é obrigado a trocar a senha', async () => {
    expect(await garantirAdmin(dados)).toBe(true);
    expect(await garantirAdmin(dados)).toBe(false);

    const n = new Navegador(base);
    expect((await n.pedir('/')).local).toBe('/login');
    expect((await n.pedir('/login', { login: 'admin', senha: 'errada' })).status).toBe(401);
    const login = await n.pedir('/login', { login: 'admin', senha: 'admin' });
    expect(login.local).toBe('/senha');
    expect((await n.pedir('/estacoes')).local).toBe('/senha');
    expect(
      (await n.pedir('/senha', { atual: 'admin', nova: 'admin', confirmacao: 'admin' })).status,
    ).toBe(400);
    const troca = await n.pedir('/senha', {
      atual: 'admin',
      nova: 'segredo1',
      confirmacao: 'segredo1',
    });
    expect(troca.local).toMatch(/^\/\?ok=/);
    const painel = await n.pedir('/');
    expect(painel.status).toBe(200);
    expect(painel.html).toContain('Ácido');
    expect(painel.html).toContain('Usuários'); // menu com a área de usuários

    const aud = await linhas(`select acao from auditoria order by ts`);
    expect(aud.map((a) => a.acao)).toEqual(
      expect.arrayContaining(['gestao.admin_inicial', 'login.falhou', 'login', 'senha.trocar']),
    );
  });

  async function entrarAdmin(): Promise<Navegador> {
    const n = new Navegador(base);
    expect((await n.pedir('/login', { login: 'admin', senha: 'segredo1' })).local).toBe('/');
    return n;
  }

  it('estações: cria, recusa código repetido e grava no outbox para descer', async () => {
    const n = await entrarAdmin();
    const r = await n.pedir('/estacoes', {
      codigo: 'peroxido',
      nome: 'Peróxido',
      tipo: 'completa',
      clp_id: '0190a000-0000-7000-8000-000000000002',
      posicao_central: '3',
      ativa: 'on',
    });
    expect(r.local).toMatch(/^\/estacoes\/[0-9a-f-]{36}\?ok=/);
    const [e] = await linhas(
      `select id, posicao_central, ativa from estacao where codigo = 'peroxido'`,
    );
    expect(e).toMatchObject({ posicao_central: 3, ativa: true });
    const out = await linhas(
      `select desce from sync_outbox where entidade = 'estacao' and registro_id = $1`,
      [e.id],
    );
    expect(out).toEqual([{ desce: true }]);

    const repetida = await n.pedir('/estacoes', {
      codigo: 'acido',
      nome: 'X',
      tipo: 'completa',
      clp_id: '',
      posicao_central: '',
    });
    expect(repetida.status).toBe(400);
    expect(repetida.html).toContain('Já existe uma estação com esse código');
    const posicao = await n.pedir(`/estacoes/${e.id}`, {
      codigo: 'peroxido',
      nome: 'Peróxido',
      tipo: 'completa',
      clp_id: '0190a000-0000-7000-8000-000000000002',
      posicao_central: '1',
    });
    expect(posicao.html).toContain('Essa posição do CLP já é de outra estação');
    const invalido = await n.pedir('/estacoes', {
      codigo: 'Com Espaço',
      nome: 'X',
      tipo: 'completa',
      clp_id: '',
      posicao_central: '',
    });
    expect(invalido.html).toContain('Código:');
  });

  it('produtos e embalagens da estação: deixa exatamente os marcados', async () => {
    const n = await entrarAdmin();
    const antigo = await n.pedir(`/estacoes/${ESTACAO_ACIDO}/embalagens`);
    expect(antigo.local).toBe(`/estacoes/${ESTACAO_ACIDO}/produtos`);
    await n.pedir(`/estacoes/${ESTACAO_ACIDO}/produtos`, { embalagem: [E_20L], acabado: P_FINAL });
    const ativas = await linhas(
      `select produto_id from estacao_embalagem where estacao_id = $1 and excluido_em is null`,
      [ESTACAO_ACIDO],
    );
    expect(ativas.map((l) => l.produto_id)).toEqual([E_20L]);
    const acabados = await linhas(
      `select produto_id from estacao_produto where estacao_id = $1 and excluido_em is null`,
      [ESTACAO_ACIDO],
    );
    expect(acabados.map((l) => l.produto_id)).toEqual([P_FINAL]);
    const tela = await n.pedir(`/estacoes/${ESTACAO_ACIDO}`);
    expect(tela.html).toContain('101-Y-003'); // a válvula da estação
    expect(tela.html).toContain('Ácido 30% 5 L');
    // embalagem no campo de acabado é recusada; nada muda
    const errado = await n.pedir(`/estacoes/${ESTACAO_ACIDO}/produtos`, { acabado: E_5L });
    expect(errado.status).toBe(400);
    await n.pedir(`/estacoes/${ESTACAO_ACIDO}/produtos`, { embalagem: [E_5L, E_20L] });
    const depois = await linhas(
      `select produto_id from estacao_embalagem where estacao_id = $1 and excluido_em is null order by produto_id`,
      [ESTACAO_ACIDO],
    );
    expect(depois.map((l) => l.produto_id)).toEqual([E_5L, E_20L]);
    expect(
      await linhas(`select 1 from estacao_produto where estacao_id = $1 and excluido_em is null`, [
        ESTACAO_ACIDO,
      ]),
    ).toHaveLength(0);
  });

  it('produtos: cadastra, recusa código repetido, estrutura do acabado e exclusão', async () => {
    const n = await entrarAdmin();
    const lista = await n.pedir('/produtos?tipo=embalagem');
    expect(lista.html).toContain('E-5L');
    expect(lista.html).not.toContain('P-ACIDO');
    const novo = await n.pedir('/produtos', {
      codigo: 'P-BASE',
      descricao: 'Base alcalina',
      tipo: 'granel',
      unidade_medida: '',
      peso_nominal: '',
      ativo: 'on',
    });
    expect(novo.local).toMatch(/^\/produtos\/[0-9a-f-]{36}\?ok=/);
    const [base] = await linhas(
      `select id, unidade_medida, origem from produto where codigo = 'P-BASE'`,
    );
    expect(base).toMatchObject({ unidade_medida: 'kg', origem: 'manual' });
    const repetido = await n.pedir('/produtos', {
      codigo: 'P-BASE',
      descricao: 'Outra',
      tipo: 'outro',
    });
    expect(repetido.status).toBe(400);
    expect(repetido.html).toContain('Já existe um produto com esse código');

    // estrutura do acabado: põe o granel e a embalagem; repetir troca a quantidade
    await n.pedir(`/produtos/${P_FINAL}/estrutura`, { componente_id: base.id, quantidade: '5,2' });
    await n.pedir(`/produtos/${P_FINAL}/estrutura`, { componente_id: E_5L, quantidade: '1' });
    await n.pedir(`/produtos/${P_FINAL}/estrutura`, { componente_id: base.id, quantidade: '5' });
    const estrutura = await linhas(
      `select componente_id, quantidade::float as q from produto_estrutura
        where produto_id = $1 and excluido_em is null order by quantidade`,
      [P_FINAL],
    );
    expect(estrutura).toEqual([
      { componente_id: E_5L, q: 1 },
      { componente_id: base.id, q: 5 },
    ]);
    const acabadoNaEstrutura = await n.pedir(`/produtos/${P_FINAL}/estrutura`, {
      componente_id: P_FINAL,
      quantidade: '1',
    });
    expect(acabadoNaEstrutura.html).toContain('Um acabado não entra na estrutura de outro');

    // em uso (na estrutura do P-FINAL): não troca o tipo nem exclui
    const tipo = await n.pedir(`/produtos/${base.id}`, {
      codigo: 'P-BASE',
      descricao: 'Base alcalina',
      tipo: 'embalagem',
      ativo: 'on',
    });
    expect(tipo.html).toContain('O tipo não muda enquanto o produto está em uso');
    const excluir = await n.pedir(`/produtos/${base.id}/excluir`, {});
    expect(excluir.html).toContain('desative em vez de excluir');
    const [linha] = await linhas(
      `select id from produto_estrutura where produto_id = $1 and componente_id = $2 and excluido_em is null`,
      [P_FINAL, base.id],
    );
    await n.pedir(`/produtos/${P_FINAL}/estrutura/${linha.id}/remover`, {});
    const fora = await n.pedir(`/produtos/${base.id}/excluir`, {});
    expect(fora.local).toMatch(/^\/produtos\?ok=/);
    const [excluido] = await linhas(
      `select excluido_em is not null as x from produto where id = $1`,
      [base.id],
    );
    expect(excluido.x).toBe(true);
    const aud = await linhas(
      `select acao from auditoria where entidade = 'produto' order by ts, acao`,
    );
    expect(aud.map((a) => a.acao)).toEqual(
      expect.arrayContaining(['produto.criar', 'produto.estrutura', 'produto.excluir']),
    );
  });

  it('válvulas: troca o granel fechando o vigente, com histórico; acabado não entra', async () => {
    const n = await entrarAdmin();
    await n.pedir('/produtos', {
      codigo: 'P-SODA',
      descricao: 'Soda 50%',
      tipo: 'granel',
      ativo: 'on',
    });
    const [soda] = await linhas(`select id from produto where codigo = 'P-SODA'`);
    const r = await n.pedir(`/valvulas/${VALVULA_3}/produto`, { produto_id: soda.id });
    expect(r.local).toMatch(new RegExp(`^/valvulas/${VALVULA_3}\\?ok=`));
    const vp = await linhas(
      `select produto_id, fim is null as atual, usuario_id is not null as com_usuario from valvula_produto
       where valvula_id = $1 order by inicio`,
      [VALVULA_3],
    );
    expect(vp.at(-1)).toEqual({ produto_id: soda.id, atual: true, com_usuario: true });
    expect(vp.filter((l) => l.atual)).toHaveLength(1);
    const tela = await n.pedir(`/valvulas/${VALVULA_3}`);
    expect(tela.html).toContain('P-ACIDO'); // no histórico
    expect(tela.html).toContain(`/estacoes/${ESTACAO_ACIDO}`); // volta para a estação
    await n.pedir(`/valvulas/${VALVULA_3}/produto`, { produto_id: P_ACIDO }); // volta para o teste do core
    const acabado = await n.pedir(`/valvulas/${VALVULA_3}/produto`, { produto_id: P_FINAL });
    expect(acabado.html).toContain('Produto não encontrado');
    const nova = await n.pedir(`/valvulas/nova?estacao=${ESTACAO_ACIDO}`);
    expect(nova.html).toContain(`value="${ESTACAO_ACIDO}" selected`);
  });

  it('crachá: QR com o código e código novo que invalida o anterior', async () => {
    const n = await entrarAdmin();
    const [bia] = await linhas(`select id, codigo from usuario where nome = 'Bia'`);
    const tela = await n.pedir(`/usuarios/${bia.id}/cracha`);
    expect(tela.status).toBe(200);
    expect(tela.html).toContain('<svg');
    expect(tela.html).toContain(bia.codigo);
    const r = await n.pedir(`/usuarios/${bia.id}/cracha`, {});
    expect(r.local).toMatch(new RegExp(`^/usuarios/${bia.id}/cracha\\?ok=`));
    const [depois] = await linhas(`select codigo from usuario where id = $1`, [bia.id]);
    expect(depois.codigo).toMatch(/^DZ[A-Z2-7]{16}$/);
    const [aud] = await linhas(
      `select antes, depois from auditoria where acao = 'usuario.cracha' and registro_id = $1`,
      [bia.id],
    );
    expect(aud).toEqual({
      antes: { codigo: `…${bia.codigo.slice(-4)}` },
      depois: { codigo: `…${depois.codigo.slice(-4)}` },
    });
  });

  it('grade de horários: primeira no passado, versões novas a partir de hoje, sobreposição e turno nos relatórios', async () => {
    const n = await entrarAdmin();
    const turnos = (l: [string, string, string, number[]][]) =>
      JSON.stringify(
        l.map(([nome, inicio, fim, dias]) => ({ nome, inicio, fim, dias, cor: null })),
      );
    const todos = [0, 1, 2, 3, 4, 5, 6];
    const primeira = await n.pedir('/horarios', {
      vigencia: '2026-01-01',
      descricao: 'Dia e noite',
      turnos: turnos([
        ['Dia', '06:00', '18:00', todos],
        ['Noite', '18:00', '06:00', todos],
      ]),
    });
    expect(primeira.local).toMatch(/^\/horarios\?ok=/);
    const [g] = await linhas(`select id from grade_horario where vigencia_inicio = '2026-01-01'`);
    // já vale desde antes de hoje: editar leva a uma versão nova a partir dela
    const editar = await n.pedir(`/horarios/${g.id}`);
    expect(editar.local).toBe(`/horarios/nova?de=${g.id}`);
    const passada = await n.pedir('/horarios', {
      vigencia: '2026-02-01',
      turnos: turnos([['Geral', '07:00', '17:00', [1, 2, 3, 4, 5]]]),
    });
    expect(passada.html).toContain('começa hoje ou depois');
    const sobreposta = await n.pedir('/horarios', {
      vigencia: '2099-01-01',
      turnos: turnos([
        ['1º', '06:00', '14:00', [3]],
        ['Manutenção', '13:00', '15:00', [3]],
      ]),
    });
    expect(sobreposta.status).toBe(400);
    expect(sobreposta.html).toContain('se sobrepõem na quarta entre 13:00 e 14:00');
    await n.pedir('/horarios', {
      vigencia: '2099-01-01',
      turnos: turnos([['Geral', '07:00', '17:00', [1, 2, 3, 4, 5]]]),
    });
    const [futura] = await linhas(
      `select id from grade_horario where vigencia_inicio = '2099-01-01'`,
    );
    const tela = await n.pedir('/horarios');
    expect(tela.html).toContain('valendo');
    expect(tela.html).toMatch(/começa em \d+ dia/);
    await n.pedir(`/horarios/${futura.id}`, {
      vigencia: '2099-01-02',
      turnos: turnos([['Geral', '08:00', '18:00', [1, 2, 3, 4, 5]]]),
    });
    const t = await linhas(
      `select to_char(hora_inicio, 'HH24:MI') as ini from grade_turno
        where grade_horario_id = $1 and excluido_em is null`,
      [futura.id],
    );
    expect(t).toEqual([{ ini: '08:00' }]);
    await n.pedir(`/horarios/${futura.id}/excluir`, {});
    const [ex] = await linhas(
      `select excluido_em is not null as x from grade_horario where id = $1`,
      [futura.id],
    );
    expect(ex.x).toBe(true);
    const naoExclui = await n.pedir(`/horarios/${g.id}/excluir`, {});
    expect(naoExclui.html).toContain('Só se exclui versão futura');

    // a grade cobre o dia inteiro: todo envase cai em Dia ou Noite
    const rel = await n.pedir('/relatorios?por=turno&de=2000-01-01&ate=2099-12-31');
    expect(rel.status).toBe(200);
    expect(rel.html).not.toContain('Fora de turno');
    expect(rel.html).toMatch(/>(Dia|Noite)</);
    const painel = await n.pedir('/');
    expect(painel.html).toMatch(/Turno (Dia|Noite)/);
    const aud = await linhas(`select acao from auditoria where entidade = 'grade_horario'`);
    expect(aud.map((a) => a.acao).sort()).toEqual([
      'horario.criar',
      'horario.criar',
      'horario.editar',
      'horario.excluir',
    ]);
  });

  it('parâmetros: valor da unidade, próprio da estação e volta ao padrão', async () => {
    const n = await entrarAdmin();
    const r = await n.pedir('/parametros/envase.intervalo_minimo_s', {
      modo_unidade: 'definir',
      valor_unidade: '3,5',
      [`modo_${ESTACAO_ACIDO}`]: 'definir',
      [`valor_${ESTACAO_ACIDO}`]: '1',
    });
    expect(r.local).toMatch(/^\/parametros\?ok=/);
    let p = await linhas(
      `select estacao_id, valor from parametro where chave = 'envase.intervalo_minimo_s' and excluido_em is null order by estacao_id nulls first`,
    );
    expect(p).toEqual([
      { estacao_id: null, valor: 3.5 },
      { estacao_id: ESTACAO_ACIDO, valor: 1 },
    ]);
    const lista = await n.pedir('/parametros');
    expect(lista.html).toContain('acido: 1 s');

    const nulo = await n.pedir('/parametros/envase.peso_rearme', {
      modo_unidade: 'definir',
      valor_unidade: '',
    });
    expect(nulo.local).toMatch(/^\/parametros\?ok=/);
    expect(
      await linhas(
        `select valor from parametro where chave = 'envase.peso_rearme' and excluido_em is null`,
      ),
    ).toEqual([{ valor: null }]);

    const vazia = await n.pedir('/parametros/entrada.operador', { modo_unidade: 'definir' });
    expect(vazia.status).toBe(400);
    expect(vazia.html).toContain('marque pelo menos uma opção');

    await n.pedir('/parametros/envase.intervalo_minimo_s', {
      modo_unidade: 'padrao',
      [`modo_${ESTACAO_ACIDO}`]: 'herdar',
    });
    p = await linhas(
      `select 1 from parametro where chave = 'envase.intervalo_minimo_s' and excluido_em is null`,
    );
    expect(p).toHaveLength(0);
  });

  it('usuários: cria operador com senha e papel na estação; operador não entra no gerenciamento', async () => {
    const n = await entrarAdmin();
    const r = await n.pedir('/usuarios', {
      codigo: 'C900',
      nome: 'Edu',
      login: '1009',
      ativo: 'on',
    });
    const id = /^\/usuarios\/([0-9a-f-]{36})\?/.exec(r.local ?? '')?.[1];
    expect(id).toBeTruthy();
    await n.pedir(`/usuarios/${id}/senha`, { acao: 'definir', nova: '4321', confirmacao: '4321' });
    const papeis = await dados.papeis();
    const operador = papeis.find((p) => p.nome === 'Operador')!;
    await n.pedir(`/usuarios/${id}/atribuicoes`, { papel_id: operador.id, escopo: ESTACAO_ACIDO });
    const [u] = await linhas(
      `select login, senha_hash like 'scrypt$%' as com_senha from usuario where id = $1`,
      [id],
    );
    expect(u).toEqual({ login: '1009', com_senha: true });
    const atr = await linhas(
      `select escopo_tipo, escopo_id from atribuicao where usuario_id = $1 and excluido_em is null`,
      [id],
    );
    expect(atr).toEqual([{ escopo_tipo: 'estacao', escopo_id: ESTACAO_ACIDO }]);
    const repetido = await n.pedir('/usuarios', {
      codigo: 'C900',
      nome: 'Outro',
      login: '',
      ativo: 'on',
    });
    expect(repetido.html).toContain('Já existe um usuário com esse crachá');

    const op = new Navegador(base);
    const tentativa = await op.pedir('/login', { login: '1009', senha: '4321' });
    expect(tentativa.status).toBe(403);
    expect(tentativa.html).toContain('não tem acesso ao gerenciamento');

    // O admin não tira os próprios papéis nem se desativa.
    const [eu] = await linhas(`select id from usuario where login = 'admin'`);
    const [minha] = await linhas(
      `select id from atribuicao where usuario_id = $1 and excluido_em is null`,
      [eu.id],
    );
    const tirar = await n.pedir(`/usuarios/${eu.id}/atribuicoes/${minha.id}/remover`, {});
    expect(tirar.html).toContain('Você não pode tirar os próprios papéis');
  });

  it('supervisor vê o painel, mas não as áreas de configuração', async () => {
    await db.query(
      `update usuario set login = 'caio', senha_hash = (select senha_hash from usuario where login = '1001') where codigo = 'C300'`,
    );
    const n = new Navegador(base);
    expect((await n.pedir('/login', { login: 'caio', senha: '1234' })).local).toBe('/');
    const painel = await n.pedir('/');
    expect(painel.status).toBe(200);
    expect(painel.html).not.toContain('href="/usuarios"');
    expect((await n.pedir('/usuarios')).status).toBe(403);
    expect((await n.pedir('/estacoes')).status).toBe(403);
    expect((await n.pedir('/monitor')).status).toBe(403);
    expect((await n.pedir('/agente')).status).toBe(403);
    expect((await n.pedir('/monitor/espelho/acido', {})).status).toBe(403);
  });

  const permissoesDe = async (papel: string) =>
    (
      await linhas(
        `select pe.codigo from papel_permissao pp join permissao pe on pe.id = pp.permissao_id
         join papel p on p.id = pp.papel_id
         where p.nome = $1 and p.excluido_em is null and pp.excluido_em is null order by 1`,
        [papel],
      )
    ).map((l) => l.codigo as string);
  const idPapel = async (nome: string) =>
    (await linhas(`select id from papel where nome = $1 and excluido_em is null`, [nome]))[0]
      ?.id as string;

  it('papéis: cria, altera e audita; não exclui em uso; global não se altera; ninguém se tranca', async () => {
    const n = await entrarAdmin();
    const novo = await n.pedir('/papeis', {
      nome: 'Conferente',
      descricao: 'Confere a produção',
      permissao: ['producao.ver', 'relatorio.ver'],
    });
    expect(novo.local).toMatch(/^\/papeis\?ok=/);
    expect(await permissoesDe('Conferente')).toEqual(['producao.ver', 'relatorio.ver']);
    const id = await idPapel('Conferente');
    await n.pedir(`/papeis/${id}`, {
      nome: 'Conferente',
      descricao: 'Confere a produção',
      permissao: ['relatorio.ver', 'envase.cancelar'],
    });
    expect(await permissoesDe('Conferente')).toEqual(['envase.cancelar', 'relatorio.ver']);
    // Volta a marcar a que saiu: reaproveita a linha excluída do par.
    await n.pedir(`/papeis/${id}`, {
      nome: 'Conferente',
      descricao: '',
      permissao: ['relatorio.ver', 'envase.cancelar', 'producao.ver'],
    });
    expect(await permissoesDe('Conferente')).toEqual([
      'envase.cancelar',
      'producao.ver',
      'relatorio.ver',
    ]);
    const [aud] = await linhas(
      `select antes, depois from auditoria where acao = 'papel.editar' order by ts desc limit 1`,
    );
    expect(aud.antes.permissoes).toEqual(['envase.cancelar', 'relatorio.ver']);
    expect(aud.depois).toEqual({
      nome: 'Conferente',
      descricao: null,
      permissoes: ['envase.cancelar', 'producao.ver', 'relatorio.ver'],
    });
    const repetido = await n.pedir('/papeis', { nome: 'Supervisor', permissao: [] });
    expect(repetido.html).toContain('Já existe um papel com esse nome');

    await n.pedir(`/usuarios/${BIA}/atribuicoes`, { papel_id: id, escopo: 'unidade' });
    const emUso = await n.pedir(`/papeis/${id}/excluir`, {});
    expect(emUso.html).toContain('Há usuários com este papel');

    const vazio = await n.pedir('/papeis', { nome: 'Temporário', permissao: ['producao.ver'] });
    expect(vazio.local).toMatch(/^\/papeis\?ok=/);
    const excluir = await n.pedir(`/papeis/${await idPapel('Temporário')}/excluir`, {});
    expect(excluir.local).toMatch(/^\/papeis\?ok=/);
    expect(await idPapel('Temporário')).toBeUndefined();

    const global = await idPapel('Administrador global');
    await db.query(
      `insert into atribuicao (usuario_id, papel_id, escopo_tipo) values ($1, $2, 'global')`,
      [ANA, global],
    );
    const tentativa = await n.pedir(`/papeis/${global}`, { nome: 'Administrador global' });
    expect(tentativa.html).toContain('vale no escopo global');
    await db.query(`update atribuicao set excluido_em = now() where escopo_tipo = 'global'`);

    const adm = 'Administrador da unidade';
    const antes = await permissoesDe(adm);
    const tranca = await n.pedir(`/papeis/${await idPapel(adm)}`, {
      nome: adm,
      permissao: antes.filter((c) => c !== 'usuario.gerenciar'),
    });
    expect(tranca.html).toContain('perderia o acesso aos usuários');
    expect(await permissoesDe(adm)).toEqual(antes);
  });

  it('quem gerencia usuários só dá, tira e mexe nas permissões que tem', async () => {
    const admin = await entrarAdmin();
    await admin.pedir('/papeis', { nome: 'Gestor de usuários', permissao: ['usuario.gerenciar'] });
    const duda = '0190a000-0000-7000-8000-000000000013';
    await admin.pedir(`/usuarios/${duda}/atribuicoes`, {
      papel_id: await idPapel('Gestor de usuários'),
      escopo: 'unidade',
    });
    const n = new Navegador(base);
    expect((await n.pedir('/login', { login: '1004', senha: '1234' })).local).toBe('/');

    const dar = await n.pedir(`/usuarios/${BIA}/atribuicoes`, {
      papel_id: await idPapel('Administrador da unidade'),
      escopo: 'unidade',
    });
    expect(dar.html).toContain('permissões que você não tem');
    const [conferente] = await linhas(
      `select a.id from atribuicao a join papel p on p.id = a.papel_id
       where a.usuario_id = $1 and p.nome = 'Conferente' and a.excluido_em is null`,
      [BIA],
    );
    const tirar = await n.pedir(`/usuarios/${BIA}/atribuicoes/${conferente.id}/remover`, {});
    expect(tirar.html).toContain('permissões que você não tem');

    await n.pedir('/papeis', {
      nome: 'Misto',
      permissao: ['usuario.gerenciar', 'config.clp.editar'],
    });
    expect(await permissoesDe('Misto')).toEqual(['usuario.gerenciar']);
    const supervisor = await permissoesDe('Supervisor');
    await n.pedir(`/papeis/${await idPapel('Supervisor')}`, { nome: 'Supervisor' });
    expect(await permissoesDe('Supervisor')).toEqual(supervisor);
    expect((await n.pedir('/auditoria')).status).toBe(403);
  });

  it('relatórios: totais, agrupamento, envases, CSV e a OP', async () => {
    const envase = (peso: number, fora: string | null, status = 'concluido') =>
      db.query(
        `insert into producao (estacao_id, ordem_producao_id, op_codigo, produto_id, embalagem_id,
                               valvula_id, operador_id, peso_alvo, peso_envasado, tempo_envase,
                               fora_tolerancia, status, fim)
         values ($1, $2, 'OP3', $3, $4, $5, $6, 5, $7, 6.5, $8, $9, now()) returning id`,
        [ESTACAO_ACIDO, OP3, P_ACIDO, E_5L, VALVULA_3, ANA, peso, fora, status],
      );
    const r1 = await envase(4.997, null);
    await envase(5.02, 'alto');
    await envase(4.99, null);
    await envase(1.2, null, 'cancelado');
    await db.query(
      `insert into consumo (producao_id, produto_id, quantidade, unidade_medida)
       values ($1, $2, 4.997, 'kg'), ($1, $3, 1, 'un')`,
      [r1.rows[0].id, P_ACIDO, E_5L],
    );

    const n = await entrarAdmin();
    const rel = await n.pedir('/relatorios?por=operador');
    expect(rel.status).toBe(200);
    expect(rel.html).toMatch(/Envases<\/div>\s*<div[^>]*>3</);
    expect(rel.html).toContain('15,0');
    expect(rel.html).toContain('33,3%');
    expect(rel.html).toContain('>Ana<');
    const todos = await n.pedir('/relatorios?status=todos');
    expect(todos.html).toMatch(/Envases<\/div>\s*<div[^>]*>4</);
    const outroDia = await n.pedir('/relatorios?de=2020-01-01&ate=2020-01-02');
    expect(outroDia.html).toContain('Nenhum envase no período');

    const resumo = await n.pedir('/relatorios/resumo.csv?por=produto');
    // (o fetch tira o BOM do começo ao decodificar)
    expect(resumo.html.startsWith('Produto;Envases;Kg;')).toBe(true);
    expect(resumo.html).toContain('P-ACIDO · Ácido 30%;3;15,007;');
    const envases = await n.pedir('/relatorios/envases.csv');
    expect(envases.html).toContain(';5;5,02;0,02;acima;6,5;Concluído;');
    expect(envases.html.split('\r\n').filter(Boolean)).toHaveLength(4);

    const op = await n.pedir('/relatorios/op/OP3');
    expect(op.html).toContain('de 4');
    expect(op.html).toContain('75%');
    expect(op.html).toContain('4,997');
    expect((await n.pedir('/relatorios/op/NAO-EXISTE')).status).toBe(404);

    const caio = new Navegador(base);
    expect((await caio.pedir('/login', { login: 'caio', senha: '1234' })).local).toBe('/');
    expect((await caio.pedir('/relatorios')).status).toBe(200);
    expect((await caio.pedir('/papeis')).status).toBe(403);
    expect((await caio.pedir('/auditoria')).status).toBe(403);
  });

  it('auditoria: lista com filtros e mostra o que mudou', async () => {
    const n = await entrarAdmin();
    const tudo = await n.pedir('/auditoria');
    expect(tudo.html).toContain('Criou papel');
    expect(tudo.html).toContain('Entrou no gerenciamento');
    const papel = await n.pedir('/auditoria?acao=papel.editar');
    expect(papel.html).toContain('Alterou papel');
    expect(papel.html).not.toMatch(/<div class="">Entrou no gerenciamento/);
    expect(papel.html).toContain('Permissões:');
    const login = await n.pedir('/auditoria?acao=login');
    expect(login.html).toContain('Login recusado');
    const antigo = await n.pedir('/auditoria?de=2020-01-01&ate=2020-01-02');
    expect(antigo.html).toContain('Nada no período');

    const nomes = new Map([[ESTACAO_ACIDO, 'acido · Ácido']]);
    expect(
      diferencas(
        { nome: 'A', ativa: true, estacao_id: null, id: 'x' },
        { nome: 'B', ativa: true, estacao_id: ESTACAO_ACIDO },
        nomes,
      ),
    ).toEqual([
      { campo: 'Nome', antes: 'A', depois: 'B' },
      { campo: 'Estação', antes: '—', depois: 'acido · Ácido' },
    ]);
    expect(diferencas(null, { permissoes: ['a', 'b'] }, nomes)).toEqual([
      { campo: 'Permissões', antes: null, depois: 'a, b' },
    ]);
  });

  it('monitor MQTT: tela, conectores, fluxo ao vivo e pedido de espelho', async () => {
    const n = await entrarAdmin();
    trafego.receber('u/u1/e/acido/core/status', Buffer.from('{"estado":"online","ts":1}'));
    const tela = await n.pedir('/monitor');
    expect(tela.status).toBe(200);
    expect(tela.html).toContain('Monitor de dados e comunicação');
    expect(tela.html).toContain('/js/monitor.js');
    // Menu Outros: o agente da unidade abre em outra aba, no endereço da gestão.
    expect(tela.html).toMatch(/href="\/agente"[^>]*target="_blank"/);
    const agente = await n.pedir('/agente');
    expect(agente.status).toBe(302);
    expect(agente.local).toBe('https://127.0.0.1:8443/');
    const quiosque = await entrarAdmin();
    expect((await quiosque.pedir('/monitor?quiosque=1')).html).not.toContain('href="/agente"');

    const con = JSON.parse((await n.pedir('/monitor/conectores')).html) as {
      estacoes: { codigo: string; servicos: { nome: string; ultima: number | null }[] }[];
    };
    const acido = con.estacoes.find((e) => e.codigo === 'acido')!;
    expect(acido.servicos.find((s) => s.nome === 'core')?.ultima).toBeTypeOf('number');

    // SSE: as guardadas no evento inicio, depois cada nova.
    const ctl = new AbortController();
    const r = await fetch(base + '/monitor/fluxo', {
      headers: { cookie: n.cookie },
      signal: ctl.signal,
    });
    expect(r.headers.get('content-type')).toContain('text/event-stream');
    const leitor = r.body!.getReader();
    let recebido = '';
    const ler = async (ate: string) => {
      while (!recebido.includes(ate))
        recebido += new TextDecoder().decode((await leitor.read()).value);
    };
    await ler('event: inicio');
    trafego.receber('u/u1/e/acido/clp/estado', Buffer.from('{"senha":"x","ok":true}'));
    await ler('clp/estado');
    expect(recebido).toContain('"senha":"•••"');
    expect(recebido).not.toContain('"x"');
    ctl.abort();

    const esp = await n.pedir('/monitor/espelho/acido', {});
    expect(esp.status).toBe(200);
    expect(pedidos.at(-1)).toMatchObject({ estacao: 'acido' });
    expect(pedidos.at(-1)!.ate).toBeGreaterThan(Date.now());
    await n.pedir('/monitor/espelho/acido?parar=1', {});
    expect(pedidos.at(-1)).toEqual({ estacao: 'acido', ate: 0 });
    expect((await n.pedir('/monitor/espelho/nao-existe', {})).status).toBe(404);

    expect((await n.pedir('/monitor/limpar', {})).status).toBe(204);
    expect(trafego.recentes()).toEqual([]);
  });

  it('listas grandes: paginação de produtos e OPs, e o período das OPs', async () => {
    const n = await entrarAdmin();
    await db.query(
      `insert into produto (unidade_id, codigo, descricao, tipo)
       select u.id, 'PX-' || lpad(i::text, 3, '0'), 'Produto de teste ' || i, 'outro'
         from unidade u, generate_series(1, 60) i where u.codigo = 'u1'`,
    );
    const p1 = await n.pedir('/produtos?busca=PX-');
    expect(p1.html).toContain('1–50 de 60');
    expect(p1.html).toContain('PX-050');
    expect(p1.html).not.toContain('PX-051');
    const href = (h: string) => h.replace(/&#x3D;/g, '=').replace(/&amp;/g, '&');
    expect(href(p1.html)).toContain('href="/produtos?busca=PX-&pagina=2"');
    const p2 = await n.pedir('/produtos?busca=PX-&pagina=2');
    expect(p2.html).toContain('51–60 de 60');
    expect(p2.html).toContain('PX-060');
    expect(p2.html).not.toContain('PX-001');
    const p25 = await n.pedir('/produtos?busca=PX-&por_pagina=25');
    expect(p25.html).toContain('1–25 de 60');
    expect(p25.html).toContain('name="por_pagina" value="25"');
    // Página além do fim: vai para a última.
    expect((await n.pedir('/produtos?busca=PX-&por_pagina=25&pagina=9')).local).toBe(
      '/produtos?busca=PX-&pagina=3&por_pagina=25',
    );

    await db.query(
      `insert into ordem_producao (unidade_id, codigo, produto_final_id, quantidade, status, data_prevista, origem)
       select u.id, 'OP-PER-' || i, $1, 1, 'liberada', '2026-03-01'::date + i, 'manual'
         from unidade u, generate_series(1, 30) i where u.codigo = 'u1'`,
      [P_FINAL],
    );
    const marco = await n.pedir('/ops?situacao=todas&busca=OP-PER&de=2026-03-10&ate=2026-03-12');
    expect(marco.html).toContain('1–3 de 3');
    for (const c of ['OP-PER-9<', 'OP-PER-10<', 'OP-PER-11<']) expect(marco.html).toContain(c);
    expect(marco.html).not.toContain('OP-PER-12<');
    expect(marco.html).toContain('title="Limpar o período"');
    const todas = await n.pedir('/ops?situacao=todas&busca=OP-PER&por_pagina=25');
    expect(todas.html).toContain('1–25 de 30');
    expect(href(todas.html)).toContain('busca=OP-PER&pagina=2&por_pagina=25');
    expect(
      (await n.pedir('/ops?situacao=todas&busca=OP-PER&por_pagina=25&pagina=2')).html,
    ).toContain('26–30 de 30');
    await db.query(`update ordem_producao set excluido_em = now() where codigo like 'OP-PER-%'`);
    await db.query(`update produto set excluido_em = now() where codigo like 'PX-%'`);
  });

  it('quiosque da IHM: o "Voltar à operação" vem desde o login e continua depois de entrar', async () => {
    const n = new Navegador(base);
    const r = await n.pedir('/?quiosque=1');
    expect(r.local).toBe('/login');
    expect(n.cookie).toContain('envase_quiosque=1');
    expect((await n.pedir('/login')).html).toContain('Voltar à operação');
    expect((await n.pedir('/login', { login: 'admin', senha: 'segredo1' })).local).toBe('/');
    expect(n.cookie).toContain('envase_quiosque=1');
    expect((await n.pedir('/')).html).toContain('Voltar à operação');
    expect((await n.pedir('/produtos')).html).toContain('Voltar à operação');
  });

  it('quiosque da IHM: cookies Lax, para valerem já no link que vem da tela de operação (outra origem)', async () => {
    const q = await fetch(base + '/?quiosque=1', { redirect: 'manual' });
    expect(q.headers.getSetCookie().find((c) => c.startsWith('envase_quiosque='))).toMatch(
      /SameSite=Lax/,
    );
    const corpo = new URLSearchParams({ login: 'admin', senha: 'segredo1' }).toString();
    const l = await fetch(base + '/login', {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: corpo,
    });
    const sessao = l.headers.getSetCookie();
    expect(sessao.length).toBeGreaterThan(0);
    for (const c of sessao) expect(c).toMatch(/SameSite=Lax/);
  });

  it('OPs e programação: manual com estrutura do produto, ERP só programa, fila na estação e CSV', async () => {
    const n = await entrarAdmin();
    await db.query(
      `insert into produto_estrutura (produto_id, componente_id, quantidade) values ($1, $2, 5), ($1, $3, 1)
       on conflict do nothing`,
      [P_FINAL, P_ACIDO, E_5L],
    );
    const lista = await n.pedir('/ops');
    expect(lista.status).toBe(200);
    expect(lista.html).toContain('OP3');

    const form = {
      codigo: 'OP-M1',
      produto_id: P_FINAL,
      quantidade: '3',
      lote_codigo: '',
      data_prevista: '',
      status: 'liberada',
      estacao_id: ESTACAO_ALCALINOS,
      inicio_previsto: '',
      observacao: 'urgente',
    };
    const criada = await n.pedir('/ops', form);
    expect(criada.local).toMatch(/^\/ops\/[0-9a-f-]{36}\?ok=/);
    const idM1 = criada.local!.slice(5, 41);
    expect(
      await linhas(
        `select produto_tipo, quantidade::float as q from estrutura_ordem_producao
          where ordem_producao_id = $1 and excluido_em is null order by produto_tipo desc`,
        [idM1],
      ),
    ).toEqual([
      { produto_tipo: 'granel', q: 15 },
      { produto_tipo: 'embalagem', q: 3 },
    ]);
    expect(await linhas(`select origem from ordem_producao where id = $1`, [idM1])).toEqual([
      { origem: 'manual' },
    ]);
    expect((await n.pedir('/ops', form)).html).toContain('Já existe uma OP com esse código');
    expect(
      (await n.pedir('/ops', { ...form, codigo: 'OP-M2', produto_id: P_FINAL20 })).html,
    ).toContain('não tem estrutura');
    expect((await n.pedir(`/ops/${OP2}`, { ...form, codigo: 'OP2' })).html).toContain('OP do ERP');

    // A estação com lista de acabados recusa a OP de outro produto.
    await db.query(`insert into estacao_produto (estacao_id, produto_id) values ($1, $2)`, [
      ESTACAO_ALCALINOS,
      P_FINAL20,
    ]);
    const recusa = await n.pedir(`/ops/${OP3}/programacao`, {
      estacao_id: ESTACAO_ALCALINOS,
      inicio_previsto: '',
      observacao: '',
    });
    expect(recusa.status).toBe(400);
    expect(recusa.html).toContain('não produz o produto da OP');
    await db.query(`update estacao_produto set excluido_em = now() where produto_id = $1`, [
      P_FINAL20,
    ]);

    const mover = (corpo: unknown) =>
      fetch(base + '/programacao/mover', {
        method: 'POST',
        headers: { cookie: n.cookie, 'content-type': 'application/json' },
        body: JSON.stringify(corpo),
      });
    expect((await mover({ op: OP3, estacao: ESTACAO_ALCALINOS, ordem: [OP3, idM1] })).status).toBe(
      200,
    );
    expect(
      await linhas(
        `select o.codigo, pg.posicao from programacao_op pg join ordem_producao o on o.id = pg.ordem_producao_id
          where pg.estacao_id = $1 and pg.excluido_em is null order by pg.posicao`,
        [ESTACAO_ALCALINOS],
      ),
    ).toEqual([
      { codigo: 'OP3', posicao: 1 },
      { codigo: 'OP-M1', posicao: 2 },
    ]);
    // OP1 está em envase no ácido (semente): não muda de estação.
    const emEnvase = await mover({ op: OP1, estacao: ESTACAO_ALCALINOS, ordem: [] });
    expect(emEnvase.status).toBe(409);
    expect(((await emEnvase.json()) as { erro: string }).erro).toContain('em envase');

    // Na estação: as programadas para ela primeiro, pela fila; a de outra estação não aparece.
    await db.query(
      `insert into programacao_op (ordem_producao_id, estacao_id, posicao) values ($1, $2, 1)`,
      [OP2, ESTACAO_ACIDO],
    );
    const daEstacao = await dadosPg(db, 'u1', 'alcalinos', ['liberada']).opcoes(
      ESTACAO_ALCALINOS,
      'op',
      null,
    );
    const codigos = daEstacao.map((o) => o.codigo);
    expect(codigos.slice(0, 2)).toEqual(['OP3', 'OP-M1']);
    expect(codigos).not.toContain('OP2');

    expect((await n.pedir('/programacao')).html).toContain('OP-M1');
    expect((await n.pedir('/programacao?visao=lista')).status).toBe(200);
    const exportado = await n.pedir('/programacao/exportar.csv');
    expect(exportado.html).toContain('estacao;op;produto_codigo;quantidade');
    expect(exportado.html).toContain('alcalinos;OP3;P-FINAL;4');

    const importar = await fetch(base + '/programacao/importar', {
      method: 'POST',
      headers: { cookie: n.cookie, 'content-type': 'text/csv' },
      body: [
        'estacao;op;produto_codigo;quantidade;lote;data_prevista;inicio_previsto;observacao',
        'alcalinos;OP-CSV1;P-FINAL;2;L9;20/12/2026;20/12/2026 08:00;',
        ';OP-M1;;;;;;sem estação agora',
        'xyz;OP-CSV2;P-FINAL;1;;;;',
        ';OP-CSV3;NAOEXISTE;1;;;;',
        ';OP-CSV4;P-FINAL;1;;31/02/2026;;',
      ].join('\n'),
    });
    const resultado = (await importar.json()) as {
      criadas: number;
      atualizadas: number;
      erros: string[];
    };
    expect(resultado).toMatchObject({ criadas: 1, atualizadas: 1 });
    expect(resultado.erros).toEqual([
      'linha 4: estação xyz não existe ou está inativa',
      'linha 5: OP nova: produto acabado NAOEXISTE não encontrado',
      'linha 6: data inválida (use dd/mm/aaaa hh:mm)',
    ]);
    const csv1 = await linhas(
      `select o.origem, o.lote_codigo, pg.inicio_previsto, e.codigo as estacao
         from ordem_producao o join programacao_op pg on pg.ordem_producao_id = o.id
         join estacao e on e.id = pg.estacao_id where o.codigo = 'OP-CSV1'`,
    );
    expect(csv1).toEqual([
      {
        origem: 'manual',
        lote_codigo: 'L9',
        inicio_previsto: new Date(2026, 11, 20, 8, 0),
        estacao: 'alcalinos',
      },
    ]);
    expect(
      await linhas(
        `select pg.estacao_id, pg.observacao from programacao_op pg where pg.ordem_producao_id = $1
          and pg.excluido_em is null`,
        [idM1],
      ),
    ).toEqual([{ estacao_id: null, observacao: 'sem estação agora' }]);

    expect((await n.pedir(`/ops/${idM1}/excluir`, {})).local).toMatch(/^\/ops\?ok=/);
    expect(
      await linhas(`select excluido_em is not null as fora from ordem_producao where id = $1`, [
        idM1,
      ]),
    ).toEqual([{ fora: true }]);
    expect((await n.pedir(`/ops/${OP3}/excluir`, {})).html).toContain('OP do ERP');
    const aud = await linhas(
      `select acao from auditoria where acao like 'op.%' or acao like 'programacao.%'`,
    );
    expect(aud.map((a) => a.acao)).toEqual(
      expect.arrayContaining([
        'op.criar',
        'programacao.mover',
        'programacao.importar',
        'op.excluir',
      ]),
    );
  });
});
