-- Qual estação é cada nó (F4: usuários e atribuições descem só para onde valem). O
-- instalador registra o nó na unidade ao cadastrar a estação no broker
-- (envase-estacao-mqtt); o código resolve a estação na hora da descida, mesmo que ela
-- seja cadastrada no gerenciamento depois.
alter table no_sistema add column estacao_codigo text;
