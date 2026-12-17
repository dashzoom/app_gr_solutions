// Monitor de dados e comunicação: as últimas mensagens do broker da unidade (em memória, como no OEE Box) e o que
// chega pelo espelho das estações. Os segredos saem mascarados; a página recebe por SSE.
import { MASCARA, redigir } from '@envase/shared';

export const TIPOS_TRAFEGO = [
  'sync',
  'operacao',
  'equipamento',
  'status',
  'hardware',
  'agente',
  'outros',
] as const;
export type TipoTrafego = (typeof TIPOS_TRAFEGO)[number];

export const ROTULO_TIPO: Record<TipoTrafego, string> = {
  sync: 'Sincronização',
  operacao: 'Operação',
  equipamento: 'Equipamentos',
  status: 'Status',
  hardware: 'Hardware',
  agente: 'Agente de host',
  outros: 'Outros',
};

export interface MensagemTrafego {
  id: number;
  ts: number;
  topico: string;
  tipo: TipoTrafego;
  /** Código da estação do tópico (u/<u>/e/<estação>/...), ou '' quando é da unidade. */
  estacao: string;
  /** 'espelho' quando veio do tráfego local da estação (não passa pela bridge). */
  origem: 'unidade' | 'espelho';
  tamanho: number;
  dados: unknown;
}

const TAMANHO_MAXIMO = 16 * 1024;
const RE_ESTACAO = /^u\/[^/]+\/e\/([^/]+)\/(.+)$/;
const EQUIPAMENTO = /^(balanca|clp|leitor|impressora)\//;

export function classificar(topico: string): { tipo: TipoTrafego; estacao: string } {
  if (topico.startsWith('sync/')) return { tipo: 'sync', estacao: '' };
  if (topico.startsWith('device/')) return { tipo: 'agente', estacao: '' };
  const m = RE_ESTACAO.exec(topico);
  const estacao = m?.[1] ?? '';
  const resto = m?.[2] ?? topico.replace(/^u\/[^/]+\//, '');
  let tipo: TipoTrafego = 'outros';
  if (resto.endsWith('/status') || resto === 'status') tipo = 'status';
  else if (resto === 'agente/hardware') tipo = 'hardware';
  else if (EQUIPAMENTO.test(resto)) tipo = 'equipamento';
  else if (/^(core|web|op)\//.test(resto)) tipo = 'operacao';
  return { tipo, estacao };
}

/** Lê o payload como JSON mascarado; texto puro vai cortado; grande demais vai só o começo. */
function ler(payload: Buffer): unknown {
  const texto = payload.toString();
  if (payload.length > TAMANHO_MAXIMO) return { cortado: true, inicio: texto.slice(0, 2048) };
  if (!texto) return '';
  try {
    return redigir(JSON.parse(texto));
  } catch {
    return /senha|password|segredo/i.test(texto) ? MASCARA : texto;
  }
}

export interface Ouvinte {
  (m: MensagemTrafego): void;
}

export class Trafego {
  private readonly mensagens: MensagemTrafego[] = [];
  private readonly ouvintes = new Set<Ouvinte>();
  /** Última mensagem por estação e serviço (o 5º segmento do tópico: balanca, clp, core...). */
  private readonly ultimas = new Map<string, Record<string, number>>();
  private seq = 0;
  private readonly espelho: RegExp;

  constructor(
    unidade: string,
    private readonly capacidade = 300,
    private readonly agora: () => number = Date.now,
  ) {
    this.espelho = new RegExp(`^u/${unidade}/e/([^/]+)/monitor/espelho$`);
  }

  receber(topico: string, payload: Buffer): void {
    const esp = this.espelho.exec(topico);
    if (esp) return this.doEspelho(esp[1] as string, payload);
    if (/\/monitor\/pedido$/.test(topico)) return; // o próprio pedido da gestão
    this.guardar({ topico, origem: 'unidade', tamanho: payload.length, dados: ler(payload) });
  }

  private doEspelho(estacao: string, payload: Buffer): void {
    let m: { topico?: unknown; dados?: unknown; tamanho?: unknown; aviso?: unknown };
    try {
      m = JSON.parse(payload.toString()) as typeof m;
    } catch {
      return;
    }
    const topico = typeof m.topico === 'string' ? m.topico : `estação ${estacao}: aviso`;
    this.guardar({
      topico,
      origem: 'espelho',
      tamanho: Number(m.tamanho) || 0,
      // A estação já manda mascarado; mascara de novo por garantia.
      dados: m.aviso !== undefined ? { aviso: m.aviso } : redigir(m.dados),
      estacao,
    });
  }

  private guardar(
    m: Omit<MensagemTrafego, 'id' | 'ts' | 'tipo' | 'estacao'> & { estacao?: string },
  ) {
    const c = classificar(m.topico);
    const msg: MensagemTrafego = {
      ...m,
      id: ++this.seq,
      ts: this.agora(),
      tipo: c.tipo,
      estacao: c.estacao || m.estacao || '',
    };
    this.mensagens.push(msg);
    if (this.mensagens.length > this.capacidade) this.mensagens.shift();
    const partes = RE_ESTACAO.exec(msg.topico);
    if (partes) {
      const servico = (partes[2] as string).split('/')[0] as string;
      const u = this.ultimas.get(partes[1] as string) ?? {};
      u[servico] = msg.ts;
      this.ultimas.set(partes[1] as string, u);
    }
    for (const o of this.ouvintes) o(msg);
  }

  recentes(): MensagemTrafego[] {
    return [...this.mensagens];
  }

  limpar(): void {
    this.mensagens.length = 0;
  }

  /** Quando chegou a última mensagem de cada serviço da estação. */
  ultimasDe(estacao: string): Record<string, number> {
    return { ...this.ultimas.get(estacao) };
  }

  ouvir(o: Ouvinte): () => void {
    this.ouvintes.add(o);
    return () => this.ouvintes.delete(o);
  }
}
