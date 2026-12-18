// Lado do banco da replicação: ler o outbox, marcar o que subiu e aplicar o que
// chega de outro nó (upsert idempotente por id + versao, com cursor por remetente).
// Os gatilhos de 0001_fundacao.sql fazem o resto: com envase.sync_origem = 'pai'
// ou 'filho' mantêm versao e origem e repassam no outbox sem devolver a quem enviou.
import type { ItemSync } from '@envase/shared';
import type pg from 'pg';

type Banco = Pick<pg.Pool, 'query' | 'connect'>;

export interface IdentidadeNo {
  noId: string;
  tipo: 'estacao' | 'unidade' | 'global';
}

export async function identidade(db: Pick<pg.Pool, 'query'>): Promise<IdentidadeNo> {
  const r = await db.query<{ no_id: string; tipo: IdentidadeNo['tipo'] }>(
    'select no_id, tipo from no_local',
  );
  const l = r.rows[0];
  if (!l) throw new Error('identidade do nó não configurada (rode o migrate com NODE_ID)');
  return { noId: l.no_id, tipo: l.tipo };
}

interface LinhaOutbox {
  seq: string;
  entidade: string;
  registro_id: string;
  operacao: 'INSERT' | 'UPDATE';
  versao: string;
  payload: Record<string, unknown>;
}

const paraItem = (l: LinhaOutbox): ItemSync => ({
  seq: Number(l.seq),
  entidade: l.entidade,
  registro_id: l.registro_id,
  operacao: l.operacao,
  versao: Number(l.versao),
  payload: l.payload,
});

/**
 * O outbox guarda a linha como era quando mudou. Uma migration pode converter os dados de cada
 * nó fora do outbox (modo semente, sem mudar a versão: tipos novos, colunas novas), e o item
 * antigo deixa de caber no banco de quem o recebe (uma estação nova, ou uma que ficou desligada
 * durante a atualização). Na descida (cadastros) vai a linha como está agora, com a versão de agora: o primeiro item
 * de um registro já leva o estado atual e os seguintes chegam sem versão mais nova (ignorados).
 */
async function comLinhaAtual(
  db: Pick<pg.Pool, 'query'>,
  linhas: LinhaOutbox[],
): Promise<LinhaOutbox[]> {
  const porEntidade = new Map<string, Set<string>>();
  for (const l of linhas) {
    let ids = porEntidade.get(l.entidade);
    if (!ids) porEntidade.set(l.entidade, (ids = new Set()));
    ids.add(l.registro_id);
  }
  const atuais = new Map<string, Record<string, unknown>>();
  for (const [entidade, ids] of porEntidade) {
    const r = await db.query<{ id: string; linha: Record<string, unknown> }>(
      `select id, to_jsonb(t) as linha from ${ident(entidade)} t where id = any($1::uuid[])`,
      [[...ids]],
    );
    for (const l of r.rows) atuais.set(`${entidade}/${l.id}`, l.linha);
  }
  return linhas.map((l) => {
    const atual = atuais.get(`${l.entidade}/${l.registro_id}`);
    return atual ? { ...l, versao: String(atual.versao), payload: atual } : l;
  });
}

/** Itens a subir ao pai ainda sem confirmação, na ordem. */
export async function pendentesSubida(
  db: Pick<pg.Pool, 'query'>,
  limite: number,
): Promise<ItemSync[]> {
  const r = await db.query<LinhaOutbox>(
    `select seq, entidade, registro_id, operacao, versao, payload from sync_outbox
      where sobe and enviado_pai_em is null order by seq limit $1`,
    [limite],
  );
  return r.rows.map(paraItem);
}

/** O pai confirmou até ateSeq. */
export async function marcarSubidos(db: Pick<pg.Pool, 'query'>, ateSeq: number): Promise<number> {
  const r = await db.query(
    `update sync_outbox set enviado_pai_em = now()
      where sobe and enviado_pai_em is null and seq <= $1`,
    [ateSeq],
  );
  return r.rowCount ?? 0;
}

/** A estação de um nó filho (registrado por envase-estacao-mqtt), para filtrar a descida. */
export type Destino = { estacaoId: string; unidadeId: string };

