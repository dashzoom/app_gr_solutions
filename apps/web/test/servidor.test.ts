import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { BarramentoMemoria, silencioso } from '@envase/conector';
import { mensagens, topicos } from '@envase/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { criarServidor } from '../src/servidor.js';
import { TelaEstacao, type DadosEstacao, type OpConsulta } from '../src/tela.js';

const estacao = { unidade: 'u1', estacao: 'acido' };

const estadoCore = {
  fase: 'lendo',
  identificacao: 'por_op',
  operador: { codigo: 'C100', descricao: 'Ana' },
  op: null,
  op_manual: false,
  op_pendente: null,
  produto: null,
  produto_confirmado: false,
  granel: null,
  cancelar_op_supervisor: true,
  cancelar_envase_supervisor: true,
  clp_comando: {
    comando: false,
    valvula_ativa: 0,
    validacao_operador: false,
    validacao_produto: false,
    validacao_embalagem: false,
  },
  embalagem: null,
  embalagem_confirmada: false,
  opcoes_produto: [],
  valvula: null,
  reserva_offline: false,
  setpoint: null,
  valor_frasco: null,
  peso_balanca: 0,
  envases_na_op: 0,
  kg_na_op: 0,
  op_plano: null,
  op_completa: false,
  ultimo_envase: null,
  preparo_falhou: false,
  bloqueios: [],
  selecionado: null,
  erros: [],
  entradas: {
    operador: ['leitor', 'pin'],
    op: ['leitor', 'digitado', 'lista'],
    produto: ['leitor', 'lista'],
    embalagem: ['leitor'],
  },
  mensagem: { nivel: 'info', texto: 'Operador Ana' },
};

