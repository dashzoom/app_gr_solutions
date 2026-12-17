import { silencioso, type Registro } from '@envase/conector';
import {
  conferirSenha,
  da300Zerado,
  type CampoLeitura,
  type Da300Valores,
  type Mensagem,
  type Sistema,
} from '@envase/shared';
import { PARAMETROS_PADRAO, type Parametros } from './parametros.js';
import type {
  Auditoria,
  Cadastro,
  EstadoEstacao,
  ItemEstrutura,
  Operador,
  ProdutoNaValvula,
  Producoes,
  Produto,
  Reservas,
  Saidas,
  Valvula,
} from './portas.js';

type Leitura = Pick<Mensagem<'leitorLeitura'>, 'valor' | 'tipo' | 'origem'>;
type Origem = NonNullable<Leitura['origem']>;
type Erro = { valor: string; motivo: string };
type EstadoBalanca = Mensagem<'balancaEstado'>['valores'];
type Envase = Pick<
  Mensagem<'balancaEnvase'>,
  'peso_envasado' | 'tempo_envase' | 'peso_alto' | 'peso_baixo'
>;
type Status = Mensagem<'status'>;
type Nivel = 'info' | 'aviso' | 'erro';

export interface OpcoesMotor {
  /** Status da OP (vindo do Totvs) que contam como liberada. */
  opStatusLiberados: string[];
  /** Tempo para o DA-300 mostrar o setpoint e o frasco pedidos. */
  preparoTimeoutMs?: number;
  /** Repete o comando ao conn-clp nesse intervalo (ele zera tudo após 3 s sem comando). */
  comandoIntervaloMs?: number;
  log?: Registro;
  agora?: () => number;
}

interface OpAtual {
  /** null: OP manual, fora da integração. */
  id: string | null;
  codigo: string;
  descricao: string;
  manual: boolean;
}

interface Contexto {
  operador: Operador | null;
  operadorDesde: number;
  op: OpAtual | null;
  reservaOffline: boolean;
  /** Itens da estrutura da OP, para validar as leituras; null na OP manual. */
  estrutura: ItemEstrutura[] | null;
  /** O que o ERP planejou para a OP; null na OP manual. */
  plano: EstadoEstacao['op_plano'];
  kgNaOp: number;
  produto: Produto | null;
  valvula: Valvula | null;
  produtoConfirmado: boolean;
  embalagem: Produto | null;
  embalagemConfirmada: boolean;
  /** Produtos para o operador escolher. */
  opcoesProduto: ProdutoNaValvula[];
  opPendente: string | null;
  envasesNaOp: number;
  /** Campo que o operador tocou: a próxima leitura vai para ele. */
  selecionado: CampoLeitura | null;
  /** Última leitura recusada de cada campo. */
  erros: Partial<Record<CampoLeitura, Erro>>;
}

const contextoVazio = (): Contexto => ({
  operador: null,
  operadorDesde: 0,
  op: null,
  reservaOffline: false,
  estrutura: null,
  plano: null,
  kgNaOp: 0,
  produto: null,
  valvula: null,
  produtoConfirmado: false,
  embalagem: null,
  embalagemConfirmada: false,
  opcoesProduto: [],
  opPendente: null,
  envasesNaOp: 0,
  selecionado: null,
  erros: {},
});

/** Só o que é da OP sai; o operador fica (identificação por turno). */
const semOp = (c: Contexto): Contexto => ({
  ...contextoVazio(),
  operador: c.operador,
  operadorDesde: c.operadorDesde,
});

type Etapa =
  | { tipo: 'leitura' }
  | { tipo: 'preparando'; setpoint: number; frasco: number; desde: number }
  | { tipo: 'liberado'; setpoint: number; frasco: number };

const igual = (a: number, b: number) => Math.abs(a - b) < 0.0005;

const NOME: Record<CampoLeitura, string> = {
  operador: 'Crachá',
  op: 'OP',
  produto: 'Produto',
  embalagem: 'Embalagem',
};
const MODO: Record<Origem | 'pin', string> = {
  leitor: 'pelo leitor',
  digitado: 'digitado(a)',
  lista: 'pela lista',
  pin: 'por PIN',
};
/** Tentativas de PIN erradas seguidas até travar a identificação por PIN. */
const PIN_TENTATIVAS = 5;
const PIN_ESPERA_MS = 60_000;

const semChave = <T extends object>(o: T, k: keyof T): T => {
  const { [k]: _, ...resto } = o;
  return resto as T;
};

/**
 * Ciclo de envase da estação (seção "Fluxos de dados" do doc):
 * crachá → OP (com reserva na unidade; produto e embalagem vêm da estrutura) → confirmação
 * do produto e da embalagem (conforme os parâmetros) → setpoint e frasco no DA-300 →
 * Comando = 1 no CLP. Liberada, a estação fica assim: o operador envasa no DA-300 quantas
 * vezes precisar, e cada envase é registrado (produção, consumos e etiqueta com o UUID).
 *
 * OP fora da integração: o operador aceita como OP manual, escolhe um produto das válvulas
 * da estação e lê a embalagem.
 *
 * Depois do operador, OP, produto e embalagem podem vir em qualquer ordem: o operador toca
 * no campo que vai ler (selecionar) e cada leitura é validada com o que já foi lido. Cada
 * campo aceita só os modos de entrada que o administrador permite (parâmetros entrada.*).
 *
 * As validações ligam os bits da Central[n] conforme acontecem; o Comando só vai a 1 com o
 * DA-300 mostrando o setpoint pedido e cai a 0 com qualquer bloqueio ou leitura que mude o
 * envase. Eventos são tratados um de cada vez, na ordem de chegada.
 */
