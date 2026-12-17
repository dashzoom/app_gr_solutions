// Tópicos MQTT (seção "Conectores e tópicos MQTT" do doc).
// Padrão da estação: u/{unidade}/e/{estacao}/{conector}/{tipo}.

const SEGMENTO = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/** Código de unidade, estação ou nó usado num tópico: minúsculas, números, - e _. */
export function segmento(valor: string): string {
  if (!SEGMENTO.test(valor)) {
    throw new Error(`segmento de tópico inválido: "${valor}" (use a-z, 0-9, - e _)`);
  }
  return valor;
}

export const CONECTORES = [
  'leitor',
  'balanca',
  'clp',
  'impressora',
  'agente',
  'core',
  'web',
] as const;
export type Conector = (typeof CONECTORES)[number];

export interface EstacaoRef {
  unidade: string;
  estacao: string;
}

const base = ({ unidade, estacao }: EstacaoRef) => `u/${segmento(unidade)}/e/${segmento(estacao)}`;

export const topicos = {
  /** conn-leitor → core: valor lido e tipo detectado. */
  leitorLeitura: (e: EstacaoRef) => `${base(e)}/leitor/leitura`,
  /** conn-envase → core: valores do DA-300 lidos em ciclo. */
  balancaEstado: (e: EstacaoRef) => `${base(e)}/balanca/estado`,
  /** conn-envase → core: envase concluído (lido ao ver FIM ENVASE APÓS LEITURA). */
  balancaEnvase: (e: EstacaoRef) => `${base(e)}/balanca/envase`,
  /** core → conn-envase: setpoint e peso do frasco. */
  balancaCmdSetpoint: (e: EstacaoRef) => `${base(e)}/balanca/cmd/setpoint`,
  /** conn-clp → core: eco da Central[n] e LifeBit. */
  clpEstado: (e: EstacaoRef) => `${base(e)}/clp/estado`,
  /** core → conn-clp (retido): o CLP e a Central da estação, como estão no cadastro. */
  clpConfig: (e: EstacaoRef) => `${base(e)}/clp/config`,
  /** core → conn-clp: o que a estação escreve na sua Central. */
  clpCmdEnvase: (e: EstacaoRef) => `${base(e)}/clp/cmd/envase`,
  /** core → conn-impressora. */
  impressoraCmdImprimir: (e: EstacaoRef) => `${base(e)}/impressora/cmd/imprimir`,
  /** core → telas: estado da estação (retido). */
  coreEstado: (e: EstacaoRef) => `${base(e)}/core/estado`,
  /** telas → core: confirmar início, cancelar, sair. */
  coreCmd: (e: EstacaoRef) => `${base(e)}/core/cmd`,
  /** tela → core: ações com autorização do supervisor (MQTT 5; não sobe pela bridge). */
  coreSupervisor: (e: EstacaoRef) => `${base(e)}/core/supervisor`,
  /** Respostas das requisições MQTT 5 feitas pela tela desta estação. */
  webResposta: (e: EstacaoRef) => `${base(e)}/web/resposta`,
  /** Respostas das requisições MQTT 5 feitas pelo core desta estação. */
  coreResposta: (e: EstacaoRef) => `${base(e)}/core/resposta`,
  /** Status retido de cada conector (LWT). */
  status: (e: EstacaoRef, conector: Conector) => `${base(e)}/${conector}/status`,
  /** host-agent → unidade (retido, sobe pela bridge). */
  agenteHardware: (e: EstacaoRef) => `${base(e)}/agente/hardware`,
  /** gestão → sync da estação: espelhar o tráfego local até { ate } (desce pela bridge). */
  monitorPedido: (e: EstacaoRef) => `${base(e)}/monitor/pedido`,
  /** sync da estação → gestão: cópia de uma mensagem local, já mascarada (sobe pela bridge). */
  monitorEspelho: (e: EstacaoRef) => `${base(e)}/monitor/espelho`,

  /** core da estação → core da unidade: pedido de reserva da OP (MQTT 5, com resposta). */
  opReserva: (unidade: string) => `u/${segmento(unidade)}/op/reserva`,

  /** Comandos do host-agent: só no broker local, não sobem pela bridge. */
  agenteCmd: (no: string, acao: string) => `device/${segmento(no)}/cmd/${acao}`,
  agenteRes: (no: string, acao: string) => `device/${segmento(no)}/res/${acao}`,

  // Um fluxo só por nó, na ordem do outbox: o pai de um registro (ex.: o
  // operador) chega sempre antes do filho (o envase), e as FKs valem na aplicação.
  // A tabela vai em cada item do lote.
  /** sync-agent → nó pai: lotes do outbox. */
  syncUp: (no: string) => `sync/up/${segmento(no)}`,
  /** nó pai → sync-agent: último seq aplicado. */
  syncAck: (no: string) => `sync/ack/${segmento(no)}`,
  /** nó pai → filhos: aviso de que há itens novos para descer (os filhos puxam). */
  syncDown: (unidade: string) => `sync/down/${segmento(unidade)}`,
  /** filho → pai: pedido dos itens a descer depois de um seq (MQTT 5 com resposta). */
  syncPull: (unidade: string) => `sync/pull/${segmento(unidade)}`,
  /** Respostas das requisições do sync-agent deste nó. */
  syncResp: (no: string) => `sync/resp/${segmento(no)}`,
} as const;

/** Assinaturas com curinga para o core de uma estação. */
export const assinaturas = {
  estacao: (e: EstacaoRef) => `${base(e)}/#`,
  statusDaUnidade: (unidade: string) => `u/${segmento(unidade)}/e/+/+/status`,
} as const;

export interface TopicoEstacao extends EstacaoRef {
  conector: string;
  tipo: string;
}

/** Lê um tópico de estação; null se não seguir o padrão. */
export function lerTopicoEstacao(topico: string): TopicoEstacao | null {
  const m = /^u\/([^/]+)\/e\/([^/]+)\/([^/]+)\/(.+)$/.exec(topico);
  if (!m) return null;
  const [, unidade, estacao, conector, tipo] = m as unknown as [
    string,
    string,
    string,
    string,
    string,
  ];
  return { unidade, estacao, conector, tipo };
}
