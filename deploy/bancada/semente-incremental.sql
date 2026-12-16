-- O que a carga de teste ganhou depois da primeira bancada (idempotente).
-- Gerado por deploy/bancada/gerar-semente.ts.
begin;
update usuario set login = '1001', senha_hash = 'scrypt$16384$8$1$n6mSzPZVdBLC6US+GB+bxw==$PpVH+KrdBpyucxvKOhBubeu+0+FmCk/Om/MjHDyKyTU='
 where id = '0190a000-0000-7000-8000-000000000010' and login is null;
update usuario set login = '1004', senha_hash = 'scrypt$16384$8$1$n6mSzPZVdBLC6US+GB+bxw==$PpVH+KrdBpyucxvKOhBubeu+0+FmCk/Om/MjHDyKyTU='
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
insert into ordem_producao (id, unidade_id, codigo, produto_final_id, quantidade, status, lote_codigo, data_prevista) values
  ('0190a000-0000-7000-8000-000000000032', '0190a000-0000-7000-8000-000000000001', 'OP3',
   '0190a000-0000-7000-8000-000000000022', 4, 'liberada', 'L-2612-03', date_trunc('day', now()))
  on conflict do nothing;
insert into estrutura_ordem_producao (ordem_producao_id, produto_id, quantidade, produto_tipo) values
  ('0190a000-0000-7000-8000-000000000032', '0190a000-0000-7000-8000-000000000020', 20, 'produto'),
  ('0190a000-0000-7000-8000-000000000032', '0190a000-0000-7000-8000-000000000021', 4, 'embalagem')
  on conflict do nothing;
update ordem_producao set lote_codigo = 'L-2612-01', data_prevista = date_trunc('day', now()) + interval '1 day'
 where id = '0190a000-0000-7000-8000-000000000030' and lote_codigo is null;
update ordem_producao set lote_codigo = 'L-2612-02', data_prevista = date_trunc('day', now()) + interval '2 days'
 where id = '0190a000-0000-7000-8000-000000000031' and lote_codigo is null;
insert into estacao_embalagem (estacao_id, produto_id) values
  ('0190a000-0000-7000-8000-000000000003', '0190a000-0000-7000-8000-000000000021'),
  ('0190a000-0000-7000-8000-000000000003', '0190a000-0000-7000-8000-000000000023')
  on conflict do nothing;
commit;
