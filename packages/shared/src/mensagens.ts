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

export const TIPOS_LEITURA = ['operador', 'op', 'produto', 'embalagem', 'desconhecido'] as const;

export const mensagens = {
  leitorLeitura: z.object({
    ...envelope,
    valor: z.string().min(1),
    tipo: z.enum(TIPOS_LEITURA),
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

  syncLote: z.object({
    ...envelope,
    origem_no_id: z.uuid(),
    itens: z
      .array(
        z.object({
          seq: z.number().int().positive(),
          entidade: z.string(),
          registro_id: z.uuid(),
          operacao: z.enum(['INSERT', 'UPDATE']),
          versao: z.number().int().positive(),
          payload: z.record(z.string(), z.unknown()),
        }),
      )
      .min(1),
  }),

  syncAck: z.object({
    ...envelope,
    origem_no_id: z.uuid(),
    ultimo_seq: z.number().int().nonnegative(),
  }),
} as const;

export type Mensagem<K extends keyof typeof mensagens> = z.infer<(typeof mensagens)[K]>;
