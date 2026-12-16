import { da300Zerado, type Da300Valores, type Sistema } from '@envase/shared';
import { describe, expect, it } from 'vitest';
import { MotorEnvase, type OpcoesMotor } from '../src/motor/motor.js';
import type {
  Cadastro,
  EstadoEstacao,
  NovaProducao,
  Operador,
  OrdemProducao,
  Producoes,
  Produto,
  RespostaReserva,
  ResultadoEnvase,
  Saidas,
  Valvula,
} from '../src/motor/portas.js';

// ---------------------------------------------------------------- dados de teste

const OPERADOR: Operador = {
  id: 'u1',
  codigo: 'C100',
  nome: 'Ana',
  ativo: true,
  pode_operar: true,
};
const SEM_PERMISSAO: Operador = {
  ...OPERADOR,
  id: 'u2',
  codigo: 'C200',
  nome: 'Bia',
  pode_operar: false,
};
const OP: OrdemProducao = { id: 'op1', codigo: 'OP1', status: 'liberada', data_conclusao: null };
const OP2: OrdemProducao = { id: 'op2', codigo: 'OP2', status: 'liberada', data_conclusao: null };
const OP_CONCLUIDA: OrdemProducao = { ...OP, id: 'op3', codigo: 'OP3', data_conclusao: new Date() };
const OP_SUSPENSA: OrdemProducao = { ...OP, id: 'op4', codigo: 'OP4', status: 'suspensa' };
const prod = (id: string, tipo: Produto['tipo'], peso: number | null = null): Produto => ({
  id,
  codigo: id.toUpperCase(),
  descricao: `Item ${id}`,
  tipo,
  peso_nominal: peso,
  ativo: true,
});
const ACIDO = prod('acido', 'produto');
const OUTRO = prod('outro', 'produto');
const SEM_VALVULA = prod('semv', 'produto');
const BOMBONA = prod('bomb5', 'embalagem', 5);
const BOMBONA_20 = prod('bomb20', 'embalagem', 20);
const VALVULA: Valvula = { id: 'v7', id_global: 7, nome: '101-Y-007' };

class CadastroFalso implements Cadastro {
  operadores = [OPERADOR, SEM_PERMISSAO];
  ops = [OP, OP2, OP_CONCLUIDA, OP_SUSPENSA];
  produtos = [ACIDO, OUTRO, SEM_VALVULA, BOMBONA, BOMBONA_20];
  estrutura = new Set(['op1:acido', 'op1:bomb5', 'op1:semv', 'op2:acido', 'op2:bomb20']);
  valvulas = new Map([
    ['acido', VALVULA],
    ['outro', { ...VALVULA, id: 'v8', id_global: 8 }],
  ]);
  reservas = new Map<string, 'minha' | 'outra'>();
  parametros: Record<string, unknown> = { valor_frasco: 0.05 };
  async operador(c: string) {
    return this.operadores.find((u) => u.codigo === c) ?? null;
  }
  async op(c: string) {
    return this.ops.find((o) => o.codigo === c) ?? null;
  }
  async produto(c: string) {
    return this.produtos.find((p) => p.codigo === c) ?? null;
  }
  async naEstrutura(op: string, p: string) {
    return this.estrutura.has(`${op}:${p}`);
  }
  async valvulaComProduto(p: string) {
    return this.valvulas.get(p) ?? null;
  }
  async reservaLocal(op: string) {
    return this.reservas.get(op) ?? null;
  }
  async parametrosEnvase() {
    return this.parametros;
  }
}

class ProducoesFalsas implements Producoes {
  abertas: (NovaProducao & { id: string })[] = [];
  concluidas = new Map<string, ResultadoEnvase>();
  encerradas = new Map<string, string>();
  eventos: { tipo: string; dados: Record<string, unknown> }[] = [];
  async abrir(p: NovaProducao) {
    const id = `0190a000-0000-7000-8000-00000000000${this.abertas.length + 1}`;
    this.abertas.push({ ...p, id });
    return id;
  }
  async concluir(id: string, r: ResultadoEnvase) {
    this.concluidas.set(id, r);
  }
  async encerrar(id: string, status: string) {
    this.encerradas.set(id, status);
  }
  async evento(tipo: string, dados: Record<string, unknown>) {
    this.eventos.push({ tipo, dados });
  }
}

