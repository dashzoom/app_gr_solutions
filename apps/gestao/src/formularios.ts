// Validação dos formulários do gerenciamento (zod) e auxiliares comuns às rotas.
import { z } from 'zod';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const texto = (max = 120) => z.string().trim().min(1, 'obrigatório').max(max);
export const opcional = (max = 120) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null);
export const uuidOuNulo = z
  .string()
  .trim()
  .transform((v) => v || null)
  .refine((v) => v === null || UUID.test(v), 'inválido');
export const marcado = z
  .unknown()
  .optional()
  .transform((v) => v === 'on' || v === 'true' || v === '1');
export const inteiro = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
export const inteiroOuNulo = (min: number, max: number) =>
  z
    .string()
    .trim()
    .transform((v) => (v === '' ? null : Number(v)))
    .refine(
      (v) => v === null || (Number.isInteger(v) && v >= min && v <= max),
      `de ${min} a ${max}`,
    );

/** Número decimal (aceita vírgula), ou null se vazio. */
export const decimalOuNulo = (min = 0, max = 1e9) =>
  z
    .string()
    .trim()
    .transform((v) => (v === '' ? null : Number(v.replace(',', '.'))))
    .refine((v) => v === null || (Number.isFinite(v) && v >= min && v <= max), 'número inválido');

/** Primeira mensagem de um erro do zod, com o nome do campo. */
export function mensagemZod(e: z.ZodError, rotulos: Record<string, string>): string {
  const i = e.issues[0];
  const campo = String(i?.path[0] ?? '');
  return `${rotulos[campo] ?? campo}: ${i?.message ?? 'inválido'}`;
}

/** Lista de um campo de formulário (checkbox repetido vem como string ou array). */
export const lista = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : v === undefined ? [] : [String(v)];