/** A estação do nó, pelo código registrado; null se o nó não está registrado (ou a estação). */
export async function destinoDoNo(
  db: Pick<pg.Pool, 'query'>,
  noId: string,
): Promise<Destino | null> {
  const r = await db.query<{ estacao_id: string; unidade_id: string }>(
    `select e.id as estacao_id, e.unidade_id
       from no_sistema n
       join estacao e on e.unidade_id = n.unidade_id and e.codigo = n.estacao_codigo
                     and e.excluido_em is null
      where n.id = $1 and n.tipo = 'estacao' and n.excluido_em is null`,
    [noId],
  );
  const l = r.rows[0];
  return l ? { estacaoId: l.estacao_id, unidadeId: l.unidade_id } : null;
}

/** Entidades que descem só para as estações onde valem. */
const SO_ONDE_VALE = new Set(['usuario', 'atribuicao']);

/**
 * Colunas de entidades que descem para todas as estações e apontam para um usuário. O usuário
 * só existe onde vale: nas outras estações a coluna desce vazia, senão a chave estrangeira
 * recusa a linha e trava a descida (ex.: a reserva liberada pelo operador de outra estação).
 */
const REFS_USUARIO: Record<string, string[]> = {
  reserva_op: ['liberada_por'],
  valvula_produto: ['usuario_id'],
};

/** Usuários que o item referencia nas colunas de REFS_USUARIO. */
function usuariosReferidos(i: ItemSync): string[] {
  return (REFS_USUARIO[i.entidade] ?? [])
    .map((c) => i.payload[c])
    .filter((v): v is string => typeof v === 'string');
}

/** O usuário como está agora, para ir no lote antes de quem o referencia (com o seq dele). */
const itemUsuario = (
  seq: number,
  u: { id: string; versao: string; payload: Record<string, unknown> },
): ItemSync => ({
  seq,
  entidade: 'usuario',
  registro_id: u.id,
  operacao: 'UPDATE',
  versao: Number(u.versao),
  payload: u.payload,
});

/**
 * Sem filtro de destino: o usuário referido vai antes da linha que aponta para ele. A linha
 * desce como está agora e pode apontar para um usuário criado depois, cujo item fica numa
 * página seguinte; sem isso a chave estrangeira recusaria a página inteira, sempre.
 */
async function comUsuariosReferidos(
  db: Pick<pg.Pool, 'query'>,
  itens: ItemSync[],
): Promise<ItemSync[]> {
  const noLote = new Set(itens.filter((i) => i.entidade === 'usuario').map((i) => i.registro_id));
  const faltam = [...new Set(itens.flatMap(usuariosReferidos))].filter((id) => !noLote.has(id));
  if (!faltam.length) return itens;
  const atuais = await usuariosAtuais(db, faltam);
  const saida: ItemSync[] = [];
  for (const i of itens) {
    for (const id of usuariosReferidos(i)) {
      const u = atuais.get(id);
      if (u && !noLote.has(id)) {
        saida.push(itemUsuario(i.seq, u));
        noLote.add(id);
      }
    }
    saida.push(i);
  }
  return saida;
}

async function usuariosAtuais(db: Pick<pg.Pool, 'query'>, ids: string[]) {
  return new Map(
    (
      await db.query<{ id: string; versao: string; payload: Record<string, unknown> }>(
        'select id, versao, to_jsonb(u) as payload from usuario u where id = any($1::uuid[])',
        [ids],
      )
    ).rows.map((l) => [l.id, l]),
  );
}

/** O item com as referências a usuários fora de `validos` esvaziadas. */
function semUsuariosDeFora(i: ItemSync, validos: Set<string>): ItemSync {
  const cols = REFS_USUARIO[i.entidade];
  if (!cols) return i;
  const fora = cols.filter((c) => {
    const v = i.payload[c];
    return typeof v === 'string' && !validos.has(v);
  });
  if (!fora.length) return i;
  const payload = { ...i.payload };
  for (const c of fora) payload[c] = null;
  return { ...i, payload };
}

/**
 * Itens a descer depois de desdeSeq, o maior seq a descer e até onde o lote foi lido
 * (ateSeq: o filho avança o cursor até ele, mesmo se o filtro tirou itens). Com destino,
 * usuários e atribuições vão só para onde valem; 'desconhecido' (nó sem registro) não
 * recebe nenhum.
 */
