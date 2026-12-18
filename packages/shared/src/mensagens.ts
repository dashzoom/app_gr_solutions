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

/**
 * Fases da estação (ver apps/core): sem operador; lendo (faltam leituras ou confirmações);
 * pronto (tudo validado, mas bloqueado); preparando (setpoint enviado ao DA-300); liberado
 * (Comando = 1: o operador envasa no DA-300 e cada envase é registrado).
 */
export const FASES_ESTACAO = ['sem_operador', 'lendo', 'pronto', 'preparando', 'liberado'] as const;

const itemValidado = z.object({
  codigo: z.string(),
  descricao: z.string(),
});

/** As quatro leituras da estação. */
export const CAMPOS_LEITURA = ['operador', 'op', 'produto', 'embalagem'] as const;
export type CampoLeitura = (typeof CAMPOS_LEITURA)[number];

/**
 * Como cada campo pode ser preenchido (parâmetros entrada.*): leitor, digitado na tela,
 * escolhido numa lista ou, só no operador, PIN e senha.
 */
export const MODOS_ENTRADA = ['leitor', 'digitado', 'lista', 'pin'] as const;
export type ModoEntrada = (typeof MODOS_ENTRADA)[number];

const modos = z.array(z.enum(MODOS_ENTRADA));

export const estacaoEstadoSchema = z.object({
  fase: z.enum(FASES_ESTACAO),
  /** Parâmetro operador.identificacao: a cada OP ou uma vez no turno. */
  identificacao: z.enum(['por_op', 'por_turno']),
  operador: itemValidado.nullable(),
  op: itemValidado.nullable(),
  /** OP fora da integração com o ERP, envasada só com o código. */
  op_manual: z.boolean(),
  /** Código lido que não é OP da integração, esperando o operador aceitar como OP manual. */
  op_pendente: z.string().nullable(),
  /** O produto acabado (o da OP, ou lido na OP manual) e se já foi confirmado (código lido). */
  produto: itemValidado.nullable(),
  produto_confirmado: z.boolean(),
  /** O granel da estrutura, que sai pela válvula. */
  granel: itemValidado.nullable(),
  /** Parâmetro op.cancelar_exige_supervisor: a tela pede PIN e senha ao cancelar a OP. */
  cancelar_op_supervisor: z.boolean(),
  /** Parâmetro envase.cancelar_exige_supervisor: a tela pede PIN e senha ao cancelar envase. */
  cancelar_envase_supervisor: z.boolean(),
  /**
   * O que o core está mandando à Central[n] agora: Comando (1 = abrir a válvula ativa), a
   * válvula (id_global, 0 = nenhuma) e as validações.
   */
  clp_comando: z.object({
    comando: z.boolean(),
    valvula_ativa: z.number().int(),
    validacao_operador: z.boolean(),
    validacao_produto: z.boolean(),
    validacao_embalagem: z.boolean(),
  }),
  embalagem: itemValidado.nullable(),
  embalagem_confirmada: z.boolean(),
  /** Sem uso (o produto acabado é lido ou escolhido na lista); fica vazio. */
  opcoes_produto: z.array(
    z.object({ codigo: z.string(), descricao: z.string(), valvula: z.string() }),
  ),
  valvula: z.object({ id_global: z.number().int(), nome: z.string() }).nullable(),
  /** OP aceita sem resposta da unidade, por já ter reserva local. */
  reserva_offline: z.boolean(),
  setpoint: kg.nullable(),
  valor_frasco: kg.nullable(),
  peso_balanca: kg.nullable(),
  /** Envases e kg já registrados desta OP nesta estação (também de sessões anteriores). */
  envases_na_op: z.number().int().nonnegative(),
  kg_na_op: kg,
  /** O que o ERP planejou para a OP (null na OP manual). */
  op_plano: z
    .object({
      /** Embalagens previstas (quantidade da embalagem na estrutura). */
      envases_previstos: z.number().nullable(),
      /** Total de produto previsto em kg (quantidade do produto na estrutura). */
      kg_previsto: z.number().nullable(),
      quantidade: z.number(),
      data_prevista: z.string().nullable(),
      lote: z.string().nullable(),
    })
    .nullable(),
  /** Todos os envases previstos feitos: a válvula fica bloqueada até encerrar a OP. */
  op_completa: z.boolean(),
  ultimo_envase: z
    .object({
      /** UUID da produção, o mesmo da etiqueta (rastreabilidade). */
      id: z.uuid(),
      peso_envasado: kg,
      tempo_envase: z.number(),
      fora_tolerancia: z.enum(['alto', 'baixo']).nullable(),
    })
    .nullable(),
  /** O DA-300 não confirmou o setpoint: a liberação espera o operador pedir de novo. */
  preparo_falhou: z.boolean(),
  /** O que impede liberar o envase agora (equipamento parado, alarme...). */
  bloqueios: z.array(z.string()),
  /** Campo que o operador tocou: a próxima leitura do leitor vai para ele. */
  selecionado: z.enum(CAMPOS_LEITURA).nullable(),
  /** Última leitura recusada de cada campo (lida e não identificada, ou fora da OP). */
  erros: z.array(
    z.object({ campo: z.enum(CAMPOS_LEITURA), valor: z.string(), motivo: z.string() }),
  ),
  /** Modos de entrada que o administrador permite em cada campo. */
  entradas: z.object({ operador: modos, op: modos, produto: modos, embalagem: modos }),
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
    /** De onde veio: o leitor (padrão), digitado na tela ou escolhido numa lista. */
    origem: z.enum(['leitor', 'digitado', 'lista']).optional(),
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

  /**
   * O que o core pede; o LifeBit é do conn-clp, que o escreve em ciclo. Os valores do DA-300
   * não vêm aqui: o conn-clp os pega direto do conn-envase (balanca/estado e balanca/envase).
   */
  clpCmdEnvase: z.object({
    ...envelope,
    sistema: sistemaSchema.omit({ lifebit: true }),
  }),

  /** O CLP (endereço e DB) e a posição da estação na DB (Central); null: sem CLP no cadastro. */
  clpConfig: z.object({
    ...envelope,
    clp: z
      .object({
        endereco: z.string().min(1),
        db: z.number().int().positive(),
        central: z.number().int().min(1).max(16),
      })
      .nullable(),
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
    acao: z.enum([
      /** Tenta de novo liberar, depois de o DA-300 não confirmar o setpoint. */
      'liberar',
      /** Termina a OP nesta estação (no modo por_op, o operador sai junto). */
      'encerrar_op',
      /** OP completa: conclui a OP (sai das listas) e termina como encerrar_op. */
      'concluir_op',
      /** Troca de operador: limpa tudo. */
      'sair',
      /** Leituras erradas: limpa OP, produto e embalagem; o operador continua. */
      'limpar_leituras',
      'op_manual_confirmar',
      'op_manual_descartar',
      /** O operador tocou num campo (campo) ou desfez a seleção (sem campo). */
      'selecionar',
      /** Identificação pela tela: PIN (usuario.login) e senha. */
      'identificar',
    ]),
    campo: z.enum(CAMPOS_LEITURA).optional(),
    pin: z.string().min(1).max(32).optional(),
    senha: z.string().min(1).max(128).optional(),
  }),

  /** tela → core (MQTT 5 com resposta, só no broker local): ação que pede um supervisor. */
  supervisorPedido: z.discriminatedUnion('acao', [
    z.object({
      ...envelope,
      acao: z.literal('cancelar_envase'),
      producao_id: z.uuid(),
      motivo: z.string().trim().min(1).max(200),
      /** Só se o parâmetro envase.cancelar_exige_supervisor pedir. */
      pin: z.string().min(1).max(32).optional(),
      senha: z.string().min(1).max(128).optional(),
    }),
    /** OP lida ou escolhida errada; PIN e senha só se o parâmetro pedir supervisor. */
    z.object({
      ...envelope,
      acao: z.literal('cancelar_op'),
      motivo: z.string().trim().min(1).max(200),
      pin: z.string().min(1).max(32).optional(),
      senha: z.string().min(1).max(128).optional(),
    }),
  ]),

  supervisorResposta: z.object({
    ...envelope,
    ok: z.boolean(),
    /** Recusa (mostrada na tela) ou o que foi feito. */
    texto: z.string(),
  }),

  impressoraCmdImprimir: z.object({
    ...envelope,
    /** Modelo da impressora da estação; ausente enquanto não há layout (o conector usa o padrão). */
    modelo_etiqueta_id: z.uuid().optional(),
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
    /** Até onde o pai leu para esta resposta (o filtro de escopo pode tirar itens). */
    ate_seq: z.number().int().nonnegative().optional(),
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
