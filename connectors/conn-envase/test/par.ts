import type { Linha } from '../src/mestre.js';

/** Duas pontas ligadas em memória: o que uma envia, a outra recebe (assíncrono, como a serial). */
export function parDeLinhas(): [Linha, Linha] {
  const ouvintes: [((d: Buffer) => void)[], ((d: Buffer) => void)[]] = [[], []];
  const ponta = (eu: 0 | 1): Linha => ({
    enviar: async (dados) => {
      const copia = Buffer.from(dados);
      setImmediate(() => ouvintes[eu === 0 ? 1 : 0].forEach((fn) => fn(copia)));
    },
    aoReceber: (fn) => {
      ouvintes[eu].push(fn);
    },
  });
  return [ponta(0), ponta(1)];
}
