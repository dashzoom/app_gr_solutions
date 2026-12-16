import { StatusConector, silencioso, type Barramento, type Registro } from '@envase/conector';
import { mensagens, topicos, uuidv7, type EstacaoRef, type Mensagem } from '@envase/shared';
import type { Da300, Da300Estado } from './da300.js';

export interface OpcoesConector {
  estacao: EstacaoRef;
  versao: string;
  /** Intervalo entre leituras do DA-300. */
  cicloMs?: number;
  /** Publica o estado mesmo sem mudança a cada heartbeatMs. */
  heartbeatMs?: number;
  /** Falhas seguidas até marcar o equipamento como sem resposta. */
  falhasParaSemResposta?: number;
  /** Envase igual ao anterior (peso e tempo) dentro deste tempo é o mesmo, relido. */
  repeticaoMs?: number;
  log?: Registro;
  agora?: () => number;
}

/**
 * conn-envase: lê o DA-300 em ciclo e publica estado e envases; aplica o
 * setpoint pedido pelo core. O DA-300 decide o corte; aqui só se lê e se repassa.
 */
export class ConectorEnvase {
  private readonly o: Required<OpcoesConector>;
  private rodando = false;
  private timer: NodeJS.Timeout | null = null;
  private cicloAtual: Promise<void> = Promise.resolve();
  private readonly status: StatusConector;
  private ultimoEstado = '';
  private ultimaPublicacao = 0;
  /** Último envase publicado, para não repetir o mesmo quando o DA-300 relevanta o flag. */
  private ultimoEnvase: { peso: number; tempo: number; em: number } | null = null;

  constructor(
    private readonly da300: Da300,
    private readonly mqtt: Barramento,
    opcoes: OpcoesConector,
  ) {
    this.o = {
      cicloMs: 50,
      heartbeatMs: 1000,
      falhasParaSemResposta: 3,
      repeticaoMs: 3000,
      log: silencioso,
      agora: Date.now,
      ...opcoes,
    };
    this.status = new StatusConector({
      mqtt,
      topico: this.topicos.status,
      versao: this.o.versao,
      nome: 'DA-300',
      falhasParaSemResposta: this.o.falhasParaSemResposta,
      log: this.o.log,
      agora: this.o.agora,
    });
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
        // Ler o valor envasado zera o flag; mesmo assim o DA-300 às vezes o levanta de novo
        // (visto na bancada: o mesmo envase 0,3 a 0,6 s depois, com peso e tempo iguais).
        const peso = await this.da300.lerEnvasado();
        if (this.repetido(peso, estado.tempo_envase)) {
          this.o.log.info(`envase repetido ignorado: ${peso} kg em ${estado.tempo_envase} s`);
        } else {
          await this.publicarEnvase(peso, estado);
        }
        estado = { ...estado, fim_envase_apos_leitura: false };
      }
    } catch (e) {
      await this.status.falhou(e);
      return;
    }
    await this.status.ok();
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

  /** O mesmo envase de novo: peso e tempo idênticos, pouco depois do anterior. */
  private repetido(peso: number, tempo: number): boolean {
    const u = this.ultimoEnvase;
    const agora = this.o.agora();
    return !!u && u.peso === peso && u.tempo === tempo && agora - u.em < this.o.repeticaoMs;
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
    this.ultimoEnvase = { peso, tempo: estado.tempo_envase, em: this.o.agora() };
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

  /** Status online retido; chamar também a cada (re)conexão ao broker, sobre o LWT. */
  publicarStatus(): Promise<void> {
    return this.status.publicar();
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
