#!/usr/bin/env node
// Lê a DB3 do CLP e mostra as Centrals, SEM gravar nada: primeiro teste num CLP real
// (conexão, PUT/GET liberado, DB3 não otimizada, endereços).
// Uso: clp-ler <host> [central | todas] [porta=102] [rack=0] [slot=1]
import {
  CENTRAL_PRIMEIRA,
  CENTRAL_TAMANHO,
  CENTRAL_ULTIMA,
  DB3_NUMERO,
  DB3_TAMANHO,
  decodificarCentral,
  offsetCentral,
} from '@envase/shared';
import { ClienteS7 } from './s7/cliente.js';

const [host, qual = 'todas', porta = '102', rack = '0', slot = '1'] = process.argv.slice(2);
if (!host) {
  console.error('uso: clp-ler <host> [central | todas] [porta=102] [rack=0] [slot=1]');
  process.exit(2);
}

const cliente = new ClienteS7({
  host,
  porta: Number(porta),
  rack: Number(rack),
  slot: Number(slot),
  timeoutMs: 3000,
});
try {
  const t0 = performance.now();
  const db = await cliente.lerDb(DB3_NUMERO, 0, DB3_TAMANHO);
  const ms = (performance.now() - t0).toFixed(0);
  console.log(
    `conectado: PDU ${cliente.pdu}, DB${DB3_NUMERO} com ${db.length} bytes lidos em ${ms} ms`,
  );
  const centrais =
    qual === 'todas'
      ? Array.from(
          { length: CENTRAL_ULTIMA - CENTRAL_PRIMEIRA + 1 },
          (_, i) => i + CENTRAL_PRIMEIRA,
        )
      : [Number(qual)];
  for (const n of centrais) {
    const o = offsetCentral(n);
    const bytes = db.subarray(o, o + CENTRAL_TAMANHO);
    const vazia = bytes.every((b) => b === 0);
    if (qual === 'todas' && vazia) continue;
    console.log(
      `\nCentral[${n}] (bytes ${o} a ${o + CENTRAL_TAMANHO - 1}): ${bytes.toString('hex')}`,
    );
    console.log(JSON.stringify(decodificarCentral(bytes), null, 1));
  }
  if (qual === 'todas') console.log('\n(Centrals zeradas omitidas)');
  // Leitura de um byte além da DB3: o CLP deve recusar com "endereço fora da DB".
  await cliente.lerDb(DB3_NUMERO, DB3_TAMANHO, 1).then(
    () => console.log(`\natenção: a DB${DB3_NUMERO} tem mais de ${DB3_TAMANHO} bytes`),
    (e: Error) => console.log(`\nfim da DB${DB3_NUMERO} confere (${e.message})`),
  );
} catch (e) {
  console.error(`falhou: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await cliente.fechar();
}
