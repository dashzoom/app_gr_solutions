import type pg from 'pg';
import type {
  Cadastro,
  NovaProducao,
  Operador,
  OrdemProducao,
  Producoes,
  Produto,
  ResultadoEnvase,
  Valvula,
} from '../motor/portas.js';

type Banco = Pick<pg.Pool, 'query'>;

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

  async operador(codigo: string): Promise<Operador | null> {
    const r = await this.db.query<Operador>(
      `select u.id, u.codigo, u.nome, u.ativo,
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
        where u.codigo = $1 and u.excluido_em is null`,
      [codigo, this.id.unidadeId, this.id.estacaoId],
    );
    return r.rows[0] ?? null;
  }

  async op(codigo: string): Promise<OrdemProducao | null> {
    const r = await this.db.query<OrdemProducao>(
      `select id, codigo, status, data_conclusao
         from ordem_producao
        where unidade_id = $1 and codigo = $2 and excluido_em is null`,
      [this.id.unidadeId, codigo],
    );
    return r.rows[0] ?? null;
  }

  async produto(codigo: string): Promise<Produto | null> {
    const r = await this.db.query<Omit<Produto, 'peso_nominal'> & { peso_nominal: string | null }>(
      `select id, codigo, descricao, tipo, peso_nominal, ativo
         from produto
        where unidade_id = $1 and codigo = $2 and excluido_em is null`,
      [this.id.unidadeId, codigo],
    );
    const p = r.rows[0];
    return p ? { ...p, peso_nominal: numero(p.peso_nominal) } : null;
  }

  async naEstrutura(opId: string, produtoId: string): Promise<boolean> {
    const r = await this.db.query(
      `select 1 from estrutura_ordem_producao
        where ordem_producao_id = $1 and produto_id = $2 and excluido_em is null`,
      [opId, produtoId],
    );
    return r.rowCount !== null && r.rowCount > 0;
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

  async parametrosEnvase(): Promise<Record<string, unknown>> {
    const r = await this.db.query<{ parametros: Record<string, unknown> }>(
      `select parametros from equipamento_envase where estacao_id = $1 and excluido_em is null`,
      [this.id.estacaoId],
    );
    return r.rows[0]?.parametros ?? {};
  }
}

export class ProducoesPg implements Producoes {
  constructor(
    private readonly db: Banco,
    private readonly id: IdentidadeEstacao,
  ) {}

  async abrir(p: NovaProducao): Promise<string> {
    const r = await this.db.query<{ id: string }>(
      `insert into producao (estacao_id, ordem_producao_id, produto_id, embalagem_id, valvula_id,
                             operador_id, peso_alvo, peso_frasco)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       returning id`,
      [
        this.id.estacaoId,
        p.ordem_producao_id,
        p.produto_id,
        p.embalagem_id,
        p.valvula_id,
        p.operador_id,
        p.peso_alvo,
        p.peso_frasco,
      ],
    );
    return r.rows[0]!.id;
  }

  async concluir(id: string, r: ResultadoEnvase): Promise<void> {
    await this.atualizar(
      `update producao set status = 'concluido', fim = now(),
              peso_envasado = $2, tempo_envase = $3, fora_tolerancia = $4
        where id = $1 and status = 'em_andamento'`,
      [id, r.peso_envasado, r.tempo_envase, r.fora_tolerancia],
    );
  }

  async encerrar(id: string, status: 'cancelado' | 'falha'): Promise<void> {
    await this.atualizar(
      `update producao set status = $2, fim = now() where id = $1 and status = 'em_andamento'`,
      [id, status],
    );
  }

  async evento(tipo: string, dados: Record<string, unknown>): Promise<void> {
    await this.db.query(`insert into evento (estacao_id, tipo, dados) values ($1, $2, $3)`, [
      this.id.estacaoId,
      tipo,
      dados,
    ]);
  }

  private async atualizar(sql: string, params: unknown[]): Promise<void> {
    const r = await this.db.query(sql, params);
    if (r.rowCount !== 1) throw new Error(`produção ${params[0]} não está em andamento`);
  }
}
