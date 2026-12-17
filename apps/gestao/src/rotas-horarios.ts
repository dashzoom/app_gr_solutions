// Telas da grade de horários: as versões (ativa, próximas e histórico) com o quadro semanal, e o
// editor de uma versão com os turnos.
import type express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { ErroGestao } from './banco.js';
import { UUID, mensagemZod, opcional } from './formularios.js';
import {
  type HorariosPg,
  PALETA,
  type Turno,
  type Versao,
  linhasTurnos,
  quadro,
} from './horarios.js';
import type { Ferramentas } from './rotas-produtos.js';

const formGrade = z.object({
  vigencia: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'escolha a data'),
  descricao: opcional(200),
  turnos: z
    .string()
    .transform((v, ctx) => {
      try {
        return JSON.parse(v) as unknown;
      } catch {
        ctx.addIssue({ code: 'custom', message: 'inválidos' });
        return z.NEVER;
      }
    })
    .pipe(
      z
        .array(
          z.object({
            nome: z.string().max(60),
            inicio: z.string(),
            fim: z.string(),
            dias: z.array(z.number().int()),
            cor: z.number().int().min(0).max(5).nullable(),
          }),
        )
        .max(20, 'no máximo 20'),
    ),
});
const ROTULOS = { vigencia: 'Vigência', descricao: 'Descrição', turnos: 'Turnos' };

const dataBr = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const diasAte = (de: string, ate: string) =>
  Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / 86400000);

export function rotasHorarios(app: express.Express, horarios: HorariosPg, f: Ferramentas): void {
  const { pagina, exigir, auditar, voltar } = f;
  const pode = exigir('config.horario.editar');

  const paraTela = (v: Versao, hoje: string) => ({
    ...v,
    vigencia_br: dataBr(v.vigencia),
    ate_br: v.ate ? dataBr(v.ate) : null,
    em_dias: v.situacao === 'futura' ? diasAte(hoje, v.vigencia) : null,
    quadro: quadro(v.turnos),
    linhas: linhasTurnos(v.turnos),
  });

  app.get('/horarios', pode, async (_req, res) => {
    const [versoes, hoje, atual] = await Promise.all([
      horarios.versoes(),
      horarios.hoje(),
      horarios.turnoAtual(),
    ]);
    const tela = versoes.map((v) => paraTela(v, hoje));
    pagina(res, 'horarios', {
      ativa: tela.find((v) => v.situacao === 'ativa') ?? null,
      futuras: tela.filter((v) => v.situacao === 'futura'),
      historico: tela.filter((v) => v.situacao === 'encerrada').reverse(),
      turno_atual: atual,
      vazia: !versoes.length,
      horas: [0, 6, 12, 18, 24],
    });
  });

  const editor = async (
    res: Response,
    id: string | null,
    valores: { vigencia: string; descricao: string | null; turnos: Turno[] },
    erro: string | null,
    origem: string | null,
  ) => {
    const hoje = await horarios.hoje();
    pagina(
      res,
      'horario',
      {
        id,
        valores,
        erro,
        origem,
        hoje,
        // Dentro de <script type="application/json">: sem "<" para não fechar a tag.
        turnos_json: JSON.stringify(valores.turnos).replace(/</g, '\\u003c'),
        paleta_json: JSON.stringify(PALETA),
      },
      erro ? 400 : 200,
    );
  };

  app.get('/horarios/nova', pode, async (req, res) => {
    const de = String(req.query.de ?? '');
    const origem = UUID.test(de) ? await horarios.versao(de) : null;
    const versoes = origem ? [] : await horarios.versoes();
    // Sem origem, a versão nova parte da ativa (ou de um turno de exemplo, na primeira).
    const base = origem ?? versoes.find((v) => v.situacao === 'ativa') ?? null;
    const turnos: Turno[] = base?.turnos ?? [
      { nome: '1º turno', inicio: '06:00', fim: '14:00', dias: [1, 2, 3, 4, 5], cor: 0 },
    ];
    editor(
      res,
      null,
      { vigencia: await horarios.hoje(), descricao: null, turnos },
      null,
      origem ? `Nova versão a partir da de ${dataBr(origem.vigencia)}` : null,
    );
  });

  app.get('/horarios/:id', pode, async (req, res) => {
    const id = String(req.params.id);
    const v = UUID.test(id) ? await horarios.versao(id) : null;
    if (!v) return pagina(res, 'erro', { titulo: 'Versão da grade não encontrada' }, 404);
    if (!v.editavel) return res.redirect(303, `/horarios/nova?de=${id}`);
    editor(res, id, v, null, null);
  });

  const salvar = async (req: Request, res: Response) => {
    const id = req.params.id ? String(req.params.id) : null;
    const body = { descricao: '', turnos: '[]', ...req.body };
    const r = formGrade.safeParse(body);
    const turnosBrutos = (() => {
      try {
        return JSON.parse(String(body.turnos)) as Turno[];
      } catch {
        return [];
      }
    })();
    const valores = {
      vigencia: String(body.vigencia ?? ''),
      descricao: String(body.descricao ?? '') || null,
      turnos: Array.isArray(turnosBrutos) ? turnosBrutos : [],
    };
    if (!r.success) return editor(res, id, valores, mensagemZod(r.error, ROTULOS), null);
    try {
      const s = await horarios.salvar(id, r.data);
      await auditar(
        res,
        id ? 'horario.editar' : 'horario.criar',
        'grade_horario',
        s.id,
        s.antes,
        r.data,
      );
      voltar(res, '/horarios', `Grade com vigência em ${dataBr(r.data.vigencia)} salva.`);
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      editor(res, id, valores, e.message, null);
    }
  };
  app.post('/horarios', pode, salvar);
  app.post('/horarios/:id', pode, salvar);

  app.post('/horarios/:id/excluir', pode, async (req, res) => {
    const id = String(req.params.id);
    if (!UUID.test(id))
      return pagina(res, 'erro', { titulo: 'Versão da grade não encontrada' }, 404);
    try {
      const v = await horarios.excluir(id);
      await auditar(res, 'horario.excluir', 'grade_horario', id, v, null);
      voltar(res, '/horarios', `Versão de ${dataBr(v.vigencia)} excluída.`);
    } catch (e) {
      if (!(e instanceof ErroGestao)) throw e;
      pagina(res, 'erro', { titulo: 'Não foi possível excluir', texto: e.message }, 400);
    }
  });
}
