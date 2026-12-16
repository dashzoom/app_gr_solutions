import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { BarramentoMemoria, silencioso } from '@envase/conector';
import { mensagens, topicos } from '@envase/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { criarServidor } from '../src/servidor.js';
import { TelaEstacao, type DadosEstacao } from '../src/tela.js';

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
  embalagem: null,
  embalagem_confirmada: false,
  opcoes_produto: [],
  valvula: null,
  reserva_offline: false,
  setpoint: null,
  valor_frasco: null,
  peso_balanca: 0,
  envases_na_op: 0,
  ultimo_envase: null,
  preparo_falhou: false,
  bloqueios: [],
  mensagem: { nivel: 'info', texto: 'Operador Ana' },
};

describe('servidor da tela', () => {
  let mqtt: BarramentoMemoria;
  let tela: TelaEstacao;
  let servidor: Server;
  let url: string;
  let consultasHoje: number;

  beforeEach(async () => {
    mqtt = new BarramentoMemoria();
    consultasHoje = 0;
    const dados: DadosEstacao = {
      info: async () => ({ estacaoId: 'e1', codigo: 'acido', nome: 'Ácido', unidade: 'Unidade 1' }),
      hoje: async () => {
        consultasHoje++;
        return { envases: 3, kg: 15 };
      },
    };
    tela = new TelaEstacao(mqtt, dados, {
      estacao,
      versao: 'v1',
      digitacao: ['op', 'produto'],
      log: silencioso,
    });
    await tela.iniciar();
    const app = criarServidor({
      estacao,
      tela,
      mqtt,
      digitacao: ['op', 'produto'],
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
    expect(p.fase.texto).toBe('Leia a OP');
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
    expect((await esperar((p) => p.coreOnline)).fase.texto).toBe('Leia a OP');
    ctl.abort();
  });

  it('comandos viram core/cmd com envelope válido', async () => {
    expect((await postar('/api/cmd', { acao: 'encerrar_op' })).status).toBe(202);
    expect((await postar('/api/cmd', { acao: 'explodir' })).status).toBe(400);
    const [p] = mqtt.em('/core/cmd');
    expect(p?.topico).toBe('u/u1/e/acido/core/cmd');
    expect(mensagens.coreCmd.parse(p?.payload).acao).toBe('encerrar_op');
    expect(p?.qos).toBe(1);
  });

  it('leitura digitada vai ao core como leitura da tela, só nos tipos permitidos', async () => {
    expect((await postar('/api/leitura', { tipo: 'op', valor: '  OP1 ' })).status).toBe(202);
    expect((await postar('/api/leitura', { tipo: 'operador', valor: 'C100' })).status).toBe(403);
    expect((await postar('/api/leitura', { tipo: 'embalagem', valor: 'E-5L' })).status).toBe(403);
    expect((await postar('/api/leitura', { tipo: 'op', valor: '' })).status).toBe(400);
    const pubs = mqtt.em('/leitor/leitura');
    expect(pubs).toHaveLength(1);
    expect(mensagens.leitorLeitura.parse(pubs[0]?.payload)).toMatchObject({
      valor: 'OP1',
      tipo: 'op',
      origem: 'tela',
    });
  });

  it('escolha do produto: só um produto que está na lista agora', async () => {
    expect((await postar('/api/escolher', { codigo: 'P-ACIDO' })).status).toBe(409);
    mqtt.entregar(topicos.coreEstado(estacao), {
      ts: 1,
      msg_id: crypto.randomUUID(),
      estado: {
        ...estadoCore,
        op: { codigo: 'X-1', descricao: 'OP manual' },
        op_manual: true,
        opcoes_produto: [{ codigo: 'P-ACIDO', descricao: 'Ácido', valvula: '101-Y-003' }],
      },
    });
    expect((await postar('/api/escolher', { codigo: 'P-ACIDO' })).status).toBe(202);
    const [p] = mqtt.em('/leitor/leitura');
    expect(mensagens.leitorLeitura.parse(p?.payload)).toMatchObject({
      valor: 'P-ACIDO',
      tipo: 'produto',
      origem: 'tela',
    });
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
    };
    const tela = new TelaEstacao(mqtt, dados, {
      estacao,
      versao: 'v1',
      digitacao: [],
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
