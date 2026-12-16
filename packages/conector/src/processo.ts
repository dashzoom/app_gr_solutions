import { readFileSync } from 'node:fs';
import type { Registro } from './barramento.js';

/** Versão do package.json ao lado de dist/ (passe import.meta.url do main). */
export function lerVersao(urlDoMain: string): string {
  const pacote = new URL('../package.json', urlDoMain);
  return (JSON.parse(readFileSync(pacote, 'utf8')) as { version: string }).version;
}

/** Roda encerrar uma vez no SIGTERM ou SIGINT e sai. */
export function encerrarAoSinal(encerrar: () => Promise<void>, log: Registro): void {
  let saindo = false;
  const sair = async (sinal: string) => {
    if (saindo) return;
    saindo = true;
    log.info(`${sinal}: encerrando`);
    try {
      await encerrar();
    } catch (e) {
      log.erro(`ao encerrar: ${(e as Error).message}`);
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => void sair('SIGTERM'));
  process.on('SIGINT', () => void sair('SIGINT'));
}
