import type { Barramento, Registro, Requisitante, Respondedor } from '@envase/conector';
import { mensagens, topicos, uuidv7, type EstacaoRef, type Sistema } from '@envase/shared';
import type { z } from 'zod';
import type { MotorEnvase } from '../motor/motor.js';
import type { EstadoEstacao, Reservas, RespostaReserva, Saidas } from '../motor/portas.js';

const envelope = () => ({ ts: Date.now(), msg_id: uuidv7() });

/** Pedido de reserva à unidade: u/{unidade}/op/reserva, resposta no tópico do core. */
export class ReservasMqtt implements Reservas {
  constructor(
    private readonly mqtt: Requisitante,
    private readonly estacao: EstacaoRef,
    private readonly estacaoId: string,
    private readonly timeoutMs: number,
    private readonly log: Registro,
  ) {}

  async pedir(opId: string): Promise<RespostaReserva> {
    const pedido = mensagens.opReservaPedido.parse({
      ...envelope(),
      ordem_producao_id: opId,
      estacao_id: this.estacaoId,
    });
    const r = await this.mqtt.requisitar(topicos.opReserva(this.estacao.unidade), pedido, {
      topicoResposta: topicos.coreResposta(this.estacao),
      timeoutMs: this.timeoutMs,
    });
    if (r === 'sem_resposta') return r;
    const resposta = mensagens.opReservaResposta.safeParse(r);
    if (!resposta.success) {
      this.log.erro(`resposta de reserva inválida: ${resposta.error.message}`);
      return 'sem_resposta';
    }
    return resposta.data.concedida
      ? { concedida: true }
      : { concedida: false, motivo: resposta.data.motivo ?? 'reserva recusada pela unidade' };
  }
}

export class SaidasMqtt implements Saidas {
  constructor(
    private readonly mqtt: Barramento,
    private readonly estacao: EstacaoRef,
    /** Modelo de etiqueta da impressora da estação; null = ainda sem layout. */
    private readonly modeloEtiquetaId: string | null,
    private readonly log: Registro,
  ) {}

  setpoint(setpoint: number, valorFrasco: number): void {
    const msg = mensagens.balancaCmdSetpoint.parse({
      ...envelope(),
      setpoint,
      valor_frasco: valorFrasco,
    });
    this.enviar(topicos.balancaCmdSetpoint(this.estacao), msg, 1);
  }

  clp(sistema: Omit<Sistema, 'lifebit'>): void {
    const msg = mensagens.clpCmdEnvase.parse({ ...envelope(), sistema });
    this.enviar(topicos.clpCmdEnvase(this.estacao), msg, 0);
  }

  /** Sempre publica: sem modelo de etiqueta configurado, o conn-impressora usa o padrão. */
  imprimir(producaoId: string, dados: Record<string, string | number>): void {
    const msg = mensagens.impressoraCmdImprimir.parse({
      ...envelope(),
      ...(this.modeloEtiquetaId ? { modelo_etiqueta_id: this.modeloEtiquetaId } : {}),
      dados: { ...dados, producao_id: producaoId },
    });
    this.enviar(topicos.impressoraCmdImprimir(this.estacao), msg, 1);
  }

  estado(e: EstadoEstacao): void {
    const msg = mensagens.coreEstado.parse({ ...envelope(), estado: e });
    this.enviar(topicos.coreEstado(this.estacao), msg, 1, true);
  }

  private enviar(topico: string, msg: unknown, qos: 0 | 1, retain = false): void {
    this.mqtt
      .publicar(topico, msg, { qos, retain })
      .catch((e: Error) => this.log.erro(`MQTT ${topico}: ${e.message}`));
  }
}

/** Assina os tópicos dos conectores e das telas e entrega ao motor, validados. */
export async function ligarEntradas(
  mqtt: Barramento & Respondedor,
  estacao: EstacaoRef,
  motor: MotorEnvase,
  log: Registro,
): Promise<void> {
  const vistos: string[] = [];
  /** Mensagens QoS 1 podem chegar repetidas: ignora msg_id já visto. */
  const nova = (msgId: string) => {
    if (vistos.includes(msgId)) return false;
    vistos.push(msgId);
    if (vistos.length > 200) vistos.shift();
    return true;
  };

  const assinar = <S extends z.ZodType>(
    topico: string,
    esquema: S,
    fn: (m: z.infer<S>) => Promise<void>,
  ) =>
    mqtt.assinar(topico, (payload) => {
      let json: unknown;
      try {
        json = JSON.parse(payload.toString('utf8'));
      } catch {
        return log.erro(`${topico}: payload não é JSON`);
      }
      const r = esquema.safeParse(json);
      if (!r.success) return log.erro(`${topico}: ${r.error.message}`);
      fn(r.data).catch((e: Error) => log.erro(`${topico}: ${e.message}`));
    });

  await assinar(topicos.leitorLeitura(estacao), mensagens.leitorLeitura, async (m) => {
    if (nova(m.msg_id)) await motor.ler(m);
  });
  await assinar(topicos.balancaEstado(estacao), mensagens.balancaEstado, (m) =>
    motor.estadoBalanca(m.valores),
  );
  await assinar(topicos.balancaEnvase(estacao), mensagens.balancaEnvase, async (m) => {
    if (nova(m.msg_id)) await motor.envaseConcluido(m);
  });
  await assinar(topicos.status(estacao, 'balanca'), mensagens.status, (m) =>
    motor.statusBalanca(m),
  );
  await assinar(topicos.status(estacao, 'clp'), mensagens.status, (m) => motor.statusClp(m));
  await assinar(topicos.clpEstado(estacao), mensagens.clpEstado, (m) => motor.estadoClp(m));
  await assinar(topicos.coreCmd(estacao), mensagens.coreCmd, async (m) => {
    if (!nova(m.msg_id)) return;
    const acoes: Record<typeof m.acao, () => Promise<void>> = {
      liberar: () => motor.liberar(),
      encerrar_op: () => motor.encerrarOp(),
      concluir_op: () => motor.concluirOp(),
      sair: () => motor.sair(),
      limpar_leituras: () => motor.limparLeituras(),
      op_manual_confirmar: () => motor.confirmarOpManual(),
      op_manual_descartar: () => motor.descartarOpManual(),
      selecionar: () => motor.selecionar(m.campo ?? null),
      identificar: () => motor.identificar(m.pin ?? '', m.senha ?? ''),
    };
    await acoes[m.acao]();
  });
  // Cancelamentos (pedido com resposta; PIN e senha, quando o parâmetro pede, ficam no broker
  // local).
  await mqtt.atender(topicos.coreSupervisor(estacao), async (_t, pedido) => {
    const r = mensagens.supervisorPedido.safeParse(pedido);
    const resposta = !r.success
      ? { ok: false, texto: 'pedido inválido' }
      : r.data.acao === 'cancelar_op'
        ? await motor.cancelarOp({ motivo: r.data.motivo, pin: r.data.pin, senha: r.data.senha })
        : await motor.cancelarEnvase({
            producaoId: r.data.producao_id,
            motivo: r.data.motivo,
            pin: r.data.pin,
            senha: r.data.senha,
          });
    if (!r.success) log.erro(`supervisor: ${r.error.message}`);
    return mensagens.supervisorResposta.parse({ ...envelope(), ...resposta });
  });
}
