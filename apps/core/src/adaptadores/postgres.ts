import type pg from 'pg';
import { resolverParametros, type Parametros } from '../motor/parametros.js';
import type {
  Cadastro,
  ItemEstrutura,
  NovoEnvase,
  Operador,
  OrdemProducao,
  Producoes,
  Produto,
  ProdutoNaValvula,
  Valvula,
  Auditoria,
} from '../motor/portas.js';

type Banco = Pick<pg.Pool, 'query'>;

/** Roda fn numa transação: com um Pool, num cliente só dele; com um Client, nele mesmo. */
async function transacao<T>(db: Banco, fn: (q: Banco) => Promise<T>): Promise<T> {
  const pool = 'connect' in db && 'totalCount' in db ? (db as pg.Pool) : null;
  const q: Banco & { release?: () => void } = pool ? await pool.connect() : db;
  try {
    await q.query('begin');
    const r = await fn(q);
    await q.query('commit');
    return r;
  } catch (e) {
    await q.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    q.release?.();
  }
}

type LinhaProduto = Omit<Produto, 'peso_nominal'> & { peso_nominal: string | null };

export interface IdentidadeEstacao {
  estacaoId: string;
  unidadeId: string;
}

/** Ids da estação a partir dos códigos (os mesmos dos tópicos MQTT). */
export async function identificarEstacao(
  db: Banco,
  unidade: string,
  estacao: string,
): Promise<IdentidadeEstacao> {
  const r = await db.query<{ estacao_id: string; unidade_id: string }>(
    `select e.id as estacao_id, e.unidade_id
       from estacao e join unidade u on u.id = e.unidade_id
      where u.codigo = $1 and e.codigo = $2
        and e.excluido_em is null and u.excluido_em is null`,
    [unidade, estacao],
  );
  const linha = r.rows[0];
  if (!linha) {
    throw new Error(
      `estação "${estacao}" da unidade "${unidade}" não está no banco local (a carga da unidade já chegou?)`,
    );
  }
  return { estacaoId: linha.estacao_id, unidadeId: linha.unidade_id };
}

const numero = (v: string | number | null): number | null => (v === null ? null : Number(v));

export class CadastroPg implements Cadastro {
  constructor(
    private readonly db: Banco,
    private readonly id: IdentidadeEstacao,
  ) {}

  private async usuario<T extends Operador>(campo: 'codigo' | 'login', valor: string) {
    const r = await this.db.query<T>(
      `select u.id, u.codigo, u.nome, u.ativo, u.senha_hash,
              exists (
                select 1
                  from atribuicao a
                  join papel_permissao pp on pp.papel_id = a.papel_id and pp.excluido_em is null
                  join permissao p on p.id = pp.permissao_id and p.excluido_em is null
                 where a.usuario_id = u.id and a.excluido_em is null
                   and p.codigo = 'envase.operar'
                   and (a.escopo_tipo = 'global'
                        or (a.escopo_tipo = 'unidade' and a.escopo_id = $2)
                        or (a.escopo_tipo = 'estacao' and a.escopo_id = $3))
              ) as pode_operar
         from usuario u
        where u.${campo} = $1 and u.excluido_em is null`,
      [valor, this.id.unidadeId, this.id.estacaoId],
    );
    return r.rows[0] ?? null;
  }

  async operador(codigo: string): Promise<Operador | null> {
    const u = await this.usuario<Operador & { senha_hash?: string | null }>('codigo', codigo);
    if (!u) return null;
    const { senha_hash: _, ...op } = u;
    return op;
  }

  async temPermissao(usuarioId: string, permissao: string): Promise<boolean> {
    const r = await this.db.query(
      `select 1
         from atribuicao a
         join papel_permissao pp on pp.papel_id = a.papel_id and pp.excluido_em is null
         join permissao p on p.id = pp.permissao_id and p.excluido_em is null
        where a.usuario_id = $1 and a.excluido_em is null and p.codigo = $2
          and (a.escopo_tipo = 'global'
               or (a.escopo_tipo = 'unidade' and a.escopo_id = $3)
               or (a.escopo_tipo = 'estacao' and a.escopo_id = $4))
        limit 1`,
      [usuarioId, permissao, this.id.unidadeId, this.id.estacaoId],
    );
    return (r.rowCount ?? 0) > 0;
  }

  operadorPorPin(pin: string) {
    return this.usuario<Operador & { senha_hash: string | null }>('login', pin);
  }

  async op(codigo: string): Promise<OrdemProducao | null> {
    const r = await this.db.query<Omit<OrdemProducao, 'quantidade'> & { quantidade: string }>(
      `select o.id, o.codigo, o.status, o.data_conclusao, coalesce(p.descricao, '') as descricao,
              o.produto_final_id, o.quantidade, o.data_prevista, o.lote_codigo
         from ordem_producao o left join produto p on p.id = o.produto_final_id
        where o.unidade_id = $1 and o.codigo = $2 and o.excluido_em is null`,
      [this.id.unidadeId, codigo],
    );
    const o = r.rows[0];
    return o ? { ...o, quantidade: Number(o.quantidade) } : null;
  }

