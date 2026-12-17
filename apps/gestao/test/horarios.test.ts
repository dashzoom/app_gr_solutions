import { describe, expect, it } from 'vitest';
import { type Turno, duracao, quadro, rotuloDias, validarTurnos } from '../src/horarios.js';

const t = (nome: string, inicio: string, fim: string, dias: number[]): Turno => ({
  nome,
  inicio,
  fim,
  dias,
  cor: null,
});

describe('grade de horários', () => {
  it('turnos que encostam passam; os que se sobrepõem são recusados com o dia e o horário', () => {
    expect(
      validarTurnos([
        t('A', '06:00', '14:00', [1, 2, 3, 4, 5]),
        t('B', '14:00', '22:00', [1, 2, 3, 4, 5]),
        t('C', '22:00', '06:00', [1, 2, 3, 4, 5]),
      ]),
    ).toBeNull();
    expect(
      validarTurnos([t('1º', '06:00', '14:00', [3]), t('Manutenção', '13:00', '15:00', [3])]),
    ).toBe('Os turnos 1º e Manutenção se sobrepõem na quarta entre 13:00 e 14:00.');
    // o da noite de segunda invade a terça
    expect(
      validarTurnos([t('Noite', '22:00', '06:00', [1]), t('Cedo', '05:00', '08:00', [2])]),
    ).toBe('Os turnos Noite e Cedo se sobrepõem na terça entre 05:00 e 06:00.');
    // o da noite de sábado volta ao domingo
    expect(validarTurnos([t('Sáb', '23:00', '02:00', [6]), t('Dom', '01:00', '03:00', [0])])).toBe(
      'Os turnos Sáb e Dom se sobrepõem no domingo entre 01:00 e 02:00.',
    );
  });

  it('recusa turno sem nome, sem dia, com hora inválida ou início igual ao fim', () => {
    expect(validarTurnos([])).toBe('Cadastre ao menos um turno.');
    expect(validarTurnos([t(' ', '06:00', '14:00', [1])])).toBe('Todo turno precisa de nome.');
    expect(validarTurnos([t('A', '6:00', '14:00', [1])])).toMatch(/formato 00:00/);
    expect(validarTurnos([t('A', '06:00', '06:00', [1])])).toMatch(/iguais/);
    expect(validarTurnos([t('A', '06:00', '14:00', [])])).toMatch(/ao menos um dia/);
  });

  it('duração, rótulo dos dias e quadro com o turno da noite dividido', () => {
    expect(duracao({ inicio: '22:00', fim: '06:00' })).toBe(480);
    expect(rotuloDias([1, 2, 3, 4, 5])).toBe('Seg a Sex');
    expect(rotuloDias([0, 1, 2, 3, 4, 5, 6])).toBe('Todos os dias');
    expect(rotuloDias([1, 3, 5])).toBe('Seg, Qua e Sex');
    expect(rotuloDias([6, 0])).toBe('Sáb e Dom');
    const q = quadro([t('C', '22:00', '06:00', [0])]);
    // domingo (última coluna) das 22h às 24h e segunda (primeira) das 0h às 6h
    expect(q[6]!.blocos).toMatchObject([{ topo: (22 / 24) * 100, altura: (2 / 24) * 100 }]);
    expect(q[0]!.blocos).toMatchObject([{ topo: 0, altura: 25 }]);
  });
});
