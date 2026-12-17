-- Monitor MQTT da gestão: ver as mensagens do broker da unidade, ligar o espelho do tráfego local
-- de uma estação e o estado dos conectores. Só a permissão: as mensagens ficam em memória.
set local envase.sync_origem = 'semente';
insert into permissao (id, origem_no_id, codigo, descricao) values
  (md5('envase:permissao:monitor.ver')::uuid, '00000000-0000-7000-8000-000000000000',
   'monitor.ver', 'Acompanhar as mensagens MQTT e os conectores');
insert into papel_permissao (id, origem_no_id, papel_id, permissao_id)
select md5('envase:papel_permissao:' || p || ':monitor.ver')::uuid,
       '00000000-0000-7000-8000-000000000000',
       md5('envase:papel:' || p)::uuid,
       md5('envase:permissao:monitor.ver')::uuid
  from unnest(array['Administrador global', 'Administrador da unidade']) as p;
