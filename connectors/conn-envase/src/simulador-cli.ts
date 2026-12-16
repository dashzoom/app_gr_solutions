#!/usr/bin/env node
// DA-300 simulado numa serial (para desenvolver sem o equipamento):
//   socat -d -d pty,raw,echo=0,link=/tmp/da300-sim pty,raw,echo=0,link=/tmp/da300-mestre
//   node dist/simulador-cli.js /tmp/da300-sim
//   DA300_PORTA=/tmp/da300-mestre UNIDADE=dev ESTACAO=e1 node dist/main.js
// No terminal do simulador: "e <peso> [tempo] [ok|alto|baixo]" simula um envase,
// "p <peso>" muda o peso na balança, "m" liga/desliga o modo mudo.
import { createInterface } from 'node:readline';
import { abrirSerial } from './linha-serial.js';
import { Da300Simulado } from './simulador.js';

async function main(): Promise<void> {
  const [caminho = '/tmp/da300-sim', baud = '19200'] = process.argv.slice(2);
  const linha = await abrirSerial(caminho, Number(baud));
  const sim = new Da300Simulado(linha);
  sim.valores.setpoint = 1;
  sim.valores.valor_frasco = 0.05;
  console.log(
    `DA-300 simulado em ${caminho} (${baud}); comandos: e <peso> [tempo] [faixa] | p <peso> | m`,
  );
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (l) => {
    const [cmd, a, b, c] = l.trim().split(/\s+/);
    if (cmd === 'e' && a) {
      sim.envasar(Number(a), b ? Number(b) : 5, (c as 'ok' | 'alto' | 'baixo') ?? 'ok');
      console.log(`envase ${a} kg`);
    } else if (cmd === 'p' && a) {
      sim.valores.peso_balanca = Number(a);
    } else if (cmd === 'm') {
      sim.mudo = !sim.mudo;
      console.log(sim.mudo ? 'mudo' : 'respondendo');
    }
    console.log(JSON.stringify(sim.valores));
  });
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
