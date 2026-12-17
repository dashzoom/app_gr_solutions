// Grade de horários da unidade: versões com vigência e os turnos de cada uma (regras da
// plataforma OEE Box, docs/funcionalidades/grade_de_horarios.md). Versão futura ou que começa
// hoje se edita; a que já vale desde antes de hoje só gera uma versão nova a partir dela.
import type pg from 'pg';
import { ErroGestao, type GestaoPg, emTransacao, traduzir } from './banco.js';

export type Turno = {
  nome: string;
  inicio: string; // HH:MM
  fim: string; // HH:MM; <= início: termina no dia seguinte
  dias: number[]; // 0 = domingo ... 6 = sábado
  cor: number | null; // 0 a 5 (PALETA)
};
export type DadosGrade = { vigencia: string; descricao: string | null; turnos: Turno[] };
export type Versao = DadosGrade & {
  id: string;
  situacao: 'ativa' | 'futura' | 'encerrada';
  editavel: boolean;
  ate: string | null; // último dia, para as encerradas
};

/** Cores dos turnos (azul, verde, roxo, âmbar, rosa, ciano), como na plataforma. */
export const PALETA = ['#3B82F6', '#22C55E', '#A855F7', '#F59E0B', '#EC4899', '#06B6D4'];
export const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const DIAS_CURTOS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
/** Ordem do quadro semanal: segunda a domingo. */
export const ORDEM_SEMANA = [1, 2, 3, 4, 5, 6, 0];

