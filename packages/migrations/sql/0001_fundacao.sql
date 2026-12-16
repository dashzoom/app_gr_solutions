-- Fundação: UUID v7, colunas e gatilhos de replicação, outbox e cursor.
--
-- Identidade do nó: tabela no_local (uma linha), gravada pelo `migrate`
-- (NODE_ID, NODE_TIPO). Fica numa tabela, não em ALTER DATABASE SET, porque no
-- Postgres 13 só superusuário grava parâmetro customizado no banco.
-- Por sessão, o sync-agent define ao aplicar dados recebidos:
--   envase.sync_origem  local (padrão) | pai | filho | semente

-- UUID v7 (RFC 9562). O Postgres 13 não tem uuidv7() nativo (só a partir do 18).
create function uuid_generate_v7() returns uuid
language plpgsql volatile as $$
declare
  ts bytea := substring(int8send(floor(extract(epoch from clock_timestamp()) * 1000)::bigint) from 3);
  b bytea := uuid_send(gen_random_uuid());
begin
  b := overlay(b placing ts from 1 for 6);
  b := set_byte(b, 6, (get_byte(b, 6) & 15) | 112); -- versão 7; a variante já vem do gen_random_uuid
  return encode(b, 'hex')::uuid;
end
$$;

-- Não replica: cada nó tem a sua.
create table no_local (
  unico         boolean primary key default true check (unico),
  no_id         uuid not null,
  tipo          text not null check (tipo in ('estacao', 'unidade', 'global')),
  atualizado_em timestamptz not null default now()
);
comment on table no_local is 'Identidade deste nó (uma linha); gravada pelo migrate.';

create function envase_no_id() returns uuid
language plpgsql stable as $$
declare v uuid;
begin
  select no_id into v from no_local;
  if v is null then
    raise exception 'identidade do nó não configurada em no_local (rode o migrate com NODE_ID)';
  end if;
  return v;
end
$$;

create function envase_no_tipo() returns text
language plpgsql stable as $$
declare v text;
begin
  select tipo into v from no_local;
  if v is null then
    raise exception 'identidade do nó não configurada em no_local (rode o migrate com NODE_TIPO)';
  end if;
  return v;
end
$$;

create function envase_sync_origem() returns text
language sql stable as $$
  select coalesce(nullif(current_setting('envase.sync_origem', true), ''), 'local')
$$;

-- Colunas que toda tabela replicada tem (create table ... (like modelo_replicado including all, ...)).
create table modelo_replicado (
  id            uuid primary key default uuid_generate_v7(),
  origem_no_id  uuid not null default envase_no_id(),
  versao        bigint not null default 1,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  excluido_em   timestamptz
);
comment on table modelo_replicado is 'Modelo das colunas de replicação; não guarda dados.';

-- Para onde cada tabela replica. Um registro sobe ao pai e/ou desce aos filhos,
-- nunca volta para quem o enviou.
create table sync_entidade (
  entidade text primary key,
  sobe     boolean not null,
  desce    boolean not null
);

create table sync_outbox (
  seq               bigserial primary key,
  entidade          text not null references sync_entidade (entidade),
  registro_id       uuid not null,
  operacao          text not null check (operacao in ('INSERT', 'UPDATE')),
  versao            bigint not null,
  origem_no_id      uuid not null,
  recebido_de       text not null check (recebido_de in ('local', 'pai', 'filho')),
  sobe              boolean not null,
  desce             boolean not null,
  payload           jsonb not null,
  criado_em         timestamptz not null default now(),
  enviado_pai_em    timestamptz,
  enviado_filhos_em timestamptz
);
create index sync_outbox_pendente_pai on sync_outbox (seq) where sobe and enviado_pai_em is null;
create index sync_outbox_pendente_filhos on sync_outbox (seq) where desce and enviado_filhos_em is null;

-- Último seq aplicado de cada nó vizinho que envia para este.
create table sync_cursor (
  origem_no_id  uuid primary key,
  ultimo_seq    bigint not null,
  atualizado_em timestamptz not null default now()
);

-- Antes de gravar: versão e carimbos. Dado recebido (pai, filho, semente)
-- mantém os valores de origem; o upsert idempotente compara a versao.
create function envase_antes_gravar() returns trigger
language plpgsql as $$
begin
  if envase_sync_origem() <> 'local' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.versao := 1;
    new.origem_no_id := envase_no_id();
    new.criado_em := now();
    new.atualizado_em := now();
  else
    if new.id <> old.id then
      raise exception 'o id de % não pode mudar', tg_table_name;
    end if;
    new.versao := old.versao + 1;
    new.origem_no_id := old.origem_no_id;
    new.criado_em := old.criado_em;
    new.atualizado_em := now();
  end if;
  return new;
end
$$;

-- Depois de gravar: entra no outbox, na mesma transação.
create function envase_depois_gravar() returns trigger
language plpgsql as $$
declare
  regra sync_entidade%rowtype;
  origem text := envase_sync_origem();
  tipo text;
  v_sobe boolean;
  v_desce boolean;
begin
  if origem = 'semente' then
    return null;
  end if;
  tipo := envase_no_tipo();
  select * into regra from sync_entidade where entidade = tg_table_name;
  if not found then
    raise exception 'tabela % sem regra em sync_entidade', tg_table_name;
  end if;
  v_sobe := regra.sobe and origem <> 'pai' and tipo <> 'global';
  v_desce := regra.desce and origem <> 'filho' and tipo <> 'estacao';
  if v_sobe or v_desce then
    insert into sync_outbox (entidade, registro_id, operacao, versao, origem_no_id, recebido_de, sobe, desce, payload)
    values (tg_table_name, new.id, tg_op, new.versao, new.origem_no_id, origem, v_sobe, v_desce, to_jsonb(new));
  end if;
  return null;
end
$$;

-- Nenhuma camada apaga dados: a exclusão é lógica (excluido_em) e também replica.
create function envase_bloquear_delete() returns trigger
language plpgsql as $$
begin
  raise exception 'exclusão física não permitida em %: preencha excluido_em', tg_table_name;
end
$$;

-- Liga uma tabela à replicação: regra + três gatilhos.
create function envase_replicar(tabela text, sobe boolean, desce boolean) returns void
language plpgsql as $$
begin
  insert into sync_entidade (entidade, sobe, desce) values (tabela, sobe, desce);
  execute format('create trigger antes_gravar before insert or update on %I for each row execute function envase_antes_gravar()', tabela);
  execute format('create trigger depois_gravar after insert or update on %I for each row execute function envase_depois_gravar()', tabela);
  execute format('create trigger bloquear_delete before delete on %I for each row execute function envase_bloquear_delete()', tabela);
end
$$;