class SaidasFalsas implements Saidas {
  setpoints: [number, number][] = [];
  clps: { sistema: Omit<Sistema, 'lifebit'>; balanca: Da300Valores }[] = [];
  etiquetas: { producaoId: string; dados: Record<string, string | number> }[] = [];
  estados: EstadoEstacao[] = [];
  setpoint(sp: number, fr: number) {
    this.setpoints.push([sp, fr]);
  }
  clp(sistema: Omit<Sistema, 'lifebit'>, balanca: Da300Valores) {
    this.clps.push({ sistema, balanca });
  }
  imprimir(producaoId: string, dados: Record<string, string | number>) {
    this.etiquetas.push({ producaoId, dados });
  }
  estado(e: EstadoEstacao) {
    this.estados.push(e);
  }
  get ultimoClp() {
    return this.clps.at(-1)!.sistema;
  }
}

function montar(opcoes: Partial<OpcoesMotor> = {}) {
  let agora = 1_000_000;
  const cadastro = new CadastroFalso();
  const producoes = new ProducoesFalsas();
  const saidas = new SaidasFalsas();
  let reserva: RespostaReserva = { concedida: true };
  const motor = new MotorEnvase(cadastro, producoes, { pedir: async () => reserva }, saidas, {
    opStatusLiberados: ['liberada'],
    agora: () => agora,
    ...opcoes,
  });
  const { valor_envasado: _, ...zerado } = da300Zerado();
  const balanca = (sp: number, fr: number, extra: Partial<typeof zerado> = {}) =>
    motor.estadoBalanca({
      ...zerado,
      setpoint: sp,
      valor_frasco: fr,
      envase_habilitado: true,
      ...extra,
    });
  const equipamentosOk = async () => {
    await motor.statusBalanca({ estado: 'online', equipamento: 'ok' });
    await motor.statusClp({ estado: 'online', equipamento: 'ok' });
    await balanca(1, 0);
  };
  const lerTudo = async () => {
    await motor.ler({ tipo: 'operador', valor: 'C100' });
    await motor.ler({ tipo: 'op', valor: 'OP1' });
    await motor.ler({ tipo: 'produto', valor: 'ACIDO' });
    await motor.ler({ tipo: 'embalagem', valor: 'BOMB5' });
  };
  /** Até a válvula liberada (fase envasando). */
  const liberar = async () => {
    await equipamentosOk();
    await lerTudo();
    await motor.confirmar();
    await balanca(5, 0.05);
  };
  const envase = { peso_envasado: 5.002, tempo_envase: 6.5, peso_alto: false, peso_baixo: false };
  return {
    motor,
    cadastro,
    producoes,
    saidas,
    balanca,
    equipamentosOk,
    lerTudo,
    liberar,
    envase,
    setReserva: (r: RespostaReserva) => (reserva = r),
    avancar: (ms: number) => (agora += ms),
    get estado() {
      return motor.estado;
    },
  };
}

// ---------------------------------------------------------------- ciclo completo

