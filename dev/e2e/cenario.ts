// Cenário de ponta a ponta da estação "acido": faz o papel do leitor (códigos sem tipo) e do
// operador na tela (pela API da web: PIN e senha, embalagem escolhida na lista, encerrar a OP). A estação
// libera sozinha, registra dois envases com os consumos, e tudo é conferido no banco da
// estação, no painel da tela e, depois do sync, no banco da unidade.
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
  log('tela: PIN 1001 e senha da Ana');
  await naTela('/api/identificar', { pin: '1001', senha: '1234' });
  await esperar(() => estado.operador !== null, 3000, 'operador identificado');
  // O leitor não sabe o tipo do código: o core reconhece pelo cadastro.
  for (const valor of ['OP1', 'P-ACIDO']) {
    log(`leitor: ${valor}`);
    await publicar('leitor/leitura', { tipo: 'desconhecido', valor });
    await new Promise((r) => setTimeout(r, 300));
  }
  log('tela: escolhe a embalagem E-5L na lista (confirmação)');
  await naTela('/api/selecionar', { campo: 'embalagem' });
  await naTela('/api/escolher', { campo: 'embalagem', valor: 'E-5L' });
  // Tudo confirmado: o core prepara o DA-300 e libera sozinho.
  await esperar(() => estado.fase === 'liberado', 5000, 'fase liberado');
  for (const [peso, tempo] of [
    ['5.003', '6.2'],
    ['4.998', '6.0'],
  ]) {
    await new Promise((r) => setTimeout(r, 500));
    log(`DA-300: envase de ${peso} kg em ${tempo} s`);
    appendFileSync(fifoDa300, `e ${peso} ${tempo}\n`);
    await esperar(
      () =>
        (estado.ultimo_envase as { peso_envasado?: number } | null)?.peso_envasado === Number(peso),
      5000,
      `envase de ${peso} registrado`,
    );
  }
  await new Promise((r) => setTimeout(r, 300));
  const html = await (await fetch(web + '/')).text();
  const painel = JSON.parse(/window\.PAINEL_INICIAL = (.*);<\/script>/.exec(html)?.[1] ?? 'null');
  log('tela: nesta OP', painel?.nestaOp, '| hoje', JSON.stringify(painel?.hoje));
  log('tela: Encerrar OP');
  await naTela('/api/cmd', { acao: 'encerrar_op' });
  await esperar(() => estado.fase === 'sem_operador', 3000, 'OP encerrada');

  const consulta = `select p.id, p.status, p.op_codigo, p.peso_alvo::float, p.peso_envasado::float,
            v.id_global as valvula, u.nome as operador,
            (select json_agg(json_build_object('q', c.quantidade::float, 'u', c.unidade_medida)
                             order by c.unidade_medida)
               from consumo c where c.producao_id = p.id) as consumos
       from producao p join valvula v on v.id = p.valvula_id join usuario u on u.id = p.operador_id
      order by p.inicio`;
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
  while (JSON.stringify(naUnidade) !== JSON.stringify(naEstacao)) {
    if (Date.now() > fim) break;
    await new Promise((r) => setTimeout(r, 200));
    naUnidade = await ler(bancoUnidade);
  }
  log('unidade: producao', JSON.stringify(naUnidade));
  const ok =
    painel?.nestaOp === '2 envases' &&
    painel?.hoje?.envases === '2 envases' &&
    painel?.estacao?.nome === 'Ácido' &&
    naEstacao.length === 2 &&
    naEstacao.every((p) => p.status === 'concluido' && p.valvula === 3 && p.op_codigo === 'OP1') &&
    naEstacao[0].peso_envasado === 5.003 &&
    JSON.stringify(naEstacao[1].consumos) ===
      JSON.stringify([
        { q: 4.998, u: 'kg' },
        { q: 1, u: 'un' },
      ]) &&
    JSON.stringify(naUnidade) === JSON.stringify(naEstacao);
  log(ok ? 'RESULTADO: OK' : 'RESULTADO: FALHOU');
  process.exitCode = ok ? 0 : 1;
} catch (e) {
  log(`RESULTADO: FALHOU (${(e as Error).message})`);
  process.exitCode = 1;
} finally {
  await c.endAsync();
}
