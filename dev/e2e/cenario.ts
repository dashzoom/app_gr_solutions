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
  op_completa?: boolean;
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
  // OP3: o ERP prevê 4 envases de 5 L (20 kg); ao completar, a válvula fecha.
  const ops = await (await fetch(web + '/api/opcoes/op')).json();
  const op3 = ops.opcoes?.find((o: { codigo: string }) => o.codigo === 'OP3')?.op;
  log('tela: OP3 na lista', JSON.stringify(op3));
  for (const valor of ['OP3', 'P-FINAL']) {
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
    ['5.001', '6.1'],
    ['4.997', '6.0'],
  ]) {
    // Acima do intervalo mínimo entre envases (envase.intervalo_minimo_s, 2 s).
    await new Promise((r) => setTimeout(r, 2200));
    log(`DA-300: envase de ${peso} kg em ${tempo} s`);
    appendFileSync(fifoDa300, `e ${peso} ${tempo}\n`);
    await esperar(
      () =>
        (estado.ultimo_envase as { peso_envasado?: number } | null)?.peso_envasado === Number(peso),
      5000,
      `envase de ${peso} registrado`,
    );
    if (peso === '5.003') {
      // O DA-300 sinaliza o mesmo envase de novo (visto na bancada): não pode virar outro.
      log('DA-300: o mesmo envase de novo (repique)');
      appendFileSync(fifoDa300, `e ${peso} ${tempo}\n`);
    }
  }
  await esperar(() => estado.op_completa === true, 3000, 'OP completa');
  // Completa: o core tira a liberação (Comando 0 no CLP).
  await esperar(() => estado.fase !== 'liberado', 3000, 'válvula bloqueada');
  const faseCompleta = estado.fase;
  await new Promise((r) => setTimeout(r, 300));
  const html = await (await fetch(web + '/')).text();
  const painel = JSON.parse(/window\.PAINEL_INICIAL = (.*);<\/script>/.exec(html)?.[1] ?? 'null');
  log('tela: OP', JSON.stringify(painel?.op), '| hoje', JSON.stringify(painel?.hoje));
  log('tela: fase', painel?.fase?.texto, '| registros', painel?.registros?.length);
  const daOp = await (await fetch(web + '/api/consulta/envases?filtro=op')).json();
  log('tela: consulta da OP', JSON.stringify(daOp.total));
  log(`tela: ${painel?.principal?.texto}`);
  await naTela('/api/cmd', { acao: 'concluir_op' });
  await esperar(() => estado.fase === 'sem_operador', 3000, 'OP concluída');
  const listaDepois = await (await fetch(web + '/api/opcoes/op')).json();
  const naLista = listaDepois.opcoes?.some((o: { codigo: string }) => o.codigo === 'OP3');
  const hoje = new Date();
  const d = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`;
  const consultaOps = await (await fetch(`${web}/api/consulta/ops?de=${d}&ate=${d}`)).json();
  const op3Consulta = consultaOps.ops?.find((o: { codigo: string }) => o.codigo === 'OP3');
  log('tela: OP3 na lista depois de concluir', naLista, '| consulta', op3Consulta?.situacao);

  // Supervisor cancela o último envase pela tela (o Caio ganha PIN e senha na estação).
  const sql = async (url: string, texto: string) => {
    const db = new pg.Client({ connectionString: url });
    await db.connect();
    const r = await db.query(texto);
    await db.end();
    return r.rows;
  };
  await sql(
    bancoEstacao,
    `update usuario set login = '1003', senha_hash = (select senha_hash from usuario where login = '1001')
      where codigo = 'C300'`,
  );
  const [ultimo] = await sql(
    bancoEstacao,
    `select id from producao where status = 'concluido' order by inicio desc limit 1`,
  );
  const cancelar = async (pin: string, senha: string) => {
    const r = await fetch(web + '/api/supervisor/cancelar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ producao_id: ultimo.id, motivo: 'Envase de teste', pin, senha }),
    });
    return { status: r.status, ...(await r.json()) };
  };
  const errada = await cancelar('1003', 'errada');
  const semPermissao = await cancelar('1001', '1234');
  const cancelado = await cancelar('1003', '1234');
  log('tela: cancelar envase', JSON.stringify([errada, semPermissao, cancelado]));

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
  const conclusao = async (url: string) => {
    const db = new pg.Client({ connectionString: url });
    await db.connect();
    const r = await db.query(
      `select o.status, o.data_conclusao is not null as concluida,
              (select count(*)::int from reserva_op r
                where r.ordem_producao_id = o.id and r.fim is null and r.excluido_em is null) as reservas,
              (select count(*)::int from evento where tipo = 'op_concluida') as eventos
         from ordem_producao o where o.codigo = 'OP3'`,
    );
    await db.end();
    return r.rows[0];
  };
  const concluidaEstacao = await conclusao(bancoEstacao);
  let concluidaUnidade = await conclusao(bancoUnidade);
  for (let i = 0; i < 25 && !concluidaUnidade?.concluida; i++) {
    await new Promise((r) => setTimeout(r, 200));
    concluidaUnidade = await conclusao(bancoUnidade);
  }
  const auditoria = async () =>
    (
      await sql(
        bancoUnidade,
        `select acao, count(*)::int as n from auditoria a join estacao e on e.id = a.escopo_id
          where a.escopo_tipo = 'estacao' and e.codigo = 'acido' group by acao order by acao`,
      )
    ).reduce((o, l) => ({ ...o, [l.acao]: l.n }), {} as Record<string, number>);
  let audUnidade = await auditoria();
  for (let i = 0; i < 25 && !audUnidade['envase.cancelar']; i++) {
    await new Promise((r) => setTimeout(r, 200));
    audUnidade = await auditoria();
  }
  log('unidade: auditoria da estação', JSON.stringify(audUnidade));
  log(
    'OP3 concluída: estação',
    JSON.stringify(concluidaEstacao),
    '| unidade',
    JSON.stringify(concluidaUnidade),
  );
  const ok =
    painel?.principal?.acao === 'concluir_op' &&
    naLista === false &&
    op3Consulta?.situacao === 'concluida' &&
    concluidaEstacao?.concluida === true &&
    concluidaEstacao?.reservas === 0 &&
    concluidaUnidade?.concluida === true &&
    concluidaUnidade?.eventos === 1 &&
    op3?.envases_previstos === 4 &&
    op3?.kg_previsto === 20 &&
    painel?.op?.contagem === '4/4' &&
    painel?.op?.pct === 100 &&
    painel?.op?.completa === true &&
    painel?.fase?.texto === 'OP completa: conclua a OP' &&
    painel?.registros?.length === 4 &&
    painel?.registros?.[0]?.peso === '4,997 kg' &&
    daOp.total?.envases === 4 &&
    faseCompleta !== 'liberado' &&
    painel?.hoje?.envases === '4 envases' &&
    painel?.estacao?.nome === 'Ácido' &&
    naEstacao.length === 4 &&
    naEstacao.every((p) => p.valvula === 3 && p.op_codigo === 'OP3') &&
    JSON.stringify(naEstacao.map((p) => p.status)) ===
      JSON.stringify(['concluido', 'concluido', 'concluido', 'cancelado']) &&
    errada.status === 403 &&
    errada.erro === 'PIN ou senha inválidos' &&
    semPermissao.status === 403 &&
    cancelado.status === 200 &&
    audUnidade['envase.cancelar'] === 1 &&
    audUnidade['supervisor.recusado'] === 1 &&
    audUnidade['operador.entrar'] >= 1 &&
    audUnidade['op.concluir'] === 1 &&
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
