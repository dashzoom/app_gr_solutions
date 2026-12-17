// Espelho do tráfego MQTT da estação para o monitor da gestão (na unidade). Fica desligado: só
// copia enquanto a tela do monitor pede (o pedido vale até { ate }, no máximo 10 min, e a tela
// renova). Sai mascarado (senha, PIN, hash) e limitado, para não pesar na bridge.
import type { Registro } from '@envase/conector';
import { type EstacaoRef, redigir, topicos } from '@envase/shared';

/** O que o espelho precisa do cliente MQTT (o MqttClient do mqtt.js serve). */
export interface ClienteEspelho {
  subscribe(topico: string, opcoes: { qos: 0 | 1 }): unknown;
  unsubscribe(topico: string): unknown;
  publish(topico: string, payload: string, opcoes: { qos: 0 | 1 }): unknown;
  on(evento: 'message', fn: (topico: string, payload: Buffer) => void): unknown;
}

const MAXIMO_MS = 10 * 60_000;
const POR_SEGUNDO = 25;
const TAMANHO_MAXIMO = 16 * 1024;

export class Espelho {
  private ate = 0;
  private assinado = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private janela = { inicio: 0, n: 0, descartadas: 0 };
  private readonly pedido: string;
  private readonly saida: string;
  private readonly proprios: string;

  constructor(
    private readonly cliente: ClienteEspelho,
    estacao: EstacaoRef,
    private readonly log: Registro,
    private readonly agora: () => number = Date.now,
  ) {
    this.pedido = topicos.monitorPedido(estacao);
    this.saida = topicos.monitorEspelho(estacao);
    this.proprios = this.pedido.replace(/pedido$/, '');
  }

  iniciar(): void {
    this.cliente.on('message', (topico, payload) => this.receber(topico, payload));
    this.cliente.subscribe(this.pedido, { qos: 0 });
  }

  parar(): void {
    if (this.timer) clearTimeout(this.timer);
    this.desligar();
  }

  /** Não espelha o que já chega à unidade pela bridge nem o próprio monitor. */
  private ignorado(topico: string): boolean {
    return (
      topico.startsWith(this.proprios) ||
      topico.startsWith('$SYS') ||
      topico.startsWith('sync/') ||
      topico.startsWith('device/') || // agente de host e status locais
      topico.endsWith('/status') ||
      topico.endsWith('/agente/hardware')
    );
  }

  private receber(topico: string, payload: Buffer): void {
    if (topico === this.pedido) return this.aoPedido(payload);
    if (!this.assinado || this.ignorado(topico)) return;
    const agora = this.agora();
    if (agora >= this.ate) return this.desligar();
    if (agora - this.janela.inicio >= 1000) {
      if (this.janela.descartadas)
        this.publicar({ aviso: `${this.janela.descartadas} mensagem(ns) não espelhada(s)` }, agora);
      this.janela = { inicio: agora, n: 0, descartadas: 0 };
    }
    if (++this.janela.n > POR_SEGUNDO) {
      this.janela.descartadas++;
      return;
    }
    const texto = payload.toString();
    let dados: unknown = texto.slice(0, TAMANHO_MAXIMO);
    try {
      dados = redigir(JSON.parse(texto));
    } catch {
      // texto puro (ou retido apagado): vai como está, cortado
    }
    if (payload.length > TAMANHO_MAXIMO) dados = { cortado: true, inicio: texto.slice(0, 2048) };
    this.publicar({ topico, dados, tamanho: payload.length }, agora);
  }

  private publicar(m: Record<string, unknown>, ts: number): void {
    this.cliente.publish(this.saida, JSON.stringify({ ...m, ts }), { qos: 0 });
  }

  private aoPedido(payload: Buffer): void {
    let ate: number;
    try {
      ate = Number((JSON.parse(payload.toString()) as { ate?: unknown }).ate);
    } catch {
      return;
    }
    const agora = this.agora();
    if (!Number.isFinite(ate) || ate <= agora) return this.desligar();
    this.ate = Math.min(ate, agora + MAXIMO_MS);
    if (!this.assinado) {
      this.assinado = true;
      this.cliente.subscribe('#', { qos: 0 });
      this.log.info('monitor: espelhando o tráfego da estação para a gestão');
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.desligar(), this.ate - agora + 100);
    this.timer.unref?.();
  }

  private desligar(): void {
    if (!this.assinado) return;
    this.assinado = false;
    this.cliente.unsubscribe('#');
    this.log.info('monitor: espelho desligado');
  }
}
