// Rotas do gerenciamento: páginas renderizadas no servidor e formulários comuns (funciona no
// navegador do notebook e no quiosque da IHM). Cada área exige uma permissão do modelo de
// papéis; alterações vão para a auditoria.
import type { Registro } from '@envase/conector';
import {
  CATALOGO_PARAMETROS,
  conferirSenha,
  hashSenha,
  type DefinicaoParametro,
} from '@envase/shared';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { ErroGestao, type GestaoPg } from './banco.js';
import { SENHA_INICIAL } from './inicial.js';
import type { Monitor } from './monitor.js';
import { PASTA_PUBLIC, render } from './render.js';
import { COOKIE, Sessoes, lerCookie } from './sessao.js';

const COOKIE_QUIOSQUE = 'envase_quiosque';

const AREAS = [
  {
    caminho: '/estacoes',
    rotulo: 'Estações',
    icone: 'precision_manufacturing',
    permissao: 'config.estacao.editar',
  },
  { caminho: '/valvulas', rotulo: 'Válvulas', icone: 'valve', permissao: 'config.valvula.editar' },
  { caminho: '/clps', rotulo: 'CLP', icone: 'memory', permissao: 'config.clp.editar' },
  {
    caminho: '/parametros',
    rotulo: 'Parâmetros',
    icone: 'tune',
    permissao: 'config.estacao.editar',
  },
  { caminho: '/usuarios', rotulo: 'Usuários', icone: 'group', permissao: 'usuario.gerenciar' },
] as const;
const PERMISSOES_GESTAO = new Set<string>([...AREAS.map((a) => a.permissao), 'producao.ver']);

export type OpcoesServidor = {
  dados: GestaoPg;
  sessoes: Sessoes;
  monitor: Monitor;
  log: Registro;
  operacaoUrl: string;
  versao: string;
};

type Sessao = { id: string; nome: string; permissoes: Set<string> };
type Locais = { sessao: Sessao; quiosque: boolean };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const texto = (max = 120) => z.string().trim().min(1, 'obrigatório').max(max);
const opcional = (max = 120) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null);
const uuidOuNulo = z
  .string()
  .trim()
  .transform((v) => v || null)
  .refine((v) => v === null || UUID.test(v), 'inválido');
const marcado = z
  .unknown()
  .optional()
  .transform((v) => v === 'on' || v === 'true' || v === '1');
const inteiro = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
const inteiroOuNulo = (min: number, max: number) =>
  z
    .string()
    .trim()
    .transform((v) => (v === '' ? null : Number(v)))
    .refine(
      (v) => v === null || (Number.isInteger(v) && v >= min && v <= max),
      `de ${min} a ${max}`,
    );

const formEstacao = z.object({
  codigo: texto(32).regex(
    /^[a-z0-9_-]+$/,
    'só letras minúsculas, números, - e _ (vai nos tópicos MQTT)',
  ),
  nome: texto(),
  tipo: z.enum(['completa', 'pequena']),
  clp_id: uuidOuNulo,
  posicao_central: inteiroOuNulo(1, 16),
  ativa: marcado,
});
const formClp = z.object({
  nome: texto(),
  modelo: opcional(),
  endereco: texto(64),
  db_interface: inteiro(1, 65535),
  posicoes: inteiro(1, 16),
  ativo: marcado,
});
const formValvula = z.object({
  clp_id: z.string().regex(UUID, 'escolha o CLP'),
  id_global: inteiro(1, 9999),
  nome: texto(),
  estacao_id: uuidOuNulo,
  ativa: marcado,
});
const formUsuario = z.object({
  codigo: texto(64),
  nome: texto(),
  login: opcional(64),
  ativo: marcado,
});
const formSenha = z
  .object({ nova: z.string().min(4, 'mínimo de 4 caracteres').max(128), confirmacao: z.string() })
  .refine((f) => f.nova === f.confirmacao, {
    message: 'a confirmação não confere',
    path: ['confirmacao'],
  });

