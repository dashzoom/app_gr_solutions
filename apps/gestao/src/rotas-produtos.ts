// Telas de produtos (cadastro, estrutura do acabado, onde está) e do que cada estação envasa
// (acabados e embalagens).
import type express from 'express';
import type { RequestHandler, Response } from 'express';
import { z } from 'zod';
import { ErroGestao, type GestaoPg } from './banco.js';
import {
  UUID,
  decimalOuNulo,
  lista,
  marcado,
  mensagemZod,
  opcional,
  texto,
} from './formularios.js';
import {
  type DadosProduto,
  type ProdutosPg,
  TIPOS_PRODUTO,
  type TipoProduto,
  ehTipoProduto,
  unidadePadrao,
} from './produtos.js';
import { TAMANHO_PADRAO, lerPagina, paginacao, paramsPagina } from './paginacao.js';

export type Ferramentas = {
  pagina: (res: Response, nome: string, ctx?: Record<string, unknown>, status?: number) => void;
  exigir: (permissao: string) => RequestHandler;
  auditar: (
    res: Response,
    acao: string,
    entidade: string,
    id: string | null,
    antes: unknown,
    depois: unknown,
  ) => Promise<void>;
  voltar: (res: Response, caminho: string, ok: string) => void;
};

const formProduto = z.object({
  codigo: texto(64),
  descricao: texto(200),
  tipo: z.enum(['granel', 'acabado', 'embalagem', 'outro']),
  unidade_medida: opcional(16),
  peso_nominal: decimalOuNulo(0, 100000),
  ativo: marcado,
});
const ROTULOS_PRODUTO = {
  codigo: 'Código',
  descricao: 'Descrição',
  tipo: 'Tipo',
  unidade_medida: 'Unidade de medida',
  peso_nominal: 'Peso (kg)',
};

const formComponente = z.object({
  componente_id: z.string().regex(UUID, 'escolha o componente'),
  quantidade: decimalOuNulo(0.001, 1e9).refine((v) => v !== null, 'obrigatória'),
});

/** Explicação de cada tipo, no formulário e na lista. */
const AJUDA_TIPO: Record<TipoProduto, string> = {
  granel: 'Matéria-prima a granel: o que fica na válvula e é envasado (em kg).',
  acabado:
    'Produto final envasado: o produto da OP, com a estrutura de granel e embalagem. O peso é o peso alvo do envase (setpoint do DA-300); o código é o que o operador lê para validar o produto.',
  embalagem: 'Frasco, bombona ou balde; o peso é o da embalagem vazia (frasco no DA-300).',
  outro: 'Outros itens (rótulo, tampa) que podem entrar na estrutura.',
};

const tiposParaTela = (atual: string | null) =>
  Object.entries(TIPOS_PRODUTO).map(([valor, rotulo]) => ({
    valor,
    rotulo,
    ajuda: AJUDA_TIPO[valor as TipoProduto],
    marcado: valor === atual,
  }));

