-- Modelo de dados (seção "Modelo de dados" do doc). Toda tabela replicada tem
-- as colunas de modelo_replicado. Códigos únicos só entre registros não excluídos.

-- ── Hierarquia ──────────────────────────────────────────────────────────────

create table unidade (
  like modelo_replicado including all,
  codigo text not null,
  nome   text not null,
  ativa  boolean not null default true
);
create unique index unidade_codigo on unidade (codigo) where excluido_em is null;

create table clp (
  like modelo_replicado including all,
  unidade_id   uuid not null references unidade (id),
  nome         text not null,
  modelo       text,
  endereco     text not null,
  protocolo    text not null default 's7' check (protocolo in ('s7')),
  db_interface integer not null default 3,
  posicoes     smallint not null default 16 check (posicoes between 1 and 16),
  ativo        boolean not null default true
);

create table estacao (
  like modelo_replicado including all,
  unidade_id      uuid not null references unidade (id),
  codigo          text not null,
  nome            text not null,
  tipo            text not null default 'completa' check (tipo in ('completa', 'pequena')),
  clp_id          uuid references clp (id),
  posicao_central smallint check (posicao_central between 1 and 16),
  ativa           boolean not null default true,
  check ((clp_id is null) = (posicao_central is null))
);
create unique index estacao_codigo on estacao (unidade_id, codigo) where excluido_em is null;
create unique index estacao_central on estacao (clp_id, posicao_central) where excluido_em is null;

-- Cada nó (estação, unidade ou global) e o seu pai.
create table no_sistema (
  like modelo_replicado including all,
  tipo            text not null check (tipo in ('estacao', 'unidade', 'global')),
  unidade_id      uuid references unidade (id),
  estacao_id      uuid references estacao (id),
  pai_id          uuid references no_sistema (id),
  versao_software text,
  ultimo_contato  timestamptz
);

-- ── ERP (Totvs, lido pela unidade) ──────────────────────────────────────────

create table produto (
  like modelo_replicado including all,
  unidade_id     uuid not null references unidade (id),
  codigo         text not null,
  descricao      text not null,
  tipo           text not null check (tipo in ('produto', 'embalagem', 'outro')),
  unidade_medida text,
  -- Peso nominal da embalagem, para converter peso em quantidade (fonte a confirmar no Totvs).
  peso_nominal   numeric(12, 3),
  ativo          boolean not null default true
);
create unique index produto_codigo on produto (unidade_id, codigo) where excluido_em is null;

create table ordem_producao (
  like modelo_replicado including all,
  unidade_id       uuid not null references unidade (id),
  codigo           text not null,
  lote_codigo      text,
  produto_final_id uuid not null references produto (id),
  quantidade       numeric(14, 3) not null,
  data_criacao     timestamptz,
  data_prevista    timestamptz,
  data_conclusao   timestamptz,
  -- Mapeado do status do Totvs (tabela a definir).
  status           text not null
);
create unique index ordem_producao_codigo on ordem_producao (unidade_id, codigo) where excluido_em is null;

create table estrutura_ordem_producao (
  like modelo_replicado including all,
  ordem_producao_id uuid not null references ordem_producao (id),
  produto_id        uuid not null references produto (id),
  quantidade        numeric(14, 3) not null,
  produto_tipo      text not null
);
create unique index estrutura_op_produto on estrutura_ordem_producao (ordem_producao_id, produto_id)
  where excluido_em is null;

-- ── Acesso ──────────────────────────────────────────────────────────────────

create table usuario (
  like modelo_replicado including all,
  codigo     text not null,           -- crachá
  nome       text not null,
  login      text,
  senha_hash text,                    -- argon2
  pin_hash   text,
  ativo      boolean not null default true
);
create unique index usuario_codigo on usuario (codigo) where excluido_em is null;
create unique index usuario_login on usuario (login) where excluido_em is null and login is not null;

create table papel (
  like modelo_replicado including all,
  nome      text not null,
  descricao text
);
create unique index papel_nome on papel (nome) where excluido_em is null;

create table permissao (
  like modelo_replicado including all,
  codigo    text not null,
  descricao text not null
);
create unique index permissao_codigo on permissao (codigo) where excluido_em is null;

create table papel_permissao (
  like modelo_replicado including all,
  papel_id     uuid not null references papel (id),
  permissao_id uuid not null references permissao (id)
);
create unique index papel_permissao_par on papel_permissao (papel_id, permissao_id) where excluido_em is null;

-- Usuário + papel + escopo. O escopo vale para baixo (unidade cobre as suas estações).
create table atribuicao (
  like modelo_replicado including all,
  usuario_id  uuid not null references usuario (id),
  papel_id    uuid not null references papel (id),
  escopo_tipo text not null check (escopo_tipo in ('global', 'unidade', 'estacao')),
  escopo_id   uuid,
  check ((escopo_tipo = 'global') = (escopo_id is null))
);

-- ── Equipamentos ────────────────────────────────────────────────────────────

create table valvula (
  like modelo_replicado including all,
  clp_id     uuid not null references clp (id),
  id_global  integer not null check (id_global >= 1),  -- número da válvula no CLP (ValvulaAtiva)
  nome       text not null,
  estacao_id uuid references estacao (id),
  ativa      boolean not null default true
);
create unique index valvula_id_global on valvula (clp_id, id_global) where excluido_em is null;

-- Histórico do produto em cada válvula: trocar fecha o registro atual e abre outro.
create table valvula_produto (
  like modelo_replicado including all,
  valvula_id uuid not null references valvula (id),
  produto_id uuid not null references produto (id),
  inicio     timestamptz not null default now(),
  fim        timestamptz,
  usuario_id uuid references usuario (id),
  check (fim is null or fim >= inicio)
);
create unique index valvula_produto_atual on valvula_produto (valvula_id) where fim is null and excluido_em is null;

