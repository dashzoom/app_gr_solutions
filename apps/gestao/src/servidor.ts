// Rotas do gerenciamento: páginas renderizadas no servidor e formulários comuns (funciona no
// navegador do notebook e no quiosque da IHM). Cada área exige uma permissão do modelo de
// papéis; alterações vão para a auditoria.
import { randomBytes } from 'node:crypto';
import type { Registro } from '@envase/conector';
import {
  CATALOGO_PARAMETROS,
  conferirSenha,
  hashSenha,
  type DefinicaoParametro,
} from '@envase/shared';
import express, { type NextFunction, type Request, type Response } from 'express';
import QRCode from 'qrcode';
import { z } from 'zod';
import { diferencas, idsCitados, rotuloAcao } from './auditoria.js';
import {
  AGRUPAMENTOS,
  ErroGestao,
  type Agrupamento,
  type FiltroProducao,
  type GestaoPg,
} from './banco.js';
import { SENHA_INICIAL } from './inicial.js';
import type { Monitor } from './monitor.js';
import {
  UUID,
  inteiro,
  inteiroOuNulo,
  lista,
  marcado,
  mensagemZod,
  opcional,
  texto,
  uuidOuNulo,
} from './formularios.js';
import type { HorariosPg } from './horarios.js';
import type { ProdutosPg } from './produtos.js';
import { PASTA_PUBLIC, render } from './render.js';
import { csv } from './csv.js';
import { rotasHorarios } from './rotas-horarios.js';
import { rotasOps } from './rotas-ops.js';
import type { OpsPg } from './ops.js';
import { type OpcoesMonitor, rotasMonitor } from './rotas-monitor.js';
import { rotasProdutos } from './rotas-produtos.js';
import { COOKIE, Sessoes, lerCookie } from './sessao.js';

const COOKIE_QUIOSQUE = 'envase_quiosque';

/**
 * Grava (ou apaga) o cookie da sessão trocando só ele: o do quiosque pode ir na mesma resposta
 * (o ?quiosque=1 que a IHM abre cai no redirecionamento para o login).
 */
function cookieSessao(res: Response, valor: string): void {
  const atual = res.getHeader('Set-Cookie');
  const outros = (Array.isArray(atual) ? atual : atual ? [String(atual)] : []).filter(
    (c) => !c.startsWith(`${COOKIE}=`),
  );
  res.setHeader('Set-Cookie', [...outros, valor]);
}

/** Código de crachá aleatório: DZ e 16 caracteres base32 (80 bits), fácil para o leitor. */
export function codigoCracha(): string {
  const alfabeto = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  return 'DZ' + [...randomBytes(16)].map((b) => alfabeto[b % 32]).join('');
}