export async function itensDescida(
  db: Pick<pg.Pool, 'query'>,
  desdeSeq: number,
  limite: number,
  destino: Destino | 'desconhecido' | null = null,
): Promise<{ itens: ItemSync[]; ultimoSeq: number; ateSeq: number }> {
  const r = await db.query<LinhaOutbox>(
    `select seq, entidade, registro_id, operacao, versao, payload from sync_outbox
      where desce and seq > $1 order by seq limit $2`,
    [desdeSeq, limite],
  );
  const ultimoSeq = await ultimoSeqDescida(db);
  const ateSeq = r.rows.length < limite ? ultimoSeq : Number(r.rows.at(-1)!.seq);
  let itens = (await comLinhaAtual(db, r.rows)).map(paraItem);
  if (destino === 'desconhecido') {
    const nenhum = new Set<string>();
    itens = itens
      .filter((i) => !SO_ONDE_VALE.has(i.entidade))
      .map((i) => semUsuariosDeFora(i, nenhum));
  } else if (destino) itens = await soOndeVale(db, itens, destino);
  else itens = await comUsuariosReferidos(db, itens);
  return { itens, ultimoSeq, ateSeq: Math.max(ateSeq, desdeSeq) };
}

/**
 * Usuários com alguma atribuição que vale no destino, e as atribuições do destino. Antes de
 * cada atribuição ativa vai o usuário como está agora (com o seq dela): quem ganha acesso
 * depois chega à estação mesmo que os itens antigos dele já tenham passado.
 */
async function soOndeVale(
  db: Pick<pg.Pool, 'query'>,
  itens: ItemSync[],
  d: Destino,
): Promise<ItemSync[]> {
  const vale = (tipo: unknown, escopo: unknown) =>
    tipo === 'global' ||
    (tipo === 'unidade' && escopo === d.unidadeId) ||
    (tipo === 'estacao' && escopo === d.estacaoId);
  const ids = new Set<string>();
  for (const i of itens) {
    if (i.entidade === 'usuario') ids.add(i.registro_id);
    if (i.entidade === 'atribuicao') ids.add(String(i.payload.usuario_id));
    for (const id of usuariosReferidos(i)) ids.add(id);
  }
  if (!ids.size) return itens;
  const validos = new Set(
    (
      await db.query<{ usuario_id: string }>(
        `select distinct usuario_id from atribuicao
          where usuario_id = any($1::uuid[]) and excluido_em is null
            and (escopo_tipo = 'global' or (escopo_tipo = 'unidade' and escopo_id = $2)
                 or (escopo_tipo = 'estacao' and escopo_id = $3))`,
        [[...ids], d.unidadeId, d.estacaoId],
      )
    ).rows.map((l) => l.usuario_id),
  );
  const atuais = await usuariosAtuais(db, [...validos]);
  const saida: ItemSync[] = [];
  const noLote = new Set<string>();
  for (const i of itens) {
    if (i.entidade === 'usuario') {
      if (validos.has(i.registro_id)) {
        saida.push(i);
        noLote.add(i.registro_id);
      }
    } else if (i.entidade === 'atribuicao') {
      if (!vale(i.payload.escopo_tipo, i.payload.escopo_id)) continue;
      const u = atuais.get(String(i.payload.usuario_id));
      if (!i.payload.excluido_em && u && !noLote.has(u.id)) {
        saida.push(itemUsuario(i.seq, u));
        noLote.add(u.id);
      }
      saida.push(i);
    } else {
      // Quem a linha referencia e vale aqui vai antes dela (pode estar numa página seguinte).
      for (const id of usuariosReferidos(i)) {
        const u = atuais.get(id);
        if (u && !noLote.has(id)) {
          saida.push(itemUsuario(i.seq, u));
          noLote.add(id);
        }
      }
      saida.push(semUsuariosDeFora(i, validos));
    }
  }
  return saida;
}

/** Avança o cursor do remetente até seq (o lote filtrado que veio sem os últimos itens). */
export async function avancarCursor(
  db: Pick<pg.Pool, 'query'>,
  remetente: string,
  seq: number,
): Promise<void> {
  await db.query(
    `insert into sync_cursor (origem_no_id, ultimo_seq) values ($1, $2)
     on conflict (origem_no_id) do update set ultimo_seq = greatest(sync_cursor.ultimo_seq, $2),
                                              atualizado_em = now()`,
    [remetente, seq],
  );
}

