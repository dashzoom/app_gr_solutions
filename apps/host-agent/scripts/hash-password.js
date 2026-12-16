#!/usr/bin/env node
'use strict';

// Gera o valor pra AGENT_PASSWORD_HASH no .env, sem precisar subir o app
// (não usa src/config, que exige as outras variáveis já configuradas).
const crypto = require('crypto');

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

const password = process.argv[2];
if (!password) {
  console.error('uso: node scripts/hash-password.js "<senha>"');
  process.exit(1);
}

console.log(hashPassword(password));
