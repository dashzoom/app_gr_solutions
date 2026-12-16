/** O broker MQTT (mqtt.js em produção, um falso nos testes). */
export interface Barramento {
  publicar(
    topico: string,
    payload: unknown,
    opcoes?: { qos?: 0 | 1; retain?: boolean },
  ): Promise<void>;
  assinar(topico: string, fn: (payload: Buffer) => void): Promise<void>;
}

export interface Registro {
  info(msg: string): void;
  erro(msg: string): void;
}

export const silencioso: Registro = { info: () => {}, erro: () => {} };

export const logConsole: Registro = {
  info: (m) => console.log(m),
  erro: (m) => console.error(m),
};

/** O equipamento do conector responde? Vai no status retido. */
export type Equipamento = 'ok' | 'sem_resposta';
