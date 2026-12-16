import { randomFillSync } from 'node:crypto';

/**
 * UUID v7 (RFC 9562): 48 bits de timestamp em ms + aleatório.
 * Ordenado no tempo e gerado offline sem colisão; é a chave técnica de todas as tabelas.
 */
export function uuidv7(agora: number = Date.now()): string {
  const b = new Uint8Array(16);
  randomFillSync(b, 6);
  let ms = agora;
  for (let i = 5; i >= 0; i--) {
    b[i] = ms % 256;
    ms = Math.floor(ms / 256);
  }
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x70; // versão 7
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80; // variante RFC
  const h = Buffer.from(b).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Hora (epoch ms) gravada num UUID v7. */
export function tempoDoUuidv7(id: string): number {
  return parseInt(id.replace(/-/g, '').slice(0, 12), 16);
}
