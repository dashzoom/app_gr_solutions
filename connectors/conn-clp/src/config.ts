import { segmento } from '@envase/shared';
import { z } from 'zod';

const inteiro = (padrao: number) => z.coerce.number().int().positive().default(padrao);

const esquema = z.object({
  UNIDADE: z.string().transform((v) => segmento(v)),
  ESTACAO: z.string().transform((v) => segmento(v)),
  MQTT_URL: z.string().default('mqtt://127.0.0.1:1883'),
  MQTT_USUARIO: z.string().optional(),
  MQTT_SENHA: z.string().optional(),
  /**
   * O endereço do CLP vem do cadastro; CLP_HOST o substitui só para o CLP simulado (bancada,
   * e2e). A Central vem sempre do cadastro.
   */
  CLP_HOST: z.string().min(1).optional(),
  CLP_PORTA: inteiro(102),
  CLP_RACK: z.coerce.number().int().min(0).max(7).default(0),
  CLP_SLOT: z.coerce.number().int().min(0).max(31).default(1),
  CLP_TIMEOUT_MS: inteiro(1000),
  CICLO_MS: inteiro(100),
  HEARTBEAT_MS: inteiro(1000),
  LIFEBIT_TIMEOUT_MS: inteiro(1000),
  COMANDO_VALIDADE_MS: inteiro(3000),
  BALANCA_VALIDADE_MS: inteiro(3000),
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
