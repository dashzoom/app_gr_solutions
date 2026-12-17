// OPs da unidade e a programação da produção. A OP vem do ERP (conn-erp, origem erp: só consulta)
// ou do cadastro manual daqui (origem manual: cria, edita e exclui). A programação (programacao_op)
// diz para qual estação a OP vai, a posição na fila e o início previsto; vale para as duas
// origens. A unidade grava; o sync leva ao global e às estações, onde a lista de OPs segue a fila.
import type pg from 'pg';
import { type Consulta, ErroGestao, type GestaoPg, emTransacao, traduzir } from './banco.js';

/** Status que o cadastro manual escolhe; o do ERP vem como o Totvs manda. */
export const STATUS_MANUAL = {
  liberada: 'Liberada',
  bloqueada: 'Bloqueada',
  cancelada: 'Cancelada',
} as const;
export type StatusManual = keyof typeof STATUS_MANUAL;

export const SITUACOES = {
  aberta: 'Aberta',
  em_envase: 'Em envase',
  concluida: 'Concluída',
  cancelada: 'Cancelada',
} as const;
export type Situacao = keyof typeof SITUACOES;

export type FiltroOps = {
  busca: string;
  situacao: 'abertas' | 'concluidas' | 'canceladas' | 'todas';
  origem: '' | 'erp' | 'manual';
  /** '' = todas, '-' = sem estação, ou o id da estação programada. */
  estacao: string;
  /** Período (AAAA-MM-DD, '' = aberto) na data de conclusão ou, sem ela, na entrega prevista. */
  de?: string;
  ate?: string;
};

export type LinhaOp = {
  id: string;
  codigo: string;
  lote_codigo: string | null;
  quantidade: number;
  status: string;
  origem: 'erp' | 'manual';
  data_prevista: Date | null;
  data_conclusao: Date | null;
  produto_id: string;
  produto_codigo: string;
  produto_descricao: string;
  estacao_id: string | null;
  estacao_codigo: string | null;
  estacao_nome: string | null;
  posicao: number | null;
  inicio_previsto: Date | null;
  observacao: string | null;
  reserva_estacao_id: string | null;
  reserva_estacao_nome: string | null;
  envases_previstos: number | null;
  kg_previsto: number | null;
  envases_feitos: number;
  kg_envasado: number;
  situacao: Situacao;
};

export type DadosOp = {
  codigo: string;
  produto_id: string;
  quantidade: number;
  lote_codigo: string | null;
  data_prevista: Date | null;
  status: StatusManual;
};

export type DadosProgramacao = {
  estacao_id: string | null;
  inicio_previsto: Date | null;
  observacao: string | null;
};

const SITUACAO_SQL = `case when o.data_conclusao is not null then 'concluida'
     when o.status = 'cancelada' then 'cancelada'
     when r.id is not null then 'em_envase'
     else 'aberta' end`;

/** Envases da OP: os da integração e os da OP manual da estação com o mesmo código. */
const DA_OP_TODOS = `(pr.ordem_producao_id = o.id or (pr.ordem_producao_id is null and pr.op_codigo = o.codigo))
                and pr.excluido_em is null`;
const DA_OP = `${DA_OP_TODOS} and pr.status = 'concluido'`;

