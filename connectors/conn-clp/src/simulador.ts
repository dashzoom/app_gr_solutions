import {
  BIT_LIFEBIT,
  CENTRAL_PRIMEIRA,
  CENTRAL_TAMANHO,
  CENTRAL_ULTIMA,
  DB3_NUMERO,
  DB3_TAMANHO,
  SISTEMA_BYTE_BITS,
  decodificarCentral,
  offsetCentral,
  type Central,
} from '@envase/shared';
import { ServidorS7 } from './s7/servidor.js';

export interface OpcoesClpSimulado {
  /** Período da varredura do CLP. */
  cicloMs?: number;
  /** Sem o LifeBit voltar a 1 nesse tempo, o CLP fecha as válvulas da estação. */
  watchdogMs?: number;
  agora?: () => number;
}

/**
 * CLP simulado: um ServidorS7 com a DB3 (612 bytes) e uma varredura que zera o
 * LifeBit de cada Central e decide se a ValvulaAtiva pode abrir. A lógica de
 * válvula é a do doc (três validações + Comando + LifeBit vivo); o CLP real é
 * quem manda.
 */
export class ClpSimulado {
  readonly servidor = new ServidorS7();
  readonly db3: Buffer;
  /** false = CLP em STOP: não varre, não zera o LifeBit, válvulas fechadas. */
  emRun = true;
  private readonly o: Required<OpcoesClpSimulado>;
  private readonly ultimoLifebit = new Map<number, number>();
  private timer: NodeJS.Timeout | null = null;

  constructor(opcoes: OpcoesClpSimulado = {}) {
    this.o = { cicloMs: 20, watchdogMs: 1000, agora: Date.now, ...opcoes };
    this.db3 = this.servidor.registrarDb(DB3_NUMERO, DB3_TAMANHO);
  }

  async iniciar(porta = 0, host = '127.0.0.1'): Promise<number> {
    const p = await this.servidor.escutar(porta, host);
    this.timer = setInterval(() => this.varrer(), this.o.cicloMs);
    return p;
  }

  async parar(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.servidor.fechar();
  }

  /** Uma varredura (exposta para os testes). */
  varrer(): void {
    if (!this.emRun) return;
    const agora = this.o.agora();
    for (let n = CENTRAL_PRIMEIRA; n <= CENTRAL_ULTIMA; n++) {
      const byte = offsetCentral(n) + SISTEMA_BYTE_BITS;
      const atual = this.db3[byte] ?? 0;
      if ((atual >> BIT_LIFEBIT) & 1) {
        this.ultimoLifebit.set(n, agora);
        this.db3[byte] = atual & ~(1 << BIT_LIFEBIT);
      }
    }
  }

  central(n: number): Central {
    const o = offsetCentral(n);
    return decodificarCentral(this.db3.subarray(o, o + CENTRAL_TAMANHO));
  }

  /** O LifeBit da estação n voltou a 1 dentro do watchdog? */
  lifebitVivo(n: number): boolean {
    const t = this.ultimoLifebit.get(n);
    return t !== undefined && this.o.agora() - t <= this.o.watchdogMs;
  }

  /** Id da válvula que o CLP abriria para a estação n, ou 0 (fechada). */
  valvulaAberta(n: number): number {
    if (!this.emRun || !this.lifebitVivo(n)) return 0;
    const s = this.central(n).sistema;
    const liberada =
      s.validacao_operador && s.validacao_produto && s.validacao_embalagem && s.comando;
    return liberada ? s.valvula_ativa : 0;
  }
}