describe('servidor da tela', () => {
  let mqtt: BarramentoMemoria;
  let tela: TelaEstacao;
  let servidor: Server;
  let url: string;
  let consultasHoje: number;
  let pedidosOpcoes: unknown[];
  let pedidosEnvases: unknown[];
  let pedidosOps: [Date, Date][];
  let pedidosRegistros: string[];

  beforeEach(async () => {
    mqtt = new BarramentoMemoria();
    consultasHoje = 0;
    pedidosOpcoes = [];
    pedidosEnvases = [];
    pedidosOps = [];
    pedidosRegistros = [];
    const dados: DadosEstacao = {
      info: async () => ({ estacaoId: 'e1', codigo: 'acido', nome: 'Ácido', unidade: 'Unidade 1' }),
      hoje: async () => {
        consultasHoje++;
        return { envases: 3, kg: 15 };
      },
      opcoes: async (_id, campo, op) => {
        pedidosOpcoes.push([campo, op]);
        return campo === 'produto'
          ? [{ codigo: 'P-ACIDO', descricao: 'Ácido', detalhe: 'Válvula 101-Y-003' }]
          : [{ codigo: 'OP1', descricao: 'Ácido 5 L', detalhe: '' }];
      },
      registros: async (_id, op) => {
        pedidosRegistros.push(op);
        return [];
      },
      ops: async (_id, de, ate) => {
        pedidosOps.push([de, ate]);
        const op = (codigo: string, extra: Partial<OpConsulta> = {}): OpConsulta => ({
          codigo,
          descricao: 'Ácido 5 L',
          manual: false,
          lote: null,
          data_prevista: '2026-12-16T03:00:00.000Z',
          data_conclusao: null,
          quantidade: 4,
          embalagem: 'E-5L',
          envases_previstos: 4,
          kg_previsto: 20,
          envases_feitos: 0,
          kg_feitos: 0,
          primeiro_envase: null,
          ultimo_envase: null,
          ...extra,
        });
        return [
          op('OP1', { envases_feitos: 2, kg_feitos: 9.95 }),
          op('OP3', { envases_feitos: 4, kg_feitos: 20 }),
          op('OP2', { envases_feitos: 4, data_conclusao: '2026-12-16T15:00:00.000Z' }),
          op('X-9', { manual: true, envases_previstos: null, envases_feitos: 1 }),
          op('OP4'),
        ];
      },
      envases: async (_id, filtro, op) => {
        pedidosEnvases.push([filtro, op]);
        return [
          {
            id: '01a27f89-25cf-7d29-927e-baa5149ee73c',
            inicio: '2026-12-16T13:00:00.000Z',
            op_codigo: 'OP1',
            op_manual: false,
            produto: 'P-ACIDO',
            embalagem: 'E-5L',
            peso_envasado: 49.8,
            tempo_envase: 6.2,
            fora_tolerancia: null,
            operador: 'Ana',
          },
          {
            id: '01a27f89-25cf-7d29-927e-baa5149ee73d',
            inicio: '2026-12-16T13:01:00.000Z',
            op_codigo: 'OP1',
            op_manual: false,
            produto: 'P-ACIDO',
            embalagem: 'E-5L',
            peso_envasado: 50.004,
            tempo_envase: null,
            fora_tolerancia: 'alto',
            operador: null,
          },
        ];
      },
    };
    tela = new TelaEstacao(mqtt, dados, {
      estacao,
      versao: 'v1',
      log: silencioso,
    });
    await tela.iniciar();
    const app = criarServidor({
      estacao,
      tela,
      mqtt,
      log: silencioso,
    });
    servidor = app.listen(0, '127.0.0.1');
    await new Promise((r) => servidor.once('listening', r));
    url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    servidor.closeAllConnections();
    await new Promise((r) => servidor.close(r));
  });

  const postar = (caminho: string, corpo: unknown) =>
    fetch(url + caminho, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(corpo),
    });

  it('a página traz o painel inicial com o nome da estação e os estáticos versionados', async () => {
    const r = await fetch(url + '/');
    const html = await r.text();
    expect(r.status).toBe(200);
    expect(html).toContain('"nome":"Ácido"');
    expect(html).toMatch(/\/css\/envase\.css\?v=[0-9a-f]{10}/);
    expect(html).toMatch(/\/js\/estacao\.js\?v=[0-9a-f]{10}/);
    expect((await fetch(url + '/js/estacao.js')).status).toBe(200);
  });

  it('o painel muda com o estado do core e o status dos conectores', async () => {
    expect(tela.painel().coreOnline).toBe(false);
    mqtt.entregar(topicos.coreEstado(estacao), {
      ts: 1,
      msg_id: crypto.randomUUID(),
      estado: estadoCore,
    });
    mqtt.entregar(topicos.status(estacao, 'clp'), {
      estado: 'online',
      equipamento: 'sem_resposta',
    });
    const p = tela.painel();
    expect(p.coreOnline).toBe(true);
    expect(p.fase.texto).toBe('Informe a OP');
    expect(p.equipamentos.find((e) => e.chave === 'clp')?.nivel).toBe('erro');
    expect(p.hoje).toEqual({ envases: '3 envases', kg: '15,0 kg' });
  });

  it('recarrega o total do dia quando chega um envase novo', async () => {
    const antes = consultasHoje;
    const envase = {
      id: '01a27f89-25cf-7d29-927e-baa5149ee73c',
      peso_envasado: 5,
      tempo_envase: 6,
      fora_tolerancia: null,
    };
    const m = (u: unknown) => ({
      ts: 1,
      msg_id: crypto.randomUUID(),
      estado: { ...estadoCore, ultimo_envase: u },
    });
    mqtt.entregar(topicos.coreEstado(estacao), m(null));
    mqtt.entregar(topicos.coreEstado(estacao), m(envase));
    mqtt.entregar(topicos.coreEstado(estacao), m(envase));
    await new Promise((r) => setTimeout(r, 10));
    expect(consultasHoje - antes).toBe(1);
    expect(pedidosRegistros).toEqual([]);
    // Outra OP: os registros dela vêm do banco.
    mqtt.entregar(topicos.coreEstado(estacao), {
      ...m(envase),
      estado: { ...estadoCore, ultimo_envase: envase, op: { codigo: 'OP2', descricao: 'x' } },
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(pedidosRegistros).toEqual(['OP2']);
  });

  it('SSE: manda o painel na conexão e a cada mudança', async () => {
    const ctl = new AbortController();
    const r = await fetch(url + '/eventos', { signal: ctl.signal });
    expect(r.headers.get('content-type')).toBe('text/event-stream');
    const leitor = r.body!.getReader();
    let buffer = '';
    const eventos: { coreOnline: boolean; fase: { texto: string } }[] = [];
    /** Lê o fluxo até aparecer um painel que satisfaça o teste. */
    const esperar = async (ok: (p: (typeof eventos)[number]) => boolean) => {
      for (;;) {
        const achado = eventos.find(ok);
        if (achado) return achado;
        const { value } = await leitor.read();
        buffer += new TextDecoder().decode(value);
        const partes = buffer.split('\n\n');
        buffer = partes.pop() ?? '';
        for (const ev of partes) {
          if (ev.startsWith('data: ')) eventos.push(JSON.parse(ev.slice(6)));
        }
      }
    };
    expect((await esperar(() => true)).coreOnline).toBe(false);
    mqtt.entregar(topicos.coreEstado(estacao), {
      ts: 1,
      msg_id: crypto.randomUUID(),
      estado: estadoCore,
    });
    expect((await esperar((p) => p.coreOnline)).fase.texto).toBe('Informe a OP');
    ctl.abort();
  });

  it('comandos viram core/cmd com envelope válido', async () => {
    expect((await postar('/api/cmd', { acao: 'encerrar_op' })).status).toBe(202);
    expect((await postar('/api/cmd', { acao: 'limpar_leituras' })).status).toBe(202);
    expect((await postar('/api/cmd', { acao: 'explodir' })).status).toBe(400);
    const [p] = mqtt.em('/core/cmd');
    expect(p?.topico).toBe('u/u1/e/acido/core/cmd');
    expect(mensagens.coreCmd.parse(p?.payload).acao).toBe('encerrar_op');
    expect(p?.qos).toBe(1);
  });

  const comCore = (extra: Record<string, unknown> = {}) =>
    mqtt.entregar(topicos.coreEstado(estacao), {
      ts: 1,
      msg_id: crypto.randomUUID(),
      estado: { ...estadoCore, ...extra },
    });
  const leituras = () =>
    mqtt.em('/leitor/leitura').map((p) => mensagens.leitorLeitura.parse(p.payload));

  it('digitado vai ao core como leitura digitada, só nos campos que o core permite', async () => {
    expect((await postar('/api/leitura', { campo: 'op', valor: 'OP1' })).status).toBe(403);
    comCore();
    expect((await postar('/api/leitura', { campo: 'op', valor: '  OP1 ' })).status).toBe(202);
    expect((await postar('/api/leitura', { campo: 'produto', valor: 'P-1' })).status).toBe(403);
    expect((await postar('/api/leitura', { campo: 'operador', valor: 'C100' })).status).toBe(400);
    expect((await postar('/api/leitura', { campo: 'op', valor: '' })).status).toBe(400);
    expect(leituras().map((l) => [l.valor, l.tipo, l.origem])).toEqual([['OP1', 'op', 'digitado']]);
  });

  it('consultas: envases (com filtro e a OP em andamento) e OPs da estação', async () => {
    // Sem OP em andamento, "OP atual" não consulta o banco.
    expect(await (await fetch(url + '/api/consulta/envases?filtro=op')).json()).toMatchObject({
      envases: [],
      total: { envases: 0 },
    });
    mqtt.entregar(topicos.coreEstado(estacao), {
      ts: 1,
      msg_id: crypto.randomUUID(),
      estado: { ...estadoCore, op: { codigo: 'OP1', descricao: 'Ácido 5 L' } },
    });
    const r = await fetch(url + '/api/consulta/envases?filtro=op');
    const j = (await r.json()) as { total: unknown; envases: object[] };
    expect(r.status).toBe(200);
    expect(pedidosEnvases).toEqual([['op', 'OP1']]);
    expect(j.total).toEqual({ envases: 2, kg: '99,804 kg' });
    expect(j.envases[1]).toMatchObject({
      peso: '50,004 kg',
      dia: '16/12',
      fora_tolerancia: 'alto',
    });
    await fetch(url + '/api/consulta/envases');
    expect(pedidosEnvases.at(-1)).toEqual(['hoje', 'OP1']);
    expect((await fetch(url + '/api/consulta/envases?filtro=mes')).status).toBe(400);
    // Envases de uma OP escolhida na consulta de OPs.
    await fetch(url + '/api/consulta/envases?op=OP-T100');
    expect(pedidosEnvases.at(-1)).toEqual(['op', 'OP-T100']);
  });

  it('consulta de OPs: período em dias locais, situação de cada OP', async () => {
    expect((await fetch(url + '/api/consulta/ops')).status).toBe(400);
    expect((await fetch(url + '/api/consulta/ops?de=2026-12-16&ate=2026-12-10')).status).toBe(400);
    expect((await fetch(url + '/api/consulta/ops?de=2020-01-01&ate=2026-12-10')).status).toBe(400);
    const r = await fetch(url + '/api/consulta/ops?de=2026-12-10&ate=2026-12-16');
    const j = (await r.json()) as { ops: { codigo: string; situacao: string; kg: string }[] };
    expect(r.status).toBe(200);
    const [de, ate] = pedidosOps[0]!;
    expect(de).toEqual(new Date(2026, 11, 10));
    expect(ate).toEqual(new Date(2026, 11, 17)); // o último dia inteiro
    expect(j.ops.map((o) => [o.codigo, o.situacao])).toEqual([
      ['OP1', 'andamento'],
      ['OP3', 'completa'],
      ['OP2', 'concluida'],
      ['X-9', 'manual'],
      ['OP4', 'liberada'],
    ]);
    expect(j.ops[0]?.kg).toBe('9,950 kg');
  });

  it('lista: as opções do campo, e só se escolhe o que está nela', async () => {
    comCore({ op: { codigo: 'X-1', descricao: 'OP manual' }, op_manual: true });
    const r = await fetch(`${url}/api/opcoes/produto`);
    expect(await r.json()).toEqual({
      opcoes: [{ codigo: 'P-ACIDO', descricao: 'Ácido', detalhe: 'Válvula 101-Y-003' }],
    });
    expect(pedidosOpcoes).toEqual([['produto', { codigo: 'X-1', manual: true, acabado: null }]]);
    expect((await fetch(`${url}/api/opcoes/embalagem`)).status).toBe(403);
    expect((await fetch(`${url}/api/opcoes/operador`)).status).toBe(404);
    expect((await postar('/api/escolher', { campo: 'produto', valor: 'P-X' })).status).toBe(409);
    expect((await postar('/api/escolher', { campo: 'produto', valor: 'P-ACIDO' })).status).toBe(
      202,
    );
    expect(leituras().map((l) => [l.valor, l.tipo, l.origem])).toEqual([
      ['P-ACIDO', 'produto', 'lista'],
    ]);
  });

  it('selecionar e identificar por PIN viram comandos ao core', async () => {
    comCore();
    expect((await postar('/api/selecionar', { campo: 'embalagem' })).status).toBe(202);
    expect((await postar('/api/selecionar', { campo: null })).status).toBe(202);
    expect((await postar('/api/selecionar', { campo: 'x' })).status).toBe(400);
    expect((await postar('/api/identificar', { pin: '1001', senha: '1234' })).status).toBe(202);
    expect((await postar('/api/identificar', { pin: '1001' })).status).toBe(400);
    const cmds = mqtt.em('/core/cmd').map((p) => mensagens.coreCmd.parse(p.payload));
    expect(cmds.map(({ acao, campo, pin, senha }) => ({ acao, campo, pin, senha }))).toEqual([
      { acao: 'selecionar', campo: 'embalagem', pin: undefined, senha: undefined },
      { acao: 'selecionar', campo: undefined, pin: undefined, senha: undefined },
      { acao: 'identificar', campo: undefined, pin: '1001', senha: '1234' },
    ]);
    comCore({ entradas: { ...estadoCore.entradas, operador: ['leitor'] } });
    expect((await postar('/api/identificar', { pin: '1001', senha: '1234' })).status).toBe(403);
  });

  it('cancelar envase: pede ao core pelo tópico local e devolve a resposta', async () => {
    const producao_id = '01a27f89-25cf-7d29-927e-baa5149ee73c';
    const corpo = { producao_id, motivo: 'Peso errado', pin: '1003', senha: '1234' };
    expect((await postar('/api/supervisor/cancelar', { producao_id })).status).toBe(400);
    // Sem PIN e senha a tela também pede (o parâmetro pode dispensar o supervisor).
    await postar('/api/supervisor/cancelar', { producao_id, motivo: 'Envase de teste' });
    expect(mqtt.requisicoes.at(-1)).toMatchObject({
      payload: { acao: 'cancelar_envase', producao_id, motivo: 'Envase de teste' },
    });

    const r504 = await postar('/api/supervisor/cancelar', corpo);
    expect(r504.status).toBe(504);
    expect(mqtt.requisicoes.at(-1)).toMatchObject({
      topico: topicos.coreSupervisor(estacao),
      topicoResposta: topicos.webResposta(estacao),
      payload: { acao: 'cancelar_envase', ...corpo },
    });

    const envelope = () => ({ ts: Date.now(), msg_id: crypto.randomUUID() });
    mqtt.responder = () => ({ ...envelope(), ok: false, texto: 'PIN ou senha inválidos' });
    const r403 = await postar('/api/supervisor/cancelar', corpo);
    expect(r403.status).toBe(403);
    expect(await r403.json()).toEqual({ erro: 'PIN ou senha inválidos' });

    mqtt.responder = () => ({
      ...envelope(),
      ok: true,
      texto: 'Envase da OP OP1 cancelado por Caio',
    });
    const ok = await postar('/api/supervisor/cancelar', corpo);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, texto: 'Envase da OP OP1 cancelado por Caio' });
  });

  it('cancelar a OP: com ou sem PIN e senha, conforme o core decidir', async () => {
    expect((await postar('/api/supervisor/cancelar-op', {})).status).toBe(400);
    const envelope = () => ({ ts: Date.now(), msg_id: crypto.randomUUID() });
    mqtt.responder = () => ({
      ...envelope(),
      ok: false,
      texto: 'Precisa do PIN e da senha de um supervisor',
    });
    const r403 = await postar('/api/supervisor/cancelar-op', { motivo: 'OP lida errada' });
    expect(r403.status).toBe(403);
    expect(mqtt.requisicoes.at(-1)).toMatchObject({
      topico: topicos.coreSupervisor(estacao),
      payload: { acao: 'cancelar_op', motivo: 'OP lida errada' },
    });
    mqtt.responder = () => ({ ...envelope(), ok: true, texto: 'OP OP1 cancelada nesta estação' });
    const corpo = { motivo: 'OP lida errada', pin: '1003', senha: '1234' };
    const ok = await postar('/api/supervisor/cancelar-op', corpo);
    expect(ok.status).toBe(200);
    expect(mqtt.requisicoes.at(-1)).toMatchObject({ payload: { acao: 'cancelar_op', ...corpo } });
  });

  it('broker fora: 503', async () => {
    mqtt.publicar = async () => {
      throw new Error('desconectado');
    };
    expect((await postar('/api/cmd', { acao: 'sair' })).status).toBe(503);
  });
});

describe('tela numa IHM nova', () => {
  it('busca o cadastro quando o core publica o primeiro estado', async () => {
    const mqtt = new BarramentoMemoria();
    let chegou = false;
    const dados: DadosEstacao = {
      info: async () =>
        chegou ? { estacaoId: 'e1', codigo: 'acido', nome: 'Ácido', unidade: 'U1' } : null,
      hoje: async () => ({ envases: 0, kg: 0 }),
      opcoes: async () => [],
      registros: async () => [],
      envases: async () => [],
      ops: async () => [],
    };
    const tela = new TelaEstacao(mqtt, dados, {
      estacao,
      versao: 'v1',
      log: silencioso,
    });
    await tela.iniciar();
    expect(tela.painel().estacao.nome).toBe('acido');
    chegou = true;
    mqtt.entregar(topicos.coreEstado(estacao), {
      ts: 1,
      msg_id: crypto.randomUUID(),
      estado: estadoCore,
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(tela.painel().estacao.nome).toBe('Ácido');
  });
});
