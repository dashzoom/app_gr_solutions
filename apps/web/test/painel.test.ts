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
  granel: null,
  cancelar_op_supervisor: true,
  cancelar_envase_supervisor: true,
  clp_comando: {
    comando: false,
    valvula_ativa: 0,
    validacao_operador: false,
    validacao_produto: false,
    validacao_embalagem: false,
  },
  embalagem: null,
  embalagem_confirmada: false,
  opcoes_produto: [],
  valvula: null,
  reserva_offline: false,
  setpoint: null,
  valor_frasco: null,
  peso_balanca: null,
  envases_na_op: 0,
  kg_na_op: 0,
  op_plano: null,
  op_completa: false,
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
  registros: [],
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
    expect(p.fase.texto).toBe('Confirme o produto acabado');
    expect(p.leituras.find((l) => l.proxima)?.tipo).toBe('produto');
    expect(p.principal).toMatchObject({ acao: 'encerrar_op', estilo: 'perigo' });
    expect(p.principal?.confirmar).toBe('Encerrar a OP OP1? 0 envases nesta OP.');
    expect(p.op).toMatchObject({ codigo: 'OP1', contagem: '0', completa: false });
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
    expect(p.op).toMatchObject({ codigo: 'OP1', contagem: '12', kg: '0,000 kg', pct: null });
    expect(p.hoje).toEqual({ envases: '1 envase', kg: '60,0 kg' });
  });

  const plano = {
    envases_previstos: 4,
    kg_previsto: 200,
    quantidade: 200,
    data_prevista: '2026-12-20T03:00:00.000Z',
    lote: 'L-01',
  };
  const registro = (n: number, peso: number, fora: 'alto' | null = null) => ({
    id: `0000000${n}-0000-7000-8000-000000000000`,
    inicio: `2026-12-16T1${n}:00:00.000Z`,
    peso_envasado: peso,
    tempo_envase: 6,
    fora_tolerancia: fora,
  });

  it('OP com plano do ERP: contagem 2/4, kg, progresso e os envases registrados', () => {
    const p = montarPainel(
      entrada({
        estado: estado({
          fase: 'liberado',
          ...tudoConfirmado,
          envases_na_op: 2,
          kg_na_op: 99.804,
          op_plano: plano,
        }),
        registros: [registro(2, 50.004, 'alto'), registro(1, 49.8)],
      }),
    );
    expect(p.op).toEqual({
      codigo: 'OP1',
      descricao: 'Ácido 30% 5 L',
      manual: false,
      lote: 'L-01',
      data: '20/12',
      contagem: '2/4',
      kg: '99,804 / 200 kg',
      pct: 50,
      completa: false,
      cancelarComSupervisor: true,
    });
    expect(p.registros.map((r) => [r.n, r.peso, r.nivel])).toEqual([
      [2, '50,004 kg', 'aviso'],
      [1, '49,800 kg', 'ok'],
    ]);
    expect(p.registros[0]?.tempo).toBe('6,0 s');
  });

  it('OP completa: fase pede a conclusão e o botão vira Concluir OP', () => {
    const p = montarPainel(
      entrada({
        estado: estado({
          fase: 'pronto',
          ...tudoConfirmado,
          envases_na_op: 4,
          kg_na_op: 199.903,
          op_plano: plano,
          op_completa: true,
        }),
      }),
    );
    expect(p.fase).toMatchObject({ texto: 'OP completa: conclua a OP', nivel: 'ok' });
    expect(p.op).toMatchObject({ contagem: '4/4', pct: 100, completa: true });
    expect(p.principal).toEqual({
      acao: 'concluir_op',
      texto: 'Concluir OP',
      estilo: 'primario',
      confirmar: 'Concluir a OP OP1? 4/4 envases, 199,903 kg. Ela sai da lista de OPs.',
    });
    // Sem completar, segue Encerrar OP (vermelho).
    const n = montarPainel(
      entrada({ estado: estado({ fase: 'pronto', ...tudoConfirmado, op_plano: plano }) }),
    );
    expect(n.principal).toMatchObject({ acao: 'encerrar_op', estilo: 'perigo' });
  });

  it('sem OP, nenhum registro aparece; gerenciamento vem da configuração', () => {
    const p = montarPainel(
      entrada({ registros: [registro(1, 5)], gerenciamento: 'http://unidade/gerenciar' }),
    );
    expect(p.op).toBeNull();
    expect(p.registros).toEqual([]);
    expect(p.gerenciamento).toBe('http://unidade/gerenciar');
    expect(montarPainel(entrada()).gerenciamento).toBeNull();
    expect(montarPainel(entrada({ agente: 'http://127.0.0.1:4006' })).agente).toBe(
      'http://127.0.0.1:4006',
    );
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

  it('comando da válvula: o que o core manda ao CLP', () => {
    const cmd = {
      comando: false,
      valvula_ativa: 0,
      validacao_operador: true,
      validacao_produto: false,
      validacao_embalagem: false,
    };
    const clpOk = { clp: { estado: 'online', equipamento: 'ok' } } as const;
    const v = (e: Partial<EstadoCore>, status: Entrada['status'] = clpOk) =>
      montarPainel(entrada({ estado: estado(e), status })).valvula;

    expect(montarPainel(entrada({ estado: null })).valvula).toMatchObject({
      abrir: false,
      texto: 'Sem comando',
      nivel: 'off',
    });
    expect(v({ clp_comando: cmd })).toEqual({
      abrir: false,
      texto: 'Fechada',
      detalhe: 'Sem válvula · Comando 0',
      nivel: 'off',
      validacoes: [
        { nome: 'Operador', ok: true },
        { nome: 'Produto', ok: false },
        { nome: 'Embalagem', ok: false },
      ],
    });
    const comValvula = { ...cmd, valvula_ativa: 3, validacao_produto: true };
    expect(v({ ...tudoConfirmado, clp_comando: comValvula })).toMatchObject({
      abrir: false,
      detalhe: 'Válvula 101-Y-003 · Comando 0',
      nivel: 'info',
    });
    const abrindo = { ...comValvula, comando: true, validacao_embalagem: true };
    expect(v({ ...tudoConfirmado, fase: 'liberado', clp_comando: abrindo })).toMatchObject({
      abrir: true,
      texto: 'Mandando abrir',
      detalhe: 'Válvula 101-Y-003 · Comando 1',
      nivel: 'ok',
    });
    const semClp = { clp: { estado: 'online', equipamento: 'sem_resposta' } } as const;
    expect(v({ ...tudoConfirmado, clp_comando: abrindo }, semClp)).toMatchObject({
      detalhe: 'Válvula 101-Y-003 · Comando 1 · CLP sem resposta',
      nivel: 'erro',
    });
  });

  it('Central da estação na barra: aguardando, sem CLP no cadastro e configurada', () => {
    expect(montarPainel(entrada()).central).toEqual({
      texto: 'Central —',
      detalhe: null,
      nivel: 'off',
    });
    expect(montarPainel(entrada({ clp: null })).central).toMatchObject({
      texto: 'Sem Central',
      nivel: 'aviso',
    });
    expect(
      montarPainel(entrada({ clp: { endereco: '192.168.10.1', db: 3, central: 2 } })).central,
    ).toEqual({ texto: 'Central 2', detalhe: 'CLP 192.168.10.1 · DB3', nivel: 'info' });
  });

  it('limpar leituras: só com algo lido; a confirmação avisa da OP', () => {
    expect(
      montarPainel(entrada({ estado: estado({ operador: lidos.operador }) })).limpar,
    ).toBeNull();
    expect(montarPainel(entrada({ estado: null })).limpar).toBeNull();
    const comOp = montarPainel(entrada({ estado: estado({ ...tudoConfirmado }) }));
    expect(comOp.limpar?.confirmar).toBe(
      'Limpar as leituras? A OP OP1 sai da estação; o operador continua.',
    );
    const recusa = montarPainel(
      entrada({
        estado: estado({
          operador: lidos.operador,
          erros: [{ campo: 'op', valor: 'X', motivo: 'não existe' }],
        }),
      }),
    );
    expect(recusa.limpar?.confirmar).toBe('Limpar as leituras? O operador continua identificado.');
  });

  it('cancelar envase com ou sem supervisor, conforme o parâmetro', () => {
    expect(montarPainel(entrada()).cancelarEnvaseComSupervisor).toBe(true);
    const p = montarPainel(entrada({ estado: estado({ cancelar_envase_supervisor: false }) }));
    expect(p.cancelarEnvaseComSupervisor).toBe(false);
  });
});
