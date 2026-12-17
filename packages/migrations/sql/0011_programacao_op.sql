-- OPs manuais e programação da produção (como no OEE Box): a OP continua com os dados do ERP
-- (ou do cadastro manual na gestão) e a programação fica numa tabela à parte, com a estação para
-- onde a OP vai, a posição na fila dela e o início previsto. Separada porque a OP também é
-- gravada pela estação (conclusão) e pelo conn-erp: na replicação vence a versão maior da linha,
-- e uma linha só misturaria as três fontes. A unidade é a dona das duas tabelas; elas sobem ao
-- global e descem às estações.

-- Quem criou a OP: o ERP (conn-erp) ou o cadastro manual da gestão, que grava 'manual'. O padrão
-- é 'erp': as que já existem e as que entram sem dizer vêm da integração (ou da carga de teste
-- que faz o papel dela).
alter table ordem_producao add column origem text not null default 'erp'
  check (origem in ('erp', 'manual'));

create table programacao_op (
  like modelo_replicado including all,
  ordem_producao_id uuid not null references ordem_producao (id),
  -- Para onde a OP vai; null = qualquer estação que tenha o produto numa válvula.
  estacao_id        uuid references estacao (id),
  -- Posição na fila da estação (ou na de "sem estação"); menor vem primeiro.
  posicao           integer not null default 0,
  inicio_previsto   timestamptz,
  observacao        text
);
create unique index programacao_op_ordem on programacao_op (ordem_producao_id)
  where excluido_em is null;
create index programacao_op_fila on programacao_op (estacao_id, posicao) where excluido_em is null;
select envase_replicar('programacao_op', true, true);

-- Permissão: cadastrar OPs manuais e programar a produção (administradores e supervisor).
set local envase.sync_origem = 'semente';
insert into permissao (id, origem_no_id, codigo, descricao) values
  (md5('envase:permissao:programacao.editar')::uuid, '00000000-0000-7000-8000-000000000000',
   'programacao.editar', 'Cadastrar OPs manuais e programar a produção');
insert into papel_permissao (id, origem_no_id, papel_id, permissao_id)
select md5('envase:papel_permissao:' || p || ':programacao.editar')::uuid,
       '00000000-0000-7000-8000-000000000000',
       md5('envase:papel:' || p)::uuid,
       md5('envase:permissao:programacao.editar')::uuid
  from unnest(array['Administrador global', 'Administrador da unidade', 'Supervisor']) as p;
