// Telas das OPs (lista, cadastro manual, consulta da OP do ERP) e da programação da produção
// (quadro por estação e lista, arrastar entre filas, importar e exportar CSV), como no OEE Box.
import express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { ErroGestao } from './banco.js';
import { csv, dataCsv, lerCsv, numeroCsv } from './csv.js';
import { UUID, mensagemZod, opcional, texto, uuidOuNulo } from './formularios.js';
import { TAMANHO_PADRAO, lerPagina, paginacao, paramsPagina } from './paginacao.js';
import {
  type DadosOp,
  type DadosProgramacao,
  type FiltroOps,
  type LinhaOp,
  type OpsPg,
  SITUACOES,
  STATUS_MANUAL,
  type StatusManual,
} from './ops.js';
import type { Ferramentas } from './rotas-produtos.js';

/** Data do filtro de período (input type=date). */
const DIA = /^\d{4}-\d{2}-\d{2}$/;

const quandoForm = (campo: string) =>
  z
    .string()
    .trim()
    .transform((v, ctx) => {
      const d = dataCsv(v);
      if (d === undefined) {
        ctx.addIssue({ code: 'custom', message: `${campo} inválida` });
        return z.NEVER;
      }
      return d;
    });

const formProgramacao = z.object({
  estacao_id: uuidOuNulo,
  inicio_previsto: quandoForm('data'),
  observacao: opcional(500),
});

const formOp = formProgramacao.extend({
  codigo: texto(40),
  produto_id: z.string().regex(UUID, 'escolha o produto'),
  quantidade: z
    .string()
    .trim()
    .transform((v) => numeroCsv(v))
    .refine((v) => v !== null && v > 0 && v <= 1e7, 'maior que zero'),
  lote_codigo: opcional(40),
  data_prevista: quandoForm('data'),
  status: z.enum(Object.keys(STATUS_MANUAL) as [StatusManual, ...StatusManual[]]),
});

const ROTULOS = {
  codigo: 'Código da OP',
  produto_id: 'Produto',
  quantidade: 'Quantidade',
  lote_codigo: 'Lote',
  data_prevista: 'Data prevista',
  status: 'Status',
  estacao_id: 'Estação',
  inicio_previsto: 'Início previsto',
  observacao: 'Observação',
};

