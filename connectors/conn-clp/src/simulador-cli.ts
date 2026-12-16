#!/usr/bin/env node
// CLP simulado com a DB3, para desenvolver sem o S7-1200.
// Uso: clp-simulador [porta=10102] [host=127.0.0.1]
// Comandos no terminal: "s" STOP/RUN, "c <n>" mostra a Central n, "q" sai.
import { createInterface } from 'node:readline';
import { CENTRAL_PRIMEIRA, CENTRAL_ULTIMA } from '@envase/shared';
import { ClpSimulado } from './simulador.js';

const porta = Number(process.argv[2] ?? 10102);
const host = process.argv[3] ?? '127.0.0.1';
const clp = new ClpSimulado();
const valvulas = new Map<number, number>();

clp.servidor.aoGravar = () => {
  for (let n = CENTRAL_PRIMEIRA; n <= CENTRAL_ULTIMA; n++) {
    const v = clp.valvulaAberta(n);
    if (v !== (valvulas.get(n) ?? 0)) {
      console.log(v ? `Central[${n}]: abre a válvula ${v}` : `Central[${n}]: válvula fechada`);
      valvulas.set(n, v);
    }
  }
};

// O watchdog fecha a válvula sem nenhuma escrita: confere também em tempo.
setInterval(() => clp.servidor.aoGravar?.(0, 0, Buffer.alloc(0)), 200).unref();

const p = await clp.iniciar(porta, host);
console.log(
  `CLP simulado em ${host}:${p}, DB3 com 612 bytes (rack 0, slot 1). "s" STOP/RUN, "c <n>", "q".`,
);

createInterface({ input: process.stdin }).on('line', (linha) => {
  const [cmd, arg] = linha.trim().split(/\s+/);
  if (cmd === 's') {
    clp.emRun = !clp.emRun;
    console.log(clp.emRun ? 'RUN' : 'STOP (não zera o LifeBit)');
  } else if (cmd === 'c') {
    const n = Number(arg ?? 1);
    console.log(JSON.stringify({ ...clp.central(n), lifebit_vivo: clp.lifebitVivo(n) }, null, 1));
  } else if (cmd === 'q') {
    void clp.parar().then(() => process.exit(0));
  }
});