const LINHA_OP = `
  select o.id, o.codigo, o.lote_codigo, o.quantidade::float as quantidade, o.status, o.origem,
         o.data_prevista, o.data_conclusao,
         pf.id as produto_id, coalesce(pf.codigo, '') as produto_codigo,
         coalesce(pf.descricao, '') as produto_descricao,
         pg.estacao_id, es.codigo as estacao_codigo, es.nome as estacao_nome, pg.posicao,
         pg.inicio_previsto, pg.observacao,
         r.estacao_id as reserva_estacao_id, er.nome as reserva_estacao_nome,
         (select sum(eo.quantidade)::float from estrutura_ordem_producao eo
            join produto p on p.id = eo.produto_id
           where eo.ordem_producao_id = o.id and eo.excluido_em is null and p.tipo = 'embalagem')
           as envases_previstos,
         (select sum(eo.quantidade)::float from estrutura_ordem_producao eo
            join produto p on p.id = eo.produto_id
           where eo.ordem_producao_id = o.id and eo.excluido_em is null and p.tipo = 'granel')
           as kg_previsto,
         (select count(*)::int from producao pr where ${DA_OP}) as envases_feitos,
         (select coalesce(sum(pr.peso_envasado), 0)::float from producao pr where ${DA_OP})
           as kg_envasado,
         ${SITUACAO_SQL} as situacao
    from ordem_producao o
    left join produto pf on pf.id = o.produto_final_id
    left join programacao_op pg on pg.ordem_producao_id = o.id and pg.excluido_em is null
    left join estacao es on es.id = pg.estacao_id
    left join reserva_op r on r.ordem_producao_id = o.id and r.fim is null and r.excluido_em is null
    left join estacao er on er.id = r.estacao_id`;

const ABERTA = `o.data_conclusao is null and o.status <> 'cancelada'`;

export class OpsPg {
  constructor(
    private readonly db: pg.Pool,
    private readonly gestao: GestaoPg,
  ) {}

  private async unidadeId(): Promise<string> {
    return (await this.gestao.unidade()).id;
  }

  /** O where da lista (e da contagem), com os parâmetros a partir de $1 = unidade. */
  private async filtroSql(f: FiltroOps): Promise<{ onde: string; p: unknown[] }> {
    const p: unknown[] = [await this.unidadeId()];
    const onde = ['o.unidade_id = $1', 'o.excluido_em is null'];
    if (f.situacao === 'abertas') onde.push(ABERTA);
    else if (f.situacao === 'concluidas') onde.push('o.data_conclusao is not null');
    else if (f.situacao === 'canceladas')
      onde.push(`o.status = 'cancelada' and o.data_conclusao is null`);
    if (f.origem) {
      p.push(f.origem);
      onde.push(`o.origem = $${p.length}`);
    }
    if (f.estacao === '-') onde.push('pg.estacao_id is null');
    else if (f.estacao) {
      p.push(f.estacao);
      onde.push(`pg.estacao_id = $${p.length}`);
    }
    if (f.busca) {
      p.push(`%${f.busca}%`);
      onde.push(
        `(o.codigo ilike $${p.length} or o.lote_codigo ilike $${p.length}
          or pf.codigo ilike $${p.length} or pf.descricao ilike $${p.length})`,
      );
    }
    // A data do dia no fuso do banco (o da unidade).
    if (f.de) {
      p.push(f.de);
      onde.push(`coalesce(o.data_conclusao, o.data_prevista)::date >= $${p.length}::date`);
    }
    if (f.ate) {
      p.push(f.ate);
      onde.push(`coalesce(o.data_conclusao, o.data_prevista)::date <= $${p.length}::date`);
    }
    return { onde: onde.join(' and '), p };
  }

  async lista(f: FiltroOps, limite = 500, offset = 0): Promise<LinhaOp[]> {
    const { onde, p } = await this.filtroSql(f);
    p.push(limite, offset);
    const r = await this.db.query<LinhaOp>(
      `${LINHA_OP} where ${onde}
        order by (o.data_conclusao is null) desc, coalesce(o.data_conclusao, o.data_prevista) desc nulls last,
                 o.codigo
        limit $${p.length - 1} offset $${p.length}`,
      p,
    );
    return r.rows;
  }

  /** Quantas OPs passam no filtro (para a paginação). */
  async total(f: FiltroOps): Promise<number> {
    const { onde, p } = await this.filtroSql(f);
    const r = await this.db.query<{ n: number }>(
      `select count(*)::int as n
         from ordem_producao o
         left join produto pf on pf.id = o.produto_final_id
         left join programacao_op pg on pg.ordem_producao_id = o.id and pg.excluido_em is null
        where ${onde}`,
      p,
    );
    return r.rows[0]!.n;
  }

