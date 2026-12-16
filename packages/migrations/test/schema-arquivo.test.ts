import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { lerMigracoes } from '../src/index.js';

// db/schema.sql é gerado das migrations (npm run db:schema). Uma migration nova sem gerar
// de novo deixa o arquivo para trás: este teste avisa.
describe('db/schema.sql', () => {
  it('foi gerado com todas as migrations', async () => {
    const arquivo = readFileSync(new URL('../../../db/schema.sql', import.meta.url), 'utf8');
    const linha = /^-- Migrations: (.*)$/m.exec(arquivo)?.[1] ?? '';
    expect(linha.split(', ')).toEqual((await lerMigracoes()).map((m) => m.nome));
  });
});
