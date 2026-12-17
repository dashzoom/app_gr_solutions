import { da300Zerado, hashSenha, type Da300Valores, type Sistema } from '@envase/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { MotorEnvase, type OpcoesMotor } from '../src/motor/motor.js';
import { PARAMETROS_PADRAO, type Parametros } from '../src/motor/parametros.js';
import type {
  Auditoria,
  Cadastro,
  EstadoEstacao,
  ItemEstrutura,
  NovoEnvase,
  Operador,
  OrdemProducao,
  Producoes,
  Produto,
  ProdutoNaValvula,
  RespostaReserva,
  Saidas,
  Valvula,
} from '../src/motor/portas.js';

// ---------------------------------------------------------------- dados de teste

const ANA: Operador = { id: 'u1', codigo: 'C100', nome: 'Ana', ativo: true, pode_operar: true };
const BIA: Operador = { ...ANA, id: 'u2', codigo: 'C200', nome: 'Bia' };
const SEM_PERMISSAO: Operador = {
  ...ANA,
  id: 'u3',
  codigo: 'C300',
  nome: 'Caio',
  pode_operar: false,
};
const op = (id: string, codigo: string, extra: Partial<OrdemProducao> = {}): OrdemProducao => ({
  id,
  codigo,
  status: 'liberada',
  data_conclusao: null,
  descricao: `Final ${codigo}`,
  produto_final_id: `final-${id}`,
  quantidade: 10,
  data_prevista: new Date('2026-12-20T00:00:00Z'),
  lote_codigo: `L-${codigo}`,
  ...extra,
});
const OP1 = op('op1', 'OP1');
const OP2 = op('op2', 'OP2');
const OP_DOIS = op('op5', 'OP5'); // dois produtos da estrutura nas válvulas daqui
const OP_FORA = op('op6', 'OP6'); // produto que não está em nenhuma válvula daqui
const OP_CONCLUIDA = op('op3', 'OP3', { data_conclusao: new Date() });
const OP_SUSPENSA = op('op4', 'OP4', { status: 'suspensa' });
const prod = (id: string, tipo: Produto['tipo'], peso: number | null = null): Produto => ({
  id,
  codigo: id.toUpperCase(),
  descricao: `Item ${id}`,
  tipo,
  peso_nominal: peso,
  ativo: true,
});
const ACIDO = prod('acido', 'granel');
const OUTRO = prod('outro', 'granel');
const SEM_VALVULA = prod('semv', 'granel');
const BOMBONA = prod('bomb5', 'embalagem', 5);
const BOMBONA_20 = prod('bomb20', 'embalagem', 20);
const SEM_PESO = prod('sempeso', 'embalagem');
/** Item da estrutura com a quantidade planejada. */
const q = (p: Produto, quantidade: number): ItemEstrutura => ({ ...p, quantidade });
const V7: Valvula = { id: 'v7', id_global: 7, nome: '101-Y-007' };
const V8: Valvula = { id: 'v8', id_global: 8, nome: '101-Y-008' };

// PIN 1001 / senha 1234 é a Ana.
let SENHA_ANA = '';
beforeAll(async () => {
  SENHA_ANA = await hashSenha('1234');
});

class CadastroFalso implements Cadastro {
  operadores = [ANA, BIA, SEM_PERMISSAO];
  ops = [OP1, OP2, OP_DOIS, OP_FORA, OP_CONCLUIDA, OP_SUSPENSA];
  produtos = [ACIDO, OUTRO, SEM_VALVULA, BOMBONA, BOMBONA_20, SEM_PESO];
  // OP1: 20 kg de ácido em 4 bombonas de 5 kg.
  estruturas = new Map<string, ItemEstrutura[]>([
    ['op1', [q(ACIDO, 20), q(BOMBONA, 4)]],
    ['op2', [q(ACIDO, 200), q(BOMBONA_20, 10)]],
    ['op5', [q(ACIDO, 10), q(OUTRO, 10), q(BOMBONA, 4)]],
    ['op6', [q(SEM_VALVULA, 10), q(BOMBONA, 2)]],
  ]);
  feitos = new Map<string, { envases: number; kg: number }>();
  naEstacao: ProdutoNaValvula[] = [
    { produto: ACIDO, valvula: V7 },
    { produto: OUTRO, valvula: V8 },
  ];
  reservas = new Map<string, 'minha' | 'outra'>();
  envase: Record<string, unknown> = { valor_frasco: 0.05 };
  params: Partial<Parametros> = {};
  embalagens: Produto[] = [];
  acabados: string[] = [];
  async acabadosDaEstacao() {
    return this.acabados;
  }
  programadas = new Map<string, string>();
  async programadaParaOutra(opId: string) {
    return this.programadas.get(opId) ?? null;
  }
  async operador(c: string) {
    return this.operadores.find((u) => u.codigo === c) ?? null;
  }
  // PIN 1003 é o Caio (supervisor, sem envase.operar), com a mesma senha 1234.
  async operadorPorPin(pin: string) {
    if (pin === '1001') return { ...ANA, senha_hash: SENHA_ANA };
    if (pin === '1003') return { ...SEM_PERMISSAO, senha_hash: SENHA_ANA };
    return null;
  }
  permissoes = new Map<string, string[]>([['u3', ['envase.cancelar']]]);
  async temPermissao(usuarioId: string, permissao: string) {
    return (this.permissoes.get(usuarioId) ?? []).includes(permissao);
  }
  async embalagensDaEstacao() {
    return this.embalagens;
  }
  async op(c: string) {
    return this.ops.find((o) => o.codigo === c) ?? null;
  }
  async produto(c: string) {
    return this.produtos.find((p) => p.codigo === c) ?? null;
  }
  async estrutura(opId: string) {
    return this.estruturas.get(opId) ?? [];
  }
  async envasesDaOp(codigo: string) {
    return this.feitos.get(codigo) ?? { envases: 0, kg: 0 };
  }
  async valvulaComProduto(p: string) {
    return this.naEstacao.find((pv) => pv.produto.id === p)?.valvula ?? null;
  }
  async produtosDaEstacao() {
    return this.naEstacao;
  }
  async reservaLocal(opId: string) {
    return this.reservas.get(opId) ?? null;
  }
  async parametrosEnvase() {
    return this.envase;
  }
  async parametros() {
    return { ...PARAMETROS_PADRAO, ...this.params };
  }
}