  async contagem(): Promise<Record<FiltroOps['situacao'], number>> {
    const r = await this.db.query<Record<FiltroOps['situacao'], number>>(
      `select count(*) filter (where ${ABERTA})::int as abertas,
              count(*) filter (where o.data_conclusao is not null)::int as concluidas,
              count(*) filter (where o.status = 'cancelada' and o.data_conclusao is null)::int as canceladas,
              count(*)::int as todas
         from ordem_producao o where o.unidade_id = $1 and o.excluido_em is null`,
      [await this.unidadeId()],
    );
    return r.rows[0]!;
  }

  async op(id: string, db: Consulta = this.db): Promise<LinhaOp | null> {
    const r = await db.query<LinhaOp>(
      `${LINHA_OP} where o.id = $1 and o.unidade_id = $2 and o.excluido_em is null`,
      [id, await this.unidadeId()],
    );
    return r.rows[0] ?? null;
  }

  async porCodigo(codigo: string, db: Consulta = this.db): Promise<LinhaOp | null> {
    const r = await db.query<LinhaOp>(
      `${LINHA_OP} where o.codigo = $1 and o.unidade_id = $2 and o.excluido_em is null`,
      [codigo, await this.unidadeId()],
    );
    return r.rows[0] ?? null;
  }

  async estrutura(opId: string) {
    const r = await this.db.query(
      `select e.id, e.quantidade::float as quantidade, e.produto_tipo, p.codigo, p.descricao,
              coalesce(p.unidade_medida, case p.tipo when 'granel' then 'kg' else 'un' end) as unidade_medida
         from estrutura_ordem_producao e join produto p on p.id = e.produto_id
        where e.ordem_producao_id = $1 and e.excluido_em is null
        order by case p.tipo when 'granel' then 0 when 'embalagem' then 1 else 2 end, p.codigo`,
      [opId],
    );
    return r.rows;
  }

  /** Envases da OP, os mais recentes primeiro. */
  async envases(opId: string, limite = 50) {
    const r = await this.db.query(
      `select pr.id, pr.inicio, pr.peso_envasado::float as peso_envasado, pr.status,
              e.nome as estacao, u.nome as operador, emb.codigo as embalagem
         from ordem_producao o
         join producao pr on ${DA_OP_TODOS}
         join estacao e on e.id = pr.estacao_id
         left join usuario u on u.id = pr.operador_id
         left join produto emb on emb.id = pr.embalagem_id
        where o.id = $1
        order by pr.inicio desc limit $2`,
      [opId, limite],
    );
    return r.rows;
  }

  /** Acabados ativos que podem virar OP manual, com quantos componentes têm na estrutura. */
  async acabados() {
    const r = await this.db.query<{
      id: string;
      codigo: string;
      descricao: string;
      componentes: number;
    }>(
      `select p.id, p.codigo, p.descricao,
              (select count(*)::int from produto_estrutura pe
                where pe.produto_id = p.id and pe.excluido_em is null) as componentes
         from produto p
        where p.unidade_id = $1 and p.tipo = 'acabado' and p.ativo and p.excluido_em is null
        order by p.codigo`,
      [await this.unidadeId()],
    );
    return r.rows;
  }

  /** Estrutura da OP pela do produto: cada componente vezes a quantidade da OP. */
  private async montarEstrutura(c: Consulta, opId: string, produtoId: string, quantidade: number) {
    await c.query(
      `update estrutura_ordem_producao set excluido_em = now()
        where ordem_producao_id = $1 and excluido_em is null`,
      [opId],
    );
    const r = await c.query(
      `insert into estrutura_ordem_producao (ordem_producao_id, produto_id, quantidade, produto_tipo)
       select $1, pe.componente_id, round(pe.quantidade * $3, 3), c.tipo
         from produto_estrutura pe join produto c on c.id = pe.componente_id
        where pe.produto_id = $2 and pe.excluido_em is null and c.excluido_em is null`,
      [opId, produtoId, quantidade],
    );
    if (!r.rowCount)
      throw new ErroGestao(
        'O produto não tem estrutura: cadastre os componentes (granel e embalagem) no produto.',
      );
  }