/** Primeira mensagem de um erro do zod, com o nome do campo. */
function mensagemZod(e: z.ZodError, rotulos: Record<string, string>): string {
  const i = e.issues[0];
  const campo = String(i?.path[0] ?? '');
  return `${rotulos[campo] ?? campo}: ${i?.message ?? 'inválido'}`;
}

/** Lista de um campo de formulário (checkbox repetido vem como string ou array). */
const lista = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : v === undefined ? [] : [String(v)];

// ---------- parâmetros ----------

function rotuloValor(def: DefinicaoParametro, valor: unknown): string {
  if (def.tipo === 'booleano') return valor ? 'Sim' : 'Não';
  if (def.tipo === 'opcao')
    return def.opcoes.find((o) => o.valor === valor)?.rotulo ?? String(valor);
  if (def.tipo === 'lista') {
    const v = Array.isArray(valor) ? valor : [];
    return v.length
      ? def.opcoes
          .filter((o) => v.includes(o.valor))
          .map((o) => o.rotulo)
          .join(', ')
      : 'Nenhum';
  }
  if (valor === null) return def.nulo ?? '—';
  return `${Number(valor).toLocaleString('pt-BR')}${def.unidade ? ` ${def.unidade}` : ''}`;
}

/** Valor de um escopo lido do formulário; erro se inválido. */
function lerValor(
  def: DefinicaoParametro,
  corpo: Record<string, unknown>,
  escopo: string,
): unknown {
  const bruto = corpo[`valor_${escopo}`];
  switch (def.tipo) {
    case 'booleano':
      return bruto === 'true';
    case 'opcao': {
      const v = String(bruto ?? '');
      if (!def.opcoes.some((o) => o.valor === v))
        throw new ErroGestao(`${def.rotulo}: escolha uma opção.`);
      return v;
    }
    case 'lista': {
      const v = lista(bruto).filter((x) => def.opcoes.some((o) => o.valor === x));
      if (def.peloMenosUm && !v.length)
        throw new ErroGestao(`${def.rotulo}: marque pelo menos uma opção.`);
      return def.opcoes.map((o) => o.valor).filter((x) => v.includes(x));
    }
    case 'numero': {
      const s = String(bruto ?? '')
        .trim()
        .replace(',', '.');
      if (s === '' && def.nulo) return null;
      const n = Number(s);
      if (s === '' || !Number.isFinite(n) || (def.minimo !== undefined && n < def.minimo)) {
        throw new ErroGestao(
          `${def.rotulo}: informe um número${def.minimo !== undefined ? ` a partir de ${def.minimo}` : ''}.`,
        );
      }
      return n;
    }
  }
}

