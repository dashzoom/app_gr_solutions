-- O que a carga de teste ganhou depois da primeira bancada (idempotente).
-- Gerado por deploy/bancada/gerar-semente.ts.
begin;
update usuario set login = '1001', senha_hash = 'scrypt$16384$8$1$trWjXmDwBfJyaNbBfTwSlQ==$qKZ7I5gFY1LLKsUeuTFAOB4/z9Dqk01oC4lSVXB4kfY='
 where id = '0190a000-0000-7000-8000-000000000010' and login is null;
update usuario set login = '1004', senha_hash = 'scrypt$16384$8$1$trWjXmDwBfJyaNbBfTwSlQ==$qKZ7I5gFY1LLKsUeuTFAOB4/z9Dqk01oC4lSVXB4kfY='
 where id = '0190a000-0000-7000-8000-000000000013' and login is null;
insert into produto (id, unidade_id, codigo, descricao, tipo, peso_nominal) values
  ('0190a000-0000-7000-8000-000000000023', '0190a000-0000-7000-8000-000000000001', 'E-20L', 'Bombona 20 L', 'embalagem', 20.000),
  ('0190a000-0000-7000-8000-000000000024', '0190a000-0000-7000-8000-000000000001', 'P-FINAL20', 'Ácido 30% 20 L', 'produto', null)
  on conflict do nothing;
insert into ordem_producao (id, unidade_id, codigo, produto_final_id, quantidade, status) values
  ('0190a000-0000-7000-8000-000000000031', '0190a000-0000-7000-8000-000000000001', 'OP2',
   '0190a000-0000-7000-8000-000000000024', 20, 'liberada')
  on conflict do nothing;
insert into estrutura_ordem_producao (ordem_producao_id, produto_id, quantidade, produto_tipo) values
  ('0190a000-0000-7000-8000-000000000031', '0190a000-0000-7000-8000-000000000020', 400, 'produto'),
  ('0190a000-0000-7000-8000-000000000031', '0190a000-0000-7000-8000-000000000023', 20, 'embalagem')
  on conflict do nothing;
insert into estacao_embalagem (estacao_id, produto_id) values
  ('0190a000-0000-7000-8000-000000000003', '0190a000-0000-7000-8000-000000000021'),
  ('0190a000-0000-7000-8000-000000000003', '0190a000-0000-7000-8000-000000000023')
  on conflict do nothing;
commit;