export async function ultimoSeqDescida(db: Pick<pg.Pool, 'query'>): Promise<number> {
  const r = await db.query<{ seq: string | null }>(
    'select max(seq) as seq from sync_outbox where desce',
  );
  return Number(r.rows[0]?.seq ?? 0);
}

/** Último seq aplicado vindo de remetente (0 se nunca). */
export async function cursor(db: Pick<pg.Pool, 'query'>, remetente: string): Promise<number> {
  const r = await db.query<{ ultimo_seq: string }>(
    'select ultimo_seq from sync_cursor where origem_no_id = $1',
    [remetente],
  );
  return Number(r.rows[0]?.ultimo_seq ?? 0);
}

/** O cursor do pai, num nó que só tem um (estação): o remetente e o seq. */
export async function cursorDoPai(
  db: Pick<pg.Pool, 'query'>,
): Promise<{ remetente: string | null; seq: number }> {
  const r = await db.query<{ origem_no_id: string; ultimo_seq: string }>(
    'select origem_no_id, ultimo_seq from sync_cursor order by atualizado_em desc limit 1',
  );
  const l = r.rows[0];
  return { remetente: l?.origem_no_id ?? null, seq: Number(l?.ultimo_seq ?? 0) };
}

const colunasCache = new Map<string, string[]>();

