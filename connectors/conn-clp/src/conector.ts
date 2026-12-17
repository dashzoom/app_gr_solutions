import { StatusConector, silencioso, type Barramento, type Registro } from '@envase/conector';
import {
  centralZerada,
  codificarCentral,
  da300Zerado,
  decodificarCentral,
  mensagens,
  sistemaZerado,
  topicos,
  uuidv7,
  type Central,
  type EstacaoRef,
  type Mensagem,
} from '@envase/shared';
import type { Clp } from './clp.js';

export interface OpcoesConectorClp {
  estacao: EstacaoRef;
  versao: string;
  /** Sem configuração do CLP (clp/config) nesse tempo desde o início, status sem_resposta. */
  configEsperaMs?: number;
  /** Intervalo entre ciclos (ler eco + gravar Central). */
  cicloMs?: number;
  /** Publica o eco mesmo sem mudança a cada heartbeatMs. */
  heartbeatMs?: number;
  /** Sem ver o CLP zerar o LifeBit nesse tempo, o CLP é dado como parado. */
  lifebitTimeoutMs?: number;
  /** Sem comando novo do core nesse tempo, grava validações e Comando zerados. */
  comandoValidadeMs?: number;
  /** Sem estado novo do DA-300 (conn-envase) nesse tempo, grava os valores da balança zerados. */
  balancaValidadeMs?: number;
  /** Falhas de comunicação seguidas até marcar sem_resposta. */
  falhasParaSemResposta?: number;
  log?: Registro;
  agora?: () => number;
}

interface Comando {
  sistema: Central['sistema'];
  recebidoEm: number;
}

type EstadoDa300 = Mensagem<'balancaEstado'>['valores'];

/** O CLP e a Central da estação, como o core os lê do cadastro. */
export type ConfigClp = NonNullable<Mensagem<'clpConfig'>['clp']>;
/** Cria o acesso ao CLP de uma configuração (o conector troca quando o cadastro muda). */
export type FabricaClp = (c: ConfigClp) => Clp;

/**
 * conn-clp (estação): escreve a Central[n] inteira com LifeBit = 1 em ciclo, lê o
 * eco e publica. O CLP zera o LifeBit; se ele parar de zerar, o CLP está parado.
 * O CLP (endereço, DB) e a Central vêm do cadastro da estação, pelo core (clp/config,
 * retido): mudou o cadastro, o conector deixa a Central antiga segura e passa à nova; sem
 * CLP no cadastro, não grava em nenhuma Central.
 * Os valores do DA-300 vêm direto do conn-envase e vão ao CLP a cada ciclo, com ou sem
 * o core (o CLP faz as verificações dele com eles); sem estado novo do DA-300 dentro da
 * validade, vão zerados. O core manda validações, Comando e válvula e precisa repetir o
 * comando: sem comando dentro da validade, o conector zera as validações e o Comando,
 * para a válvula não ficar liberada com o core parado.
 */
export class ConectorClp {
  private readonly o: Required<OpcoesConectorClp>;
  private readonly status: StatusConector;
  private rodando = false;
  private timer: NodeJS.Timeout | null = null;
  private cicloAtual: Promise<void> = Promise.resolve();
  private comando: Comando | null = null;
  private emSeguranca = true;
  private da300: { valores: EstadoDa300; recebidoEm: number } | null = null;
  /** Último valor envasado lido pelo conn-envase (fica até o próximo envase). */
  private valorEnvasado = 0;
  private balancaValida = false;
  private clp: Clp | null = null;
  private config: ConfigClp | null = null;
  /** Configuração recebida, aplicada no próximo ciclo (undefined: nada novo). */
  private novaConfig: ConfigClp | null | undefined = undefined;
  private recebeuConfig = false;
  private inicio: number | null = null;
  private gravouLifebit = false;
  private primeiraGravacao: number | null = null;
  private ultimoZero: number | null = null;
  private ultimoEco = '';
  private ultimaPublicacao = 0;

