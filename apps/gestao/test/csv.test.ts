import { describe, expect, it } from 'vitest';
import { csv, dataCsv, lerCsv, numeroCsv } from '../src/csv.js';

describe('CSV', () => {
  it('lê o que gera: ; aspas, quebra de linha e BOM', () => {
    const t = csv(
      ['op', 'observacao'],
      [
        ['OP1', 'a; "b"\nc'],
        ['OP2', null],
      ],
    );
    expect(lerCsv(t)).toEqual([
      { op: 'OP1', observacao: 'a; "b"\nc' },
      { op: 'OP2', observacao: '' },
    ]);
  });

  it('aceita vírgula como separador, cabeçalho com espaços e linhas vazias', () => {
    expect(lerCsv('Estacao , OP\r\nacido,OP1\r\n\r\n,OP2\r\n')).toEqual([
      { estacao: 'acido', op: 'OP1' },
      { estacao: '', op: 'OP2' },
    ]);
    expect(lerCsv('')).toEqual([]);
  });

  it('números e datas do Excel em português', () => {
    expect(numeroCsv('1.234,5')).toBe(1234.5);
    expect(numeroCsv('12.5')).toBe(12.5);
    expect(numeroCsv('3')).toBe(3);
    expect(numeroCsv('x')).toBeNull();
    expect(numeroCsv('')).toBeNull();
    expect(dataCsv('20/12/2026 08:30')).toEqual(new Date(2026, 11, 20, 8, 30));
    expect(dataCsv('20/12/2026, 08:30:00')).toEqual(new Date(2026, 11, 20, 8, 30));
    expect(dataCsv('2026-12-20T08:30')).toEqual(new Date(2026, 11, 20, 8, 30));
    expect(dataCsv('2026-12-20')).toEqual(new Date(2026, 11, 20));
    expect(dataCsv('')).toBeNull();
    expect(dataCsv('31/02/2026')).toBeUndefined();
    expect(dataCsv('amanhã')).toBeUndefined();
  });
});
