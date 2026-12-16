import { afterEach, describe, expect, it } from 'vitest';
import { ClienteS7 } from '../src/s7/cliente.js';
import {
  pedidoConexao,
  pedidoEscrita,
  pedidoLeitura,
  pedidoSetup,
  separarQuadros,
  tsapsPara,
} from '../src/s7/protocolo.js';
import { ServidorS7 } from '../src/s7/servidor.js';

// Quadros capturados do cliente python-snap7 3.8 (connect rack 0 slot 1, db_read(3, 36, 36)).
const SNAP7 = {
  conexao: '0300001611e00000000100c1020100c2020101c0010a',
  setup: '0300001902f08032010000000100080000f0000001000101e0',
  leitura: '0300001f02f080320100000002000e00000401120a10020024000384000120',
};

describe('quadros S7', () => {
  it('são iguais aos do snap7', () => {
    expect(pedidoConexao(tsapsPara(0, 1)).toString('hex')).toBe(SNAP7.conexao);
    expect(pedidoSetup(1).toString('hex')).toBe(SNAP7.setup);
    expect(pedidoLeitura(2, { db: 3, inicio: 36, tamanho: 36 }).toString('hex')).toBe(
      SNAP7.leitura,
    );
  });

  it('escrita leva o tamanho em bits', () => {
    const q = pedidoEscrita(5, 3, 36, Buffer.from([0xaa, 0xbb, 0xcc]));
    // ... item: DB 3, byte 36 (bit 288 = 0x000120); dados: 00 04 0018 aabbcc
    expect(q.toString('hex').endsWith('0003840001200004' + '0018' + 'aabbcc')).toBe(true);
  });

  it('separa quadros TPKT que chegam picados ou juntos', () => {
    const a = pedidoSetup(1);
    const b = pedidoLeitura(2, { db: 3, inicio: 0, tamanho: 4 });
    const fluxo = Buffer.concat([a, b]);
    const r1 = separarQuadros(fluxo.subarray(0, 10));
    expect(r1.quadros).toHaveLength(0);
    const r2 = separarQuadros(Buffer.concat([r1.resto, fluxo.subarray(10)]));
    expect(r2.quadros.map((q) => q.toString('hex'))).toEqual([
      a.toString('hex'),
      b.toString('hex'),
    ]);
    expect(r2.resto).toHaveLength(0);
    expect(() => separarQuadros(Buffer.from([0x45, 0x00, 0x00, 0x10]))).toThrow(/TPKT/);
  });
});

describe('ClienteS7 contra o ServidorS7', () => {
  let servidor: ServidorS7;
  let cliente: ClienteS7;

  async function montar(pduMax = 480, timeoutMs = 300) {
    servidor = new ServidorS7({ pduMax });
    const db = servidor.registrarDb(3, 612);
    for (let i = 0; i < db.length; i++) db[i] = i % 251;
    const porta = await servidor.escutar();
    cliente = new ClienteS7({ host: '127.0.0.1', porta, timeoutMs });
    return db;
  }

  afterEach(async () => {
    await cliente?.fechar();
    await servidor?.fechar();
  });

  it('lê a DB3 inteira em pedidos do tamanho do PDU negociado', async () => {
    await montar(240);
    const d = await cliente.lerDb(3, 0, 612);
    expect(cliente.pdu).toBe(240);
    expect(d.every((b, i) => b === i % 251)).toBe(true);
  });

  it('grava e lê de volta, inclusive tamanho ímpar', async () => {
    const db = await montar();
    await cliente.gravarDb(3, 37, Buffer.from([1, 2, 3]));
    expect([...db.subarray(37, 40)]).toEqual([1, 2, 3]);
    expect([...(await cliente.lerDb(3, 36, 5))]).toEqual([36, 1, 2, 3, 40]);
  });

  it('traduz os códigos de erro do CLP', async () => {
    await montar();
    await expect(cliente.lerDb(3, 600, 20)).rejects.toThrow(/fora da DB/);
    await expect(cliente.lerDb(9, 0, 4)).rejects.toThrow(/inexistente/);
    await expect(cliente.gravarDb(9, 0, Buffer.from([1]))).rejects.toThrow(/inexistente/);
    // um erro de item não derruba a conexão
    expect((await cliente.lerDb(3, 0, 2)).length).toBe(2);
  });

  it('esgota o tempo com o CLP mudo e reconecta quando ele volta', async () => {
    await montar(480, 150);
    await cliente.lerDb(3, 0, 2);
    servidor.mudo = true;
    await expect(cliente.lerDb(3, 0, 2)).rejects.toThrow(/não respondeu/);
    expect(cliente.conectado).toBe(false);
    servidor.mudo = false;
    expect([...(await cliente.lerDb(3, 0, 2))]).toEqual([0, 1]);
  });

  it('reconecta depois que o CLP derruba a conexão', async () => {
    await montar();
    await cliente.lerDb(3, 0, 2);
    servidor.derrubarConexoes();
    await new Promise((r) => setTimeout(r, 20));
    expect([...(await cliente.lerDb(3, 2, 2))]).toEqual([2, 3]);
  });

  it('falha rápido sem CLP na porta', async () => {
    const s = new ServidorS7();
    const porta = await s.escutar();
    await s.fechar();
    cliente = new ClienteS7({ host: '127.0.0.1', porta, timeoutMs: 500 });
    await expect(cliente.lerDb(3, 0, 2)).rejects.toThrow(/conexão com/);
  });

  it('atende pedidos simultâneos um de cada vez', async () => {
    await montar();
    const r = await Promise.all([0, 10, 20, 30].map((i) => cliente.lerDb(3, i, 2)));
    expect(r.map((b) => b[0])).toEqual([0, 10, 20, 30]);
  });
});
