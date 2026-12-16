import { describe, expect, it } from 'vitest';
import {
  analisarResposta,
  crc16,
  pedidoGravacao,
  pedidoLeitura,
  registrosDaResposta,
} from '../src/rtu.js';

const hex = (s: string) => Buffer.from(s, 'hex');

describe('quadros RTU (capturados no DA-300 em 2026-12-16)', () => {
  it('monta a leitura 22..45 igual à enviada ao equipamento', () => {
    expect(pedidoLeitura(1, 22, 24).quadro.toString('hex')).toBe('010300160018a404');
  });

  it('monta a gravação do setpoint 5,5 igual à enviada ao equipamento', () => {
    expect(pedidoGravacao(1, 24, [0x40b0, 0x0000]).quadro.toString('hex')).toBe(
      '0110001800020440b00000e722',
    );
  });

  it('crc16 Modbus', () => {
    expect(crc16(hex('010304c11a0000'))).toBe(0x08e6);
  });

  it('corta a resposta pelo tamanho e ignora o byte extra', () => {
    const p = pedidoLeitura(1, 34, 2);
    const a = analisarResposta(p, hex('010304c11a0000e60833'));
    expect(a.estado).toBe('ok');
    if (a.estado === 'ok') expect(registrosDaResposta(a.quadro)).toEqual([0xc11a, 0x0000]);
  });

  it('pula lixo antes do quadro', () => {
    const a = analisarResposta(pedidoLeitura(1, 34, 2), hex('00010304c11a0000e608'));
    expect(a.estado).toBe('ok');
  });

  it('incompleto enquanto não chega tudo', () => {
    expect(analisarResposta(pedidoLeitura(1, 34, 2), hex('010304c11a')).estado).toBe('incompleto');
  });

  it('acusa CRC errado', () => {
    const a = analisarResposta(pedidoLeitura(1, 34, 2), hex('010304c11a0000e609'));
    expect(a.estado === 'erro' && a.erro.message).toMatch(/CRC/);
  });

  it('confere o eco da gravação', () => {
    const p = pedidoGravacao(1, 24, [0x40b0, 0]);
    expect(analisarResposta(p, hex('011000180002c1cf')).estado).toBe('ok');
  });

  it('traduz exceção Modbus', () => {
    const corpo = hex('018302');
    const crc = crc16(corpo);
    const a = analisarResposta(
      pedidoLeitura(1, 0, 1),
      Buffer.concat([corpo, Buffer.from([crc & 0xff, crc >> 8])]),
    );
    expect(a.estado === 'erro' && a.erro.message).toMatch(/endereço inválido/);
  });
});
