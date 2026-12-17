// Monitor de dados e comunicação: as mensagens do broker da unidade ao vivo (SSE), o espelho sob demanda do tráfego
// local de uma estação e o estado dos conectores de cada estação.
import type express from 'express';
import type { GestaoPg } from './banco.js';
import type { Monitor } from './monitor.js';
import type { Ferramentas } from './rotas-produtos.js';
import { ROTULO_TIPO, TIPOS_TRAFEGO, type Trafego } from './trafego.js';

/** Quanto vale um pedido de espelho; a página renova antes de vencer. */
export const ESPELHO_MS = 3 * 60_000;

export type OpcoesMonitor = {
  dados: GestaoPg;
  monitor: Monitor;
  trafego: Trafego;
  /** Publica o pedido de espelho para a estação (tópico monitor/pedido). */
  pedirEspelho: (estacao: string, ate: number) => Promise<void>;
  agora?: () => number;
};

const ROTULO_SERVICO: Record<string, string> = {
  core: 'Core',
  web: 'Tela da operação',
  balanca: 'Balança',
  clp: 'CLP',
  leitor: 'Leitor',
  impressora: 'Impressora',
  agente: 'Agente de host',
};

export function rotasMonitor(app: express.Express, o: OpcoesMonitor, f: Ferramentas): void {
  const { dados, monitor, trafego } = o;
  const agora = o.agora ?? Date.now;
  const ver = f.exigir('monitor.ver');

  /** Cada estação com o estado dos serviços (status retido) e a última mensagem de cada um. */
  async function conectores() {
    const estacoes = (await dados.estacoes()) as { codigo: string; nome: string; ativa: boolean }[];
    return estacoes.map((e) => {
      const s = monitor.estacao(e.codigo);
      const ultimas = trafego.ultimasDe(e.codigo);
      const nomes = new Set([...Object.keys(s.servicos), ...Object.keys(ultimas)]);
      nomes.delete('monitor');
      const servicos = [...nomes].sort().map((nome) => ({
        nome,
        rotulo: ROTULO_SERVICO[nome] ?? nome,
        // Sem status retido (o agente de host, por exemplo): vale a última mensagem recente.
        estado:
          s.servicos[nome]?.estado ??
          (ultimas[nome] && agora() - ultimas[nome] < 120_000 ? 'ativo' : 'sem status'),
        desde: s.servicos[nome]?.desde ?? null,
        ultima: ultimas[nome] ?? null,
      }));
      return {
        codigo: e.codigo,
        nome: e.nome,
        ativa: e.ativa,
        servicos,
        hardware: s.hardware,
      };
    });
  }

  app.get('/monitor', ver, async (_req, res) => {
    const estacoes = await conectores();
    f.pagina(res, 'monitor', {
      estacoes,
      estacoes_json: JSON.stringify(estacoes).replace(/</g, '\\u003c'),
      tipos: TIPOS_TRAFEGO.map((t) => ({ valor: t, rotulo: ROTULO_TIPO[t] })),
      espelho_min: ESPELHO_MS / 60_000,
    });
  });

  app.get('/monitor/conectores', ver, async (_req, res) => {
    res.json({ agora: agora(), estacoes: await conectores() });
  });

  /** SSE: primeiro as mensagens guardadas (evento inicio), depois cada nova (evento padrão). */
  app.get('/monitor/fluxo', ver, (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: inicio\ndata: ${JSON.stringify(trafego.recentes())}\n\n`);
    const largar = trafego.ouvir((m) => res.write(`data: ${JSON.stringify(m)}\n\n`));
    const pulso = setInterval(() => res.write(': pulso\n\n'), 25_000);
    req.on('close', () => {
      clearInterval(pulso);
      largar();
    });
  });

  app.post('/monitor/limpar', ver, (_req, res) => {
    trafego.limpar();
    res.status(204).end();
  });

  app.post('/monitor/espelho/:estacao', ver, async (req, res) => {
    const codigo = String(req.params.estacao);
    const estacoes = (await dados.estacoes()) as { codigo: string }[];
    if (!estacoes.some((e) => e.codigo === codigo))
      return void res.status(404).json({ erro: 'estação não encontrada' });
    const parar = req.query.parar === '1';
    const ate = parar ? 0 : agora() + ESPELHO_MS;
    try {
      await o.pedirEspelho(codigo, ate);
    } catch (e) {
      return void res.status(503).json({ erro: `broker indisponível: ${(e as Error).message}` });
    }
    res.json({ ate });
  });
}