async function colunas(c: pg.PoolClient, tabela: string): Promise<string[]> {
  const chave = tabela;
  const salvo = colunasCache.get(chave);
  if (salvo) return salvo;
  const r = await c.query<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = current_schema() and table_name = $1 order by ordinal_position`,
    [tabela],
  );
  const cols = r.rows.map((l) => l.column_name);
  colunasCache.set(chave, cols);
  return cols;
}

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

export interface ResultadoAplicacao {
  /** Cursor depois da aplicação: o último seq do remetente já aplicado. */
  cursor: number;
  aplicados: number;
  /** Itens já vistos (seq <= cursor) ou com versão não mais nova que a local. */
  ignorados: number;
  /** Itens deste remetente que o banco ainda recusa e esperam em sync_pendente. */
  pendentes: number;
  /** O motivo de um deles, para o log. */
  erroPendente: string | null;
}

/**
 * Regra de integridade (classe 23: chave estrangeira, índice único, check, not null): pode
 * resolver com outro item, do mesmo lote ou de um seguinte. Outro erro (coluna que não existe,
 * tipo errado) é versão de software diferente entre os nós: o lote falha e é pedido de novo.
 */
const integridade = (e: unknown) => ((e as { code?: string }).code ?? '').startsWith('23');

/** Upsert do item, só se a versão recebida for mais nova; true se gravou. */
async function upsert(c: pg.PoolClient, it: ItemSync): Promise<boolean> {
  const t = ident(it.entidade);
  // Só as colunas que vieram: um item gravado antes de uma migration que acrescentou coluna
  // não a tem; no insert ela fica com o default e no update com o valor local.
  const cols = (await colunas(c, it.entidade)).filter((col) => Object.hasOwn(it.payload, col));
  const lista = cols.map(ident).join(', ');
  const muda = cols.filter((col) => col !== 'id');
  const set = `(${muda.map(ident).join(', ')}) = row(${muda.map((col) => `excluded.${ident(col)}`).join(', ')})`;
  const u = await c.query(
    `insert into ${t} (${lista}) select ${lista} from jsonb_populate_record(null::${t}, $1::jsonb)
     on conflict (id) do update set ${set} where ${t}.versao < excluded.versao`,
    [it.payload],
  );
  return Boolean(u.rowCount);
}

/**
 * Aplica itens de remetente numa transação: pula os já aplicados (seq <= cursor),
 * faz upsert só se a versão recebida for mais nova, e avança o cursor. Item que o banco
 * recusa por integridade não trava a replicação: fica em sync_pendente e é tentado de novo a
 * cada lote, até entrar ou chegar uma versão mais nova do registro.
 */
export async function aplicar(
  db: Banco,
  remetente: string,
  origem: 'pai' | 'filho',
  itens: ItemSync[],
): Promise<ResultadoAplicacao> {
  const c = await db.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('envase.sync_origem', $1, true)`, [origem]);
    await c.query(
      `insert into sync_cursor (origem_no_id, ultimo_seq) values ($1, 0) on conflict do nothing`,
      [remetente],
    );
    const r = await c.query<{ ultimo_seq: string }>(
      'select ultimo_seq from sync_cursor where origem_no_id = $1 for update',
      [remetente],
    );
    // Pula o que veio antes do cursor; no mesmo lote, seq repetido (o usuário que vai junto
    // da atribuição) é aplicado.
    const inicio = Number(r.rows[0]!.ultimo_seq);
    let atual = inicio;
    const regras = await c.query<{ entidade: string }>('select entidade from sync_entidade');
    const permitidas = new Set(regras.rows.map((l) => l.entidade));
    let aplicados = 0;
    let ignorados = 0;
    let pendentes: ItemSync[] = [];
    for (const it of itens) {
      if (it.seq <= inicio) {
        ignorados++;
        continue;
      }
      if (!permitidas.has(it.entidade)) {
        throw new Error(`entidade sem regra de replicação: ${it.entidade}`);
      }
      pendentes.push(it);
      atual = Math.max(atual, it.seq);
    }
    // Os que ficaram pendentes nos lotes anteriores tentam de novo, junto com os novos.
    const antigos = await c.query<{ item: ItemSync }>(
      'select item from sync_pendente where origem_no_id = $1 order by seq',
      [remetente],
    );
    pendentes = [...antigos.rows.map((l) => l.item), ...pendentes];
    // A linha atual de um registro pode apontar para outro que só vem depois (chave
    // estrangeira), ou esbarrar num índice único que outro item vai liberar (a reserva nova da
    // OP antes do fechamento da anterior): o item volta para o fim, enquanto houver progresso.
    // O que sobrar espera o outro chegar num lote seguinte, sem segurar o cursor.
    const resolvidos: ItemSync[] = [];
    let parados: { it: ItemSync; erro: string }[] = [];
    while (pendentes.length) {
      const adiados: { it: ItemSync; erro: string }[] = [];
      for (const it of pendentes) {
        await c.query('savepoint item');
        try {
          if (await upsert(c, it)) aplicados++;
          else ignorados++;
          await c.query('release savepoint item');
          resolvidos.push(it);
        } catch (e) {
          if (!integridade(e)) throw e;
          await c.query('rollback to savepoint item');
          adiados.push({ it, erro: (e as Error).message });
        }
      }
      if (adiados.length === pendentes.length) {
        parados = adiados;
        break;
      }
      pendentes = adiados.map((a) => a.it);
    }
    for (const it of resolvidos) {
      await c.query(
        `delete from sync_pendente
          where origem_no_id = $1 and entidade = $2 and registro_id = $3 and versao <= $4`,
        [remetente, it.entidade, it.registro_id, it.versao],
      );
    }
    for (const { it, erro } of parados) {
      await c.query(
        `insert into sync_pendente (origem_no_id, entidade, registro_id, versao, seq, item, erro)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (origem_no_id, entidade, registro_id) do update set
           item = case when excluded.versao >= sync_pendente.versao
                       then excluded.item else sync_pendente.item end,
           versao = greatest(excluded.versao, sync_pendente.versao),
           seq = greatest(excluded.seq, sync_pendente.seq),
           erro = excluded.erro,
           tentativas = sync_pendente.tentativas + 1,
           atualizado_em = now()`,
        [remetente, it.entidade, it.registro_id, it.versao, it.seq, JSON.stringify(it), erro],
      );
    }
    await c.query(
      'update sync_cursor set ultimo_seq = $2, atualizado_em = now() where origem_no_id = $1',
      [remetente, atual],
    );
    const p = await c.query<{ n: string; erro: string | null }>(
      'select count(*) as n, min(erro) as erro from sync_pendente where origem_no_id = $1',
      [remetente],
    );
    await c.query('commit');
    return {
      cursor: atual,
      aplicados,
      ignorados,
      pendentes: Number(p.rows[0]!.n),
      erroPendente: p.rows[0]!.erro,
    };
  } catch (e) {
    await c.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}