  private async validarProduto(c: Consulta, produtoId: string) {
    const r = await c.query<{ tipo: string; ativo: boolean }>(
      `select tipo, ativo from produto where id = $1 and unidade_id = $2 and excluido_em is null`,
      [produtoId, await this.unidadeId()],
    );
    const p = r.rows[0];
    if (!p) throw new ErroGestao('Produto não encontrado.');
    if (p.tipo !== 'acabado') throw new ErroGestao('A OP é de um produto acabado.');
    if (!p.ativo) throw new ErroGestao('O produto está inativo.');
  }

  /** Cria ou altera uma OP manual. A estrutura sai da do produto; refeita se o produto ou a
   *  quantidade mudam (o produto só muda antes do primeiro envase). */
  async salvar(
    id: string | null,
    d: DadosOp,
    programacao?: DadosProgramacao,
  ): Promise<{ id: string; antes: LinhaOp | null }> {
    return emTransacao(this.db, async (c) => {
      await this.validarProduto(c, d.produto_id);
      const unidadeId = await this.unidadeId();
      try {
        if (!id) {
          const r = await c.query<{ id: string }>(
            `insert into ordem_producao (unidade_id, codigo, produto_final_id, quantidade, lote_codigo,
                                         data_prevista, status, origem, data_criacao)
             values ($1, $2, $3, $4, $5, $6, $7, 'manual', now()) returning id`,
            [
              unidadeId,
              d.codigo,
              d.produto_id,
              d.quantidade,
              d.lote_codigo,
              d.data_prevista,
              d.status,
            ],
          );
          const novo = r.rows[0]!.id;
          await this.montarEstrutura(c, novo, d.produto_id, d.quantidade);
          if (programacao) await this.programarCom(c, novo, programacao);
          return { id: novo, antes: null };
        }
        const antes = await this.op(id, c);
        if (!antes) throw new ErroGestao('OP não encontrada.');
        if (antes.origem !== 'manual')
          throw new ErroGestao('OP do ERP: os dados vêm da integração e não se alteram aqui.');
        if (antes.situacao === 'concluida') throw new ErroGestao('OP concluída não se altera.');
        if (antes.produto_id !== d.produto_id && antes.envases_feitos > 0)
          throw new ErroGestao('A OP já tem envases: o produto não muda mais.');
        if (d.status === 'cancelada' && antes.situacao === 'em_envase')
          throw new ErroGestao(`A OP está em envase na estação ${antes.reserva_estacao_nome}.`);
        await c.query(
          `update ordem_producao set codigo = $2, produto_final_id = $3, quantidade = $4,
                  lote_codigo = $5, data_prevista = $6, status = $7
            where id = $1`,
          [id, d.codigo, d.produto_id, d.quantidade, d.lote_codigo, d.data_prevista, d.status],
        );
        if (antes.produto_id !== d.produto_id || antes.quantidade !== d.quantidade)
          await this.montarEstrutura(c, id, d.produto_id, d.quantidade);
        if (programacao) await this.programarCom(c, id, programacao);
        return { id, antes };
      } catch (e) {
        if (e instanceof ErroGestao) throw e;
        const err = e as { constraint?: string };
        if (err.constraint === 'ordem_producao_codigo')
          throw new ErroGestao('Já existe uma OP com esse código na unidade.');
        traduzir(e);
      }
    });
  }

