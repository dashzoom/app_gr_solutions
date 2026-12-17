import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { silencioso } from '@envase/conector';
import { configurarNo, migrar } from '@envase/migrations';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { semear } from '../../core/test/semente.js';
import { GestaoPg } from '../src/banco.js';
import { garantirAdmin } from '../src/inicial.js';
import { Monitor, resumirHardware } from '../src/monitor.js';
import { criarServidor } from '../src/servidor.js';
import { Sessoes } from '../src/sessao.js';

// Postgres de desenvolvimento (npm run db:up). Sem ele, os testes de banco são pulados.
const URL_ADMIN = process.env.TEST_DATABASE_URL ?? 'postgres://envase:envase@localhost:5433/envase';
const NO_UNIDADE = '0190a000-0000-7000-8000-0000000000a1';
const ESTACAO_ACIDO = '0190a000-0000-7000-8000-000000000003';
const VALVULA_3 = '0190a000-0000-7000-8000-000000000040';
const P_ACIDO = '0190a000-0000-7000-8000-000000000020';
const P_FINAL = '0190a000-0000-7000-8000-000000000022';
const E_5L = '0190a000-0000-7000-8000-000000000021';
const E_20L = '0190a000-0000-7000-8000-000000000023';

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
      dados,
      sessoes: new Sessoes('s'.repeat(32), 3_600_000),
      monitor: new Monitor('u1'),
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
    expect(r.local).toMatch(/^\/estacoes\?ok=/);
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

  it('embalagens da estação: deixa exatamente as marcadas', async () => {
    const n = await entrarAdmin();
    await n.pedir(`/estacoes/${ESTACAO_ACIDO}/embalagens`, { embalagem: [E_20L] });
    const ativas = await linhas(
      `select produto_id from estacao_embalagem where estacao_id = $1 and excluido_em is null`,
      [ESTACAO_ACIDO],
    );
    expect(ativas.map((l) => l.produto_id)).toEqual([E_20L]);
    await n.pedir(`/estacoes/${ESTACAO_ACIDO}/embalagens`, { embalagem: [E_5L, E_20L] });
    const depois = await linhas(
      `select produto_id from estacao_embalagem where estacao_id = $1 and excluido_em is null order by produto_id`,
      [ESTACAO_ACIDO],
    );
    expect(depois.map((l) => l.produto_id)).toEqual([E_5L, E_20L]);
  });

  it('válvulas: troca o produto fechando o vigente, com histórico', async () => {
    const n = await entrarAdmin();
    const r = await n.pedir(`/valvulas/${VALVULA_3}/produto`, { produto_id: P_FINAL });
    expect(r.local).toMatch(new RegExp(`^/valvulas/${VALVULA_3}\\?ok=`));
    const vp = await linhas(
      `select produto_id, fim is null as atual, usuario_id is not null as com_usuario from valvula_produto
       where valvula_id = $1 order by inicio`,
      [VALVULA_3],
    );
    expect(vp.at(-1)).toEqual({ produto_id: P_FINAL, atual: true, com_usuario: true });
    expect(vp.filter((l) => l.atual)).toHaveLength(1);
    const tela = await n.pedir(`/valvulas/${VALVULA_3}`);
    expect(tela.html).toContain('P-ACIDO'); // no histórico
    await n.pedir(`/valvulas/${VALVULA_3}/produto`, { produto_id: P_ACIDO }); // volta para o teste do core
    const embalagem = await n.pedir(`/valvulas/${VALVULA_3}/produto`, { produto_id: E_5L });
    expect(embalagem.html).toContain('Produto não encontrado');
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
  });
});
