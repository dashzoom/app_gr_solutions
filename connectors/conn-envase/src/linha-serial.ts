import { SerialPort } from 'serialport';
import type { Linha } from './mestre.js';

/** Abre a serial 8N1 e a expõe como Linha. */
export async function abrirSerial(
  caminho: string,
  baudRate: number,
): Promise<Linha & { fechar(): Promise<void> }> {
  const porta = new SerialPort({
    path: caminho,
    baudRate,
    dataBits: 8,
    parity: 'none',
    stopBits: 1,
    autoOpen: false,
  });
  await new Promise<void>((ok, falha) => porta.open((e) => (e ? falha(e) : ok())));
  return {
    enviar: (dados) =>
      new Promise((ok, falha) => {
        porta.write(dados, (e) => {
          if (e) return falha(e);
          porta.drain((e2) => (e2 ? falha(e2) : ok()));
        });
      }),
    aoReceber: (fn) => {
      porta.on('data', fn);
    },
    fechar: () => new Promise((ok) => (porta.isOpen ? porta.close(() => ok()) : ok())),
  };
}
