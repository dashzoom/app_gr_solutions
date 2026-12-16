// Hash das senhas de usuário (usuario.senha_hash): scrypt do node, sem dependência nativa.
// Formato: scrypt$N$r$p$<sal base64>$<hash base64>.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const N = 16384;
const R = 8;
const P = 1;
const TAMANHO = 32;

function derivar(senha: string, sal: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  return new Promise((ok, falha) =>
    scrypt(
      senha.normalize('NFKC'),
      sal,
      TAMANHO,
      { N: n, r, p, maxmem: 64 * 1024 * 1024 },
      (e, k) => (e ? falha(e) : ok(k)),
    ),
  );
}

export async function hashSenha(senha: string): Promise<string> {
  const sal = randomBytes(16);
  const k = await derivar(senha, sal, N, R, P);
  return ['scrypt', N, R, P, sal.toString('base64'), k.toString('base64')].join('$');
}

/** Confere a senha com o hash guardado; hash vazio ou em outro formato nunca confere. */
export async function conferirSenha(senha: string, hash: string | null): Promise<boolean> {
  const partes = hash?.split('$') ?? [];
  if (partes.length !== 6 || partes[0] !== 'scrypt') return false;
  const [, n, r, p, sal, esperado] = partes as [string, string, string, string, string, string];
  const alvo = Buffer.from(esperado, 'base64');
  if (alvo.length !== TAMANHO) return false;
  const k = await derivar(senha, Buffer.from(sal, 'base64'), Number(n), Number(r), Number(p));
  return timingSafeEqual(k, alvo);
}