export function criarServidor(o: OpcoesServidor): express.Express {
  const { dados, sessoes, monitor, log } = o;
  const app = express();
  app.disable('x-powered-by');
  app.use(express.static(PASTA_PUBLIC, { maxAge: '1h' }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));

  app.get('/saude', (_req, res) => {
    res.json({ ok: true, versao: o.versao });
  });

  // Aberto pelo menu da IHM (?quiosque=1): teclado virtual e "Voltar à operação".
  app.use((req, res, next) => {
    let quiosque = lerCookie(req.headers.cookie, COOKIE_QUIOSQUE) === '1';
    if (req.query.quiosque === '1') {
      quiosque = true;
      res.append('Set-Cookie', `${COOKIE_QUIOSQUE}=1; Path=/; SameSite=Strict`);
    }
    res.locals.quiosque = quiosque;
    next();
  });

  const pagina = (res: Response, nome: string, ctx: Record<string, unknown> = {}, status = 200) => {
    const l = res.locals as Partial<Locais>;
    const s = l.sessao;
    res.status(status).send(
      render(nome, {
        ...ctx,
        quiosque: l.quiosque,
        painel_ativo: res.req.path === '/',
        operacao_url: o.operacaoUrl,
        versao: o.versao,
        usuario: s ? { nome: s.nome } : null,
        menu: s
          ? AREAS.filter((a) => s.permissoes.has(a.permissao)).map((a) => ({
              ...a,
              ativo: res.req.path.startsWith(a.caminho),
            }))
          : [],
        ok: typeof res.req.query.ok === 'string' ? res.req.query.ok : null,
      }),
    );
  };
  const voltar = (res: Response, caminho: string, ok: string) =>
    res.redirect(303, `${caminho}?ok=${encodeURIComponent(ok)}`);

  // ---------- login ----------

  app.get('/login', (_req, res) => pagina(res, 'login'));

  app.post('/login', async (req, res) => {
    const login = String(req.body?.login ?? '').trim();
    const senha = String(req.body?.senha ?? '');
    const u = login ? await dados.usuarioPorLogin(login) : null;
    const confere = u && u.ativo && (await conferirSenha(senha, u.senha_hash));
    if (!u || !confere) {
      await dados.auditar(u?.id ?? null, 'login.falhou', 'usuario', u?.id ?? null, null, { login });
      return pagina(res, 'login', { erro: 'Login ou senha inválidos.', login }, 401);
    }
    const permissoes = await dados.permissoes(u.id);
    if (![...permissoes].some((p) => PERMISSOES_GESTAO.has(p))) {
      return pagina(
        res,
        'login',
        { erro: 'Este usuário não tem acesso ao gerenciamento.', login },
        403,
      );
    }
    await dados.auditar(u.id, 'login', 'usuario', u.id);
    const trocar = senha === SENHA_INICIAL;
    res.setHeader('Set-Cookie', sessoes.cabecalho(sessoes.criar(u.id, trocar), req.secure));
    res.redirect(303, trocar ? '/senha' : '/');
  });

  // ---------- sessão (tudo daqui para baixo) ----------

  app.use(async (req: Request, res: Response, next: NextFunction) => {
    const d = sessoes.ler(lerCookie(req.headers.cookie, COOKIE));
    const u = d ? await dados.usuarioAtivo(d.usuarioId) : null;
    const permissoes = u ? await dados.permissoes(u.id) : new Set<string>();
    if (!d || !u || ![...permissoes].some((p) => PERMISSOES_GESTAO.has(p))) {
      res.setHeader('Set-Cookie', Sessoes.apagar());
      if (req.method === 'GET') return res.redirect(303, '/login');
      return res.status(401).send('sessão expirada');
    }
    if (d.trocarSenha && req.path !== '/senha' && req.path !== '/sair')
      return res.redirect(303, '/senha');
    res.setHeader('Set-Cookie', sessoes.cabecalho(sessoes.renovar(d), req.secure));
    (res.locals as Locais).sessao = { id: u.id, nome: u.nome, permissoes };
    next();
  });

  const sessao = (res: Response) => (res.locals as Locais).sessao;
  const exigir = (permissao: string) => (_req: Request, res: Response, next: NextFunction) => {
    if (sessao(res).permissoes.has(permissao)) return next();
    pagina(
      res,
      'erro',
      { titulo: 'Sem permissão', texto: 'Seu usuário não tem acesso a esta área.' },
      403,
    );
  };
  const auditar = (
    res: Response,
    acao: string,
    entidade: string,
    id: string | null,
    antes: unknown,
    depois: unknown,
  ) =>
    dados
      .auditar(sessao(res).id, acao, entidade, id, antes, depois)
      .catch((e: Error) => log.erro(`auditoria: ${e.message}`));

  app.post('/sair', (_req, res) => {
    res.setHeader('Set-Cookie', Sessoes.apagar());
    res.redirect(303, '/login');
  });

  app.get('/senha', (req, res) =>
    pagina(res, 'senha', {
      obrigatoria: !!sessoes.ler(lerCookie(req.headers.cookie, COOKIE))?.trocarSenha,
    }),
  );

  app.post('/senha', async (req, res) => {
    const d = sessoes.ler(lerCookie(req.headers.cookie, COOKIE))!;
    const f = formSenha.safeParse(req.body ?? {});
    const u = await dados.usuarioAtivo(sessao(res).id);
    const atualOk = u && (await conferirSenha(String(req.body?.atual ?? ''), u.senha_hash));
    const erro = !atualOk
      ? 'A senha atual não confere.'
      : !f.success
        ? mensagemZod(f.error, { nova: 'Nova senha', confirmacao: 'Confirmação' })
        : f.data.nova === SENHA_INICIAL
          ? 'Escolha uma senha diferente da inicial.'
          : null;
    if (erro || !f.success) return pagina(res, 'senha', { erro, obrigatoria: d.trocarSenha }, 400);
    await dados.definirSenha(sessao(res).id, await hashSenha(f.data.nova));
    await auditar(res, 'senha.trocar', 'usuario', sessao(res).id, null, null);
    res.setHeader(
      'Set-Cookie',
      sessoes.cabecalho(sessoes.criar(sessao(res).id, false), req.secure),
    );
    voltar(res, '/', 'Senha alterada.');
  });

  // ---------- painel ----------

  app.get('/', async (_req, res) => {
    const [unidade, estacoes] = await Promise.all([dados.unidade(), dados.resumoEstacoes()]);
    pagina(res, 'painel', {
      unidade,
      estacoes: estacoes.map((e) => {
        const s = monitor.estacao(e.codigo);
        const servicos = Object.entries(s.servicos).map(([nome, v]) => ({
          nome,
          online: v.estado === 'online',
        }));
        return {
          ...e,
          servicos,
          online: servicos.length > 0 && servicos.every((x) => x.online),
          sem_sinal: servicos.length === 0,
          hardware: s.hardware,
        };
      }),
    });
  });

  // ---------- estações ----------

  const ROTULOS_ESTACAO = {
    codigo: 'Código',
    nome: 'Nome',
    tipo: 'Tipo',
    clp_id: 'CLP',
    posicao_central: 'Posição na DB3',
  };
  const formularioEstacao = async (
    res: Response,
    valores: Record<string, unknown>,
    erro: string | null,
    id: string | null,
  ) => pagina(res, 'estacao', { id, valores, erro, clps: await dados.clps() }, erro ? 400 : 200);

  app.get('/estacoes', exigir('config.estacao.editar'), async (_req, res) => {
    pagina(res, 'estacoes', { estacoes: await dados.estacoes() });
  });
  app.get('/estacoes/nova', exigir('config.estacao.editar'), (_req, res) =>
    formularioEstacao(res, { tipo: 'completa', ativa: true }, null, null),
  );
  app.get('/estacoes/:id', exigir('config.estacao.editar'), async (req, res) => {
    const id = String(req.params.id);
    const e = UUID.test(id) ? await dados.estacao(id) : null;
    if (!e) return pagina(res, 'erro', { titulo: 'Estação não encontrada' }, 404);
    formularioEstacao(res, e, null, id);
  });
  const salvarEstacao = async (req: Request, res: Response) => {
    const id = req.params.id ? String(req.params.id) : null;
    const f = formEstacao.safeParse(req.body ?? {});
    if (!f.success)
      return formularioEstacao(res, req.body, mensagemZod(f.error, ROTULOS_ESTACAO), id);
    try {
      const r = await dados.salvarEstacao(id, f.data);
      await auditar(res, id ? 'estacao.editar' : 'estacao.criar', 'estacao', r.id, r.antes, f.data);
      voltar(res, '/estacoes', `Estação ${f.data.codigo} salva.`);
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      formularioEstacao(res, req.body, e.message, id);
    }
  };
  app.post('/estacoes', exigir('config.estacao.editar'), salvarEstacao);
  app.post('/estacoes/:id', exigir('config.estacao.editar'), salvarEstacao);

  app.get('/estacoes/:id/embalagens', exigir('config.estacao.editar'), async (req, res) => {
    const id = String(req.params.id);
    const e = UUID.test(id) ? await dados.estacao(id) : null;
    if (!e) return pagina(res, 'erro', { titulo: 'Estação não encontrada' }, 404);
    pagina(res, 'embalagens', { estacao: e, embalagens: await dados.embalagensDaEstacao(id) });
  });
  app.post('/estacoes/:id/embalagens', exigir('config.estacao.editar'), async (req, res) => {
    const id = String(req.params.id);
    const e = UUID.test(id) ? await dados.estacao(id) : null;
    if (!e) return pagina(res, 'erro', { titulo: 'Estação não encontrada' }, 404);
    const ids = lista(req.body?.embalagem).filter((x) => UUID.test(x));
    const r = await dados.salvarEmbalagens(id, ids);
    await auditar(res, 'estacao.embalagens', 'estacao', id, r.antes, r.depois);
    voltar(res, '/estacoes', `Embalagens da estação ${e.codigo} salvas.`);
  });

  // ---------- CLP ----------

  const ROTULOS_CLP = {
    nome: 'Nome',
    endereco: 'Endereço IP',
    db_interface: 'DB de interface',
    posicoes: 'Posições',
  };
  const formularioClp = (
    res: Response,
    valores: Record<string, unknown>,
    erro: string | null,
    id: string | null,
  ) => pagina(res, 'clp', { id, valores, erro }, erro ? 400 : 200);

  app.get('/clps', exigir('config.clp.editar'), async (_req, res) => {
    pagina(res, 'clps', { clps: await dados.clps() });
  });
  app.get('/clps/novo', exigir('config.clp.editar'), (_req, res) =>
    formularioClp(res, { db_interface: 3, posicoes: 16, ativo: true }, null, null),
  );
  app.get('/clps/:id', exigir('config.clp.editar'), async (req, res) => {
    const id = String(req.params.id);
    const c = UUID.test(id) ? await dados.clp(id) : null;
    if (!c) return pagina(res, 'erro', { titulo: 'CLP não encontrado' }, 404);
    formularioClp(res, c, null, id);
  });
  const salvarClp = async (req: Request, res: Response) => {
    const id = req.params.id ? String(req.params.id) : null;
    const f = formClp.safeParse(req.body ?? {});
    if (!f.success) return formularioClp(res, req.body, mensagemZod(f.error, ROTULOS_CLP), id);
    try {
      const r = await dados.salvarClp(id, f.data);
      await auditar(res, id ? 'clp.editar' : 'clp.criar', 'clp', r.id, r.antes, f.data);
      voltar(res, '/clps', `CLP ${f.data.nome} salvo.`);
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      formularioClp(res, req.body, e.message, id);
    }
  };
  app.post('/clps', exigir('config.clp.editar'), salvarClp);
  app.post('/clps/:id', exigir('config.clp.editar'), salvarClp);

  // ---------- válvulas ----------

  const ROTULOS_VALVULA = {
    clp_id: 'CLP',
    id_global: 'Número no CLP',
    nome: 'Nome',
    estacao_id: 'Estação',
  };
  const formularioValvula = async (
    res: Response,
    valores: Record<string, unknown>,
    erro: string | null,
    id: string | null,
  ) => {
    const [clps, estacoes, produtos, historico] = await Promise.all([
      dados.clps(),
      dados.estacoes(),
      dados.produtos('produto'),
      id ? dados.historicoValvula(id) : Promise.resolve([]),
    ]);
    pagina(
      res,
      'valvula',
      { id, valores, erro, clps, estacoes, produtos, historico },
      erro ? 400 : 200,
    );
  };

  app.get('/valvulas', exigir('config.valvula.editar'), async (_req, res) => {
    pagina(res, 'valvulas', { valvulas: await dados.valvulas() });
  });
  app.get('/valvulas/nova', exigir('config.valvula.editar'), async (_req, res) => {
    const clps = await dados.clps();
    formularioValvula(
      res,
      { ativa: true, clp_id: clps.length === 1 ? clps[0].id : '' },
      null,
      null,
    );
  });
  app.get('/valvulas/:id', exigir('config.valvula.editar'), async (req, res) => {
    const id = String(req.params.id);
    const v = UUID.test(id) ? await dados.valvula(id) : null;
    if (!v) return pagina(res, 'erro', { titulo: 'Válvula não encontrada' }, 404);
    formularioValvula(res, v, null, id);
  });
  const salvarValvula = async (req: Request, res: Response) => {
    const id = req.params.id ? String(req.params.id) : null;
    const f = formValvula.safeParse(req.body ?? {});
    const atual = id ? await dados.valvula(id) : null;
    const valores = { ...req.body, produto_id: atual?.produto_id ?? null };
    if (!f.success)
      return formularioValvula(res, valores, mensagemZod(f.error, ROTULOS_VALVULA), id);
    try {
      const r = await dados.salvarValvula(id, f.data);
      await auditar(res, id ? 'valvula.editar' : 'valvula.criar', 'valvula', r.id, r.antes, f.data);
      voltar(res, id ? '/valvulas' : `/valvulas/${r.id}`, `Válvula ${f.data.nome} salva.`);
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      formularioValvula(res, valores, e.message, id);
    }
  };
  app.post('/valvulas', exigir('config.valvula.editar'), salvarValvula);
  app.post('/valvulas/:id', exigir('config.valvula.editar'), salvarValvula);
  app.post('/valvulas/:id/produto', exigir('config.valvula.editar'), async (req, res) => {
    const id = String(req.params.id);
    const v = UUID.test(id) ? await dados.valvula(id) : null;
    if (!v) return pagina(res, 'erro', { titulo: 'Válvula não encontrada' }, 404);
    const produto = String(req.body?.produto_id ?? '').trim() || null;
    if (produto && !UUID.test(produto)) return formularioValvula(res, v, 'Produto inválido.', id);
    try {
      await dados.trocarProduto(id, produto, sessao(res).id);
      await auditar(
        res,
        'valvula.produto',
        'valvula',
        id,
        { produto_id: v.produto_id },
        { produto_id: produto },
      );
      voltar(
        res,
        `/valvulas/${id}`,
        produto ? 'Produto da válvula trocado.' : 'Válvula sem produto.',
      );
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      formularioValvula(res, v, e.message, id);
    }
  });

  // ---------- parâmetros ----------

  app.get('/parametros', exigir('config.estacao.editar'), async (_req, res) => {
    const [linhas, estacoes] = await Promise.all([dados.parametros(), dados.estacoes()]);
    const grupos: { nome: string; itens: unknown[] }[] = [];
    for (const def of CATALOGO_PARAMETROS) {
      let g = grupos.find((x) => x.nome === def.grupo);
      if (!g) grupos.push((g = { nome: def.grupo, itens: [] }));
      const daUnidade = linhas.find((l) => l.chave === def.chave && l.estacao_id === null);
      g.itens.push({
        chave: def.chave,
        rotulo: def.rotulo,
        explicacao: def.explicacao,
        unidade: daUnidade ? rotuloValor(def, daUnidade.valor) : rotuloValor(def, def.padrao),
        padrao: !daUnidade,
        estacoes: estacoes.flatMap((e) => {
          const l = linhas.find((x) => x.chave === def.chave && x.estacao_id === e.id);
          return l ? [{ codigo: e.codigo, valor: rotuloValor(def, l.valor) }] : [];
        }),
      });
    }
    pagina(res, 'parametros', { grupos });
  });

  const formularioParametro = async (
    res: Response,
    def: DefinicaoParametro,
    erro: string | null,
  ) => {
    const [linhas, estacoes] = await Promise.all([dados.parametros(), dados.estacoes()]);
    const daUnidade = linhas.find((l) => l.chave === def.chave && l.estacao_id === null);
    const escopo = (id: string, valor: unknown, definido: boolean) => ({
      id,
      definido,
      valor,
      marcados: Array.isArray(valor) ? valor : [],
      texto: valor === null || valor === undefined ? '' : String(valor),
    });
    pagina(
      res,
      'parametro',
      {
        def,
        erro,
        padrao: rotuloValor(def, def.padrao),
        unidade: escopo('unidade', daUnidade ? daUnidade.valor : def.padrao, !!daUnidade),
        estacoes: estacoes.map((e) => {
          const l = linhas.find((x) => x.chave === def.chave && x.estacao_id === e.id);
          return {
            ...escopo(e.id, l ? l.valor : (daUnidade?.valor ?? def.padrao), !!l),
            codigo: e.codigo,
            nome: e.nome,
          };
        }),
      },
      erro ? 400 : 200,
    );
  };
  const definicao = (chave: string) => CATALOGO_PARAMETROS.find((p) => p.chave === chave);

  app.get('/parametros/:chave', exigir('config.estacao.editar'), async (req, res) => {
    const def = definicao(String(req.params.chave));
    if (!def) return pagina(res, 'erro', { titulo: 'Parâmetro não encontrado' }, 404);
    formularioParametro(res, def, null);
  });
  app.post('/parametros/:chave', exigir('config.estacao.editar'), async (req, res) => {
    const def = definicao(String(req.params.chave));
    if (!def) return pagina(res, 'erro', { titulo: 'Parâmetro não encontrado' }, 404);
    const corpo = (req.body ?? {}) as Record<string, unknown>;
    const estacoes = await dados.estacoes();
    try {
      // Valida tudo antes de gravar: um erro não deixa a gravação pela metade.
      const mudancas: { estacao: string | null; valor: unknown }[] = [];
      for (const esc of [
        { id: 'unidade', estacao: null },
        ...estacoes.map((e) => ({ id: e.id as string, estacao: e.id as string })),
      ]) {
        const definir = corpo[`modo_${esc.id}`] === 'definir';
        mudancas.push({
          estacao: esc.estacao,
          valor: definir ? lerValor(def, corpo, esc.id) : undefined,
        });
      }
      for (const m of mudancas) {
        const r = await dados.salvarParametro(m.estacao, def.chave, m.valor);
        if (JSON.stringify(r.antes) !== JSON.stringify(m.valor ?? null)) {
          await auditar(
            res,
            'parametro.editar',
            'parametro',
            null,
            { chave: def.chave, estacao_id: m.estacao, valor: r.antes },
            { chave: def.chave, estacao_id: m.estacao, valor: m.valor ?? null },
          );
        }
      }
      voltar(res, '/parametros', `${def.rotulo}: salvo.`);
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      formularioParametro(res, def, e.message);
    }
  });

  // ---------- usuários ----------

  const ROTULOS_USUARIO = { codigo: 'Crachá', nome: 'Nome', login: 'Login (PIN)' };
  const formularioUsuario = async (
    res: Response,
    valores: Record<string, unknown>,
    erro: string | null,
    id: string | null,
  ) => {
    const [papeis, estacoes, atribuicoes, unidade] = await Promise.all([
      dados.papeis(),
      dados.estacoes(),
      id ? dados.atribuicoes(id) : Promise.resolve([]),
      dados.unidade(),
    ]);
    pagina(
      res,
      'usuario',
      { id, valores, erro, papeis, estacoes, atribuicoes, unidade, eu: id === sessao(res).id },
      erro ? 400 : 200,
    );
  };

  app.get('/usuarios', exigir('usuario.gerenciar'), async (_req, res) => {
    pagina(res, 'usuarios', { usuarios: await dados.usuarios() });
  });
  app.get('/usuarios/novo', exigir('usuario.gerenciar'), (_req, res) =>
    formularioUsuario(res, { ativo: true }, null, null),
  );
  app.get('/usuarios/:id', exigir('usuario.gerenciar'), async (req, res) => {
    const id = String(req.params.id);
    const u = UUID.test(id) ? await dados.usuario(id) : null;
    if (!u) return pagina(res, 'erro', { titulo: 'Usuário não encontrado' }, 404);
    formularioUsuario(res, u, null, id);
  });
  const salvarUsuario = async (req: Request, res: Response) => {
    const id = req.params.id ? String(req.params.id) : null;
    const f = formUsuario.safeParse(req.body ?? {});
    const atual = id ? await dados.usuario(id) : null;
    const valores = { ...req.body, tem_senha: atual?.tem_senha ?? false };
    if (!f.success)
      return formularioUsuario(res, valores, mensagemZod(f.error, ROTULOS_USUARIO), id);
    if (id === sessao(res).id && !f.data.ativo)
      return formularioUsuario(res, valores, 'Você não pode desativar o próprio usuário.', id);
    try {
      const r = await dados.salvarUsuario(id, f.data);
      await auditar(res, id ? 'usuario.editar' : 'usuario.criar', 'usuario', r.id, r.antes, f.data);
      voltar(res, `/usuarios/${r.id}`, `Usuário ${f.data.nome} salvo.`);
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      formularioUsuario(res, valores, e.message, id);
    }
  };
  app.post('/usuarios', exigir('usuario.gerenciar'), salvarUsuario);
  app.post('/usuarios/:id', exigir('usuario.gerenciar'), salvarUsuario);

  app.post('/usuarios/:id/senha', exigir('usuario.gerenciar'), async (req, res) => {
    const id = String(req.params.id);
    const u = UUID.test(id) ? await dados.usuario(id) : null;
    if (!u) return pagina(res, 'erro', { titulo: 'Usuário não encontrado' }, 404);
    if (req.body?.acao === 'remover') {
      if (id === sessao(res).id)
        return formularioUsuario(res, u, 'Você não pode remover a própria senha.', id);
      await dados.definirSenha(id, null);
      await auditar(res, 'usuario.senha.remover', 'usuario', id, null, null);
      return voltar(res, `/usuarios/${id}`, 'Senha removida.');
    }
    const f = formSenha.safeParse(req.body ?? {});
    if (!f.success)
      return formularioUsuario(
        res,
        u,
        mensagemZod(f.error, { nova: 'Senha', confirmacao: 'Confirmação' }),
        id,
      );
    await dados.definirSenha(id, await hashSenha(f.data.nova));
    await auditar(res, 'usuario.senha.definir', 'usuario', id, null, null);
    voltar(res, `/usuarios/${id}`, 'Senha definida.');
  });

  app.post('/usuarios/:id/atribuicoes', exigir('usuario.gerenciar'), async (req, res) => {
    const id = String(req.params.id);
    const u = UUID.test(id) ? await dados.usuario(id) : null;
    if (!u) return pagina(res, 'erro', { titulo: 'Usuário não encontrado' }, 404);
    const papel = String(req.body?.papel_id ?? '');
    const escopo = String(req.body?.escopo ?? '');
    try {
      if (!UUID.test(papel)) throw new ErroGestao('Escolha o papel.');
      const estacao = escopo === 'unidade' ? null : escopo;
      if (estacao !== null && !UUID.test(estacao))
        throw new ErroGestao('Escolha onde o papel vale.');
      const aid = await dados.atribuir(id, papel, estacao);
      await auditar(res, 'atribuicao.criar', 'atribuicao', aid, null, {
        usuario_id: id,
        papel_id: papel,
        estacao_id: estacao,
      });
      voltar(res, `/usuarios/${id}`, 'Papel atribuído.');
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      formularioUsuario(res, u, e.message, id);
    }
  });
  app.post(
    '/usuarios/:id/atribuicoes/:aid/remover',
    exigir('usuario.gerenciar'),
    async (req, res) => {
      const id = String(req.params.id);
      const aid = String(req.params.aid);
      const u = UUID.test(id) ? await dados.usuario(id) : null;
      if (!u || !UUID.test(aid))
        return pagina(res, 'erro', { titulo: 'Usuário não encontrado' }, 404);
      if (id === sessao(res).id)
        return formularioUsuario(res, u, 'Você não pode tirar os próprios papéis.', id);
      try {
        await dados.removerAtribuicao(id, aid);
        await auditar(res, 'atribuicao.remover', 'atribuicao', aid, null, null);
        voltar(res, `/usuarios/${id}`, 'Papel removido.');
      } catch (e) {
        if (!(e instanceof ErroGestao)) throw e;
        formularioUsuario(res, u, e.message, id);
      }
    },
  );

  // ---------- erros ----------

  app.use((_req: Request, res: Response) =>
    pagina(res, 'erro', { titulo: 'Página não encontrada' }, 404),
  );
  app.use((e: Error, _req: Request, res: Response, _next: NextFunction) => {
    log.erro(`gestão: ${e.stack ?? e.message}`);
    pagina(
      res,
      'erro',
      {
        titulo: 'Erro',
        texto: 'Não deu para concluir. Tente de novo; se continuar, veja o log do serviço.',
      },
      500,
    );
  });

  return app;
}
