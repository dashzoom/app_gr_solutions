#!/usr/bin/env node
// Garante um administrador da unidade para o primeiro acesso ao gerenciamento (chamado pelo
// deploy/unidade/aplicar.sh). Se nenhum usuário ativo com senha puder gerenciar usuários,
// cria (ou reativa) o login "admin" com a senha inicial "admin" e o papel Administrador da
// unidade; no primeiro login a tela obriga a trocar a senha. Havendo um, não mexe em nada.
// Uso: DATABASE_URL=... UNIDADE=u1 node dist/admin.js
import pg from 'pg';
import { GestaoPg } from './banco.js';
import { SENHA_INICIAL, garantirAdmin } from './inicial.js';

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  const unidade = process.env.UNIDADE;
  if (!url || !unidade) throw new Error('faltam DATABASE_URL e UNIDADE');
  const db = new pg.Pool({ connectionString: url, max: 1 });
  try {
    const criado = await garantirAdmin(new GestaoPg(db, unidade));
    console.log(
      criado
        ? `gestão: login admin com a senha inicial "${SENHA_INICIAL}" (troca obrigatória no primeiro acesso)`
        : 'gestão: já há administrador com senha; nada a fazer',
    );
  } finally {
    await db.end();
  }
}

main().catch((e: Error) => {
  console.error(`gestão: ${e.message}`);
  process.exit(1);
});