export class MotorEnvase {
  private readonly o: Required<OpcoesMotor>;
  private params: Parametros = PARAMETROS_PADRAO;
  private ctx = contextoVazio();
  private etapa: Etapa = { tipo: 'leitura' };
  private preparoFalhou = false;
  private balanca: EstadoBalanca | null = null;
  private ultimoEnvase: EstadoEstacao['ultimo_envase'] = null;
  /** Hora do último envase que contou (filtro de repique). */
  private envaseEm: number | null = null;
  /** A balança desceu abaixo do peso de rearme desde o último envase. */
  private rearmado = true;
  private readonly bloqueios = new Map<string, string>([
    ['balanca', 'aguardando o DA-300'],
    ['clp', 'aguardando o CLP'],
  ]);
  private mensagem: EstadoEstacao['mensagem'] = null;
  private fila: Promise<unknown> = Promise.resolve();
  private ultimoEstado = '';
  private ultimoComando = '';
  private ultimoComandoEm = 0;
  private pinFalhas = 0;
  private pinTravadoAte = 0;

  constructor(
    private readonly cadastro: Cadastro,
    private readonly producoes: Producoes,
    private readonly reservas: Reservas,
    private readonly saidas: Saidas,
    opcoes: OpcoesMotor,
  ) {
    this.o = {
      preparoTimeoutMs: 5000,
      comandoIntervaloMs: 500,
      log: silencioso,
      agora: Date.now,
      ...opcoes,
    };
  }

  // ------------------------------------------------------------ entradas

  /** Relê os parâmetros do processo (também relidos a cada crachá e a cada OP). */
  atualizarParametros(): Promise<void> {
    return this.executar(() => this.carregarParametros());
  }

  ler(l: Leitura): Promise<void> {
    return this.executar(() => this.aoLer(l));
  }

  /** Tenta liberar de novo depois de o DA-300 não confirmar o setpoint. */
  liberar(): Promise<void> {
    return this.executar(async () => {
      this.preparoFalhou = false;
    });
  }

  encerrarOp(): Promise<void> {
    return this.executar(() => this.aoEncerrarOp());
  }

  /** OP completa: conclui a OP da integração e termina como encerrarOp. */
  concluirOp(): Promise<void> {
    return this.executar(() => this.aoConcluirOp());
  }

  sair(): Promise<void> {
    return this.executar(async () => {
      if (!this.ctx.operador) return this.avisar('aviso', 'Nenhum operador identificado');
      this.auditar({ acao: 'operador.sair', usuario_id: this.ctx.operador.id });
      this.ctx = contextoVazio();
      this.voltarLeitura();
      this.avisar('info', 'Operador saiu');
    });
  }

  /**
   * Cancela um envase desta estação com a autorização (PIN e senha) de quem tem envase.cancelar
   * aqui. As tentativas erradas contam junto com as do PIN do operador.
   */
  async cancelarEnvase(p: {
    producaoId: string;
    motivo: string;
    pin: string;
    senha: string;
  }): Promise<{ ok: boolean; texto: string }> {
    let r = { ok: false, texto: 'Não deu para cancelar: erro interno' };
    await this.executar(async () => {
      r = await this.aoCancelarEnvase(p);
    });
    return r;
  }

  /** O operador tocou num campo: a próxima leitura do leitor vai para ele. */
  selecionar(campo: CampoLeitura | null): Promise<void> {
    return this.executar(async () => {
      if (campo && campo !== 'operador' && !this.ctx.operador) {
        return this.avisar('aviso', 'Identifique o operador primeiro');
      }
      this.ctx.selecionado = campo;
    });
  }

  /** Identificação pela tela: PIN (usuario.login) e senha. */
  identificar(pin: string, senha: string): Promise<void> {
    return this.executar(() => this.aoIdentificar(pin, senha));
  }

  confirmarOpManual(): Promise<void> {
    return this.executar(() => this.aoConfirmarOpManual());
  }

  descartarOpManual(): Promise<void> {
    return this.executar(async () => {
      if (!this.ctx.opPendente) return;
      this.avisar('info', `OP ${this.ctx.opPendente} descartada`);
      this.ctx.opPendente = null;
    });
  }

  estadoBalanca(v: EstadoBalanca): Promise<void> {
    return this.executar(async () => {
      this.balanca = v;
      const limite = this.pesoRearme();
      if (!this.rearmado && limite !== null && v.peso_balanca < limite) this.rearmado = true;
      if (v.alarme) this.bloquear('alarme', `DA-300 em alarme ${v.alarme}`);
      else this.bloqueios.delete('alarme');
    });
  }

  statusBalanca(s: Status): Promise<void> {
    return this.executar(async () => this.aoStatus('balanca', 'DA-300', 'conn-envase', s));
  }

  statusClp(s: Status): Promise<void> {
    return this.executar(async () => this.aoStatus('clp', 'CLP', 'conn-clp', s));
  }

  estadoClp(eco: Pick<Mensagem<'clpEstado'>, 'conectado'>): Promise<void> {
    return this.executar(async () => {
      if (eco.conectado) this.bloqueios.delete('lifebit');
      else this.bloquear('lifebit', 'o CLP não responde ao LifeBit');
    });
  }

  envaseConcluido(e: Envase): Promise<void> {
    return this.executar(() => this.aoEnvase(e));
  }

  /** Tempo limite do preparo e repetição do comando ao CLP; chamar a cada ~100 ms. */
  tick(): Promise<void> {
    return this.executar(async () => {
      const e = this.etapa;
      if (e.tipo === 'preparando' && this.o.agora() - e.desde > this.o.preparoTimeoutMs) {
        this.etapa = { tipo: 'leitura' };
        this.preparoFalhou = true;
        this.avisar('erro', 'O DA-300 não confirmou o setpoint: confira o DA-300 e tente de novo');
        await this.producoes.evento('preparo_sem_confirmacao', {
          setpoint: e.setpoint,
          valor_frasco: e.frasco,
        });
      }
    });
  }

