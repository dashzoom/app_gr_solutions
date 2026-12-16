// Cenário de ponta a ponta da estação "acido": faz o papel do leitor e do operador na tela
// (pela API da web: a embalagem digitada e o início do envase), e confere o envase no banco
// da estação, no painel da tela e, depois do sync, no banco da unidade.
// Uso: node dev/e2e/cenario.ts <mqtt url> <banco da estação> <banco da unidade> <fifo do DA-300> <url da web>
import { appendFileSync } from 'node:fs';
import mqtt from 'mqtt';
import pg from 'pg';
import { uuidv7 } from '@envase/shared';

const [
  url = 'mqtt://localhost:1884',
  bancoEstacao = '',
  bancoUnidade = '',
  fifoDa300 = '',
  web = 'http://127.0.0.1:18081',
] = process.argv.slice(2);
const base = 'u/u1/e/acido';
const t0 = Date.now();
const log = (...a: unknown[]) =>
  console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(5), ...a);
const c = await mqtt.connectAsync(url, { protocolVersion: 5, clientId: `e2e-${process.pid}` });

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
c.on('message', (topico, payload) => {
  const m = JSON.parse(payload.toString());
  if (topico === `${base}/core/estado`) {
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
// Um estado retido de uma rodada anterior faria o cenário começar antes do core.
await c.publishAsync(`${base}/core/estado`, '', { retain: true });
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
const naTela = async (caminho: string, corpo: object) => {
  const r = await fetch(web + caminho, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(corpo),
  });
  if (r.status !== 202) throw new Error(`tela ${caminho}: HTTP ${r.status} ${await r.text()}`);
};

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
  ]) {
    log(`leitor: ${tipo} ${valor}`);
    await publicar('leitor/leitura', { tipo, valor });
    await new Promise((r) => setTimeout(r, 300));
  }
  log('tela: digita a embalagem E-5L');
  await naTela('/api/leitura', { tipo: 'embalagem', valor: 'E-5L' });
  await esperar(() => estado.fase === 'pronto', 3000, 'fase pronto');
  log('tela: Iniciar envase');
  await naTela('/api/cmd', { acao: 'confirmar' });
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

  const consulta = `select p.id, p.status, p.peso_alvo::float, p.peso_frasco::float, p.peso_envasado::float,
            p.tempo_envase::float, v.id_global as valvula, u.nome as operador, p.versao, p.origem_no_id
       from producao p join valvula v on v.id = p.valvula_id join usuario u on u.id = p.operador_id`;
  const ler = async (url: string) => {
    const db = new pg.Client({ connectionString: url });
    await db.connect();
    const r = await db.query(consulta);
    await db.end();
    return r.rows;
  };
  const naEstacao = await ler(bancoEstacao);
  log('estação: producao', JSON.stringify(naEstacao));
  let naUnidade: unknown[] = [];
  const fim = Date.now() + 5000;
  while (naUnidade.length === 0 || JSON.stringify(naUnidade) !== JSON.stringify(naEstacao)) {
    if (Date.now() > fim) break;
    await new Promise((r) => setTimeout(r, 200));
    naUnidade = await ler(bancoUnidade);
  }
  log('unidade: producao', JSON.stringify(naUnidade));
  const p = naEstacao[0];
  const html = await (await fetch(web + '/')).text();
  const painel = JSON.parse(/window\.PAINEL_INICIAL = (.*);<\/script>/.exec(html)?.[1] ?? 'null');
  log('tela: hoje', JSON.stringify(painel?.hoje), '| último', JSON.stringify(painel?.ultimo));
  const ok =
    painel?.hoje?.envases === '1 envase' &&
    painel?.estacao?.nome === 'Ácido' &&
    naEstacao.length === 1 &&
    p.status === 'concluido' &&
    p.peso_envasado === 5.003 &&
    p.valvula === 3 &&
    JSON.stringify(naUnidade) === JSON.stringify(naEstacao);
  log(ok ? 'RESULTADO: OK' : 'RESULTADO: FALHOU');
  process.exitCode = ok ? 0 : 1;
} catch (e) {
  log(`RESULTADO: FALHOU (${(e as Error).message})`);
  process.exitCode = 1;
} finally {
  await c.endAsync();
}
