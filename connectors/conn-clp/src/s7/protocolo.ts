// S7comm sobre ISO-on-TCP (RFC 1006), só o que o conn-clp usa: conexão, negociação
// de PDU e leitura/escrita de bytes em DB. Serve ao cliente e ao servidor simulado.
//
// Quadro: TPKT (4 bytes: 03 00 + tamanho total) + COTP + S7.
//   COTP CR/CC (conexão): tamanho, E0/D0, refs, classe e parâmetros (TPDU, TSAPs).
//   COTP DT (dados): 02 F0 80.
//   S7: 32, ROSCTR (1 = job, 3 = ack_data), 00 00, PDU ref, tam. parâmetros, tam. dados
//   [+ classe e código de erro no ack_data], parâmetros, dados.

export const PORTA_S7 = 102;

const TPKT_VERSAO = 0x03;
const COTP_CR = 0xe0;
const COTP_CC = 0xd0;
const COTP_DT = 0xf0;
const S7_ID = 0x32;
const ROSCTR_JOB = 0x01;
const ROSCTR_ACK_DATA = 0x03;

export const FUNCAO = { setup: 0xf0, ler: 0x04, gravar: 0x05 } as const;
const AREA_DB = 0x84;
const TS_BYTE = 0x02; // transport size do item: BYTE
const TS_DADOS_BITS = 0x04; // nos dados: tamanho em bits (BYTE/WORD/DWORD)

/** Código de retorno de um item (0xFF = sucesso). */
export const RETORNO = {
  ok: 0xff,
  falhaHardware: 0x01,
  acessoNegado: 0x03,
  enderecoInvalido: 0x05,
  tipoNaoSuportado: 0x06,
  tipoInconsistente: 0x07,
  objetoInexistente: 0x0a,
} as const;

const TEXTO_RETORNO: Record<number, string> = {
  [RETORNO.falhaHardware]: 'falha de hardware',
  [RETORNO.acessoNegado]: 'acesso negado (libere PUT/GET no CLP?)',
  [RETORNO.enderecoInvalido]: 'endereço fora da DB',
  [RETORNO.tipoNaoSuportado]: 'tipo não suportado',
  [RETORNO.tipoInconsistente]: 'tipo de dado inconsistente',
  [RETORNO.objetoInexistente]: 'DB inexistente ou otimizada',
};

export class ErroS7 extends Error {
  override name = 'ErroS7';
}

export function textoRetorno(codigo: number): string {
  return `${TEXTO_RETORNO[codigo] ?? 'erro'} (0x${codigo.toString(16).padStart(2, '0')})`;
}

const h = (n: number) => `0x${n.toString(16).padStart(4, '0')}`;

// ---------------------------------------------------------------- TPKT

export function tpkt(corpo: Buffer): Buffer {
  const cab = Buffer.from([TPKT_VERSAO, 0x00, 0, 0]);
  cab.writeUInt16BE(corpo.length + 4, 2);
  return Buffer.concat([cab, corpo]);
}

/**
 * Separa quadros TPKT de um fluxo TCP. Devolve os quadros completos e o resto
 * (início de um quadro ainda incompleto).
 */
export function separarQuadros(buf: Buffer): { quadros: Buffer[]; resto: Buffer } {
  const quadros: Buffer[] = [];
  let i = 0;
  while (buf.length - i >= 4) {
    if (buf[i] !== TPKT_VERSAO) throw new ErroS7(`TPKT inválido: versão ${buf[i]}`);
    const tam = buf.readUInt16BE(i + 2);
    if (tam < 7) throw new ErroS7(`TPKT inválido: tamanho ${tam}`);
    if (buf.length - i < tam) break;
    quadros.push(buf.subarray(i, i + tam));
    i += tam;
  }
  return { quadros, resto: buf.subarray(i) };
}

// ---------------------------------------------------------------- COTP

export interface Tsaps {
  local: number;
  remoto: number;
}

/**
 * TSAPs do snap7: local 0x0100; remoto = tipo de conexão (1 = PG) << 8 + rack × 32 + slot.
 * S7-1200/1500: rack 0, slot 1 (ou 0).
 */
export function tsapsPara(rack: number, slot: number, tipoConexao = 1): Tsaps {
  return { local: 0x0100, remoto: (tipoConexao << 8) | (rack * 0x20 + slot) };
}

