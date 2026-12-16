import { TIPOS_LEITURA, segmento } from '@envase/shared';
import { z } from 'zod';

const TIPOS_DIGITAVEIS = TIPOS_LEITURA.filter((t) => t !== 'desconhecido');

const esquema = z.object({
  UNIDADE: z.string().transform((v) => segmento(v)),
  ESTACAO: z.string().transform((v) => segmento(v)),
  DATABASE_URL: z.string().min(1),
  MQTT_URL: z.string().default('mqtt://127.0.0.1:1883'),
  MQTT_USUARIO: z.string().optional(),
  MQTT_SENHA: z.string().optional(),
  /** Na IHM o deploy usa 80 (o Chromium do quiosque abre http://localhost). */
  PORTA: z.coerce.number().int().min(1).max(65535).default(8080),
  /** Só a própria IHM, por padrão: a tela pode mandar leituras e comandos ao core. */
  HOST: z.string().default('127.0.0.1'),
  /** Leituras que o operador pode digitar na tela (vazio = nenhuma). O crachá fica de fora por padrão. */
  DIGITACAO: z
    .string()
    .default('op,produto,embalagem')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.enum(TIPOS_DIGITAVEIS as [string, ...string[]]))),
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