class ProducoesFalsas implements Producoes {
  registradas: (NovoEnvase & { id: string })[] = [];
  eventos: { tipo: string; dados: Record<string, unknown> }[] = [];
  async registrar(e: NovoEnvase) {
    const id = `0190a000-0000-7000-8000-00000000000${this.registradas.length + 1}`;
    this.registradas.push({ ...e, id });
    return id;
  }
  async evento(tipo: string, dados: Record<string, unknown>) {
    this.eventos.push({ tipo, dados });
  }
  concluidas: string[] = [];
  async concluirOp(opId: string) {
    this.concluidas.push(opId);
  }
  auditorias: Auditoria[] = [];
  async auditar(a: Auditoria) {
    this.auditorias.push(a);
  }
  canceladas: string[] = [];
  async cancelar(id: string) {
    const e = this.registradas.find((r) => r.id === id);
    if (!e || this.canceladas.includes(id)) return null;
    this.canceladas.push(id);
    return { op_codigo: e.op_codigo, peso_envasado: e.peso_envasado };
  }
  get acoes() {
    return this.auditorias.map((a) => a.acao);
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
  /** Validações operador/produto/embalagem e Comando, como "1101". */
  get bits() {
    const s = this.ultimoClp;
    return [s.validacao_operador, s.validacao_produto, s.validacao_embalagem, s.comando]
      .map(Number)
      .join('');
  }
}

function montar(params: Partial<Parametros> = {}, opcoes: Partial<OpcoesMotor> = {}) {
  let agora = 1_000_000;
  const cadastro = new CadastroFalso();
  // Os filtros de repique ficam desligados nos testes que não são deles.
  cadastro.params = { 'envase.intervalo_minimo_s': 0, 'envase.peso_rearme': 0, ...params };
  const producoes = new ProducoesFalsas();
  const saidas = new SaidasFalsas();
  let reserva: RespostaReserva = { concedida: true };
  const pedidos: string[] = [];
  const motor = new MotorEnvase(
    cadastro,
    producoes,
    {
      pedir: async (id) => {
        pedidos.push(id);
        return reserva;
      },
    },
    saidas,
    { opStatusLiberados: ['liberada'], agora: () => agora, ...opcoes },
  );
  const { valor_envasado: _, ...zerado } = da300Zerado();
  /** O DA-300 mostrando setpoint e frasco. */
  const balanca = (sp: number, fr: number, extra: Partial<typeof zerado> = {}) =>
    motor.estadoBalanca({ ...zerado, setpoint: sp, valor_frasco: fr, ...extra });
  const equipamentosOk = async () => {
    await motor.statusBalanca({ estado: 'online', equipamento: 'ok' });
    await motor.statusClp({ estado: 'online', equipamento: 'ok' });
    await balanca(1, 0);
  };
  const ler = (tipo: 'operador' | 'op' | 'produto' | 'embalagem' | 'desconhecido', valor: string) =>
    motor.ler({ tipo, valor });
  /** Crachá, OP1 e as confirmações de produto e embalagem. */
  const lerTudo = async () => {
    await ler('operador', 'C100');
    await ler('op', 'OP1');
    await ler('produto', 'ACIDO');
    await ler('embalagem', 'BOMB5');
  };
  /** Até a estação liberada (Comando = 1). */
  const liberar = async () => {
    await equipamentosOk();
    await lerTudo();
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
    ler,
    lerTudo,
    liberar,
    envase,
    pedidos,
    setReserva: (r: RespostaReserva) => (reserva = r),
    avancar: (ms: number) => (agora += ms),
    get estado() {
      return motor.estado;
    },
  };
}

// ---------------------------------------------------------------- filtros de repique

describe('filtros de repique do envase', () => {
  it('intervalo mínimo: o mesmo sinal 0,4 s depois é ignorado e vira evento', async () => {
    const t = montar({ 'envase.intervalo_minimo_s': 2 });
    await t.liberar();
    await t.motor.envaseConcluido(t.envase);
    t.avancar(400);
    await t.motor.envaseConcluido(t.envase);
    expect(t.producoes.registradas).toHaveLength(1);
    expect(t.producoes.eventos.at(-1)).toMatchObject({
      tipo: 'envase_ignorado',
      dados: { peso_envasado: 5.002, motivo: '0,4 s depois do anterior (mínimo 2 s)' },
    });
    expect(t.estado.mensagem).toMatchObject({ nivel: 'aviso' });
    t.avancar(2000);
    await t.motor.envaseConcluido(t.envase);
    expect(t.producoes.registradas).toHaveLength(2);
  });

  it('rearme: o próximo só conta depois de a balança descer abaixo do frasco', async () => {
    const t = montar({ 'envase.peso_rearme': null });
    await t.liberar();
    await t.motor.envaseConcluido(t.envase);
    // A bombona cheia continua na balança.
    await t.balanca(5, 0.05, { peso_balanca: 5.002 });
    await t.motor.envaseConcluido(t.envase);
    expect(t.producoes.registradas).toHaveLength(1);
    expect(t.producoes.eventos.at(-1)?.dados.motivo).toBe(
      'a balança não desceu abaixo de 0,05 kg desde o anterior',
    );
    // Saiu a cheia (peso abaixo de 0,05 kg), entrou a vazia: o próximo conta.
    await t.balanca(5, 0.05, { peso_balanca: 0.01 });
    await t.balanca(5, 0.05, { peso_balanca: 0.3 });
    await t.motor.envaseConcluido(t.envase);
    expect(t.producoes.registradas).toHaveLength(2);
  });

  it('peso de rearme do parâmetro vence o frasco; 0 desliga', async () => {
    const t = montar({ 'envase.peso_rearme': 0.5 });
    await t.liberar();
    await t.motor.envaseConcluido(t.envase);
    await t.balanca(5, 0.05, { peso_balanca: 0.4 });
    await t.motor.envaseConcluido(t.envase);
    expect(t.producoes.registradas).toHaveLength(2);

    const d = montar({ 'envase.peso_rearme': 0 });
    await d.liberar();
    await d.motor.envaseConcluido(d.envase);
    await d.motor.envaseConcluido(d.envase);
    expect(d.producoes.registradas).toHaveLength(2);
  });
});

// ---------------------------------------------------------------- ciclo completo

describe('ciclo de envase', () => {
  it('OP da integração: estrutura preenche, operador confirma, libera e registra cada envase', async () => {
    const t = montar();
    await t.equipamentosOk();
    expect(t.estado.fase).toBe('sem_operador');

    await t.ler('operador', 'C100');
    expect(t.saidas.bits).toBe('1000');
    await t.ler('op', 'OP1');
    // Produto e embalagem vêm da estrutura, ainda sem confirmação.
    expect(t.estado).toMatchObject({
      fase: 'lendo',
      op: { codigo: 'OP1', descricao: 'Final OP1' },
      produto: { codigo: 'ACIDO' },
      produto_confirmado: false,
      embalagem: { codigo: 'BOMB5' },
      embalagem_confirmada: false,
    });
    expect(t.saidas.bits).toBe('1000');
    expect(t.saidas.ultimoClp.valvula_ativa).toBe(0);

    await t.ler('produto', 'ACIDO');
    expect(t.saidas.bits).toBe('1100');
    expect(t.saidas.ultimoClp.valvula_ativa).toBe(7);

    // Com a embalagem, o setpoint vai sozinho ao DA-300; o Comando espera ele mostrar.
    await t.ler('embalagem', 'BOMB5');
    expect(t.saidas.setpoints).toEqual([[5, 0.05]]);
    expect(t.estado.fase).toBe('preparando');
    expect(t.saidas.bits).toBe('1110');
    await t.balanca(5, 0.05);
    expect(t.estado.fase).toBe('liberado');
    expect(t.saidas.bits).toBe('1111');

    // O operador envasa no DA-300 quantas vezes quiser; cada envase é registrado.
    await t.motor.envaseConcluido(t.envase);
    await t.motor.envaseConcluido({ ...t.envase, peso_envasado: 4.998 });
    expect(t.producoes.registradas).toHaveLength(2);
    expect(t.producoes.registradas[0]).toMatchObject({
      ordem_producao_id: 'op1',
      op_codigo: 'OP1',
      op_manual: false,
      produto_id: 'acido',
      embalagem_id: 'bomb5',
      valvula_id: 'v7',
      operador_id: 'u1',
      peso_alvo: 5,
      peso_frasco: 0.05,
      peso_envasado: 5.002,
      fora_tolerancia: null,
      consumos: [
        { produto_id: 'acido', quantidade: 5.002, unidade_medida: 'kg' },
        { produto_id: 'bomb5', quantidade: 1, unidade_medida: 'un' },
      ],
    });
    // Etiqueta com o UUID da produção.
    const [et] = t.saidas.etiquetas;
    expect(et!.producaoId).toBe(t.producoes.registradas[0]!.id);
    expect(et!.dados).toMatchObject({
      producao_id: et!.producaoId,
      op: 'OP1',
      peso_envasado: 5.002,
    });
    expect(t.estado).toMatchObject({
      fase: 'liberado',
      envases_na_op: 2,
      ultimo_envase: { id: t.producoes.registradas[1]!.id, peso_envasado: 4.998 },
    });
    expect(t.saidas.bits).toBe('1111');
  });

  it('sem confirmação nos parâmetros, a OP já libera', async () => {
    const t = montar({ 'op.confirmar_produto': false, 'op.confirmar_embalagem': false });
    await t.equipamentosOk();
    await t.ler('operador', 'C100');
    await t.ler('op', 'OP1');
    expect(t.estado.fase).toBe('preparando');
    await t.balanca(5, 0.05);
    expect(t.saidas.bits).toBe('1111');
  });

  it('envase.reler: pede a embalagem de novo depois de cada envase', async () => {
    const t = montar({ 'envase.reler': ['embalagem'] });
    await t.liberar();
    await t.motor.envaseConcluido(t.envase);
    expect(t.estado).toMatchObject({ fase: 'lendo', embalagem_confirmada: false });
    expect(t.saidas.bits).toBe('1100');
    await t.ler('embalagem', 'BOMB5');
    // O DA-300 já mostra o setpoint: libera na hora.
    expect(t.estado.fase).toBe('liberado');
  });

  it('registra o envase fora da tolerância', async () => {
    const t = montar();
    await t.liberar();
    await t.motor.envaseConcluido({ ...t.envase, peso_alto: true });
    expect(t.producoes.registradas[0]!.fora_tolerancia).toBe('alto');
    expect(t.estado.mensagem).toMatchObject({ nivel: 'aviso' });
  });

  it('não prepara sem os equipamentos respondendo', async () => {
    const t = montar();
    await t.lerTudo();
    expect(t.estado.fase).toBe('pronto');
    expect(t.estado.bloqueios).toEqual(['aguardando o DA-300', 'aguardando o CLP']);
    expect(t.saidas.setpoints).toEqual([]);
    await t.equipamentosOk();
    expect(t.estado.fase).toBe('preparando');
  });

  it('repete o comando ao CLP mesmo sem mudança', async () => {
    const t = montar();
    await t.equipamentosOk();
    const antes = t.saidas.clps.length;
    await t.motor.tick();
    expect(t.saidas.clps.length).toBe(antes);
    t.avancar(500);
    await t.motor.tick();
    expect(t.saidas.clps.length).toBe(antes + 1);
  });
});

// ---------------------------------------------------------------- leituras

describe('leituras', () => {
  it('exige o operador antes; depois, OP, produto e embalagem em qualquer ordem', async () => {
    const t = montar();
    await t.equipamentosOk();
    await t.ler('op', 'OP1');
    expect(t.estado.mensagem?.texto).toBe('Identifique o operador primeiro');
    await t.ler('operador', 'C300');
    expect(t.estado.mensagem?.texto).toMatch(/sem permissão/);
    expect(t.estado.erros).toEqual([
      { campo: 'operador', valor: 'C300', motivo: 'Caio: sem permissão para operar nesta estação' },
    ]);
    await t.ler('operador', 'C100');
    expect(t.estado.erros).toEqual([]);
    await t.ler('embalagem', 'BOMB5');
    await t.ler('produto', 'ACIDO');
    expect(t.estado).toMatchObject({ produto_confirmado: true, embalagem_confirmada: true });
    expect(t.saidas.setpoints).toEqual([]); // sem OP não prepara
    await t.ler('op', 'OP1');
    expect(t.estado).toMatchObject({
      fase: 'preparando',
      produto_confirmado: true,
      embalagem_confirmada: true,
    });
  });

  it('o que foi lido antes da OP e não é dela fica marcado como erro', async () => {
    const t = montar();
    await t.ler('operador', 'C100');
    await t.ler('produto', 'OUTRO');
    await t.ler('embalagem', 'BOMB20');
    await t.ler('op', 'OP1');
    // OP1: só o ácido está na estrutura; a bombona de 5 L entra no lugar, a confirmar.
    expect(t.estado).toMatchObject({
      produto: { codigo: 'ACIDO' },
      produto_confirmado: false,
      embalagem: { codigo: 'BOMB5' },
      embalagem_confirmada: false,
    });
    expect(t.estado.erros).toEqual([
      { campo: 'produto', valor: 'OUTRO', motivo: 'Não faz parte da OP OP1' },
      { campo: 'embalagem', valor: 'BOMB20', motivo: 'Não é a embalagem da OP OP1' },
    ]);
    await t.ler('produto', 'ACIDO');
    expect(t.estado.erros.map((e) => e.campo)).toEqual(['embalagem']);
  });

  it('campo selecionado: a leitura vai para ele, e não reconhecida fica vermelha nele', async () => {
    const t = montar();
    await t.motor.selecionar('op');
    expect(t.estado.mensagem?.texto).toBe('Identifique o operador primeiro');
    await t.ler('desconhecido', 'XYZ');
    expect(t.estado.erros).toEqual([
      { campo: 'operador', valor: 'XYZ', motivo: 'Código XYZ não reconhecido' },
    ]);
    await t.ler('desconhecido', 'C100');
    await t.motor.selecionar('embalagem');
    expect(t.estado.selecionado).toBe('embalagem');
    await t.ler('desconhecido', 'ACIDO'); // é um produto, mas o campo é a embalagem
    expect(t.estado).toMatchObject({ selecionado: null, produto: null });
    expect(t.estado.erros).toEqual([
      { campo: 'embalagem', valor: 'ACIDO', motivo: 'O código ACIDO não é de uma embalagem' },
    ]);
    await t.motor.selecionar('embalagem');
    await t.ler('desconhecido', 'BOMB5');
    expect(t.estado).toMatchObject({ embalagem: { codigo: 'BOMB5' }, erros: [] });
  });

  it('entrada.*: o modo que o administrador não permite é recusado', async () => {
    const t = montar({
      'entrada.op': ['lista'],
      'entrada.produto': ['leitor'],
      'entrada.embalagem': ['leitor', 'lista'],
    });
    await t.ler('operador', 'C100');
    expect(t.estado.entradas).toEqual({
      operador: ['leitor', 'pin'],
      op: ['lista'],
      produto: ['leitor'],
      embalagem: ['leitor', 'lista'],
    });
    await t.ler('op', 'OP1'); // pelo leitor
    expect(t.estado.op).toBeNull();
    expect(t.estado.mensagem?.texto).toBe('OP pelo leitor bloqueado(a) pelo administrador');
    await t.motor.ler({ tipo: 'op', valor: 'OP1', origem: 'digitado' });
    expect(t.estado.op).toBeNull();
    await t.motor.ler({ tipo: 'op', valor: 'OP-999', origem: 'lista' });
    expect(t.estado).toMatchObject({ op: null, op_pendente: null });
    await t.motor.ler({ tipo: 'op', valor: 'OP1', origem: 'lista' });
    expect(t.estado.op?.codigo).toBe('OP1');
    await t.motor.ler({ tipo: 'produto', valor: 'ACIDO', origem: 'lista' });
    expect(t.estado.produto_confirmado).toBe(false);
    await t.ler('produto', 'ACIDO');
    expect(t.estado.produto_confirmado).toBe(true);
  });

  it('embalagem sem a OP da integração: só as vinculadas à estação, se houver', async () => {
    const t = montar();
    t.cadastro.embalagens = [BOMBONA];
    await t.ler('operador', 'C100');
    await t.ler('embalagem', 'BOMB20');
    expect(t.estado.mensagem?.texto).toBe('Item bomb20 não é usada nesta estação');
    await t.ler('embalagem', 'BOMB5');
    expect(t.estado.embalagem_confirmada).toBe(true);
  });

  it('OP concluída, suspensa ou com o produto fora desta estação é recusada', async () => {
    const t = montar();
    await t.ler('operador', 'C100');
    await t.ler('op', 'OP3');
    expect(t.estado.mensagem?.texto).toBe('OP OP3 já concluída');
    await t.ler('op', 'OP4');
    expect(t.estado.mensagem?.texto).toMatch(/não liberada/);
    await t.ler('op', 'OP6');
    expect(t.estado.mensagem?.texto).toBe(
      'Nenhum produto da OP OP6 está nas válvulas desta estação',
    );
    expect(t.pedidos).toEqual([]); // nem pede reserva
    expect(t.estado.op).toBeNull();
  });

  it('com acabados vinculados, a estação recusa a OP de outro produto', async () => {
    const t = montar();
    t.cadastro.acabados = ['final-op2'];
    await t.ler('operador', 'C100');
    await t.ler('op', 'OP1');
    expect(t.estado.mensagem?.texto).toBe('Final OP1: não é produzido nesta estação');
    expect(t.pedidos).toEqual([]);
    expect(t.estado.op).toBeNull();
    await t.ler('op', 'OP2');
    expect(t.estado.op?.codigo).toBe('OP2');
  });

  it('OP programada para outra estação é recusada', async () => {
    const t = montar();
    const op1 = (await t.cadastro.op('OP1'))!;
    t.cadastro.programadas.set(op1.id, 'Alcalinos');
    await t.ler('operador', 'C100');
    await t.ler('op', 'OP1');
    expect(t.estado.mensagem?.texto).toBe('OP OP1 programada para a estação Alcalinos');
    expect(t.pedidos).toEqual([]);
    expect(t.estado.op).toBeNull();
  });

  it('produto e embalagem fora da estrutura são recusados e não desfazem o que valia', async () => {
    const t = montar();
    await t.ler('operador', 'C100');
    await t.ler('op', 'OP1');
    await t.ler('produto', 'OUTRO');
    expect(t.estado.mensagem?.texto).toBe('Item outro não faz parte da OP OP1');
    await t.ler('embalagem', 'BOMB20');
    expect(t.estado.mensagem?.texto).toBe('Item bomb20 não é a embalagem da OP OP1');
    expect(t.estado).toMatchObject({
      produto: { codigo: 'ACIDO' },
      embalagem: { codigo: 'BOMB5' },
    });
  });

  it('OP com dois produtos nas válvulas daqui: o operador escolhe', async () => {
    const t = montar();
    await t.ler('operador', 'C100');
    await t.ler('op', 'OP5');
    expect(t.estado.produto).toBeNull();
    expect(t.estado.opcoes_produto).toEqual([
      { codigo: 'ACIDO', descricao: 'Item acido', valvula: '101-Y-007' },
      { codigo: 'OUTRO', descricao: 'Item outro', valvula: '101-Y-008' },
    ]);
    await t.ler('produto', 'OUTRO');
    expect(t.estado).toMatchObject({ produto: { codigo: 'OUTRO' }, opcoes_produto: [] });
    expect(t.saidas.ultimoClp.valvula_ativa).toBe(8);
  });

  it('leitura sem tipo: o crachá, a OP e o produto são reconhecidos pelo cadastro', async () => {
    const t = montar();
    await t.ler('desconhecido', 'C100');
    expect(t.estado.operador?.codigo).toBe('C100');
    await t.ler('desconhecido', 'OP1');
    expect(t.estado.op?.codigo).toBe('OP1');
    await t.ler('desconhecido', 'ACIDO');
    await t.ler('desconhecido', 'BOMB5');
    expect(t.estado).toMatchObject({ produto_confirmado: true, embalagem_confirmada: true });
    // Fora do cadastro, sem esperar a OP: não reconhecido.
    await t.ler('desconhecido', 'XYZ');
    expect(t.estado.mensagem?.texto).toBe('Código XYZ não reconhecido');
  });

  it('trocar de produto ou embalagem liberado derruba o Comando até preparar de novo', async () => {
    const t = montar({ 'operador.identificacao': 'por_turno' });
    await t.liberar();
    await t.ler('op', 'OP2'); // por turno: troca de OP direto
    expect(t.estado.fase).toBe('lendo');
    expect(t.saidas.bits).toBe('1000');
    await t.ler('produto', 'ACIDO');
    await t.ler('embalagem', 'BOMB20');
    expect(t.saidas.setpoints.at(-1)).toEqual([20, 0.05]);
    expect(t.estado.fase).toBe('preparando');
  });
});

// ---------------------------------------------------------------- identificação

describe('identificação do operador', () => {
  it('por OP: encerrar a OP tira o operador; outra OP sem encerrar é recusada', async () => {
    const t = montar();
    await t.liberar();
    await t.motor.envaseConcluido(t.envase);
    await t.ler('op', 'OP2');
    expect(t.estado.mensagem?.texto).toBe('Encerre a OP OP1 antes de iniciar outra');
    await t.motor.encerrarOp();
    expect(t.estado).toMatchObject({ fase: 'sem_operador', operador: null, op: null });
    expect(t.estado.mensagem?.texto).toBe('OP OP1 encerrada: 1 envase');
    expect(t.producoes.eventos.at(-1)).toMatchObject({
      tipo: 'op_encerrada',
      dados: { op_codigo: 'OP1', envases: 1 },
    });
    expect(t.saidas.bits).toBe('0000');
  });

  it('por OP: o crachá de outro operador recomeça do zero', async () => {
    const t = montar();
    await t.equipamentosOk();
    await t.ler('operador', 'C100');
    await t.ler('op', 'OP1');
    await t.ler('operador', 'C200');
    expect(t.estado).toMatchObject({ operador: { codigo: 'C200' }, op: null });
  });

  it('por turno: o operador fica entre as OPs até o turno vencer', async () => {
    const t = montar({ 'operador.identificacao': 'por_turno', 'operador.turno_horas': 8 });
    await t.liberar();
    expect(t.estado.identificacao).toBe('por_turno');
    await t.motor.encerrarOp();
    expect(t.estado).toMatchObject({ fase: 'lendo', operador: { codigo: 'C100' }, op: null });
    await t.ler('op', 'OP1');
    expect(t.estado.op?.codigo).toBe('OP1');
    await t.motor.encerrarOp();
    t.avancar(8 * 3.6e6 + 1);
    await t.ler('op', 'OP1');
    expect(t.estado).toMatchObject({ fase: 'sem_operador', op: null });
    expect(t.estado.mensagem?.texto).toBe('Turno encerrado: identifique o operador');
  });

  it('trocar operador limpa tudo e derruba o Comando', async () => {
    const t = montar();
    await t.liberar();
    await t.motor.sair();
    expect(t.estado.fase).toBe('sem_operador');
    expect(t.saidas.bits).toBe('0000');
  });
});

// ---------------------------------------------------------------- OP manual

describe('plano e progresso da OP', () => {
  it('mostra o plano do ERP, soma os envases e bloqueia a válvula ao completar', async () => {
    const t = montar();
    t.cadastro.feitos.set('OP1', { envases: 1, kg: 4.98 }); // um envase de outro dia
    await t.liberar();
    expect(t.estado).toMatchObject({
      op_plano: {
        envases_previstos: 4,
        kg_previsto: 20,
        quantidade: 10,
        data_prevista: '2026-12-20T00:00:00.000Z',
        lote: 'L-OP1',
      },
      envases_na_op: 1,
      kg_na_op: 4.98,
      op_completa: false,
    });
    for (const peso of [4.99, 5.004, 5.1]) {
      await t.motor.envaseConcluido({ ...t.envase, peso_envasado: peso });
    }
    expect(t.estado).toMatchObject({ envases_na_op: 4, kg_na_op: 20.074, op_completa: true });
    expect(t.estado.fase).toBe('lendo');
    expect(t.saidas.bits).toBe('1110'); // validações ok, Comando 0
    expect(t.estado.mensagem?.texto).toBe('OP OP1 completa: 4/4 envases. Conclua a OP');
    expect(t.producoes.eventos.at(-1)?.tipo).toBe('op_completa');
    // Mais um envase no DA-300 sem liberação vira evento, não produção.
    await t.motor.envaseConcluido(t.envase);
    expect(t.producoes.registradas).toHaveLength(3);
    await t.motor.encerrarOp();
    expect(t.estado).toMatchObject({ op: null, op_plano: null, op_completa: false });
  });

  it('concluir: só com a OP completa; grava a conclusão e sai da OP', async () => {
    const t = montar();
    t.cadastro.feitos.set('OP1', { envases: 3, kg: 15 });
    await t.liberar();
    await t.motor.concluirOp();
    expect(t.producoes.concluidas).toEqual([]);
    expect(t.estado.mensagem?.texto).toBe('OP OP1 ainda não completa: 3/4 envases');
    await t.motor.envaseConcluido(t.envase);
    expect(t.estado.op_completa).toBe(true);
    await t.motor.concluirOp();
    expect(t.producoes.concluidas).toEqual(['op1']);
    expect(t.producoes.eventos.at(-1)).toEqual({
      tipo: 'op_concluida',
      dados: { op_codigo: 'OP1', envases: 4, kg: 20.002 },
    });
    expect(t.estado).toMatchObject({ op: null, operador: null, op_completa: false });
    expect(t.estado.mensagem?.texto).toBe('OP OP1 concluída: 4/4 envases');
  });

  it('OP já completa ao ser lida não libera; sem bloquear nos parâmetros, segue', async () => {
    const t = montar();
    t.cadastro.feitos.set('OP1', { envases: 4, kg: 20 });
    await t.liberar();
    expect(t.estado).toMatchObject({ op_completa: true, fase: 'lendo' });
    expect(t.saidas.setpoints).toEqual([]);

    const n = montar({ 'op.bloquear_ao_completar': false });
    n.cadastro.feitos.set('OP1', { envases: 4, kg: 20 });
    await n.liberar();
    expect(n.estado).toMatchObject({ op_completa: false, fase: 'liberado' });
  });

  it('OP manual: sem plano, mas com os envases já feitos pelo código', async () => {
    const t = montar();
    t.cadastro.feitos.set('OP-999', { envases: 2, kg: 10.1 });
    await t.ler('operador', 'C100');
    await t.ler('op', 'OP-999');
    await t.motor.confirmarOpManual();
    expect(t.estado).toMatchObject({
      op_manual: true,
      op_plano: null,
      envases_na_op: 2,
      kg_na_op: 10.1,
    });
  });
});

describe('PIN e senha', () => {
  it('identifica o operador; errado fica vermelho e trava depois de 5 tentativas', async () => {
    const t = montar();
    await t.motor.identificar('1001', 'errada');
    expect(t.estado.operador).toBeNull();
    expect(t.estado.erros).toEqual([
      { campo: 'operador', valor: 'PIN 1001', motivo: 'PIN ou senha inválidos' },
    ]);
    expect(t.producoes.eventos.at(-1)).toEqual({ tipo: 'pin_recusado', dados: { pin: '1001' } });
    await t.motor.identificar('1001', '1234');
    expect(t.estado).toMatchObject({ operador: { codigo: 'C100' }, erros: [] });

    for (let i = 0; i < 5; i++) await t.motor.identificar('9999', 'x');
    await t.motor.identificar('1001', '1234');
    expect(t.estado.mensagem?.texto).toBe('Muitas tentativas erradas: tente de novo em 60 s');
    t.avancar(60_001);
    await t.motor.identificar('1001', '1234');
    expect(t.estado.mensagem?.texto).toBe('Operador Ana');
  });

  it('bloqueado pelo administrador', async () => {
    const t = montar({ 'entrada.operador': ['leitor'] });
    await t.motor.identificar('1001', '1234');
    expect(t.estado.operador).toBeNull();
    expect(t.estado.mensagem?.texto).toBe('Identificação por PIN bloqueada pelo administrador');
  });
});

describe('OP fora da integração', () => {
  it('confirmada como manual: escolhe o produto da estação, lê a embalagem e registra', async () => {
    const t = montar();
    await t.equipamentosOk();
    await t.ler('operador', 'C100');
    await t.ler('desconhecido', 'OP-999'); // não está no cadastro e a OP era esperada
    expect(t.estado.op_pendente).toBe('OP-999');
    expect(t.estado.op).toBeNull();
    await t.motor.confirmarOpManual();
    expect(t.estado).toMatchObject({
      op: { codigo: 'OP-999' },
      op_manual: true,
      op_pendente: null,
      produto: null,
    });
    expect(t.estado.opcoes_produto.map((o) => o.codigo)).toEqual(['ACIDO', 'OUTRO']);
    expect(t.pedidos).toEqual([]); // OP manual não tem reserva na unidade
    await t.ler('produto', 'OUTRO');
    await t.ler('embalagem', 'BOMB20'); // qualquer embalagem cadastrada
    await t.balanca(20, 0.05);
    expect(t.estado.fase).toBe('liberado');
    await t.motor.envaseConcluido(t.envase);
    expect(t.producoes.registradas[0]).toMatchObject({
      ordem_producao_id: null,
      op_codigo: 'OP-999',
      op_manual: true,
      produto_id: 'outro',
      valvula_id: 'v8',
    });
    expect(t.saidas.etiquetas[0]!.dados.op_manual).toBe('sim');
  });

  it('descartada, ou não permitida nos parâmetros', async () => {
    const t = montar();
    await t.ler('operador', 'C100');
    await t.ler('op', 'OP-999');
    await t.motor.descartarOpManual();
    expect(t.estado).toMatchObject({ op_pendente: null, op: null });

    const n = montar({ 'op.permitir_manual': false });
    await n.ler('operador', 'C100');
    await n.ler('op', 'OP-999');
    expect(n.estado).toMatchObject({ op_pendente: null });
    expect(n.estado.mensagem?.texto).toBe('OP OP-999 não encontrada');
  });
});

// ---------------------------------------------------------------- reserva

describe('reserva da OP', () => {
  it('recusada pela unidade', async () => {
    const t = montar();
    t.setReserva({ concedida: false, motivo: 'reservada na estação Alcalinos' });
    await t.ler('operador', 'C100');
    await t.ler('op', 'OP1');
    expect(t.estado.op).toBeNull();
    expect(t.estado.mensagem?.texto).toBe('OP OP1: reservada na estação Alcalinos');
  });

  it('sem resposta da unidade: só OP já reservada para esta estação', async () => {
    const t = montar();
    t.setReserva('sem_resposta');
    await t.ler('operador', 'C100');
    await t.ler('op', 'OP1');
    expect(t.estado.op).toBeNull();
    t.cadastro.reservas.set('op1', 'minha');
    await t.ler('op', 'OP1');
    expect(t.estado).toMatchObject({ op: { codigo: 'OP1' }, reserva_offline: true });
  });
});

// ---------------------------------------------------------------- falhas

describe('falhas', () => {
  it('bloqueio liberado: Comando = 0 e evento; libera sozinho quando o bloqueio sai', async () => {
    const t = montar();
    await t.liberar();
    await t.balanca(5, 0.05, { alarme: 2 });
    expect(t.estado.fase).toBe('pronto');
    expect(t.saidas.bits).toBe('1110');
    expect(t.estado.mensagem?.texto).toBe('Envase bloqueado: DA-300 em alarme 2');
    expect(t.producoes.eventos.at(-1)?.tipo).toBe('envase_bloqueado');
    await t.balanca(5, 0.05);
    expect(t.estado.fase).toBe('liberado');
  });

  it('CLP sem resposta e LifeBit parado bloqueiam', async () => {
    const t = montar();
    await t.liberar();
    await t.motor.statusClp({ estado: 'online', equipamento: 'sem_resposta', erro: 'timeout' });
    expect(t.saidas.bits).toBe('1110');
    expect(t.estado.bloqueios).toEqual(['CLP sem resposta (timeout)']);
    await t.motor.statusClp({ estado: 'online', equipamento: 'ok' });
    await t.motor.estadoClp({ conectado: false });
    expect(t.estado.bloqueios).toEqual(['o CLP não responde ao LifeBit']);
    expect(t.estado.fase).toBe('pronto');
  });

  it('o DA-300 não confirma o setpoint: espera o operador pedir de novo', async () => {
    const t = montar();
    await t.equipamentosOk();
    await t.lerTudo();
    t.avancar(5001);
    await t.motor.tick();
    expect(t.estado).toMatchObject({ fase: 'pronto', preparo_falhou: true });
    expect(t.producoes.eventos.at(-1)?.tipo).toBe('preparo_sem_confirmacao');
    await t.motor.tick();
    expect(t.saidas.setpoints).toHaveLength(1); // não insiste sozinho
    await t.motor.liberar();
    expect(t.saidas.setpoints).toHaveLength(2);
    expect(t.estado.fase).toBe('preparando');
  });

  it('embalagem sem peso nominal é recusada', async () => {
    const t = montar();
    await t.ler('operador', 'C100');
    await t.ler('op', 'OP1');
    t.cadastro.estruturas.get('op1')!.push(q(SEM_PESO, 1));
    await t.ler('embalagem', 'SEMPESO');
    expect(t.estado.mensagem?.texto).toBe('Embalagem SEMPESO sem peso nominal cadastrado');
  });

  it('envase que o sistema não liberou vira evento', async () => {
    const t = montar();
    await t.equipamentosOk();
    await t.motor.envaseConcluido(t.envase);
    expect(t.producoes.registradas).toEqual([]);
    expect(t.producoes.eventos.at(-1)?.tipo).toBe('envase_fora_do_ciclo');
  });
});

describe('auditoria e supervisor na estação', () => {
  it('audita a entrada, a recusa e a saída do operador, e a conclusão da OP', async () => {
    const t = montar();
    await t.ler('operador', 'C999');
    await t.ler('operador', 'C300'); // sem envase.operar
    await t.motor.identificar('1001', 'errada');
    await t.ler('operador', 'C100');
    await t.ler('operador', 'C100'); // o mesmo de novo não é outra entrada
    expect(t.producoes.acoes).toEqual([
      'operador.recusado',
      'operador.recusado',
      'operador.recusado',
      'operador.entrar',
    ]);
    expect(t.producoes.auditorias[1]).toMatchObject({
      usuario_id: 'u3',
      depois: { lido: 'C300', motivo: 'Caio: sem permissão para operar nesta estação' },
    });
    expect(t.producoes.auditorias[3]).toEqual({
      acao: 'operador.entrar',
      usuario_id: 'u1',
      depois: { como: 'crachá' },
    });
    t.cadastro.feitos.set('OP1', { envases: 3, kg: 15 });
    await t.liberar();
    await t.motor.envaseConcluido(t.envase);
    await t.motor.concluirOp();
    expect(t.producoes.auditorias.at(-1)).toMatchObject({
      acao: 'op.concluir',
      usuario_id: 'u1',
      registro_id: 'op1',
      depois: { op_codigo: 'OP1', envases: 4 },
    });
    await t.ler('operador', 'C100');
    await t.motor.sair();
    expect(t.producoes.acoes.at(-1)).toBe('operador.sair');
  });

  it('cancelar envase: pede PIN e senha de quem tem envase.cancelar e volta o contador da OP', async () => {
    const t = montar();
    t.cadastro.feitos.set('OP1', { envases: 3, kg: 15 });
    await t.liberar();
    await t.motor.envaseConcluido(t.envase);
    expect(t.estado).toMatchObject({ envases_na_op: 4, op_completa: true });
    const id = t.producoes.registradas[0]!.id;
    const pedido = { producaoId: id, motivo: 'Peso errado', pin: '1003', senha: '1234' };

    expect(await t.motor.cancelarEnvase({ ...pedido, senha: 'x' })).toEqual({
      ok: false,
      texto: 'PIN ou senha inválidos',
    });
    expect(await t.motor.cancelarEnvase({ ...pedido, pin: '1001' })).toEqual({
      ok: false,
      texto: 'Ana: sem permissão para cancelar envase nesta estação',
    });
    expect(t.producoes.canceladas).toEqual([]);

    t.cadastro.feitos.set('OP1', { envases: 3, kg: 15 }); // o banco já sem o cancelado
    const r = await t.motor.cancelarEnvase(pedido);
    expect(r).toEqual({ ok: true, texto: 'Envase da OP OP1 cancelado por Caio' });
    expect(t.producoes.canceladas).toEqual([id]);
    expect(t.estado).toMatchObject({ envases_na_op: 3, op_completa: false });
    expect(t.producoes.auditorias.at(-1)).toEqual({
      acao: 'envase.cancelar',
      usuario_id: 'u3',
      entidade: 'producao',
      registro_id: id,
      antes: { status: 'concluido' },
      depois: {
        status: 'cancelado',
        motivo: 'Peso errado',
        op_codigo: 'OP1',
        peso_envasado: 5.002,
      },
    });
    expect(await t.motor.cancelarEnvase(pedido)).toMatchObject({ ok: false });

    // Cinco tentativas erradas travam por um minuto (junto com o PIN do operador).
    for (let i = 0; i < 5; i++) await t.motor.cancelarEnvase({ ...pedido, senha: 'x' });
    expect((await t.motor.cancelarEnvase(pedido)).texto).toMatch(/Muitas tentativas erradas/);
  });
});