  async produto(codigo: string): Promise<Produto | null> {
    const r = await this.db.query<LinhaProduto>(
      `select id, codigo, descricao, tipo, peso_nominal, ativo
         from produto
        where unidade_id = $1 and codigo = $2 and excluido_em is null`,
      [this.id.unidadeId, codigo],
    );
    const p = r.rows[0];
    return p ? { ...p, peso_nominal: numero(p.peso_nominal) } : null;
  }

  async produtoPorId(id: string): Promise<Produto | null> {
    const r = await this.db.query<LinhaProduto>(
      `select id, codigo, descricao, tipo, peso_nominal, ativo
         from produto
        where unidade_id = $1 and id = $2 and excluido_em is null`,
      [this.id.unidadeId, id],
    );
    const p = r.rows[0];
    return p ? { ...p, peso_nominal: numero(p.peso_nominal) } : null;
  }

  async estruturaProduto(produtoId: string): Promise<ItemEstrutura[]> {
    const r = await this.db.query<LinhaProduto & { quantidade: string }>(
      `select p.id, p.codigo, p.descricao, p.tipo, p.peso_nominal, p.ativo, e.quantidade
         from produto_estrutura e join produto p on p.id = e.componente_id
        where e.produto_id = $1 and e.excluido_em is null
          and p.ativo and p.excluido_em is null
        order by p.codigo`,
      [produtoId],
    );
    return r.rows.map((p) => ({
      ...p,
      peso_nominal: numero(p.peso_nominal),
      quantidade: Number(p.quantidade),
    }));
  }

  async estrutura(opId: string): Promise<ItemEstrutura[]> {
    const r = await this.db.query<LinhaProduto & { quantidade: string }>(
      `select p.id, p.codigo, p.descricao, p.tipo, p.peso_nominal, p.ativo, e.quantidade
         from estrutura_ordem_producao e join produto p on p.id = e.produto_id
        where e.ordem_producao_id = $1 and e.excluido_em is null
          and p.ativo and p.excluido_em is null
        order by p.codigo`,
      [opId],
    );
    return r.rows.map((p) => ({
      ...p,
      peso_nominal: numero(p.peso_nominal),
      quantidade: Number(p.quantidade),
    }));
  }

  async envasesDaOp(codigo: string): Promise<{ envases: number; kg: number }> {
    const r = await this.db.query<{ envases: number; kg: string }>(
      `select count(*)::int as envases, coalesce(sum(peso_envasado), 0) as kg
         from producao
        where estacao_id = $1 and op_codigo = $2 and status = 'concluido' and excluido_em is null`,
      [this.id.estacaoId, codigo],
    );
    return { envases: r.rows[0]?.envases ?? 0, kg: Number(r.rows[0]?.kg ?? 0) };
  }

  async valvulaComProduto(produtoId: string): Promise<Valvula | null> {
    const r = await this.db.query<Valvula>(
      `select v.id, v.id_global, v.nome
         from valvula v
         join valvula_produto vp on vp.valvula_id = v.id and vp.fim is null and vp.excluido_em is null
        where v.estacao_id = $1 and v.ativa and v.excluido_em is null and vp.produto_id = $2
        order by v.id_global
        limit 1`,
      [this.id.estacaoId, produtoId],
    );
    return r.rows[0] ?? null;
  }

  async produtosDaEstacao(): Promise<ProdutoNaValvula[]> {
    const r = await this.db.query<
      LinhaProduto & { valvula_id: string; id_global: number; valvula_nome: string }
    >(
      `select distinct on (p.id)
              p.id, p.codigo, p.descricao, p.tipo, p.peso_nominal, p.ativo,
              v.id as valvula_id, v.id_global, v.nome as valvula_nome
         from valvula v
         join valvula_produto vp on vp.valvula_id = v.id and vp.fim is null and vp.excluido_em is null
         join produto p on p.id = vp.produto_id and p.ativo and p.excluido_em is null
        where v.estacao_id = $1 and v.ativa and v.excluido_em is null and p.tipo = 'granel'
        order by p.id, v.id_global`,
      [this.id.estacaoId],
    );
    return r.rows
      .map(({ valvula_id, id_global, valvula_nome, ...p }) => ({
        produto: { ...p, peso_nominal: numero(p.peso_nominal) },
        valvula: { id: valvula_id, id_global, nome: valvula_nome },
      }))
      .sort((a, b) => a.valvula.id_global - b.valvula.id_global);
  }

  async embalagensDaEstacao(): Promise<Produto[]> {
    const r = await this.db.query<LinhaProduto>(
      `select p.id, p.codigo, p.descricao, p.tipo, p.peso_nominal, p.ativo
         from estacao_embalagem ee join produto p on p.id = ee.produto_id
        where ee.estacao_id = $1 and ee.excluido_em is null
          and p.tipo = 'embalagem' and p.ativo and p.excluido_em is null
        order by p.codigo`,
      [this.id.estacaoId],
    );
    return r.rows.map((p) => ({ ...p, peso_nominal: numero(p.peso_nominal) }));
  }

