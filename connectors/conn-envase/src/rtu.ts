// Modbus RTU: só o que o DA-300 usa (função 03 para ler, 16 para gravar).

export const FC_LER = 0x03;
export const FC_GRAVAR = 0x10;

export const EXCECOES: Readonly<Record<number, string>> = {
  1: 'função não suportada',
  2: 'endereço inválido',
  3: 'valor inválido',
  4: 'falha no escravo',
  6: 'escravo ocupado',
};

export class ErroModbus extends Error {
  constructor(
    message: string,
    readonly codigo?: number,
  ) {
    super(message);
    this.name = 'ErroModbus';
  }
}

export function crc16(dados: Uint8Array): number {
  let crc = 0xffff;
  for (const b of dados) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

function comCrc(corpo: Buffer): Buffer {
  const crc = crc16(corpo);
  return Buffer.concat([corpo, Buffer.from([crc & 0xff, crc >>> 8])]);
}

export interface Pedido {
  quadro: Buffer;
  /** Tamanho da resposta normal (com CRC). */
  tamanhoResposta: number;
}

export function pedidoLeitura(id: number, inicio: number, quantidade: number): Pedido {
  if (quantidade < 1 || quantidade > 125)
    throw new RangeError(`quantidade inválida: ${quantidade}`);
  const corpo = Buffer.alloc(6);
  corpo.writeUInt8(id, 0);
  corpo.writeUInt8(FC_LER, 1);
  corpo.writeUInt16BE(inicio, 2);
  corpo.writeUInt16BE(quantidade, 4);
  return { quadro: comCrc(corpo), tamanhoResposta: 5 + 2 * quantidade };
}

export function pedidoGravacao(id: number, inicio: number, registros: readonly number[]): Pedido {
  if (registros.length < 1 || registros.length > 123) {
    throw new RangeError(`quantidade inválida: ${registros.length}`);
  }
  const corpo = Buffer.alloc(7 + 2 * registros.length);
  corpo.writeUInt8(id, 0);
  corpo.writeUInt8(FC_GRAVAR, 1);
  corpo.writeUInt16BE(inicio, 2);
  corpo.writeUInt16BE(registros.length, 4);
  corpo.writeUInt8(2 * registros.length, 6);
  registros.forEach((r, i) => corpo.writeUInt16BE(r & 0xffff, 7 + 2 * i));
  return { quadro: comCrc(corpo), tamanhoResposta: 8 };
}

export type Analise =
  | { estado: 'incompleto' }
  | { estado: 'ok'; quadro: Buffer }
  | { estado: 'erro'; erro: ErroModbus };

/**
 * Procura a resposta ao `pedido` no que chegou da linha. Corta pelo tamanho
 * esperado: o que vier depois do CRC (o DA-300 manda 1 byte a mais) é ignorado.
 */
export function analisarResposta(pedido: Pedido, recebido: Buffer): Analise {
  const id = pedido.quadro[0]!;
  const fc = pedido.quadro[1]!;
  // Pula lixo no começo (ex.: o byte que sobrou de uma resposta anterior).
  let i = 0;
  for (; i < recebido.length; i++) {
    const seguinte = recebido[i + 1];
    if (recebido[i] === id && (seguinte === undefined || (seguinte & 0x7f) === fc)) break;
  }
  const r = recebido.subarray(i);
  if (r.length < 2) return { estado: 'incompleto' };
  const excecao = r[1] === (fc | 0x80);
  const tamanho = excecao ? 5 : pedido.tamanhoResposta;
  if (r.length < tamanho) return { estado: 'incompleto' };
  const quadro = r.subarray(0, tamanho);
  const crc = crc16(quadro.subarray(0, tamanho - 2));
  if (quadro.readUInt16LE(tamanho - 2) !== crc) {
    return { estado: 'erro', erro: new ErroModbus('CRC inválido na resposta') };
  }
  if (excecao) {
    const codigo = quadro[2]!;
    return {
      estado: 'erro',
      erro: new ErroModbus(
        `exceção Modbus ${codigo}: ${EXCECOES[codigo] ?? 'desconhecida'}`,
        codigo,
      ),
    };
  }
  if (fc === FC_LER && quadro[2] !== tamanho - 5) {
    return { estado: 'erro', erro: new ErroModbus('contagem de bytes inesperada') };
  }
  if (fc === FC_GRAVAR && !quadro.subarray(2, 6).equals(pedido.quadro.subarray(2, 6))) {
    return { estado: 'erro', erro: new ErroModbus('eco da gravação não confere') };
  }
  return { estado: 'ok', quadro };
}

/** Registros (palavras de 16 bits) de uma resposta da função 03. */
export function registrosDaResposta(quadro: Buffer): number[] {
  const n = quadro[2]! / 2;
  return Array.from({ length: n }, (_, k) => quadro.readUInt16BE(3 + 2 * k));
}
