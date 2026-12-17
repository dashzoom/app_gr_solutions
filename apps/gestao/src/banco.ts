// Consultas e gravações do gerenciamento, no banco da unidade (dona dos cadastros). As
// gravações passam pelos triggers de replicação: versão, outbox e descida para as estações.
// Exclusão é sempre lógica (excluido_em).
import pg from 'pg';

/** Erro para mostrar ao usuário (validação ou regra do banco), sem detalhes internos. */
export class ErroGestao extends Error {}

const RESTRICOES: Record<string, string> = {
  estacao_codigo: 'Já existe uma estação com esse código.',
  estacao_central: 'Essa posição do CLP já é de outra estação.',
  estacao_check: 'Informe o CLP e a posição juntos, ou nenhum dos dois.',
  valvula_id_global: 'Já existe uma válvula com esse número nesse CLP.',
  usuario_codigo: 'Já existe um usuário com esse crachá.',
  usuario_login: 'Já existe um usuário com esse login (PIN).',
  papel_nome: 'Já existe um papel com esse nome.',
  clp_posicoes_check: 'O CLP tem de 1 a 16 posições.',
  estacao_posicao_central_check: 'A posição na DB3 vai de 1 a 16.',
  valvula_id_global_check: 'O número da válvula começa em 1.',
};

/** Traduz violação de restrição do Postgres em mensagem; o resto segue como erro interno. */
function traduzir(e: unknown): never {
  const err = e as { code?: string; constraint?: string };
  if (
    (err.code === '23505' || err.code === '23514') &&
    err.constraint &&
    RESTRICOES[err.constraint]
  ) {
    throw new ErroGestao(RESTRICOES[err.constraint]);
  }
  throw e;
}

export type Unidade = { id: string; codigo: string; nome: string };
export type UsuarioLogin = {
  id: string;
  codigo: string;
  nome: string;
  senha_hash: string | null;
  ativo: boolean;
};

export type DadosEstacao = {
  codigo: string;
  nome: string;
  tipo: 'completa' | 'pequena';
  clp_id: string | null;
  posicao_central: number | null;
  ativa: boolean;
};
export type DadosClp = {
  nome: string;
  modelo: string | null;
  endereco: string;
  db_interface: number;
  posicoes: number;
  ativo: boolean;
};
export type DadosValvula = {
  clp_id: string;
  id_global: number;
  nome: string;
  estacao_id: string | null;
  ativa: boolean;
};
export type DadosUsuario = { codigo: string; nome: string; login: string | null; ativo: boolean };
export type FiltroAuditoria = {
  de: string; // AAAA-MM-DD, dia inteiro no fuso do banco
  ate: string;
  usuarioId: string | null;
  acao: string | null; // prefixo: "login" pega login e login.falhou
  estacaoId: string | null; // 'unidade' = só o que foi feito na unidade
  pagina: number;
};
export type LinhaAuditoria = {
  id: string;
  ts: Date;
  usuario: string | null;
  acao: string;
  entidade: string | null;
  registro_id: string | null;
  onde: string | null;
  antes: unknown;
  depois: unknown;
};
export const AUDITORIA_POR_PAGINA = 50;

export type FiltroProducao = {
  de: string; // AAAA-MM-DD
  ate: string;
  estacaoId: string | null;
  produtoId: string | null;
  operadorId: string | null;
  op: string | null; // código da OP (exato)
  status: 'concluido' | 'cancelado' | 'falha' | 'todos';
};
export const AGRUPAMENTOS = {
  dia: {
    rotulo: 'Dia',
    chave: "to_char(p.inicio, 'YYYY-MM-DD')",
    nome: "to_char(p.inicio, 'DD/MM/YYYY')",
  },
  estacao: { rotulo: 'Estação', chave: 'e.id::text', nome: "e.codigo || ' · ' || e.nome" },
  produto: { rotulo: 'Produto', chave: 'pr.id::text', nome: "pr.codigo || ' · ' || pr.descricao" },
  embalagem: {
    rotulo: 'Embalagem',
    chave: 'em.id::text',
    nome: "em.codigo || ' · ' || em.descricao",
  },
  operador: { rotulo: 'Operador', chave: 'u.id::text', nome: 'u.nome' },
  op: { rotulo: 'OP', chave: 'p.op_codigo', nome: 'p.op_codigo' },
} as const;
export type Agrupamento = keyof typeof AGRUPAMENTOS;
export type TotaisProducao = {
  envases: number;
  kg: number;
  kg_medio: number | null;
  fora_alto: number;
  fora_baixo: number;
  ops: number;
  tempo_medio: number | null;
};
export type LinhaEnvase = {
  id: string;
  inicio: Date;
  estacao: string;
  op_codigo: string;
  op_manual: boolean;
  produto: string;
  embalagem: string;
  produto_codigo: string;
  embalagem_codigo: string;
  valvula: string;
  operador: string;
  peso_alvo: number;
  peso_envasado: number | null;
  tempo_envase: number | null;
  fora_tolerancia: 'alto' | 'baixo' | null;
  status: string;
};
export const ENVASES_POR_PAGINA = 100;

export type DadosPapel = { nome: string; descricao: string | null; permissoes: string[] };
export type Papel = DadosPapel & { id: string; usuarios: number; global: boolean };

type Consulta = Pick<pg.Pool, 'query'>;

export class GestaoPg {
  private unidadeCache: Unidade | null = null;