  async acabadosDaEstacao(): Promise<string[]> {
    const r = await this.db.query<{ produto_id: string }>(
      `select produto_id from estacao_produto where estacao_id = $1 and excluido_em is null`,
      [this.id.estacaoId],
    );
    return r.rows.map((l) => l.produto_id);
  }

  async programadaParaOutra(opId: string): Promise<string | null> {
    const r = await this.db.query<{ nome: string }>(
      `select e.nome from programacao_op pg join estacao e on e.id = pg.estacao_id
        where pg.ordem_producao_id = $1 and pg.excluido_em is null and pg.estacao_id <> $2`,
      [opId, this.id.estacaoId],
    );
    return r.rows[0]?.nome ?? null;
  }

  async reservaLocal(opId: string): Promise<'minha' | 'outra' | null> {
    const r = await this.db.query<{ estacao_id: string }>(
      `select estacao_id from reserva_op
        where ordem_producao_id = $1 and fim is null and excluido_em is null`,
      [opId],
    );
    const linha = r.rows[0];
    if (!linha) return null;
    return linha.estacao_id === this.id.estacaoId ? 'minha' : 'outra';
  }

  async parametros(): Promise<Parametros> {
    const r = await this.db.query<{ chave: string; valor: unknown; da_estacao: boolean }>(
      `select chave, valor, estacao_id is not null as da_estacao
         from parametro
        where unidade_id = $1 and (estacao_id is null or estacao_id = $2) and excluido_em is null`,
      [this.id.unidadeId, this.id.estacaoId],
    );
    return resolverParametros(r.rows);
  }
}

export class ProducoesPg implements Producoes {
  constructor(
    private readonly db: Banco,
    private readonly id: IdentidadeEstacao,
  ) {}

  async registrar(e: NovoEnvase): Promise<string> {
    return transacao(this.db, async (q) => {
      const r = await q.query<{ id: string }>(
        `insert into producao (estacao_id, ordem_producao_id, op_codigo, op_manual, produto_id,
                               embalagem_id, valvula_id, operador_id, peso_alvo, peso_frasco,
                               peso_envasado, tempo_envase, fora_tolerancia, status, inicio, fim)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'concluido',
                 now() - make_interval(secs => $14), now())
         returning id`,
        [
          this.id.estacaoId,
          e.ordem_producao_id,
          e.op_codigo,
          e.op_manual,
          e.produto_id,
          e.embalagem_id,
          e.valvula_id,
          e.operador_id,
          e.peso_alvo,
          e.peso_frasco,
          e.peso_envasado,
          e.tempo_envase,
          e.fora_tolerancia,
          e.tempo_envase,
        ],
      );
      const id = r.rows[0]!.id;
      for (const c of e.consumos) {
        await q.query(
          `insert into consumo (producao_id, produto_id, quantidade, unidade_medida)
           values ($1, $2, $3, $4)`,
          [id, c.produto_id, c.quantidade, c.unidade_medida],
        );
      }
      return id;
    });
  }

  async concluirOp(opId: string): Promise<void> {
    await transacao(this.db, async (q) => {
      await q.query(
        `update ordem_producao set data_conclusao = now(), status = 'concluida'
          where id = $1 and data_conclusao is null`,
        [opId],
      );
      await q.query(
        `update reserva_op set fim = now()
          where ordem_producao_id = $1 and estacao_id = $2 and fim is null and excluido_em is null`,
        [opId, this.id.estacaoId],
      );
    });
  }

  async liberarReserva(opId: string, usuarioId: string | null): Promise<void> {
    await this.db.query(
      `update reserva_op set fim = now(), liberada_por = $3
        where ordem_producao_id = $1 and estacao_id = $2 and fim is null and excluido_em is null`,
      [opId, this.id.estacaoId, usuarioId],
    );
  }

  async auditar(a: Auditoria): Promise<void> {
    await this.db.query(
      `insert into auditoria (usuario_id, acao, entidade, registro_id, escopo_tipo, escopo_id, antes, depois)
       values ($1, $2, $3, $4, 'estacao', $5, $6, $7)`,
      [
        a.usuario_id,
        a.acao,
        a.entidade ?? null,
        a.registro_id ?? null,
        this.id.estacaoId,
        a.antes === undefined ? null : JSON.stringify(a.antes),
        a.depois === undefined ? null : JSON.stringify(a.depois),
      ],
    );
  }

  async cancelar(producaoId: string) {
    const r = await this.db.query<{ op_codigo: string; peso_envasado: string | null }>(
      `update producao set status = 'cancelado'
        where id = $1 and estacao_id = $2 and status = 'concluido' and excluido_em is null
        returning op_codigo, peso_envasado`,
      [producaoId, this.id.estacaoId],
    );
    const l = r.rows[0];
    return l ? { op_codigo: l.op_codigo, peso_envasado: numero(l.peso_envasado) } : null;
  }

  async evento(tipo: string, dados: Record<string, unknown>): Promise<void> {
    await this.db.query(`insert into evento (estacao_id, tipo, dados) values ($1, $2, $3)`, [
      this.id.estacaoId,
      tipo,
      dados,
    ]);
  }
}
