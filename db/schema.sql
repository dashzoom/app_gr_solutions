-- Estrutura do banco do envase (estação, unidade e global usam o mesmo schema).
-- GERADO por "npm run db:schema" a partir das migrations: não edite à mão.
-- Para mudar o banco, crie uma migration em packages/migrations/sql e gere de novo.
-- Migrations: 0001_fundacao.sql, 0002_modelo.sql, 0003_papeis_padrao.sql, 0004_parametros_consumo.sql, 0005_embalagem_estacao.sql, 0006_auditoria_ver.sql, 0007_no_estacao.sql, 0008_produtos.sql, 0009_grade_horario.sql, 0010_monitor_mqtt.sql, 0011_programacao_op.sql, 0012_op_cancelar.sql, 0013_sync_desce_do_filho.sql, 0014_sync_reenviar_acessos.sql, 0015_sync_pendente.sql

--
-- PostgreSQL database dump
--

--
-- Name: envase_antes_gravar(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.envase_antes_gravar() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

--
-- Name: envase_bloquear_delete(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.envase_bloquear_delete() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  raise exception 'exclusão física não permitida em %: preencha excluido_em', tg_table_name;
end
$$;

--
-- Name: envase_depois_gravar(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.envase_depois_gravar() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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
  v_desce := regra.desce and tipo <> 'estacao';
  if v_sobe or v_desce then
    insert into sync_outbox (entidade, registro_id, operacao, versao, origem_no_id, recebido_de, sobe, desce, payload)
    values (tg_table_name, new.id, tg_op, new.versao, new.origem_no_id, origem, v_sobe, v_desce, to_jsonb(new));
  end if;
  return null;
end
$$;

--
-- Name: envase_estacao_conhecida(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.envase_estacao_conhecida() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  if envase_sync_origem() = 'semente' or new.excluido_em is not null then
    return null;
  end if;
  if tg_op = 'INSERT'
     or new.codigo is distinct from old.codigo
     or new.unidade_id is distinct from old.unidade_id
     or old.excluido_em is not null then
    perform envase_reenviar_acessos(new.id);
  end if;
  return null;
end
$$;

--
-- Name: envase_no_id(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.envase_no_id() RETURNS uuid
    LANGUAGE plpgsql STABLE
    AS $$
declare v uuid;
begin
  select no_id into v from no_local;
  if v is null then
    raise exception 'identidade do nó não configurada em no_local (rode o migrate com NODE_ID)';
  end if;
  return v;
end
$$;

--
-- Name: envase_no_registrado(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.envase_no_registrado() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  if new.tipo <> 'estacao' or new.estacao_codigo is null or new.excluido_em is not null then
    return null;
  end if;
  if tg_op = 'INSERT' or new.estacao_codigo is distinct from old.estacao_codigo then
    perform envase_reenviar_acessos(e.id)
       from estacao e
      where e.unidade_id = new.unidade_id and e.codigo = new.estacao_codigo
        and e.excluido_em is null;
  end if;
  return null;
end
$$;

--
-- Name: envase_no_tipo(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.envase_no_tipo() RETURNS text
    LANGUAGE plpgsql STABLE
    AS $$
declare v text;
begin
  select tipo into v from no_local;
  if v is null then
    raise exception 'identidade do nó não configurada em no_local (rode o migrate com NODE_TIPO)';
  end if;
  return v;
end
$$;

--
-- Name: envase_reenviar_acessos(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.envase_reenviar_acessos(p_estacao uuid) RETURNS integer
    LANGUAGE plpgsql
    AS $$
declare n integer;
begin
  if envase_no_tipo() = 'estacao' then
    return 0;
  end if;
  insert into sync_outbox (entidade, registro_id, operacao, versao, origem_no_id, recebido_de, sobe, desce, payload)
  select 'atribuicao', a.id, 'UPDATE', a.versao, a.origem_no_id, 'local', false, true, to_jsonb(a)
    from atribuicao a
    join estacao e on e.id = p_estacao
   where a.excluido_em is null
     and (a.escopo_tipo = 'global'
          or (a.escopo_tipo = 'unidade' and a.escopo_id = e.unidade_id)
          or (a.escopo_tipo = 'estacao' and a.escopo_id = e.id))
   order by a.criado_em;
  get diagnostics n = row_count;
  return n;
end
$$;

--
-- Name: envase_replicar(text, boolean, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.envase_replicar(tabela text, sobe boolean, desce boolean) RETURNS void
    LANGUAGE plpgsql
    AS $$
begin
  insert into sync_entidade (entidade, sobe, desce) values (tabela, sobe, desce);
  execute format('create trigger antes_gravar before insert or update on %I for each row execute function envase_antes_gravar()', tabela);
  execute format('create trigger depois_gravar after insert or update on %I for each row execute function envase_depois_gravar()', tabela);
  execute format('create trigger bloquear_delete before delete on %I for each row execute function envase_bloquear_delete()', tabela);
end
$$;

--
-- Name: envase_sync_origem(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.envase_sync_origem() RETURNS text
    LANGUAGE sql STABLE
    AS $$
  select coalesce(nullif(current_setting('envase.sync_origem', true), ''), 'local')
$$;

--
-- Name: envase_turno(uuid, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.envase_turno(p_unidade uuid, p_ts timestamp with time zone) RETURNS text
    LANGUAGE sql STABLE
    AS $$
  with local as (
    select p_ts::timestamp as t
  ), candidatos as (
    -- o turno que começou hoje
    select t.nome, t.ordem, 0 as recuo
      from local l
      join grade_horario g on g.id = (
        select id from grade_horario
         where unidade_id = p_unidade and excluido_em is null and vigencia_inicio <= l.t::date
         order by vigencia_inicio desc limit 1)
      join grade_turno t on t.grade_horario_id = g.id and t.excluido_em is null
     where extract(dow from l.t)::smallint = any (t.dias)
       and l.t::time >= t.hora_inicio
       and (t.hora_fim <= t.hora_inicio or l.t::time < t.hora_fim)
    union all
    -- o turno que começou ontem e passa da meia-noite
    select t.nome, t.ordem, 1
      from local l
      join grade_horario g on g.id = (
        select id from grade_horario
         where unidade_id = p_unidade and excluido_em is null and vigencia_inicio <= (l.t - interval '1 day')::date
         order by vigencia_inicio desc limit 1)
      join grade_turno t on t.grade_horario_id = g.id and t.excluido_em is null
     where extract(dow from l.t - interval '1 day')::smallint = any (t.dias)
       and t.hora_fim <= t.hora_inicio
       and l.t::time < t.hora_fim
  )
  select nome from candidatos order by recuo, ordem limit 1
$$;

--
-- Name: uuid_generate_v7(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.uuid_generate_v7() RETURNS uuid
    LANGUAGE plpgsql
    AS $$
declare
  ts bytea := substring(int8send(floor(extract(epoch from clock_timestamp()) * 1000)::bigint) from 3);
  b bytea := uuid_send(gen_random_uuid());
begin
  b := overlay(b placing ts from 1 for 6);
  b := set_byte(b, 6, (get_byte(b, 6) & 15) | 112); -- versão 7; a variante já vem do gen_random_uuid
  return encode(b, 'hex')::uuid;
end
$$;

--
-- Name: apontamento; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.apontamento (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    unidade_id uuid NOT NULL,
    ordem_producao_id uuid NOT NULL,
    quantidade_embalagens integer NOT NULL,
    peso_total numeric(14,3) NOT NULL,
    gerado_em timestamp with time zone DEFAULT now() NOT NULL,
    gravado_no_totvs_em timestamp with time zone
);

--
-- Name: atribuicao; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.atribuicao (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    usuario_id uuid NOT NULL,
    papel_id uuid NOT NULL,
    escopo_tipo text NOT NULL,
    escopo_id uuid,
    CONSTRAINT atribuicao_check CHECK (((escopo_tipo = 'global'::text) = (escopo_id IS NULL))),
    CONSTRAINT atribuicao_escopo_tipo_check CHECK ((escopo_tipo = ANY (ARRAY['global'::text, 'unidade'::text, 'estacao'::text])))
);

--
-- Name: auditoria; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auditoria (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    usuario_id uuid,
    acao text NOT NULL,
    entidade text,
    registro_id uuid,
    escopo_tipo text,
    escopo_id uuid,
    antes jsonb,
    depois jsonb,
    ts timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: clp; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.clp (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    unidade_id uuid NOT NULL,
    nome text NOT NULL,
    modelo text,
    endereco text NOT NULL,
    protocolo text DEFAULT 's7'::text NOT NULL,
    db_interface integer DEFAULT 3 NOT NULL,
    posicoes smallint DEFAULT 16 NOT NULL,
    ativo boolean DEFAULT true NOT NULL,
    CONSTRAINT clp_posicoes_check CHECK (((posicoes >= 1) AND (posicoes <= 16))),
    CONSTRAINT clp_protocolo_check CHECK ((protocolo = 's7'::text))
);

--
-- Name: consumo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.consumo (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    producao_id uuid NOT NULL,
    produto_id uuid NOT NULL,
    quantidade numeric(14,3) NOT NULL,
    unidade_medida text NOT NULL
);

--
-- Name: equipamento_envase; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.equipamento_envase (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    estacao_id uuid NOT NULL,
    modelo text DEFAULT 'DA-300 Touch'::text NOT NULL,
    porta_serial text NOT NULL,
    baud integer DEFAULT 19200 NOT NULL,
    modbus_id smallint DEFAULT 1 NOT NULL,
    parametros jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT equipamento_envase_modbus_id_check CHECK (((modbus_id >= 1) AND (modbus_id <= 247)))
);

--
-- Name: estacao; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.estacao (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    unidade_id uuid NOT NULL,
    codigo text NOT NULL,
    nome text NOT NULL,
    tipo text DEFAULT 'completa'::text NOT NULL,
    clp_id uuid,
    posicao_central smallint,
    ativa boolean DEFAULT true NOT NULL,
    CONSTRAINT estacao_check CHECK (((clp_id IS NULL) = (posicao_central IS NULL))),
    CONSTRAINT estacao_posicao_central_check CHECK (((posicao_central >= 1) AND (posicao_central <= 16))),
    CONSTRAINT estacao_tipo_check CHECK ((tipo = ANY (ARRAY['completa'::text, 'pequena'::text])))
);

--
-- Name: estacao_embalagem; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.estacao_embalagem (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    estacao_id uuid NOT NULL,
    produto_id uuid NOT NULL
);

--
-- Name: estacao_produto; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.estacao_produto (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    estacao_id uuid NOT NULL,
    produto_id uuid NOT NULL
);

--
-- Name: estrutura_ordem_producao; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.estrutura_ordem_producao (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    ordem_producao_id uuid NOT NULL,
    produto_id uuid NOT NULL,
    quantidade numeric(14,3) NOT NULL,
    produto_tipo text NOT NULL
);

--
-- Name: etiqueta; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.etiqueta (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    producao_id uuid NOT NULL,
    modelo_etiqueta_id uuid,
    conteudo text NOT NULL,
    impressa_em timestamp with time zone,
    reimpressoes integer DEFAULT 0 NOT NULL
);

--
-- Name: evento; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.evento (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    estacao_id uuid,
    tipo text NOT NULL,
    dados jsonb DEFAULT '{}'::jsonb NOT NULL,
    ts timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: grade_horario; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.grade_horario (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    unidade_id uuid NOT NULL,
    vigencia_inicio date NOT NULL,
    descricao text
);

--
-- Name: grade_turno; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.grade_turno (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    grade_horario_id uuid NOT NULL,
    ordem smallint DEFAULT 0 NOT NULL,
    nome text NOT NULL,
    hora_inicio time without time zone NOT NULL,
    hora_fim time without time zone NOT NULL,
    dias smallint[] NOT NULL,
    cor smallint,
    CONSTRAINT grade_turno_check CHECK ((hora_inicio <> hora_fim)),
    CONSTRAINT grade_turno_cor_check CHECK (((cor >= 0) AND (cor <= 5))),
    CONSTRAINT grade_turno_dias_check CHECK ((dias <@ ARRAY[(0)::smallint, (1)::smallint, (2)::smallint, (3)::smallint, (4)::smallint, (5)::smallint, (6)::smallint]))
);

--
-- Name: impressora; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.impressora (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    estacao_id uuid NOT NULL,
    modelo text,
    conexao jsonb NOT NULL,
    modelo_etiqueta_id uuid
);

--
-- Name: modelo_etiqueta; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.modelo_etiqueta (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    unidade_id uuid,
    nome text NOT NULL,
    layout text NOT NULL,
    revisao integer DEFAULT 1 NOT NULL
);

--
-- Name: modelo_replicado; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.modelo_replicado (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone
);

--
-- Name: TABLE modelo_replicado; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.modelo_replicado IS 'Modelo das colunas de replicação; não guarda dados.';

--
-- Name: no_local; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.no_local (
    unico boolean DEFAULT true NOT NULL,
    no_id uuid NOT NULL,
    tipo text NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT no_local_tipo_check CHECK ((tipo = ANY (ARRAY['estacao'::text, 'unidade'::text, 'global'::text]))),
    CONSTRAINT no_local_unico_check CHECK (unico)
);

--
-- Name: TABLE no_local; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.no_local IS 'Identidade deste nó (uma linha); gravada pelo migrate.';

--
-- Name: no_sistema; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.no_sistema (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    tipo text NOT NULL,
    unidade_id uuid,
    estacao_id uuid,
    pai_id uuid,
    versao_software text,
    ultimo_contato timestamp with time zone,
    estacao_codigo text,
    CONSTRAINT no_sistema_tipo_check CHECK ((tipo = ANY (ARRAY['estacao'::text, 'unidade'::text, 'global'::text])))
);

--
-- Name: ordem_producao; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ordem_producao (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    unidade_id uuid NOT NULL,
    codigo text NOT NULL,
    lote_codigo text,
    produto_final_id uuid NOT NULL,
    quantidade numeric(14,3) NOT NULL,
    data_criacao timestamp with time zone,
    data_prevista timestamp with time zone,
    data_conclusao timestamp with time zone,
    status text NOT NULL,
    origem text DEFAULT 'erp'::text NOT NULL,
    CONSTRAINT ordem_producao_origem_check CHECK ((origem = ANY (ARRAY['erp'::text, 'manual'::text])))
);

--
-- Name: palete; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.palete (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    ordem_producao_id uuid NOT NULL,
    estacao_id uuid NOT NULL,
    quantidade_embalagens integer DEFAULT 0 NOT NULL,
    fechado_em timestamp with time zone
);

--
-- Name: papel; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.papel (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    nome text NOT NULL,
    descricao text
);

--
-- Name: papel_permissao; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.papel_permissao (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    papel_id uuid NOT NULL,
    permissao_id uuid NOT NULL
);

--
-- Name: parametro; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.parametro (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    unidade_id uuid NOT NULL,
    estacao_id uuid,
    chave text NOT NULL,
    valor jsonb NOT NULL
);

--
-- Name: permissao; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.permissao (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    codigo text NOT NULL,
    descricao text NOT NULL
);

--
-- Name: producao; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.producao (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    estacao_id uuid NOT NULL,
    ordem_producao_id uuid,
    produto_id uuid NOT NULL,
    embalagem_id uuid NOT NULL,
    valvula_id uuid NOT NULL,
    operador_id uuid NOT NULL,
    peso_alvo numeric(12,3) NOT NULL,
    peso_frasco numeric(12,3),
    peso_envasado numeric(12,3),
    tempo_envase numeric(8,3),
    fora_tolerancia text,
    status text DEFAULT 'em_andamento'::text NOT NULL,
    inicio timestamp with time zone DEFAULT now() NOT NULL,
    fim timestamp with time zone,
    op_codigo text NOT NULL,
    op_manual boolean DEFAULT false NOT NULL,
    CONSTRAINT producao_fora_tolerancia_check CHECK ((fora_tolerancia = ANY (ARRAY['alto'::text, 'baixo'::text]))),
    CONSTRAINT producao_op CHECK ((op_manual OR (ordem_producao_id IS NOT NULL))),
    CONSTRAINT producao_status_check CHECK ((status = ANY (ARRAY['em_andamento'::text, 'concluido'::text, 'cancelado'::text, 'falha'::text])))
);

--
-- Name: produto; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.produto (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    unidade_id uuid NOT NULL,
    codigo text NOT NULL,
    descricao text NOT NULL,
    tipo text NOT NULL,
    unidade_medida text,
    peso_nominal numeric(12,3),
    ativo boolean DEFAULT true NOT NULL,
    origem text DEFAULT 'manual'::text NOT NULL,
    CONSTRAINT produto_origem_check CHECK ((origem = ANY (ARRAY['erp'::text, 'manual'::text]))),
    CONSTRAINT produto_tipo_check CHECK ((tipo = ANY (ARRAY['granel'::text, 'acabado'::text, 'embalagem'::text, 'outro'::text])))
);

--
-- Name: COLUMN produto.tipo; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produto.tipo IS 'granel (na válvula), acabado (produto final da OP), embalagem ou outro';

--
-- Name: COLUMN produto.peso_nominal; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produto.peso_nominal IS 'kg: a capacidade da embalagem ou o peso do acabado por unidade';

--
-- Name: COLUMN produto.origem; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produto.origem IS 'erp: lido do Totvs pelo conn-erp (que pode sobrescrever); manual: do gerenciamento';

--
-- Name: produto_estrutura; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.produto_estrutura (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    produto_id uuid NOT NULL,
    componente_id uuid NOT NULL,
    quantidade numeric(14,3) NOT NULL,
    CONSTRAINT produto_estrutura_check CHECK ((produto_id <> componente_id)),
    CONSTRAINT produto_estrutura_quantidade_check CHECK ((quantidade > (0)::numeric))
);

--
-- Name: programacao_op; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.programacao_op (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    ordem_producao_id uuid NOT NULL,
    estacao_id uuid,
    posicao integer DEFAULT 0 NOT NULL,
    inicio_previsto timestamp with time zone,
    observacao text
);

--
-- Name: reserva_op; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reserva_op (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    ordem_producao_id uuid NOT NULL,
    estacao_id uuid NOT NULL,
    inicio timestamp with time zone DEFAULT now() NOT NULL,
    fim timestamp with time zone,
    liberada_por uuid
);

--
-- Name: schema_migracao; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schema_migracao (
    nome text NOT NULL,
    checksum text NOT NULL,
    aplicada_em timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: sync_cursor; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sync_cursor (
    origem_no_id uuid NOT NULL,
    ultimo_seq bigint NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: sync_entidade; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sync_entidade (
    entidade text NOT NULL,
    sobe boolean NOT NULL,
    desce boolean NOT NULL
);

--
-- Name: sync_outbox; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sync_outbox (
    seq bigint NOT NULL,
    entidade text NOT NULL,
    registro_id uuid NOT NULL,
    operacao text NOT NULL,
    versao bigint NOT NULL,
    origem_no_id uuid NOT NULL,
    recebido_de text NOT NULL,
    sobe boolean NOT NULL,
    desce boolean NOT NULL,
    payload jsonb NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    enviado_pai_em timestamp with time zone,
    enviado_filhos_em timestamp with time zone,
    CONSTRAINT sync_outbox_operacao_check CHECK ((operacao = ANY (ARRAY['INSERT'::text, 'UPDATE'::text]))),
    CONSTRAINT sync_outbox_recebido_de_check CHECK ((recebido_de = ANY (ARRAY['local'::text, 'pai'::text, 'filho'::text])))
);

--
-- Name: sync_outbox_seq_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.sync_outbox_seq_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: sync_outbox_seq_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.sync_outbox_seq_seq OWNED BY public.sync_outbox.seq;

--
-- Name: sync_pendente; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sync_pendente (
    origem_no_id uuid NOT NULL,
    entidade text NOT NULL,
    registro_id uuid NOT NULL,
    versao bigint NOT NULL,
    seq bigint NOT NULL,
    item jsonb NOT NULL,
    erro text NOT NULL,
    tentativas integer DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: unidade; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.unidade (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    codigo text NOT NULL,
    nome text NOT NULL,
    ativa boolean DEFAULT true NOT NULL
);

--
-- Name: usuario; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.usuario (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    codigo text NOT NULL,
    nome text NOT NULL,
    login text,
    senha_hash text,
    pin_hash text,
    ativo boolean DEFAULT true NOT NULL
);

--
-- Name: COLUMN usuario.login; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.usuario.login IS 'PIN de identificação na tela da estação (e login nas telas web)';

--
-- Name: COLUMN usuario.senha_hash; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.usuario.senha_hash IS 'scrypt$N$r$p$sal$hash (packages/shared/src/senha.ts)';

--
-- Name: valvula; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.valvula (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    clp_id uuid NOT NULL,
    id_global integer NOT NULL,
    nome text NOT NULL,
    estacao_id uuid,
    ativa boolean DEFAULT true NOT NULL,
    CONSTRAINT valvula_id_global_check CHECK ((id_global >= 1))
);

--
-- Name: valvula_produto; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.valvula_produto (
    id uuid DEFAULT public.uuid_generate_v7() NOT NULL,
    origem_no_id uuid DEFAULT public.envase_no_id() NOT NULL,
    versao bigint DEFAULT 1 NOT NULL,
    criado_em timestamp with time zone DEFAULT now() NOT NULL,
    atualizado_em timestamp with time zone DEFAULT now() NOT NULL,
    excluido_em timestamp with time zone,
    valvula_id uuid NOT NULL,
    produto_id uuid NOT NULL,
    inicio timestamp with time zone DEFAULT now() NOT NULL,
    fim timestamp with time zone,
    usuario_id uuid,
    CONSTRAINT valvula_produto_check CHECK (((fim IS NULL) OR (fim >= inicio)))
);

--
-- Name: sync_outbox seq; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sync_outbox ALTER COLUMN seq SET DEFAULT nextval('public.sync_outbox_seq_seq'::regclass);

--
-- Name: apontamento apontamento_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.apontamento
    ADD CONSTRAINT apontamento_pkey PRIMARY KEY (id);

--
-- Name: atribuicao atribuicao_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.atribuicao
    ADD CONSTRAINT atribuicao_pkey PRIMARY KEY (id);

--
-- Name: auditoria auditoria_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auditoria
    ADD CONSTRAINT auditoria_pkey PRIMARY KEY (id);

--
-- Name: clp clp_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clp
    ADD CONSTRAINT clp_pkey PRIMARY KEY (id);

--
-- Name: consumo consumo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.consumo
    ADD CONSTRAINT consumo_pkey PRIMARY KEY (id);

--
-- Name: equipamento_envase equipamento_envase_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.equipamento_envase
    ADD CONSTRAINT equipamento_envase_pkey PRIMARY KEY (id);

--
-- Name: estacao_embalagem estacao_embalagem_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.estacao_embalagem
    ADD CONSTRAINT estacao_embalagem_pkey PRIMARY KEY (id);

--
-- Name: estacao estacao_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.estacao
    ADD CONSTRAINT estacao_pkey PRIMARY KEY (id);

--
-- Name: estacao_produto estacao_produto_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.estacao_produto
    ADD CONSTRAINT estacao_produto_pkey PRIMARY KEY (id);

--
-- Name: estrutura_ordem_producao estrutura_ordem_producao_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.estrutura_ordem_producao
    ADD CONSTRAINT estrutura_ordem_producao_pkey PRIMARY KEY (id);

--
-- Name: etiqueta etiqueta_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.etiqueta
    ADD CONSTRAINT etiqueta_pkey PRIMARY KEY (id);

--
-- Name: evento evento_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.evento
    ADD CONSTRAINT evento_pkey PRIMARY KEY (id);

--
-- Name: grade_horario grade_horario_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grade_horario
    ADD CONSTRAINT grade_horario_pkey PRIMARY KEY (id);

--
-- Name: grade_turno grade_turno_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grade_turno
    ADD CONSTRAINT grade_turno_pkey PRIMARY KEY (id);

--
-- Name: impressora impressora_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.impressora
    ADD CONSTRAINT impressora_pkey PRIMARY KEY (id);

--
-- Name: modelo_etiqueta modelo_etiqueta_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modelo_etiqueta
    ADD CONSTRAINT modelo_etiqueta_pkey PRIMARY KEY (id);

--
-- Name: modelo_replicado modelo_replicado_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modelo_replicado
    ADD CONSTRAINT modelo_replicado_pkey PRIMARY KEY (id);

--
-- Name: no_local no_local_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.no_local
    ADD CONSTRAINT no_local_pkey PRIMARY KEY (unico);

--
-- Name: no_sistema no_sistema_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.no_sistema
    ADD CONSTRAINT no_sistema_pkey PRIMARY KEY (id);

--
-- Name: ordem_producao ordem_producao_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ordem_producao
    ADD CONSTRAINT ordem_producao_pkey PRIMARY KEY (id);

--
-- Name: palete palete_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.palete
    ADD CONSTRAINT palete_pkey PRIMARY KEY (id);

--
-- Name: papel_permissao papel_permissao_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.papel_permissao
    ADD CONSTRAINT papel_permissao_pkey PRIMARY KEY (id);

--
-- Name: papel papel_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.papel
    ADD CONSTRAINT papel_pkey PRIMARY KEY (id);

--
-- Name: parametro parametro_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.parametro
    ADD CONSTRAINT parametro_pkey PRIMARY KEY (id);

--
-- Name: permissao permissao_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.permissao
    ADD CONSTRAINT permissao_pkey PRIMARY KEY (id);

--
-- Name: producao producao_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.producao
    ADD CONSTRAINT producao_pkey PRIMARY KEY (id);

--
-- Name: produto_estrutura produto_estrutura_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.produto_estrutura
    ADD CONSTRAINT produto_estrutura_pkey PRIMARY KEY (id);

--
-- Name: produto produto_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.produto
    ADD CONSTRAINT produto_pkey PRIMARY KEY (id);

--
-- Name: programacao_op programacao_op_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.programacao_op
    ADD CONSTRAINT programacao_op_pkey PRIMARY KEY (id);

--
-- Name: reserva_op reserva_op_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reserva_op
    ADD CONSTRAINT reserva_op_pkey PRIMARY KEY (id);

--
-- Name: schema_migracao schema_migracao_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schema_migracao
    ADD CONSTRAINT schema_migracao_pkey PRIMARY KEY (nome);

--
-- Name: sync_cursor sync_cursor_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sync_cursor
    ADD CONSTRAINT sync_cursor_pkey PRIMARY KEY (origem_no_id);

--
-- Name: sync_entidade sync_entidade_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sync_entidade
    ADD CONSTRAINT sync_entidade_pkey PRIMARY KEY (entidade);

--
-- Name: sync_outbox sync_outbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sync_outbox
    ADD CONSTRAINT sync_outbox_pkey PRIMARY KEY (seq);

--
-- Name: sync_pendente sync_pendente_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sync_pendente
    ADD CONSTRAINT sync_pendente_pkey PRIMARY KEY (origem_no_id, entidade, registro_id);

--
-- Name: unidade unidade_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unidade
    ADD CONSTRAINT unidade_pkey PRIMARY KEY (id);

--
-- Name: usuario usuario_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usuario
    ADD CONSTRAINT usuario_pkey PRIMARY KEY (id);

--
-- Name: valvula valvula_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.valvula
    ADD CONSTRAINT valvula_pkey PRIMARY KEY (id);

--
-- Name: valvula_produto valvula_produto_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.valvula_produto
    ADD CONSTRAINT valvula_produto_pkey PRIMARY KEY (id);

--
-- Name: apontamento_pendente; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX apontamento_pendente ON public.apontamento USING btree (gerado_em) WHERE (gravado_no_totvs_em IS NULL);

--
-- Name: consumo_producao; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX consumo_producao ON public.consumo USING btree (producao_id);

--
-- Name: equipamento_envase_estacao; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX equipamento_envase_estacao ON public.equipamento_envase USING btree (estacao_id) WHERE (excluido_em IS NULL);

--
-- Name: estacao_central; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX estacao_central ON public.estacao USING btree (clp_id, posicao_central) WHERE (excluido_em IS NULL);

--
-- Name: estacao_codigo; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX estacao_codigo ON public.estacao USING btree (unidade_id, codigo) WHERE (excluido_em IS NULL);

--
-- Name: estacao_embalagem_unica; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX estacao_embalagem_unica ON public.estacao_embalagem USING btree (estacao_id, produto_id) WHERE (excluido_em IS NULL);

--
-- Name: estacao_produto_unico; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX estacao_produto_unico ON public.estacao_produto USING btree (estacao_id, produto_id) WHERE (excluido_em IS NULL);

--
-- Name: estrutura_op_produto; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX estrutura_op_produto ON public.estrutura_ordem_producao USING btree (ordem_producao_id, produto_id) WHERE (excluido_em IS NULL);

--
-- Name: evento_estacao_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX evento_estacao_ts ON public.evento USING btree (estacao_id, ts);

--
-- Name: grade_horario_vigencia; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX grade_horario_vigencia ON public.grade_horario USING btree (unidade_id, vigencia_inicio) WHERE (excluido_em IS NULL);

--
-- Name: grade_turno_grade; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX grade_turno_grade ON public.grade_turno USING btree (grade_horario_id);

--
-- Name: ordem_producao_codigo; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ordem_producao_codigo ON public.ordem_producao USING btree (unidade_id, codigo) WHERE (excluido_em IS NULL);

--
-- Name: papel_nome; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX papel_nome ON public.papel USING btree (nome) WHERE (excluido_em IS NULL);

--
-- Name: papel_permissao_par; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX papel_permissao_par ON public.papel_permissao USING btree (papel_id, permissao_id) WHERE (excluido_em IS NULL);

--
-- Name: parametro_chave; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX parametro_chave ON public.parametro USING btree (unidade_id, COALESCE(estacao_id, '00000000-0000-0000-0000-000000000000'::uuid), chave) WHERE (excluido_em IS NULL);

--
-- Name: permissao_codigo; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX permissao_codigo ON public.permissao USING btree (codigo) WHERE (excluido_em IS NULL);

--
-- Name: producao_estacao_inicio; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX producao_estacao_inicio ON public.producao USING btree (estacao_id, inicio);

--
-- Name: producao_op; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX producao_op ON public.producao USING btree (ordem_producao_id);

--
-- Name: produto_codigo; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX produto_codigo ON public.produto USING btree (unidade_id, codigo) WHERE (excluido_em IS NULL);

--
-- Name: produto_estrutura_par; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX produto_estrutura_par ON public.produto_estrutura USING btree (produto_id, componente_id) WHERE (excluido_em IS NULL);

--
-- Name: programacao_op_fila; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX programacao_op_fila ON public.programacao_op USING btree (estacao_id, posicao) WHERE (excluido_em IS NULL);

--
-- Name: programacao_op_ordem; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX programacao_op_ordem ON public.programacao_op USING btree (ordem_producao_id) WHERE (excluido_em IS NULL);

--
-- Name: reserva_op_aberta; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX reserva_op_aberta ON public.reserva_op USING btree (ordem_producao_id) WHERE ((fim IS NULL) AND (excluido_em IS NULL));

--
-- Name: sync_outbox_pendente_filhos; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sync_outbox_pendente_filhos ON public.sync_outbox USING btree (seq) WHERE (desce AND (enviado_filhos_em IS NULL));

--
-- Name: sync_outbox_pendente_pai; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sync_outbox_pendente_pai ON public.sync_outbox USING btree (seq) WHERE (sobe AND (enviado_pai_em IS NULL));

--
-- Name: unidade_codigo; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX unidade_codigo ON public.unidade USING btree (codigo) WHERE (excluido_em IS NULL);

--
-- Name: usuario_codigo; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX usuario_codigo ON public.usuario USING btree (codigo) WHERE (excluido_em IS NULL);

--
-- Name: usuario_login; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX usuario_login ON public.usuario USING btree (login) WHERE ((excluido_em IS NULL) AND (login IS NOT NULL));

--
-- Name: valvula_id_global; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX valvula_id_global ON public.valvula USING btree (clp_id, id_global) WHERE (excluido_em IS NULL);

--
-- Name: valvula_produto_atual; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX valvula_produto_atual ON public.valvula_produto USING btree (valvula_id) WHERE ((fim IS NULL) AND (excluido_em IS NULL));

--
-- Name: apontamento antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.apontamento FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: atribuicao antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.atribuicao FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: auditoria antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.auditoria FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: clp antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.clp FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: consumo antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.consumo FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: equipamento_envase antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.equipamento_envase FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: estacao antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.estacao FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: estacao_embalagem antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.estacao_embalagem FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: estacao_produto antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.estacao_produto FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: estrutura_ordem_producao antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.estrutura_ordem_producao FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: etiqueta antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.etiqueta FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: evento antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.evento FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: grade_horario antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.grade_horario FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: grade_turno antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.grade_turno FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: impressora antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.impressora FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: modelo_etiqueta antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.modelo_etiqueta FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: no_sistema antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.no_sistema FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: ordem_producao antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.ordem_producao FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: palete antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.palete FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: papel antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.papel FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: papel_permissao antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.papel_permissao FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: parametro antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.parametro FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: permissao antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.permissao FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: producao antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.producao FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: produto antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.produto FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: produto_estrutura antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.produto_estrutura FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: programacao_op antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.programacao_op FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: reserva_op antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.reserva_op FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: unidade antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.unidade FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: usuario antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.usuario FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: valvula antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.valvula FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: valvula_produto antes_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER antes_gravar BEFORE INSERT OR UPDATE ON public.valvula_produto FOR EACH ROW EXECUTE FUNCTION public.envase_antes_gravar();

--
-- Name: apontamento bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.apontamento FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: atribuicao bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.atribuicao FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: auditoria bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.auditoria FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: clp bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.clp FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: consumo bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.consumo FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: equipamento_envase bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.equipamento_envase FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: estacao bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.estacao FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: estacao_embalagem bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.estacao_embalagem FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: estacao_produto bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.estacao_produto FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: estrutura_ordem_producao bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.estrutura_ordem_producao FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: etiqueta bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.etiqueta FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: evento bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.evento FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: grade_horario bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.grade_horario FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: grade_turno bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.grade_turno FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: impressora bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.impressora FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: modelo_etiqueta bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.modelo_etiqueta FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: no_sistema bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.no_sistema FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: ordem_producao bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.ordem_producao FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: palete bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.palete FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: papel bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.papel FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: papel_permissao bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.papel_permissao FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: parametro bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.parametro FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: permissao bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.permissao FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: producao bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.producao FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: produto bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.produto FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: produto_estrutura bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.produto_estrutura FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: programacao_op bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.programacao_op FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: reserva_op bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.reserva_op FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: unidade bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.unidade FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: usuario bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.usuario FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: valvula bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.valvula FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: valvula_produto bloquear_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bloquear_delete BEFORE DELETE ON public.valvula_produto FOR EACH ROW EXECUTE FUNCTION public.envase_bloquear_delete();

--
-- Name: apontamento depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.apontamento FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: atribuicao depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.atribuicao FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: auditoria depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.auditoria FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: clp depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.clp FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: consumo depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.consumo FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: equipamento_envase depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.equipamento_envase FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: estacao depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.estacao FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: estacao_embalagem depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.estacao_embalagem FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: estacao_produto depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.estacao_produto FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: estrutura_ordem_producao depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.estrutura_ordem_producao FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: etiqueta depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.etiqueta FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: evento depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.evento FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: grade_horario depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.grade_horario FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: grade_turno depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.grade_turno FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: impressora depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.impressora FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: modelo_etiqueta depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.modelo_etiqueta FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: no_sistema depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.no_sistema FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: ordem_producao depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.ordem_producao FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: palete depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.palete FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: papel depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.papel FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: papel_permissao depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.papel_permissao FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: parametro depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.parametro FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: permissao depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.permissao FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: producao depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.producao FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: produto depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.produto FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: produto_estrutura depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.produto_estrutura FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: programacao_op depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.programacao_op FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: reserva_op depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.reserva_op FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: unidade depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.unidade FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: usuario depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.usuario FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: valvula depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.valvula FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: valvula_produto depois_gravar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER depois_gravar AFTER INSERT OR UPDATE ON public.valvula_produto FOR EACH ROW EXECUTE FUNCTION public.envase_depois_gravar();

--
-- Name: estacao reenviar_acessos; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER reenviar_acessos AFTER INSERT OR UPDATE ON public.estacao FOR EACH ROW EXECUTE FUNCTION public.envase_estacao_conhecida();

--
-- Name: no_sistema reenviar_acessos; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER reenviar_acessos AFTER INSERT OR UPDATE ON public.no_sistema FOR EACH ROW EXECUTE FUNCTION public.envase_no_registrado();

--
-- Name: apontamento apontamento_ordem_producao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.apontamento
    ADD CONSTRAINT apontamento_ordem_producao_id_fkey FOREIGN KEY (ordem_producao_id) REFERENCES public.ordem_producao(id);

--
-- Name: apontamento apontamento_unidade_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.apontamento
    ADD CONSTRAINT apontamento_unidade_id_fkey FOREIGN KEY (unidade_id) REFERENCES public.unidade(id);

--
-- Name: atribuicao atribuicao_papel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.atribuicao
    ADD CONSTRAINT atribuicao_papel_id_fkey FOREIGN KEY (papel_id) REFERENCES public.papel(id);

--
-- Name: atribuicao atribuicao_usuario_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.atribuicao
    ADD CONSTRAINT atribuicao_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES public.usuario(id);

--
-- Name: auditoria auditoria_usuario_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auditoria
    ADD CONSTRAINT auditoria_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES public.usuario(id);

--
-- Name: clp clp_unidade_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clp
    ADD CONSTRAINT clp_unidade_id_fkey FOREIGN KEY (unidade_id) REFERENCES public.unidade(id);

--
-- Name: consumo consumo_producao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.consumo
    ADD CONSTRAINT consumo_producao_id_fkey FOREIGN KEY (producao_id) REFERENCES public.producao(id);

--
-- Name: consumo consumo_produto_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.consumo
    ADD CONSTRAINT consumo_produto_id_fkey FOREIGN KEY (produto_id) REFERENCES public.produto(id);

--
-- Name: equipamento_envase equipamento_envase_estacao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.equipamento_envase
    ADD CONSTRAINT equipamento_envase_estacao_id_fkey FOREIGN KEY (estacao_id) REFERENCES public.estacao(id);

--
-- Name: estacao estacao_clp_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.estacao
    ADD CONSTRAINT estacao_clp_id_fkey FOREIGN KEY (clp_id) REFERENCES public.clp(id);

--
-- Name: estacao_embalagem estacao_embalagem_estacao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.estacao_embalagem
    ADD CONSTRAINT estacao_embalagem_estacao_id_fkey FOREIGN KEY (estacao_id) REFERENCES public.estacao(id);

--
-- Name: estacao_embalagem estacao_embalagem_produto_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.estacao_embalagem
    ADD CONSTRAINT estacao_embalagem_produto_id_fkey FOREIGN KEY (produto_id) REFERENCES public.produto(id);

--
-- Name: estacao_produto estacao_produto_estacao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.estacao_produto
    ADD CONSTRAINT estacao_produto_estacao_id_fkey FOREIGN KEY (estacao_id) REFERENCES public.estacao(id);

--
-- Name: estacao_produto estacao_produto_produto_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.estacao_produto
    ADD CONSTRAINT estacao_produto_produto_id_fkey FOREIGN KEY (produto_id) REFERENCES public.produto(id);

--
-- Name: estacao estacao_unidade_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.estacao
    ADD CONSTRAINT estacao_unidade_id_fkey FOREIGN KEY (unidade_id) REFERENCES public.unidade(id);

--
-- Name: estrutura_ordem_producao estrutura_ordem_producao_ordem_producao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.estrutura_ordem_producao
    ADD CONSTRAINT estrutura_ordem_producao_ordem_producao_id_fkey FOREIGN KEY (ordem_producao_id) REFERENCES public.ordem_producao(id);

--
-- Name: estrutura_ordem_producao estrutura_ordem_producao_produto_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.estrutura_ordem_producao
    ADD CONSTRAINT estrutura_ordem_producao_produto_id_fkey FOREIGN KEY (produto_id) REFERENCES public.produto(id);

--
-- Name: etiqueta etiqueta_modelo_etiqueta_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.etiqueta
    ADD CONSTRAINT etiqueta_modelo_etiqueta_id_fkey FOREIGN KEY (modelo_etiqueta_id) REFERENCES public.modelo_etiqueta(id);

--
-- Name: etiqueta etiqueta_producao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.etiqueta
    ADD CONSTRAINT etiqueta_producao_id_fkey FOREIGN KEY (producao_id) REFERENCES public.producao(id);

--
-- Name: evento evento_estacao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.evento
    ADD CONSTRAINT evento_estacao_id_fkey FOREIGN KEY (estacao_id) REFERENCES public.estacao(id);

--
-- Name: grade_horario grade_horario_unidade_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grade_horario
    ADD CONSTRAINT grade_horario_unidade_id_fkey FOREIGN KEY (unidade_id) REFERENCES public.unidade(id);

--
-- Name: grade_turno grade_turno_grade_horario_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grade_turno
    ADD CONSTRAINT grade_turno_grade_horario_id_fkey FOREIGN KEY (grade_horario_id) REFERENCES public.grade_horario(id);

--
-- Name: impressora impressora_estacao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.impressora
    ADD CONSTRAINT impressora_estacao_id_fkey FOREIGN KEY (estacao_id) REFERENCES public.estacao(id);

--
-- Name: impressora impressora_modelo_etiqueta_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.impressora
    ADD CONSTRAINT impressora_modelo_etiqueta_id_fkey FOREIGN KEY (modelo_etiqueta_id) REFERENCES public.modelo_etiqueta(id);

--
-- Name: modelo_etiqueta modelo_etiqueta_unidade_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.modelo_etiqueta
    ADD CONSTRAINT modelo_etiqueta_unidade_id_fkey FOREIGN KEY (unidade_id) REFERENCES public.unidade(id);

--
-- Name: no_sistema no_sistema_estacao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.no_sistema
    ADD CONSTRAINT no_sistema_estacao_id_fkey FOREIGN KEY (estacao_id) REFERENCES public.estacao(id);

--
-- Name: no_sistema no_sistema_pai_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.no_sistema
    ADD CONSTRAINT no_sistema_pai_id_fkey FOREIGN KEY (pai_id) REFERENCES public.no_sistema(id);

--
-- Name: no_sistema no_sistema_unidade_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.no_sistema
    ADD CONSTRAINT no_sistema_unidade_id_fkey FOREIGN KEY (unidade_id) REFERENCES public.unidade(id);

--
-- Name: ordem_producao ordem_producao_produto_final_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ordem_producao
    ADD CONSTRAINT ordem_producao_produto_final_id_fkey FOREIGN KEY (produto_final_id) REFERENCES public.produto(id);

--
-- Name: ordem_producao ordem_producao_unidade_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ordem_producao
    ADD CONSTRAINT ordem_producao_unidade_id_fkey FOREIGN KEY (unidade_id) REFERENCES public.unidade(id);

--
-- Name: palete palete_estacao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.palete
    ADD CONSTRAINT palete_estacao_id_fkey FOREIGN KEY (estacao_id) REFERENCES public.estacao(id);

--
-- Name: palete palete_ordem_producao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.palete
    ADD CONSTRAINT palete_ordem_producao_id_fkey FOREIGN KEY (ordem_producao_id) REFERENCES public.ordem_producao(id);

--
-- Name: papel_permissao papel_permissao_papel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.papel_permissao
    ADD CONSTRAINT papel_permissao_papel_id_fkey FOREIGN KEY (papel_id) REFERENCES public.papel(id);

--
-- Name: papel_permissao papel_permissao_permissao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.papel_permissao
    ADD CONSTRAINT papel_permissao_permissao_id_fkey FOREIGN KEY (permissao_id) REFERENCES public.permissao(id);

--
-- Name: parametro parametro_estacao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.parametro
    ADD CONSTRAINT parametro_estacao_id_fkey FOREIGN KEY (estacao_id) REFERENCES public.estacao(id);

--
-- Name: parametro parametro_unidade_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.parametro
    ADD CONSTRAINT parametro_unidade_id_fkey FOREIGN KEY (unidade_id) REFERENCES public.unidade(id);

--
-- Name: producao producao_embalagem_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.producao
    ADD CONSTRAINT producao_embalagem_id_fkey FOREIGN KEY (embalagem_id) REFERENCES public.produto(id);

--
-- Name: producao producao_estacao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.producao
    ADD CONSTRAINT producao_estacao_id_fkey FOREIGN KEY (estacao_id) REFERENCES public.estacao(id);

--
-- Name: producao producao_operador_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.producao
    ADD CONSTRAINT producao_operador_id_fkey FOREIGN KEY (operador_id) REFERENCES public.usuario(id);

--
-- Name: producao producao_ordem_producao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.producao
    ADD CONSTRAINT producao_ordem_producao_id_fkey FOREIGN KEY (ordem_producao_id) REFERENCES public.ordem_producao(id);

--
-- Name: producao producao_produto_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.producao
    ADD CONSTRAINT producao_produto_id_fkey FOREIGN KEY (produto_id) REFERENCES public.produto(id);

--
-- Name: producao producao_valvula_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.producao
    ADD CONSTRAINT producao_valvula_id_fkey FOREIGN KEY (valvula_id) REFERENCES public.valvula(id);

--
-- Name: produto_estrutura produto_estrutura_componente_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.produto_estrutura
    ADD CONSTRAINT produto_estrutura_componente_id_fkey FOREIGN KEY (componente_id) REFERENCES public.produto(id);

--
-- Name: produto_estrutura produto_estrutura_produto_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.produto_estrutura
    ADD CONSTRAINT produto_estrutura_produto_id_fkey FOREIGN KEY (produto_id) REFERENCES public.produto(id);

--
-- Name: produto produto_unidade_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.produto
    ADD CONSTRAINT produto_unidade_id_fkey FOREIGN KEY (unidade_id) REFERENCES public.unidade(id);

--
-- Name: programacao_op programacao_op_estacao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.programacao_op
    ADD CONSTRAINT programacao_op_estacao_id_fkey FOREIGN KEY (estacao_id) REFERENCES public.estacao(id);

--
-- Name: programacao_op programacao_op_ordem_producao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.programacao_op
    ADD CONSTRAINT programacao_op_ordem_producao_id_fkey FOREIGN KEY (ordem_producao_id) REFERENCES public.ordem_producao(id);

--
-- Name: reserva_op reserva_op_estacao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reserva_op
    ADD CONSTRAINT reserva_op_estacao_id_fkey FOREIGN KEY (estacao_id) REFERENCES public.estacao(id);

--
-- Name: reserva_op reserva_op_liberada_por_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reserva_op
    ADD CONSTRAINT reserva_op_liberada_por_fkey FOREIGN KEY (liberada_por) REFERENCES public.usuario(id);

--
-- Name: reserva_op reserva_op_ordem_producao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reserva_op
    ADD CONSTRAINT reserva_op_ordem_producao_id_fkey FOREIGN KEY (ordem_producao_id) REFERENCES public.ordem_producao(id);

--
-- Name: sync_outbox sync_outbox_entidade_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sync_outbox
    ADD CONSTRAINT sync_outbox_entidade_fkey FOREIGN KEY (entidade) REFERENCES public.sync_entidade(entidade);

--
-- Name: valvula valvula_clp_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.valvula
    ADD CONSTRAINT valvula_clp_id_fkey FOREIGN KEY (clp_id) REFERENCES public.clp(id);

--
-- Name: valvula valvula_estacao_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.valvula
    ADD CONSTRAINT valvula_estacao_id_fkey FOREIGN KEY (estacao_id) REFERENCES public.estacao(id);

--
-- Name: valvula_produto valvula_produto_produto_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.valvula_produto
    ADD CONSTRAINT valvula_produto_produto_id_fkey FOREIGN KEY (produto_id) REFERENCES public.produto(id);

--
-- Name: valvula_produto valvula_produto_usuario_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.valvula_produto
    ADD CONSTRAINT valvula_produto_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES public.usuario(id);

--
-- Name: valvula_produto valvula_produto_valvula_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.valvula_produto
    ADD CONSTRAINT valvula_produto_valvula_id_fkey FOREIGN KEY (valvula_id) REFERENCES public.valvula(id);

--
-- PostgreSQL database dump complete
--