  /** O estado atual, como vai para as telas. */
  get estado(): EstadoEstacao {
    const c = this.ctx;
    const e = this.etapa;
    return {
      fase: this.fase(),
      identificacao: this.params['operador.identificacao'],
      operador: c.operador && { codigo: c.operador.codigo, descricao: c.operador.nome },
      op: c.op && { codigo: c.op.codigo, descricao: c.op.descricao },
      op_manual: c.op?.manual ?? false,
      op_pendente: c.opPendente,
      produto: c.produto && { codigo: c.produto.codigo, descricao: c.produto.descricao },
      produto_confirmado: c.produtoConfirmado,
      embalagem: c.embalagem && { codigo: c.embalagem.codigo, descricao: c.embalagem.descricao },
      embalagem_confirmada: c.embalagemConfirmada,
      opcoes_produto: c.opcoesProduto.map((o) => ({
        codigo: o.produto.codigo,
        descricao: o.produto.descricao,
        valvula: o.valvula.nome,
      })),
      valvula: c.valvula && { id_global: c.valvula.id_global, nome: c.valvula.nome },
      reserva_offline: c.reservaOffline,
      setpoint: e.tipo === 'leitura' ? (this.balanca?.setpoint ?? null) : e.setpoint,
      valor_frasco: e.tipo === 'leitura' ? (this.balanca?.valor_frasco ?? null) : e.frasco,
      peso_balanca: this.balanca?.peso_balanca ?? null,
      envases_na_op: c.envasesNaOp,
      kg_na_op: Math.round(c.kgNaOp * 1000) / 1000,
      op_plano: c.plano,
      op_completa: this.completa(),
      ultimo_envase: this.ultimoEnvase,
      preparo_falhou: this.preparoFalhou,
      bloqueios: [...this.bloqueios.values()],
      selecionado: c.selecionado,
      erros: (Object.entries(c.erros) as [CampoLeitura, Erro][]).map(([campo, e]) => ({
        campo,
        ...e,
      })),
      entradas: {
        operador: this.params['entrada.operador'],
        op: this.params['entrada.op'],
        produto: this.params['entrada.produto'],
        embalagem: this.params['entrada.embalagem'],
      },
      mensagem: this.mensagem,
    };
  }

  // ------------------------------------------------------------ leituras

  private async aoLer({ valor, tipo: informado, origem = 'leitor' }: Leitura): Promise<void> {
    // Uma leitura nova descarta a OP manual que esperava confirmação.
    this.ctx.opPendente = null;
    await this.carregarParametros();
    const selecionado = this.ctx.selecionado;
    this.ctx.selecionado = null;
    const campo =
      informado !== 'desconhecido' ? informado : (selecionado ?? (await this.classificar(valor)));
    if (!campo) {
      const esperado = this.esperado();
      if (esperado) return this.recusar(esperado, valor, `Código ${valor} não reconhecido`);
      return this.avisar('erro', `Código ${valor} não reconhecido`);
    }
    if (!this.params[`entrada.${campo}`].includes(origem)) {
      return this.recusar(
        campo,
        valor,
        `${NOME[campo]} ${MODO[origem]} bloqueado(a) pelo administrador`,
      );
    }
    if (campo === 'operador') return this.lerOperador(valor);
    if (!this.ctx.operador) return this.avisar('aviso', 'Identifique o operador primeiro');
    if (campo === 'op') return this.lerOp(valor, origem);
    if (campo === 'produto') return this.lerProduto(valor);
    return this.lerEmbalagem(valor);
  }

  /** O primeiro campo que falta, na ordem da tela. */
  private esperado(): CampoLeitura | null {
    const c = this.ctx;
    if (!c.operador) return 'operador';
    if (!c.op) return 'op';
    if (!c.produto || !c.produtoConfirmado) return 'produto';
    if (!c.embalagem || !c.embalagemConfirmada) return 'embalagem';
    return null;
  }

  /**
   * Sem campo selecionado, o código é procurado no cadastro e, se servir para mais de um
   * campo, fica com o esperado. Código fora do cadastro com a OP esperada segue como OP
   * (pode ser uma OP manual).
   */
  private async classificar(valor: string): Promise<CampoLeitura | null> {
    const esperado = this.esperado();
    const candidatos: CampoLeitura[] = [];
    if (await this.cadastro.operador(valor)) candidatos.push('operador');
    if (await this.cadastro.op(valor)) candidatos.push('op');
    const p = await this.cadastro.produto(valor);
    if (p?.tipo === 'granel') candidatos.push('produto');
    if (p?.tipo === 'embalagem') candidatos.push('embalagem');
    if (esperado && candidatos.includes(esperado)) return esperado;
    if (candidatos[0]) return candidatos[0];
    return esperado === 'op' ? 'op' : null;
  }

  /** Leitura recusada: fica marcada no campo (vermelho na tela) e vira a mensagem. */
  private recusar(campo: CampoLeitura, valor: string, motivo: string): void {
    this.ctx = { ...this.ctx, erros: { ...this.ctx.erros, [campo]: { valor, motivo } } };
    this.avisar('erro', motivo);
  }

  private aceito(campo: CampoLeitura): void {
    this.ctx = { ...this.ctx, erros: semChave(this.ctx.erros, campo) };
  }

  private async lerOperador(codigo: string): Promise<void> {
    const u = await this.cadastro.operador(codigo);
    if (!u) {
      this.auditar({ acao: 'operador.recusado', usuario_id: null, depois: { lido: codigo } });
      return this.recusar('operador', codigo, `Crachá ${codigo} não cadastrado`);
    }
    this.aceitarOperador(u, codigo);
  }