/** Valor de <input type="datetime-local"> (hora local do servidor). */
function paraInput(d: Date | null | undefined): string {
  if (!d) return '';
  const x = new Date(d);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}T${p(x.getHours())}:${p(x.getMinutes())}`;
}

const SELO_SITUACAO: Record<string, string> = {
  aberta: 'selo-neutro',
  em_envase: 'selo-ok',
  concluida: 'selo-neutro',
  cancelada: 'selo-erro',
};

/** O que as telas mostram de cada OP. */
function paraTela(o: LinhaOp) {
  const pct = o.envases_previstos
    ? Math.min(100, (o.envases_feitos / o.envases_previstos) * 100)
    : 0;
  return {
    ...o,
    situacao_rotulo: SITUACOES[o.situacao],
    situacao_selo: SELO_SITUACAO[o.situacao],
    pct: Math.round(pct),
    atrasada:
      o.situacao === 'aberta' && !!o.inicio_previsto && new Date(o.inicio_previsto) < new Date(),
  };
}

// ---------- CSV ----------

export const COLUNAS_CSV = [
  'estacao',
  'op',
  'produto_codigo',
  'quantidade',
  'lote',
  'data_prevista',
  'inicio_previsto',
  'observacao',
];
const COLUNAS_CONSULTA = [
  'posicao',
  'produto_descricao',
  'origem',
  'status',
  'situacao',
  'envases_previstos',
  'envases_feitos',
  'kg_previsto',
  'kg_envasado',
  'data_conclusao',
];

export function rotasOps(app: express.Express, ops: OpsPg, f: Ferramentas): void {
  const { pagina, exigir, auditar, voltar } = f;
  const ver = exigir('producao.ver');
  const editar = exigir('programacao.editar');
  const pode = (res: Response) =>
    (res.locals as { sessao?: { permissoes: Set<string> } }).sessao?.permissoes.has(
      'programacao.editar',
    ) ?? false;

  // ---------- lista ----------

  app.get('/ops', ver, async (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const situacoes = ['abertas', 'concluidas', 'canceladas', 'todas'] as const;
    const filtro: FiltroOps = {
      busca: (q.busca ?? '').trim().slice(0, 60),
      situacao: situacoes.includes(q.situacao as never)
        ? (q.situacao as FiltroOps['situacao'])
        : 'abertas',
      origem: q.origem === 'erp' || q.origem === 'manual' ? q.origem : '',
      estacao: q.estacao === '-' || UUID.test(q.estacao ?? '') ? q.estacao! : '',
      de: DIA.test(q.de ?? '') ? q.de! : '',
      ate: DIA.test(q.ate ?? '') ? q.ate! : '',
    };
    const pg = lerPagina(q);
    const [linhas, total, contagem, estacoes] = await Promise.all([
      ops.lista(filtro, pg.porPagina, pg.offset),
      ops.total(filtro),
      ops.contagem(),
      ops.estacoes(),
    ]);
    const link = (mudar: Partial<FiltroOps>, pagina = 1, porPagina = pg.porPagina) => {
      const x = { ...filtro, ...mudar };
      const p = new URLSearchParams();
      if (x.situacao !== 'abertas') p.set('situacao', x.situacao);
      if (x.origem) p.set('origem', x.origem);
      if (x.estacao) p.set('estacao', x.estacao);
      if (x.de) p.set('de', x.de);
      if (x.ate) p.set('ate', x.ate);
      if (x.busca) p.set('busca', x.busca);
      paramsPagina(p, pagina, porPagina);
      return `/ops${p.size ? `?${p}` : ''}`;
    };
    // Página além do fim (o filtro encolheu a lista): vai para a última.
    if (total && pg.offset >= total) {
      res.redirect(303, link({}, Math.ceil(total / pg.porPagina)));
      return;
    }
    const ROT = {
      abertas: 'Abertas',
      concluidas: 'Concluídas',
      canceladas: 'Canceladas',
      todas: 'Todas',
    };
    pagina(res, 'ops', {
      filtro,
      situacoes: situacoes.map((s) => ({
        rotulo: ROT[s],
        n: contagem[s],
        link: link({ situacao: s }),
        ativo: s === filtro.situacao,
      })),
      estacoes: estacoes.map((e) => ({ ...e, sel: e.id === filtro.estacao })),
      sem_estacao: filtro.estacao === '-',
      ops: linhas.map(paraTela),
      p: paginacao(pg, total, (n, por) => link({}, n, por)),
      com_periodo: !!(filtro.de || filtro.ate),
      por_pagina: pg.porPagina === TAMANHO_PADRAO ? null : pg.porPagina,
      sem_periodo: link({ de: '', ate: '' }),
      pode_editar: pode(res),
    });
  });

  // ---------- cadastro e consulta ----------

  const tela = async (
    res: Response,
    id: string | null,
    valores: Record<string, unknown>,
    erro: string | null,
  ) => {
    const op = id ? await ops.op(id) : null;
    const [acabados, estacoes, estrutura, envases] = await Promise.all([
      ops.acabados(),
      ops.estacoes(),
      op ? ops.estrutura(op.id) : Promise.resolve([]),
      op ? ops.envases(op.id) : Promise.resolve([]),
    ]);
    const editar = pode(res);
    const manual = !op || op.origem === 'manual';
    const aberta = !op || op.situacao === 'aberta' || op.situacao === 'em_envase';
    pagina(
      res,
      'op',
      {
        id,
        op: op ? paraTela(op) : null,
        valores,
        erro,
        acabados: acabados.map((a) => ({ ...a, sel: a.id === valores.produto_id })),
        estacoes: estacoes.map((e) => ({ ...e, sel: e.id === valores.estacao_id })),
        status: Object.entries(STATUS_MANUAL).map(([v, r]) => ({
          valor: v,
          rotulo: r,
          sel: v === (valores.status ?? 'liberada'),
        })),
        estrutura,
        envases,
        editar_dados: editar && manual && op?.situacao !== 'concluida',
        editar_programacao: editar && aberta && !!op,
        pode_excluir:
          editar && !!op && manual && op.envases_feitos === 0 && op.situacao !== 'em_envase',
      },
      erro ? 400 : 200,
    );
  };

  const valoresDe = (o: LinhaOp) => ({
    codigo: o.codigo,
    produto_id: o.produto_id,
    quantidade: o.quantidade,
    lote_codigo: o.lote_codigo ?? '',
    data_prevista: paraInput(o.data_prevista),
    status: o.status,
    estacao_id: o.estacao_id ?? '',
    inicio_previsto: paraInput(o.inicio_previsto),
    observacao: o.observacao ?? '',
  });

  app.get('/ops/nova', editar, (req, res) =>
    tela(
      res,
      null,
      {
        status: 'liberada',
        estacao_id: UUID.test(String(req.query.estacao)) ? req.query.estacao : '',
      },
      null,
    ),
  );

  app.get('/ops/:id', ver, async (req, res) => {
    const id = String(req.params.id);
    const o = UUID.test(id) ? await ops.op(id) : null;
    if (!o) return pagina(res, 'erro', { titulo: 'OP não encontrada' }, 404);
    tela(res, id, valoresDe(o), null);
  });

  const salvar = async (req: Request, res: Response) => {
    const id = req.params.id ? String(req.params.id) : null;
    const body = { observacao: '', lote_codigo: '', ...req.body } as Record<string, string>;
    const r = formOp.safeParse(body);
    if (!r.success) return tela(res, id, body, mensagemZod(r.error, ROTULOS));
    const d: DadosOp = {
      codigo: r.data.codigo,
      produto_id: r.data.produto_id,
      quantidade: r.data.quantidade!,
      lote_codigo: r.data.lote_codigo,
      data_prevista: r.data.data_prevista,
      status: r.data.status,
    };
    const prog: DadosProgramacao = {
      estacao_id: r.data.estacao_id,
      inicio_previsto: r.data.inicio_previsto,
      observacao: r.data.observacao,
    };
    try {
      const s = await ops.salvar(id, d, prog);
      await auditar(res, id ? 'op.editar' : 'op.criar', 'ordem_producao', s.id, s.antes, {
        ...d,
        ...prog,
      });
      voltar(res, `/ops/${s.id}`, `OP ${d.codigo} salva.`);
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      tela(res, id, body, e.message);
    }
  };
  app.post('/ops', editar, salvar);
  app.post('/ops/:id', editar, salvar);

  app.post('/ops/:id/programacao', editar, async (req, res) => {
    const id = String(req.params.id);
    const o = UUID.test(id) ? await ops.op(id) : null;
    if (!o) return pagina(res, 'erro', { titulo: 'OP não encontrada' }, 404);
    const body = { observacao: '', ...req.body } as Record<string, string>;
    const r = formProgramacao.safeParse(body);
    if (!r.success)
      return tela(res, id, { ...valoresDe(o), ...body }, mensagemZod(r.error, ROTULOS));
    try {
      await ops.programar(id, r.data);
      await auditar(
        res,
        'programacao.editar',
        'ordem_producao',
        id,
        { estacao_id: o.estacao_id, inicio_previsto: o.inicio_previsto, observacao: o.observacao },
        r.data,
      );
      voltar(res, `/ops/${id}`, `Programação da OP ${o.codigo} salva.`);
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      tela(res, id, { ...valoresDe(o), ...body }, e.message);
    }
  });

  app.post('/ops/:id/excluir', editar, async (req, res) => {
    const id = String(req.params.id);
    const atual = UUID.test(id) ? await ops.op(id) : null;
    if (!atual) return pagina(res, 'erro', { titulo: 'OP não encontrada' }, 404);
    try {
      const o = await ops.excluir(id);
      await auditar(res, 'op.excluir', 'ordem_producao', id, o, null);
      voltar(res, '/ops', `OP ${o.codigo} excluída.`);
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      tela(res, id, valoresDe(atual), e.message);
    }
  });

  // ---------- programação ----------

  app.get('/programacao', editar, async (req, res) => {
    const visao = req.query.visao === 'lista' ? 'lista' : 'quadro';
    const [abertas, estacoes] = await Promise.all([ops.abertas(), ops.estacoes()]);
    const colunas = [
      ...estacoes.map((e) => ({ id: e.id, codigo: e.codigo, nome: e.nome })),
      { id: '', codigo: '', nome: 'Sem estação' },
    ].map((c) => {
      const lista = abertas
        .filter((o) => (o.estacao_id ?? '') === c.id)
        .map((o, i) => ({ ...paraTela(o), ordem: i + 1 }));
      return {
        ...c,
        ops: lista,
        envases: lista.reduce(
          (a, o) => a + Math.max(0, (o.envases_previstos ?? 0) - o.envases_feitos),
          0,
        ),
        kg: lista.reduce((a, o) => a + (o.kg_previsto ?? 0), 0),
      };
    });
    pagina(res, 'programacao', {
      visao,
      colunas,
      total: abertas.length,
      lista: visao === 'lista' ? colunas.filter((c) => c.ops.length) : [],
    });
  });

  app.post('/programacao/mover', editar, express.json({ limit: '64kb' }), async (req, res) => {
    const b = req.body as { op?: unknown; estacao?: unknown; ordem?: unknown };
    const op = String(b.op ?? '');
    const estacao = b.estacao ? String(b.estacao) : null;
    const ordem = Array.isArray(b.ordem) ? b.ordem.map(String).filter((x) => UUID.test(x)) : [];
    if (!UUID.test(op) || (estacao && !UUID.test(estacao)))
      return void res.status(400).json({ erro: 'pedido inválido' });
    try {
      const r = await ops.mover(op, estacao, ordem.slice(0, 500));
      await auditar(
        res,
        'programacao.mover',
        'ordem_producao',
        op,
        { estacao_id: r.de },
        { estacao_id: estacao },
      );
      res.json({ ok: true });
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      res.status(409).json({ erro: e.message });
    }
  });

  app.get('/programacao/exportar.csv', editar, async (req, res) => {
    const todas = req.query.todas === '1';
    const linhas = todas
      ? await ops.lista({ busca: '', situacao: 'todas', origem: '', estacao: '' }, 5000)
      : await ops.abertas();
    const corpo = csv(
      [...COLUNAS_CSV, ...COLUNAS_CONSULTA],
      linhas.map((o) => [
        o.estacao_codigo ?? '',
        o.codigo,
        o.produto_codigo,
        o.quantidade,
        o.lote_codigo,
        o.data_prevista,
        o.inicio_previsto,
        o.observacao,
        o.posicao,
        o.produto_descricao,
        o.origem,
        o.status,
        SITUACOES[o.situacao],
        o.envases_previstos,
        o.envases_feitos,
        o.kg_previsto,
        o.kg_envasado,
        o.data_conclusao,
      ]),
    );
    const hoje = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="programacao-${hoje}.csv"`);
    res.send(corpo);
  });

  app.get('/programacao/modelo.csv', editar, (_req, res) => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="programacao-modelo.csv"');
    res.send(
      csv(COLUNAS_CSV, [
        ['acido', 'OP-1001', 'P-FINAL', 10, 'L-0001', '20/12/2026', '20/12/2026 08:00', ''],
        ['', 'OP-1002', 'P-FINAL20', 4, '', '', '', 'qualquer estação com o produto'],
      ]),
    );
  });

  /** Importa: OP nova vira OP manual com a estrutura do produto; OP aberta que já existe (do ERP
   *  ou manual) só tem a programação trocada. Cada linha vale sozinha; as recusadas voltam. */
  app.post(
    '/programacao/importar',
    editar,
    express.text({ type: ['text/csv', 'text/plain'], limit: '2mb' }),
    async (req, res) => {
      const linhas = lerCsv(typeof req.body === 'string' ? req.body : '');
      if (!linhas.length) return void res.status(400).json({ erro: 'arquivo vazio ou sem linhas' });
      if (!('op' in linhas[0]!))
        return void res.status(400).json({ erro: 'falta a coluna "op" no cabeçalho' });
      const estacoes = await ops.estacoes();
      const porCodigo = new Map(estacoes.map((e) => [e.codigo.toLowerCase(), e.id]));
      let criadas = 0;
      let atualizadas = 0;
      const erros: string[] = [];
      for (const [i, l] of linhas.entries()) {
        const n = i + 2; // 1 = cabeçalho
        const recusar = (m: string) => erros.push(`linha ${n}: ${m}`);
        const codigo = (l.op ?? '').trim();
        if (!codigo) {
          recusar('falta o código da OP');
          continue;
        }
        if (codigo.length > 40) {
          recusar('código da OP com mais de 40 caracteres');
          continue;
        }
        let estacaoId: string | null = null;
        if (l.estacao) {
          estacaoId = porCodigo.get(l.estacao.toLowerCase()) ?? null;
          if (!estacaoId) {
            recusar(`estação ${l.estacao} não existe ou está inativa`);
            continue;
          }
        }
        const inicio = dataCsv(l.inicio_previsto ?? '');
        const prevista = dataCsv(l.data_prevista ?? '');
        if (inicio === undefined || prevista === undefined) {
          recusar('data inválida (use dd/mm/aaaa hh:mm)');
          continue;
        }
        const prog: DadosProgramacao = {
          estacao_id: estacaoId,
          inicio_previsto: inicio,
          observacao: (l.observacao ?? '').slice(0, 500) || null,
        };
        try {
          const existe = await ops.porCodigo(codigo);
          if (existe) {
            await ops.programar(existe.id, prog);
            atualizadas++;
            continue;
          }
          const quantidade = numeroCsv(l.quantidade ?? '');
          if (!quantidade || quantidade <= 0) {
            recusar('OP nova: informe a quantidade');
            continue;
          }
          const produto = (await ops.acabados()).find(
            (a) => a.codigo.toLowerCase() === (l.produto_codigo ?? '').trim().toLowerCase(),
          );
          if (!produto) {
            recusar(`OP nova: produto acabado ${l.produto_codigo || '(vazio)'} não encontrado`);
            continue;
          }
          await ops.salvar(
            null,
            {
              codigo,
              produto_id: produto.id,
              quantidade,
              lote_codigo: (l.lote ?? '').slice(0, 40) || null,
              data_prevista: prevista,
              status: 'liberada',
            },
            prog,
          );
          criadas++;
        } catch (e) {
          if (!(e instanceof ErroGestao)) throw e;
          recusar(e.message);
        }
      }
      await auditar(res, 'programacao.importar', 'ordem_producao', null, null, {
        linhas: linhas.length,
        criadas,
        atualizadas,
        recusadas: erros.length,
      });
      res.json({ criadas, atualizadas, erros });
    },
  );
}