function parametrosCotp(t: Tsaps): number[] {
  // Mesma ordem do snap7: TSAP local, TSAP remoto, TPDU de 1024 bytes.
  // prettier-ignore
  return [
    0xc1, 0x02, t.local >> 8, t.local & 0xff,
    0xc2, 0x02, t.remoto >> 8, t.remoto & 0xff,
    0xc0, 0x01, 0x0a,
  ];
}

export function pedidoConexao(t: Tsaps): Buffer {
  const resto = [COTP_CR, 0x00, 0x00, 0x00, 0x01, 0x00, ...parametrosCotp(t)];
  return tpkt(Buffer.from([resto.length, ...resto]));
}

export function respostaConexao(pedido: Buffer): Buffer {
  const li = pedido[4] ?? 0;
  const params = pedido.subarray(4 + 7, 4 + 1 + li);
  const srcRefCliente = pedido.subarray(8, 10);
  const resto = Buffer.concat([
    Buffer.from([COTP_CC, srcRefCliente[0] ?? 0, srcRefCliente[1] ?? 0, 0x00, 0x01, 0x00]),
    params,
  ]);
  return tpkt(Buffer.concat([Buffer.from([resto.length]), resto]));
}

export function ehPedidoConexao(q: Buffer): boolean {
  return q[5] === COTP_CR;
}

export function conferirConexaoAceita(q: Buffer): void {
  if (q[5] !== COTP_CC) {
    throw new ErroS7(`o CLP recusou a conexão ISO (COTP 0x${(q[5] ?? 0).toString(16)})`);
  }
}

// ---------------------------------------------------------------- S7

const COTP_DADOS = Buffer.from([0x02, COTP_DT, 0x80]);
const INICIO_S7 = 4 + COTP_DADOS.length; // depois do TPKT e do COTP DT

function quadroS7(
  rosctr: number,
  pduRef: number,
  parametros: Buffer,
  dados: Buffer,
  erro?: [number, number],
): Buffer {
  const cab = Buffer.alloc(rosctr === ROSCTR_ACK_DATA ? 12 : 10);
  cab[0] = S7_ID;
  cab[1] = rosctr;
  cab.writeUInt16BE(pduRef & 0xffff, 4);
  cab.writeUInt16BE(parametros.length, 6);
  cab.writeUInt16BE(dados.length, 8);
  if (rosctr === ROSCTR_ACK_DATA) {
    cab[10] = erro?.[0] ?? 0;
    cab[11] = erro?.[1] ?? 0;
  }
  return tpkt(Buffer.concat([COTP_DADOS, cab, parametros, dados]));
}

export interface MensagemS7 {
  rosctr: number;
  pduRef: number;
  erroClasse: number;
  erroCodigo: number;
  parametros: Buffer;
  dados: Buffer;
}

/** Lê o S7 de dentro de um quadro COTP DT. */
export function lerMensagem(q: Buffer): MensagemS7 {
  if (q[5] !== COTP_DT) throw new ErroS7(`esperava COTP DT, veio 0x${(q[5] ?? 0).toString(16)}`);
  const s = q.subarray(INICIO_S7);
  if (s[0] !== S7_ID || s.length < 10) throw new ErroS7('cabeçalho S7 inválido');
  const rosctr = s[1] ?? 0;
  const tamCab = rosctr === 2 || rosctr === ROSCTR_ACK_DATA ? 12 : 10;
  const tamPar = s.readUInt16BE(6);
  const tamDados = s.readUInt16BE(8);
  if (s.length < tamCab + tamPar + tamDados) throw new ErroS7('mensagem S7 truncada');
  return {
    rosctr,
    pduRef: s.readUInt16BE(4),
    erroClasse: tamCab === 12 ? (s[10] ?? 0) : 0,
    erroCodigo: tamCab === 12 ? (s[11] ?? 0) : 0,
    parametros: s.subarray(tamCab, tamCab + tamPar),
    dados: s.subarray(tamCab + tamPar, tamCab + tamPar + tamDados),
  };
}