  /** Exclui uma OP manual sem envases nem reserva (com a estrutura e a programação). */
  async excluir(id: string): Promise<LinhaOp> {
    return emTransacao(this.db, async (c) => {
      const op = await this.op(id, c);
      if (!op) throw new ErroGestao('OP não encontrada.');
      if (op.origem !== 'manual') throw new ErroGestao('OP do ERP não se exclui aqui.');
      if (op.envases_feitos > 0 || op.situacao === 'em_envase')
        throw new ErroGestao('A OP já tem envases ou está em envase: cancele em vez de excluir.');
      for (const t of ['estrutura_ordem_producao', 'programacao_op'])
        await c.query(
          `update ${t} set excluido_em = now() where ordem_producao_id = $1 and excluido_em is null`,
          [id],
        );
      await c.query('update ordem_producao set excluido_em = now() where id = $1', [id]);
      return op;
    });
  }

  // ---------- programação ----------

  /** Estações ativas da unidade, com o que precisa para ver se uma OP serve nelas. */
  async estacoes() {
    const r = await this.db.query<{ id: string; codigo: string; nome: string }>(
      `select id, codigo, nome from estacao
        where unidade_id = $1 and ativa and excluido_em is null order by codigo`,
      [await this.unidadeId()],
    );
    return r.rows;
  }

  /** Por que a OP não serve na estação (null = serve): produto a granel numa válvula dela e,
   *  se ela tem a lista de acabados, o produto da OP na lista. */
  async incompatibilidade(c: Consulta, opId: string, estacaoId: string): Promise<string | null> {
    const r = await c.query<{
      nome: string | null;
      granel: boolean;
      tem_acabados: boolean;
      acabado: boolean;
    }>(
      `select (select nome from estacao where id = $2 and ativa and excluido_em is null) as nome,
              exists (select 1 from estrutura_ordem_producao eo
                        join valvula_produto vp on vp.produto_id = eo.produto_id
                             and vp.fim is null and vp.excluido_em is null
                        join valvula v on v.id = vp.valvula_id and v.ativa and v.excluido_em is null
                       where eo.ordem_producao_id = $1 and eo.excluido_em is null
                         and v.estacao_id = $2) as granel,
              exists (select 1 from estacao_produto ep where ep.estacao_id = $2 and ep.excluido_em is null)
                as tem_acabados,
              exists (select 1 from estacao_produto ep join ordem_producao o on o.produto_final_id = ep.produto_id
                       where ep.estacao_id = $2 and ep.excluido_em is null and o.id = $1) as acabado`,
      [opId, estacaoId],
    );
    const x = r.rows[0]!;
    if (!x.nome) return 'estação inativa ou inexistente';
    if (!x.granel) return `nenhuma válvula da estação ${x.nome} tem o produto a granel da OP`;
    if (x.tem_acabados && !x.acabado) return `a estação ${x.nome} não produz o produto da OP`;
    return null;
  }

  private async conferirDestino(c: Consulta, op: LinhaOp, estacaoId: string | null) {
    if (op.situacao === 'concluida' || op.situacao === 'cancelada')
      throw new ErroGestao(
        `OP ${op.codigo} ${SITUACOES[op.situacao].toLowerCase()}: não se programa.`,
      );
    if (op.reserva_estacao_id && estacaoId !== op.reserva_estacao_id)
      throw new ErroGestao(
        `OP ${op.codigo} em envase na estação ${op.reserva_estacao_nome}: termine ou libere a reserva antes de mudar.`,
      );
    if (estacaoId) {
      const motivo = await this.incompatibilidade(c, op.id, estacaoId);
      if (motivo) throw new ErroGestao(`OP ${op.codigo}: ${motivo}.`);
    }
  }

  private async proximaPosicao(c: Consulta, estacaoId: string | null): Promise<number> {
    const r = await c.query<{ n: number }>(
      `select coalesce(max(pg.posicao), 0)::int + 1 as n
         from programacao_op pg join ordem_producao o on o.id = pg.ordem_producao_id
        where pg.excluido_em is null and pg.estacao_id is not distinct from $1
          and o.unidade_id = $2 and o.excluido_em is null and ${ABERTA}`,
      [estacaoId, await this.unidadeId()],
    );
    return r.rows[0]!.n;
  }