  constructor(
    private readonly fabrica: FabricaClp,
    private readonly mqtt: Barramento,
    opcoes: OpcoesConectorClp,
  ) {
    this.o = {
      configEsperaMs: 3000,
      cicloMs: 100,
      heartbeatMs: 1000,
      lifebitTimeoutMs: 1000,
      comandoValidadeMs: 3000,
      balancaValidadeMs: 3000,
      falhasParaSemResposta: 3,
      log: silencioso,
      agora: Date.now,
      ...opcoes,
    };
    this.status = new StatusConector({
      mqtt,
      topico: this.topicos.status,
      versao: this.o.versao,
      nome: 'CLP',
      falhasParaSemResposta: this.o.falhasParaSemResposta,
      log: this.o.log,
      agora: this.o.agora,
    });
  }

  get topicos() {
    const e = this.o.estacao;
    return {
      estado: topicos.clpEstado(e),
      comando: topicos.clpCmdEnvase(e),
      config: topicos.clpConfig(e),
      balancaEstado: topicos.balancaEstado(e),
      balancaEnvase: topicos.balancaEnvase(e),
      status: topicos.status(e, 'clp'),
    };
  }

  async iniciar(): Promise<void> {
    await this.mqtt.assinar(this.topicos.config, (p) => this.aoConfig(p));
    await this.mqtt.assinar(this.topicos.comando, (p) => this.aoComando(p));
    await this.mqtt.assinar(this.topicos.balancaEstado, (p) => this.aoEstadoDa300(p));
    await this.mqtt.assinar(this.topicos.balancaEnvase, (p) => this.aoEnvase(p));
    this.rodando = true;
    this.agendar(0);
  }

  async parar(): Promise<void> {
    this.rodando = false;
    if (this.timer) clearTimeout(this.timer);
    await this.cicloAtual;
  }

  /** Para e fecha a conexão com o CLP. */
  async encerrar(): Promise<void> {
    await this.parar();
    await this.clp?.fechar().catch(() => undefined);
  }

  /** O CLP e a Central em uso (null: sem CLP no cadastro ou ainda sem configuração). */
  get configAtual(): ConfigClp | null {
    return this.config;
  }

  publicarStatus(): Promise<void> {
    return this.status.publicar();
  }

  /** Um ciclo (exposto para os testes). */
  async ciclo(): Promise<void> {
    if (this.novaConfig !== undefined) {
      const c = this.novaConfig;
      this.novaConfig = undefined;
      await this.trocarClp(c);
    }
    this.inicio ??= this.o.agora();
    const clp = this.clp;
    const cfg = this.config;
    if (!clp || !cfg) {
      if (this.recebeuConfig || this.o.agora() - this.inicio >= this.o.configEsperaMs)
        await this.status.semResposta('estação sem CLP e Central no cadastro');
      return;
    }
    const n = cfg.central;
    let eco: Central;
    try {
      eco = decodificarCentral(await clp.lerCentral(n));
      // LifeBit em 0 depois de uma gravação nossa = o CLP varreu e zerou.
      if (this.gravouLifebit && !eco.sistema.lifebit) this.ultimoZero = this.o.agora();
      await clp.gravarCentral(n, codificarCentral(this.aGravar()));
    } catch (e) {
      await this.status.falhou(e);
      return;
    }
    const agora = this.o.agora();
    this.gravouLifebit = true;
    this.primeiraGravacao ??= agora;
    const desde = this.ultimoZero ?? this.primeiraGravacao;
    const clpVivo = agora - desde <= this.o.lifebitTimeoutMs;
    if (clpVivo) await this.status.ok();
    else await this.status.semResposta('o CLP não zera o LifeBit (em STOP?)');
    await this.publicarEco(eco, clpVivo, n);
  }

  /** Passa ao CLP e à Central do cadastro; a Central antiga fica segura (zerada). */
  private async trocarClp(c: ConfigClp | null): Promise<void> {
    if (JSON.stringify(c) === JSON.stringify(this.config)) return;
    const antigo = this.clp;
    const antes = this.config;
    if (antigo && antes) {
      await antigo
        .gravarCentral(antes.central, codificarCentral(centralZerada()))
        .catch(() => undefined);
      await antigo.fechar().catch(() => undefined);
    }
    this.clp = c ? this.fabrica(c) : null;
    this.config = c;
    this.gravouLifebit = false;
    this.primeiraGravacao = null;
    this.ultimoZero = null;
    this.ultimoEco = '';
    this.o.log.info(
      c
        ? `CLP ${c.endereco} DB${c.db}, Central[${c.central}] (cadastro da estação)`
        : 'sem CLP e Central no cadastro da estação: nada é gravado no CLP',
    );
  }

