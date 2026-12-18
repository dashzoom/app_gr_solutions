-- Usuários e atribuições descem só para as estações onde valem, e uma IHM cuja estação ainda
-- não está no cadastro (código registrado sem estação) não recebe nenhum. O que passou nesse
-- tempo não voltava: a fila andava, e quando a estação era cadastrada depois os usuários
-- gravados antes não desciam mais (a IHM não reconhecia o crachá ou o PIN).
--
-- Agora, quando uma estação passa a ser conhecida (cadastrada, código trocado, reativada, ou
-- uma IHM registrada com o código dela), as atribuições que valem nela voltam ao fim do
-- outbox, só para descer. A descida manda, antes de cada atribuição, o usuário como está agora.

create function envase_reenviar_acessos(p_estacao uuid) returns integer
language plpgsql as $$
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

-- Estação cadastrada, com o código trocado ou reativada.
create function envase_estacao_conhecida() returns trigger
language plpgsql as $$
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

create trigger reenviar_acessos after insert or update on estacao
  for each row execute function envase_estacao_conhecida();

-- IHM registrada (ou com o código trocado) para uma estação que já existe.
create function envase_no_registrado() returns trigger
language plpgsql as $$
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

create trigger reenviar_acessos after insert or update on no_sistema
  for each row execute function envase_no_registrado();

-- Reparo (unidade e global): reenvia os acessos de todas as estações, uma vez.
do $$
begin
  if exists (select 1 from no_local where tipo <> 'estacao') then
    perform envase_reenviar_acessos(id) from estacao where excluido_em is null;
  end if;
end
$$;
