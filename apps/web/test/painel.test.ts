import { describe, expect, it } from 'vitest';
import { montarPainel, type EstadoCore, type Entrada } from '../src/painel.js';

const estado = (e: Partial<EstadoCore> = {}): EstadoCore => ({
  fase: 'sem_operador',
  operador: null,
  op: null,
  produto: null,
  embalagem: null,
  valvula: null,
  reserva_offline: false,
  setpoint: null,
  valor_frasco: null,
  peso_balanca: null,
  producao_id: null,
  ultimo_envase: null,
  bloqueios: [],
  mensagem: null,
  ...e,
});

const entrada = (e: Partial<Entrada> = {}): Entrada => ({
  versao: 'v1',
  estacao: { codigo: 'acido', nome: 'Ácido', unidade: 'Unidade 1' },
  estado: estado(),
  status: {},
  hoje: null,
  digitacao: ['op', 'produto', 'embalagem'],
  ...e,
});

const lidos = {
  operador: { codigo: 'C100', descricao: 'Ana' },
  op: { codigo: 'OP1', descricao: 'OP1' },
  produto: { codigo: 'P-ACIDO', descricao: 'Ácido 30%' },
  embalagem: { codigo: 'E-5L', descricao: 'Bombona 5 L' },
};

describe('painel da estação', () => {
  it('sem estado do core: cortina e nada a fazer', () => {
    const p = montarPainel(entrada({ estado: null }));
    expect(p.coreOnline).toBe(false);
    expect(p.fase.texto).toBe('Aguardando o core da estação');
    expect(p.principal).toMatchObject({ acao: 'confirmar', habilitado: false });
    expect(p.leituras.every((l) => !l.digitavel)).toBe(true);
  });

  it('core com status offline (LWT) também vira cortina', () => {
    const p = montarPainel(entrada({ status: { core: { estado: 'offline' } } }));
    expect(p.coreOnline).toBe(false);
  });

  it('sem operador: pede o crachá, e o crachá não é digitável por padrão', () => {
    const p = montarPainel(entrada());
    expect(p.fase.texto).toBe('Leia o crachá');
    expect(p.leituras.find((l) => l.proxima)?.tipo).toBe('operador');
    expect(p.leituras.map((l) => l.digitavel)).toEqual([false, false, false, false]);
    expect(p.sair).toBe(false);
  });

  it('com operador: a próxima é a OP e as outras leituras podem ser digitadas', () => {
    const p = montarPainel(
      entrada({ estado: estado({ fase: 'lendo', operador: lidos.operador }) }),
    );
    expect(p.fase.texto).toBe('Leia a OP');
    expect(p.leituras.find((l) => l.proxima)?.tipo).toBe('op');
    expect(p.leituras.filter((l) => l.digitavel).map((l) => l.tipo)).toEqual([
      'op',
      'produto',
      'embalagem',
    ]);
    expect(p.sair).toBe(true);
  });

  it('mostra a válvula no produto e a reserva local na OP', () => {
    const p = montarPainel(
      entrada({
        estado: estado({
          fase: 'lendo',
          ...lidos,
          embalagem: null,
          reserva_offline: true,
          valvula: { id_global: 3, nome: '101-Y-003' },
        }),
      }),
    );
    expect(p.leituras.find((l) => l.tipo === 'produto')?.extra).toBe('Válvula 101-Y-003');
    expect(p.leituras.find((l) => l.tipo === 'op')?.extra).toMatch(/Reserva local/);
  });

  it('pronto sem bloqueio libera o início; com bloqueio, não', () => {
    const pronto = estado({ fase: 'pronto', ...lidos, setpoint: 5, valor_frasco: 0.05 });
    const p = montarPainel(entrada({ estado: pronto }));
    expect(p.fase).toMatchObject({ texto: 'Pronto para envasar', nivel: 'ok' });
    expect(p.principal).toMatchObject({ acao: 'confirmar', habilitado: true });
    expect(p.peso.setpoint).toBe('5,000 kg');
    expect(p.peso.frasco).toBe('0,050 kg');

    const b = montarPainel(entrada({ estado: { ...pronto, bloqueios: ['conn-clp parado'] } }));
    expect(b.fase).toMatchObject({ texto: 'Bloqueado', nivel: 'erro' });
    expect(b.principal.habilitado).toBe(false);
    expect(b.bloqueios).toEqual(['conn-clp parado']);
  });

  it('durante o envase: só cancelar, sem digitação nem troca de operador', () => {
    const p = montarPainel(
      entrada({ estado: estado({ fase: 'envasando', ...lidos, peso_balanca: 2.5 }) }),
    );
    expect(p.principal).toMatchObject({ acao: 'cancelar', habilitado: true });
    expect(p.leituras.some((l) => l.digitavel || l.proxima)).toBe(false);
    expect(p.sair).toBe(false);
    expect(p.peso.balanca).toBe('2,500 kg');
  });

  it('último envase, fora da tolerância vira aviso; totais do dia', () => {
    const p = montarPainel(
      entrada({
        estado: estado({
          ultimo_envase: { peso_envasado: 5.003, tempo_envase: 6.2, fora_tolerancia: 'alto' },
        }),
        hoje: { envases: 12, kg: 60.04 },
      }),
    );
    expect(p.ultimo).toEqual({ texto: '5,003 kg em 6,2 s (peso alto)', nivel: 'aviso' });
    expect(p.hoje).toEqual({ envases: '12 envases', kg: '60,0 kg' });
  });

  it('equipamentos: sem sinal, parado, sem resposta e ok', () => {
    const p = montarPainel(
      entrada({
        status: {
          balanca: { estado: 'online', equipamento: 'ok' },
          clp: { estado: 'online', equipamento: 'sem_resposta' },
          leitor: { estado: 'offline' },
        },
      }),
    );
    expect(p.equipamentos.map((e) => [e.nome, e.nivel, e.detalhe])).toEqual([
      ['DA-300', 'ok', 'ok'],
      ['CLP', 'erro', 'sem resposta'],
      ['Leitor', 'erro', 'parado'],
      ['Impressora', 'off', 'sem sinal'],
    ]);
  });
});
