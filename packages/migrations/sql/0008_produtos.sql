-- Produto genérico, com os tipos do envase: granel (a matéria-prima que fica na válvula),
-- acabado (o produto final envasado, o da OP), embalagem e outro. Pode vir do ERP ou ser
-- cadastrado no gerenciamento (origem). A estrutura do acabado (granel e embalagem por unidade)
-- e os acabados que cada estação pode produzir.

-- Cada nó converte a sua cópia com a mesma regra (o que é produto final de uma OP é acabado;
-- o resto do antigo tipo "produto" é granel): fica fora do outbox.
set local envase.sync_origem = 'semente';

alter table produto drop constraint produto_tipo_check;
update produto p
   set tipo = case when exists (select 1 from ordem_producao o where o.produto_final_id = p.id)
                   then 'acabado' else 'granel' end
 where tipo = 'produto';
update estrutura_ordem_producao set produto_tipo = 'granel' where produto_tipo = 'produto';
alter table produto
  add constraint produto_tipo_check check (tipo in ('granel', 'acabado', 'embalagem', 'outro')),
  add column origem text not null default 'manual' check (origem in ('erp', 'manual'));
comment on column produto.tipo is 'granel (na válvula), acabado (produto final da OP), embalagem ou outro';
comment on column produto.peso_nominal is 'kg: a capacidade da embalagem ou o peso do acabado por unidade';
comment on column produto.origem is 'erp: lido do Totvs pelo conn-erp (que pode sobrescrever); manual: do gerenciamento';

-- Estrutura do acabado: o que entra em uma unidade dele (o granel em kg, a embalagem em un).
create table produto_estrutura (
  like modelo_replicado including all,
  produto_id    uuid not null references produto (id),  -- o acabado
  componente_id uuid not null references produto (id),  -- granel, embalagem ou outro
  quantidade    numeric(14, 3) not null check (quantidade > 0),
  check (produto_id <> componente_id)
);
create unique index produto_estrutura_par
  on produto_estrutura (produto_id, componente_id) where excluido_em is null;
select envase_replicar('produto_estrutura', true, true);

-- Acabados que cada estação pode produzir. Sem nenhum, a estação aceita a OP de qualquer um.
create table estacao_produto (
  like modelo_replicado including all,
  estacao_id uuid not null references estacao (id),
  produto_id uuid not null references produto (id)  -- produto do tipo acabado
);
create unique index estacao_produto_unico
  on estacao_produto (estacao_id, produto_id) where excluido_em is null;
select envase_replicar('estacao_produto', true, true);

-- Permissão do cadastro de produtos, para os dois administradores.
insert into permissao (id, origem_no_id, codigo, descricao) values
  (md5('envase:permissao:config.produto.editar')::uuid, '00000000-0000-7000-8000-000000000000',
   'config.produto.editar', 'Cadastrar produtos, estruturas e embalagens');
insert into papel_permissao (id, origem_no_id, papel_id, permissao_id)
select md5('envase:papel_permissao:' || p || ':config.produto.editar')::uuid,
       '00000000-0000-7000-8000-000000000000',
       md5('envase:papel:' || p)::uuid,
       md5('envase:permissao:config.produto.editar')::uuid
  from unnest(array['Administrador global', 'Administrador da unidade']) as p;
