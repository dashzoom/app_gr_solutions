// Parâmetros do processo, definidos pelo administrador na tabela parametro (por unidade, com a
// estação podendo sobrepor). Chave ausente ou com valor inválido fica no padrão.
import { z } from 'zod';

export const esquemaParametros = z.object({
  /** por_op: o operador se identifica a cada OP; por_turno: uma vez, para várias OPs. */
  'operador.identificacao': z.enum(['por_op', 'por_turno']).catch('por_op'),
  /** No modo por_turno, depois de quantas horas o crachá é pedido de novo (até haver turnos). */
  'operador.turno_horas': z.number().positive().catch(8),
  /** OP da integração: o produto da estrutura precisa ser confirmado (lido ou escolhido). */
  'op.confirmar_produto': z.boolean().catch(true),
  /** OP da integração: a embalagem da estrutura precisa ser confirmada (lida ou digitada). */
  'op.confirmar_embalagem': z.boolean().catch(true),
  /** OP fora da integração pode ser lida ou digitada e envasada como OP manual. */
  'op.permitir_manual': z.boolean().catch(true),
  /** Confirmações refeitas depois de cada envase. */
  'envase.reler': z.array(z.enum(['produto', 'embalagem'])).catch([]),
});

export type Parametros = z.infer<typeof esquemaParametros>;

export const PARAMETROS_PADRAO: Parametros = esquemaParametros.parse({});

/** Monta os parâmetros a partir das linhas da unidade e da estação (a estação vence). */
export function resolverParametros(
  linhas: { chave: string; valor: unknown; da_estacao: boolean }[],
): Parametros {
  const valores: Record<string, unknown> = {};
  for (const l of [...linhas].sort((a, b) => Number(a.da_estacao) - Number(b.da_estacao))) {
    valores[l.chave] = l.valor;
  }
  return esquemaParametros.parse(valores);
}
