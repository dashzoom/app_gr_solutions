// Cadastro de produtos da unidade: granel (o que fica na válvula), acabado (o produto final da
// OP), embalagem e outro. Podem vir do ERP (origem erp, que o conn-erp sobrescreve) ou ser
// cadastrados aqui. Também a estrutura do acabado e o que cada estação pode envasar.
import type pg from 'pg';
import { ErroGestao, type GestaoPg, emTransacao, traduzir } from './banco.js';

export const TIPOS_PRODUTO = {
  granel: 'Granel',
  acabado: 'Acabado',
  embalagem: 'Embalagem',
  outro: 'Outro',
} as const;
export type TipoProduto = keyof typeof TIPOS_PRODUTO;
export const ehTipoProduto = (v: unknown): v is TipoProduto =>
  typeof v === 'string' && v in TIPOS_PRODUTO;

/** Unidade de medida quando o cadastro não diz: o granel vai em kg, o resto em unidades. */
export const unidadePadrao = (tipo: TipoProduto) => (tipo === 'granel' ? 'kg' : 'un');

export type DadosProduto = {
  codigo: string;
  descricao: string;
  tipo: TipoProduto;
  unidade_medida: string | null;
  peso_nominal: number | null;
  ativo: boolean;
};
export type Produto = DadosProduto & { id: string; origem: 'erp' | 'manual' };

export type LinhaProduto = Produto & {
  valvulas: number;
  estacoes: number;
  componentes: number;
};

/** Vínculos da estação com produtos: os acabados que ela produz e as embalagens que usa. */
const VINCULOS = {
  acabado: 'estacao_produto',
  embalagem: 'estacao_embalagem',
} as const;
export type TipoVinculo = keyof typeof VINCULOS;

export class ProdutosPg {
  constructor(
    private readonly db: pg.Pool,
    private readonly gestao: GestaoPg,
  ) {}

  private async unidadeId(): Promise<string> {
    return (await this.gestao.unidade()).id;
  }

  async lista(
    f: { tipo: TipoProduto | null; busca: string },
    limite = 500,
    offset = 0,
  ): Promise<LinhaProduto[]> {
    const r = await this.db.query(
      `select p.id, p.codigo, p.descricao, p.tipo, p.unidade_medida, p.peso_nominal, p.ativo, p.origem,
              (select count(*)::int from valvula_produto vp join valvula v on v.id = vp.valvula_id
                where vp.produto_id = p.id and vp.fim is null and vp.excluido_em is null
                  and v.excluido_em is null) as valvulas,
              (select count(*)::int from estacao_produto ep
                where ep.produto_id = p.id and ep.excluido_em is null)
              + (select count(*)::int from estacao_embalagem ee
                where ee.produto_id = p.id and ee.excluido_em is null) as estacoes,
              (select count(*)::int from produto_estrutura pe
                where pe.produto_id = p.id and pe.excluido_em is null) as componentes
         from produto p
        where p.unidade_id = $1 and p.excluido_em is null
          and ($2::text is null or p.tipo = $2)
          and ($3 = '' or p.codigo ilike '%' || $3 || '%' or p.descricao ilike '%' || $3 || '%')
        order by p.ativo desc, p.codigo
        limit $4 offset $5`,
      [await this.unidadeId(), f.tipo, f.busca, limite, offset],
    );
    return r.rows;
  }

  /** Quantos produtos passam no filtro (para a paginação). */
  async total(f: { tipo: TipoProduto | null; busca: string }): Promise<number> {
    const r = await this.db.query<{ n: number }>(
      `select count(*)::int as n from produto p
        where p.unidade_id = $1 and p.excluido_em is null
          and ($2::text is null or p.tipo = $2)
          and ($3 = '' or p.codigo ilike '%' || $3 || '%' or p.descricao ilike '%' || $3 || '%')`,
      [await this.unidadeId(), f.tipo, f.busca],
    );
    return r.rows[0]!.n;
  }

  /** Quantos produtos de cada tipo (para os filtros). */
  async contagem(): Promise<Record<TipoProduto, number>> {
    const r = await this.db.query<{ tipo: TipoProduto; n: number }>(
      `select tipo, count(*)::int as n from produto
        where unidade_id = $1 and excluido_em is null group by tipo`,
      [await this.unidadeId()],
    );
    const c = { granel: 0, acabado: 0, embalagem: 0, outro: 0 };
    for (const l of r.rows) c[l.tipo] = l.n;
    return c;
  }

  async produto(id: string): Promise<Produto | null> {
    const r = await this.db.query(
      `select id, codigo, descricao, tipo, unidade_medida, peso_nominal, ativo, origem from produto
        where id = $1 and unidade_id = $2 and excluido_em is null`,
      [id, await this.unidadeId()],
    );
    const p = r.rows[0];
    return p
      ? { ...p, peso_nominal: p.peso_nominal === null ? null : Number(p.peso_nominal) }
      : null;
  }

