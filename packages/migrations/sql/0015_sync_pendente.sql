-- Itens recebidos que o banco ainda recusa por uma regra de integridade (chave estrangeira para
-- um registro que ainda não chegou, índice único que outro item vai liberar, ...).
--
-- Antes, um único item assim fazia o lote inteiro falhar e ser pedido de novo, para sempre: a
-- replicação daquele nó parava (cadastros, usuários, tudo). Agora o item fica aqui, o cursor
-- segue, e ele é tentado de novo a cada lote do mesmo remetente até entrar ou ficar velho
-- (chegar uma versão mais nova do registro). Tabela local: não replica.
create table sync_pendente (
  origem_no_id  uuid not null,
  entidade      text not null,
  registro_id   uuid not null,
  versao        bigint not null,
  seq           bigint not null,
  item          jsonb not null,
  erro          text not null,
  tentativas    integer not null default 1,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  primary key (origem_no_id, entidade, registro_id)
);