  private async aoIdentificar(pin: string, senha: string): Promise<void> {
    this.ctx.selecionado = null;
    await this.carregarParametros();
    if (!this.params['entrada.operador'].includes('pin')) {
      return this.avisar('erro', 'Identificação por PIN bloqueada pelo administrador');
    }
    const agora = this.o.agora();
    if (agora < this.pinTravadoAte) {
      const s = Math.ceil((this.pinTravadoAte - agora) / 1000);
      return this.avisar('erro', `Muitas tentativas erradas: tente de novo em ${s} s`);
    }
    const u = await this.cadastro.operadorPorPin(pin);
    if (!u || !(await conferirSenha(senha, u.senha_hash))) {
      if (++this.pinFalhas >= PIN_TENTATIVAS) {
        this.pinFalhas = 0;
        this.pinTravadoAte = agora + PIN_ESPERA_MS;
      }
      await this.producoes.evento('pin_recusado', { pin });
      this.auditar({
        acao: 'operador.recusado',
        usuario_id: u?.id ?? null,
        depois: { lido: `PIN ${pin}`, motivo: 'PIN ou senha inválidos' },
      });
      return this.recusar('operador', `PIN ${pin}`, 'PIN ou senha inválidos');
    }
    this.pinFalhas = 0;
    const { senha_hash: _, ...op } = u;
    this.aceitarOperador(op, `PIN ${pin}`);
  }

  private aceitarOperador(u: Operador, lido: string): void {
    const recusa = !u.ativo
      ? `${u.nome}: usuário inativo`
      : !u.pode_operar
        ? `${u.nome}: sem permissão para operar nesta estação`
        : null;
    if (recusa) {
      this.auditar({
        acao: 'operador.recusado',
        usuario_id: u.id,
        depois: { lido, motivo: recusa },
      });
      return this.recusar('operador', lido, recusa);
    }
    const outro = this.ctx.operador?.id !== u.id;
    if (outro) {
      this.auditar({
        acao: 'operador.entrar',
        usuario_id: u.id,
        depois: { como: lido.startsWith('PIN ') ? 'PIN e senha' : 'crachá' },
      });
    }
    // Identificação a cada OP: um operador novo começa do zero.
    if (outro && this.params['operador.identificacao'] === 'por_op') {
      this.ctx = contextoVazio();
      this.voltarLeitura();
    }
    this.ctx = { ...this.ctx, operador: u, operadorDesde: this.o.agora() };
    this.aceito('operador');
    this.avisar('info', `Operador ${u.nome}`);
  }

  private async lerOp(codigo: string, origem: Origem): Promise<void> {
    const c = this.ctx;
    const porTurno = this.params['operador.identificacao'] === 'por_turno';
    if (
      porTurno &&
      this.o.agora() - c.operadorDesde > this.params['operador.turno_horas'] * 3.6e6
    ) {
      this.ctx = contextoVazio();
      this.voltarLeitura();
      return this.avisar('aviso', 'Turno encerrado: identifique o operador');
    }
    if (c.op?.codigo === codigo) return this.avisar('info', `OP ${codigo} já selecionada`);
    if (c.op && !porTurno) {
      return this.recusar('op', codigo, `Encerre a OP ${c.op.codigo} antes de iniciar outra`);
    }

    const op = await this.cadastro.op(codigo);
    if (!op) {
      if (origem === 'lista' || !this.params['op.permitir_manual']) {
        return this.recusar('op', codigo, `OP ${codigo} não encontrada`);
      }
      this.ctx.opPendente = codigo;
      return this.avisar(
        'aviso',
        `OP ${codigo} não está na integração: confirme na tela para envasar como OP manual`,
      );
    }
    if (op.data_conclusao) return this.recusar('op', codigo, `OP ${codigo} já concluída`);
    if (!this.o.opStatusLiberados.includes(op.status)) {
      return this.recusar('op', codigo, `OP ${codigo} com status "${op.status}", não liberada`);
    }

    const acabados = await this.cadastro.acabadosDaEstacao();
    if (acabados.length && !acabados.includes(op.produto_final_id)) {
      return this.recusar(
        'op',
        codigo,
        `${op.descricao || `OP ${codigo}`}: não é produzido nesta estação`,
      );
    }
    const outra = await this.cadastro.programadaParaOutra(op.id);
    if (outra) return this.recusar('op', codigo, `OP ${codigo} programada para a estação ${outra}`);

    // A estrutura diz o produto e a embalagem; o produto precisa estar numa válvula daqui.
    const estrutura = await this.cadastro.estrutura(op.id);
    const daEstacao = await this.cadastro.produtosDaEstacao();
    const candidatos = daEstacao.filter((pv) => estrutura.some((p) => p.id === pv.produto.id));
    if (!estrutura.some((p) => p.tipo === 'granel')) {
      return this.recusar('op', codigo, `OP ${codigo} sem produto na estrutura`);
    }
    if (!candidatos.length) {
      return this.recusar(
        'op',
        codigo,
        `Nenhum produto da OP ${codigo} está nas válvulas desta estação`,
      );
    }

    let offline = false;
    const r = await this.reservas.pedir(op.id);
    if (r === 'sem_resposta') {
      if ((await this.cadastro.reservaLocal(op.id)) !== 'minha') {
        return this.recusar(
          'op',
          codigo,
          'Sem comunicação com a unidade: só OPs já reservadas para esta estação',
        );
      }
      offline = true;
    } else if (!r.concedida) {
      return this.recusar('op', codigo, `OP ${codigo}: ${r.motivo}`);
    }

    const feitos = await this.cadastro.envasesDaOp(op.codigo);
    // Trocando de OP, o que era da anterior sai; sem OP, vale o que já foi lido, se for da OP.
    const base = c.op ? semOp(c) : c;
    const erros = semChave(base.erros, 'op');
    const naOp = (p: Produto | null) => !!p && estrutura.some((e) => e.id === p.id);
    let { produto, valvula, produtoConfirmado, embalagem, embalagemConfirmada } = base;
    if (produto && !naOp(produto)) {
      erros.produto = { valor: produto.codigo, motivo: `Não faz parte da OP ${codigo}` };
      produto = valvula = null;
      produtoConfirmado = false;
    }
    const unico = candidatos.length === 1 ? candidatos[0]! : null;
    if (!produto && unico) {
      produto = unico.produto;
      valvula = unico.valvula;
      produtoConfirmado = !this.params['op.confirmar_produto'];
    }
    if (embalagem && !naOp(embalagem)) {
      erros.embalagem = { valor: embalagem.codigo, motivo: `Não é a embalagem da OP ${codigo}` };
      embalagem = null;
      embalagemConfirmada = false;
    }
    const embalagens = estrutura.filter((p) => p.tipo === 'embalagem');
    const daOp = embalagens.length === 1 ? embalagens[0]! : null;
    const erroEmbalagem = !embalagem && daOp ? this.semPeso(daOp) : null;
    if (!embalagem && daOp && !erroEmbalagem) {
      embalagem = daOp;
      embalagemConfirmada = !this.params['op.confirmar_embalagem'];
    }
    this.ctx = {
      ...base,
      op: { id: op.id, codigo: op.codigo, descricao: op.descricao, manual: false },
      reservaOffline: offline,
      estrutura,
      plano: this.plano(op, estrutura),
      envasesNaOp: feitos.envases,
      kgNaOp: feitos.kg,
      produto,
      valvula,
      produtoConfirmado,
      opcoesProduto: produto ? [] : candidatos,
      embalagem,
      embalagemConfirmada,
      erros,
    };
    this.voltarLeitura();
    if (erroEmbalagem) return this.avisar('erro', erroEmbalagem);
    if (this.completa()) {
      return this.avisar('aviso', `OP ${codigo} já completa: ${this.progresso()}`);
    }
    this.avisar(
      offline ? 'aviso' : 'info',
      offline ? `OP ${codigo} (reserva local, unidade sem resposta)` : `OP ${codigo} reservada`,
    );
  }