const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutos = (h: string) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5));
const hora = (m: number) =>
  `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const SEMANA = 7 * 1440;

/** Duração do turno em minutos. */
export const duracao = (t: Pick<Turno, 'inicio' | 'fim'>) => {
  const d = minutos(t.fim) - minutos(t.inicio);
  return d > 0 ? d : d + 1440;
};

/** "Seg a Sex", "Seg, Qua e Sex", "Todos os dias". */
export function rotuloDias(dias: number[]): string {
  const ord = ORDEM_SEMANA.filter((d) => dias.includes(d));
  if (ord.length === 7) return 'Todos os dias';
  if (!ord.length) return 'Nenhum dia';
  const idx = ord.map((d) => ORDEM_SEMANA.indexOf(d));
  const seguidos = idx.every((v, i) => i === 0 || v === idx[i - 1]! + 1);
  if (seguidos && ord.length >= 3) return `${DIAS_CURTOS[ord[0]!]} a ${DIAS_CURTOS[ord.at(-1)!]}`;
  const nomes = ord.map((d) => DIAS_CURTOS[d]!);
  return nomes.length === 1 ? nomes[0]! : `${nomes.slice(0, -1).join(', ')} e ${nomes.at(-1)}`;
}

/** Intervalos do turno na semana, em minutos desde domingo 00:00 (o da noite de sábado volta ao início). */
function intervalos(t: Turno): [number, number][] {
  const r: [number, number][] = [];
  for (const d of t.dias) {
    const a = d * 1440 + minutos(t.inicio);
    const b = a + duracao(t);
    if (b <= SEMANA) r.push([a, b]);
    else r.push([a, SEMANA], [0, b - SEMANA]);
  }
  return r;
}

/** Problema da lista de turnos (para o usuário), ou null. Dois turnos não valem ao mesmo tempo. */
export function validarTurnos(turnos: Turno[]): string | null {
  if (!turnos.length) return 'Cadastre ao menos um turno.';
  for (const t of turnos) {
    const nome = t.nome || 'sem nome';
    if (!t.nome.trim()) return 'Todo turno precisa de nome.';
    if (!HORA.test(t.inicio) || !HORA.test(t.fim))
      return `Turno ${nome}: use horas no formato 00:00.`;
    if (t.inicio === t.fim) return `Turno ${nome}: o início e o fim são iguais.`;
    if (!t.dias.length) return `Turno ${nome}: escolha ao menos um dia.`;
    if (t.dias.some((d) => !Number.isInteger(d) || d < 0 || d > 6))
      return `Turno ${nome}: dia inválido.`;
  }
  for (let i = 0; i < turnos.length; i++) {
    for (let j = i + 1; j < turnos.length; j++) {
      for (const [a1, b1] of intervalos(turnos[i]!)) {
        for (const [a2, b2] of intervalos(turnos[j]!)) {
          const a = Math.max(a1, a2);
          const b = Math.min(b1, b2);
          if (a < b) {
            const d = Math.floor(a / 1440);
            const dia = `${d === 0 || d === 6 ? 'no' : 'na'} ${DIAS[d]}`;
            return `Os turnos ${turnos[i]!.nome} e ${turnos[j]!.nome} se sobrepõem ${dia} entre ${hora(a % 1440)} e ${hora(b % 1440 || 1440)}.`;
          }
        }
      }
    }
  }
  return null;
}

/** Blocos do quadro semanal (segunda a domingo), em % da altura do dia. */
export function quadro(turnos: Turno[]) {
  const colunas = ORDEM_SEMANA.map((d) => ({ dia: DIAS_CURTOS[d]!, blocos: [] as object[] }));
  turnos.forEach((t, i) => {
    const cor = PALETA[(t.cor ?? i) % PALETA.length];
    const bloco = (dia: number, de: number, ate: number) =>
      colunas[ORDEM_SEMANA.indexOf(dia)]!.blocos.push({
        topo: (de / 1440) * 100,
        altura: ((ate - de) / 1440) * 100,
        cor,
        nome: t.nome,
        titulo: `${t.nome}: ${t.inicio}–${t.fim}`,
      });
    for (const d of t.dias) {
      const a = minutos(t.inicio);
      const b = a + duracao(t);
      bloco(d, a, Math.min(b, 1440));
      if (b > 1440) bloco((d + 1) % 7, 0, b - 1440);
    }
  });
  return colunas;
}

/** Linhas da tabela de turnos de uma versão. */
export const linhasTurnos = (turnos: Turno[]) =>
  turnos.map((t, i) => {
    const d = duracao(t);
    return {
      ...t,
      cor_hex: PALETA[(t.cor ?? i) % PALETA.length],
      dias_rotulo: rotuloDias(t.dias),
      duracao: `${Math.floor(d / 60)}h${d % 60 ? String(d % 60).padStart(2, '0') : ''}`,
      noturno: minutos(t.fim) <= minutos(t.inicio),
    };
  });

export class HorariosPg {
  constructor(
    private readonly db: pg.Pool,
    private readonly gestao: GestaoPg,
  ) {}

  private async unidadeId(): Promise<string> {
    return (await this.gestao.unidade()).id;
  }

  /** Hoje no fuso do banco (AAAA-MM-DD). */
  async hoje(): Promise<string> {
    const r = await this.db.query<{ d: string }>(`select current_date::text as d`);
    return r.rows[0]!.d;
  }

  async versoes(): Promise<Versao[]> {
    const r = await this.db.query<{
      id: string;
      vigencia: string;
      descricao: string | null;
      proxima: string | null;
      hoje: string;
    }>(
      `select g.id, g.vigencia_inicio::text as vigencia, g.descricao, current_date::text as hoje,
              lead(g.vigencia_inicio) over (order by g.vigencia_inicio)::text as proxima
         from grade_horario g
        where g.unidade_id = $1 and g.excluido_em is null
        order by g.vigencia_inicio`,
      [await this.unidadeId()],
    );
    const turnos = await this.turnos(r.rows.map((g) => g.id));
    return r.rows.map((g) => {
      const situacao =
        g.vigencia > g.hoje
          ? 'futura'
          : g.proxima !== null && g.proxima <= g.hoje
            ? 'encerrada'
            : 'ativa';
      const ate = g.proxima
        ? new Date(Date.parse(`${g.proxima}T12:00:00Z`) - 86400000).toISOString().slice(0, 10)
        : null;
      return {
        id: g.id,
        vigencia: g.vigencia,
        descricao: g.descricao,
        turnos: turnos.get(g.id) ?? [],
        situacao,
        editavel: g.vigencia >= g.hoje,
        ate: situacao === 'encerrada' ? ate : null,
      };
    });
  }

  private async turnos(ids: string[]): Promise<Map<string, Turno[]>> {
    const m = new Map<string, Turno[]>();
    if (!ids.length) return m;
    const r = await this.db.query<Turno & { grade_horario_id: string }>(
      `select grade_horario_id, nome, to_char(hora_inicio, 'HH24:MI') as inicio,
              to_char(hora_fim, 'HH24:MI') as fim, dias::int[] as dias, cor
         from grade_turno
        where grade_horario_id = any($1::uuid[]) and excluido_em is null
        order by ordem, hora_inicio`,
      [ids],
    );
    for (const { grade_horario_id, ...t } of r.rows) {
      const l = m.get(grade_horario_id) ?? [];
      l.push(t);
      m.set(grade_horario_id, l);
    }
    return m;
  }

  async versao(id: string): Promise<Versao | null> {
    return (await this.versoes()).find((v) => v.id === id) ?? null;
  }

  /** Grava a versão (nova ou editável) com os turnos, que substituem os anteriores. */
  async salvar(id: string | null, d: DadosGrade): Promise<{ id: string; antes: unknown }> {
    const erro = validarTurnos(d.turnos);
    if (erro) throw new ErroGestao(erro);
    const versoes = await this.versoes();
    const hoje = await this.hoje();
    const antes = id ? versoes.find((v) => v.id === id) : null;
    if (id && !antes) throw new ErroGestao('Versão da grade não encontrada.');
    if (antes && !antes.editavel)
      throw new ErroGestao(
        'Esta versão já vale desde antes de hoje: crie uma versão nova a partir dela.',
      );
    // A primeira versão pode começar no passado: não há histórico para reescrever.
    const primeira = versoes.filter((v) => v.id !== id).length === 0;
    if (d.vigencia < hoje && !primeira)
      throw new ErroGestao('A vigência de uma versão nova começa hoje ou depois.');
    const u = await this.unidadeId();
    try {
      return await emTransacao(this.db, async (c) => {
        let gradeId = id;
        if (gradeId) {
          await c.query(
            'update grade_horario set vigencia_inicio = $2, descricao = $3 where id = $1',
            [gradeId, d.vigencia, d.descricao],
          );
          await c.query(
            `update grade_turno set excluido_em = now()
              where grade_horario_id = $1 and excluido_em is null`,
            [gradeId],
          );
        } else {
          const r = await c.query<{ id: string }>(
            `insert into grade_horario (unidade_id, vigencia_inicio, descricao)
             values ($1, $2, $3) returning id`,
            [u, d.vigencia, d.descricao],
          );
          gradeId = r.rows[0]!.id;
        }
        for (const [i, t] of d.turnos.entries()) {
          await c.query(
            `insert into grade_turno (grade_horario_id, ordem, nome, hora_inicio, hora_fim, dias, cor)
             values ($1, $2, $3, $4, $5, $6, $7)`,
            [gradeId, i, t.nome.trim(), t.inicio, t.fim, [...new Set(t.dias)].sort(), t.cor],
          );
        }
        return {
          id: gradeId,
          antes: antes
            ? { vigencia: antes.vigencia, descricao: antes.descricao, turnos: antes.turnos }
            : null,
        };
      });
    } catch (e) {
      if ((e as { constraint?: string }).constraint === 'grade_horario_vigencia')
        throw new ErroGestao('Já existe uma versão da grade com essa vigência.');
      traduzir(e);
    }
  }

  async excluir(id: string): Promise<Versao> {
    const v = await this.versao(id);
    if (!v) throw new ErroGestao('Versão da grade não encontrada.');
    if (!v.editavel)
      throw new ErroGestao(
        'Só se exclui versão futura ou que começa hoje (as outras são histórico).',
      );
    await emTransacao(this.db, async (c) => {
      await c.query(
        `update grade_turno set excluido_em = now() where grade_horario_id = $1 and excluido_em is null`,
        [id],
      );
      await c.query('update grade_horario set excluido_em = now() where id = $1', [id]);
    });
    return v;
  }

  /** Turno da unidade agora (null fora de turno ou sem grade). */
  async turnoAtual(): Promise<string | null> {
    const r = await this.db.query<{ turno: string | null }>(
      'select envase_turno($1, now()) as turno',
      [await this.unidadeId()],
    );
    return r.rows[0]?.turno ?? null;
  }
}
