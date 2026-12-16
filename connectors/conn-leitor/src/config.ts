import { segmento } from '@envase/shared';
import { z } from 'zod';

const esquema = z.object({
  UNIDADE: z.string().transform((v) => segmento(v)),
  ESTACAO: z.string().transform((v) => segmento(v)),
  MQTT_URL: z.string().default('mqtt://127.0.0.1:1883'),
  MQTT_USUARIO: z.string().optional(),
  MQTT_SENHA: z.string().optional(),
  /** teclado: o leitor como teclado USB (evdev); serial: USB CDC, uma leitura por linha. */
  LEITOR_MODO: z.enum(['teclado', 'serial']).default('teclado'),
  /** teclado: /dev/input/eventN ou "auto" (primeiro teclado USB); serial: /dev/ttyACM0. */
  LEITOR_DISPOSITIVO: z.string().default('auto'),
  LEITOR_BAUD: z.coerce.number().int().positive().default(9600),
  LEITOR_REPETIDO_MS: z.coerce.number().int().min(0).default(1000),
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
