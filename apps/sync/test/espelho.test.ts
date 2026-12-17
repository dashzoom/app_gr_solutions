import { silencioso } from '@envase/conector';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ClienteEspelho, Espelho } from '../src/espelho.js';

class ClienteFalso implements ClienteEspelho {
  assinados = new Set<string>();
  publicados: { topico: string; m: Record<string, unknown> }[] = [];
  private fn: ((t: string, p: Buffer) => void) | null = null;
  subscribe(t: string) {
    this.assinados.add(t);
  }
  unsubscribe(t: string) {
    this.assinados.delete(t);
  }
  publish(topico: string, payload: string) {
    this.publicados.push({ topico, m: JSON.parse(payload) as Record<string, unknown> });
  }
  on(_e: 'message', fn: (t: string, p: Buffer) => void) {
    this.fn = fn;
  }
  chega(topico: string, payload: unknown) {
    this.fn?.(topico, Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload)));
  }
}

const PEDIDO = 'u/u1/e/acido/monitor/pedido';
const SAIDA = 'u/u1/e/acido/monitor/espelho';

describe('espelho do tráfego da estação', () => {
  afterEach(() => vi.useRealTimers());

  it('só copia enquanto há pedido, mascarado, sem o que já sobe pela bridge', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const c = new ClienteFalso();
    const e = new Espelho(c, { unidade: 'u1', estacao: 'acido' }, silencioso);
    e.iniciar();
    expect([...c.assinados]).toEqual([PEDIDO]);

    c.chega('u/u1/e/acido/balanca/estado', { peso: 1 });
    expect(c.publicados).toEqual([]); // sem pedido, nada

    c.chega(PEDIDO, { ate: Date.now() + 60_000 });
    expect(c.assinados.has('#')).toBe(true);
    c.chega('u/u1/e/acido/balanca/estado', { peso: 2, pin: '1234' });
    c.chega('u/u1/e/acido/core/status', { estado: 'online' }); // já sobe pela bridge
    c.chega('sync/up/no1', {});
    c.chega(SAIDA, { topico: 'x' }); // o próprio espelho
    c.chega('u/u1/e/acido/leitor/leitura', 'C100');
    expect(c.publicados.map((p) => p.topico)).toEqual([SAIDA, SAIDA]);
    expect(c.publicados[0]!.m).toMatchObject({
      topico: 'u/u1/e/acido/balanca/estado',
      dados: { peso: 2, pin: '•••' },
    });
    expect(c.publicados[1]!.m).toMatchObject({ dados: 'C100' });

    vi.advanceTimersByTime(60_200); // venceu: desliga sozinho
    expect(c.assinados.has('#')).toBe(false);
    c.chega('u/u1/e/acido/balanca/estado', { peso: 3 });
    expect(c.publicados).toHaveLength(2);
  });

  it('limita a vazão, avisa o que descartou e para com ate no passado', () => {
    vi.useFakeTimers({ now: 5_000_000 });
    const c = new ClienteFalso();
    const e = new Espelho(c, { unidade: 'u1', estacao: 'acido' }, silencioso);
    e.iniciar();
    c.chega(PEDIDO, { ate: Date.now() + 3_600_000 }); // limitado a 10 min
    for (let i = 0; i < 40; i++) c.chega('u/u1/e/acido/clp/estado', { i });
    expect(c.publicados).toHaveLength(25);
    vi.advanceTimersByTime(1000);
    c.chega('u/u1/e/acido/clp/estado', { i: 99 });
    expect(c.publicados[25]!.m).toMatchObject({ aviso: '15 mensagem(ns) não espelhada(s)' });
    vi.advanceTimersByTime(10 * 60_000);
    expect(c.assinados.has('#')).toBe(false);

    c.chega(PEDIDO, { ate: Date.now() + 60_000 });
    expect(c.assinados.has('#')).toBe(true);
    c.chega(PEDIDO, { ate: 0 });
    expect(c.assinados.has('#')).toBe(false);
    e.parar();
  });
});