export function rotasProdutos(
  app: express.Express,
  dados: GestaoPg,
  produtos: ProdutosPg,
  f: Ferramentas,
): void {
  const { pagina, exigir, auditar, voltar } = f;
  const podeProduto = exigir('config.produto.editar');

  // ---------- lista ----------

  app.get('/produtos', podeProduto, async (req, res) => {
    const tipo = ehTipoProduto(req.query.tipo) ? req.query.tipo : null;
    const busca = typeof req.query.busca === 'string' ? req.query.busca.trim().slice(0, 60) : '';
    const pg = lerPagina(req.query as Record<string, unknown>);
    const [linhas, achados, contagem] = await Promise.all([
      produtos.lista({ tipo, busca }, pg.porPagina, pg.offset),
      produtos.total({ tipo, busca }),
      produtos.contagem(),
    ]);
    const total = Object.values(contagem).reduce((a, b) => a + b, 0);
    const link = (t: string | null, pagina = 1, porPagina = pg.porPagina) => {
      const q = new URLSearchParams();
      if (t) q.set('tipo', t);
      if (busca) q.set('busca', busca);
      paramsPagina(q, pagina, porPagina);
      return `/produtos${q.size ? `?${q}` : ''}`;
    };
    // Página além do fim (o filtro encolheu a lista): vai para a última.
    if (achados && pg.offset >= achados) {
      res.redirect(303, link(tipo, Math.ceil(achados / pg.porPagina)));
      return;
    }
    pagina(res, 'produtos', {
      tipo,
      busca,
      filtros: [
        { rotulo: 'Todos', n: total, link: link(null), ativo: !tipo },
        ...Object.entries(TIPOS_PRODUTO).map(([t, rotulo]) => ({
          rotulo,
          n: contagem[t as TipoProduto],
          link: link(t),
          ativo: t === tipo,
        })),
      ],
      produtos: linhas.map((p) => ({
        ...p,
        tipo_rotulo: TIPOS_PRODUTO[p.tipo],
        unidade_medida: p.unidade_medida || unidadePadrao(p.tipo),
      })),
      novo: `/produtos/novo${tipo ? `?tipo=${tipo}` : ''}`,
      p: paginacao(pg, achados, (n, por) => link(tipo, n, por)),
      por_pagina: pg.porPagina === TAMANHO_PADRAO ? null : pg.porPagina,
    });
  });

  // ---------- cadastro ----------

  const formulario = async (
    res: Response,
    valores: Record<string, unknown>,
    erro: string | null,
    id: string | null,
  ) => {
    const tipo = String(valores.tipo ?? '');
    const atual = id ? await produtos.produto(id) : null;
    const [estrutura, componentes, onde, usos] = atual
      ? await Promise.all([
          atual.tipo === 'acabado' ? produtos.estrutura(id!) : Promise.resolve([]),
          atual.tipo === 'acabado' ? produtos.componentesPossiveis() : Promise.resolve([]),
          produtos.ondeEsta(id!),
          produtos.usos(id!),
        ])
      : [[], [], null, []];
    pagina(
      res,
      'produto',
      {
        id,
        valores,
        erro,
        tipos: tiposParaTela(tipo),
        origem_erp: atual?.origem === 'erp',
        acabado: atual?.tipo === 'acabado',
        estrutura,
        componentes: componentes.map((c: { tipo: TipoProduto }) => ({
          ...c,
          tipo_rotulo: TIPOS_PRODUTO[c.tipo],
        })),
        onde,
        pode_excluir: !!atual && atual.origem !== 'erp' && usos.length === 0,
        tipo_travado: usos.length > 0,
      },
      erro ? 400 : 200,
    );
  };

  app.get('/produtos/novo', podeProduto, (req, res) =>
    formulario(
      res,
      { tipo: ehTipoProduto(req.query.tipo) ? req.query.tipo : 'granel', ativo: true },
      null,
      null,
    ),
  );
  app.get('/produtos/:id', podeProduto, async (req, res) => {
    const id = String(req.params.id);
    const p = UUID.test(id) ? await produtos.produto(id) : null;
    if (!p) return pagina(res, 'erro', { titulo: 'Produto não encontrado' }, 404);
    formulario(res, p, null, id);
  });

  const salvar = async (req: express.Request, res: Response) => {
    const id = req.params.id ? String(req.params.id) : null;
    const body = { unidade_medida: '', peso_nominal: '', ...req.body };
    const r = formProduto.safeParse(body);
    if (!r.success) return formulario(res, body, mensagemZod(r.error, ROTULOS_PRODUTO), id);
    try {
      const d: DadosProduto = r.data;
      const s = await produtos.salvar(id, d);
      await auditar(res, id ? 'produto.editar' : 'produto.criar', 'produto', s.id, s.antes, d);
      voltar(res, `/produtos/${s.id}`, `Produto ${d.codigo} salvo.`);
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      formulario(res, body, e.message, id);
    }
  };
  app.post('/produtos', podeProduto, salvar);
  app.post('/produtos/:id', podeProduto, salvar);

  app.post('/produtos/:id/excluir', podeProduto, async (req, res) => {
    const id = String(req.params.id);
    const p = UUID.test(id) ? await produtos.produto(id) : null;
    if (!p) return pagina(res, 'erro', { titulo: 'Produto não encontrado' }, 404);
    try {
      await produtos.excluir(id);
      await auditar(res, 'produto.excluir', 'produto', id, p, null);
      voltar(res, '/produtos', `Produto ${p.codigo} excluído.`);
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      formulario(res, p, e.message, id);
    }
  });

  // ---------- estrutura ----------

  app.post('/produtos/:id/estrutura', podeProduto, async (req, res) => {
    const id = String(req.params.id);
    const p = UUID.test(id) ? await produtos.produto(id) : null;
    if (!p) return pagina(res, 'erro', { titulo: 'Produto não encontrado' }, 404);
    const r = formComponente.safeParse({ componente_id: '', quantidade: '', ...req.body });
    if (!r.success)
      return formulario(
        res,
        p,
        mensagemZod(r.error, { componente_id: 'Componente', quantidade: 'Quantidade' }),
        id,
      );
    try {
      const s = await produtos.salvarComponente(id, r.data.componente_id, r.data.quantidade!);
      await auditar(
        res,
        'produto.estrutura',
        'produto',
        id,
        s.antes === null ? null : { componente_id: r.data.componente_id, quantidade: s.antes },
        { componente_id: r.data.componente_id, quantidade: r.data.quantidade },
      );
      voltar(res, `/produtos/${id}`, 'Estrutura salva.');
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      formulario(res, p, e.message, id);
    }
  });

  app.post('/produtos/:id/estrutura/:linha/remover', podeProduto, async (req, res) => {
    const id = String(req.params.id);
    const linha = String(req.params.linha);
    const p = UUID.test(id) ? await produtos.produto(id) : null;
    if (!p || !UUID.test(linha))
      return pagina(res, 'erro', { titulo: 'Produto não encontrado' }, 404);
    try {
      const s = await produtos.removerComponente(id, linha);
      await auditar(
        res,
        'produto.estrutura',
        'produto',
        id,
        { componente_id: s.componente_id },
        null,
      );
      voltar(res, `/produtos/${id}`, 'Componente removido da estrutura.');
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      formulario(res, p, e.message, id);
    }
  });

  // ---------- o que a estação envasa ----------

  const podeEstacao = exigir('config.estacao.editar');
  app.get('/estacoes/:id/embalagens', podeEstacao, (req, res) =>
    res.redirect(301, `/estacoes/${String(req.params.id)}/produtos`),
  );
  app.get('/estacoes/:id/produtos', podeEstacao, async (req, res) => {
    const id = String(req.params.id);
    const e = UUID.test(id) ? await dados.estacao(id) : null;
    if (!e) return pagina(res, 'erro', { titulo: 'Estação não encontrada' }, 404);
    const [acabados, embalagens] = await Promise.all([
      produtos.vinculosEstacao(id, 'acabado'),
      produtos.vinculosEstacao(id, 'embalagem'),
    ]);
    pagina(res, 'estacao-produtos', { estacao: e, acabados, embalagens });
  });
  app.post('/estacoes/:id/produtos', podeEstacao, async (req, res) => {
    const id = String(req.params.id);
    const e = UUID.test(id) ? await dados.estacao(id) : null;
    if (!e) return pagina(res, 'erro', { titulo: 'Estação não encontrada' }, 404);
    const ids = (campo: string) => lista(req.body?.[campo]).filter((x) => UUID.test(x));
    try {
      const a = await produtos.salvarVinculos(id, 'acabado', ids('acabado'));
      const b = await produtos.salvarVinculos(id, 'embalagem', ids('embalagem'));
      await auditar(
        res,
        'estacao.produtos',
        'estacao',
        id,
        { acabados: a.antes, embalagens: b.antes },
        { acabados: a.depois, embalagens: b.depois },
      );
      voltar(res, `/estacoes/${id}`, `Produtos e embalagens da estação ${e.codigo} salvos.`);
    } catch (err) {
      if (!(err instanceof ErroGestao)) throw err;
      pagina(res, 'erro', { titulo: 'Não foi possível salvar', texto: err.message }, 400);
    }
  });
}
