import type { Mensagem } from '@envase/shared';
import { silencioso, type Barramento, type Equipamento, type Registro } from './barramento.js';

export interface OpcoesStatus {
  mqtt: Barramento;
  /** Tópico do status retido (o mesmo do LWT). */
  topico: string;
  versao: string;
  /** Nome do equipamento nos registros: "DA-300", "CLP"... */
  nome: string;
  /** Falhas seguidas até marcar sem_resposta. */
  falhasParaSemResposta?: number;
  log?: Registro;
  agora?: () => number;
}

/**
 * Status retido de um conector: online + se o equipamento responde. Republica só
 * quando o estado do equipamento muda (e a cada reconexão, por publicar()).
 */
export class StatusConector {
  private falhas = 0;
  private equipamento: Equipamento | null = null;
  private erro: string | undefined;
  private readonly log: Registro;
  private readonly agora: () => number;
  private readonly limite: number;

  constructor(private readonly o: OpcoesStatus) {
    this.log = o.log ?? silencioso;
    this.agora = o.agora ?? Date.now;
    this.limite = o.falhasParaSemResposta ?? 3;
  }

  get atual(): Equipamento | null {
    return this.equipamento;
  }

  /** O equipamento respondeu: zera as falhas e marca ok. */
  async ok(): Promise<void> {
    this.falhas = 0;
    await this.marcar('ok');
  }

  /** Uma falha de comunicação; marca sem_resposta ao atingir o limite. */
  async falhou(e: unknown): Promise<void> {
    this.falhas++;
    const erro = e instanceof Error ? e.message : String(e);
    if (this.falhas === 1) this.log.erro(`${this.o.nome}: ${erro}`);
    if (this.falhas >= this.limite) await this.marcar('sem_resposta', erro);
  }

  /** Responde, mas não como deveria (ex.: CLP em STOP): sem_resposta na hora. */
  async semResposta(erro: string): Promise<void> {
    this.falhas = 0;
    await this.marcar('sem_resposta', erro);
  }

  private async marcar(equipamento: Equipamento, erro?: string): Promise<void> {
    if (this.equipamento === equipamento) return;
    this.equipamento = equipamento;
    this.erro = erro;
    this.log.info(`${this.o.nome}: ${equipamento}${erro ? ` (${erro})` : ''}`);
    await this.publicar();
  }

  /** Status online retido; chamar também a cada (re)conexão ao broker, sobre o LWT. */
  async publicar(): Promise<void> {
    const status: Mensagem<'status'> = {
      estado: 'online',
      versao: this.o.versao,
      ts: this.agora(),
      ...(this.equipamento ? { equipamento: this.equipamento } : {}),
      ...(this.erro ? { erro: this.erro } : {}),
    };
    await this.o.mqtt.publicar(this.o.topico, status, { qos: 1, retain: true });
  }
}
