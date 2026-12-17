// Saúde das estações vista na unidade: o status (retido, com LWT) de cada serviço e o hardware
// publicado pelo agente de host, que sobem pela bridge até o broker da unidade.

export type Saude = {
  servicos: Record<string, { estado: string; desde: number }>;
  hardware: {
    coletado_em: number;
    hostname: string;
    temperatura_c: number | null;
    cpu_pct: number | null;
    ram_pct: number | null;
    disco_pct: number | null;
    uptime_s: number | null;
    versao: string;
  } | null;
};

type Hardware = {
  coletado_em?: number;
  equipamento?: { hostname?: string; uptime_s?: number };
  versao?: { commit?: string };
  recursos?: {
    cpu_pct?: number | null;
    ram_total_mb?: number;
    ram_usada_mb?: number;
    discos?: { ponto: string; total_mb: number; usado_mb: number }[];
    temperaturas_c?: Record<string, number>;
  };
};

const pct = (parte?: number, total?: number) =>
  parte !== undefined && total ? Math.round((parte / total) * 100) : null;

export function resumirHardware(h: Hardware): Saude['hardware'] {
  const r = h.recursos ?? {};
  const temps = Object.values(r.temperaturas_c ?? {}).filter((t) => typeof t === 'number');
  // O disco que importa é o dos dados (na IHM, /userdata); sem ele, a raiz.
  const discos = r.discos ?? [];
  const disco = discos.find((d) => d.ponto !== '/') ?? discos[0];
  return {
    coletado_em: h.coletado_em ?? 0,
    hostname: h.equipamento?.hostname ?? '',
    temperatura_c: temps.length ? Math.max(...temps) : null,
    cpu_pct: r.cpu_pct ?? null,
    ram_pct: pct(r.ram_usada_mb, r.ram_total_mb),
    disco_pct: disco ? pct(disco.usado_mb, disco.total_mb) : null,
    uptime_s: h.equipamento?.uptime_s ?? null,
    versao: h.versao?.commit ?? '',
  };
}

export class Monitor {
  private readonly saude = new Map<string, Saude>();

  constructor(
    private readonly unidade: string,
    private readonly agora: () => number = Date.now,
  ) {}

  /** Tópicos a assinar no broker da unidade. */
  get topicos(): string[] {
    return [`u/${this.unidade}/e/+/+/status`, `u/${this.unidade}/e/+/agente/hardware`];
  }

  private de(estacao: string): Saude {
    let s = this.saude.get(estacao);
    if (!s) {
      s = { servicos: {}, hardware: null };
      this.saude.set(estacao, s);
    }
    return s;
  }

  receber(topico: string, payload: Buffer | string): void {
    const partes = topico.split('/'); // u/<u>/e/<estacao>/<conector>/<tipo>
    if (partes.length !== 6 || partes[0] !== 'u' || partes[2] !== 'e') return;
    const [, , , estacao, conector, tipo] = partes as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    let dado: unknown;
    try {
      dado = JSON.parse(payload.toString());
    } catch {
      return; // retido apagado (payload vazio) ou lixo
    }
    if (tipo === 'status' && conector !== 'agente') {
      const d = dado as { estado?: string; ts?: number };
      this.de(estacao).servicos[conector] = {
        estado: d.estado ?? 'desconhecido',
        desde: d.ts ?? this.agora(),
      };
    } else if (conector === 'agente' && tipo === 'hardware') {
      this.de(estacao).hardware = resumirHardware(dado as Hardware);
    }
  }

  estacao(codigo: string): Saude {
    return this.saude.get(codigo) ?? { servicos: {}, hardware: null };
  }
}
