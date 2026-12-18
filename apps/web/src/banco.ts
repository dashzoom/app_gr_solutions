import type pg from 'pg';
import type { Registro } from './painel.js';
import type {
  CampoLista,
  DadosEstacao,
  EnvaseConsulta,
  InfoOp,
  Opcao,
  OpAtual,
  OpConsulta,
} from './tela.js';

const kg = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });

/** Produtos de uma estação hoje nas válvulas ativas (valvula_produto aberto). */
const PRODUTOS_DA_ESTACAO = `
  select distinct on (p.id) p.id, p.codigo, p.descricao, v.nome as valvula, v.id_global
    from valvula v
    join valvula_produto vp on vp.valvula_id = v.id and vp.fim is null and vp.excluido_em is null
    join produto p on p.id = vp.produto_id and p.ativo and p.excluido_em is null
   where v.estacao_id = $1 and v.ativa and v.excluido_em is null and p.tipo = 'granel'
   order by p.id, v.id_global`;

export function dadosPg(
  db: pg.Pool,
  unidade: string,
  estacao: string,
  opStatusLiberados: readonly string[],
): DadosEstacao {
  /** Id da OP da integração em andamento (null na OP manual ou sem OP). */
  const idDaOp = async (estacaoId: string, op: OpAtual | null): Promise<string | null> => {
    if (!op || op.manual) return null;
    const r = await db.query<{ id: string }>(
      `select o.id from ordem_producao o join estacao e on e.unidade_id = o.unidade_id
        where e.id = $1 and o.codigo = $2 and o.excluido_em is null`,
      [estacaoId, op.codigo],
    );
    return r.rows[0]?.id ?? null;
  };

  const listas: Record<CampoLista, (estacaoId: string, op: OpAtual | null) => Promise<Opcao[]>> = {
    // OPs prontas para esta estação: liberadas, sem conclusão, com produto numa válvula daqui
    // e embalagem com peso na estrutura, sem reserva aberta em outra estação e não programadas
    // para outra. Na ordem da programação: as desta estação pela fila, depois as sem estação.
    async op(estacaoId) {
      const r = await db.query<{
        codigo: string;
        descricao: string;
        lote: string | null;
        data_prevista: Date | null;
        quantidade: string;
        embalagem: string | null;
        envases_previstos: string | null;
        kg_previsto: string | null;
        envases_feitos: number;
      }>(
        `select o.codigo, coalesce(pf.descricao, '') as descricao, o.lote_codigo as lote,
                o.data_prevista, o.quantidade,
                (select string_agg(p.codigo, ', ' order by p.codigo)
                   from estrutura_ordem_producao eo join produto p on p.id = eo.produto_id
                  where eo.ordem_producao_id = o.id and eo.excluido_em is null
                    and p.tipo = 'embalagem') as embalagem,
                (select sum(eo.quantidade)
                   from estrutura_ordem_producao eo join produto p on p.id = eo.produto_id
                  where eo.ordem_producao_id = o.id and eo.excluido_em is null
                    and p.tipo = 'embalagem') as envases_previstos,
                (select sum(eo.quantidade)
                   from estrutura_ordem_producao eo join produto p on p.id = eo.produto_id
                  where eo.ordem_producao_id = o.id and eo.excluido_em is null
                    and p.tipo = 'granel') as kg_previsto,
                (select count(*)::int from producao pr
                  where pr.estacao_id = $1 and pr.op_codigo = o.codigo
                    and pr.status = 'concluido' and pr.excluido_em is null) as envases_feitos
           from ordem_producao o
           join estacao e on e.id = $1 and e.unidade_id = o.unidade_id
           left join produto pf on pf.id = o.produto_final_id
           left join programacao_op pg on pg.ordem_producao_id = o.id and pg.excluido_em is null
          where o.excluido_em is null and o.data_conclusao is null and o.status = any($2)
            and (pg.estacao_id is null or pg.estacao_id = $1)
            and exists (
              select 1 from estrutura_ordem_producao eo
                join (${PRODUTOS_DA_ESTACAO}) pe on pe.id = eo.produto_id
               where eo.ordem_producao_id = o.id and eo.excluido_em is null)
            and exists (
              select 1 from estrutura_ordem_producao eo
                join produto p on p.id = eo.produto_id
               where eo.ordem_producao_id = o.id and eo.excluido_em is null
                 and p.tipo = 'embalagem' and p.ativo and p.excluido_em is null
                 and p.peso_nominal > 0)
            and pf.ativo and pf.peso_nominal > 0
            and not exists (
              select 1 from reserva_op r
               where r.ordem_producao_id = o.id and r.fim is null and r.excluido_em is null
                 and r.estacao_id <> $1)
          order by (pg.estacao_id is null), pg.posicao nulls last,
                   coalesce(pg.inicio_previsto, o.data_prevista) nulls last, o.codigo
          limit 200`,
        [estacaoId, opStatusLiberados],
      );
      const num = (v: string | null) => (v === null ? null : Number(v));
      return r.rows.map((l) => {
        const op: InfoOp = {
          lote: l.lote,
          data_prevista: l.data_prevista ? l.data_prevista.toISOString() : null,
          quantidade: Number(l.quantidade),
          embalagem: l.embalagem,
          envases_previstos: num(l.envases_previstos),
          kg_previsto: num(l.kg_previsto),
          envases_feitos: l.envases_feitos,
        };
        return { codigo: l.codigo, descricao: l.descricao, detalhe: l.lote ?? '', op };
      });
    },
    // Produtos acabados: com a OP da integração, o dela; sem ela, os da estação (estacao_produto,
    // ou todos) com peso e com o granel da estrutura numa válvula daqui.
    async produto(estacaoId, op) {
      const opId = await idDaOp(estacaoId, op);
      const r = await db.query<{ codigo: string; descricao: string; peso: string | null }>(
        opId
          ? `select p.codigo, p.descricao, p.peso_nominal as peso
               from ordem_producao o join produto p on p.id = o.produto_final_id
              where o.id = $1 and p.ativo and p.excluido_em is null`
          : `select p.codigo, p.descricao, p.peso_nominal as peso
               from produto p
               join estacao e on e.id = $1 and e.unidade_id = p.unidade_id
              where p.tipo = 'acabado' and p.ativo and p.excluido_em is null
                and p.peso_nominal > 0
                and (not exists (select 1 from estacao_produto ep
                                  where ep.estacao_id = $1 and ep.excluido_em is null)
                     or exists (select 1 from estacao_produto ep
                                 where ep.estacao_id = $1 and ep.produto_id = p.id
                                   and ep.excluido_em is null))
                and exists (select 1 from produto_estrutura pe
                              join (${PRODUTOS_DA_ESTACAO}) g on g.id = pe.componente_id
                             where pe.produto_id = p.id and pe.excluido_em is null)
              order by p.codigo`,
        // Cada consulta recebe só os parâmetros que usa (o Postgres recusa os que sobram).
        opId ? [opId] : [estacaoId],
      );
      return r.rows.map((l) => ({
        codigo: l.codigo,
        descricao: l.descricao,
        detalhe: l.peso === null ? 'sem peso' : `${kg.format(Number(l.peso))} kg`,
      }));
    },
    // Embalagens da estrutura da OP da integração; sem ela, as da estrutura do produto acabado
    // já lido (se ela diz qual) ou, senão, as vinculadas à estação: a mesma regra do core.
    async embalagem(estacaoId, op) {
      const opId = await idDaOp(estacaoId, op);
      if (!opId && op?.acabado) {
        const r = await db.query<{ codigo: string; descricao: string; peso: string | null }>(
          `select p.codigo, p.descricao, p.peso_nominal as peso
             from estacao e
             join produto a on a.unidade_id = e.unidade_id and a.codigo = $2
                           and a.tipo = 'acabado' and a.excluido_em is null
             join produto_estrutura pe on pe.produto_id = a.id and pe.excluido_em is null
             join produto p on p.id = pe.componente_id
            where e.id = $1 and p.tipo = 'embalagem' and p.ativo and p.excluido_em is null
            order by p.codigo`,
          [estacaoId, op.acabado],
        );
        if (r.rows.length) {
          return r.rows.map((l) => ({
            codigo: l.codigo,
            descricao: l.descricao,
            detalhe: l.peso === null ? 'sem peso' : `${kg.format(Number(l.peso))} kg`,
          }));
        }
      }
      const r = await db.query<{ codigo: string; descricao: string; peso: string | null }>(
        opId
          ? `select p.codigo, p.descricao, p.peso_nominal as peso
               from estrutura_ordem_producao eo join produto p on p.id = eo.produto_id
              where eo.ordem_producao_id = $1 and eo.excluido_em is null
                and p.tipo = 'embalagem' and p.ativo and p.excluido_em is null
              order by p.codigo`
          : `select p.codigo, p.descricao, p.peso_nominal as peso
               from estacao_embalagem ee join produto p on p.id = ee.produto_id
              where ee.estacao_id = $1 and ee.excluido_em is null
                and p.tipo = 'embalagem' and p.ativo and p.excluido_em is null
              order by p.codigo`,
        [opId ?? estacaoId],
      );
      return r.rows.map((l) => ({
        codigo: l.codigo,
        descricao: l.descricao,
        detalhe: l.peso === null ? 'sem peso' : `${kg.format(Number(l.peso))} kg`,
      }));
    },
  };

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
    opcoes(estacaoId, campo, op) {
      return listas[campo](estacaoId, op);
    },
    async registros(estacaoId, opCodigo) {
      const r = await db.query<{
        id: string;
        inicio: Date;
        peso_envasado: string;
        tempo_envase: string | null;
        fora_tolerancia: 'alto' | 'baixo' | null;
      }>(
        `select id, inicio, peso_envasado, tempo_envase, fora_tolerancia
           from producao
          where estacao_id = $1 and op_codigo = $2 and status = 'concluido' and excluido_em is null
          order by inicio desc
          limit 200`,
        [estacaoId, opCodigo],
      );
      return r.rows.map((l): Registro => ({
        id: l.id,
        inicio: l.inicio.toISOString(),
        peso_envasado: Number(l.peso_envasado),
        tempo_envase: l.tempo_envase === null ? null : Number(l.tempo_envase),
        fora_tolerancia: l.fora_tolerancia,
      }));
    },
    async ops(estacaoId, de, ate) {
      const r = await db.query<{
        codigo: string;
        descricao: string;
        manual: boolean;
        lote: string | null;
        data_prevista: Date | null;
        data_conclusao: Date | null;
        quantidade: string | null;
        embalagem: string | null;
        envases_previstos: string | null;
        kg_previsto: string | null;
        envases_feitos: number | null;
        kg_feitos: string | null;
        primeiro_envase: Date | null;
        ultimo_envase: Date | null;
      }>(
        `with feitos as (
           select op_codigo, bool_and(op_manual) as manual, count(*)::int as envases,
                  sum(peso_envasado) as kg, min(inicio) as primeiro, max(inicio) as ultimo
             from producao
            where estacao_id = $1 and status = 'concluido' and excluido_em is null
            group by op_codigo
         ),
         da_integracao as (
           select o.codigo, coalesce(pf.descricao, '') as descricao, false as manual,
                  o.lote_codigo as lote, o.data_prevista, o.data_conclusao, o.quantidade,
                  (select string_agg(p.codigo, ', ' order by p.codigo)
                     from estrutura_ordem_producao eo join produto p on p.id = eo.produto_id
                    where eo.ordem_producao_id = o.id and eo.excluido_em is null
                      and p.tipo = 'embalagem') as embalagem,
                  (select sum(eo.quantidade)
                     from estrutura_ordem_producao eo join produto p on p.id = eo.produto_id
                    where eo.ordem_producao_id = o.id and eo.excluido_em is null
                      and p.tipo = 'embalagem') as envases_previstos,
                  (select sum(eo.quantidade)
                     from estrutura_ordem_producao eo join produto p on p.id = eo.produto_id
                    where eo.ordem_producao_id = o.id and eo.excluido_em is null
                      and p.tipo = 'granel') as kg_previsto
             from ordem_producao o
             join estacao e on e.id = $1 and e.unidade_id = o.unidade_id
             left join produto pf on pf.id = o.produto_final_id
            where o.excluido_em is null
              and (exists (select 1 from feitos f where f.op_codigo = o.codigo)
                   or exists (
                     select 1 from estrutura_ordem_producao eo
                       join (${PRODUTOS_DA_ESTACAO}) pe on pe.id = eo.produto_id
                      where eo.ordem_producao_id = o.id and eo.excluido_em is null))
         ),
         todas as (
           select i.*, f.envases as envases_feitos, f.kg as kg_feitos,
                  f.primeiro as primeiro_envase, f.ultimo as ultimo_envase
             from da_integracao i left join feitos f on f.op_codigo = i.codigo
           union all
           select f.op_codigo, 'OP manual', true, null, null, null, null, null, null, null,
                  f.envases, f.kg, f.primeiro, f.ultimo
             from feitos f
            where f.manual and not exists (select 1 from da_integracao i where i.codigo = f.op_codigo)
         )
         select * from todas
          where (data_prevista >= $2 and data_prevista < $3)
             or (ultimo_envase >= $2 and primeiro_envase < $3)
          order by coalesce(ultimo_envase, data_prevista) desc nulls last, codigo
          limit 300`,
        [estacaoId, de, ate],
      );
      const num = (v: string | null) => (v === null ? null : Number(v));
      const iso = (d: Date | null) => (d ? d.toISOString() : null);
      return r.rows.map((l): OpConsulta => ({
        codigo: l.codigo,
        descricao: l.descricao,
        manual: l.manual,
        lote: l.lote,
        data_prevista: iso(l.data_prevista),
        data_conclusao: iso(l.data_conclusao),
        quantidade: num(l.quantidade),
        embalagem: l.embalagem,
        envases_previstos: num(l.envases_previstos),
        kg_previsto: num(l.kg_previsto),
        envases_feitos: l.envases_feitos ?? 0,
        kg_feitos: Number(l.kg_feitos ?? 0),
        primeiro_envase: iso(l.primeiro_envase),
        ultimo_envase: iso(l.ultimo_envase),
      }));
    },
    async envases(estacaoId, filtro, opCodigo) {
      const onde = {
        op: 'p.op_codigo = $2',
        hoje: "p.inicio >= date_trunc('day', now())",
        semana: "p.inicio >= now() - interval '7 days'",
      }[filtro];
      const r = await db.query<
        Omit<EnvaseConsulta, 'inicio' | 'peso_envasado' | 'tempo_envase'> & {
          inicio: Date;
          peso_envasado: string;
          tempo_envase: string | null;
        }
      >(
        `select p.id, p.inicio, p.op_codigo, p.op_manual, pr.codigo as produto,
                em.codigo as embalagem, p.peso_envasado, p.tempo_envase, p.fora_tolerancia,
                u.nome as operador
           from producao p
           join produto pr on pr.id = p.produto_id
           join produto em on em.id = p.embalagem_id
           left join usuario u on u.id = p.operador_id
          where p.estacao_id = $1 and p.status = 'concluido' and p.excluido_em is null
            and ${onde}
          order by p.inicio desc
          limit 500`,
        filtro === 'op' ? [estacaoId, opCodigo] : [estacaoId],
      );
      return r.rows.map((l) => ({
        ...l,
        inicio: l.inicio.toISOString(),
        peso_envasado: Number(l.peso_envasado),
        tempo_envase: l.tempo_envase === null ? null : Number(l.tempo_envase),
      }));
    },
  };
}
