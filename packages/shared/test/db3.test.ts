import { describe, expect, it } from 'vitest';
import {
  CENTRAL_TAMANHO,
  DB3_TAMANHO,
  centralZerada,
  codificarCentral,
  decodificarCentral,
  offsetCentral,
} from '../src/db3.js';

describe('DB3 dbInterfaceCentral', () => {
  it('tem 612 bytes e Central[n] começa em 36 × n', () => {
    expect(DB3_TAMANHO).toBe(612);
    expect(offsetCentral(1)).toBe(36);
    expect(offsetCentral(16)).toBe(576);
    expect(() => offsetCentral(17)).toThrow();
  });

  it('põe cada campo no byte do TIA Portal', () => {
    const c = centralZerada();
    c.balanca.setpoint = 1; // Real em 4
    c.balanca.fim_envase = true; // 12.1
    c.balanca.peso_baixo = true; // 26.1
    c.sistema.comando = true; // 32.6
    c.sistema.lifebit = true; // 32.7
    c.sistema.valvula_ativa = 5; // Int em 34
    const b = codificarCentral(c);
    expect(b).toHaveLength(CENTRAL_TAMANHO);
    expect([...b.slice(4, 8)]).toEqual([0x3f, 0x80, 0x00, 0x00]); // 1.0 big-endian
    expect(b[12]).toBe(0b0000_0010);
    expect(b[26]).toBe(0b0000_0010);
    expect(b[32]).toBe(0b1100_0000);
    expect([b[34], b[35]]).toEqual([0, 5]);
  });

  it('ida e volta', () => {
    const c = centralZerada();
    c.balanca = {
      ...c.balanca,
      valor_envasado: 0.998,
      peso_balanca: 1.083,
      contador_envase: 12,
      alarme: 3,
      tempo_envase: 6.5,
      envase_habilitado: true,
    };
    c.sistema = {
      ...c.sistema,
      validacao_operador: true,
      validacao_embalagem: true,
      valvula_ativa: 16,
    };
    expect(decodificarCentral(codificarCentral(c))).toEqual(c);
  });

  it('recusa válvula fora de um Int', () => {
    const c = centralZerada();
    c.sistema.valvula_ativa = 40000;
    expect(() => codificarCentral(c)).toThrow();
  });
});
