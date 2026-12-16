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

/** Itens a descer aos filhos depois de desdeSeq, e o maior seq a descer. */
export async function itensDescida(
  db: Pick<pg.Pool, 'query'>,
  desdeSeq: number,
  limite: number,
): Promise<{ itens: ItemSync[]; ultimoSeq: number }> {
  const r = await db.query<LinhaOutbox>(
    `select seq, entidade, registro_id, operacao, versao, payload from sync_outbox
      where desce and seq > $1 order by seq limit $2`,
    [desdeSeq, limite],
  );
  return { itens: r.rows.map(paraItem), ultimoSeq: await ultimoSeqDescida(db) };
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
}

/**
 * Aplica itens de remetente numa transação: pula os já aplicados (seq <= cursor),
 * faz upsert só se a versão recebida for mais nova, e avança o cursor.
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
    let atual = Number(r.rows[0]!.ultimo_seq);
    const regras = await c.query<{ entidade: string }>('select entidade from sync_entidade');
    const permitidas = new Set(regras.rows.map((l) => l.entidade));
    let aplicados = 0;
    let ignorados = 0;
    for (const it of itens) {
      if (it.seq <= atual) {
        ignorados++;
        continue;
      }
      if (!permitidas.has(it.entidade)) {
        throw new Error(`entidade sem regra de replicação: ${it.entidade}`);
      }
      const t = ident(it.entidade);
      const cols = (await colunas(c, it.entidade)).filter((col) => col !== 'id');
      const set = `(${cols.map(ident).join(', ')}) = row(${cols.map((col) => `excluded.${ident(col)}`).join(', ')})`;
      const u = await c.query(
        `insert into ${t} select * from jsonb_populate_record(null::${t}, $1::jsonb)
         on conflict (id) do update set ${set} where ${t}.versao < excluded.versao`,
        [it.payload],
      );
      if (u.rowCount) aplicados++;
      else ignorados++;
      atual = it.seq;
    }
    await c.query(
      'update sync_cursor set ultimo_seq = $2, atualizado_em = now() where origem_no_id = $1',
      [remetente, atual],
    );
    await c.query('commit');
    return { cursor: atual, aplicados, ignorados };
  } catch (e) {
    await c.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}
