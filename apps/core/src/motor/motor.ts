import { silencioso, type Registro } from '@envase/conector';
import { da300Zerado, type Da300Valores, type Mensagem, type Sistema } from '@envase/shared';
import type {
  Cadastro,
  EstadoEstacao,
  Operador,
  OrdemProducao,
  Producoes,
  Produto,
  Reservas,
  Saidas,
  Valvula,
} from './portas.js';

type Leitura = Pick<Mensagem<'leitorLeitura'>, 'valor' | 'tipo'>;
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
  /** Leituras refeitas depois de cada envase (as outras continuam valendo). */
  relerAposEnvase?: ('produto' | 'embalagem')[];
  /** Tempo para o DA-300 mostrar o setpoint e o frasco pedidos. */
  preparoTimeoutMs?: number;
  /** Envase liberado sem conclusão nesse tempo vira falha. */
  envaseTimeoutMs?: number;
  /** Repete o comando ao conn-clp nesse intervalo (ele zera tudo após 3 s sem comando). */
  comandoIntervaloMs?: number;
  log?: Registro;
  agora?: () => number;
}

interface Contexto {
  operador: Operador | null;
  op: OrdemProducao | null;
  reservaOffline: boolean;
  produto: Produto | null;
  valvula: Valvula | null;
  embalagem: Produto | null;
}

const contextoVazio = (): Contexto => ({
  operador: null,
  op: null,
  reservaOffline: false,
  produto: null,
  valvula: null,
  embalagem: null,
});

type Etapa =
  | { tipo: 'leitura' }
  | { tipo: 'preparando'; setpoint: number; frasco: number; desde: number }
  | {
      tipo: 'envasando';
      setpoint: number;
      frasco: number;
      producaoId: string;
      desde: number;
    };

const igual = (a: number, b: number) => Math.abs(a - b) < 0.0005;

/**
 * Ciclo de envase da estação (seção "Fluxos de dados" do doc):
 * crachá → OP (com reserva na unidade) → produto (na estrutura e numa válvula da
 * estação) → embalagem (na estrutura) → confirmação → setpoint e frasco no DA-300
 * → Comando = 1 no CLP → o DA-300 envasa e corta → registro e etiqueta.
 *
 * As validações ligam os bits da Central[n] conforme acontecem; o Comando só vai a
 * 1 com o DA-300 já mostrando o setpoint pedido. Eventos são tratados um de cada
 * vez, na ordem de chegada.
 */
