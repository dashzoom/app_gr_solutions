import { describe, expect, it } from 'vitest';
import {
  DA300_BLOCO_ESTADO,
  DA300_REGISTROS,
  codificarRegistros,
  da300Zerado,
  decodificarRegistros,
  floatDeRegistros,
  registrosDeFloat,
} from '../src/da300.js';

describe('float com palavras invertidas', () => {
  it('segue o exemplo do manual: -12,5 = C1 48 00 00 chega como 00 00 C1 48', () => {
    expect(registrosDeFloat(-12.5)).toEqual([0x0000, 0xc148]);
    expect(floatDeRegistros(0x0000, 0xc148)).toBe(-12.5);
  });

  it('ida e volta', () => {
    const [b, a] = registrosDeFloat(1.234);
    expect(floatDeRegistros(b, a)).toBeCloseTo(1.234, 5);
  });
});

describe('bloco de registros', () => {
  const valores = {
    ...da300Zerado(),
    valor_envasado: 1.002,
    setpoint: 1,
    valor_frasco: 0.085,
    envase_habilitado: true,
    fim_envase: true,
    fim_envase_apos_leitura: true,
    peso_balanca: 1.087,
    contador_envase: 42,
    alarme: 0,
    peso_alto: false,
    peso_baixo: true,
    tempo_envase: 7.25,
  };

  it('decodifica o bloco completo do 22', () => {
    expect(decodificarRegistros(codificarRegistros(valores), 22)).toEqual(valores);
  });

  it('o bloco de estado não inclui o valor envasado (lê-lo zera o flag)', () => {
    const completo = codificarRegistros(valores);
    const { inicio, quantidade } = DA300_BLOCO_ESTADO;
    const estado = completo.slice(inicio - 22, inicio - 22 + quantidade);
    const lido = decodificarRegistros(estado, inicio);
    expect(lido.valor_envasado).toBeUndefined();
    expect(lido.fim_envase_apos_leitura).toBe(true);
    expect(lido.tempo_envase).toBe(7.25);
    expect(Object.keys(lido)).toHaveLength(Object.keys(DA300_REGISTROS).length - 1);
  });
});
