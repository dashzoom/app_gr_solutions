import { StatusConector, silencioso, type Barramento, type Registro } from '@envase/conector';
import {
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
  /** Posição da estação na DB3 (Central[n], 1 a 16). */
  central: number;
  versao: string;
  /** Intervalo entre ciclos (ler eco + gravar Central). */
  cicloMs?: number;
  /** Publica o eco mesmo sem mudança a cada heartbeatMs. */
  heartbeatMs?: number;
  /** Sem ver o CLP zerar o LifeBit nesse tempo, o CLP é dado como parado. */
  lifebitTimeoutMs?: number;
  /** Sem comando novo do core nesse tempo, grava validações e Comando zerados. */
  comandoValidadeMs?: number;
  /** Falhas de comunicação seguidas até marcar sem_resposta. */
  falhasParaSemResposta?: number;
  log?: Registro;
  agora?: () => number;
}

interface Comando {
  central: Central;
  recebidoEm: number;
}

/**
 * conn-clp (estação): escreve a Central[n] inteira com LifeBit = 1 em ciclo, lê o
 * eco e publica. O CLP zera o LifeBit; se ele parar de zerar, o CLP está parado.
 * O core manda o conteúdo (validações, Comando, válvula, valores do DA-300) e
 * precisa repetir o comando: sem comando dentro da validade, o conector zera as
 * validações e o Comando, para a válvula não ficar liberada com o core parado.
 */
export class ConectorClp {
  private readonly o: Required<OpcoesConectorClp>;
  private readonly status: StatusConector;
  private rodando = false;
  private timer: NodeJS.Timeout | null = null;
  private cicloAtual: Promise<void> = Promise.resolve();
  private comando: Comando | null = null;
  private emSeguranca = true;
  private gravouLifebit = false;
  private primeiraGravacao: number | null = null;
  private ultimoZero: number | null = null;
  private ultimoEco = '';
  private ultimaPublicacao = 0;

  constructor(
    private readonly clp: Clp,
    private readonly mqtt: Barramento,
    opcoes: OpcoesConectorClp,
  ) {
    this.o = {
      cicloMs: 100,
      heartbeatMs: 1000,
      lifebitTimeoutMs: 1000,
      comandoValidadeMs: 3000,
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
      status: topicos.status(e, 'clp'),
    };
  }

  async iniciar(): Promise<void> {
    await this.mqtt.assinar(this.topicos.comando, (p) => this.aoComando(p));
    this.rodando = true;
    this.agendar(0);
  }

  async parar(): Promise<void> {
    this.rodando = false;
    if (this.timer) clearTimeout(this.timer);
    await this.cicloAtual;
  }

  publicarStatus(): Promise<void> {
    return this.status.publicar();
  }

  /** Um ciclo (exposto para os testes). */
  async ciclo(): Promise<void> {
    const n = this.o.central;
    let eco: Central;
    try {
      eco = decodificarCentral(await this.clp.lerCentral(n));
      // LifeBit em 0 depois de uma gravação nossa = o CLP varreu e zerou.
      if (this.gravouLifebit && !eco.sistema.lifebit) this.ultimoZero = this.o.agora();
      await this.clp.gravarCentral(n, codificarCentral(this.aGravar()));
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
    await this.publicarEco(eco, clpVivo);
  }

  /** A Central a gravar: o último comando, se ainda válido; senão, a segura. */
  private aGravar(): Central {
    const c = this.comando;
    const valido = c !== null && this.o.agora() - c.recebidoEm <= this.o.comandoValidadeMs;
    if (valido !== !this.emSeguranca) {
      this.emSeguranca = !valido;
      if (this.emSeguranca && c) {
        this.o.log.erro('sem comando do core dentro da validade: validações e Comando zerados');
      }
    }
    if (valido)
      return { balanca: c.central.balanca, sistema: { ...c.central.sistema, lifebit: true } };
    return {
      balanca: c?.central.balanca ?? da300Zerado(),
      sistema: { ...sistemaZerado(), lifebit: true },
    };
  }

  private agendar(ms: number): void {
    if (!this.rodando) return;
    this.timer = setTimeout(() => {
      this.cicloAtual = this.ciclo()
        .catch((e: Error) => this.o.log.erro(`ciclo: ${e.message}`))
        .finally(() => this.agendar(this.o.cicloMs));
    }, ms);
  }

  private async publicarEco(eco: Central, conectado: boolean): Promise<void> {
    // O LifeBit muda a cada ciclo: fica fora da comparação, senão publicaria sempre.
    const chave = JSON.stringify([conectado, eco.balanca, { ...eco.sistema, lifebit: null }]);
    const agora = this.o.agora();
    if (chave === this.ultimoEco && agora - this.ultimaPublicacao < this.o.heartbeatMs) return;
    const msg: Mensagem<'clpEstado'> = mensagens.clpEstado.parse({
      ts: agora,
      msg_id: uuidv7(),
      conectado,
      central: this.o.central,
      balanca: eco.balanca,
      sistema: eco.sistema,
    });
    await this.mqtt.publicar(this.topicos.estado, msg, { qos: 0 });
    this.ultimoEco = chave;
    this.ultimaPublicacao = agora;
  }

  private aoComando(payload: Buffer): void {
    let json: unknown;
    try {
      json = JSON.parse(payload.toString('utf8'));
    } catch {
      this.o.log.erro('comando: payload não é JSON');
      return;
    }
    const r = mensagens.clpCmdEnvase.safeParse(json);
    if (!r.success) {
      this.o.log.erro(`comando inválido: ${r.error.message}`);
      return;
    }
    this.comando = {
      central: { balanca: r.data.balanca, sistema: { ...r.data.sistema, lifebit: true } },
      recebidoEm: this.o.agora(),
    };
  }
}
