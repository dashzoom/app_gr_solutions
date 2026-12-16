// Alltronic DA-300 Touch: escravo Modbus RTU em RS-485 (manual rev. 23, maio de 2023).
// 12 valores, cada um em 2 registros, float IEEE-754. Os estados também chegam
// como float (0 ou 1).
//
// Confirmado no equipamento (IHM de teste, 2026-12-16), contra o manual:
// - função 03 (holding registers); a 04 não responde;
// - o endereço 22 do manual é o endereço do protocolo (base 0);
// - palavra ALTA primeiro (ABCD): setpoint 5,0 chegou como 40A0 0000. O exemplo
//   do manual (-12,5 = C1 48 00 00 "chega como 00 00 C1 48") não vale para este
//   firmware;
// - cada resposta vem com 1 byte a mais depois do CRC (ruído do RS-485): o
//   quadro deve ser cortado pelo tamanho esperado;
// - escrita só pela função 16 e com exatamente 2 registros (um float) por vez:
//   com 4 registros ele não responde nem grava; a função 06 não responde;
// - escrita num registro só de leitura é confirmada e ignorada: sempre ler de volta.

/** Valores do DA-300. Pesos em kg, tempo em segundos. */
export interface Da300Valores {
  valor_envasado: number;
  setpoint: number;
  valor_frasco: number;
  envase_habilitado: boolean;
  fim_envase: boolean;
  /** Fica em 1 até o VALOR ENVASADO (registro 22) ser lido. */
  fim_envase_apos_leitura: boolean;
  peso_balanca: number;
  /** Conta só os envases dentro da tolerância: não serve para contar a produção. */
  contador_envase: number;
  /** 0 = sem alarme; 1 a 5, ver DA300_ALARMES. */
  alarme: number;
  peso_alto: boolean;
  peso_baixo: boolean;
  tempo_envase: number;
}

export type Da300Campo = keyof Da300Valores;

/** Endereço (como no manual) do 1º registro de cada valor. */
export const DA300_REGISTROS = {
  valor_envasado: 22,
  setpoint: 24,
  valor_frasco: 26,
  envase_habilitado: 28,
  fim_envase: 30,
  fim_envase_apos_leitura: 32,
  peso_balanca: 34,
  contador_envase: 36,
  alarme: 38,
  peso_alto: 40,
  peso_baixo: 42,
  tempo_envase: 44,
} as const satisfies Record<Da300Campo, number>;

/** Só estes dois aceitam escrita. */
export const DA300_GRAVAVEIS = ['setpoint', 'valor_frasco'] as const;

const BOOLEANOS: ReadonlySet<Da300Campo> = new Set([
  'envase_habilitado',
  'fim_envase',
  'fim_envase_apos_leitura',
  'peso_alto',
  'peso_baixo',
]);

/**
 * Leitura em ciclo: do setpoint ao tempo de envase (24 a 45), sem tocar no 22.
 * Ler o registro 22 zera o FIM ENVASE APÓS LEITURA, então ele só é lido
 * quando esse flag está em 1 (BLOCO_ENVASADO): cada envase gera um único registro.
 */
export const DA300_BLOCO_ESTADO = { inicio: 24, quantidade: 22 } as const;
export const DA300_BLOCO_ENVASADO = { inicio: 22, quantidade: 2 } as const;

export const DA300_ALARMES: Readonly<Record<number, string>> = {
  1: 'Leitura AD acima ou igual a 20 mV',
  2: 'Leitura AD abaixo ou igual a 0 mV',
  3: 'Valor da balança excede a capacidade máxima',
  4: 'Erro de comunicação LPC (erro grave)',
  5: 'Falha de EEPROM (erro grave)',
};

const buf = new DataView(new ArrayBuffer(4));

/** Dois registros, na ordem do DA-300 (palavra alta primeiro) → float. */
export function floatDeRegistros(alto: number, baixo: number): number {
  buf.setUint16(0, alto & 0xffff);
  buf.setUint16(2, baixo & 0xffff);
  return buf.getFloat32(0);
}

/** Float → [palavra alta, palavra baixa], na ordem em que vão para o DA-300. */
export function registrosDeFloat(valor: number): [number, number] {
  buf.setFloat32(0, valor);
  return [buf.getUint16(0), buf.getUint16(2)];
}

/** Arredonda o ruído do float32 (o DA-300 trabalha com até 3 casas). */
function casas(v: number, n = 3): number {
  const f = 10 ** n;
  return Math.round(v * f) / f;
}

/**
 * Decodifica um bloco de registros lido a partir de `inicio`.
 * Devolve só os valores que o bloco cobre por inteiro.
 */
export function decodificarRegistros(
  registros: readonly number[],
  inicio: number,
): Partial<Da300Valores> {
  const saida: Partial<Record<Da300Campo, number | boolean>> = {};
  for (const [campo, endereco] of Object.entries(DA300_REGISTROS) as [Da300Campo, number][]) {
    const i = endereco - inicio;
    const alto = registros[i];
    const baixo = registros[i + 1];
    if (i < 0 || alto === undefined || baixo === undefined) continue;
    const v = floatDeRegistros(alto, baixo);
    if (BOOLEANOS.has(campo)) saida[campo] = v >= 0.5;
    else if (campo === 'alarme' || campo === 'contador_envase') saida[campo] = Math.round(v);
    else saida[campo] = casas(v);
  }
  return saida as Partial<Da300Valores>;
}

/** Codifica todos os valores no bloco completo (22 a 45). Usado pelo simulador. */
export function codificarRegistros(valores: Da300Valores): number[] {
  const regs = new Array<number>(24).fill(0);
  for (const [campo, endereco] of Object.entries(DA300_REGISTROS) as [Da300Campo, number][]) {
    const v = valores[campo];
    const num = typeof v === 'boolean' ? (v ? 1 : 0) : v;
    const [alto, baixo] = registrosDeFloat(num);
    regs[endereco - 22] = alto;
    regs[endereco - 22 + 1] = baixo;
  }
  return regs;
}

export function da300Zerado(): Da300Valores {
  return {
    valor_envasado: 0,
    setpoint: 0,
    valor_frasco: 0,
    envase_habilitado: false,
    fim_envase: false,
    fim_envase_apos_leitura: false,
    peso_balanca: 0,
    contador_envase: 0,
    alarme: 0,
    peso_alto: false,
    peso_baixo: false,
    tempo_envase: 0,
  };
}
