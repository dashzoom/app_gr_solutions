import { segmento } from '@envase/shared';
import { z } from 'zod';

const esquema = z.object({
  UNIDADE: z.string().transform((v) => segmento(v)),
  ESTACAO: z.string().transform((v) => segmento(v)),
  DATABASE_URL: z.string().min(1),
  MQTT_URL: z.string().default('mqtt://127.0.0.1:1883'),
  MQTT_USUARIO: z.string().optional(),
  MQTT_SENHA: z.string().optional(),
  /** O quiosque da IHM abre http://127.0.0.1:8080. */
  PORTA: z.coerce.number().int().min(1).max(65535).default(8080),
  /** Só a própria IHM, por padrão: a tela pode mandar leituras e comandos ao core. */
  HOST: z.string().default('127.0.0.1'),
  /** Tela de gerenciamento (na unidade), aberta pelo menu da IHM; vazio enquanto não existe. */
  GERENCIAMENTO_URL: z.string().default(''),
  /** Agente de host (configurações do equipamento: rede, Wi-Fi, serviços); vazio esconde. */
  AGENTE_URL: z.string().default('https://127.0.0.1:8443/'),
  /** Status de OP que contam como liberada (o mesmo do core), para a lista de OPs. */
  OP_STATUS_LIBERADOS: z
    .string()
    .default('liberada')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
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
