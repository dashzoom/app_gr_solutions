// Escreve a linha do password_file do Mosquitto (PBKDF2-SHA512, formato $7$ do
// mosquitto_passwd 2.x) para o usuário dado. A senha vem pela variável SENHA_BRIDGE,
// para não aparecer na lista de processos como no mosquitto_passwd -b.
// Uso: SENHA_BRIDGE=... node hash-mosquitto.js <usuario>
import crypto from 'node:crypto';
const usuario = process.argv[2];
const senha = process.env.SENHA_BRIDGE;
if (!usuario || !senha) {
  console.error('uso: SENHA_BRIDGE=... node hash-mosquitto.js <usuario>');
  process.exit(1);
}
const ITERACOES = 101; // o padrão do mosquitto_passwd
const sal = crypto.randomBytes(12);
const hash = crypto.pbkdf2Sync(senha, sal, ITERACOES, 64, 'sha512');
console.log(`${usuario}:$7$${ITERACOES}$${sal.toString('base64')}$${hash.toString('base64')}`);
