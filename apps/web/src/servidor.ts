// Servidor da tela da estação: a página, o fluxo de painéis (SSE) e as ações, que viram
// mensagens MQTT para o core (comandos) ou leituras digitadas/escolhidas (como as do leitor).
// Quem decide se o modo de entrada vale é o core (parâmetros entrada.*); aqui só se
// recusa cedo o que a tela nem ofereceria.
import type { Barramento, Registro } from '@envase/conector';
import { CAMPOS_LEITURA, mensagens, topicos, uuidv7, type EstacaoRef } from '@envase/shared';
import express, { type Express } from 'express';
import { z } from 'zod';
import { formatarDia, formatarHora, formatarKg } from './painel.js';
import { PASTA_PUBLIC, render } from './render.js';
import { CAMPOS_LISTA, type TelaEstacao } from './tela.js';

export interface OpcoesServidor {
  estacao: EstacaoRef;
  tela: TelaEstacao;
  mqtt: Barramento;
  log: Registro;
  /** Intervalo do comentário que mantém o SSE vivo. */
  keepaliveMs?: number;
}

const pedidoCmd = z.object({
  acao: z.enum(['liberar', 'encerrar_op', 'sair', 'op_manual_confirmar', 'op_manual_descartar']),
});
const campoLista = z.enum(CAMPOS_LISTA as [string, ...string[]]);
const pedidoLeitura = z.object({
  campo: campoLista,
  valor: z.string().trim().min(1).max(64),
});
const pedidoSelecao = z.object({ campo: z.enum(CAMPOS_LEITURA).nullable() });
const pedidoPin = z.object({
  pin: z.string().trim().min(1).max(32),
  senha: z.string().min(1).max(128),
});

