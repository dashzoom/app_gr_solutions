// Servidor da tela da estação: a página, o fluxo de painéis (SSE) e as ações, que viram
// mensagens MQTT para o core (comandos) ou leituras digitadas (como se viessem do leitor).
import type { Barramento, Registro } from '@envase/conector';
import { mensagens, topicos, uuidv7, type EstacaoRef } from '@envase/shared';
import express, { type Express } from 'express';
import { z } from 'zod';
import { PASTA_PUBLIC, render } from './render.js';
import type { TelaEstacao } from './tela.js';

export interface OpcoesServidor {
  estacao: EstacaoRef;
  tela: TelaEstacao;
  mqtt: Barramento;
  digitacao: readonly string[];
  log: Registro;
  /** Intervalo do comentário que mantém o SSE vivo. */
  keepaliveMs?: number;
}

const pedidoCmd = z.object({
  acao: z.enum(['liberar', 'encerrar_op', 'sair', 'op_manual_confirmar', 'op_manual_descartar']),
});
const pedidoEscolha = z.object({ codigo: z.string().min(1).max(64) });
const pedidoLeitura = z.object({
  tipo: z.enum(['operador', 'op', 'produto', 'embalagem']),
  valor: z.string().trim().min(1).max(64),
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

  app.post('/api/cmd', async (req, res) => {
    const r = pedidoCmd.safeParse(req.body);
    if (!r.success) return void res.status(400).json({ erro: 'ação inválida' });
    const msg = mensagens.coreCmd.parse({ ts: Date.now(), msg_id: uuidv7(), acao: r.data.acao });
    await publicar(res, topicos.coreCmd(o.estacao), msg);
  });

  app.post('/api/leitura', async (req, res) => {
    const r = pedidoLeitura.safeParse(req.body);
    if (!r.success) return void res.status(400).json({ erro: 'leitura inválida' });
    if (!o.digitacao.includes(r.data.tipo)) {
      return void res.status(403).json({ erro: `${r.data.tipo}: digitação não permitida` });
    }
    const msg = mensagens.leitorLeitura.parse({
      ts: Date.now(),
      msg_id: uuidv7(),
      valor: r.data.valor,
      tipo: r.data.tipo,
      origem: 'tela',
    });
    await publicar(res, topicos.leitorLeitura(o.estacao), msg);
  });

  // Escolha do produto na lista (OP manual ou mais de um produto da OP nesta estação):
  // vale mesmo sem digitação, mas só um produto que está na lista agora.
  app.post('/api/escolher', async (req, res) => {
    const r = pedidoEscolha.safeParse(req.body);
    if (!r.success) return void res.status(400).json({ erro: 'escolha inválida' });
    if (!o.tela.painel().opcoesProduto.some((p) => p.codigo === r.data.codigo)) {
      return void res.status(409).json({ erro: `${r.data.codigo} não está entre os produtos` });
    }
    const msg = mensagens.leitorLeitura.parse({
      ts: Date.now(),
      msg_id: uuidv7(),
      valor: r.data.codigo,
      tipo: 'produto',
      origem: 'tela',
    });
    await publicar(res, topicos.leitorLeitura(o.estacao), msg);
  });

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
