// Máscara de segredos para mostrar mensagens (monitor MQTT): senha, PIN, hash, segredo e token
// nunca saem em claro, nem pela rede (o espelho da estação já manda mascarado).

const SEGREDO = /senha|hash|^pin$|pin_|segredo|password|token|secret/i;
export const MASCARA = '•••';

/** Cópia do valor com os campos de segredo trocados pela máscara (em qualquer nível). */
export function redigir(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(redigir);
  if (v && typeof v === 'object') {
    const r: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>))
      r[k] = SEGREDO.test(k) && x !== null && x !== '' ? MASCARA : redigir(x);
    return r;
  }
  return v;
}