export function criarServidor(o: OpcoesServidor): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '8kb' }));
  app.use(
    express.static(PASTA_PUBLIC, {
      maxAge: '7d',
      setHeaders: (res, caminho) => {
        // A página pede ?v=<hash>; as fontes não mudam.
        if (caminho.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );

  app.get('/', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(render('estacao', { painel: o.tela.painel() }));
  });

  app.get('/eventos', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    const enviar = (p: unknown) => res.write(`data: ${JSON.stringify(p)}\n\n`);
    enviar(o.tela.painel());
    const parar = o.tela.ouvir(enviar);
    const vivo = setInterval(() => res.write(': vivo\n\n'), o.keepaliveMs ?? 15_000);
    req.on('close', () => {
      clearInterval(vivo);
      parar();
    });
  });

  const cmd = (acao: string, extra: Record<string, unknown> = {}) =>
    mensagens.coreCmd.parse({ ts: Date.now(), msg_id: uuidv7(), acao, ...extra });

  app.post('/api/cmd', async (req, res) => {
    const r = pedidoCmd.safeParse(req.body);
    if (!r.success) return void res.status(400).json({ erro: 'ação inválida' });
    await publicar(res, topicos.coreCmd(o.estacao), cmd(r.data.acao));
  });

  // O operador tocou num campo: a próxima leitura do leitor vai para ele.
  app.post('/api/selecionar', async (req, res) => {
    const r = pedidoSelecao.safeParse(req.body);
    if (!r.success) return void res.status(400).json({ erro: 'campo inválido' });
    const extra = r.data.campo ? { campo: r.data.campo } : {};
    await publicar(res, topicos.coreCmd(o.estacao), cmd('selecionar', extra));
  });

  // PIN e senha: quem confere é o core (o hash está no banco dele).
  app.post('/api/identificar', async (req, res) => {
    const r = pedidoPin.safeParse(req.body);
    if (!r.success) return void res.status(400).json({ erro: 'informe o PIN e a senha' });
    if (!modos('operador').includes('pin')) {
      return void res.status(403).json({ erro: 'identificação por PIN bloqueada' });
    }
    await publicar(res, topicos.coreCmd(o.estacao), cmd('identificar', r.data));
  });

  app.get('/api/opcoes/:campo', async (req, res) => {
    const c = campoLista.safeParse(req.params.campo);
    if (!c.success) return void res.status(404).json({ erro: 'campo sem lista' });
    if (!modos(c.data).includes('lista')) {
      return void res.status(403).json({ erro: 'lista bloqueada pelo administrador' });
    }
    try {
      res.json({ opcoes: await o.tela.opcoes(c.data as 'op') });
    } catch (e) {
      o.log.erro(`opções de ${c.data}: ${(e as Error).message}`);
      res.status(500).json({ erro: 'falha ao ler o cadastro' });
    }
  });

  // Consultas do menu da IHM.
  app.get('/api/consulta/envases', async (req, res) => {
    const f = z.enum(['op', 'hoje', 'semana']).safeParse(req.query.filtro ?? 'hoje');
    if (!f.success) return void res.status(400).json({ erro: 'filtro inválido' });
    try {
      const lista = await o.tela.envases(f.data);
      res.json({
        envases: lista.map((e) => ({
          ...e,
          dia: formatarDia(e.inicio),
          hora: formatarHora(e.inicio),
          peso: formatarKg(e.peso_envasado),
        })),
        total: {
          envases: lista.length,
          kg: formatarKg(lista.reduce((t, e) => t + e.peso_envasado, 0)),
        },
      });
    } catch (e) {
      o.log.erro(`consulta de envases: ${(e as Error).message}`);
      res.status(500).json({ erro: 'falha ao ler o banco' });
    }
  });

  app.get('/api/consulta/ops', async (_req, res) => {
    try {
      res.json({ opcoes: await o.tela.opcoes('op') });
    } catch (e) {
      o.log.erro(`consulta de OPs: ${(e as Error).message}`);
      res.status(500).json({ erro: 'falha ao ler o banco' });
    }
  });

  // Digitado no teclado da tela.
  app.post('/api/leitura', async (req, res) => {
    const r = pedidoLeitura.safeParse(req.body);
    if (!r.success) return void res.status(400).json({ erro: 'leitura inválida' });
    if (!modos(r.data.campo).includes('digitado')) {
      return void res.status(403).json({ erro: 'digitação bloqueada pelo administrador' });
    }
    await publicarLeitura(res, r.data.campo, r.data.valor, 'digitado');
  });

  // Escolhido na lista: só um código que está na lista agora.
  app.post('/api/escolher', async (req, res) => {
    const r = pedidoLeitura.safeParse(req.body);
    if (!r.success) return void res.status(400).json({ erro: 'escolha inválida' });
    if (!modos(r.data.campo).includes('lista')) {
      return void res.status(403).json({ erro: 'lista bloqueada pelo administrador' });
    }
    const lista = await o.tela.opcoes(r.data.campo as 'op').catch(() => []);
    if (!lista.some((x) => x.codigo === r.data.valor)) {
      return void res.status(409).json({ erro: `${r.data.valor} não está na lista` });
    }
    await publicarLeitura(res, r.data.campo, r.data.valor, 'lista');
  });

  /** Modos que o core informa para o campo (sem estado do core, nenhum). */
  function modos(campo: string): string[] {
    const e = o.tela.painel().entradas;
    return e?.[campo as keyof typeof e] ?? [];
  }

  async function publicarLeitura(
    res: express.Response,
    campo: string,
    valor: string,
    origem: 'digitado' | 'lista',
  ): Promise<void> {
    const msg = mensagens.leitorLeitura.parse({
      ts: Date.now(),
      msg_id: uuidv7(),
      valor,
      tipo: campo,
      origem,
    });
    await publicar(res, topicos.leitorLeitura(o.estacao), msg);
  }

  async function publicar(res: express.Response, topico: string, msg: unknown): Promise<void> {
    try {
      await o.mqtt.publicar(topico, msg, { qos: 1 });
      res.status(202).json({ ok: true });
    } catch (e) {
      o.log.erro(`${topico}: ${(e as Error).message}`);
      res.status(503).json({ erro: 'broker indisponível' });
    }
  }

  return app;
}