  private async aoConfirmarOpManual(): Promise<void> {
    const codigo = this.ctx.opPendente;
    if (!codigo) return this.avisar('aviso', 'Nenhuma OP esperando confirmação');
    const daEstacao = await this.cadastro.produtosDaEstacao();
    if (!daEstacao.length) {
      this.ctx.opPendente = null;
      return this.avisar('erro', 'Nenhum produto nas válvulas desta estação');
    }
    // Produto e embalagem lidos antes da OP continuam valendo (já foram validados na estação).
    const base = this.ctx.op ? semOp(this.ctx) : this.ctx;
    const feitos = await this.cadastro.envasesDaOp(codigo);
    this.ctx = {
      ...base,
      envasesNaOp: feitos.envases,
      kgNaOp: feitos.kg,
      op: { id: null, codigo, descricao: 'OP manual (fora da integração)', manual: true },
      opPendente: null,
      opcoesProduto: base.produto ? [] : daEstacao,
      erros: semChave(base.erros, 'op'),
    };
    this.voltarLeitura();
    this.avisar(
      'aviso',
      base.produto ? `OP ${codigo} manual` : `OP ${codigo} manual: escolha o produto`,
    );
  }

  private async lerProduto(codigo: string): Promise<void> {
    const c = this.ctx;
    const p = await this.cadastro.produto(codigo);
    if (!p || !p.ativo) return this.recusar('produto', codigo, `Produto ${codigo} não encontrado`);
    if (p.tipo !== 'granel') {
      return this.recusar('produto', codigo, `O código ${codigo} não é de um produto a granel`);
    }
    if (c.estrutura && !c.estrutura.some((e) => e.id === p.id)) {
      return this.recusar('produto', codigo, `${p.descricao} não faz parte da OP ${c.op!.codigo}`);
    }
    const v = await this.cadastro.valvulaComProduto(p.id);
    if (!v) {
      return this.recusar('produto', codigo, `${p.descricao} não está em nenhuma válvula daqui`);
    }
    const mudou = c.produto?.id !== p.id || !c.produtoConfirmado;
    this.ctx = { ...c, produto: p, valvula: v, produtoConfirmado: true, opcoesProduto: [] };
    this.aceito('produto');
    if (mudou) this.voltarLeitura();
    this.avisar('info', `${p.descricao} na válvula ${v.nome}`);
  }

  private async lerEmbalagem(codigo: string): Promise<void> {
    const c = this.ctx;
    const p = await this.cadastro.produto(codigo);
    if (!p || !p.ativo) {
      return this.recusar('embalagem', codigo, `Embalagem ${codigo} não encontrada`);
    }
    if (p.tipo !== 'embalagem') {
      return this.recusar('embalagem', codigo, `O código ${codigo} não é de uma embalagem`);
    }
    if (c.estrutura) {
      if (!c.estrutura.some((e) => e.id === p.id)) {
        return this.recusar(
          'embalagem',
          codigo,
          `${p.descricao} não é a embalagem da OP ${c.op!.codigo}`,
        );
      }
    } else {
      // Sem a OP da integração: se a estação tem embalagens vinculadas, só elas.
      const daEstacao = await this.cadastro.embalagensDaEstacao();
      if (daEstacao.length && !daEstacao.some((e) => e.id === p.id)) {
        return this.recusar('embalagem', codigo, `${p.descricao} não é usada nesta estação`);
      }
    }
    const erro = this.semPeso(p);
    if (erro) return this.recusar('embalagem', codigo, erro);
    const mudou = c.embalagem?.id !== p.id || !c.embalagemConfirmada;
    this.ctx = { ...c, embalagem: p, embalagemConfirmada: true };
    this.aceito('embalagem');
    if (mudou) this.voltarLeitura();
    this.avisar('info', `Embalagem ${p.descricao}`);
  }

