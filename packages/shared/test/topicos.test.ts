import { describe, expect, it } from 'vitest';
import {
  lerTopicoEstacao,
  mensagens,
  segmento,
  topicos,
  tempoDoUuidv7,
  uuidv7,
} from '../src/index.js';

const e = { unidade: 'piloto', estacao: 'est-01' };

describe('tópicos', () => {
  it('seguem u/{unidade}/e/{estacao}/{conector}/{tipo}', () => {
    expect(topicos.balancaEnvase(e)).toBe('u/piloto/e/est-01/balanca/envase');
    expect(topicos.status(e, 'clp')).toBe('u/piloto/e/est-01/clp/status');
    expect(topicos.opReserva('piloto')).toBe('u/piloto/op/reserva');
  });

  it('recusam segmento com / ou curinga', () => {
    expect(() => segmento('a/b')).toThrow();
    expect(() => segmento('+')).toThrow();
    expect(() => segmento('Est 1')).toThrow();
  });

  it('são lidos de volta', () => {
    expect(lerTopicoEstacao(topicos.balancaCmdSetpoint(e))).toEqual({
      ...e,
      conector: 'balanca',
      tipo: 'cmd/setpoint',
    });
    expect(lerTopicoEstacao('sync/up/x/y')).toBeNull();
  });
});

describe('mensagens', () => {
  it('validam o envase concluído', () => {
    const ok = mensagens.balancaEnvase.safeParse({
      ts: Date.now(),
      msg_id: uuidv7(),
      peso_envasado: 1.002,
      tempo_envase: 7.2,
      peso_alto: false,
      peso_baixo: false,
    });
    expect(ok.success).toBe(true);
    expect(mensagens.balancaEnvase.safeParse({ ts: Date.now(), msg_id: 'x' }).success).toBe(false);
  });
});

describe('uuidv7', () => {
  it('tem versão 7, variante RFC e o tempo dentro', () => {
    const t = Date.UTC(2027, 0, 4, 12);
    const id = uuidv7(t);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(tempoDoUuidv7(id)).toBe(t);
  });

  it('ordena pelo tempo', () => {
    expect(uuidv7(1000) < uuidv7(2000)).toBe(true);
  });
});
