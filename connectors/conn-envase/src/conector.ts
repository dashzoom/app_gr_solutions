import { mensagens, topicos, uuidv7, type EstacaoRef, type Mensagem } from '@envase/shared';
import type { Da300, Da300Estado } from './da300.js';

/** O broker MQTT (mqtt.js em produção, um falso nos testes). */
export interface Barramento {
  publicar(
    topico: string,
    payload: unknown,
    opcoes?: { qos?: 0 | 1; retain?: boolean },
  ): Promise<void>;
  assinar(topico: string, fn: (payload: Buffer) => void): Promise<void>;
}

export interface Registro {
  info(msg: string): void;
  erro(msg: string): void;
}

export interface OpcoesConector {
  estacao: EstacaoRef;
  versao: string;
  /** Intervalo entre leituras do DA-300. */
  cicloMs?: number;
  /** Publica o estado mesmo sem mudança a cada heartbeatMs. */
  heartbeatMs?: number;
  /** Falhas seguidas até marcar o equipamento como sem resposta. */
  falhasParaSemResposta?: number;
  log?: Registro;
  agora?: () => number;
}

type Equipamento = 'ok' | 'sem_resposta';

const silencioso: Registro = { info: () => {}, erro: () => {} };

/**
 * conn-envase: lê o DA-300 em ciclo e publica estado e envases; aplica o
 * setpoint pedido pelo core. O DA-300 decide o corte; aqui só se lê e se repassa.
 */
export class ConectorEnvase {
  private readonly o: Required<OpcoesConector>;
  private rodando = false;
  private timer: NodeJS.Timeout | null = null;
  private cicloAtual: Promise<void> = Promise.resolve();
  private falhas = 0;
  private equipamento: Equipamento | null = null;
  private ultimoErro: string | undefined;
  private ultimoEstado = '';
  private ultimaPublicacao = 0;

  constructor(
    private readonly da300: Da300,
    private readonly mqtt: Barramento,
    opcoes: OpcoesConector,
  ) {
    this.o = {
      cicloMs: 50,
      heartbeatMs: 1000,
      falhasParaSemResposta: 3,
      log: silencioso,
      agora: Date.now,
      ...opcoes,
    };
  }

  get topicos() {
    const e = this.o.estacao;
    return {
      estado: topicos.balancaEstado(e),
      envase: topicos.balancaEnvase(e),
      setpoint: topicos.balancaCmdSetpoint(e),
      status: topicos.status(e, 'balanca'),
    };
  }

  async iniciar(): Promise<void> {
    await this.mqtt.assinar(this.topicos.setpoint, (p) => void this.aoComando(p));
    this.rodando = true;
    this.agendar(0);
  }

  async parar(): Promise<void> {
    this.rodando = false;
    if (this.timer) clearTimeout(this.timer);
    await this.cicloAtual;
  }

  /** Um ciclo de leitura (exposto para os testes). */
  async ciclo(): Promise<void> {
    let estado: Da300Estado;
    try {
      estado = await this.da300.lerEstado();
      if (estado.fim_envase_apos_leitura) {
        const peso = await this.da300.lerEnvasado();
        await this.publicarEnvase(peso, estado);
        estado = { ...estado, fim_envase_apos_leitura: false };
      }
    } catch (e) {
      await this.registrarFalha(e);
      return;
    }
    this.falhas = 0;
    await this.marcarEquipamento('ok');
    await this.publicarEstado(estado);
  }

  private agendar(ms: number): void {
    if (!this.rodando) return;
    this.timer = setTimeout(() => {
      this.cicloAtual = this.ciclo()
        .catch((e: Error) => this.o.log.erro(`ciclo: ${e.message}`))
        .finally(() => this.agendar(this.o.cicloMs));
    }, ms);
  }

  private envelope() {
    return { ts: this.o.agora(), msg_id: uuidv7() };
  }

  private async publicarEnvase(peso: number, estado: Da300Estado): Promise<void> {
    const msg: Mensagem<'balancaEnvase'> = mensagens.balancaEnvase.parse({
      ...this.envelope(),
      peso_envasado: peso,
      tempo_envase: estado.tempo_envase,
      peso_alto: estado.peso_alto,
      peso_baixo: estado.peso_baixo,
    });
    await this.mqtt.publicar(this.topicos.envase, msg, { qos: 1 });
    this.o.log.info(`envase: ${peso} kg em ${estado.tempo_envase} s`);
  }

  private async publicarEstado(estado: Da300Estado): Promise<void> {
    const chave = JSON.stringify(estado);
    const agora = this.o.agora();
    if (chave === this.ultimoEstado && agora - this.ultimaPublicacao < this.o.heartbeatMs) return;
    const msg = mensagens.balancaEstado.parse({ ...this.envelope(), valores: estado });
    await this.mqtt.publicar(this.topicos.estado, msg, { qos: 0 });
    this.ultimoEstado = chave;
    this.ultimaPublicacao = agora;
  }

  private async registrarFalha(e: unknown): Promise<void> {
    this.falhas++;
    const erro = e instanceof Error ? e.message : String(e);
    if (this.falhas === 1) this.o.log.erro(`DA-300: ${erro}`);
    if (this.falhas >= this.o.falhasParaSemResposta) {
      await this.marcarEquipamento('sem_resposta', erro);
    }
  }

  private async marcarEquipamento(equipamento: Equipamento, erro?: string): Promise<void> {
    if (this.equipamento === equipamento) return;
    this.equipamento = equipamento;
    this.ultimoErro = erro;
    this.o.log.info(`DA-300: ${equipamento}${erro ? ` (${erro})` : ''}`);
    await this.publicarStatus();
  }

  /** Status online retido; chamar também a cada (re)conexão ao broker, sobre o LWT. */
  async publicarStatus(): Promise<void> {
    const status: Mensagem<'status'> = {
      estado: 'online',
      versao: this.o.versao,
      ts: this.o.agora(),
      ...(this.equipamento ? { equipamento: this.equipamento } : {}),
      ...(this.ultimoErro ? { erro: this.ultimoErro } : {}),
    };
    await this.mqtt.publicar(this.topicos.status, status, { qos: 1, retain: true });
  }

  private async aoComando(payload: Buffer): Promise<void> {
    let json: unknown;
    try {
      json = JSON.parse(payload.toString('utf8'));
    } catch {
      this.o.log.erro('setpoint: payload não é JSON');
      return;
    }
    const r = mensagens.balancaCmdSetpoint.safeParse(json);
    if (!r.success) {
      this.o.log.erro(`setpoint inválido: ${r.error.message}`);
      return;
    }
    const { setpoint, valor_frasco } = r.data;
    try {
      await this.da300.gravarSetpoint(setpoint, valor_frasco);
      this.ultimoEstado = ''; // o próximo ciclo publica o novo setpoint
      this.o.log.info(`setpoint ${setpoint} kg, frasco ${valor_frasco} kg`);
    } catch (e) {
      this.o.log.erro(`setpoint: ${(e as Error).message}`);
    }
  }
}