  /** Provisório até definir a receita: o setpoint é o peso nominal da embalagem. */
  private semPeso(p: Produto): string | null {
    return p.peso_nominal !== null && p.peso_nominal > 0
      ? null
      : `Embalagem ${p.codigo} sem peso nominal cadastrado`;
  }

  private async aoEncerrarOp(): Promise<void> {
    const c = this.ctx;
    if (!c.op) return this.avisar('aviso', 'Nenhuma OP em andamento');
    await this.producoes.evento('op_encerrada', {
      op_codigo: c.op.codigo,
      op_manual: c.op.manual,
      envases: c.envasesNaOp,
    });
    this.terminarOp();
    const n = c.envasesNaOp;
    this.avisar('info', `OP ${c.op.codigo} encerrada: ${n} ${n === 1 ? 'envase' : 'envases'}`);
  }

  private async aoConcluirOp(): Promise<void> {
    const c = this.ctx;
    if (!c.op) return this.avisar('aviso', 'Nenhuma OP em andamento');
    if (c.op.manual || !c.op.id || !this.completa()) {
      return this.avisar('aviso', `OP ${c.op.codigo} ainda não completa: ${this.progresso()}`);
    }
    await this.producoes.concluirOp(c.op.id);
    this.auditar({
      acao: 'op.concluir',
      usuario_id: c.operador?.id ?? null,
      entidade: 'ordem_producao',
      registro_id: c.op.id,
      depois: { op_codigo: c.op.codigo, envases: c.envasesNaOp, kg: c.kgNaOp },
    });
    await this.producoes.evento('op_concluida', {
      op_codigo: c.op.codigo,
      envases: c.envasesNaOp,
      kg: c.kgNaOp,
    });
    const progresso = this.progresso();
    this.terminarOp();
    this.avisar('info', `OP ${c.op.codigo} concluída: ${progresso}`);
  }

  /** Sai da OP (no modo por_op, o operador sai junto). */
  private terminarOp(): void {
    const porOp = this.params['operador.identificacao'] === 'por_op';
    this.ctx = porOp ? contextoVazio() : semOp(this.ctx);
    this.voltarLeitura();
  }

  /** Peso abaixo do qual a balança rearma; null: rearme desligado. */
  private pesoRearme(): number | null {
    const p = this.params['envase.peso_rearme'];
    const limite = p ?? this.balanca?.valor_frasco ?? null;
    return limite !== null && limite > 0 ? limite : null;
  }

  /**
   * Filtros de repique: o mesmo envase sinalizado de novo, ou um sinal sem a embalagem cheia
   * ter saído da balança. Devolve o motivo para ignorar, ou null se o envase conta.
   */
  private repique(): string | null {
    const agora = this.o.agora();
    const minimo = this.params['envase.intervalo_minimo_s'];
    if (minimo > 0 && this.envaseEm !== null && agora - this.envaseEm < minimo * 1000) {
      const s = ((agora - this.envaseEm) / 1000).toFixed(1).replace('.', ',');
      return `${s} s depois do anterior (mínimo ${String(minimo).replace('.', ',')} s)`;
    }
    const limite = this.pesoRearme();
    if (limite !== null && !this.rearmado) {
      return `a balança não desceu abaixo de ${String(limite).replace('.', ',')} kg desde o anterior`;
    }
    this.envaseEm = agora;
    if (limite !== null) this.rearmado = false;
    return null;
  }

  // ------------------------------------------------------------ envase

  /** Tudo lido e confirmado: só falta o DA-300 e o CLP. */
  private liberavel(): boolean {
    const c = this.ctx;
    return !!(
      c.operador &&
      c.op &&
      c.produto &&
      c.valvula &&
      c.produtoConfirmado &&
      c.embalagem &&
      c.embalagemConfirmada &&
      !this.completa()
    );
  }

  /** Plano do ERP: embalagens e kg previstos pela estrutura (ou pela quantidade da OP). */
  private plano(
    op: { quantidade: number; data_prevista: Date | null; lote_codigo: string | null },
    estrutura: ItemEstrutura[],
  ): EstadoEstacao['op_plano'] {
    const produtos = estrutura.filter((e) => e.tipo === 'granel');
    const embalagens = estrutura.filter((e) => e.tipo === 'embalagem');
    const soma = (l: ItemEstrutura[]) =>
      l.length ? l.reduce((t, e) => t + e.quantidade, 0) : null;
    const envases = soma(embalagens) ?? (op.quantidade > 0 ? op.quantidade : null);
    const peso = embalagens.length === 1 ? embalagens[0]!.peso_nominal : null;
    return {
      envases_previstos: envases,
      kg_previsto: soma(produtos) ?? (envases !== null && peso ? envases * peso : null),
      quantidade: op.quantidade,
      data_prevista: op.data_prevista ? op.data_prevista.toISOString() : null,
      lote: op.lote_codigo,
    };
  }

  /** Os envases previstos foram feitos (e o parâmetro manda bloquear). */
  private completa(): boolean {
    const previstos = this.ctx.plano?.envases_previstos;
    return (
      !!previstos && this.params['op.bloquear_ao_completar'] && this.ctx.envasesNaOp >= previstos
    );
  }

  private progresso(): string {
    const c = this.ctx;
    return `${c.envasesNaOp}/${c.plano?.envases_previstos ?? '?'} envases`;
  }

