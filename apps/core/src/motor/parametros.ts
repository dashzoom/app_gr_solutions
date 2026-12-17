// Parâmetros do processo, definidos pelo administrador na tabela parametro (por unidade, com a
// estação podendo sobrepor). Chave ausente ou com valor inválido fica no padrão.
import { z } from 'zod';

const modo = (permitidos: readonly string[], padrao: string[]) =>
  z
    .array(z.string())
    .transform((v) => [...new Set(v.filter((m) => permitidos.includes(m)))])
    .catch(padrao)
    .pipe(z.array(z.enum(['leitor', 'digitado', 'lista', 'pin'])));
const CAMPO = ['leitor', 'digitado', 'lista'];

export const esquemaParametros = z.object({
  /** por_op: o operador se identifica a cada OP; por_turno: uma vez, para várias OPs. */
  'operador.identificacao': z.enum(['por_op', 'por_turno']).catch('por_op'),
  /** No modo por_turno, depois de quantas horas o crachá é pedido de novo (até haver turnos). */
  'operador.turno_horas': z.number().positive().catch(8),
  /** OP da integração: o produto acabado da OP precisa ser confirmado (código lido ou escolhido). */
  'op.confirmar_produto': z.boolean().catch(true),
  /** OP da integração: a embalagem da estrutura precisa ser confirmada (lida ou digitada). */
  'op.confirmar_embalagem': z.boolean().catch(true),
  /** Feitos os envases previstos na OP, o Comando cai a 0 até o operador encerrar a OP. */
  'op.bloquear_ao_completar': z.boolean().catch(true),
  /** OP fora da integração pode ser lida ou digitada e envasada como OP manual. */
  'op.permitir_manual': z.boolean().catch(true),
  /** Cancelar a OP na estação pede PIN e senha de quem tem op.cancelar; false: o operador cancela. */
  'op.cancelar_exige_supervisor': z.boolean().catch(true),
  /**
   * Como cada campo pode ser preenchido. Ex.: só o leitor em tudo (["leitor"]), ou a OP só
   * escolhida na lista das OPs prontas para esta estação (entrada.op = ["lista"]).
   * Operador: leitor (crachá) e/ou pin (PIN e senha na tela).
   */
  'entrada.operador': modo(['leitor', 'pin'], ['leitor', 'pin']),
  'entrada.op': modo(CAMPO, CAMPO),
  'entrada.produto': modo(CAMPO, CAMPO),
  'entrada.embalagem': modo(CAMPO, CAMPO),
  /** Confirmações refeitas depois de cada envase. */
  /** Cancelar envase pede PIN e senha de quem tem envase.cancelar; false: o operador cancela. */
  'envase.cancelar_exige_supervisor': z.boolean().catch(true),
  'envase.reler': z.array(z.enum(['produto', 'embalagem'])).catch([]),
  /**
   * Filtro de repique: um envase que chega menos de N segundos depois do anterior é ignorado
   * (registrado como evento envase_ignorado). 0 desliga.
   */
  'envase.intervalo_minimo_s': z.number().min(0).catch(2),
  /**
   * Rearme por peso: depois de um envase, o próximo só conta quando a balança tiver descido
   * abaixo deste peso (kg), ou seja, a embalagem cheia saiu. null: o valor de frasco do
   * DA-300; 0 desliga.
   */
  'envase.peso_rearme': z.number().min(0).nullable().catch(null),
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
