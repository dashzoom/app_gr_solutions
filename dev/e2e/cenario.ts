// Cenário de ponta a ponta da estação "acido": faz o papel do leitor, da tela e da
// unidade (responde a reserva), e confere no banco o envase registrado.
// Uso: node dev/e2e/cenario.ts <mqtt url> <database url> <fifo do simulador do DA-300>
import { appendFileSync } from 'node:fs';
import mqtt from 'mqtt';
import pg from 'pg';
import { uuidv7 } from '@envase/shared';

const [url = 'mqtt://localhost:1884', banco = '', fifoDa300 = ''] = process.argv.slice(2);
const base = 'u/u1/e/acido';
const t0 = Date.now();
const log = (...a: unknown[]) =>
  console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(5), ...a);
const c = await mqtt.connectAsync(url, { protocolVersion: 5, clientId: `e2e-${process.pid}` });

// A unidade: concede toda reserva.
await c.subscribeAsync('u/u1/op/reserva');
let estado: {
  fase: string;
  bloqueios: string[];
  mensagem: { texto: string } | null;
  ultimo_envase: unknown;
} = {
  fase: '?',
  bloqueios: [],
  mensagem: null,
  ultimo_envase: null,
};
c.on('message', (topico, payload, pacote) => {
  const m = JSON.parse(payload.toString());
  if (topico === 'u/u1/op/reserva') {
    log('unidade: concede a reserva da OP', m.ordem_producao_id);
    const p = pacote.properties!;
    c.publish(
      p.responseTopic!,
      JSON.stringify({ ts: Date.now(), msg_id: uuidv7(), concedida: true }),
      {
        qos: 1,
        properties: { correlationData: p.correlationData! },
      },
    );
  } else if (topico === `${base}/core/estado`) {
    const e = m.estado;
    const antes = estado;
    estado = e;
    if (e.fase !== antes.fase) log(`fase: ${e.fase}`);
    if (e.mensagem?.texto !== antes.mensagem?.texto && e.mensagem)
      log(`  mensagem: ${e.mensagem.texto}`);
    if (JSON.stringify(e.bloqueios) !== JSON.stringify(antes.bloqueios))
      log(`  bloqueios: [${e.bloqueios.join('; ')}]`);
  } else if (topico === `${base}/clp/cmd/envase`) {
    const s = m.sistema;
    const r = `validações ${+s.validacao_operador}${+s.validacao_produto}${+s.validacao_embalagem} válvula ${s.valvula_ativa} Comando ${+s.comando}`;
    if (r !== ultimoClp) log(`  → CLP: ${r}`);
    ultimoClp = r;
  } else if (topico === `${base}/balanca/cmd/setpoint`) {
    log(`  → DA-300: setpoint ${m.setpoint} kg, frasco ${m.valor_frasco} kg`);
  }
});
let ultimoClp = '';
await c.subscribeAsync([
  `${base}/core/estado`,
  `${base}/clp/cmd/envase`,
  `${base}/balanca/cmd/setpoint`,
]);

const esperar = async (cond: () => boolean, ms: number, o_que: string) => {
  const fim = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fim) throw new Error(`não aconteceu em ${ms} ms: ${o_que}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
const publicar = (sufixo: string, m: object) =>
  c.publishAsync(`${base}/${sufixo}`, JSON.stringify({ ts: Date.now(), msg_id: uuidv7(), ...m }), {
    qos: 1,
  });

try {
  await esperar(
    () => estado.fase !== '?' && estado.bloqueios.length === 0,
    15000,
    'equipamentos ok',
  );
  for (const [tipo, valor] of [
    ['operador', 'C100'],
    ['op', 'OP1'],
    ['produto', 'P-ACIDO'],
    ['embalagem', 'E-5L'],
  ]) {
    log(`leitor: ${tipo} ${valor}`);
    await publicar('leitor/leitura', { tipo, valor });
    await new Promise((r) => setTimeout(r, 300));
  }
  await esperar(() => estado.fase === 'pronto', 3000, 'fase pronto');
  log('tela: confirmar');
  await publicar('core/cmd', { acao: 'confirmar' });
  await esperar(() => estado.fase === 'envasando', 5000, 'fase envasando');
  await new Promise((r) => setTimeout(r, 1000));
  log('DA-300: envase de 5.003 kg em 6.2 s');
  appendFileSync(fifoDa300, 'e 5.003 6.2\n');
  await esperar(
    () => estado.fase === 'pronto' && estado.ultimo_envase !== null,
    5000,
    'envase registrado',
  );
  await new Promise((r) => setTimeout(r, 300));

  const db = new pg.Client({ connectionString: banco });
  await db.connect();
  const r = await db.query(
    `select p.status, p.peso_alvo::float, p.peso_frasco::float, p.peso_envasado::float, p.tempo_envase::float,
            v.id_global as valvula, u.nome as operador
       from producao p join valvula v on v.id = p.valvula_id join usuario u on u.id = p.operador_id`,
  );
  const out = await db.query(
    `select count(*)::int as n from sync_outbox where entidade = 'producao'`,
  );
  await db.end();
  log('banco: producao', JSON.stringify(r.rows), `| outbox producao: ${out.rows[0].n}`);
  const p = r.rows[0];
  const ok =
    r.rows.length === 1 && p.status === 'concluido' && p.peso_envasado === 5.003 && p.valvula === 3;
  log(ok ? 'RESULTADO: OK' : 'RESULTADO: FALHOU');
  process.exitCode = ok ? 0 : 1;
} catch (e) {
  log(`RESULTADO: FALHOU (${(e as Error).message})`);
  process.exitCode = 1;
} finally {
  await c.endAsync();
}
