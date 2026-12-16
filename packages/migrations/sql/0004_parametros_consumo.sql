-- Parâmetros do processo definidos pelo administrador, consumos de cada envase e OP manual
-- (OP que não está na integração com o ERP).

-- Valor por unidade, com a estação podendo sobrepor. A unidade é a dona: desce às estações.
-- Chaves e padrões: ver apps/core/src/motor/parametros.ts.
create table parametro (
  like modelo_replicado including all,
  unidade_id uuid not null references unidade (id),
  estacao_id uuid references estacao (id),  -- null: vale para a unidade toda
  chave      text not null,
  valor      jsonb not null
);
create unique index parametro_chave
  on parametro (unidade_id, coalesce(estacao_id, '00000000-0000-0000-0000-000000000000'::uuid), chave)
  where excluido_em is null;
select envase_replicar('parametro', true, true);

-- O que cada envase consumiu: o produto (o peso envasado) e a embalagem (1 unidade).
create table consumo (
  like modelo_replicado including all,
  producao_id    uuid not null references producao (id),
  produto_id     uuid not null references produto (id),
  quantidade     numeric(14, 3) not null,
  unidade_medida text not null
);
create index consumo_producao on consumo (producao_id);
select envase_replicar('consumo', true, false);

-- OP manual: o operador lê ou digita uma OP que não está na integração. Fica só o código,
-- para conciliar quando a OP chegar do ERP.
set local envase.sync_origem = 'semente';
alter table producao
  alter column ordem_producao_id drop not null,
  add column op_codigo text,
  add column op_manual boolean not null default false;
update producao p set op_codigo = o.codigo from ordem_producao o where o.id = p.ordem_producao_id;
alter table producao
  alter column op_codigo set not null,
  add constraint producao_op check (op_manual or ordem_producao_id is not null);
