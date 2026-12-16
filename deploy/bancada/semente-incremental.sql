-- O que a carga de teste ganhou depois da primeira bancada (idempotente).
-- Gerado por deploy/bancada/gerar-semente.ts.
begin;
update usuario set login = '1001', senha_hash = 'scrypt$16384$8$1$CcTm+tw0AKljFNE3BvKEVw==$j6ps65vGg6Rg6N/Qpq+UkE1iAo/2EzP6Li1g6dU8YPM='
 where id = '0190a000-0000-7000-8000-000000000010' and login is null;
update usuario set login = '1004', senha_hash = 'scrypt$16384$8$1$CcTm+tw0AKljFNE3BvKEVw==$j6ps65vGg6Rg6N/Qpq+UkE1iAo/2EzP6Li1g6dU8YPM='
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
-- Produto de teste para a célula de carga da bancada (5 kg é muito para ela): embalagens
-- de 100 g e 1,500 kg, o produto na válvula 4 da acido e uma OP para cada embalagem.
insert into produto (id, unidade_id, codigo, descricao, tipo, peso_nominal) values
  ('0190a000-0000-7000-8000-000000000050', '0190a000-0000-7000-8000-000000000001', 'P-TESTE', 'Produto de teste (bancada)', 'produto', null),
  ('0190a000-0000-7000-8000-000000000051', '0190a000-0000-7000-8000-000000000001', 'E-100G', 'Frasco 100 g', 'embalagem', 0.100),
  ('0190a000-0000-7000-8000-000000000052', '0190a000-0000-7000-8000-000000000001', 'E-1500G', 'Frasco 1,5 kg', 'embalagem', 1.500),
  ('0190a000-0000-7000-8000-000000000053', '0190a000-0000-7000-8000-000000000001', 'P-TESTE-100G', 'Produto de teste 100 g', 'produto', null),
  ('0190a000-0000-7000-8000-000000000054', '0190a000-0000-7000-8000-000000000001', 'P-TESTE-1500G', 'Produto de teste 1,5 kg', 'produto', null)
  on conflict do nothing;
insert into valvula (id, clp_id, id_global, nome, estacao_id) values
  ('0190a000-0000-7000-8000-000000000057', '0190a000-0000-7000-8000-000000000002', 4, '101-Y-004',
   '0190a000-0000-7000-8000-000000000003')
  on conflict do nothing;
insert into valvula_produto (id, valvula_id, produto_id, inicio, fim) values
  ('0190a000-0000-7000-8000-000000000058', '0190a000-0000-7000-8000-000000000057',
   '0190a000-0000-7000-8000-000000000050', now(), null)
  on conflict do nothing;
insert into ordem_producao (id, unidade_id, codigo, produto_final_id, quantidade, status, lote_codigo, data_prevista) values
  ('0190a000-0000-7000-8000-000000000055', '0190a000-0000-7000-8000-000000000001', 'OP-T100',
   '0190a000-0000-7000-8000-000000000053', 10, 'liberada', 'L-TESTE-100', date_trunc('day', now())),
  ('0190a000-0000-7000-8000-000000000056', '0190a000-0000-7000-8000-000000000001', 'OP-T1500',
   '0190a000-0000-7000-8000-000000000054', 4, 'liberada', 'L-TESTE-1500', date_trunc('day', now()))
  on conflict do nothing;
insert into estrutura_ordem_producao (ordem_producao_id, produto_id, quantidade, produto_tipo) values
  ('0190a000-0000-7000-8000-000000000055', '0190a000-0000-7000-8000-000000000050', 1, 'produto'),
  ('0190a000-0000-7000-8000-000000000055', '0190a000-0000-7000-8000-000000000051', 10, 'embalagem'),
  ('0190a000-0000-7000-8000-000000000056', '0190a000-0000-7000-8000-000000000050', 6, 'produto'),
  ('0190a000-0000-7000-8000-000000000056', '0190a000-0000-7000-8000-000000000052', 4, 'embalagem')
  on conflict do nothing;
insert into estacao_embalagem (estacao_id, produto_id) values
  ('0190a000-0000-7000-8000-000000000003', '0190a000-0000-7000-8000-000000000051'),
  ('0190a000-0000-7000-8000-000000000003', '0190a000-0000-7000-8000-000000000052')
  on conflict do nothing;
commit;
