import { describe, expect, it } from 'vitest';
import { montarPainel, type EstadoCore, type Entrada } from '../src/painel.js';

const estado = (e: Partial<EstadoCore> = {}): EstadoCore => ({
  fase: 'sem_operador',
  identificacao: 'por_op',
  operador: null,
  op: null,
  op_manual: false,
  op_pendente: null,
  produto: null,
  produto_confirmado: false,
  embalagem: null,
  embalagem_confirmada: false,
  opcoes_produto: [],
  valvula: null,
  reserva_offline: false,
  setpoint: null,
  valor_frasco: null,
  peso_balanca: null,
  envases_na_op: 0,
  ultimo_envase: null,
  preparo_falhou: false,
  bloqueios: [],
  selecionado: null,
  erros: [],
  entradas: {
    operador: ['leitor', 'pin'],
    op: ['leitor', 'digitado', 'lista'],
    produto: ['leitor', 'digitado', 'lista'],
    embalagem: ['leitor', 'digitado', 'lista'],
  },
  mensagem: null,
  ...e,
});

const entrada = (e: Partial<Entrada> = {}): Entrada => ({
  versao: 'v1',
  estacao: { codigo: 'acido', nome: 'Ácido', unidade: 'Unidade 1' },
  estado: estado(),
  status: {},
  hoje: null,
  ...e,
});

const lidos = {
  operador: { codigo: 'C100', descricao: 'Ana' },
  op: { codigo: 'OP1', descricao: 'Ácido 30% 5 L' },
  produto: { codigo: 'P-ACIDO', descricao: 'Ácido 30%' },
  embalagem: { codigo: 'E-5L', descricao: 'Bombona 5 L' },
};
const tudoConfirmado = {
  ...lidos,
  produto_confirmado: true,
  embalagem_confirmada: true,
  valvula: { id_global: 3, nome: '101-Y-003' },
};
const situacoes = (p: ReturnType<typeof montarPainel>) =>
  Object.fromEntries(p.leituras.map((l) => [l.tipo, l.situacao]));

