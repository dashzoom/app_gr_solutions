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

describe('float com a palavra alta primeiro (medido no equipamento)', () => {
  it('-12,5 = C1 48 00 00 vai como [C148, 0000]', () => {
    expect(registrosDeFloat(-12.5)).toEqual([0xc148, 0x0000]);
    expect(floatDeRegistros(0xc148, 0x0000)).toBe(-12.5);
  });

  it('ida e volta', () => {
    const [a, b] = registrosDeFloat(1.234);
    expect(floatDeRegistros(a, b)).toBeCloseTo(1.234, 5);
  });

  it('decodifica a resposta real lida do DA-300 (FC03, 22..45)', () => {
    // Quadro capturado na IHM de teste em 2026-12-16 (sem cabeçalho nem CRC).
    const dados =
      '0000000040a000003d4ccccd000000000000000000000000c11a0000' +
      '0000000000000000000000000000000000000000';
    const regs: number[] = [];
    for (let i = 0; i < dados.length; i += 4) regs.push(parseInt(dados.slice(i, i + 4), 16));
    expect(regs).toHaveLength(24);
    const v = decodificarRegistros(regs, 22);
    expect(v.setpoint).toBe(5);
    expect(v.valor_frasco).toBe(0.05);
    expect(v.peso_balanca).toBe(-9.625);
    expect(v.envase_habilitado).toBe(false);
    expect(v.alarme).toBe(0);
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
