// De onde vêm os códigos: o leitor USB como teclado (evdev) ou como serial (CDC).
import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { SerialPort } from 'serialport';
import { DecodificadorTeclado } from './teclado.js';

/** Uma fonte aberta: chama aoLer a cada código e aoFechar quando o dispositivo some. */
export interface Fonte {
  fechar(): Promise<void>;
}
export interface Eventos {
  aoLer(codigo: string): void;
  aoFechar(erro: Error): void;
}
export type AbrirFonte = (e: Eventos) => Promise<Fonte>;

/**
 * Dispositivo do teclado: o caminho dado, ou "auto" = o primeiro teclado USB em
 * /dev/input/by-id (o nome segue o leitor; o número do event muda com a ordem dos USB).
 */
export async function acharTeclado(caminho: string): Promise<string> {
  if (caminho !== 'auto') return caminho;
  const pasta = '/dev/input/by-id';
  const nomes = (await readdir(pasta).catch(() => [] as string[])).filter((n) =>
    n.endsWith('-event-kbd'),
  );
  if (!nomes.length) throw new Error(`nenhum teclado USB em ${pasta}`);
  return `${pasta}/${nomes.sort()[0]}`;
}

/** Leitor como teclado: lê os input_event do /dev/input/eventN. */
export function fonteTeclado(caminho: string): AbrirFonte {
  return async (ev) => {
    const arquivo = await acharTeclado(caminho);
    const dec = new DecodificadorTeclado();
    const fluxo = createReadStream(arquivo, { highWaterMark: 24 * 64 });
    await new Promise<void>((ok, falha) => {
      fluxo.once('open', () => ok());
      fluxo.once('error', falha);
    });
    let fechado = false;
    const fim = (e: Error) => {
      if (fechado) return;
      fechado = true;
      ev.aoFechar(e);
    };
    fluxo.on('data', (b) => {
      for (const codigo of dec.bytes(b as Buffer)) ev.aoLer(codigo);
    });
    fluxo.on('error', fim);
    fluxo.on('close', () => fim(new Error(`${arquivo} fechado`)));
    return {
      fechar: async () => {
        fechado = true;
        fluxo.destroy();
      },
    };
  };
}

/** Separa linhas terminadas em CR, LF ou CRLF. */
export class Linhas {
  private texto = '';
  bytes(b: Buffer): string[] {
    this.texto += b.toString('latin1');
    const partes = this.texto.split(/\r\n|\r|\n/);
    this.texto = partes.pop() ?? '';
    if (this.texto.length > 1024) this.texto = '';
    return partes.map((p) => p.trim()).filter(Boolean);
  }
}

/** Leitor como serial (USB CDC): uma leitura por linha. */
export function fonteSerial(caminho: string, baudRate: number): AbrirFonte {
  return async (ev) => {
    const porta = new SerialPort({ path: caminho, baudRate, autoOpen: false });
    await new Promise<void>((ok, falha) => porta.open((e) => (e ? falha(e) : ok())));
    const linhas = new Linhas();
    let fechado = false;
    porta.on('data', (b: Buffer) => {
      for (const codigo of linhas.bytes(b)) ev.aoLer(codigo);
    });
    porta.on('close', () => {
      if (!fechado) ev.aoFechar(new Error(`${caminho} fechada`));
      fechado = true;
    });
    porta.on('error', (e) => {
      if (!fechado) ev.aoFechar(e);
      fechado = true;
    });
    return {
      fechar: () =>
        new Promise((ok) => {
          fechado = true;
          if (porta.isOpen) porta.close(() => ok());
          else ok();
        }),
    };
  };
}