describe('painel da estação', () => {
  it('sem estado do core: cortina e nada a fazer', () => {
    const p = montarPainel(entrada({ estado: null }));
    expect(p.coreOnline).toBe(false);
    expect(p.fase.texto).toBe('Aguardando o core da estação');
    expect(p.principal).toBeNull();
    expect(p.leituras.every((l) => !l.toque)).toBe(true);
  });

  it('core com status offline (LWT) também vira cortina', () => {
    expect(montarPainel(entrada({ status: { core: { estado: 'offline' } } })).coreOnline).toBe(
      false,
    );
  });

  it('sem operador: só o campo do operador aceita toque (crachá ou PIN)', () => {
    const p = montarPainel(entrada());
    expect(p.fase.texto).toBe('Identifique o operador');
    expect(p.leituras.find((l) => l.proxima)?.tipo).toBe('operador');
    expect(p.leituras.map((l) => l.toque)).toEqual([true, false, false, false]);
    expect(p.leituras[0]!.modos).toEqual({
      leitor: true,
      digitado: false,
      lista: false,
      pin: true,
    });
    expect(p.sair).toBe(false);
  });

  it('campo selecionado e leitura recusada (fundo vermelho)', () => {
    const p = montarPainel(
      entrada({
        estado: estado({
          fase: 'lendo',
          operador: lidos.operador,
          selecionado: 'embalagem',
          erros: [{ campo: 'op', valor: 'OP9', motivo: 'OP OP9 já concluída' }],
          entradas: {
            operador: ['leitor'],
            op: ['lista'],
            produto: ['leitor'],
            embalagem: ['leitor', 'digitado'],
          },
        }),
      }),
    );
    expect(situacoes(p)).toEqual({
      operador: 'ok',
      op: 'erro',
      produto: 'vazio',
      embalagem: 'aguardando',
    });
    const [, op, , emb] = p.leituras;
    expect(op).toMatchObject({ erro: { valor: 'OP9', motivo: 'OP OP9 já concluída' } });
    expect(op!.modos).toMatchObject({ leitor: false, lista: true });
    expect(emb).toMatchObject({ selecionado: true, proxima: false, toque: true });
    expect(p.fase.texto).toBe('Informe a embalagem');
    expect(p.entradas?.op).toEqual(['lista']);
  });

  it('OP da integração: produto e embalagem a confirmar', () => {
    const p = montarPainel(
      entrada({ estado: estado({ fase: 'lendo', ...lidos, envases_na_op: 0 }) }),
    );
    expect(situacoes(p)).toEqual({
      operador: 'ok',
      op: 'ok',
      produto: 'confirmar',
      embalagem: 'confirmar',
    });
    expect(p.fase.texto).toBe('Confirme o produto');
    expect(p.leituras.find((l) => l.proxima)?.tipo).toBe('produto');
    expect(p.principal).toMatchObject({ acao: 'encerrar_op', estilo: 'perigo' });
    expect(p.principal?.confirmar).toBe('Encerrar a OP OP1? 0 envases nesta OP.');
    expect(p.nestaOp).toBe('0 envases');
  });

  it('produto para escolher na lista', () => {
    const opcoes = [{ codigo: 'P-ACIDO', descricao: 'Ácido 30%', valvula: '101-Y-003' }];
    const p = montarPainel(
      entrada({
        estado: estado({
          fase: 'lendo',
          operador: lidos.operador,
          op: lidos.op,
          opcoes_produto: opcoes,
        }),
      }),
    );
    expect(p.fase.texto).toBe('Escolha o produto');
    expect(p.leituras.find((l) => l.tipo === 'produto')).toMatchObject({
      situacao: 'escolher',
      toque: true,
    });
  });

  it('OP manual: pergunta pendente e depois a marca na OP', () => {
    const pendente = montarPainel(
      entrada({ estado: estado({ fase: 'lendo', operador: lidos.operador, op_pendente: 'X-1' }) }),
    );
    expect(pendente.opPendente).toBe('X-1');
    expect(pendente.fase).toMatchObject({ texto: 'OP X-1 fora da integração', nivel: 'aviso' });
    const manual = montarPainel(
      entrada({ estado: estado({ fase: 'lendo', ...lidos, op_manual: true }) }),
    );
    expect(manual.leituras.find((l) => l.tipo === 'op')?.extra).toBe(
      'OP manual (fora da integração)',
    );
  });

  it('liberado: tudo confirmado, válvula no produto, contadores e último envase', () => {
    const p = montarPainel(
      entrada({
        estado: estado({
          fase: 'liberado',
          ...tudoConfirmado,
          setpoint: 5,
          valor_frasco: 0.05,
          peso_balanca: 2.5,
          envases_na_op: 12,
          ultimo_envase: {
            id: '01a27f89-25cf-7d29-927e-baa5149ee73c',
            peso_envasado: 5.003,
            tempo_envase: 6.2,
            fora_tolerancia: 'alto',
          },
        }),
        hoje: { envases: 1, kg: 60.04 },
      }),
    );
    expect(p.fase).toMatchObject({ texto: 'Liberado: envase no DA-300', nivel: 'ok' });
    expect(Object.values(situacoes(p))).toEqual(['ok', 'ok', 'ok', 'ok']);
    expect(p.leituras.find((l) => l.tipo === 'produto')?.extra).toBe('Válvula 101-Y-003');
    expect(p.peso).toEqual({ balanca: '2,500 kg', setpoint: '5,000 kg', frasco: '0,050 kg' });
    expect(p.ultimo).toEqual({
      texto: '5,003 kg em 6,2 s (peso alto)',
      nivel: 'aviso',
      id: '01a27f89-25cf-7d29-927e-baa5149ee73c',
    });
    expect(p.nestaOp).toBe('12 envases');
    expect(p.hoje).toEqual({ envases: '1 envase', kg: '60,0 kg' });
  });

  it('bloqueado e preparo sem confirmação', () => {
    const b = montarPainel(
      entrada({
        estado: estado({ fase: 'pronto', ...tudoConfirmado, bloqueios: ['conn-clp parado'] }),
      }),
    );
    expect(b.fase).toMatchObject({ texto: 'Bloqueado', nivel: 'erro' });
    expect(b.principal?.acao).toBe('encerrar_op');
    const f = montarPainel(
      entrada({ estado: estado({ fase: 'pronto', ...tudoConfirmado, preparo_falhou: true }) }),
    );
    expect(f.fase.texto).toBe('O DA-300 não confirmou o setpoint');
    expect(f.principal).toMatchObject({ acao: 'liberar', estilo: 'primario', confirmar: null });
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
