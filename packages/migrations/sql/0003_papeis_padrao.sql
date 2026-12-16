-- Papéis e permissões padrão (proposta; seção "Usuários, papéis e permissões").
-- Entram como semente: ids determinísticos, iguais em todos os nós, fora do outbox.
set local envase.sync_origem = 'semente';

create temporary table _perm (codigo text, descricao text) on commit drop;
insert into _perm values
  ('envase.operar',           'Envasar na estação'),
  ('envase.cancelar',         'Cancelar um envase'),
  ('etiqueta.reimprimir',     'Reimprimir etiqueta'),
  ('bloqueio.liberar',        'Liberar bloqueios da estação'),
  ('op.reserva.liberar',      'Liberar a reserva de uma OP'),
  ('producao.ver',            'Acompanhar a produção'),
  ('relatorio.ver',           'Consultar relatórios'),
  ('config.estacao.editar',   'Configurar estações'),
  ('config.valvula.editar',   'Configurar válvulas e produto por válvula'),
  ('config.clp.editar',       'Configurar o CLP'),
  ('config.impressora.editar','Configurar impressoras e etiquetas'),
  ('usuario.gerenciar',       'Cadastrar usuários e atribuições'),
  ('unidade.gerenciar',       'Criar unidades e administradores de unidade');

create temporary table _papel (nome text, descricao text, permissoes text[]) on commit drop;
insert into _papel values
  ('Administrador global', 'Tudo, incluindo criar unidades e administradores de unidade',
    (select array_agg(codigo) from _perm)),
  ('Administrador da unidade', 'Configurar estações, válvulas, CLP, impressoras e usuários da unidade',
    (select array_agg(codigo) from _perm where codigo <> 'unidade.gerenciar')),
  ('Supervisor', 'Acompanhar a produção, reimprimir etiqueta, cancelar envase, liberar bloqueios',
    array['producao.ver', 'relatorio.ver', 'etiqueta.reimprimir', 'envase.cancelar',
          'bloqueio.liberar', 'op.reserva.liberar']),
  ('Operador', 'Entrar com crachá e envasar', array['envase.operar']),
  ('Visualizador', 'Consultar telas e relatórios, sem alterar nada', array['producao.ver', 'relatorio.ver']);

-- origem_no_id da semente: o "nó sistema", igual em todos.
insert into permissao (id, origem_no_id, codigo, descricao)
select md5('envase:permissao:' || codigo)::uuid, '00000000-0000-7000-8000-000000000000', codigo, descricao
from _perm;

insert into papel (id, origem_no_id, nome, descricao)
select md5('envase:papel:' || nome)::uuid, '00000000-0000-7000-8000-000000000000', nome, descricao
from _papel;

insert into papel_permissao (id, origem_no_id, papel_id, permissao_id)
select md5('envase:papel_permissao:' || p.nome || ':' || perm)::uuid,
       '00000000-0000-7000-8000-000000000000',
       md5('envase:papel:' || p.nome)::uuid,
       md5('envase:permissao:' || perm)::uuid
from _papel p, unnest(p.permissoes) as perm;