describe('ciclo de envase', () => {
  it('leituras → validações no CLP → confirma → setpoint → Comando → envase → registro', async () => {
    const m = montar();
    await m.equipamentosOk();
    expect(m.estado.fase).toBe('sem_operador');

    await m.motor.ler({ tipo: 'operador', valor: 'C100' });
    expect(m.saidas.ultimoClp).toMatchObject({
      validacao_operador: true,
      validacao_produto: false,
    });
    await m.motor.ler({ tipo: 'op', valor: 'OP1' });
    await m.motor.ler({ tipo: 'produto', valor: 'ACIDO' });
    expect(m.saidas.ultimoClp).toMatchObject({
      validacao_produto: true,
      valvula_ativa: 7,
      comando: false,
    });
    expect(m.estado.fase).toBe('lendo');
    await m.motor.ler({ tipo: 'embalagem', valor: 'BOMB5' });
    expect(m.estado.fase).toBe('pronto');
    expect(m.saidas.ultimoClp).toEqual({
      validacao_operador: true,
      validacao_produto: true,
      validacao_embalagem: true,
      reserva01: false,
      reserva02: false,
      reserva03: false,
      comando: false,
      valvula_ativa: 7,
    });

    await m.motor.confirmar();
    expect(m.saidas.setpoints).toEqual([[5, 0.05]]);
    expect(m.estado.fase).toBe('preparando');
    expect(m.saidas.ultimoClp.comando).toBe(false);

    // O DA-300 ainda com o frasco antigo (as duas escritas são separadas): espera.
    await m.balanca(5, 0);
    expect(m.estado.fase).toBe('preparando');
    expect(m.producoes.abertas).toHaveLength(0);

    await m.balanca(5, 0.05);
    expect(m.estado.fase).toBe('envasando');
    expect(m.saidas.ultimoClp.comando).toBe(true);
    expect(m.producoes.abertas[0]).toMatchObject({
      ordem_producao_id: 'op1',
      produto_id: 'acido',
      embalagem_id: 'bomb5',
      valvula_id: 'v7',
      operador_id: 'u1',
      peso_alvo: 5,
      peso_frasco: 0.05,
    });

    await m.motor.envaseConcluido(m.envase);
    const id = m.producoes.abertas[0]!.id;
    expect(m.producoes.concluidas.get(id)).toEqual({
      peso_envasado: 5.002,
      tempo_envase: 6.5,
      fora_tolerancia: null,
    });
    expect(m.saidas.ultimoClp.comando).toBe(false);
    expect(m.saidas.clps.at(-1)!.balanca.valor_envasado).toBe(5.002);
    expect(m.saidas.etiquetas[0]).toMatchObject({
      producaoId: id,
      dados: {
        op: 'OP1',
        produto: 'ACIDO',
        embalagem: 'BOMB5',
        peso_envasado: 5.002,
        operador: 'Ana',
      },
    });
    // As leituras continuam: o próximo envase só pede a confirmação.
    expect(m.estado.fase).toBe('pronto');
    expect(m.estado.ultimo_envase).toEqual({
      peso_envasado: 5.002,
      tempo_envase: 6.5,
      fora_tolerancia: null,
    });
  });

  it('com relerAposEnvase, pede a embalagem de novo a cada envase', async () => {
    const m = montar({ relerAposEnvase: ['embalagem'] });
    await m.liberar();
    await m.motor.envaseConcluido(m.envase);
    expect(m.estado.fase).toBe('lendo');
    expect(m.estado.embalagem).toBeNull();
    expect(m.saidas.ultimoClp.validacao_embalagem).toBe(false);
  });

  it('registra o envase fora da tolerância', async () => {
    const m = montar();
    await m.liberar();
    await m.motor.envaseConcluido({ ...m.envase, peso_envasado: 5.2, peso_alto: true });
    expect([...m.producoes.concluidas.values()][0]!.fora_tolerancia).toBe('alto');
    expect(m.estado.mensagem).toMatchObject({ nivel: 'aviso' });
  });

  it('não libera sem os equipamentos respondendo', async () => {
    const m = montar();
    await m.lerTudo();
    await m.motor.confirmar();
    expect(m.estado.fase).toBe('pronto');
    expect(m.saidas.setpoints).toHaveLength(0);
    expect(m.estado.mensagem!.texto).toMatch(/aguardando o DA-300.*aguardando o CLP/);
  });

  it('repete o comando ao CLP mesmo sem mudança', async () => {
    const m = montar();
    await m.equipamentosOk();
    const n = m.saidas.clps.length;
    await m.motor.tick();
    expect(m.saidas.clps.length).toBe(n);
    m.avancar(500);
    await m.motor.tick();
    expect(m.saidas.clps.length).toBe(n + 1);
  });
});

// ---------------------------------------------------------------- leituras e validações