  /** A Central a gravar: o último comando, se ainda válido (senão, a segura), e o DA-300. */
  private aGravar(): Central {
    const c = this.comando;
    const valido = c !== null && this.o.agora() - c.recebidoEm <= this.o.comandoValidadeMs;
    if (valido !== !this.emSeguranca) {
      this.emSeguranca = !valido;
      if (this.emSeguranca && c) {
        this.o.log.erro('sem comando do core dentro da validade: validações e Comando zerados');
      }
    }
    const balanca = this.balanca();
    if (valido) return { balanca, sistema: { ...c.sistema, lifebit: true } };
    return { balanca, sistema: { ...sistemaZerado(), lifebit: true } };
  }

  /** Os valores do DA-300 como o conn-envase os leu; zerados se ele parou de mandar. */
  private balanca(): Central['balanca'] {
    const d = this.da300;
    const valida = d !== null && this.o.agora() - d.recebidoEm <= this.o.balancaValidadeMs;
    if (valida !== this.balancaValida) {
      this.balancaValida = valida;
      if (valida) this.o.log.info('DA-300: valores da balança indo ao CLP');
      else if (d) this.o.log.erro('sem estado do DA-300 dentro da validade: balança zerada no CLP');
    }
    if (!valida) return da300Zerado();
    return { ...d.valores, valor_envasado: this.valorEnvasado };
  }

  private agendar(ms: number): void {
    if (!this.rodando) return;
    this.timer = setTimeout(() => {
      this.cicloAtual = this.ciclo()
        .catch((e: Error) => this.o.log.erro(`ciclo: ${e.message}`))
        .finally(() => this.agendar(this.o.cicloMs));
    }, ms);
  }

  private async publicarEco(eco: Central, conectado: boolean, central: number): Promise<void> {
    // O LifeBit muda a cada ciclo: fica fora da comparação, senão publicaria sempre.
    const chave = JSON.stringify([conectado, eco.balanca, { ...eco.sistema, lifebit: null }]);
    const agora = this.o.agora();
    if (chave === this.ultimoEco && agora - this.ultimaPublicacao < this.o.heartbeatMs) return;
    const msg: Mensagem<'clpEstado'> = mensagens.clpEstado.parse({
      ts: agora,
      msg_id: uuidv7(),
      conectado,
      central,
      balanca: eco.balanca,
      sistema: eco.sistema,
    });
    await this.mqtt.publicar(this.topicos.estado, msg, { qos: 0 });
    this.ultimoEco = chave;
    this.ultimaPublicacao = agora;
  }

  private aoConfig(payload: Buffer): void {
    const r = this.ler(payload, 'configuração do CLP', mensagens.clpConfig);
    if (!r) return;
    this.recebeuConfig = true;
    this.novaConfig = r.clp;
  }

  private aoComando(payload: Buffer): void {
    const r = this.ler(payload, 'comando', mensagens.clpCmdEnvase);
    if (r) this.comando = { sistema: { ...r.sistema, lifebit: true }, recebidoEm: this.o.agora() };
  }

  private aoEstadoDa300(payload: Buffer): void {
    const r = this.ler(payload, 'estado do DA-300', mensagens.balancaEstado);
    if (r) this.da300 = { valores: r.valores, recebidoEm: this.o.agora() };
  }

  private aoEnvase(payload: Buffer): void {
    const r = this.ler(payload, 'envase', mensagens.balancaEnvase);
    if (r) this.valorEnvasado = r.peso_envasado;
  }

  private ler<T>(
    payload: Buffer,
    nome: string,
    esquema: {
      safeParse(v: unknown): { success: true; data: T } | { success: false; error: Error };
    },
  ): T | null {
    let json: unknown;
    try {
      json = JSON.parse(payload.toString('utf8'));
    } catch {
      this.o.log.erro(`${nome}: payload não é JSON`);
      return null;
    }
    const r = esquema.safeParse(json);
    if (!r.success) {
      this.o.log.erro(`${nome} inválido: ${r.error.message}`);
      return null;
    }
    return r.data;
  }
}