function conferirAck(m: MensagemS7, funcao: number, pduRef: number): void {
  if (m.rosctr !== ROSCTR_ACK_DATA) throw new ErroS7(`resposta S7 inesperada (ROSCTR ${m.rosctr})`);
  if (m.pduRef !== (pduRef & 0xffff)) {
    throw new ErroS7(`PDU ref ${m.pduRef} não confere com o pedido ${pduRef}`);
  }
  if (m.erroClasse || m.erroCodigo) {
    const codigo = (m.erroClasse << 8) | m.erroCodigo;
    const dica = codigo === 0x8104 ? ' (função não permitida: libere PUT/GET no CLP?)' : '';
    throw new ErroS7(`o CLP respondeu erro ${h(codigo)}${dica}`);
  }
  if (m.parametros[0] !== funcao) {
    throw new ErroS7(
      `resposta à função 0x${(m.parametros[0] ?? 0).toString(16)}, pedida 0x${funcao.toString(16)}`,
    );
  }
}

// --- Negociação (Setup Communication)

export const PDU_PADRAO = 480;

export function pedidoSetup(pduRef: number, pdu = PDU_PADRAO): Buffer {
  const p = Buffer.from([FUNCAO.setup, 0x00, 0x00, 0x01, 0x00, 0x01, 0, 0]);
  p.writeUInt16BE(pdu, 6);
  return quadroS7(ROSCTR_JOB, pduRef, p, Buffer.alloc(0));
}

/** Tamanho de PDU aceito pelo CLP. */
export function lerRespostaSetup(q: Buffer, pduRef: number): number {
  const m = lerMensagem(q);
  conferirAck(m, FUNCAO.setup, pduRef);
  if (m.parametros.length < 8) throw new ErroS7('resposta de setup curta');
  return m.parametros.readUInt16BE(6);
}

export function respostaSetup(pduRef: number, pdu: number): Buffer {
  const p = Buffer.from([FUNCAO.setup, 0x00, 0x00, 0x01, 0x00, 0x01, 0, 0]);
  p.writeUInt16BE(pdu, 6);
  return quadroS7(ROSCTR_ACK_DATA, pduRef, p, Buffer.alloc(0));
}

// --- Itens de endereço (DB, byte inicial, quantidade de bytes)

export interface ItemDb {
  db: number;
  inicio: number;
  tamanho: number;
}

function itemEndereco({ db, inicio, tamanho }: ItemDb): Buffer {
  const b = Buffer.alloc(12);
  b[0] = 0x12;
  b[1] = 0x0a;
  b[2] = 0x10; // S7ANY
  b[3] = TS_BYTE;
  b.writeUInt16BE(tamanho, 4);
  b.writeUInt16BE(db, 6);
  b[8] = AREA_DB;
  const bit = inicio * 8;
  b[9] = (bit >> 16) & 0xff;
  b[10] = (bit >> 8) & 0xff;
  b[11] = bit & 0xff;
  return b;
}

export interface ItemLido extends ItemDb {
  area: number;
  tipo: number;
}

function lerItens(par: Buffer): ItemLido[] {
  const n = par[1] ?? 0;
  const itens: ItemLido[] = [];
  for (let k = 0; k < n; k++) {
    const b = par.subarray(2 + 12 * k, 14 + 12 * k);
    if (b.length < 12 || b[0] !== 0x12) throw new ErroS7('item de endereço inválido');
    itens.push({
      tipo: b[3] ?? 0,
      tamanho: b.readUInt16BE(4),
      db: b.readUInt16BE(6),
      area: b[8] ?? 0,
      inicio: (((b[9] ?? 0) << 16) | ((b[10] ?? 0) << 8) | (b[11] ?? 0)) >> 3,
    });
  }
  return itens;
}

// --- Leitura

/** Bytes de dados que cabem numa resposta de leitura de um item. */
export const maxLeitura = (pdu: number) => pdu - 18;
/** Bytes de dados que cabem num pedido de escrita de um item. */
export const maxEscrita = (pdu: number) => pdu - 28;

export function pedidoLeitura(pduRef: number, item: ItemDb): Buffer {
  const p = Buffer.concat([Buffer.from([FUNCAO.ler, 1]), itemEndereco(item)]);
  return quadroS7(ROSCTR_JOB, pduRef, p, Buffer.alloc(0));
}

export function lerRespostaLeitura(q: Buffer, pduRef: number, esperado: number): Buffer {
  const m = lerMensagem(q);
  conferirAck(m, FUNCAO.ler, pduRef);
  const d = m.dados;
  if (d.length < 4) throw new ErroS7('resposta de leitura sem dados');
  if (d[0] !== RETORNO.ok) throw new ErroS7(`leitura recusada: ${textoRetorno(d[0] ?? 0)}`);
  // 0x04 = tamanho em bits; 0x09 (octet string) = em bytes
  const tam = d[1] === TS_DADOS_BITS ? d.readUInt16BE(2) >> 3 : d.readUInt16BE(2);
  if (tam !== esperado || d.length < 4 + tam) {
    throw new ErroS7(`leitura com ${tam} bytes, pedidos ${esperado}`);
  }
  return Buffer.from(d.subarray(4, 4 + tam));
}