describe('leituras', () => {
  it('exige o crachá antes, e a OP antes de produto e embalagem', async () => {
    const m = montar();
    await m.motor.ler({ tipo: 'op', valor: 'OP1' });
    expect(m.estado.mensagem!.texto).toMatch(/crachá/);
    await m.motor.ler({ tipo: 'operador', valor: 'C100' });
    await m.motor.ler({ tipo: 'produto', valor: 'ACIDO' });
    expect(m.estado.mensagem!.texto).toMatch(/OP primeiro/);
    expect(m.estado.produto).toBeNull();
  });

  it.each([
    ['operador', 'C999', /não cadastrado/],
    ['operador', 'C200', /sem permissão/],
    ['op', 'OP9', /não encontrada/],
    ['op', 'OP3', /já concluída/],
    ['op', 'OP4', /"suspensa", não liberada/],
    ['desconhecido', 'XYZ', /não reconhecido/],
  ] as const)('recusa %s %s', async (tipo, valor, erro) => {
    const m = montar();
    if (tipo !== 'operador') await m.motor.ler({ tipo: 'operador', valor: 'C100' });
    await m.motor.ler({ tipo, valor });
    expect(m.estado.mensagem).toMatchObject({ nivel: 'erro', texto: expect.stringMatching(erro) });
  });

  it.each([
    ['produto', 'OUTRO', /não faz parte da OP/],
    ['produto', 'SEMV', /não está em nenhuma válvula/],
    ['produto', 'BOMB5', /não é de um produto/],
    ['embalagem', 'ACIDO', /não é de uma embalagem/],
    ['embalagem', 'BOMB20', /não é a embalagem da OP/],
  ] as const)('recusa %s %s', async (tipo, valor, erro) => {
    const m = montar();
    await m.motor.ler({ tipo: 'operador', valor: 'C100' });
    await m.motor.ler({ tipo: 'op', valor: 'OP1' });
    await m.motor.ler({ tipo, valor });
    expect(m.estado.mensagem).toMatchObject({ nivel: 'erro', texto: expect.stringMatching(erro) });
    expect(m.estado.produto).toBeNull();
    expect(m.estado.embalagem).toBeNull();
  });

  it('leitura recusada não desfaz o que já valia', async () => {
    const m = montar();
    await m.lerTudo();
    await m.motor.ler({ tipo: 'operador', valor: 'C200' });
    expect(m.estado.operador!.codigo).toBe('C100');
    expect(m.estado.fase).toBe('pronto');
  });

  it('trocar de OP pede produto e embalagem de novo', async () => {
    const m = montar();
    await m.lerTudo();
    await m.motor.ler({ tipo: 'op', valor: 'OP2' });
    expect(m.estado).toMatchObject({
      op: { codigo: 'OP2' },
      produto: null,
      embalagem: null,
      valvula: null,
    });
    expect(m.saidas.ultimoClp).toMatchObject({ validacao_produto: false, valvula_ativa: 0 });
  });

  it('ignora leituras durante o envase', async () => {
    const m = montar();
    await m.liberar();
    await m.motor.ler({ tipo: 'op', valor: 'OP2' });
    expect(m.estado.op!.codigo).toBe('OP1');
    expect(m.estado.mensagem!.texto).toMatch(/ignorada/);
  });
});

describe('reserva da OP', () => {
  it('recusada pela unidade', async () => {
    const m = montar();
    m.setReserva({ concedida: false, motivo: 'reservada na estação Alcalinos' });
    await m.motor.ler({ tipo: 'operador', valor: 'C100' });
    await m.motor.ler({ tipo: 'op', valor: 'OP1' });
    expect(m.estado.op).toBeNull();
    expect(m.estado.mensagem!.texto).toBe('OP OP1: reservada na estação Alcalinos');
  });

  it('sem resposta da unidade: só OP já reservada para esta estação', async () => {
    const m = montar();
    m.setReserva('sem_resposta');
    await m.motor.ler({ tipo: 'operador', valor: 'C100' });
    await m.motor.ler({ tipo: 'op', valor: 'OP1' });
    expect(m.estado.op).toBeNull();
    expect(m.estado.mensagem!.texto).toMatch(/Sem comunicação com a unidade/);
    m.cadastro.reservas.set('op1', 'minha');
    await m.motor.ler({ tipo: 'op', valor: 'OP1' });
    expect(m.estado).toMatchObject({ op: { codigo: 'OP1' }, reserva_offline: true });
  });
});

