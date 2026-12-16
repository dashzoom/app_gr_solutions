import type pg from 'pg';
import type { Registro } from './painel.js';
import type { CampoLista, DadosEstacao, EnvaseConsulta, InfoOp, Opcao, OpAtual } from './tela.js';

const kg = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });

/** Produtos de uma estação hoje nas válvulas ativas (valvula_produto aberto). */
const PRODUTOS_DA_ESTACAO = `
  select distinct on (p.id) p.id, p.codigo, p.descricao, v.nome as valvula, v.id_global
    from valvula v
    join valvula_produto vp on vp.valvula_id = v.id and vp.fim is null and vp.excluido_em is null
    join produto p on p.id = vp.produto_id and p.ativo and p.excluido_em is null
   where v.estacao_id = $1 and v.ativa and v.excluido_em is null and p.tipo = 'produto'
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
    // e embalagem com peso na estrutura, e sem reserva aberta em outra estação.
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
                    and p.tipo = 'produto') as kg_previsto,
                (select count(*)::int from producao pr
                  where pr.estacao_id = $1 and pr.op_codigo = o.codigo
                    and pr.status = 'concluido' and pr.excluido_em is null) as envases_feitos
           from ordem_producao o
           join estacao e on e.id = $1 and e.unidade_id = o.unidade_id
           left join produto pf on pf.id = o.produto_final_id
          where o.excluido_em is null and o.data_conclusao is null and o.status = any($2)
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
            and not exists (
              select 1 from reserva_op r
               where r.ordem_producao_id = o.id and r.fim is null and r.excluido_em is null
                 and r.estacao_id <> $1)
          order by o.data_prevista nulls last, o.codigo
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
    // Produtos das válvulas daqui; com a OP da integração, só os da estrutura.
    async produto(estacaoId, op) {
      const opId = await idDaOp(estacaoId, op);
      const r = await db.query<{ codigo: string; descricao: string; valvula: string }>(
        `select pe.codigo, pe.descricao, pe.valvula
           from (${PRODUTOS_DA_ESTACAO}) pe
          where $2::uuid is null or exists (
                  select 1 from estrutura_ordem_producao eo
                   where eo.ordem_producao_id = $2 and eo.produto_id = pe.id
                     and eo.excluido_em is null)
          order by pe.id_global`,
        [estacaoId, opId],
      );
      return r.rows.map((l) => ({
        codigo: l.codigo,
        descricao: l.descricao,
        detalhe: `Válvula ${l.valvula}`,
      }));
    },
    // Embalagens da estrutura da OP da integração; sem ela, as vinculadas à estação.
    async embalagem(estacaoId, op) {
      const opId = await idDaOp(estacaoId, op);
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
