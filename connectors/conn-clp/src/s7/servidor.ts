import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import {
  FUNCAO,
  PDU_PADRAO,
  RETORNO,
  ehPedidoConexao,
  lerPedido,
  respostaConexao,
  respostaErro,
  respostaEscrita,
  respostaLeitura,
  respostaSetup,
  separarQuadros,
  type ItemLido,
} from './protocolo.js';

const AREA_DB = 0x84;

export interface OpcoesServidorS7 {
  /** Maior PDU aceito na negociação. */
  pduMax?: number;
}

/**
 * Servidor S7 em memória (simulador): DBs não otimizadas registradas com
 * registrarDb, acessadas por PUT/GET como num S7-1200.
 */
export class ServidorS7 {
  readonly dbs = new Map<number, Buffer>();
  /** Chamado depois de cada escrita aplicada. */
  aoGravar: ((db: number, inicio: number, dados: Buffer) => void) | null = null;
  /** Quando true, recebe os pedidos e não responde (CLP travado). */
  mudo = false;
  private readonly servidor: Server;
  private readonly conexoes = new Set<Socket>();
  private readonly pduMax: number;

  constructor(opcoes: OpcoesServidorS7 = {}) {
    this.pduMax = opcoes.pduMax ?? PDU_PADRAO;
    this.servidor = createServer((s) => this.atender(s));
  }

  registrarDb(numero: number, tamanho: number): Buffer {
    const b = Buffer.alloc(tamanho);
    this.dbs.set(numero, b);
    return b;
  }

  /** Escuta em host:porta (porta 0 = livre) e devolve a porta usada. */
  escutar(porta = 0, host = '127.0.0.1'): Promise<number> {
    return new Promise((resolve, reject) => {
      this.servidor.once('error', reject);
      this.servidor.listen(porta, host, () => {
        this.servidor.off('error', reject);
        resolve((this.servidor.address() as AddressInfo).port);
      });
    });
  }

  /** Derruba todas as conexões abertas (como um CLP que reinicia). */
  derrubarConexoes(): void {
    for (const s of this.conexoes) s.destroy();
    this.conexoes.clear();
  }

  fechar(): Promise<void> {
    this.derrubarConexoes();
    return new Promise((resolve) => this.servidor.close(() => resolve()));
  }

  private atender(s: Socket): void {
    this.conexoes.add(s);
    s.setNoDelay(true);
    let buf: Buffer = Buffer.alloc(0);
    s.on('close', () => this.conexoes.delete(s));
    s.on('error', () => s.destroy());
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      try {
        const r = separarQuadros(buf);
        buf = r.resto;
        for (const q of r.quadros) {
          const resposta = this.responder(q);
          if (resposta && !this.mudo) s.write(resposta);
        }
      } catch {
        s.destroy();
      }
    });
  }

  private responder(q: Buffer): Buffer | null {
    if (ehPedidoConexao(q)) return respostaConexao(q);
    const p = lerPedido(q);
    switch (p.funcao) {
      case FUNCAO.setup:
        return respostaSetup(p.pduRef, Math.min(p.pdu ?? PDU_PADRAO, this.pduMax));
      case FUNCAO.ler:
        return respostaLeitura(
          p.pduRef,
          p.itens.map((it) => {
            const r = this.localizar(it);
            return typeof r === 'number' ? r : Buffer.from(r);
          }),
        );
      case FUNCAO.gravar:
        return respostaEscrita(
          p.pduRef,
          p.itens.map((it, k) => {
            const dados = p.dadosItens[k] ?? Buffer.alloc(0);
            if (dados.length !== it.tamanho) return RETORNO.tipoInconsistente;
            const r = this.localizar(it);
            if (typeof r === 'number') return r;
            dados.copy(r);
            this.aoGravar?.(it.db, it.inicio, dados);
            return RETORNO.ok;
          }),
        );
      default:
        return respostaErro(p.pduRef, p.funcao, 0x8104);
    }
  }

  /** A fatia da DB endereçada pelo item, ou o código de erro. */
  private localizar(it: ItemLido): Buffer | number {
    if (it.area !== AREA_DB) return RETORNO.objetoInexistente;
    const db = this.dbs.get(it.db);
    if (!db) return RETORNO.objetoInexistente;
    if (it.inicio + it.tamanho > db.length) return RETORNO.enderecoInvalido;
    return db.subarray(it.inicio, it.inicio + it.tamanho);
  }
}