// ---------------------------------------------------------------- falhas

describe('falhas e cancelamento', () => {
  it('o DA-300 não confirma o setpoint: volta e registra', async () => {
    const m = montar();
    await m.equipamentosOk();
    await m.lerTudo();
    await m.motor.confirmar();
    m.avancar(5001);
    await m.motor.tick();
    expect(m.estado.fase).toBe('pronto');
    expect(m.producoes.eventos[0]!.tipo).toBe('preparo_sem_confirmacao');
    expect(m.saidas.ultimoClp.comando).toBe(false);
  });

  it('embalagem sem peso nominal não inicia', async () => {
    const m = montar();
    m.cadastro.produtos = m.cadastro.produtos.map((p) =>
      p.id === 'bomb5' ? { ...p, peso_nominal: null } : p,
    );
    await m.equipamentosOk();
    await m.lerTudo();
    await m.motor.confirmar();
    expect(m.estado.fase).toBe('pronto');
    expect(m.estado.mensagem!.texto).toMatch(/sem peso nominal/);
  });

  it('alarme do DA-300 durante o envase: falha e Comando = 0', async () => {
    const m = montar();
    await m.liberar();
    await m.balanca(5, 0.05, { alarme: 2 });
    const id = m.producoes.abertas[0]!.id;
    expect(m.producoes.encerradas.get(id)).toBe('falha');
    expect(m.saidas.ultimoClp.comando).toBe(false);
    expect(m.estado.bloqueios).toContain('DA-300 em alarme 2');
    await m.motor.confirmar();
    expect(m.saidas.setpoints).toHaveLength(1); // bloqueado até o alarme sair
  });

  it('CLP sem resposta durante o envase: falha', async () => {
    const m = montar();
    await m.liberar();
    await m.motor.statusClp({ estado: 'online', equipamento: 'sem_resposta', erro: 'timeout' });
    expect([...m.producoes.encerradas.values()]).toEqual(['falha']);
    expect(m.estado.bloqueios).toContain('CLP sem resposta (timeout)');
  });

  it('LifeBit parado durante o envase: falha', async () => {
    const m = montar();
    await m.liberar();
    await m.motor.estadoClp({ conectado: false });
    expect([...m.producoes.encerradas.values()]).toEqual(['falha']);
  });

  it('cancelar durante o envase', async () => {
    const m = montar();
    await m.liberar();
    await m.motor.cancelar();
    expect([...m.producoes.encerradas.values()]).toEqual(['cancelado']);
    expect(m.estado.fase).toBe('pronto');
    expect(m.saidas.ultimoClp.comando).toBe(false);
  });

  it('envase sem conclusão no tempo limite vira falha', async () => {
    const m = montar({ envaseTimeoutMs: 60_000 });
    await m.liberar();
    m.avancar(60_001);
    await m.motor.tick();
    expect([...m.producoes.encerradas.values()]).toEqual(['falha']);
  });

  it('envase que o sistema não liberou vira evento', async () => {
    const m = montar();
    await m.equipamentosOk();
    await m.motor.envaseConcluido(m.envase);
    expect(m.producoes.eventos[0]).toMatchObject({ tipo: 'envase_fora_do_ciclo' });
  });

  it('não deixa sair no meio do envase', async () => {
    const m = montar();
    await m.liberar();
    await m.motor.sair();
    expect(m.estado.operador).not.toBeNull();
    await m.motor.cancelar();
    await m.motor.sair();
    expect(m.estado.fase).toBe('sem_operador');
    expect(m.saidas.ultimoClp.validacao_operador).toBe(false);
  });
});