  /** Grava a programação da OP (cria a linha se não houver); nova estação = fim da fila dela. */
  private async programarCom(c: pg.PoolClient, opId: string, d: DadosProgramacao) {
    const op = await this.op(opId, c);
    if (!op) throw new ErroGestao('OP não encontrada.');
    await this.conferirDestino(c, op, d.estacao_id);
    const atual = await c.query<{ id: string; estacao_id: string | null; posicao: number }>(
      `select id, estacao_id, posicao from programacao_op
        where ordem_producao_id = $1 and excluido_em is null`,
      [opId],
    );
    const l = atual.rows[0];
    const mudouFila = !l || l.estacao_id !== d.estacao_id;
    const posicao = mudouFila ? await this.proximaPosicao(c, d.estacao_id) : l.posicao;
    if (l)
      await c.query(
        `update programacao_op set estacao_id = $2, posicao = $3, inicio_previsto = $4, observacao = $5
          where id = $1`,
        [l.id, d.estacao_id, posicao, d.inicio_previsto, d.observacao],
      );
    else
      await c.query(
        `insert into programacao_op (ordem_producao_id, estacao_id, posicao, inicio_previsto, observacao)
         values ($1, $2, $3, $4, $5)`,
        [opId, d.estacao_id, posicao, d.inicio_previsto, d.observacao],
      );
    return op;
  }

  async programar(opId: string, d: DadosProgramacao): Promise<LinhaOp> {
    return emTransacao(this.db, (c) => this.programarCom(c, opId, d));
  }

  /** As OPs abertas, para o quadro: em envase primeiro, depois pela fila. */
  async abertas(): Promise<LinhaOp[]> {
    const r = await this.db.query<LinhaOp>(
      `${LINHA_OP} where o.unidade_id = $1 and o.excluido_em is null and ${ABERTA}
        order by (r.id is null), pg.posicao nulls last, coalesce(pg.inicio_previsto, o.data_prevista) nulls last,
                 o.codigo`,
      [await this.unidadeId()],
    );
    return r.rows;
  }

  /** Solta a OP numa fila (estação ou sem estação) e regrava a ordem dessa fila. */
  async mover(
    opId: string,
    estacaoId: string | null,
    ordem: string[],
  ): Promise<{ op: LinhaOp; de: string | null }> {
    return emTransacao(this.db, async (c) => {
      const op = await this.op(opId, c);
      if (!op) throw new ErroGestao('OP não encontrada.');
      await this.conferirDestino(c, op, estacaoId);
      const de = op.estacao_id;
      await this.programarCom(c, opId, {
        estacao_id: estacaoId,
        inicio_previsto: op.inicio_previsto,
        observacao: op.observacao,
      });
      const ids = [...new Set(ordem.includes(opId) ? ordem : [...ordem, opId])];
      const unidadeId = await this.unidadeId();
      // Na fila "sem estação" há OPs que nunca foram programadas: ganham a linha aqui.
      if (!estacaoId)
        await c.query(
          `insert into programacao_op (ordem_producao_id, estacao_id, posicao)
           select o.id, null, 0 from ordem_producao o
            where o.id = any($1::uuid[]) and o.unidade_id = $2 and o.excluido_em is null
              and not exists (select 1 from programacao_op pg
                               where pg.ordem_producao_id = o.id and pg.excluido_em is null)`,
          [ids, unidadeId],
        );
      for (const [i, id] of ids.entries()) {
        await c.query(
          `update programacao_op pg set posicao = $3
             from ordem_producao o
            where pg.ordem_producao_id = $1 and pg.excluido_em is null and o.id = pg.ordem_producao_id
              and o.unidade_id = $4 and pg.estacao_id is not distinct from $2 and pg.posicao <> $3`,
          [id, estacaoId, i + 1, unidadeId],
        );
      }
      return { op, de };
    });
  }
}