  /** Volta a etapa à leitura (Comando = 0); avaliar() prepara de novo se ainda der. */
  private voltarLeitura(): void {
    this.etapa = { tipo: 'leitura' };
    this.preparoFalhou = false;
  }

  /** Depois de cada evento: prepara, libera ou bloqueia conforme o que mudou. */
  private async avaliar(): Promise<void> {
    const e = this.etapa;
    if (!this.liberavel() || this.bloqueios.size) {
      if (e.tipo === 'leitura') return;
      this.etapa = { tipo: 'leitura' };
      if (this.bloqueios.size) {
        const motivo = [...this.bloqueios.values()].join('; ');
        await this.producoes.evento('envase_bloqueado', { motivo, etapa: e.tipo });
        this.avisar('erro', `Envase bloqueado: ${motivo}`);
      }
      return;
    }
    if (e.tipo === 'leitura') {
      if (this.preparoFalhou) return;
      const setpoint = this.ctx.embalagem!.peso_nominal!;
      // Provisório: frasco = equipamento_envase.parametros.valor_frasco (0 se ausente).
      const frasco = Number((await this.cadastro.parametrosEnvase()).valor_frasco ?? 0);
      this.etapa = { tipo: 'preparando', setpoint, frasco, desde: this.o.agora() };
      this.saidas.setpoint(setpoint, frasco);
      this.avisar('info', `Preparando o DA-300: ${setpoint} kg`);
    }
    const p = this.etapa;
    const b = this.balanca;
    if (p.tipo !== 'preparando' || !b) return;
    if (!igual(b.setpoint, p.setpoint) || !igual(b.valor_frasco, p.frasco)) return;
    this.etapa = { tipo: 'liberado', setpoint: p.setpoint, frasco: p.frasco };
    this.avisar('info', 'Liberado: envase no DA-300');
  }

  private async aoEnvase(r: Envase): Promise<void> {
    const ignorar = this.repique();
    if (ignorar) {
      await this.producoes.evento('envase_ignorado', { ...r, motivo: ignorar });
      return this.avisar('aviso', `Envase de ${r.peso_envasado} kg ignorado: ${ignorar}`);
    }
    const e = this.etapa;
    if (e.tipo !== 'liberado') {
      await this.producoes.evento('envase_fora_do_ciclo', { ...r });
      return this.avisar('aviso', `Envase de ${r.peso_envasado} kg sem liberação do sistema`);
    }
    const c = this.ctx;
    const op = c.op!;
    const produto = c.produto!;
    const embalagem = c.embalagem!;
    const fora_tolerancia = r.peso_alto ? 'alto' : r.peso_baixo ? 'baixo' : null;
    const id = await this.producoes.registrar({
      ordem_producao_id: op.id,
      op_codigo: op.codigo,
      op_manual: op.manual,
      produto_id: produto.id,
      embalagem_id: embalagem.id,
      valvula_id: c.valvula!.id,
      operador_id: c.operador!.id,
      peso_alvo: e.setpoint,
      peso_frasco: e.frasco,
      peso_envasado: r.peso_envasado,
      tempo_envase: r.tempo_envase,
      fora_tolerancia,
      // O produto sai em peso; a embalagem, uma por envase.
      consumos: [
        { produto_id: produto.id, quantidade: r.peso_envasado, unidade_medida: 'kg' },
        { produto_id: embalagem.id, quantidade: 1, unidade_medida: 'un' },
      ],
    });
    this.ultimoEnvase = {
      id,
      peso_envasado: r.peso_envasado,
      tempo_envase: r.tempo_envase,
      fora_tolerancia,
    };
    this.ctx = { ...c, envasesNaOp: c.envasesNaOp + 1, kgNaOp: c.kgNaOp + r.peso_envasado };
    this.saidas.imprimir(id, {
      producao_id: id,
      op: op.codigo,
      op_manual: op.manual ? 'sim' : 'não',
      produto: produto.codigo,
      produto_descricao: produto.descricao,
      embalagem: embalagem.codigo,
      embalagem_descricao: embalagem.descricao,
      peso_envasado: r.peso_envasado,
      tempo_envase: r.tempo_envase,
      operador: c.operador!.nome,
      data: new Date(this.o.agora()).toISOString(),
    });
    const reler = this.params['envase.reler'];
    if (reler.length) {
      this.ctx = {
        ...this.ctx,
        produtoConfirmado: this.ctx.produtoConfirmado && !reler.includes('produto'),
        embalagemConfirmada: this.ctx.embalagemConfirmada && !reler.includes('embalagem'),
      };
      this.voltarLeitura();
    }
    if (this.completa()) {
      await this.producoes.evento('op_completa', {
        op_codigo: op.codigo,
        envases: this.ctx.envasesNaOp,
        kg: this.ctx.kgNaOp,
      });
      return this.avisar('info', `OP ${op.codigo} completa: ${this.progresso()}. Conclua a OP`);
    }
    const faixa = fora_tolerancia ? ` (fora da tolerância: ${fora_tolerancia})` : '';
    this.avisar(
      fora_tolerancia ? 'aviso' : 'info',
      `Envase registrado: ${r.peso_envasado} kg${faixa}`,
    );
  }

  private aoStatus(chave: string, nome: string, conector: string, s: Status): void {
    if (s.estado === 'online' && s.equipamento === 'ok') return void this.bloqueios.delete(chave);
    const texto =
      s.estado === 'offline'
        ? `${conector} parado`
        : s.equipamento === 'sem_resposta'
          ? `${nome} sem resposta${s.erro ? ` (${s.erro})` : ''}`
          : `aguardando o ${nome}`;
    this.bloquear(chave, texto);
  }

