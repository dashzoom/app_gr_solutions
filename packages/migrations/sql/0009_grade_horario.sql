-- Grade de horários da unidade (como na plataforma OEE Box): versões com vigência, cada uma com
-- os turnos (nome, início, fim, dias da semana). Mudar a grade é criar uma versão nova; as
-- anteriores ficam no histórico. A unidade é a dona: desce às estações.

create table grade_horario (
  like modelo_replicado including all,
  unidade_id      uuid not null references unidade (id),
  vigencia_inicio date not null,
  descricao       text
);
create unique index grade_horario_vigencia
  on grade_horario (unidade_id, vigencia_inicio) where excluido_em is null;
select envase_replicar('grade_horario', true, true);

-- Fim <= início: o turno termina no dia seguinte. dias: 0 = domingo ... 6 = sábado.
create table grade_turno (
  like modelo_replicado including all,
  grade_horario_id uuid not null references grade_horario (id),
  ordem            smallint not null default 0,
  nome             text not null,
  hora_inicio      time not null,
  hora_fim         time not null,
  dias             smallint[] not null check (dias <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]),
  cor              smallint check (cor between 0 and 5),  -- só visual (paleta da tela)
  check (hora_inicio <> hora_fim)
);
create index grade_turno_grade on grade_turno (grade_horario_id);
select envase_replicar('grade_turno', true, true);

-- Nome do turno da unidade num instante (no fuso da sessão), ou null fora de turno. A versão é a
-- vigente no dia em que o turno começou: um turno da noite de domingo segue a grade de domingo.
create function envase_turno(p_unidade uuid, p_ts timestamptz) returns text
language sql stable as $$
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

-- Permissão da grade, para os dois administradores (semente: fora do outbox, igual em todos).
set local envase.sync_origem = 'semente';
insert into permissao (id, origem_no_id, codigo, descricao) values
  (md5('envase:permissao:config.horario.editar')::uuid, '00000000-0000-7000-8000-000000000000',
   'config.horario.editar', 'Configurar a grade de horários e os turnos');
insert into papel_permissao (id, origem_no_id, papel_id, permissao_id)
select md5('envase:papel_permissao:' || p || ':config.horario.editar')::uuid,
       '00000000-0000-7000-8000-000000000000',
       md5('envase:papel:' || p)::uuid,
       md5('envase:permissao:config.horario.editar')::uuid
  from unnest(array['Administrador global', 'Administrador da unidade']) as p;
