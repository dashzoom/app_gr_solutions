-- Embalagens que cada estação usa: a lista que o operador vê ao escolher a embalagem sem a OP
-- da integração (OP manual ou embalagem antes da OP). A unidade é a dona: desce às estações.
create table estacao_embalagem (
  like modelo_replicado including all,
  estacao_id uuid not null references estacao (id),
  produto_id uuid not null references produto (id)  -- produto do tipo embalagem
);
create unique index estacao_embalagem_unica
  on estacao_embalagem (estacao_id, produto_id) where excluido_em is null;
select envase_replicar('estacao_embalagem', true, true);

-- Identificação na tela sem crachá: o operador digita o PIN (usuario.login) e a senha.
comment on column usuario.login is 'PIN de identificação na tela da estação (e login nas telas web)';
comment on column usuario.senha_hash is 'scrypt$N$r$p$sal$hash (packages/shared/src/senha.ts)';
