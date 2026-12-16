import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { ClientBase } from 'pg';

export const PASTA_SQL = fileURLToPath(new URL('../sql/', import.meta.url));

export interface Migracao {
  nome: string;
  sql: string;
  checksum: string;
}

export type TipoNo = 'estacao' | 'unidade' | 'global';
const TIPOS: readonly TipoNo[] = ['estacao', 'unidade', 'global'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Trava para dois migrate ao mesmo tempo no mesmo banco (número arbitrário fixo).
const TRAVA = 7_301_2027;

/** Arquivos NNNN_nome.sql da pasta, em ordem. */
export async function lerMigracoes(pasta: string = PASTA_SQL): Promise<Migracao[]> {
  const arquivos = (await readdir(pasta)).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
  return Promise.all(
    arquivos.map(async (nome) => {
      const sql = await readFile(`${pasta}/${nome}`, 'utf8');
      return { nome, sql, checksum: createHash('sha256').update(sql).digest('hex') };
    }),
  );
}

export interface ResultadoMigracao {
  aplicadas: string[];
  jaAplicadas: string[];
}

/**
 * Aplica as migrations pendentes, cada uma na sua transação.
 * Recusa seguir se uma migration já aplicada mudou (checksum diferente).
 */
export async function migrar(
  cliente: ClientBase,
  pasta: string = PASTA_SQL,
): Promise<ResultadoMigracao> {
  const migracoes = await lerMigracoes(pasta);
  await cliente.query('select pg_advisory_lock($1)', [TRAVA]);
  try {
    await cliente.query(`
      create table if not exists schema_migracao (
        nome       text primary key,
        checksum   text not null,
        aplicada_em timestamptz not null default now()
      )`);
    const { rows } = await cliente.query<{ nome: string; checksum: string }>(
      'select nome, checksum from schema_migracao',
    );
    const feitas = new Map(rows.map((r) => [r.nome, r.checksum]));
    const resultado: ResultadoMigracao = { aplicadas: [], jaAplicadas: [] };

    for (const m of migracoes) {
      const checksum = feitas.get(m.nome);
      if (checksum !== undefined) {
        if (checksum !== m.checksum) {
          throw new Error(
            `a migration ${m.nome} já aplicada foi alterada; crie uma nova em vez de editar`,
          );
        }
        resultado.jaAplicadas.push(m.nome);
        continue;
      }
      await cliente.query('begin');
      try {
        await cliente.query(m.sql);
        await cliente.query('insert into schema_migracao (nome, checksum) values ($1, $2)', [
          m.nome,
          m.checksum,
        ]);
        await cliente.query('commit');
      } catch (erro) {
        await cliente.query('rollback');
        throw new Error(`falha na migration ${m.nome}: ${(erro as Error).message}`, {
          cause: erro,
        });
      }
      resultado.aplicadas.push(m.nome);
    }
    return resultado;
  } finally {
    await cliente.query('select pg_advisory_unlock($1)', [TRAVA]);
  }
}

export interface IdentidadeNo {
  noId: string;
  tipo: TipoNo;
}

/**
 * Grava a identidade do nó em no_local (rode depois de migrar). É ela que preenche
 * origem_no_id e decide para onde o outbox envia. Não precisa de superusuário.
 *
 * Trocar o NODE_ID de um nó já configurado é recusado, a não ser com `trocar`:
 * os registros já criados continuam com o id antigo em origem_no_id.
 */
export async function configurarNo(
  cliente: ClientBase,
  { noId, tipo }: IdentidadeNo,
  { trocar = false }: { trocar?: boolean } = {},
): Promise<void> {
  if (!UUID.test(noId)) throw new Error(`NODE_ID não é um UUID: ${noId}`);
  if (!TIPOS.includes(tipo)) throw new Error(`NODE_TIPO deve ser ${TIPOS.join(', ')}: ${tipo}`);
  const atual = await cliente.query<{ no_id: string; tipo: string }>(
    'select no_id, tipo from no_local',
  );
  const linha = atual.rows[0];
  if (linha && (linha.no_id !== noId || linha.tipo !== tipo) && !trocar) {
    throw new Error(
      `este banco já é o nó ${linha.no_id} (${linha.tipo}); para trocar, use NODE_TROCAR=1`,
    );
  }
  await cliente.query(
    `insert into no_local (no_id, tipo) values ($1, $2)
     on conflict (unico) do update set no_id = excluded.no_id, tipo = excluded.tipo, atualizado_em = now()`,
    [noId, tipo],
  );
}
