// DA-300 simulado: escravo Modbus RTU com o comportamento medido no equipamento
// (função 03; função 16 só com 2 registros; sem resposta à 06 nem a 16 com
// mais registros; 1 byte de lixo depois de cada resposta; ler o 22 zera o
// FIM ENVASE APÓS LEITURA; gravar fora do setpoint/frasco é confirmado e ignorado).
import {
  DA300_REGISTROS,
  codificarRegistros,
  da300Zerado,
  type Da300Valores,
} from '@envase/shared';
import { FC_GRAVAR, FC_LER, crc16 } from './rtu.js';
import type { Linha } from './mestre.js';

export interface OpcoesSimulador {
  id?: number;
  /** Byte extra depois de cada resposta, como no equipamento (padrão: true). */
  byteExtra?: boolean;
}

function comCrc(corpo: Buffer): Buffer {
  const crc = crc16(corpo);
  return Buffer.concat([corpo, Buffer.from([crc & 0xff, crc >>> 8])]);
}

export class Da300Simulado {
  valores: Da300Valores = { ...da300Zerado(), envase_habilitado: true };
  /** Pedidos recebidos (para os testes conferirem o tráfego). */
  readonly pedidos: Buffer[] = [];
  /** Quando true, não responde (equipamento desligado). */
  mudo = false;
  private buffer = Buffer.alloc(0);
  private readonly id: number;
  private readonly byteExtra: boolean;

  constructor(
    private readonly linha: Linha,
    opcoes: OpcoesSimulador = {},
  ) {
    this.id = opcoes.id ?? 1;
    this.byteExtra = opcoes.byteExtra ?? true;
    linha.aoReceber((d) => this.receber(d));
  }

  /** Simula um envase concluído. */
  envasar(peso: number, tempo = 5, faixa: 'ok' | 'alto' | 'baixo' = 'ok'): void {
    Object.assign(this.valores, {
      valor_envasado: peso,
      tempo_envase: tempo,
      fim_envase: true,
      fim_envase_apos_leitura: true,
      peso_alto: faixa === 'alto',
      peso_baixo: faixa === 'baixo',
      contador_envase: this.valores.contador_envase + (faixa === 'ok' ? 1 : 0),
    });
  }

  private receber(dados: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, dados]);
    // Um pedido por vez: o mestre espera a resposta antes do próximo.
    const tamanho = this.tamanhoPedido();
    if (tamanho === null || this.buffer.length < tamanho) return;
    const pedido = this.buffer.subarray(0, tamanho);
    this.buffer = this.buffer.subarray(tamanho);
    if (pedido.readUInt16LE(tamanho - 2) !== crc16(pedido.subarray(0, tamanho - 2))) return;
    this.pedidos.push(Buffer.from(pedido));
    if (this.mudo || pedido[0] !== this.id) return;
    const resposta = this.responder(pedido);
    if (resposta) {
      const saida = this.byteExtra ? Buffer.concat([resposta, Buffer.from([0x00])]) : resposta;
      void this.linha.enviar(saida);
    }
  }

  private tamanhoPedido(): number | null {
    if (this.buffer.length < 2) return null;
    const fc = this.buffer[1];
    if (fc === FC_GRAVAR) return this.buffer.length < 7 ? null : 9 + this.buffer[6]!;
    return 8; // 03, 06 e outras de tamanho fixo
  }

  private responder(p: Buffer): Buffer | null {
    const fc = p[1];
    const inicio = p.readUInt16BE(2);
    const qtd = p.readUInt16BE(4);
    const regs = this.mapa();
    if (fc === FC_LER) {
      const corpo = Buffer.alloc(3 + 2 * qtd);
      corpo.writeUInt8(this.id, 0);
      corpo.writeUInt8(FC_LER, 1);
      corpo.writeUInt8(2 * qtd, 2);
      for (let k = 0; k < qtd; k++) corpo.writeUInt16BE(regs(inicio + k), 3 + 2 * k);
      if (
        inicio <= DA300_REGISTROS.valor_envasado &&
        inicio + qtd > DA300_REGISTROS.valor_envasado
      ) {
        this.valores.fim_envase_apos_leitura = false;
      }
      return comCrc(corpo);
    }
    if (fc === FC_GRAVAR) {
      if (qtd !== 2) return null; // o equipamento fica calado
      // Palavra alta primeiro: os 4 bytes de dados já são o float big-endian.
      if (inicio === DA300_REGISTROS.setpoint) this.valores.setpoint = p.readFloatBE(7);
      else if (inicio === DA300_REGISTROS.valor_frasco)
        this.valores.valor_frasco = p.readFloatBE(7);
      return comCrc(p.subarray(0, 6)); // nos demais: confirma e ignora
    }
    return null; // 06 e outras: sem resposta
  }

  /** Registros 22..45 com os valores atuais; fora do mapa: 0 (abaixo) e FFFF (acima). */
  private mapa(): (endereco: number) => number {
    const bloco = codificarRegistros(this.valores);
    return (endereco) => {
      if (endereco < 22) return 0;
      return bloco[endereco - 22] ?? 0xffff;
    };
  }
}