  // ------------------------------------------------------------ apoio

  private async carregarParametros(): Promise<void> {
    try {
      this.params = await this.cadastro.parametros();
    } catch (e) {
      this.o.log.erro(`parâmetros: ${(e as Error).message}; mantidos os anteriores`);
    }
  }

  private fase(): EstadoEstacao['fase'] {
    if (this.etapa.tipo !== 'leitura') return this.etapa.tipo;
    if (!this.ctx.operador) return 'sem_operador';
    return this.liberavel() ? 'pronto' : 'lendo';
  }

  private bloquear(chave: string, texto: string): void {
    if (this.bloqueios.get(chave) === texto) return;
    this.bloqueios.set(chave, texto);
    this.o.log.erro(`bloqueio: ${texto}`);
  }

  private avisar(nivel: Nivel, texto: string): void {
    this.mensagem = { nivel, texto };
    (nivel === 'info' ? this.o.log.info : this.o.log.erro)(texto);
  }

  /** O que vai para a Central[n]: validações, válvula, Comando e os valores do DA-300. */
  private comandoClp(): { sistema: Omit<Sistema, 'lifebit'>; balanca: Da300Valores } {
    const c = this.ctx;
    const produtoOk = !!(c.op && c.produto && c.valvula && c.produtoConfirmado);
    const { valor_envasado: _, ...zerado } = da300Zerado();
    return {
      sistema: {
        validacao_operador: c.operador !== null,
        validacao_produto: produtoOk,
        validacao_embalagem: !!(c.embalagem && c.embalagemConfirmada),
        reserva01: false,
        reserva02: false,
        reserva03: false,
        comando: this.etapa.tipo === 'liberado',
        valvula_ativa: produtoOk ? c.valvula!.id_global : 0,
      },
      balanca: {
        ...(this.balanca ?? zerado),
        valor_envasado: this.ultimoEnvase?.peso_envasado ?? 0,
      },
    };
  }

  /** Roda um evento na vez dele, reavalia a liberação e publica o que mudou. */
  private async aoCancelarEnvase(p: {
    producaoId: string;
    motivo: string;
    pin: string;
    senha: string;
  }): Promise<{ ok: boolean; texto: string }> {
    const agora = this.o.agora();
    if (agora < this.pinTravadoAte) {
      const s = Math.ceil((this.pinTravadoAte - agora) / 1000);
      return { ok: false, texto: `Muitas tentativas erradas: tente de novo em ${s} s` };
    }
    const u = await this.cadastro.operadorPorPin(p.pin);
    if (!u || !u.ativo || !(await conferirSenha(p.senha, u.senha_hash))) {
      if (++this.pinFalhas >= PIN_TENTATIVAS) {
        this.pinFalhas = 0;
        this.pinTravadoAte = agora + PIN_ESPERA_MS;
      }
      this.auditar({
        acao: 'supervisor.recusado',
        usuario_id: u?.id ?? null,
        entidade: 'producao',
        registro_id: p.producaoId,
        depois: { lido: `PIN ${p.pin}`, motivo: 'PIN ou senha inválidos' },
      });
      return { ok: false, texto: 'PIN ou senha inválidos' };
    }
    this.pinFalhas = 0;
    if (!(await this.cadastro.temPermissao(u.id, 'envase.cancelar'))) {
      return { ok: false, texto: `${u.nome}: sem permissão para cancelar envase nesta estação` };
    }
    const c = await this.producoes.cancelar(p.producaoId);
    if (!c) return { ok: false, texto: 'Envase não encontrado nesta estação, ou já cancelado' };
    this.auditar({
      acao: 'envase.cancelar',
      usuario_id: u.id,
      entidade: 'producao',
      registro_id: p.producaoId,
      antes: { status: 'concluido' },
      depois: {
        status: 'cancelado',
        motivo: p.motivo,
        op_codigo: c.op_codigo,
        peso_envasado: c.peso_envasado,
      },
    });
    // Envase da OP em andamento: o contador (e o bloqueio de OP completa) volta.
    if (this.ctx.op?.codigo === c.op_codigo) {
      const feitos = await this.cadastro.envasesDaOp(c.op_codigo);
      this.ctx = { ...this.ctx, envasesNaOp: feitos.envases, kgNaOp: feitos.kg };
    }
    const texto = `Envase da OP ${c.op_codigo} cancelado por ${u.nome}`;
    this.avisar('info', texto);
    return { ok: true, texto };
  }

  /** Grava na auditoria sem segurar o ciclo; falha só vai para o log. */
  private auditar(a: Auditoria): void {
    this.producoes.auditar(a).catch((e: Error) => this.o.log.erro(`auditoria: ${e.message}`));
  }

  private executar(fn: () => Promise<void>): Promise<void> {
    const r = this.fila
      .then(fn)
      .then(() => this.avaliar())
      .then(
        () => this.publicar(),
        (e: Error) => {
          this.avisar('erro', `Erro interno: ${e.message}`);
          this.publicar();
        },
      );
    this.fila = r;
    return r;
  }

  private publicar(): void {
    const estado = this.estado;
    const chaveEstado = JSON.stringify(estado);
    if (chaveEstado !== this.ultimoEstado) {
      this.ultimoEstado = chaveEstado;
      this.saidas.estado(estado);
    }
    const cmd = this.comandoClp();
    const chaveCmd = JSON.stringify(cmd);
    const agora = this.o.agora();
    if (
      chaveCmd !== this.ultimoComando ||
      agora - this.ultimoComandoEm >= this.o.comandoIntervaloMs
    ) {
      this.ultimoComando = chaveCmd;
      this.ultimoComandoEm = agora;
      this.saidas.clp(cmd.sistema, cmd.balanca);
    }
  }
}
