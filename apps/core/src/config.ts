import { segmento } from '@envase/shared';
import { z } from 'zod';

const inteiro = (padrao: number) => z.coerce.number().int().positive().default(padrao);
const lista = (padrao: string) =>
  z
    .string()
    .default(padrao)
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );

const esquema = z.object({
  UNIDADE: z.string().transform((v) => segmento(v)),
  /** Só na estação. */
  ESTACAO: z
    .string()
    .transform((v) => segmento(v))
    .optional(),
  DATABASE_URL: z.string().min(1),
  MQTT_URL: z.string().default('mqtt://127.0.0.1:1883'),
  MQTT_USUARIO: z.string().optional(),
  MQTT_SENHA: z.string().optional(),
  /** Status de OP do Totvs que contam como liberada (a mapear com o Totvs). */
  OP_STATUS_LIBERADOS: lista('liberada'),
  /** Leituras refeitas a cada envase: produto, embalagem (vazio = nenhuma). */
  RELER_APOS_ENVASE: lista('').pipe(z.array(z.enum(['produto', 'embalagem']))),
  RESERVA_TIMEOUT_MS: inteiro(3000),
  PREPARO_TIMEOUT_MS: inteiro(5000),
  ENVASE_TIMEOUT_MS: inteiro(300_000),
});

export type Config = z.infer<typeof esquema>;

export function lerConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const r = esquema.safeParse(env);
  if (!r.success) {
    const faltas = r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`configuração inválida: ${faltas}`);
  }
  return r.data;
}
