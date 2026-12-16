import { BarramentoMemoria } from '@envase/conector';
import { mensagens } from '@envase/shared';
import { describe, expect, it } from 'vitest';
import { ConectorLeitor } from '../src/conector.js';
import { Linhas, type Eventos } from '../src/fonte.js';
import { DecodificadorTeclado, TAMANHO_EVENTO } from '../src/teclado.js';

// Teclas como o kernel entrega: input_event de 24 bytes.
const evento = (tipo: number, codigo: number, valor: number) => {
  const b = Buffer.alloc(TAMANHO_EVENTO);
  b.writeUInt16LE(tipo, 16);
  b.writeUInt16LE(codigo, 18);
  b.writeInt32LE(valor, 20);
  return b;
};
const tecla = (codigo: number, shift = false) =>
  Buffer.concat([
    ...(shift ? [evento(1, 42, 1)] : []),
    evento(4, 4, codigo), // MSC_SCAN que o teclado manda antes
    evento(1, codigo, 1),
    evento(0, 0, 0),
    evento(1, codigo, 0),
    ...(shift ? [evento(1, 42, 0)] : []),
  ]);

describe('decodificador do teclado', () => {
  it('monta o código com maiúsculas, números, hífen e Enter', () => {
    const d = new DecodificadorTeclado();
    // "OP-12a" Enter
    const bytes = Buffer.concat([
      tecla(24, true),
      tecla(25, true),
      tecla(12),
      tecla(2),
      tecla(3),
      tecla(30),
      tecla(28),
    ]);
    expect(d.bytes(bytes)).toEqual(['OP-12a']);
  });

  it('aceita bytes partidos no meio de um evento e duas leituras seguidas', () => {
    const d = new DecodificadorTeclado();
    const bytes = Buffer.concat([tecla(46, true), tecla(2), tecla(28), tecla(3), tecla(96)]);
    const lidas = [...d.bytes(bytes.subarray(0, 37)), ...d.bytes(bytes.subarray(37))];
    expect(lidas).toEqual(['C1', '2']);
  });

  it('Enter sem nada antes não vira leitura', () => {
    expect(new DecodificadorTeclado().bytes(tecla(28))).toEqual([]);
  });
});

describe('linhas da serial', () => {
  it('CR, LF e CRLF, com pedaços', () => {
    const l = new Linhas();
    expect(l.bytes(Buffer.from('C10'))).toEqual([]);
    expect(l.bytes(Buffer.from('0\r\nOP1\rE-5L\n'))).toEqual(['C100', 'OP1', 'E-5L']);
  });
});

describe('conector do leitor', () => {
  const estacao = { unidade: 'u1', estacao: 'acido' };

  function montar(falhar = false) {
    const mqtt = new BarramentoMemoria();
    let eventos: Eventos | null = null;
    let agora = 1000;
    const c = new ConectorLeitor(
      async (ev) => {
        if (falhar) throw new Error('sem leitor');
        eventos = ev;
        return { fechar: async () => {} };
      },
      mqtt,
      { estacao, versao: '0.1.0', reabrirMs: 10_000, agora: () => agora },
    );
    return {
      mqtt,
      c,
      ler: (codigo: string) => eventos?.aoLer(codigo),
      cair: () => eventos?.aoFechar(new Error('desplugado')),
      avancar: (ms: number) => (agora += ms),
    };
  }
  const status = (mqtt: BarramentoMemoria) =>
    mqtt.em('/leitor/status').map((p) => mensagens.status.parse(p.payload).equipamento);

  it('publica cada código com tipo desconhecido e ignora a repetição imediata', async () => {
    const t = montar();
    await t.c.iniciar();
    t.ler('C100');
    t.ler('C100');
    t.avancar(1500);
    t.ler('C100');
    t.ler('OP1');
    await new Promise((r) => setImmediate(r));
    const lidas = t.mqtt.em('/leitor/leitura').map((p) => mensagens.leitorLeitura.parse(p.payload));
    expect(lidas.map((l) => [l.valor, l.tipo, l.origem])).toEqual([
      ['C100', 'desconhecido', 'leitor'],
      ['C100', 'desconhecido', 'leitor'],
      ['OP1', 'desconhecido', 'leitor'],
    ]);
    expect(status(t.mqtt)).toEqual(['ok']);
    await t.c.parar();
  });

  it('leitor ausente ou desplugado: sem_resposta', async () => {
    const sem = montar(true);
    await sem.c.iniciar();
    expect(status(sem.mqtt)).toEqual(['sem_resposta']);
    await sem.c.parar();

    const t = montar();
    await t.c.iniciar();
    t.cair();
    await new Promise((r) => setImmediate(r));
    expect(status(t.mqtt)).toEqual(['ok', 'sem_resposta']);
    await t.c.parar();
  });
});
