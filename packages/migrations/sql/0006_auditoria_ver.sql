-- Consulta da auditoria no gerenciamento (F4). Semente, como as permissões da 0003: ids
-- determinísticos, iguais em todos os nós, fora do outbox.
set local envase.sync_origem = 'semente';

insert into permissao (id, origem_no_id, codigo, descricao)
values (md5('envase:permissao:auditoria.ver')::uuid, '00000000-0000-7000-8000-000000000000',
        'auditoria.ver', 'Consultar a auditoria');

insert into papel_permissao (id, origem_no_id, papel_id, permissao_id)
select md5('envase:papel_permissao:' || nome || ':auditoria.ver')::uuid,
       '00000000-0000-7000-8000-000000000000',
       md5('envase:papel:' || nome)::uuid,
       md5('envase:permissao:auditoria.ver')::uuid
from unnest(array['Administrador global', 'Administrador da unidade']) as nome;
