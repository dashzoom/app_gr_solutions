import { segmento } from '@envase/shared';
import { z } from 'zod';

const esquema = z.object({
  UNIDADE: z.string().transform((v) => segmento(v)),
  DATABASE_URL: z.string().min(1),
  /** Broker local da unidade: status e hardware das estações (chegam pela bridge). */
  MQTT_URL: z.string().default('mqtt://127.0.0.1:1883'),
  /** HTTP: http://<IOT2050>/ (o menu da IHM abre por aqui, sem o aviso do certificado). */
  PORTA: z.coerce.number().int().min(1).max(65535).default(80),
  /** HTTPS: https://<IOT2050>/, com o certificado próprio do deploy; 0 desliga. */
  PORTA_HTTPS: z.coerce.number().int().min(0).max(65535).default(443),
  GESTAO_CERT: z.string().default('/etc/envase/gestao/cert.pem'),
  GESTAO_CHAVE: z.string().default('/etc/envase/gestao/key.pem'),
  /** Na LAN e na VPN (o firewall do IOT2050 fecha a WAN). */
  HOST: z.string().default('0.0.0.0'),
  /** Chave das sessões (HMAC do cookie); o deploy gera em /etc/envase/gestao.env. */
  GESTAO_SEGREDO: z.string().min(32),
  /** Duração da sessão sem uso, em minutos. */
  GESTAO_SESSAO_MIN: z.coerce.number().int().min(5).default(60),
  /** Tela de operação aberta pelo "Voltar à operação" quando o gerenciamento está no quiosque. */
  OPERACAO_URL: z.string().default('http://127.0.0.1:8080/'),
  /** Agente de host da unidade (menu Outros); vazio: https://<endereço da gestão>:8443/. */
  AGENTE_URL: z.string().default(''),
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
