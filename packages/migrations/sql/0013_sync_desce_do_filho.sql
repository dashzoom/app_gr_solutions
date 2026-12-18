-- O que a unidade recebe de uma estação também desce para as outras estações.
--
-- Até aqui, o outbox só marcava para descer o que era gravado no próprio nó ou vinha do pai
-- (origem <> 'filho'). Mas a estação também muda cadastros que descem: Cancelar OP e Concluir
-- OP fecham a reserva_op, e Concluir OP grava a conclusão na ordem_producao. Essas mudanças
-- subiam para a unidade e paravam nela: as outras estações continuavam com a reserva aberta, e
-- quando a unidade abria outra reserva da mesma OP a descida delas parava em reserva_op_aberta.
--
-- A estação que mandou a mudança também a recebe de volta: a versão é a mesma que ela já tem,
-- e o upsert (só versão mais nova) a ignora.
create or replace function envase_depois_gravar() returns trigger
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
  v_desce := regra.desce and tipo <> 'estacao';
  if v_sobe or v_desce then
    insert into sync_outbox (entidade, registro_id, operacao, versao, origem_no_id, recebido_de, sobe, desce, payload)
    values (tg_table_name, new.id, tg_op, new.versao, new.origem_no_id, origem, v_sobe, v_desce, to_jsonb(new));
  end if;
  return null;
end
$$;

-- Reparo (unidade e global): os registros cuja última mudança veio de uma estação e não
-- desceu voltam ao fim do outbox, só para descer. A descida manda a linha como está agora.
do $$
begin
  if exists (select 1 from no_local where tipo <> 'estacao') then
    insert into sync_outbox (entidade, registro_id, operacao, versao, origem_no_id, recebido_de, sobe, desce, payload)
    select o.entidade, o.registro_id, 'UPDATE', o.versao, o.origem_no_id, 'filho', false, true, o.payload
      from (select distinct on (entidade, registro_id) *
              from sync_outbox order by entidade, registro_id, seq desc) o
      join sync_entidade e on e.entidade = o.entidade
     where e.desce and o.recebido_de = 'filho' and not o.desce
     order by o.seq;
  end if;
end
$$;
