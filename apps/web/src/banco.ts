import type pg from 'pg';
import type { DadosEstacao } from './tela.js';

export function dadosPg(db: pg.Pool, unidade: string, estacao: string): DadosEstacao {
  return {
    async info() {
      const r = await db.query<{ id: string; codigo: string; nome: string; unidade: string }>(
        `select e.id, e.codigo, e.nome, u.nome as unidade
           from estacao e join unidade u on u.id = e.unidade_id
          where u.codigo = $1 and e.codigo = $2
            and e.excluido_em is null and u.excluido_em is null`,
        [unidade, estacao],
      );
      const l = r.rows[0];
      return l ? { estacaoId: l.id, codigo: l.codigo, nome: l.nome, unidade: l.unidade } : null;
    },
    async hoje(estacaoId) {
      const r = await db.query<{ envases: number; kg: string }>(
        `select count(*)::int as envases, coalesce(sum(peso_envasado), 0) as kg
           from producao
          where estacao_id = $1 and status = 'concluido' and excluido_em is null
            and inicio >= date_trunc('day', now())`,
        [estacaoId],
      );
      const l = r.rows[0];
      return { envases: l?.envases ?? 0, kg: Number(l?.kg ?? 0) };
    },
  };
}