  /** Onde o produto aparece: o que impede trocar o tipo ou excluir. */
  async usos(id: string): Promise<string[]> {
    const r = await this.db.query<{ uso: string }>(
      `select 'na válvula ' || v.nome as uso
         from valvula_produto vp join valvula v on v.id = vp.valvula_id
        where vp.produto_id = $1 and vp.fim is null and vp.excluido_em is null and v.excluido_em is null
       union all
       select 'produto final de ' || count(*) || ' OP' from ordem_producao
        where produto_final_id = $1 and excluido_em is null having count(*) > 0
       union all
       select 'na estrutura de ' || count(*) || ' OP' from estrutura_ordem_producao
        where produto_id = $1 and excluido_em is null having count(*) > 0
       union all
       select 'em ' || count(*) || ' envase(s)' from producao
        where (produto_id = $1 or embalagem_id = $1) and excluido_em is null having count(*) > 0
       union all
       select 'na estrutura do ' || p.codigo from produto_estrutura pe join produto p on p.id = pe.produto_id
        where pe.componente_id = $1 and pe.excluido_em is null and p.excluido_em is null
       union all
       select 'na estação ' || e.codigo from estacao_produto ep join estacao e on e.id = ep.estacao_id
        where ep.produto_id = $1 and ep.excluido_em is null
       union all
       select 'na estação ' || e.codigo from estacao_embalagem ee join estacao e on e.id = ee.estacao_id
        where ee.produto_id = $1 and ee.excluido_em is null`,
      [id],
    );
    return r.rows.map((l) => l.uso);
  }