// --- Escrita

export function pedidoEscrita(pduRef: number, db: number, inicio: number, dados: Buffer): Buffer {
  const p = Buffer.concat([
    Buffer.from([FUNCAO.gravar, 1]),
    itemEndereco({ db, inicio, tamanho: dados.length }),
  ]);
  const cab = Buffer.from([0x00, TS_DADOS_BITS, 0, 0]);
  cab.writeUInt16BE(dados.length * 8, 2);
  return quadroS7(ROSCTR_JOB, pduRef, p, Buffer.concat([cab, dados]));
}

export function lerRespostaEscrita(q: Buffer, pduRef: number): void {
  const m = lerMensagem(q);
  conferirAck(m, FUNCAO.gravar, pduRef);
  const r = m.dados[0];
  if (r !== RETORNO.ok) throw new ErroS7(`escrita recusada: ${textoRetorno(r ?? 0)}`);
}

// ---------------------------------------------------------------- lado do servidor (simulador)

export interface PedidoRecebido {
  funcao: number;
  pduRef: number;
  /** setup: PDU pedido. */
  pdu?: number;
  itens: ItemLido[];
  /** escrita: os dados de cada item. */
  dadosItens: Buffer[];
}

export function lerPedido(q: Buffer): PedidoRecebido {
  const m = lerMensagem(q);
  if (m.rosctr !== ROSCTR_JOB) throw new ErroS7(`esperava job, veio ROSCTR ${m.rosctr}`);
  const funcao = m.parametros[0] ?? 0;
  if (funcao === FUNCAO.setup) {
    return {
      funcao,
      pduRef: m.pduRef,
      pdu: m.parametros.readUInt16BE(6),
      itens: [],
      dadosItens: [],
    };
  }
  const itens = funcao === FUNCAO.ler || funcao === FUNCAO.gravar ? lerItens(m.parametros) : [];
  const dadosItens: Buffer[] = [];
  if (funcao === FUNCAO.gravar) {
    let i = 0;
    for (let k = 0; k < itens.length; k++) {
      const ts = m.dados[i + 1];
      const n = m.dados.readUInt16BE(i + 2);
      const tam = ts === TS_DADOS_BITS ? n >> 3 : n;
      dadosItens.push(Buffer.from(m.dados.subarray(i + 4, i + 4 + tam)));
      i += 4 + tam + (tam % 2);
    }
  }
  return { funcao, pduRef: m.pduRef, itens, dadosItens };
}

/** Resposta de leitura: por item, os bytes lidos ou um código de retorno de erro. */
export function respostaLeitura(pduRef: number, resultados: (Buffer | number)[]): Buffer {
  const partes: Buffer[] = [];
  resultados.forEach((r, k) => {
    const ultimo = k === resultados.length - 1;
    if (typeof r === 'number') {
      partes.push(Buffer.from([r, 0x00, 0x00, 0x00]));
      return;
    }
    const cab = Buffer.from([RETORNO.ok, TS_DADOS_BITS, 0, 0]);
    cab.writeUInt16BE(r.length * 8, 2);
    partes.push(cab, r);
    if (!ultimo && r.length % 2) partes.push(Buffer.alloc(1));
  });
  const p = Buffer.from([FUNCAO.ler, resultados.length]);
  return quadroS7(ROSCTR_ACK_DATA, pduRef, p, Buffer.concat(partes));
}

export function respostaEscrita(pduRef: number, retornos: number[]): Buffer {
  const p = Buffer.from([FUNCAO.gravar, retornos.length]);
  return quadroS7(ROSCTR_ACK_DATA, pduRef, p, Buffer.from(retornos));
}

/** Resposta de erro no cabeçalho (ex.: 0x8104, função não suportada). */
export function respostaErro(pduRef: number, funcao: number, codigo: number): Buffer {
  return quadroS7(ROSCTR_ACK_DATA, pduRef, Buffer.from([funcao, 0]), Buffer.alloc(0), [
    codigo >> 8,
    codigo & 0xff,
  ]);
}
