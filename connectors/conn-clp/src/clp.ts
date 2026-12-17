import { CENTRAL_TAMANHO, DB3_NUMERO, DB3_TAMANHO, offsetCentral } from '@envase/shared';
import type { ClienteS7 } from './s7/cliente.js';

/** O CLP visto pelo conector: a Central da estação na DB3. */
export interface Clp {
  lerCentral(n: number): Promise<Uint8Array>;
  gravarCentral(n: number, bytes: Uint8Array): Promise<void>;
  fechar(): Promise<void>;
}

export class ClpS7 implements Clp {
  constructor(
    private readonly cliente: ClienteS7,
    private readonly db = DB3_NUMERO,
  ) {}

  lerCentral(n: number): Promise<Uint8Array> {
    return this.cliente.lerDb(this.db, offsetCentral(n), CENTRAL_TAMANHO);
  }

  gravarCentral(n: number, bytes: Uint8Array): Promise<void> {
    if (bytes.length !== CENTRAL_TAMANHO) {
      throw new RangeError(`a Central tem ${CENTRAL_TAMANHO} bytes, vieram ${bytes.length}`);
    }
    return this.cliente.gravarDb(this.db, offsetCentral(n), bytes);
  }

  fechar(): Promise<void> {
    return this.cliente.fechar();
  }

  /** A DB3 inteira (supervisão na unidade). */
  lerDb3(): Promise<Uint8Array> {
    return this.cliente.lerDb(this.db, 0, DB3_TAMANHO);
  }
}