  async salvar(id: string | null, d: DadosProduto): Promise<{ id: string; antes: unknown }> {
    const antes = id ? await this.produto(id) : null;
    if (id && !antes) throw new ErroGestao('Produto não encontrado.');
    if (antes && antes.tipo !== d.tipo) {
      const usos = await this.usos(antes.id);
      if (usos.length)
        throw new ErroGestao(
          `O tipo não muda enquanto o produto está em uso (${usos.join(', ')}).`,
        );
    }
    const um = d.unidade_medida || unidadePadrao(d.tipo);
    try {
      if (id) {
        await this.db.query(
          `update produto set codigo = $2, descricao = $3, tipo = $4, unidade_medida = $5,
                  peso_nominal = $6, ativo = $7
            where id = $1`,
          [id, d.codigo, d.descricao, d.tipo, um, d.peso_nominal, d.ativo],
        );
        return { id, antes };
      }
      const r = await this.db.query<{ id: string }>(
        `insert into produto (unidade_id, codigo, descricao, tipo, unidade_medida, peso_nominal, ativo)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [await this.unidadeId(), d.codigo, d.descricao, d.tipo, um, d.peso_nominal, d.ativo],
      );
      return { id: r.rows[0]!.id, antes: null };
    } catch (e) {
      traduzir(e);
    }
  }

  async excluir(id: string): Promise<Produto> {
    const p = await this.produto(id);
    if (!p) throw new ErroGestao('Produto não encontrado.');
    if (p.origem === 'erp')
      throw new ErroGestao('Este produto vem do ERP: desative em vez de excluir.');
    const usos = await this.usos(id);
    if (usos.length)
      throw new ErroGestao(`Produto em uso (${usos.join(', ')}): desative em vez de excluir.`);
    await emTransacao(this.db, async (c) => {
      await c.query(
        'update produto_estrutura set excluido_em = now() where produto_id = $1 and excluido_em is null',
        [id],
      );
      await c.query('update produto set excluido_em = now() where id = $1', [id]);
    });
    return p;
  }

  // ---------- estrutura do acabado ----------

  async estrutura(produtoId: string) {
    const r = await this.db.query(
      `select pe.id, pe.quantidade, c.id as componente_id, c.codigo, c.descricao, c.tipo,
              coalesce(c.unidade_medida, case c.tipo when 'granel' then 'kg' else 'un' end) as unidade_medida,
              c.ativo
         from produto_estrutura pe join produto c on c.id = pe.componente_id
        where pe.produto_id = $1 and pe.excluido_em is null
        order by case c.tipo when 'granel' then 0 when 'embalagem' then 1 else 2 end, c.codigo`,
      [produtoId],
    );
    return r.rows;
  }

  /** Põe o componente na estrutura do acabado ou, se já estiver, troca a quantidade. */
  async salvarComponente(
    produtoId: string,
    componenteId: string,
    quantidade: number,
  ): Promise<{ antes: number | null }> {
    const p = await this.produto(produtoId);
    if (!p) throw new ErroGestao('Produto não encontrado.');
    if (p.tipo !== 'acabado') throw new ErroGestao('Só o produto acabado tem estrutura.');
    const c = await this.produto(componenteId);
    if (!c) throw new ErroGestao('Componente não encontrado.');
    if (c.tipo === 'acabado') throw new ErroGestao('Um acabado não entra na estrutura de outro.');
    try {
      const atual = await this.db.query<{ id: string; quantidade: string }>(
        `select id, quantidade from produto_estrutura
          where produto_id = $1 and componente_id = $2 and excluido_em is null`,
        [produtoId, componenteId],
      );
      const l = atual.rows[0];
      if (l) {
        await this.db.query('update produto_estrutura set quantidade = $2 where id = $1', [
          l.id,
          quantidade,
        ]);
        return { antes: Number(l.quantidade) };
      }
      await this.db.query(
        'insert into produto_estrutura (produto_id, componente_id, quantidade) values ($1, $2, $3)',
        [produtoId, componenteId, quantidade],
      );
      return { antes: null };
    } catch (e) {
      traduzir(e);
    }
  }

  async removerComponente(produtoId: string, linhaId: string): Promise<{ componente_id: string }> {
    const r = await this.db.query<{ componente_id: string }>(
      `update produto_estrutura set excluido_em = now()
        where id = $1 and produto_id = $2 and excluido_em is null returning componente_id`,
      [linhaId, produtoId],
    );
    if (!r.rows[0]) throw new ErroGestao('Componente não encontrado.');
    return r.rows[0];
  }

  /** Produtos que podem entrar numa estrutura (granel, embalagem e outro, ativos). */
  async componentesPossiveis() {
    const r = await this.db.query(
      `select id, codigo, descricao, tipo from produto
        where unidade_id = $1 and excluido_em is null and ativo and tipo <> 'acabado'
        order by case tipo when 'granel' then 0 when 'embalagem' then 1 else 2 end, codigo`,
      [await this.unidadeId()],
    );
    return r.rows;
  }

  /** Válvulas e estações onde o produto está hoje, e as OPs mais recentes dele. */
  async ondeEsta(id: string) {
    const [valvulas, estacoes, ops] = await Promise.all([
      this.db.query(
        `select v.id, v.nome, v.id_global, e.codigo as estacao_codigo, vp.inicio
           from valvula_produto vp join valvula v on v.id = vp.valvula_id
           left join estacao e on e.id = v.estacao_id
          where vp.produto_id = $1 and vp.fim is null and vp.excluido_em is null and v.excluido_em is null
          order by v.id_global`,
        [id],
      ),
      this.db.query(
        `select e.id, e.codigo, e.nome from estacao e
          where e.excluido_em is null and (
            exists (select 1 from estacao_produto ep where ep.estacao_id = e.id and ep.produto_id = $1 and ep.excluido_em is null)
            or exists (select 1 from estacao_embalagem ee where ee.estacao_id = e.id and ee.produto_id = $1 and ee.excluido_em is null))
          order by e.codigo`,
        [id],
      ),
      this.db.query(
        `select o.codigo, o.status, o.quantidade, o.data_prevista from ordem_producao o
          where o.excluido_em is null and (o.produto_final_id = $1 or exists (
            select 1 from estrutura_ordem_producao eo
             where eo.ordem_producao_id = o.id and eo.produto_id = $1 and eo.excluido_em is null))
          order by o.data_prevista desc nulls last, o.codigo desc limit 10`,
        [id],
      ),
    ]);
    return { valvulas: valvulas.rows, estacoes: estacoes.rows, ops: ops.rows };
  }

  // ---------- vínculos da estação ----------

  /** Produtos do tipo, marcando os vinculados à estação. */
  async vinculosEstacao(estacaoId: string, tipo: TipoVinculo) {
    const r = await this.db.query(
      `select p.id, p.codigo, p.descricao, p.peso_nominal, p.ativo,
              exists (select 1 from ${VINCULOS[tipo]} x
                       where x.estacao_id = $2 and x.produto_id = p.id and x.excluido_em is null) as marcado
         from produto p
        where p.unidade_id = $1 and p.tipo = $3 and p.excluido_em is null
        order by p.ativo desc, p.codigo`,
      [await this.unidadeId(), estacaoId, tipo],
    );
    return r.rows;
  }

  /** Deixa vinculados à estação exatamente os produtos dados (do tipo). */
  async salvarVinculos(
    estacaoId: string,
    tipo: TipoVinculo,
    ids: string[],
  ): Promise<{ antes: string[]; depois: string[] }> {
    if (!(await this.gestao.estacao(estacaoId))) throw new ErroGestao('Estação não encontrada.');
    for (const id of ids) {
      if ((await this.produto(id))?.tipo !== tipo)
        throw new ErroGestao(`${TIPOS_PRODUTO[tipo]} não encontrado.`);
    }
    const tabela = VINCULOS[tipo];
    return emTransacao(this.db, async (c) => {
      const atuais = await c.query<{ id: string; produto_id: string }>(
        `select id, produto_id from ${tabela} where estacao_id = $1 and excluido_em is null`,
        [estacaoId],
      );
      const antes = atuais.rows.map((l) => l.produto_id);
      for (const l of atuais.rows) {
        if (!ids.includes(l.produto_id))
          await c.query(`update ${tabela} set excluido_em = now() where id = $1`, [l.id]);
      }
      for (const id of ids) {
        if (!antes.includes(id))
          await c.query(`insert into ${tabela} (estacao_id, produto_id) values ($1, $2)`, [
            estacaoId,
            id,
          ]);
      }
      return { antes, depois: ids };
    });
  }
}
