// Gera db/schema.sql: a estrutura inteira do banco (tabelas, índices, funções, triggers),
// como fica depois de todas as migrations. É para ler e revisar; quem cria o banco
// continua sendo packages/migrations. Rode depois de cada migration nova:
//   npm run db:schema
// Usa o pg_dump do container de desenvolvimento (Postgres 13, o mesmo das IHMs e do IOT2050).
// PG_ADMIN_URL e PG_DUMP mudam o banco e o comando, se precisar.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { lerMigracoes, migrar } from '@envase/migrations';
import pg from 'pg';

const admin = process.env.PG_ADMIN_URL ?? 'postgres://envase:envase@localhost:5433/envase';
const dump = (process.env.PG_DUMP ?? 'docker exec envase-dev-postgres-1 pg_dump -U envase').split(
  ' ',
);
const nome = 'envase_schema_gerar';

const a = new pg.Client({ connectionString: admin });
await a.connect();
await a.query(`drop database if exists ${nome} with (force)`);
await a.query(`create database ${nome}`);
try {
  const url = new URL(admin);
  url.pathname = `/${nome}`;
  const c = new pg.Client({ connectionString: url.toString() });
  await c.connect();
  await migrar(c);
  await c.end();

  const [cmd, ...args] = dump as [string, ...string[]];
  const bruto = execFileSync(
    cmd,
    [...args, '--schema-only', '--no-owner', '--no-privileges', nome],
    {
      encoding: 'utf8',
    },
  );
  // Tira o que muda a cada geração ou só serve ao restore.
  const corpo = bruto
    .split('\n')
    .filter(
      (l) =>
        !/^-- Dumped (from|by)/.test(l) &&
        !/^SET /.test(l) &&
        !/^SELECT pg_catalog\.set_config/.test(l) &&
        // \restrict/\unrestrict trazem uma chave aleatória a cada dump.
        !/^\\(un)?restrict /.test(l),
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const migracoes = (await lerMigracoes()).map((m) => m.nome);
  writeFileSync(
    new URL('../db/schema.sql', import.meta.url),
    `-- Estrutura do banco do envase (estação, unidade e global usam o mesmo schema).
-- GERADO por "npm run db:schema" a partir das migrations: não edite à mão.
-- Para mudar o banco, crie uma migration em packages/migrations/sql e gere de novo.
-- Migrations: ${migracoes.join(', ')}

${corpo}
`,
  );
  console.log(`db/schema.sql gerado (${migracoes.length} migrations)`);
} finally {
  await a.query(`drop database if exists ${nome} with (force)`);
  await a.end();
}