  constructor(
    private readonly db: pg.Pool,
    private readonly codigoUnidade: string,
  ) {}

  async unidade(): Promise<Unidade> {
    if (this.unidadeCache) return this.unidadeCache;
    const r = await this.db.query<Unidade>(
      'select id, codigo, nome from unidade where codigo = $1 and excluido_em is null',
      [this.codigoUnidade],
    );
    const u = r.rows[0];
    if (!u) throw new Error(`unidade "${this.codigoUnidade}" não está no banco`);
    this.unidadeCache = u;
    return u;
  }

  private async transacao<T>(f: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await this.db.connect();
    try {
      await c.query('begin');
      const r = await f(c);
      await c.query('commit');
      return r;
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  }

  // ---------- acesso ----------

  async usuarioPorLogin(login: string): Promise<UsuarioLogin | null> {
    const r = await this.db.query<UsuarioLogin>(
      `select id, codigo, nome, senha_hash, ativo from usuario
       where login = $1 and excluido_em is null`,
      [login],
    );
    return r.rows[0] ?? null;
  }

  async usuarioAtivo(id: string): Promise<UsuarioLogin | null> {
    const r = await this.db.query<UsuarioLogin>(
      `select id, codigo, nome, senha_hash, ativo from usuario
       where id = $1 and excluido_em is null and ativo`,
      [id],
    );
    return r.rows[0] ?? null;
  }

  /** Permissões do usuário nesta unidade: atribuições globais ou da unidade. */
  async permissoes(usuarioId: string, c: Consulta = this.db): Promise<Set<string>> {
    const u = await this.unidade();
    const r = await c.query<{ codigo: string }>(
      `select distinct pe.codigo
       from atribuicao a
       join papel_permissao pp on pp.papel_id = a.papel_id and pp.excluido_em is null
       join permissao pe on pe.id = pp.permissao_id and pe.excluido_em is null
       where a.usuario_id = $1 and a.excluido_em is null
         and (a.escopo_tipo = 'global' or (a.escopo_tipo = 'unidade' and a.escopo_id = $2))`,
      [usuarioId, u.id],
    );
    return new Set(r.rows.map((l) => l.codigo));
  }

  async definirSenha(usuarioId: string, hash: string | null): Promise<void> {
    await this.db.query('update usuario set senha_hash = $2 where id = $1', [usuarioId, hash]);
  }

  async auditar(
    usuarioId: string | null,
    acao: string,
    entidade: string | null = null,
    registroId: string | null = null,
    antes: unknown = null,
    depois: unknown = null,
  ): Promise<void> {
    const u = await this.unidade();
    await this.db.query(
      `insert into auditoria (usuario_id, acao, entidade, registro_id, escopo_tipo, escopo_id, antes, depois)
       values ($1, $2, $3, $4, 'unidade', $5, $6, $7)`,
      [usuarioId, acao, entidade, registroId, u.id, json(antes), json(depois)],
    );
  }

  // ---------- painel ----------

  async resumoEstacoes(): Promise<
    {
      id: string;
      codigo: string;
      nome: string;
      ativa: boolean;
      envases_hoje: number;
      kg_hoje: number;
      ultimo: Date | null;
    }[]
  > {
    const u = await this.unidade();
    const r = await this.db.query(
      `select e.id, e.codigo, e.nome, e.ativa,
              count(p.id)::int as envases_hoje,
              coalesce(sum(p.peso_envasado), 0)::float as kg_hoje,
              (select max(p2.inicio) from producao p2 where p2.estacao_id = e.id and p2.excluido_em is null) as ultimo
       from estacao e
       left join producao p on p.estacao_id = e.id and p.excluido_em is null
         and p.status = 'concluido' and p.inicio >= date_trunc('day', now())
       where e.unidade_id = $1 and e.excluido_em is null
       group by e.id order by e.codigo`,
      [u.id],
    );
    return r.rows;
  }

  // ---------- estações ----------

  async estacoes() {
    const u = await this.unidade();
    const r = await this.db.query(
      `select e.id, e.codigo, e.nome, e.tipo, e.ativa, e.posicao_central, c.nome as clp_nome,
              (select count(*)::int from valvula v where v.estacao_id = e.id and v.excluido_em is null) as valvulas,
              (select count(*)::int from estacao_embalagem ee where ee.estacao_id = e.id and ee.excluido_em is null) as embalagens
       from estacao e left join clp c on c.id = e.clp_id
       where e.unidade_id = $1 and e.excluido_em is null order by e.codigo`,
      [u.id],
    );
    return r.rows;
  }

  async estacao(id: string): Promise<(DadosEstacao & { id: string }) | null> {
    const u = await this.unidade();
    const r = await this.db.query(
      `select id, codigo, nome, tipo, clp_id, posicao_central, ativa from estacao
       where id = $1 and unidade_id = $2 and excluido_em is null`,
      [id, u.id],
    );
    return r.rows[0] ?? null;
  }

  async salvarEstacao(id: string | null, d: DadosEstacao): Promise<{ id: string; antes: unknown }> {
    const u = await this.unidade();
    const antes = id ? await this.estacao(id) : null;
    if (id && !antes) throw new ErroGestao('Estação não encontrada.');
    try {
      if (id) {
        await this.db.query(
          `update estacao set codigo = $2, nome = $3, tipo = $4, clp_id = $5, posicao_central = $6, ativa = $7
           where id = $1`,
          [id, d.codigo, d.nome, d.tipo, d.clp_id, d.posicao_central, d.ativa],
        );
        return { id, antes };
      }
      const r = await this.db.query<{ id: string }>(
        `insert into estacao (unidade_id, codigo, nome, tipo, clp_id, posicao_central, ativa)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [u.id, d.codigo, d.nome, d.tipo, d.clp_id, d.posicao_central, d.ativa],
      );
      return { id: r.rows[0]!.id, antes: null };
    } catch (e) {
      traduzir(e);
    }
  }

  // ---------- CLP ----------

  async clps() {
    const u = await this.unidade();
    const r = await this.db.query(
      `select c.id, c.nome, c.modelo, c.endereco, c.db_interface, c.posicoes, c.ativo,
              (select count(*)::int from estacao e where e.clp_id = c.id and e.excluido_em is null) as estacoes,
              (select count(*)::int from valvula v where v.clp_id = c.id and v.excluido_em is null) as valvulas
       from clp c where c.unidade_id = $1 and c.excluido_em is null order by c.nome`,
      [u.id],
    );
    return r.rows;
  }

  async clp(id: string): Promise<(DadosClp & { id: string }) | null> {
    const u = await this.unidade();
    const r = await this.db.query(
      `select id, nome, modelo, endereco, db_interface, posicoes, ativo from clp
       where id = $1 and unidade_id = $2 and excluido_em is null`,
      [id, u.id],
    );
    return r.rows[0] ?? null;
  }

  async salvarClp(id: string | null, d: DadosClp): Promise<{ id: string; antes: unknown }> {
    const u = await this.unidade();
    const antes = id ? await this.clp(id) : null;
    if (id && !antes) throw new ErroGestao('CLP não encontrado.');
    try {
      if (id) {
        await this.db.query(
          `update clp set nome = $2, modelo = $3, endereco = $4, db_interface = $5, posicoes = $6, ativo = $7
           where id = $1`,
          [id, d.nome, d.modelo, d.endereco, d.db_interface, d.posicoes, d.ativo],
        );
        return { id, antes };
      }
      const r = await this.db.query<{ id: string }>(
        `insert into clp (unidade_id, nome, modelo, endereco, db_interface, posicoes, ativo)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [u.id, d.nome, d.modelo, d.endereco, d.db_interface, d.posicoes, d.ativo],
      );
      return { id: r.rows[0]!.id, antes: null };
    } catch (e) {
      traduzir(e);
    }
  }

  // ---------- válvulas ----------

  async valvulas() {
    const u = await this.unidade();
    const r = await this.db.query(
      `select v.id, v.id_global, v.nome, v.ativa, c.nome as clp_nome,
              e.id as estacao_id, e.codigo as estacao_codigo, e.nome as estacao_nome,
              p.codigo as produto_codigo, p.descricao as produto_descricao, vp.inicio as produto_desde
       from valvula v
       join clp c on c.id = v.clp_id
       left join estacao e on e.id = v.estacao_id
       left join valvula_produto vp on vp.valvula_id = v.id and vp.fim is null and vp.excluido_em is null
       left join produto p on p.id = vp.produto_id
       where c.unidade_id = $1 and v.excluido_em is null
       order by c.nome, v.id_global`,
      [u.id],
    );
    return r.rows;
  }

  async valvula(
    id: string,
  ): Promise<(DadosValvula & { id: string; produto_id: string | null }) | null> {
    const u = await this.unidade();
    const r = await this.db.query(
      `select v.id, v.clp_id, v.id_global, v.nome, v.estacao_id, v.ativa, vp.produto_id
       from valvula v join clp c on c.id = v.clp_id
       left join valvula_produto vp on vp.valvula_id = v.id and vp.fim is null and vp.excluido_em is null
       where v.id = $1 and c.unidade_id = $2 and v.excluido_em is null`,
      [id, u.id],
    );
    return r.rows[0] ?? null;
  }

  async historicoValvula(id: string) {
    const r = await this.db.query(
      `select vp.inicio, vp.fim, p.codigo as produto_codigo, p.descricao as produto_descricao,
              us.nome as usuario_nome
       from valvula_produto vp join produto p on p.id = vp.produto_id
       left join usuario us on us.id = vp.usuario_id
       where vp.valvula_id = $1 and vp.excluido_em is null
       order by vp.inicio desc limit 20`,
      [id],
    );
    return r.rows;
  }

  async salvarValvula(id: string | null, d: DadosValvula): Promise<{ id: string; antes: unknown }> {
    const antes = id ? await this.valvula(id) : null;
    if (id && !antes) throw new ErroGestao('Válvula não encontrada.');
    if (!(await this.clp(d.clp_id))) throw new ErroGestao('CLP não encontrado.');
    if (d.estacao_id && !(await this.estacao(d.estacao_id)))
      throw new ErroGestao('Estação não encontrada.');
    try {
      if (id) {
        await this.db.query(
          `update valvula set clp_id = $2, id_global = $3, nome = $4, estacao_id = $5, ativa = $6 where id = $1`,
          [id, d.clp_id, d.id_global, d.nome, d.estacao_id, d.ativa],
        );
        return { id, antes };
      }
      const r = await this.db.query<{ id: string }>(
        `insert into valvula (clp_id, id_global, nome, estacao_id, ativa)
         values ($1, $2, $3, $4, $5) returning id`,
        [d.clp_id, d.id_global, d.nome, d.estacao_id, d.ativa],
      );
      return { id: r.rows[0]!.id, antes: null };
    } catch (e) {
      traduzir(e);
    }
  }

  /** Troca o produto da válvula: fecha o vigente e abre o novo (null deixa sem produto). */
  async trocarProduto(
    valvulaId: string,
    produtoId: string | null,
    usuarioId: string,
  ): Promise<void> {
    const v = await this.valvula(valvulaId);
    if (!v) throw new ErroGestao('Válvula não encontrada.');
    if (v.produto_id === produtoId) return;
    if (produtoId && !(await this.produtoDaUnidade(produtoId, 'produto'))) {
      throw new ErroGestao('Produto não encontrado.');
    }
    await this.transacao(async (c) => {
      await c.query(
        `update valvula_produto set fim = now()
         where valvula_id = $1 and fim is null and excluido_em is null`,
        [valvulaId],
      );
      if (produtoId) {
        await c.query(
          'insert into valvula_produto (valvula_id, produto_id, usuario_id) values ($1, $2, $3)',
          [valvulaId, produtoId, usuarioId],
        );
      }
    });
  }

  // ---------- produtos e embalagens ----------

  private async produtoDaUnidade(
    id: string,
    tipo: string,
    c: Consulta = this.db,
  ): Promise<boolean> {
    const u = await this.unidade();
    const r = await c.query(
      `select 1 from produto where id = $1 and unidade_id = $2 and tipo = $3 and excluido_em is null`,
      [id, u.id, tipo],
    );
    return r.rowCount === 1;
  }

  async produtos(tipo: 'produto' | 'embalagem') {
    const u = await this.unidade();
    const r = await this.db.query(
      `select id, codigo, descricao, peso_nominal, ativo from produto
       where unidade_id = $1 and tipo = $2 and excluido_em is null
       order by ativo desc, codigo`,
      [u.id, tipo],
    );
    return r.rows;
  }

  /** Embalagens da unidade, marcando as liberadas na estação. */
  async embalagensDaEstacao(estacaoId: string) {
    const u = await this.unidade();
    const r = await this.db.query(
      `select p.id, p.codigo, p.descricao, p.peso_nominal, p.ativo,
              exists (select 1 from estacao_embalagem ee
                      where ee.estacao_id = $2 and ee.produto_id = p.id and ee.excluido_em is null) as liberada
       from produto p
       where p.unidade_id = $1 and p.tipo = 'embalagem' and p.excluido_em is null
       order by p.ativo desc, p.codigo`,
      [u.id, estacaoId],
    );
    return r.rows;
  }

  /** Deixa liberadas na estação exatamente as embalagens dadas. */
  async salvarEmbalagens(
    estacaoId: string,
    ids: string[],
  ): Promise<{ antes: string[]; depois: string[] }> {
    if (!(await this.estacao(estacaoId))) throw new ErroGestao('Estação não encontrada.');
    for (const id of ids) {
      if (!(await this.produtoDaUnidade(id, 'embalagem')))
        throw new ErroGestao('Embalagem não encontrada.');
    }
    return this.transacao(async (c) => {
      const atuais = await c.query<{ id: string; produto_id: string }>(
        'select id, produto_id from estacao_embalagem where estacao_id = $1 and excluido_em is null',
        [estacaoId],
      );
      const antes = atuais.rows.map((l) => l.produto_id);
      for (const l of atuais.rows) {
        if (!ids.includes(l.produto_id)) {
          await c.query('update estacao_embalagem set excluido_em = now() where id = $1', [l.id]);
        }
      }
      for (const id of ids) {
        if (!antes.includes(id)) {
          await c.query('insert into estacao_embalagem (estacao_id, produto_id) values ($1, $2)', [
            estacaoId,
            id,
          ]);
        }
      }
      return { antes, depois: ids };
    });
  }

  // ---------- parâmetros ----------

  async parametros(): Promise<{ estacao_id: string | null; chave: string; valor: unknown }[]> {
    const u = await this.unidade();
    const r = await this.db.query(
      `select estacao_id, chave, valor from parametro
       where unidade_id = $1 and excluido_em is null`,
      [u.id],
    );
    return r.rows;
  }

  /** Grava o valor da chave na unidade (estacaoId null) ou na estação; undefined remove. */
  async salvarParametro(
    estacaoId: string | null,
    chave: string,
    valor: unknown,
  ): Promise<{ antes: unknown }> {
    const u = await this.unidade();
    if (estacaoId && !(await this.estacao(estacaoId)))
      throw new ErroGestao('Estação não encontrada.');
    return this.transacao(async (c) => {
      const atual = await c.query<{ id: string; valor: unknown }>(
        `select id, valor from parametro
         where unidade_id = $1 and estacao_id is not distinct from $2 and chave = $3 and excluido_em is null
         for update`,
        [u.id, estacaoId, chave],
      );
      const linha = atual.rows[0];
      if (valor === undefined) {
        if (linha)
          await c.query('update parametro set excluido_em = now() where id = $1', [linha.id]);
      } else if (linha) {
        await c.query('update parametro set valor = $2 where id = $1', [
          linha.id,
          JSON.stringify(valor),
        ]);
      } else {
        await c.query(
          'insert into parametro (unidade_id, estacao_id, chave, valor) values ($1, $2, $3, $4)',
          [u.id, estacaoId, chave, JSON.stringify(valor)],
        );
      }
      return { antes: linha?.valor ?? null };
    });
  }

  // ---------- usuários ----------

  async usuarios() {
    const r = await this.db.query(
      `select u.id, u.codigo, u.nome, u.login, u.ativo,
              u.senha_hash is not null as tem_senha,
              coalesce(string_agg(distinct p.nome, ', '), '') as papeis
       from usuario u
       left join atribuicao a on a.usuario_id = u.id and a.excluido_em is null
       left join papel p on p.id = a.papel_id
       where u.excluido_em is null
       group by u.id order by u.ativo desc, u.nome`,
    );
    return r.rows;
  }

  async usuario(id: string): Promise<(DadosUsuario & { id: string; tem_senha: boolean }) | null> {
    const r = await this.db.query(
      `select id, codigo, nome, login, ativo, senha_hash is not null as tem_senha
       from usuario where id = $1 and excluido_em is null`,
      [id],
    );
    return r.rows[0] ?? null;
  }

  async salvarUsuario(id: string | null, d: DadosUsuario): Promise<{ id: string; antes: unknown }> {
    const antes = id ? await this.usuario(id) : null;
    if (id && !antes) throw new ErroGestao('Usuário não encontrado.');
    try {
      if (id) {
        await this.db.query(
          'update usuario set codigo = $2, nome = $3, login = $4, ativo = $5 where id = $1',
          [id, d.codigo, d.nome, d.login, d.ativo],
        );
        return { id, antes };
      }
      const r = await this.db.query<{ id: string }>(
        'insert into usuario (codigo, nome, login, ativo) values ($1, $2, $3, $4) returning id',
        [d.codigo, d.nome, d.login, d.ativo],
      );
      return { id: r.rows[0]!.id, antes: null };
    } catch (e) {
      traduzir(e);
    }
  }

  async papeis(): Promise<{ id: string; nome: string; descricao: string | null }[]> {
    const r = await this.db.query(
      `select id, nome, descricao from papel where excluido_em is null
       order by case nome when 'Operador' then 1 when 'Supervisor' then 2 when 'Visualizador' then 3
                          when 'Administrador da unidade' then 4 else 5 end, nome`,
    );
    return r.rows;
  }

  async atribuicoes(usuarioId: string) {
    const r = await this.db.query(
      `select a.id, a.escopo_tipo, a.papel_id, p.nome as papel,
              coalesce(e.codigo || ' · ' || e.nome, un.nome) as escopo_nome
       from atribuicao a join papel p on p.id = a.papel_id
       left join estacao e on a.escopo_tipo = 'estacao' and e.id = a.escopo_id
       left join unidade un on a.escopo_tipo = 'unidade' and un.id = a.escopo_id
       where a.usuario_id = $1 and a.excluido_em is null
       order by p.nome`,
      [usuarioId],
    );
    return r.rows;
  }

  /** Atribui o papel na unidade (estacaoId null) ou numa estação dela. */
  async atribuir(usuarioId: string, papelId: string, estacaoId: string | null): Promise<string> {
    const u = await this.unidade();
    if (!(await this.usuario(usuarioId))) throw new ErroGestao('Usuário não encontrado.');
    if (!(await this.papeis()).some((p) => p.id === papelId))
      throw new ErroGestao('Papel não encontrado.');
    if (estacaoId && !(await this.estacao(estacaoId)))
      throw new ErroGestao('Estação não encontrada.');
    const tipo = estacaoId ? 'estacao' : 'unidade';
    const escopo = estacaoId ?? u.id;
    const ja = await this.db.query(
      `select 1 from atribuicao where usuario_id = $1 and papel_id = $2 and escopo_tipo = $3
       and escopo_id = $4 and excluido_em is null`,
      [usuarioId, papelId, tipo, escopo],
    );
    if (ja.rowCount) throw new ErroGestao('O usuário já tem esse papel nesse escopo.');
    const r = await this.db.query<{ id: string }>(
      `insert into atribuicao (usuario_id, papel_id, escopo_tipo, escopo_id)
       values ($1, $2, $3, $4) returning id`,
      [usuarioId, papelId, tipo, escopo],
    );
    return r.rows[0]!.id;
  }

  async removerAtribuicao(usuarioId: string, atribuicaoId: string): Promise<void> {
    const r = await this.db.query(
      'update atribuicao set excluido_em = now() where id = $1 and usuario_id = $2 and excluido_em is null',
      [atribuicaoId, usuarioId],
    );
    if (!r.rowCount) throw new ErroGestao('Atribuição não encontrada.');
  }

  // ---------- relatórios de produção ----------

  /** Junções e filtro comuns dos relatórios ($1..$7). */
  private static readonly DE_PRODUCAO = `
       from producao p
       join estacao e on e.id = p.estacao_id
       join produto pr on pr.id = p.produto_id
       join produto em on em.id = p.embalagem_id
       join valvula v on v.id = p.valvula_id
       join usuario u on u.id = p.operador_id
       where p.excluido_em is null and e.unidade_id = $8
         and p.inicio >= $1::date and p.inicio < $2::date + 1
         and ($3::uuid is null or p.estacao_id = $3)
         and ($4::uuid is null or p.produto_id = $4)
         and ($5::uuid is null or p.operador_id = $5)
         and ($6::text is null or p.op_codigo = $6)
         and ($7::text = 'todos' or p.status = $7)`;

  private async paramsProducao(f: FiltroProducao): Promise<unknown[]> {
    const u = await this.unidade();
    return [f.de, f.ate, f.estacaoId, f.produtoId, f.operadorId, f.op, f.status, u.id];
  }

  async totaisProducao(f: FiltroProducao): Promise<TotaisProducao> {
    const r = await this.db.query<TotaisProducao>(
      `select count(*)::int as envases,
              coalesce(sum(p.peso_envasado), 0)::float as kg,
              avg(p.peso_envasado)::float as kg_medio,
              count(*) filter (where p.fora_tolerancia = 'alto')::int as fora_alto,
              count(*) filter (where p.fora_tolerancia = 'baixo')::int as fora_baixo,
              count(distinct p.op_codigo)::int as ops,
              avg(p.tempo_envase)::float as tempo_medio
       ${GestaoPg.DE_PRODUCAO}`,
      await this.paramsProducao(f),
    );
    return r.rows[0]!;
  }

  async producaoAgrupada(
    f: FiltroProducao,
    por: Agrupamento,
  ): Promise<(TotaisProducao & { chave: string; nome: string })[]> {
    const g = AGRUPAMENTOS[por];
    const r = await this.db.query(
      `select ${g.chave} as chave, ${g.nome} as nome,
              count(*)::int as envases,
              coalesce(sum(p.peso_envasado), 0)::float as kg,
              avg(p.peso_envasado)::float as kg_medio,
              count(*) filter (where p.fora_tolerancia = 'alto')::int as fora_alto,
              count(*) filter (where p.fora_tolerancia = 'baixo')::int as fora_baixo,
              count(distinct p.op_codigo)::int as ops,
              avg(p.tempo_envase)::float as tempo_medio
       ${GestaoPg.DE_PRODUCAO}
       group by 1, 2
       order by ${por === 'dia' ? '1 desc' : 'kg desc, 2'}
       limit 1000`,
      await this.paramsProducao(f),
    );
    return r.rows;
  }

  /** Envases do filtro, do mais novo para o mais antigo; limite null = todos (CSV). */
  async envasesProducao(
    f: FiltroProducao,
    pagina: number | null,
  ): Promise<{ linhas: LinhaEnvase[]; mais: boolean }> {
    const params = await this.paramsProducao(f);
    const limite = pagina === null ? 100_000 : ENVASES_POR_PAGINA + 1;
    const r = await this.db.query<LinhaEnvase>(
      `select p.id, p.inicio, e.codigo as estacao, p.op_codigo, p.op_manual,
              pr.codigo || ' · ' || pr.descricao as produto,
              em.codigo || ' · ' || em.descricao as embalagem,
              pr.codigo as produto_codigo, em.codigo as embalagem_codigo,
              v.id_global || ' · ' || v.nome as valvula, u.nome as operador,
              p.peso_alvo::float, p.peso_envasado::float, p.tempo_envase::float,
              p.fora_tolerancia, p.status
       ${GestaoPg.DE_PRODUCAO}
       order by p.inicio desc, p.id desc
       limit $9 offset $10`,
      [...params, limite, pagina === null ? 0 : (pagina - 1) * ENVASES_POR_PAGINA],
    );
    if (pagina === null) return { linhas: r.rows, mais: false };
    return {
      linhas: r.rows.slice(0, ENVASES_POR_PAGINA),
      mais: r.rows.length > ENVASES_POR_PAGINA,
    };
  }

  /** Uma OP: o plano (da estrutura do ERP), o feito por estação e o consumo por produto. */
  async relatorioOp(codigo: string) {
    const u = await this.unidade();
    const op = (
      await this.db.query(
        `select o.id, o.codigo, o.lote_codigo as lote, o.status, o.quantidade::float,
                o.data_prevista, o.data_conclusao,
                pf.codigo || ' · ' || pf.descricao as produto_final,
                (select sum(eo.quantidade)::float from estrutura_ordem_producao eo
                   join produto p on p.id = eo.produto_id
                  where eo.ordem_producao_id = o.id and eo.excluido_em is null
                    and p.tipo = 'embalagem') as envases_previstos,
                (select sum(eo.quantidade)::float from estrutura_ordem_producao eo
                   join produto p on p.id = eo.produto_id
                  where eo.ordem_producao_id = o.id and eo.excluido_em is null
                    and p.tipo = 'produto') as kg_previsto,
                (select json_agg(json_build_object('codigo', p.codigo, 'descricao', p.descricao,
                                                   'tipo', p.tipo, 'quantidade', eo.quantidade)
                                 order by p.tipo desc, p.codigo)
                   from estrutura_ordem_producao eo join produto p on p.id = eo.produto_id
                  where eo.ordem_producao_id = o.id and eo.excluido_em is null) as estrutura
         from ordem_producao o
         left join produto pf on pf.id = o.produto_final_id
         where o.unidade_id = $1 and o.codigo = $2 and o.excluido_em is null`,
        [u.id, codigo],
      )
    ).rows[0] as Record<string, unknown> | undefined;
    const porEstacao = (
      await this.db.query(
        `select e.codigo as estacao, count(*)::int as envases,
                coalesce(sum(p.peso_envasado), 0)::float as kg,
                min(p.inicio) as primeiro, max(p.inicio) as ultimo, bool_or(p.op_manual) as manual
         from producao p join estacao e on e.id = p.estacao_id
         where p.op_codigo = $1 and e.unidade_id = $2 and p.status = 'concluido'
           and p.excluido_em is null
         group by e.codigo order by e.codigo`,
        [codigo, u.id],
      )
    ).rows;
    const consumo = (
      await this.db.query(
        `select pr.codigo, pr.descricao, pr.tipo, c.unidade_medida,
                sum(c.quantidade)::float as quantidade
         from consumo c
         join producao p on p.id = c.producao_id
         join estacao e on e.id = p.estacao_id
         join produto pr on pr.id = c.produto_id
         where p.op_codigo = $1 and e.unidade_id = $2 and p.status = 'concluido'
           and p.excluido_em is null and c.excluido_em is null
         group by pr.codigo, pr.descricao, pr.tipo, c.unidade_medida
         order by pr.tipo desc, pr.codigo`,
        [codigo, u.id],
      )
    ).rows;
    return { op: op ?? null, porEstacao, consumo };
  }

  /** Operadores (para o filtro): quem tem envase.operar em algum escopo, ou já envasou. */
  async operadores(): Promise<{ id: string; nome: string }[]> {
    const r = await this.db.query(
      `select distinct u.id, u.nome from usuario u
       where u.excluido_em is null
         and (exists (select 1 from producao p where p.operador_id = u.id)
              or exists (select 1 from atribuicao a
                         join papel_permissao pp on pp.papel_id = a.papel_id and pp.excluido_em is null
                         join permissao pe on pe.id = pp.permissao_id and pe.codigo = 'envase.operar'
                         where a.usuario_id = u.id and a.excluido_em is null))
       order by u.nome`,
    );
    return r.rows;
  }

  // ---------- auditoria ----------

  /** Uma página da auditoria, da mais nova para a mais antiga (traz uma a mais: há próxima?). */
  async auditoria(f: FiltroAuditoria): Promise<{ linhas: LinhaAuditoria[]; mais: boolean }> {
    const r = await this.db.query<LinhaAuditoria>(
      `select a.id, a.ts, u.nome as usuario, a.acao, a.entidade, a.registro_id,
              case a.escopo_tipo when 'estacao' then e.codigo when 'unidade' then 'unidade' end as onde,
              a.antes, a.depois
       from auditoria a
       left join usuario u on u.id = a.usuario_id
       left join estacao e on a.escopo_tipo = 'estacao' and e.id = a.escopo_id
       where a.excluido_em is null
         and a.ts >= $1::date and a.ts < $2::date + 1
         and ($3::uuid is null or a.usuario_id = $3)
         and ($4::text is null or a.acao = $4 or a.acao like $4 || '.%')
         and ($5::text is null
              or ($5 = 'unidade' and a.escopo_tipo is distinct from 'estacao')
              or (a.escopo_tipo = 'estacao' and a.escopo_id::text = $5))
       order by a.ts desc, a.id desc
       limit $6 offset $7`,
      [
        f.de,
        f.ate,
        f.usuarioId,
        f.acao,
        f.estacaoId,
        AUDITORIA_POR_PAGINA + 1,
        (f.pagina - 1) * AUDITORIA_POR_PAGINA,
      ],
    );
    return {
      linhas: r.rows.slice(0, AUDITORIA_POR_PAGINA),
      mais: r.rows.length > AUDITORIA_POR_PAGINA,
    };
  }

  /** Ações que já aparecem na auditoria (para o filtro). */
  async acoesAuditoria(): Promise<string[]> {
    const r = await this.db.query<{ acao: string }>(
      'select distinct acao from auditoria where excluido_em is null order by acao',
    );
    return r.rows.map((l) => l.acao);
  }

  /** Nomes para mostrar ids da auditoria (estações, papéis, produtos, usuários, CLPs, válvulas). */
  async nomes(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const r = await this.db.query<{ id: string; nome: string }>(
      `select id::text, codigo || ' · ' || nome as nome from estacao where id = any($1::uuid[])
       union all select id::text, nome from papel where id = any($1::uuid[])
       union all select id::text, codigo || ' · ' || descricao from produto where id = any($1::uuid[])
       union all select id::text, nome from usuario where id = any($1::uuid[])
       union all select id::text, nome from clp where id = any($1::uuid[])
       union all select id::text, id_global || ' · ' || nome from valvula where id = any($1::uuid[])
       union all select id::text, codigo from ordem_producao where id = any($1::uuid[])`,
      [ids],
    );
    return new Map(r.rows.map((l) => [l.id, l.nome]));
  }

  // ---------- papéis ----------

  /** Permissões que existem (o catálogo da tela de papéis). */
  async catalogoPermissoes(): Promise<{ codigo: string; descricao: string }[]> {
    const r = await this.db.query(
      'select codigo, descricao from permissao where excluido_em is null order by codigo',
    );
    return r.rows;
  }

  /** Papéis com as permissões, quantos usuários os têm e se algum os tem no escopo global. */
  async papeisDetalhe(id?: string): Promise<Papel[]> {
    const r = await this.db.query<Papel>(
      `select p.id, p.nome, p.descricao,
              coalesce((select array_agg(pe.codigo order by pe.codigo)
                        from papel_permissao pp join permissao pe on pe.id = pp.permissao_id
                        where pp.papel_id = p.id and pp.excluido_em is null and pe.excluido_em is null),
                       '{}') as permissoes,
              (select count(distinct a.usuario_id)::int from atribuicao a
               join usuario u on u.id = a.usuario_id and u.excluido_em is null
               where a.papel_id = p.id and a.excluido_em is null) as usuarios,
              exists (select 1 from atribuicao a where a.papel_id = p.id and a.excluido_em is null
                      and a.escopo_tipo = 'global') as global
       from papel p
       where p.excluido_em is null and ($1::uuid is null or p.id = $1)
       order by case p.nome when 'Operador' then 1 when 'Supervisor' then 2 when 'Visualizador' then 3
                when 'Administrador da unidade' then 4 when 'Administrador global' then 6 else 5 end,
                p.nome`,
      [id ?? null],
    );
    return r.rows;
  }

  async papel(id: string): Promise<Papel | null> {
    return (await this.papeisDetalhe(id))[0] ?? null;
  }

  /**
   * Cria ou altera um papel. Só as permissões de `alteraveis` (as de quem edita) são marcadas ou
   * desmarcadas; as outras ficam como estão. Recusa se `editor` perderia usuario.gerenciar.
   */
  async salvarPapel(
    id: string | null,
    d: DadosPapel,
    alteraveis: Set<string>,
    editor: string,
  ): Promise<{ id: string; antes: unknown; depois: DadosPapel }> {
    const antes = id ? await this.papel(id) : null;
    if (id && !antes) throw new ErroGestao('Papel não encontrado.');
    if (antes?.global)
      throw new ErroGestao('Este papel vale no escopo global: altere-o no global, não na unidade.');
    const catalogo = new Map(
      (
        await this.db.query<{ id: string; codigo: string }>(
          'select id, codigo from permissao where excluido_em is null',
        )
      ).rows.map((l) => [l.codigo, l.id]),
    );
    const atuais = new Set(antes?.permissoes ?? []);
    const queridas = new Set(d.permissoes.filter((c) => catalogo.has(c)));
    const final = new Set(
      [...catalogo.keys()].filter((c) => (alteraveis.has(c) ? queridas.has(c) : atuais.has(c))),
    );
    try {
      return await this.transacao(async (c) => {
        let papelId = id;
        if (papelId) {
          await c.query('update papel set nome = $2, descricao = $3 where id = $1', [
            papelId,
            d.nome,
            d.descricao,
          ]);
        } else {
          const r = await c.query<{ id: string }>(
            'insert into papel (nome, descricao) values ($1, $2) returning id',
            [d.nome, d.descricao],
          );
          papelId = r.rows[0]!.id;
        }
        for (const [codigo, permissaoId] of catalogo) {
          const quer = final.has(codigo);
          if (quer === atuais.has(codigo)) continue;
          if (quer) {
            // Reaproveita a linha excluída do mesmo par, se houver (o índice único é parcial).
            const r = await c.query(
              `update papel_permissao set excluido_em = null
               where id = (select id from papel_permissao where papel_id = $1 and permissao_id = $2
                           order by atualizado_em desc limit 1)`,
              [papelId, permissaoId],
            );
            if (!r.rowCount)
              await c.query(
                'insert into papel_permissao (papel_id, permissao_id) values ($1, $2)',
                [papelId, permissaoId],
              );
          } else {
            await c.query(
              `update papel_permissao set excluido_em = now()
               where papel_id = $1 and permissao_id = $2 and excluido_em is null`,
              [papelId, permissaoId],
            );
          }
        }
        if (!(await this.permissoes(editor, c)).has('usuario.gerenciar'))
          throw new ErroGestao('Assim você perderia o acesso aos usuários. Nada foi alterado.');
        const depois = { nome: d.nome, descricao: d.descricao, permissoes: [...final].sort() };
        return {
          id: papelId,
          antes: antes && {
            nome: antes.nome,
            descricao: antes.descricao,
            permissoes: antes.permissoes,
          },
          depois,
        };
      });
    } catch (e) {
      traduzir(e);
    }
  }

  /** Exclui (lógico) um papel que ninguém usa. */
  async excluirPapel(id: string): Promise<{ nome: string }> {
    const p = await this.papel(id);
    if (!p) throw new ErroGestao('Papel não encontrado.');
    const usado = await this.db.query(
      'select 1 from atribuicao where papel_id = $1 and excluido_em is null limit 1',
      [id],
    );
    if (usado.rowCount)
      throw new ErroGestao('Há usuários com este papel: remova as atribuições antes de excluir.');
    await this.transacao(async (c) => {
      await c.query(
        'update papel_permissao set excluido_em = now() where papel_id = $1 and excluido_em is null',
        [id],
      );
      await c.query('update papel set excluido_em = now() where id = $1', [id]);
    });
    return { nome: p.nome };
  }

  /** Quantos usuários ativos, com senha, têm a permissão na unidade (para não ficar sem admin). */
  async quantosCom(permissao: string): Promise<number> {
    const u = await this.unidade();
    const r = await this.db.query<{ n: number }>(
      `select count(distinct us.id)::int as n
       from usuario us
       join atribuicao a on a.usuario_id = us.id and a.excluido_em is null
       join papel_permissao pp on pp.papel_id = a.papel_id and pp.excluido_em is null
       join permissao pe on pe.id = pp.permissao_id and pe.codigo = $1
       where us.excluido_em is null and us.ativo and us.senha_hash is not null and us.login is not null
         and (a.escopo_tipo = 'global' or (a.escopo_tipo = 'unidade' and a.escopo_id = $2))`,
      [permissao, u.id],
    );
    return r.rows[0]?.n ?? 0;
  }
}

/** jsonb pelo driver: JSON.stringify (o pg mandaria array JS como array do Postgres). */
const json = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v));