// Menu lateral em grupos, como na plataforma OEE Box. Item sem permissão: todo usuário da gestão.
type ItemMenu = {
  caminho: string;
  rotulo: string;
  icone: string;
  permissao?: string;
  /** Abre em outra aba e some no quiosque da IHM (outro equipamento, outro certificado). */
  externo?: boolean;
};
const MENU: { grupo: string; itens: ItemMenu[] }[] = [
  {
    grupo: 'Gerenciamento',
    itens: [
      { caminho: '/', rotulo: 'Painel', icone: 'dashboard' },
      {
        caminho: '/programacao',
        rotulo: 'Programação',
        icone: 'view_kanban',
        permissao: 'programacao.editar',
      },
      {
        caminho: '/ops',
        rotulo: 'Ordens de produção',
        icone: 'assignment',
        permissao: 'producao.ver',
      },
      {
        caminho: '/relatorios',
        rotulo: 'Relatórios',
        icone: 'analytics',
        permissao: 'relatorio.ver',
      },
    ],
  },
  {
    grupo: 'Configurações',
    itens: [
      {
        caminho: '/estacoes',
        rotulo: 'Estações e válvulas',
        icone: 'precision_manufacturing',
        permissao: 'config.estacao.editar',
      },
      {
        caminho: '/produtos',
        rotulo: 'Produtos',
        icone: 'inventory_2',
        permissao: 'config.produto.editar',
      },
      { caminho: '/clps', rotulo: 'CLP', icone: 'memory', permissao: 'config.clp.editar' },
      {
        caminho: '/parametros',
        rotulo: 'Parâmetros',
        icone: 'tune',
        permissao: 'config.estacao.editar',
      },
      {
        caminho: '/horarios',
        rotulo: 'Grade de horários',
        icone: 'schedule',
        permissao: 'config.horario.editar',
      },
    ],
  },
  {
    grupo: 'Acesso',
    itens: [
      { caminho: '/usuarios', rotulo: 'Usuários', icone: 'group', permissao: 'usuario.gerenciar' },
      { caminho: '/papeis', rotulo: 'Papéis', icone: 'badge', permissao: 'usuario.gerenciar' },
    ],
  },
  {
    grupo: 'Outros',
    itens: [
      { caminho: '/auditoria', rotulo: 'Auditoria', icone: 'history', permissao: 'auditoria.ver' },
      {
        caminho: '/monitor',
        rotulo: 'Monitor de dados e comunicação',
        icone: 'monitor_heart',
        permissao: 'monitor.ver',
      },
      {
        caminho: '/agente',
        rotulo: 'Agente da unidade',
        icone: 'settings_ethernet',
        permissao: 'monitor.ver',
        externo: true,
      },
    ],
  },
];
const AREAS = MENU.flatMap((g) => g.itens).filter(
  (i): i is ItemMenu & { permissao: string } => i.permissao !== undefined,
);
/** O item do menu de um caminho: o de prefixo mais longo (/ só vale para o painel). */
const itemAtivo = (caminho: string) =>
  MENU.flatMap((g) => g.itens)
    .filter((i) => (i.caminho === '/' ? caminho === '/' : caminho.startsWith(i.caminho)))
    .sort((x, y) => y.caminho.length - x.caminho.length)[0]?.caminho;
const PERMISSOES_GESTAO = new Set<string>([...AREAS.map((a) => a.permissao), 'producao.ver']);

export type OpcoesServidor = {
  dados: GestaoPg;
  produtos: ProdutosPg;
  horarios: HorariosPg;
  ops: OpsPg;
  sessoes: Sessoes;
  monitor: Monitor;
  /** Monitor de dados e comunicação (tráfego MQTT e espelho); sem ele a tela não é montada. */
  trafego?: Pick<OpcoesMonitor, 'trafego' | 'pedirEspelho'>;
  log: Registro;
  operacaoUrl: string;
  /** Agente de host da unidade; vazio: https://<endereço da gestão>:8443/. */
  agenteUrl?: string;
  versao: string;
};

type Sessao = { id: string; nome: string; permissoes: Set<string> };
type Locais = { sessao: Sessao; quiosque: boolean };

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
const formPapel = z.object({ nome: texto(80), descricao: opcional(200) });
const formSenha = z
  .object({ nova: z.string().min(4, 'mínimo de 4 caracteres').max(128), confirmacao: z.string() })
  .refine((f) => f.nova === f.confirmacao, {
    message: 'a confirmação não confere',
    path: ['confirmacao'],
  });

/** Data AAAA-MM-DD no fuso local, deslocada em dias. */
export function diaLocal(deslocamento = 0, agora = new Date()): string {
  const d = new Date(agora);
  d.setDate(d.getDate() + deslocamento);
  return d.toLocaleDateString('sv-SE');
}
const DIA = /^\d{4}-\d{2}-\d{2}$/;
/** Dia de um filtro (query string), ou o padrão. */
const dia = (v: unknown, padrao: string) =>
  typeof v === 'string' && DIA.test(v) && !Number.isNaN(Date.parse(v)) ? v : padrao;
/** Texto curto de um filtro, ou null. */
const filtro = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : null);

/** Filtro dos relatórios a partir da query string (o padrão é o dia de hoje). */
function lerFiltroProducao(q: Record<string, unknown>): FiltroProducao {
  const uuid = (v: unknown) => {
    const t = filtro(v);
    return t && UUID.test(t) ? t : null;
  };
  const status = ['concluido', 'cancelado', 'falha', 'todos'].includes(String(q.status))
    ? (String(q.status) as FiltroProducao['status'])
    : 'concluido';
  return {
    de: dia(q.de, diaLocal()),
    ate: dia(q.ate, diaLocal()),
    estacaoId: uuid(q.estacao),
    produtoId: uuid(q.produto),
    operadorId: uuid(q.operador),
    op: filtro(q.op),
    status,
    turno: filtro(q.turno),
  };
}

