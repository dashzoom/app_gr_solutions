// Leitor USB no modo teclado: o Linux entrega eventos de tecla (input_event, evdev).
// Aqui viram texto: teclado americano (o padrão dos leitores), Shift para maiúsculas e
// símbolos, Enter (ou Tab) fecha a leitura.

/** struct input_event em 64 bits: timeval (16 bytes), type, code (u16) e value (s32). */
export const TAMANHO_EVENTO = 24;
const EV_KEY = 1;
const SOLTA = 0;
const APERTA = 1;

const SHIFT = new Set([42, 54]);
const FIM = new Set([28, 96, 15]); // Enter, Enter do teclado numérico, Tab

// código → [sem shift, com shift]
const TECLAS: Record<number, [string, string]> = {
  2: ['1', '!'],
  3: ['2', '@'],
  4: ['3', '#'],
  5: ['4', '$'],
  6: ['5', '%'],
  7: ['6', '^'],
  8: ['7', '&'],
  9: ['8', '*'],
  10: ['9', '('],
  11: ['0', ')'],
  12: ['-', '_'],
  13: ['=', '+'],
  26: ['[', '{'],
  27: [']', '}'],
  39: [';', ':'],
  40: ["'", '"'],
  41: ['`', '~'],
  43: ['\\', '|'],
  51: [',', '<'],
  52: ['.', '>'],
  53: ['/', '?'],
  57: [' ', ' '],
  // teclado numérico
  55: ['*', '*'],
  71: ['7', '7'],
  72: ['8', '8'],
  73: ['9', '9'],
  74: ['-', '-'],
  75: ['4', '4'],
  76: ['5', '5'],
  77: ['6', '6'],
  78: ['+', '+'],
  79: ['1', '1'],
  80: ['2', '2'],
  81: ['3', '3'],
  82: ['0', '0'],
  83: ['.', '.'],
  98: ['/', '/'],
};
const LETRAS = 'qwertyuiop'.split('').map((l, i) => [16 + i, l] as const);
LETRAS.push(...'asdfghjkl'.split('').map((l, i) => [30 + i, l] as const));
LETRAS.push(...'zxcvbnm'.split('').map((l, i) => [44 + i, l] as const));
for (const [codigo, l] of LETRAS) TECLAS[codigo] = [l, l.toUpperCase()];

export class DecodificadorTeclado {
  private shift = 0;
  private texto = '';
  private resto = Buffer.alloc(0);

  /** Recebe bytes do dispositivo (podem vir partidos) e devolve as leituras completas. */
  bytes(b: Buffer): string[] {
    const dados = this.resto.length ? Buffer.concat([this.resto, b]) : b;
    const lidas: string[] = [];
    let i = 0;
    for (; i + TAMANHO_EVENTO <= dados.length; i += TAMANHO_EVENTO) {
      const tipo = dados.readUInt16LE(i + 16);
      const codigo = dados.readUInt16LE(i + 18);
      const valor = dados.readInt32LE(i + 20);
      const lida = this.tecla(tipo, codigo, valor);
      if (lida !== null) lidas.push(lida);
    }
    this.resto = Buffer.from(dados.subarray(i));
    return lidas;
  }

  /** Um evento; devolve a leitura quando ela fecha. */
  tecla(tipo: number, codigo: number, valor: number): string | null {
    if (tipo !== EV_KEY) return null;
    if (SHIFT.has(codigo)) {
      if (valor === APERTA) this.shift++;
      else if (valor === SOLTA) this.shift = Math.max(0, this.shift - 1);
      return null;
    }
    if (valor !== APERTA) return null; // solta ou repetição
    if (FIM.has(codigo)) {
      const lida = this.texto.trim();
      this.texto = '';
      return lida || null;
    }
    const t = TECLAS[codigo];
    if (t) this.texto += t[this.shift > 0 ? 1 : 0];
    return null;
  }
}
