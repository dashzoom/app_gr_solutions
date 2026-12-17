-- Cancelar a OP na estação (OP lida ou escolhida errada), com o parâmetro
-- op.cancelar_exige_supervisor. Semente, como as permissões da 0003: ids determinísticos,
-- iguais em todos os nós, fora do outbox.
set local envase.sync_origem = 'semente';

insert into permissao (id, origem_no_id, codigo, descricao)
values (md5('envase:permissao:op.cancelar')::uuid, '00000000-0000-7000-8000-000000000000',
        'op.cancelar', 'Cancelar a OP na estação (lida ou escolhida errada)');

insert into papel_permissao (id, origem_no_id, papel_id, permissao_id)
select md5('envase:papel_permissao:' || nome || ':op.cancelar')::uuid,
       '00000000-0000-7000-8000-000000000000',
       md5('envase:papel:' || nome)::uuid,
       md5('envase:permissao:op.cancelar')::uuid
from unnest(array['Administrador global', 'Administrador da unidade', 'Supervisor']) as nome
where exists (select 1 from papel where id = md5('envase:papel:' || nome)::uuid);
