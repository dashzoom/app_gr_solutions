import { silencioso, type Registro } from '@envase/conector';
import { da300Zerado, type Da300Valores, type Mensagem, type Sistema } from '@envase/shared';
import { PARAMETROS_PADRAO, type Parametros } from './parametros.js';
import type {
  Cadastro,
  EstadoEstacao,
  Operador,
  ProdutoNaValvula,
  Producoes,
  Produto,
  Reservas,
  Saidas,
  Valvula,
} from './portas.js';

type Leitura = Pick<Mensagem<'leitorLeitura'>, 'valor' | 'tipo'>;
type TipoLeitura = 'operador' | 'op' | 'produto' | 'embalagem';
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
  estrutura: Produto[] | null;
  produto: Produto | null;
  valvula: Valvula | null;
  produtoConfirmado: boolean;
  embalagem: Produto | null;
  embalagemConfirmada: boolean;
  /** Produtos para o operador escolher. */
  opcoesProduto: ProdutoNaValvula[];
  opPendente: string | null;
  envasesNaOp: number;
}

const contextoVazio = (): Contexto => ({
  operador: null,
  operadorDesde: 0,
  op: null,
  reservaOffline: false,
  estrutura: null,
  produto: null,
  valvula: null,
  produtoConfirmado: false,
  embalagem: null,
  embalagemConfirmada: false,
  opcoesProduto: [],
  opPendente: null,
  envasesNaOp: 0,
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
  private readonly bloqueios = new Map<string, string>([
    ['balanca', 'aguardando o DA-300'],
    ['clp', 'aguardando o CLP'],
  ]);
  private mensagem: EstadoEstacao['mensagem'] = null;
  private fila: Promise<unknown> = Promise.resolve();
  private ultimoEstado = '';
  private ultimoComando = '';
  private ultimoComandoEm = 0;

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

  sair(): Promise<void> {
    return this.executar(async () => {
      if (!this.ctx.operador) return this.avisar('aviso', 'Nenhum operador identificado');
      this.ctx = contextoVazio();
      this.voltarLeitura();
      this.avisar('info', 'Operador saiu');
    });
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
      ultimo_envase: this.ultimoEnvase,
      preparo_falhou: this.preparoFalhou,
      bloqueios: [...this.bloqueios.values()],
      mensagem: this.mensagem,
    };
  }

  // ------------------------------------------------------------ leituras

  private async aoLer({ valor, tipo: informado }: Leitura): Promise<void> {
    // Uma leitura nova descarta a OP manual que esperava confirmação.
    this.ctx.opPendente = null;
    const tipo = await this.classificar(valor, informado);
    if (tipo === 'desconhecido') return this.avisar('erro', `Código ${valor} não reconhecido`);
    if (tipo === 'operador') return this.lerOperador(valor);
    if (!this.ctx.operador) return this.avisar('aviso', 'Leia o crachá do operador primeiro');
    if (tipo === 'op') return this.lerOp(valor);
    if (!this.ctx.op) return this.avisar('aviso', 'Leia a OP primeiro');
    if (tipo === 'produto') return this.lerProduto(valor);
    return this.lerEmbalagem(valor);
  }

  /** A próxima leitura que o processo espera. */
  private esperado(): TipoLeitura | null {
    const c = this.ctx;
    if (!c.operador) return 'operador';
    if (!c.op) return 'op';
    if (!c.produto || !c.produtoConfirmado) return 'produto';
    if (!c.embalagem || !c.embalagemConfirmada) return 'embalagem';
    return null;
  }

  /**
   * O leitor nem sempre sabe o que leu (os formatos dos códigos ainda não estão definidos):
   * procura o código no cadastro e, se servir para mais de um tipo, fica com o esperado.
   * Código fora do cadastro, com a OP esperada, segue como OP (pode ser uma OP manual).
   */
  private async classificar(valor: string, tipo: Leitura['tipo']) {
    if (tipo !== 'desconhecido') return tipo;
    const esperado = this.esperado();
    const candidatos: TipoLeitura[] = [];
    if (await this.cadastro.operador(valor)) candidatos.push('operador');
    if (await this.cadastro.op(valor)) candidatos.push('op');
    const p = await this.cadastro.produto(valor);
    if (p?.tipo === 'produto') candidatos.push('produto');
    if (p?.tipo === 'embalagem') candidatos.push('embalagem');
    if (esperado && candidatos.includes(esperado)) return esperado;
    if (candidatos[0]) return candidatos[0];
    return esperado === 'op' ? 'op' : 'desconhecido';
  }

  private async lerOperador(codigo: string): Promise<void> {
    const u = await this.cadastro.operador(codigo);
    if (!u) return this.avisar('erro', `Crachá ${codigo} não cadastrado`);
    if (!u.ativo) return this.avisar('erro', `${u.nome}: usuário inativo`);
    if (!u.pode_operar)
      return this.avisar('erro', `${u.nome}: sem permissão para operar nesta estação`);
    await this.carregarParametros();
    const outro = this.ctx.operador?.id !== u.id;
    // Identificação a cada OP: um crachá novo começa do zero.
    if (outro && this.params['operador.identificacao'] === 'por_op') {
      this.ctx = contextoVazio();
      this.voltarLeitura();
    }
    this.ctx = { ...this.ctx, operador: u, operadorDesde: this.o.agora() };
    this.avisar('info', `Operador ${u.nome}`);
  }

  private async lerOp(codigo: string): Promise<void> {
    await this.carregarParametros();
    const c = this.ctx;
    const porTurno = this.params['operador.identificacao'] === 'por_turno';
    if (
      porTurno &&
      this.o.agora() - c.operadorDesde > this.params['operador.turno_horas'] * 3.6e6
    ) {
      this.ctx = contextoVazio();
      this.voltarLeitura();
      return this.avisar('aviso', 'Turno encerrado: leia o crachá');
    }
    if (c.op?.codigo === codigo) return this.avisar('info', `OP ${codigo} já selecionada`);
    if (c.op && !porTurno) {
      return this.avisar('erro', `Encerre a OP ${c.op.codigo} antes de iniciar outra`);
    }

    const op = await this.cadastro.op(codigo);
    if (!op) {
      if (!this.params['op.permitir_manual'])
        return this.avisar('erro', `OP ${codigo} não encontrada`);
      this.ctx.opPendente = codigo;
      return this.avisar(
        'aviso',
        `OP ${codigo} não está na integração: confirme na tela para envasar como OP manual`,
      );
    }
    if (op.data_conclusao) return this.avisar('erro', `OP ${codigo} já concluída`);
    if (!this.o.opStatusLiberados.includes(op.status)) {
      return this.avisar('erro', `OP ${codigo} com status "${op.status}", não liberada`);
    }

    // A estrutura diz o produto e a embalagem; o produto precisa estar numa válvula daqui.
    const estrutura = await this.cadastro.estrutura(op.id);
    const daEstacao = await this.cadastro.produtosDaEstacao();
    const candidatos = daEstacao.filter((pv) => estrutura.some((p) => p.id === pv.produto.id));
    if (!estrutura.some((p) => p.tipo === 'produto')) {
      return this.avisar('erro', `OP ${codigo} sem produto na estrutura`);
    }
    if (!candidatos.length) {
      return this.avisar('erro', `Nenhum produto da OP ${codigo} está nas válvulas desta estação`);
    }

    let offline = false;
    const r = await this.reservas.pedir(op.id);
    if (r === 'sem_resposta') {
      if ((await this.cadastro.reservaLocal(op.id)) !== 'minha') {
        return this.avisar(
          'erro',
          'Sem comunicação com a unidade: só OPs já reservadas para esta estação',
        );
      }
      offline = true;
    } else if (!r.concedida) {
      return this.avisar('erro', `OP ${codigo}: ${r.motivo}`);
    }

    const unico = candidatos.length === 1 ? candidatos[0]! : null;
    const embalagens = estrutura.filter((p) => p.tipo === 'embalagem');
    const embalagem = embalagens.length === 1 ? embalagens[0]! : null;
    const erroEmbalagem = embalagem && this.semPeso(embalagem);
    this.ctx = {
      ...semOp(this.ctx),
      op: { id: op.id, codigo: op.codigo, descricao: op.descricao, manual: false },
      reservaOffline: offline,
      estrutura,
      produto: unico?.produto ?? null,
      valvula: unico?.valvula ?? null,
      produtoConfirmado: !!unico && !this.params['op.confirmar_produto'],
      opcoesProduto: unico ? [] : candidatos,
      embalagem: erroEmbalagem ? null : embalagem,
      embalagemConfirmada: !!embalagem && !erroEmbalagem && !this.params['op.confirmar_embalagem'],
    };
    this.voltarLeitura();
    if (erroEmbalagem) return this.avisar('erro', erroEmbalagem);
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
    this.ctx = {
      ...semOp(this.ctx),
      op: { id: null, codigo, descricao: 'OP manual (fora da integração)', manual: true },
      opcoesProduto: daEstacao,
    };
    this.voltarLeitura();
    this.avisar('aviso', `OP ${codigo} manual: escolha o produto`);
  }

  private async lerProduto(codigo: string): Promise<void> {
    const c = this.ctx;
    const p = await this.cadastro.produto(codigo);
    if (!p || !p.ativo) return this.avisar('erro', `Produto ${codigo} não encontrado`);
    if (p.tipo !== 'produto') return this.avisar('erro', `O código ${codigo} não é de um produto`);
    if (c.estrutura && !c.estrutura.some((e) => e.id === p.id)) {
      return this.avisar('erro', `${p.descricao} não faz parte da OP ${c.op!.codigo}`);
    }
    const v = await this.cadastro.valvulaComProduto(p.id);
    if (!v) return this.avisar('erro', `${p.descricao} não está em nenhuma válvula desta estação`);
    this.ctx = { ...c, produto: p, valvula: v, produtoConfirmado: true, opcoesProduto: [] };
    this.voltarLeitura();
    this.avisar('info', `${p.descricao} na válvula ${v.nome}`);
  }

  private async lerEmbalagem(codigo: string): Promise<void> {
    const c = this.ctx;
    const p = await this.cadastro.produto(codigo);
    if (!p || !p.ativo) return this.avisar('erro', `Embalagem ${codigo} não encontrada`);
    if (p.tipo !== 'embalagem')
      return this.avisar('erro', `O código ${codigo} não é de uma embalagem`);
    if (c.estrutura && !c.estrutura.some((e) => e.id === p.id)) {
      return this.avisar('erro', `${p.descricao} não é a embalagem da OP ${c.op!.codigo}`);
    }
    const erro = this.semPeso(p);
    if (erro) return this.avisar('erro', erro);
    this.ctx = { ...c, embalagem: p, embalagemConfirmada: true };
    this.voltarLeitura();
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
    const porOp = this.params['operador.identificacao'] === 'por_op';
    this.ctx = porOp ? contextoVazio() : semOp(c);
    this.voltarLeitura();
    const n = c.envasesNaOp;
    this.avisar('info', `OP ${c.op.codigo} encerrada: ${n} ${n === 1 ? 'envase' : 'envases'}`);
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
      c.embalagemConfirmada
    );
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
    this.ctx = { ...c, envasesNaOp: c.envasesNaOp + 1 };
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
