import {
  DA300_BLOCO_ENVASADO,
  DA300_BLOCO_ESTADO,
  DA300_REGISTROS,
  decodificarRegistros,
  floatDeRegistros,
  registrosDeFloat,
  type Da300Valores,
} from '@envase/shared';
import { ErroModbus } from './rtu.js';
import type { MestreRtu } from './mestre.js';

export type Da300Estado = Omit<Da300Valores, 'valor_envasado'>;

/** Acesso ao DA-300 com as regras medidas no equipamento (ver @envase/shared/da300). */
export class Da300 {
  constructor(
    private readonly mestre: MestreRtu,
    private readonly id: number,
  ) {}

  /** Bloco 24..45: tudo menos o valor envasado (lê-lo zera o FIM APÓS LEITURA). */
  async lerEstado(): Promise<Da300Estado> {
    const { inicio, quantidade } = DA300_BLOCO_ESTADO;
    const regs = await this.mestre.lerRegistros(this.id, inicio, quantidade);
    return decodificarRegistros(regs, inicio) as Da300Estado;
  }

  /** Lê o valor envasado; o DA-300 zera o FIM ENVASE APÓS LEITURA. */
  async lerEnvasado(): Promise<number> {
    const { inicio, quantidade } = DA300_BLOCO_ENVASADO;
    const regs = await this.mestre.lerRegistros(this.id, inicio, quantidade);
    const v = decodificarRegistros(regs, inicio).valor_envasado;
    if (v === undefined) throw new ErroModbus('valor envasado ausente na resposta');
    return v;
  }

  /**
   * Grava setpoint e peso do frasco: um float por pedido (o DA-300 ignora
   * gravação de mais de 2 registros) e confere lendo de volta.
   */
  async gravarSetpoint(setpoint: number, valorFrasco: number): Promise<void> {
    await this.mestre.gravarRegistros(
      this.id,
      DA300_REGISTROS.setpoint,
      registrosDeFloat(setpoint),
    );
    await this.mestre.gravarRegistros(
      this.id,
      DA300_REGISTROS.valor_frasco,
      registrosDeFloat(valorFrasco),
    );
    const regs = await this.mestre.lerRegistros(this.id, DA300_REGISTROS.setpoint, 4);
    const lidoSp = floatDeRegistros(regs[0]!, regs[1]!);
    const lidoFr = floatDeRegistros(regs[2]!, regs[3]!);
    if (lidoSp !== Math.fround(setpoint) || lidoFr !== Math.fround(valorFrasco)) {
      throw new ErroModbus(
        `DA-300 não aceitou o setpoint: pedido ${setpoint}/${valorFrasco}, lido ${lidoSp}/${lidoFr}`,
      );
    }
  }
}