create table equipamento_envase (
  like modelo_replicado including all,
  estacao_id   uuid not null references estacao (id),
  modelo       text not null default 'DA-300 Touch',
  porta_serial text not null,
  baud         integer not null default 19200,
  modbus_id    smallint not null default 1 check (modbus_id between 1 and 247),
  parametros   jsonb not null default '{}'
);
create unique index equipamento_envase_estacao on equipamento_envase (estacao_id) where excluido_em is null;

create table modelo_etiqueta (
  like modelo_replicado including all,
  unidade_id uuid references unidade (id),
  nome       text not null,
  layout     text not null,             -- com variáveis; a linguagem depende da impressora
  revisao    integer not null default 1
);

create table impressora (
  like modelo_replicado including all,
  estacao_id         uuid not null references estacao (id),
  modelo             text,
  conexao            jsonb not null,    -- {tipo: usb|tcp, ...}
  modelo_etiqueta_id uuid references modelo_etiqueta (id)
);

-- ── Operação ────────────────────────────────────────────────────────────────

-- Uma OP só envasa numa estação por vez; a unidade é a dona.
create table reserva_op (
  like modelo_replicado including all,
  ordem_producao_id uuid not null references ordem_producao (id),
  estacao_id        uuid not null references estacao (id),
  inicio            timestamptz not null default now(),
  fim               timestamptz,
  liberada_por      uuid references usuario (id)
);
create unique index reserva_op_aberta on reserva_op (ordem_producao_id) where fim is null and excluido_em is null;

create table producao (
  like modelo_replicado including all,
  estacao_id        uuid not null references estacao (id),
  ordem_producao_id uuid not null references ordem_producao (id),
  produto_id        uuid not null references produto (id),
  embalagem_id      uuid not null references produto (id),
  valvula_id        uuid not null references valvula (id),
  operador_id       uuid not null references usuario (id),
  peso_alvo         numeric(12, 3) not null,
  peso_frasco       numeric(12, 3),
  peso_envasado     numeric(12, 3),
  tempo_envase      numeric(8, 3),
  fora_tolerancia   text check (fora_tolerancia in ('alto', 'baixo')),
  status            text not null default 'em_andamento'
                    check (status in ('em_andamento', 'concluido', 'cancelado', 'falha')),
  inicio            timestamptz not null default now(),
  fim               timestamptz
);
create index producao_op on producao (ordem_producao_id);
create index producao_estacao_inicio on producao (estacao_id, inicio);

create table etiqueta (
  like modelo_replicado including all,
  producao_id        uuid not null references producao (id),
  modelo_etiqueta_id uuid references modelo_etiqueta (id),
  conteudo           text not null,
  impressa_em        timestamptz,
  reimpressoes       integer not null default 0
);

-- A confirmar: controle de palete no piloto.
create table palete (
  like modelo_replicado including all,
  ordem_producao_id     uuid not null references ordem_producao (id),
  estacao_id            uuid not null references estacao (id),
  quantidade_embalagens integer not null default 0,
  fechado_em            timestamptz
);

create table evento (
  like modelo_replicado including all,
  estacao_id uuid references estacao (id),
  tipo       text not null,             -- alarme, falha de comunicação, login...
  dados      jsonb not null default '{}',
  ts         timestamptz not null default now()
);
create index evento_estacao_ts on evento (estacao_id, ts);

-- ── Integração ──────────────────────────────────────────────────────────────

-- Peso convertido em quantidade de embalagens; o conn-erp grava nas tabelas do Totvs.
create table apontamento (
  like modelo_replicado including all,
  unidade_id            uuid not null references unidade (id),
  ordem_producao_id     uuid not null references ordem_producao (id),
  quantidade_embalagens integer not null,
  peso_total            numeric(14, 3) not null,
  gerado_em             timestamptz not null default now(),
  gravado_no_totvs_em   timestamptz
);
create index apontamento_pendente on apontamento (gerado_em) where gravado_no_totvs_em is null;

create table auditoria (
  like modelo_replicado including all,
  usuario_id  uuid references usuario (id),
  acao        text not null,
  entidade    text,
  registro_id uuid,
  escopo_tipo text,
  escopo_id   uuid,
  antes       jsonb,
  depois      jsonb,
  ts          timestamptz not null default now()
);

-- ── Replicação ──────────────────────────────────────────────────────────────
-- sobe: estação → unidade → global. desce: global → unidade → estações (filtrado
-- pelo escopo no sync-agent). O dado de dono da unidade vai para os dois lados.

select envase_replicar('unidade', true, true);
select envase_replicar('clp', true, true);
select envase_replicar('estacao', true, true);
select envase_replicar('no_sistema', true, false);
select envase_replicar('produto', true, true);
select envase_replicar('ordem_producao', true, true);
select envase_replicar('estrutura_ordem_producao', true, true);
select envase_replicar('usuario', true, true);
select envase_replicar('papel', true, true);
select envase_replicar('permissao', true, true);
select envase_replicar('papel_permissao', true, true);
select envase_replicar('atribuicao', true, true);
select envase_replicar('valvula', true, true);
select envase_replicar('valvula_produto', true, true);
select envase_replicar('equipamento_envase', true, true);
select envase_replicar('modelo_etiqueta', true, true);
select envase_replicar('impressora', true, true);
select envase_replicar('reserva_op', true, true);
select envase_replicar('producao', true, false);
select envase_replicar('etiqueta', true, false);
select envase_replicar('palete', true, false);
select envase_replicar('evento', true, false);
select envase_replicar('apontamento', true, false);
select envase_replicar('auditoria', true, false);