/** Query string do filtro (mais extras), sem os campos vazios. */
function queryFiltro(f: FiltroProducao, extra: Record<string, string> = {}): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({
    de: f.de,
    ate: f.ate,
    estacao: f.estacaoId,
    produto: f.produtoId,
    operador: f.operadorId,
    op: f.op,
    status: f.status === 'concluido' ? null : f.status,
    turno: f.turno,
    ...extra,
  }))
    if (v) p.set(k, v);
  return p.toString();
}

// ---------- papéis ----------

const GRUPOS_PERMISSAO = [
  { titulo: 'Operação na estação', prefixos: ['envase.', 'etiqueta.', 'bloqueio.', 'op.'] },
  { titulo: 'Consultas', prefixos: ['producao.', 'relatorio.', 'auditoria.'] },
  { titulo: 'Programação', prefixos: ['programacao.'] },
  { titulo: 'Configuração', prefixos: ['config.'] },
  { titulo: 'Administração', prefixos: ['usuario.', 'unidade.', 'monitor.'] },
];

/** Permissões agrupadas para a tela, marcadas conforme o papel e travadas as de fora do editor. */
function gruposPermissao(
  catalogo: { codigo: string; descricao: string }[],
  marcadas: Set<string>,
  doEditor: Set<string>,
) {
  const grupos = GRUPOS_PERMISSAO.map((g) => ({ titulo: g.titulo, permissoes: [] as object[] }));
  const outras = { titulo: 'Outras', permissoes: [] as object[] };
  for (const p of catalogo) {
    const i = GRUPOS_PERMISSAO.findIndex((g) => g.prefixos.some((x) => p.codigo.startsWith(x)));
    (i >= 0 ? grupos[i]! : outras).permissoes.push({
      ...p,
      marcada: marcadas.has(p.codigo),
      bloqueada: !doEditor.has(p.codigo),
    });
  }
  return [...grupos, outras].filter((g) => g.permissoes.length);
}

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
  const { dados, produtos, horarios, sessoes, monitor, log } = o;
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
      // Lax, como o da sessão: chega pelo link da IHM, que é de outra origem.
      res.append('Set-Cookie', `${COOKIE_QUIOSQUE}=1; Path=/; SameSite=Lax`);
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
        operacao_url: o.operacaoUrl,
        versao: o.versao,
        usuario: s ? { nome: s.nome } : null,
        menu: s
          ? MENU.map((g) => ({
              grupo: g.grupo,
              itens: g.itens
                .filter((i) => !i.permissao || s.permissoes.has(i.permissao))
                .filter((i) => !(i.externo && (res.locals as Locais).quiosque))
                .map((i) => ({ ...i, ativo: i.caminho === itemAtivo(res.req.path) })),
            })).filter((g) => g.itens.length)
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
    cookieSessao(res, sessoes.cabecalho(sessoes.criar(u.id, trocar), req.secure));
    res.redirect(303, trocar ? '/senha' : '/');
  });

  // ---------- sessão (tudo daqui para baixo) ----------

  app.use(async (req: Request, res: Response, next: NextFunction) => {
    const d = sessoes.ler(lerCookie(req.headers.cookie, COOKIE));
    const u = d ? await dados.usuarioAtivo(d.usuarioId) : null;
    const permissoes = u ? await dados.permissoes(u.id) : new Set<string>();
    if (!d || !u || ![...permissoes].some((p) => PERMISSOES_GESTAO.has(p))) {
      cookieSessao(res, Sessoes.apagar());
      if (req.method === 'GET') return res.redirect(303, '/login');
      return res.status(401).send('sessão expirada');
    }
    if (d.trocarSenha && req.path !== '/senha' && req.path !== '/sair')
      return res.redirect(303, '/senha');
    cookieSessao(res, sessoes.cabecalho(sessoes.renovar(d), req.secure));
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
    cookieSessao(res, Sessoes.apagar());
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
    cookieSessao(res, sessoes.cabecalho(sessoes.criar(sessao(res).id, false), req.secure));
    voltar(res, '/', 'Senha alterada.');
  });

  // Agente de host do IOT2050 (rede, VPN, serviços): outro serviço, com login próprio.
  app.get('/agente', exigir('monitor.ver'), (req, res) => {
    res.redirect(302, o.agenteUrl || `https://${req.hostname}:8443/`);
  });

  // ---------- painel ----------

  app.get('/', async (_req, res) => {
    const [unidade, estacoes, turno] = await Promise.all([
      dados.unidade(),
      dados.resumoEstacoes(),
      horarios.turnoAtual(),
    ]);
    pagina(res, 'painel', {
      unidade,
      turno,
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
  ) => {
    const [clps, valvulas, acabados, embalagens] = await Promise.all([
      dados.clps(),
      id ? dados.valvulas() : Promise.resolve([]),
      id ? produtos.vinculosEstacao(id, 'acabado') : Promise.resolve([]),
      id ? produtos.vinculosEstacao(id, 'embalagem') : Promise.resolve([]),
    ]);
    const marcados = (l: { marcado: boolean }[]) => l.filter((p) => p.marcado);
    pagina(
      res,
      'estacao',
      {
        id,
        valores,
        erro,
        clps,
        valvulas: valvulas.filter((v: { estacao_id: string | null }) => v.estacao_id === id),
        acabados: marcados(acabados),
        embalagens: marcados(embalagens),
        pode_valvula: (res.locals as Locais).sessao.permissoes.has('config.valvula.editar'),
      },
      erro ? 400 : 200,
    );
  };

  app.get('/estacoes', exigir('config.estacao.editar'), async (_req, res) => {
    const [estacoes, valvulas] = await Promise.all([dados.estacoes(), dados.valvulas()]);
    pagina(res, 'estacoes', {
      estacoes,
      sem_estacao: valvulas.filter((v: { estacao_id: string | null }) => !v.estacao_id),
    });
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
      voltar(res, `/estacoes/${r.id}`, `Estação ${f.data.codigo} salva.`);
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      formularioEstacao(res, req.body, e.message, id);
    }
  };
  app.post('/estacoes', exigir('config.estacao.editar'), salvarEstacao);
  app.post('/estacoes/:id', exigir('config.estacao.editar'), salvarEstacao);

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
      dados.produtos('granel'),
      id ? dados.historicoValvula(id) : Promise.resolve([]),
    ]);
    pagina(
      res,
      'valvula',
      { id, valores, erro, clps, estacoes, produtos, historico },
      erro ? 400 : 200,
    );
  };

  // As válvulas ficam na tela de cada estação (e as sem estação, na lista de estações).
  app.get('/valvulas', exigir('config.valvula.editar'), (_req, res) =>
    res.redirect(301, '/estacoes'),
  );
  app.get('/valvulas/nova', exigir('config.valvula.editar'), async (req, res) => {
    const clps = await dados.clps();
    const id = String(req.query.estacao ?? '');
    const e = UUID.test(id) ? await dados.estacao(id) : null;
    formularioValvula(
      res,
      {
        ativa: true,
        estacao_id: e?.id ?? '',
        clp_id: e?.clp_id ?? (clps.length === 1 ? clps[0].id : ''),
      },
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
      const destino = id && f.data.estacao_id ? `/estacoes/${f.data.estacao_id}` : '/estacoes';
      voltar(res, id ? destino : `/valvulas/${r.id}`, `Válvula ${f.data.nome} salva.`);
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

  // Crachá com QR: o QR traz o código do crachá (o que o leitor da estação lê). Gerar um
  // código novo invalida o crachá impresso antes (perdido ou levado por outra pessoa).
  app.get('/usuarios/:id/cracha', exigir('usuario.gerenciar'), async (req, res) => {
    const id = String(req.params.id);
    const u = UUID.test(id) ? await dados.usuario(id) : null;
    if (!u) return pagina(res, 'erro', { titulo: 'Usuário não encontrado' }, 404);
    const qr = await QRCode.toString(u.codigo, {
      type: 'svg',
      margin: 0,
      errorCorrectionLevel: 'M',
    });
    pagina(res, 'cracha', { pessoa: u, qr, unidade: await dados.unidade() });
  });
  app.post('/usuarios/:id/cracha', exigir('usuario.gerenciar'), async (req, res) => {
    const id = String(req.params.id);
    const u = UUID.test(id) ? await dados.usuario(id) : null;
    if (!u) return pagina(res, 'erro', { titulo: 'Usuário não encontrado' }, 404);
    const codigo = codigoCracha();
    await dados.trocarCodigo(id, codigo);
    // O código é credencial: a auditoria guarda só o final.
    await auditar(
      res,
      'usuario.cracha',
      'usuario',
      id,
      { codigo: `…${u.codigo.slice(-4)}` },
      {
        codigo: `…${codigo.slice(-4)}`,
      },
    );
    voltar(
      res,
      `/usuarios/${id}/cracha`,
      'Código novo gerado: imprima o crachá; o anterior não entra mais.',
    );
  });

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
      const papelDado = await dados.papel(papel);
      if (!papelDado) throw new ErroGestao('Papel não encontrado.');
      const faltam = papelDado.permissoes.filter((c) => !sessao(res).permissoes.has(c));
      if (faltam.length)
        throw new ErroGestao(
          `Você não pode dar um papel com permissões que você não tem (${faltam.join(', ')}).`,
        );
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
        const atribuicao = (await dados.atribuicoes(id)).find((x) => x.id === aid);
        const papel = atribuicao ? await dados.papel(atribuicao.papel_id) : null;
        const faltam = (papel?.permissoes ?? []).filter((c) => !sessao(res).permissoes.has(c));
        if (faltam.length)
          throw new ErroGestao(
            `Você não pode tirar um papel com permissões que você não tem (${faltam.join(', ')}).`,
          );
        await dados.removerAtribuicao(id, aid);
        await auditar(res, 'atribuicao.remover', 'atribuicao', aid, null, null);
        voltar(res, `/usuarios/${id}`, 'Papel removido.');
      } catch (e) {
        if (!(e instanceof ErroGestao)) throw e;
        formularioUsuario(res, u, e.message, id);
      }
    },
  );

  // ---------- relatórios de produção ----------

  const STATUS_ENVASE: Record<string, string> = {
    concluido: 'Concluído',
    cancelado: 'Cancelado',
    falha: 'Falha',
    em_andamento: 'Em andamento',
  };
  const opcoesRelatorio = async () => {
    const [estacoes, produtos, operadores] = await Promise.all([
      dados.estacoes(),
      dados.produtos('granel'),
      dados.operadores(),
    ]);
    return { estacoes, produtos, operadores };
  };
  const enviarCsv = (res: Response, nome: string, conteudo: string) => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${nome}"`);
    res.send(conteudo);
  };
  const agrupamento = (v: unknown): Agrupamento =>
    typeof v === 'string' && v in AGRUPAMENTOS ? (v as Agrupamento) : 'dia';

  app.get('/relatorios', exigir('relatorio.ver'), async (req, res) => {
    const f = lerFiltroProducao(req.query);
    const por = agrupamento(req.query.por);
    const [totais, grupos, opcoes] = await Promise.all([
      dados.totaisProducao(f),
      dados.producaoAgrupada(f, por),
      opcoesRelatorio(),
    ]);
    const fora = totais.fora_alto + totais.fora_baixo;
    pagina(res, 'relatorios', {
      f,
      por,
      ...opcoes,
      agrupamentos: Object.entries(AGRUPAMENTOS).map(([valor, g]) => ({
        valor,
        rotulo: g.rotulo,
        link: `/relatorios?${queryFiltro(f, { por: valor })}`,
        ativo: valor === por,
      })),
      rotulo_grupo: AGRUPAMENTOS[por].rotulo,
      totais: { ...totais, fora, fora_pct: totais.envases ? (100 * fora) / totais.envases : 0 },
      grupos: grupos.map((g) => ({
        ...g,
        // Do grupo para o detalhe: OP abre o relatório da OP; os outros, os envases filtrados.
        link:
          por === 'op'
            ? `/relatorios/op/${encodeURIComponent(g.chave)}`
            : `/relatorios/envases?${queryFiltro(
                por === 'dia'
                  ? { ...f, de: g.chave, ate: g.chave }
                  : por === 'turno'
                    ? { ...f, turno: g.chave }
                    : {
                        ...f,
                        estacaoId: por === 'estacao' ? g.chave : f.estacaoId,
                        produtoId: por === 'produto' ? g.chave : f.produtoId,
                        operadorId: por === 'operador' ? g.chave : f.operadorId,
                      },
              )}`,
      })),
      q: queryFiltro(f, { por }),
      q_envases: queryFiltro(f),
      sem_turno: queryFiltro({ ...f, turno: null }, { por }),
    });
  });

  app.get('/relatorios/resumo.csv', exigir('relatorio.ver'), async (req, res) => {
    const f = lerFiltroProducao(req.query);
    const por = agrupamento(req.query.por);
    const grupos = await dados.producaoAgrupada(f, por);
    enviarCsv(
      res,
      `producao-por-${por}-${f.de}-a-${f.ate}.csv`,
      csv(
        [
          AGRUPAMENTOS[por].rotulo,
          'Envases',
          'Kg',
          'Kg médio',
          'Acima',
          'Abaixo',
          'OPs',
          'Tempo médio (s)',
        ],
        grupos.map((g) => [
          g.nome,
          g.envases,
          g.kg,
          g.kg_medio,
          g.fora_alto,
          g.fora_baixo,
          g.ops,
          g.tempo_medio === null ? null : Math.round(g.tempo_medio * 10) / 10,
        ]),
      ),
    );
  });

  app.get('/relatorios/envases', exigir('relatorio.ver'), async (req, res) => {
    const f = lerFiltroProducao(req.query);
    const n = Math.max(1, Math.min(10_000, Number(req.query.pagina) || 1));
    const [{ linhas, mais }, opcoes] = await Promise.all([
      dados.envasesProducao(f, n),
      opcoesRelatorio(),
    ]);
    pagina(res, 'relatorio-envases', {
      f,
      ...opcoes,
      sem_turno: queryFiltro({ ...f, turno: null }),
      linhas: linhas.map((l) => ({
        ...l,
        desvio: l.peso_envasado === null ? null : l.peso_envasado - l.peso_alvo,
        status_rotulo: STATUS_ENVASE[l.status] ?? l.status,
      })),
      q: queryFiltro(f),
      anterior: n > 1 ? `/relatorios/envases?${queryFiltro(f, { pagina: String(n - 1) })}` : null,
      proxima: mais ? `/relatorios/envases?${queryFiltro(f, { pagina: String(n + 1) })}` : null,
    });
  });

  app.get('/relatorios/envases.csv', exigir('relatorio.ver'), async (req, res) => {
    const f = lerFiltroProducao(req.query);
    const { linhas } = await dados.envasesProducao(f, null);
    enviarCsv(
      res,
      `envases-${f.de}-a-${f.ate}.csv`,
      csv(
        [
          'Início',
          'Turno',
          'Estação',
          'OP',
          'OP manual',
          'Produto',
          'Embalagem',
          'Válvula',
          'Operador',
          'Alvo (kg)',
          'Envasado (kg)',
          'Desvio (kg)',
          'Tolerância',
          'Tempo (s)',
          'Situação',
          'ID',
        ],
        linhas.map((l) => [
          l.inicio,
          l.turno,
          l.estacao,
          l.op_codigo,
          l.op_manual ? 'sim' : 'não',
          l.produto,
          l.embalagem,
          l.valvula,
          l.operador,
          l.peso_alvo,
          l.peso_envasado,
          l.peso_envasado === null
            ? null
            : Math.round((l.peso_envasado - l.peso_alvo) * 1000) / 1000,
          l.fora_tolerancia === 'alto' ? 'acima' : l.fora_tolerancia === 'baixo' ? 'abaixo' : 'ok',
          l.tempo_envase,
          STATUS_ENVASE[l.status] ?? l.status,
          l.id,
        ]),
      ),
    );
  });

  app.get('/relatorios/op/:codigo', exigir('relatorio.ver'), async (req, res) => {
    const codigo = String(req.params.codigo).slice(0, 80);
    const r = await dados.relatorioOp(codigo);
    if (!r.op && !r.porEstacao.length)
      return pagina(res, 'erro', { titulo: 'OP não encontrada', texto: codigo }, 404);
    const envases = r.porEstacao.reduce((t, e) => t + (e.envases as number), 0);
    const kg = r.porEstacao.reduce((t, e) => t + (e.kg as number), 0);
    const previstos = (r.op?.envases_previstos as number | null) ?? null;
    const kgPrevisto = (r.op?.kg_previsto as number | null) ?? null;
    const f: FiltroProducao = {
      de: '2000-01-01',
      ate: diaLocal(1),
      estacaoId: null,
      produtoId: null,
      operadorId: null,
      op: codigo,
      status: 'todos',
      turno: null,
    };
    const { linhas, mais } = await dados.envasesProducao(f, 1);
    // Planejado (estrutura da OP) e consumido (consumos dos envases), por item.
    type Item = {
      codigo: string;
      descricao: string;
      tipo: string;
      planejado: number | null;
      consumido: number | null;
      unidade: string;
    };
    const itens = new Map<string, Item>();
    for (const e of (r.op?.estrutura as
      { codigo: string; descricao: string; tipo: string; quantidade: number }[] | null) ?? [])
      itens.set(e.codigo, {
        ...e,
        planejado: Number(e.quantidade),
        consumido: null,
        unidade: e.tipo === 'granel' ? 'kg' : 'un',
      });
    for (const c of r.consumo as {
      codigo: string;
      descricao: string;
      tipo: string;
      quantidade: number;
      unidade_medida: string;
    }[]) {
      const i = itens.get(c.codigo);
      if (i) Object.assign(i, { consumido: c.quantidade, unidade: c.unidade_medida });
      else
        itens.set(c.codigo, {
          ...c,
          planejado: null,
          consumido: c.quantidade,
          unidade: c.unidade_medida,
        });
    }
    pagina(res, 'relatorio-op', {
      itens: [...itens.values()],
      mais_envases: mais,
      codigo,
      ...r,
      envases,
      kg,
      previstos,
      kg_previsto: kgPrevisto,
      pct: previstos ? Math.min(100, (100 * envases) / previstos) : null,
      pct_kg: kgPrevisto ? Math.min(100, (100 * kg) / kgPrevisto) : null,
      linhas: linhas.map((l) => ({
        ...l,
        desvio: l.peso_envasado === null ? null : l.peso_envasado - l.peso_alvo,
        status_rotulo: STATUS_ENVASE[l.status] ?? l.status,
      })),
      q_envases: queryFiltro(f),
    });
  });

  // ---------- auditoria ----------

  app.get('/auditoria', exigir('auditoria.ver'), async (req, res) => {
    const q = req.query;
    const usuarioId = filtro(q.usuario);
    const onde = filtro(q.onde);
    const f = {
      de: dia(q.de, diaLocal(-6)),
      ate: dia(q.ate, diaLocal()),
      usuarioId: usuarioId && UUID.test(usuarioId) ? usuarioId : null,
      acao: filtro(q.acao),
      estacaoId: onde === 'unidade' || (onde && UUID.test(onde)) ? onde : null,
      pagina: Math.max(1, Math.min(1000, Number(q.pagina) || 1)),
    };
    const [{ linhas, mais }, usuarios, estacoes, acoes] = await Promise.all([
      dados.auditoria(f),
      dados.usuarios(),
      dados.estacoes(),
      dados.acoesAuditoria(),
    ]);
    const nomes = await dados.nomes(
      idsCitados(linhas.flatMap((l) => [l.antes, l.depois, l.registro_id])),
    );
    const link = (n: number) => {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries({
        de: f.de,
        ate: f.ate,
        usuario: f.usuarioId,
        acao: f.acao,
        onde: f.estacaoId,
      }))
        if (v) p.set(k, v);
      if (n > 1) p.set('pagina', String(n));
      return `/auditoria?${p}`;
    };
    pagina(res, 'auditoria', {
      f,
      usuarios,
      estacoes,
      acoes: acoes.map((a) => ({ valor: a, rotulo: rotuloAcao(a) })),
      linhas: linhas.map((l) => ({
        ...l,
        rotulo: rotuloAcao(l.acao),
        registro: l.registro_id ? (nomes.get(l.registro_id) ?? null) : null,
        mudancas: diferencas(l.antes, l.depois, nomes),
      })),
      anterior: f.pagina > 1 ? link(f.pagina - 1) : null,
      proxima: mais ? link(f.pagina + 1) : null,
    });
  });

  // ---------- papéis ----------

  const formularioPapel = async (
    res: Response,
    valores: { nome?: unknown; descricao?: unknown },
    marcadas: string[],
    erro: string | null,
    papel: { id: string; usuarios: number; global: boolean } | null,
  ) => {
    const catalogo = await dados.catalogoPermissoes();
    pagina(
      res,
      'papel',
      {
        id: papel?.id ?? null,
        usuarios: papel?.usuarios ?? 0,
        global: papel?.global ?? false,
        valores,
        erro,
        grupos: gruposPermissao(catalogo, new Set(marcadas), sessao(res).permissoes),
      },
      erro ? 400 : 200,
    );
  };

  app.get('/papeis', exigir('usuario.gerenciar'), async (_req, res) => {
    const [papeis, catalogo] = await Promise.all([
      dados.papeisDetalhe(),
      dados.catalogoPermissoes(),
    ]);
    const descricao = new Map(catalogo.map((c) => [c.codigo, c.descricao]));
    pagina(res, 'papeis', {
      papeis: papeis.map((p) => ({
        ...p,
        rotulos: p.permissoes.map((c) => descricao.get(c) ?? c),
      })),
    });
  });
  app.get('/papeis/novo', exigir('usuario.gerenciar'), (_req, res) =>
    formularioPapel(res, {}, [], null, null),
  );
  app.get('/papeis/:id', exigir('usuario.gerenciar'), async (req, res) => {
    const id = String(req.params.id);
    const p = UUID.test(id) ? await dados.papel(id) : null;
    if (!p) return pagina(res, 'erro', { titulo: 'Papel não encontrado' }, 404);
    formularioPapel(res, p, p.permissoes, null, p);
  });
  const salvarPapel = async (req: Request, res: Response) => {
    const id = req.params.id ? String(req.params.id) : null;
    const atual = id ? await dados.papel(id) : null;
    if (id && !atual) return pagina(res, 'erro', { titulo: 'Papel não encontrado' }, 404);
    const marcadas = lista(req.body?.permissao);
    const f = formPapel.safeParse({ descricao: '', ...req.body });
    // Na tela, as permissões que o editor não tem vêm desabilitadas (fora do formulário).
    const mostradas = [
      ...marcadas,
      ...(atual?.permissoes ?? []).filter((c) => !sessao(res).permissoes.has(c)),
    ];
    if (!f.success)
      return formularioPapel(
        res,
        req.body ?? {},
        mostradas,
        mensagemZod(f.error, { nome: 'Nome', descricao: 'Descrição' }),
        atual,
      );
    try {
      const r = await dados.salvarPapel(
        id,
        { ...f.data, permissoes: marcadas },
        sessao(res).permissoes,
        sessao(res).id,
      );
      await auditar(res, id ? 'papel.editar' : 'papel.criar', 'papel', r.id, r.antes, r.depois);
      voltar(res, '/papeis', `Papel ${f.data.nome} salvo.`);
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      formularioPapel(res, req.body ?? {}, mostradas, e.message, atual);
    }
  };
  app.post('/papeis', exigir('usuario.gerenciar'), salvarPapel);
  app.post('/papeis/:id', exigir('usuario.gerenciar'), salvarPapel);
  app.post('/papeis/:id/excluir', exigir('usuario.gerenciar'), async (req, res) => {
    const id = String(req.params.id);
    const p = UUID.test(id) ? await dados.papel(id) : null;
    if (!p) return pagina(res, 'erro', { titulo: 'Papel não encontrado' }, 404);
    try {
      if (p.global) throw new ErroGestao('Este papel vale no escopo global: exclua-o no global.');
      await dados.excluirPapel(id);
      await auditar(
        res,
        'papel.excluir',
        'papel',
        id,
        { nome: p.nome, permissoes: p.permissoes },
        null,
      );
      voltar(res, '/papeis', `Papel ${p.nome} excluído.`);
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      formularioPapel(res, p, p.permissoes, e.message, p);
    }
  });

  const ferramentas = { pagina, exigir, auditar, voltar };
  rotasProdutos(app, dados, produtos, ferramentas);
  rotasHorarios(app, horarios, ferramentas);
  rotasOps(app, o.ops, ferramentas);
  if (o.trafego) rotasMonitor(app, { dados, monitor, ...o.trafego }, ferramentas);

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