export class MotorEnvase {
  private readonly o: Required<OpcoesMotor>;
  private ctx = contextoVazio();
  private etapa: Etapa = { tipo: 'leitura' };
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
      relerAposEnvase: [],
      preparoTimeoutMs: 5000,
      envaseTimeoutMs: 300_000,
      comandoIntervaloMs: 500,
      log: silencioso,
      agora: Date.now,
      ...opcoes,
    };
  }

  // ------------------------------------------------------------ entradas

  ler(l: Leitura): Promise<void> {
    return this.executar(() => this.aoLer(l));
  }

  confirmar(): Promise<void> {
    return this.executar(() => this.aoConfirmar());
  }

  cancelar(): Promise<void> {
    return this.executar(() => this.aoCancelar());
  }

  sair(): Promise<void> {
    return this.executar(async () => {
      if (this.etapa.tipo !== 'leitura') {
        return this.avisar('aviso', 'Termine ou cancele o envase antes de sair');
      }
      this.ctx = contextoVazio();
      this.avisar('info', 'Operador saiu');
    });
  }

  estadoBalanca(v: EstadoBalanca): Promise<void> {
    return this.executar(async () => {
      this.balanca = v;
      if (v.alarme) {
        this.bloquear('alarme', `DA-300 em alarme ${v.alarme}`);
        if (this.etapa.tipo === 'envasando') await this.falhar(`DA-300 em alarme ${v.alarme}`);
      } else {
        this.bloqueios.delete('alarme');
      }
      await this.talvezLiberar();
    });
  }

  statusBalanca(s: Status): Promise<void> {
    return this.executar(() => this.aoStatus('balanca', 'DA-300', 'conn-envase', s));
  }

  statusClp(s: Status): Promise<void> {
    return this.executar(() => this.aoStatus('clp', 'CLP', 'conn-clp', s));
  }

  estadoClp(eco: Pick<Mensagem<'clpEstado'>, 'conectado'>): Promise<void> {
    return this.executar(async () => {
      if (eco.conectado) return void this.bloqueios.delete('lifebit');
      this.bloquear('lifebit', 'o CLP não responde ao LifeBit');
      if (this.etapa.tipo === 'envasando') await this.falhar('o CLP não responde ao LifeBit');
    });
  }

  envaseConcluido(e: Envase): Promise<void> {
    return this.executar(() => this.aoEnvase(e));
  }

  /** Timeouts e repetição do comando ao CLP; chamar a cada ~100 ms. */
  tick(): Promise<void> {
    return this.executar(async () => {
      const agora = this.o.agora();
      const e = this.etapa;
      if (e.tipo === 'preparando' && agora - e.desde > this.o.preparoTimeoutMs) {
        this.etapa = { tipo: 'leitura' };
        this.avisar('erro', 'O DA-300 não confirmou o setpoint; tente de novo');
        await this.producoes.evento('preparo_sem_confirmacao', {
          setpoint: e.setpoint,
          valor_frasco: e.frasco,
        });
      } else if (e.tipo === 'envasando' && agora - e.desde > this.o.envaseTimeoutMs) {
        await this.falhar(`envase sem conclusão em ${Math.round(this.o.envaseTimeoutMs / 1000)} s`);
      }
    });
  }

  /** O estado atual, como vai para as telas. */
  get estado(): EstadoEstacao {
    const c = this.ctx;
    const e = this.etapa;
    return {
      fase: this.fase(),
      operador: c.operador && { codigo: c.operador.codigo, descricao: c.operador.nome },
      op: c.op && { codigo: c.op.codigo, descricao: c.op.status },
      produto: c.produto && { codigo: c.produto.codigo, descricao: c.produto.descricao },
      embalagem: c.embalagem && { codigo: c.embalagem.codigo, descricao: c.embalagem.descricao },
      valvula: c.valvula && { id_global: c.valvula.id_global, nome: c.valvula.nome },
      reserva_offline: c.reservaOffline,
      setpoint: e.tipo === 'leitura' ? (this.balanca?.setpoint ?? null) : e.setpoint,
      valor_frasco: e.tipo === 'leitura' ? (this.balanca?.valor_frasco ?? null) : e.frasco,
      peso_balanca: this.balanca?.peso_balanca ?? null,
      producao_id: e.tipo === 'envasando' ? e.producaoId : null,
      ultimo_envase: this.ultimoEnvase,
      bloqueios: [...this.bloqueios.values()],
      mensagem: this.mensagem,
    };
  }

  // ------------------------------------------------------------ leituras

  private async aoLer({ valor, tipo }: Leitura): Promise<void> {
    if (this.etapa.tipo !== 'leitura') {
      return this.avisar('aviso', 'Leitura ignorada durante o envase');
    }
    if (tipo === 'desconhecido') return this.avisar('erro', `Código ${valor} não reconhecido`);
    if (tipo === 'operador') return this.lerOperador(valor);
    if (!this.ctx.operador) return this.avisar('aviso', 'Leia o crachá do operador primeiro');
    if (tipo === 'op') return this.lerOp(valor);
    if (!this.ctx.op) return this.avisar('aviso', 'Leia a OP primeiro');
    if (tipo === 'produto') return this.lerProduto(valor);
    return this.lerEmbalagem(valor);
  }

  private async lerOperador(codigo: string): Promise<void> {
    const u = await this.cadastro.operador(codigo);
    if (!u) return this.avisar('erro', `Crachá ${codigo} não cadastrado`);
    if (!u.ativo) return this.avisar('erro', `${u.nome}: usuário inativo`);
    if (!u.pode_operar)
      return this.avisar('erro', `${u.nome}: sem permissão para operar nesta estação`);
    this.ctx.operador = u;
    this.avisar('info', `Operador ${u.nome}`);
  }

  private async lerOp(codigo: string): Promise<void> {
    const op = await this.cadastro.op(codigo);
    if (!op) return this.avisar('erro', `OP ${codigo} não encontrada`);
    if (op.data_conclusao) return this.avisar('erro', `OP ${codigo} já concluída`);
    if (!this.o.opStatusLiberados.includes(op.status)) {
      return this.avisar('erro', `OP ${codigo} com status "${op.status}", não liberada`);
    }
    if (this.ctx.op?.id === op.id) return this.avisar('info', `OP ${codigo} já selecionada`);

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
    // Outra OP: produto e embalagem dependem dela e são lidos de novo.
    this.ctx = {
      ...this.ctx,
      op,
      reservaOffline: offline,
      produto: null,
      valvula: null,
      embalagem: null,
    };
    this.avisar(
      offline ? 'aviso' : 'info',
      offline ? `OP ${codigo} (reserva local, unidade sem resposta)` : `OP ${codigo} reservada`,
    );
  }

  private async lerProduto(codigo: string): Promise<void> {
    const op = this.ctx.op!;
    const p = await this.cadastro.produto(codigo);
    if (!p || !p.ativo) return this.avisar('erro', `Produto ${codigo} não encontrado`);
    if (p.tipo !== 'produto') return this.avisar('erro', `O código ${codigo} não é de um produto`);
    if (!(await this.cadastro.naEstrutura(op.id, p.id))) {
      return this.avisar('erro', `${p.descricao} não faz parte da OP ${op.codigo}`);
    }
    const v = await this.cadastro.valvulaComProduto(p.id);
    if (!v) return this.avisar('erro', `${p.descricao} não está em nenhuma válvula desta estação`);
    this.ctx = { ...this.ctx, produto: p, valvula: v };
    this.avisar('info', `${p.descricao} na válvula ${v.nome}`);
  }

  private async lerEmbalagem(codigo: string): Promise<void> {
    const op = this.ctx.op!;
    const p = await this.cadastro.produto(codigo);
    if (!p || !p.ativo) return this.avisar('erro', `Embalagem ${codigo} não encontrada`);
    if (p.tipo !== 'embalagem')
      return this.avisar('erro', `O código ${codigo} não é de uma embalagem`);
    if (!(await this.cadastro.naEstrutura(op.id, p.id))) {
      return this.avisar('erro', `${p.descricao} não é a embalagem da OP ${op.codigo}`);
    }
    this.ctx = { ...this.ctx, embalagem: p };
    this.avisar('info', `Embalagem ${p.descricao}`);
  }

  // ------------------------------------------------------------ envase

  private async aoConfirmar(): Promise<void> {
    if (this.etapa.tipo !== 'leitura') return this.avisar('aviso', 'Envase já em andamento');
    if (this.fase() !== 'pronto') return this.avisar('aviso', 'Faltam leituras para iniciar');
    if (this.bloqueios.size) {
      return this.avisar(
        'erro',
        `Não é possível iniciar: ${[...this.bloqueios.values()].join('; ')}`,
      );
    }
    const emb = this.ctx.embalagem!;
    if (emb.peso_nominal === null || !(emb.peso_nominal > 0)) {
      return this.avisar('erro', `Embalagem ${emb.codigo} sem peso nominal cadastrado`);
    }
    // Provisório até definir a receita: setpoint = peso nominal da embalagem;
    // frasco = equipamento_envase.parametros.valor_frasco (0 se ausente).
    const frasco = Number((await this.cadastro.parametrosEnvase()).valor_frasco ?? 0);
    const setpoint = emb.peso_nominal;
    this.etapa = { tipo: 'preparando', setpoint, frasco, desde: this.o.agora() };
    this.saidas.setpoint(setpoint, frasco);
    this.avisar('info', `Preparando o DA-300: ${setpoint} kg`);
    await this.talvezLiberar();
  }

  /** Com o DA-300 já mostrando setpoint e frasco pedidos: abre a produção e libera. */
  private async talvezLiberar(): Promise<void> {
    const e = this.etapa;
    const b = this.balanca;
    if (e.tipo !== 'preparando' || !b) return;
    if (!igual(b.setpoint, e.setpoint) || !igual(b.valor_frasco, e.frasco)) return;
    if (this.bloqueios.size) return;
    const c = this.ctx;
    const producaoId = await this.producoes.abrir({
      ordem_producao_id: c.op!.id,
      produto_id: c.produto!.id,
      embalagem_id: c.embalagem!.id,
      valvula_id: c.valvula!.id,
      operador_id: c.operador!.id,
      peso_alvo: e.setpoint,
      peso_frasco: e.frasco,
    });
    this.etapa = { ...e, tipo: 'envasando', producaoId, desde: this.o.agora() };
    this.avisar('info', 'Envase liberado: inicie no DA-300');
  }

  private async aoEnvase(r: Envase): Promise<void> {
    const e = this.etapa;
    if (e.tipo !== 'envasando') {
      await this.producoes.evento('envase_fora_do_ciclo', { ...r });
      return this.avisar('aviso', `Envase de ${r.peso_envasado} kg sem liberação do sistema`);
    }
    const fora_tolerancia = r.peso_alto ? 'alto' : r.peso_baixo ? 'baixo' : null;
    await this.producoes.concluir(e.producaoId, {
      peso_envasado: r.peso_envasado,
      tempo_envase: r.tempo_envase,
      fora_tolerancia,
    });
    this.ultimoEnvase = {
      peso_envasado: r.peso_envasado,
      tempo_envase: r.tempo_envase,
      fora_tolerancia,
    };
    const c = this.ctx;
    this.saidas.imprimir(e.producaoId, {
      op: c.op!.codigo,
      produto: c.produto!.codigo,
      produto_descricao: c.produto!.descricao,
      embalagem: c.embalagem!.codigo,
      peso_envasado: r.peso_envasado,
      operador: c.operador!.nome,
      data: new Date(this.o.agora()).toISOString(),
    });
    this.etapa = { tipo: 'leitura' };
    for (const campo of this.o.relerAposEnvase) {
      this.ctx = { ...this.ctx, [campo]: null, ...(campo === 'produto' ? { valvula: null } : {}) };
    }
    const faixa = fora_tolerancia ? ` (fora da tolerância: ${fora_tolerancia})` : '';
    this.avisar(
      fora_tolerancia ? 'aviso' : 'info',
      `Envase concluído: ${r.peso_envasado} kg${faixa}`,
    );
  }

  private async aoCancelar(): Promise<void> {
    const e = this.etapa;
    if (e.tipo === 'leitura') return this.avisar('aviso', 'Nenhum envase em andamento');
    this.etapa = { tipo: 'leitura' };
    if (e.tipo === 'envasando') {
      await this.producoes.encerrar(e.producaoId, 'cancelado');
      await this.producoes.evento('envase_cancelado', { producao_id: e.producaoId });
    }
    this.avisar('aviso', 'Envase cancelado');
  }

  private async falhar(motivo: string): Promise<void> {
    const e = this.etapa;
    if (e.tipo !== 'envasando') return;
    this.etapa = { tipo: 'leitura' };
    await this.producoes.encerrar(e.producaoId, 'falha');
    await this.producoes.evento('envase_falha', { producao_id: e.producaoId, motivo });
    this.avisar('erro', `Envase interrompido: ${motivo}`);
  }

  private async aoStatus(chave: string, nome: string, conector: string, s: Status): Promise<void> {
    if (s.estado === 'online' && s.equipamento === 'ok') return void this.bloqueios.delete(chave);
    const texto =
      s.estado === 'offline'
        ? `${conector} parado`
        : s.equipamento === 'sem_resposta'
          ? `${nome} sem resposta${s.erro ? ` (${s.erro})` : ''}`
          : `aguardando o ${nome}`;
    this.bloquear(chave, texto);
    if (this.etapa.tipo === 'envasando') await this.falhar(texto);
  }

  // ------------------------------------------------------------ apoio

  private fase(): EstadoEstacao['fase'] {
    if (this.etapa.tipo !== 'leitura') return this.etapa.tipo;
    const c = this.ctx;
    if (!c.operador) return 'sem_operador';
    return c.op && c.produto && c.embalagem ? 'pronto' : 'lendo';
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
    const { valor_envasado: _, ...zerado } = da300Zerado();
    return {
      sistema: {
        validacao_operador: c.operador !== null,
        validacao_produto: c.op !== null && c.produto !== null,
        validacao_embalagem: c.embalagem !== null,
        reserva01: false,
        reserva02: false,
        reserva03: false,
        comando: this.etapa.tipo === 'envasando',
        valvula_ativa: c.valvula?.id_global ?? 0,
      },
      balanca: {
        ...(this.balanca ?? zerado),
        valor_envasado: this.ultimoEnvase?.peso_envasado ?? 0,
      },
    };
  }

  /** Roda um evento na vez dele e publica o que mudou. */
  private executar(fn: () => Promise<void>): Promise<void> {
    const r = this.fila.then(fn).then(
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
