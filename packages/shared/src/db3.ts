// DB3 dbInterfaceCentral do CLP (TIA Portal, acesso não otimizado).
// Vetor Central[0..16] de udtCentral, 36 bytes cada: Central[n] = estação n,
// começa no byte 36 × n. A DB tem 612 bytes. Formato S7: big-endian, bit 0 = LSB.
import { da300Zerado, type Da300Valores } from './da300.js';

export const DB3_NUMERO = 3;
export const CENTRAL_TAMANHO = 36;
export const CENTRAL_PRIMEIRA = 1;
export const CENTRAL_ULTIMA = 16;
export const DB3_TAMANHO = CENTRAL_TAMANHO * (CENTRAL_ULTIMA + 1);

/** Bloco Sistema (bytes 32 a 35 da Central). */
export interface Sistema {
  validacao_operador: boolean;
  /** Proposta: OP reservada e produto na válvula. */
  validacao_produto: boolean;
  validacao_embalagem: boolean;
  reserva01: boolean;
  reserva02: boolean;
  reserva03: boolean;
  /** 0 = fechada, 1 = ligada. */
  comando: boolean;
  /** A IHM escreve 1, o CLP zera. */
  lifebit: boolean;
  /** Id global da válvula (a partir de 1; 0 = nenhuma). */
  valvula_ativa: number;
}

export interface Central {
  balanca: Da300Valores;
  sistema: Sistema;
}

/** Byte inicial da Central n dentro da DB3. */
export function offsetCentral(n: number): number {
  if (!Number.isInteger(n) || n < 0 || n > CENTRAL_ULTIMA) {
    throw new RangeError(`Central fora da DB3: ${n}`);
  }
  return n * CENTRAL_TAMANHO;
}

// Offsets dentro da Central (tabela "Interface IHM ↔ CLP" do doc).
const REAL = {
  valor_envasado: 0,
  setpoint: 4,
  valor_frasco: 8,
  peso_balanca: 14,
  contador_envase: 18,
  alarme: 22,
  tempo_envase: 28,
} as const;

const BIT_BALANCA = {
  envase_habilitado: [12, 0],
  fim_envase: [12, 1],
  fim_envase_apos_leitura: [12, 2],
  peso_alto: [26, 0],
  peso_baixo: [26, 1],
} as const;

const BIT_SISTEMA = {
  validacao_operador: 0,
  validacao_produto: 1,
  validacao_embalagem: 2,
  reserva01: 3,
  reserva02: 4,
  reserva03: 5,
  comando: 6,
  lifebit: 7,
} as const;

export const SISTEMA_BYTE_BITS = 32;
export const SISTEMA_BYTE_VALVULA = 34;
export const BIT_LIFEBIT = BIT_SISTEMA.lifebit;

const lerBit = (b: Uint8Array, byte: number, bit: number): boolean =>
  (((b[byte] ?? 0) >> bit) & 1) === 1;

function escreverBit(b: Uint8Array, byte: number, bit: number, v: boolean): void {
  const atual = b[byte] ?? 0;
  b[byte] = v ? atual | (1 << bit) : atual & ~(1 << bit);
}

const casas = (v: number) => Math.round(v * 1000) / 1000;

export function decodificarCentral(bytes: Uint8Array): Central {
  if (bytes.length < CENTRAL_TAMANHO)
    throw new RangeError(`Central precisa de ${CENTRAL_TAMANHO} bytes`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, CENTRAL_TAMANHO);
  const real = (o: number) => dv.getFloat32(o, false);
  const sistemaBits = Object.fromEntries(
    Object.entries(BIT_SISTEMA).map(([k, bit]) => [k, lerBit(bytes, SISTEMA_BYTE_BITS, bit)]),
  ) as Omit<Sistema, 'valvula_ativa'>;
  return {
    balanca: {
      valor_envasado: casas(real(REAL.valor_envasado)),
      setpoint: casas(real(REAL.setpoint)),
      valor_frasco: casas(real(REAL.valor_frasco)),
      envase_habilitado: lerBit(bytes, ...BIT_BALANCA.envase_habilitado),
      fim_envase: lerBit(bytes, ...BIT_BALANCA.fim_envase),
      fim_envase_apos_leitura: lerBit(bytes, ...BIT_BALANCA.fim_envase_apos_leitura),
      peso_balanca: casas(real(REAL.peso_balanca)),
      contador_envase: Math.round(real(REAL.contador_envase)),
      alarme: Math.round(real(REAL.alarme)),
      peso_alto: lerBit(bytes, ...BIT_BALANCA.peso_alto),
      peso_baixo: lerBit(bytes, ...BIT_BALANCA.peso_baixo),
      tempo_envase: casas(real(REAL.tempo_envase)),
    },
    sistema: { ...sistemaBits, valvula_ativa: dv.getInt16(SISTEMA_BYTE_VALVULA, false) },
  };
}

/** Os 36 bytes que a IHM escreve na sua Central, numa só requisição. */
export function codificarCentral(c: Central): Uint8Array {
  const bytes = new Uint8Array(CENTRAL_TAMANHO);
  const dv = new DataView(bytes.buffer);
  for (const [campo, o] of Object.entries(REAL) as [keyof typeof REAL, number][]) {
    dv.setFloat32(o, c.balanca[campo], false);
  }
  for (const [campo, [byte, bit]] of Object.entries(BIT_BALANCA) as [
    keyof typeof BIT_BALANCA,
    readonly [number, number],
  ][]) {
    escreverBit(bytes, byte, bit, c.balanca[campo]);
  }
  for (const [campo, bit] of Object.entries(BIT_SISTEMA) as [keyof typeof BIT_SISTEMA, number][]) {
    escreverBit(bytes, SISTEMA_BYTE_BITS, bit, c.sistema[campo]);
  }
  const valvula = c.sistema.valvula_ativa;
  if (!Number.isInteger(valvula) || valvula < 0 || valvula > 32767) {
    throw new RangeError(`valvula_ativa fora de um Int do S7: ${valvula}`);
  }
  dv.setInt16(SISTEMA_BYTE_VALVULA, valvula, false);
  return bytes;
}

export function sistemaZerado(): Sistema {
  return {
    validacao_operador: false,
    validacao_produto: false,
    validacao_embalagem: false,
    reserva01: false,
    reserva02: false,
    reserva03: false,
    comando: false,
    lifebit: false,
    valvula_ativa: 0,
  };
}

export function centralZerada(): Central {
  return { balanca: da300Zerado(), sistema: sistemaZerado() };
}
