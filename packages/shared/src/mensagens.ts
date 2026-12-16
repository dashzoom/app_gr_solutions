// Mensagens MQTT validadas com zod. Toda mensagem traz ts (epoch ms) e msg_id,
// exceto o status do conector, que também vai como LWT (payload fixo).
import { z } from 'zod';

const envelope = {
  ts: z.number().int().positive(),
  msg_id: z.uuid(),
};

const kg = z.number().finite();

export const da300ValoresSchema = z.object({
  valor_envasado: kg,
  setpoint: kg,
  valor_frasco: kg,
  envase_habilitado: z.boolean(),
  fim_envase: z.boolean(),
  fim_envase_apos_leitura: z.boolean(),
  peso_balanca: kg,
  contador_envase: z.number().int().nonnegative(),
  alarme: z.number().int().min(0).max(5),
  peso_alto: z.boolean(),
  peso_baixo: z.boolean(),
  tempo_envase: z.number().nonnegative(),
});

export const sistemaSchema = z.object({
  validacao_operador: z.boolean(),
  validacao_produto: z.boolean(),
  validacao_embalagem: z.boolean(),
  reserva01: z.boolean(),
  reserva02: z.boolean(),
  reserva03: z.boolean(),
  comando: z.boolean(),
  lifebit: z.boolean(),
  valvula_ativa: z.number().int().min(0).max(32767),
});

/** Fases do ciclo de envase da estação (ver apps/core). */
export const FASES_ESTACAO = [
  'sem_operador',
  'lendo',
  'pronto',
  'preparando',
  'envasando',
] as const;

const itemValidado = z.object({
  codigo: z.string(),
  descricao: z.string(),
});

export const estacaoEstadoSchema = z.object({
  fase: z.enum(FASES_ESTACAO),
  operador: itemValidado.nullable(),
  op: itemValidado.nullable(),
  produto: itemValidado.nullable(),
  embalagem: itemValidado.nullable(),
  valvula: z.object({ id_global: z.number().int(), nome: z.string() }).nullable(),
  /** OP aceita sem resposta da unidade, por já ter reserva local. */
  reserva_offline: z.boolean(),
  setpoint: kg.nullable(),
  valor_frasco: kg.nullable(),
  peso_balanca: kg.nullable(),
  producao_id: z.uuid().nullable(),
  ultimo_envase: z
    .object({
      peso_envasado: kg,
      tempo_envase: z.number(),
      fora_tolerancia: z.enum(['alto', 'baixo']).nullable(),
    })
    .nullable(),
  /** O que impede iniciar um envase agora (equipamento parado, alarme...). */
  bloqueios: z.array(z.string()),
  /** Última mensagem para o operador. */
  mensagem: z.object({ nivel: z.enum(['info', 'aviso', 'erro']), texto: z.string() }).nullable(),
});

const itemSync = z.object({
  seq: z.number().int().positive(),
  entidade: z.string(),
  registro_id: z.uuid(),
  operacao: z.enum(['INSERT', 'UPDATE']),
  versao: z.number().int().positive(),
  payload: z.record(z.string(), z.unknown()),
});

export type ItemSync = z.infer<typeof itemSync>;

export const TIPOS_LEITURA = ['operador', 'op', 'produto', 'embalagem', 'desconhecido'] as const;

export const mensagens = {
  leitorLeitura: z.object({
    ...envelope,
    valor: z.string().min(1),
    tipo: z.enum(TIPOS_LEITURA),
    /** De onde veio: o leitor (padrão) ou digitado na tela. */
    origem: z.enum(['leitor', 'tela']).optional(),
  }),

  balancaEstado: z.object({
    ...envelope,
    valores: da300ValoresSchema.omit({ valor_envasado: true }),
  }),

  balancaEnvase: z.object({
    ...envelope,
    peso_envasado: kg,
    tempo_envase: z.number().nonnegative(),
    peso_alto: z.boolean(),
    peso_baixo: z.boolean(),
  }),

  balancaCmdSetpoint: z.object({
    ...envelope,
    setpoint: kg.positive(),
    valor_frasco: kg.nonnegative(),
  }),

  /** O que o core pede; o LifeBit é do conn-clp, que o escreve em ciclo. */
  clpCmdEnvase: z.object({
    ...envelope,
    sistema: sistemaSchema.omit({ lifebit: true }),
    balanca: da300ValoresSchema,
  }),

  clpEstado: z.object({
    ...envelope,
    conectado: z.boolean(),
    central: z.number().int().min(1).max(16),
    balanca: da300ValoresSchema,
    sistema: sistemaSchema,
  }),

  coreEstado: z.object({ ...envelope, estado: estacaoEstadoSchema }),

  coreCmd: z.object({
    ...envelope,
    acao: z.enum(['confirmar', 'cancelar', 'sair']),
    /** Quem pediu (cancelar pode exigir supervisor no futuro). */
    usuario_id: z.uuid().optional(),
  }),

  impressoraCmdImprimir: z.object({
    ...envelope,
    modelo_etiqueta_id: z.uuid(),
    dados: z.record(z.string(), z.union([z.string(), z.number()])),
  }),

  status: z.object({
    estado: z.enum(['online', 'offline']),
    versao: z.string().optional(),
    ts: z.number().int().positive().optional(),
    /** O equipamento do conector (DA-300, CLP...) responde? Ausente no LWT. */
    equipamento: z.enum(['ok', 'sem_resposta']).optional(),
    /** Última falha com o equipamento, para diagnóstico. */
    erro: z.string().optional(),
  }),

  opReservaPedido: z.object({
    ...envelope,
    ordem_producao_id: z.uuid(),
    estacao_id: z.uuid(),
  }),

  opReservaResposta: z.object({
    ...envelope,
    concedida: z.boolean(),
    reserva_id: z.uuid().optional(),
    motivo: z.string().optional(),
  }),

  /** Subida: lote do outbox de um nó para o pai, na ordem do seq. */
  syncLote: z.object({
    ...envelope,
    /** Quem envia (chave do cursor no pai); cada item traz a sua origem no payload. */
    origem_no_id: z.uuid(),
    itens: z.array(itemSync).min(1),
  }),

  /** Descida: o filho pede o que veio depois de desde_seq no outbox do pai. */
  syncPullPedido: z.object({
    ...envelope,
    no_id: z.uuid(),
    desde_seq: z.number().int().nonnegative(),
    limite: z.number().int().min(1).max(1000),
  }),

  syncPullResposta: z.object({
    ...envelope,
    /** O pai (chave do cursor no filho). */
    origem_no_id: z.uuid(),
    itens: z.array(itemSync),
    /** Maior seq a descer no pai: se passar do último item, há mais. */
    ultimo_seq: z.number().int().nonnegative(),
  }),

  /** Aviso do pai aos filhos: há itens a descer até ultimo_seq. */
  syncAviso: z.object({ ...envelope, ultimo_seq: z.number().int().nonnegative() }),

  syncAck: z.object({
    ...envelope,
    origem_no_id: z.uuid(),
    ultimo_seq: z.number().int().nonnegative(),
  }),
} as const;

export type Mensagem<K extends keyof typeof mensagens> = z.infer<(typeof mensagens)[K]>;
