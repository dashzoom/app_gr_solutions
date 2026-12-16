import { hashSenha } from '@envase/shared';
import type pg from 'pg';

// Carga de teste: unidade u1 com as estações acido (Central 1) e alcalinos (Central 2),
// operadores (Ana e Duda também com PIN e senha 1234), OP1 (ácido em bombona de 5 kg),
// OP2 (ácido em bombona de 20 kg), OP3 (20 kg em 4 bombonas de 5 kg, para ver a OP completar),
// válvulas 3 e 9, embalagens da acido e reserva da OP1.
// Usada pelos testes de banco e pelo teste de ponta a ponta (scripts/e2e).

const papel = (nome: string) => `md5('envase:papel:${nome}')::uuid`;

/** Carga mínima de uma unidade com duas estações, como chegaria pelo sync. */
export async function semear(c: Pick<pg.Client, 'query'>): Promise<void> {
  const senha = await hashSenha('1234');
  await c.query(`
    insert into unidade (id, codigo, nome) values ('0190a000-0000-7000-8000-000000000001', 'u1', 'Unidade 1');
    insert into clp (id, unidade_id, nome, endereco)
      values ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8000-000000000001', 'CLP', '192.168.11.10');
    insert into estacao (id, unidade_id, codigo, nome, clp_id, posicao_central) values
      ('0190a000-0000-7000-8000-000000000003', '0190a000-0000-7000-8000-000000000001', 'acido', 'Ácido',
       '0190a000-0000-7000-8000-000000000002', 1),
      ('0190a000-0000-7000-8000-000000000004', '0190a000-0000-7000-8000-000000000001', 'alcalinos', 'Alcalinos',
       '0190a000-0000-7000-8000-000000000002', 2);

    insert into usuario (id, codigo, nome, login, senha_hash) values
      ('0190a000-0000-7000-8000-000000000010', 'C100', 'Ana', '1001', '${senha}'),   -- operadora da estação
      ('0190a000-0000-7000-8000-000000000011', 'C200', 'Bia', null, null),          -- operadora de outra estação
      ('0190a000-0000-7000-8000-000000000012', 'C300', 'Caio', null, null),         -- supervisor da unidade (sem envase.operar)
      ('0190a000-0000-7000-8000-000000000013', 'C400', 'Duda', '1004', '${senha}'); -- operadora da unidade toda
    insert into atribuicao (usuario_id, papel_id, escopo_tipo, escopo_id) values
      ('0190a000-0000-7000-8000-000000000010', ${papel('Operador')}, 'estacao', '0190a000-0000-7000-8000-000000000003'),
      ('0190a000-0000-7000-8000-000000000011', ${papel('Operador')}, 'estacao', '0190a000-0000-7000-8000-000000000004'),
      ('0190a000-0000-7000-8000-000000000012', ${papel('Supervisor')}, 'unidade', '0190a000-0000-7000-8000-000000000001'),
      ('0190a000-0000-7000-8000-000000000013', ${papel('Operador')}, 'unidade', '0190a000-0000-7000-8000-000000000001');

    insert into produto (id, unidade_id, codigo, descricao, tipo, peso_nominal) values
      ('0190a000-0000-7000-8000-000000000020', '0190a000-0000-7000-8000-000000000001', 'P-ACIDO', 'Ácido 30%', 'produto', null),
      ('0190a000-0000-7000-8000-000000000021', '0190a000-0000-7000-8000-000000000001', 'E-5L', 'Bombona 5 L', 'embalagem', 5.000),
      ('0190a000-0000-7000-8000-000000000022', '0190a000-0000-7000-8000-000000000001', 'P-FINAL', 'Ácido 30% 5 L', 'produto', null),
      ('0190a000-0000-7000-8000-000000000023', '0190a000-0000-7000-8000-000000000001', 'E-20L', 'Bombona 20 L', 'embalagem', 20.000),
      ('0190a000-0000-7000-8000-000000000024', '0190a000-0000-7000-8000-000000000001', 'P-FINAL20', 'Ácido 30% 20 L', 'produto', null);
    insert into ordem_producao (id, unidade_id, codigo, produto_final_id, quantidade, status, lote_codigo, data_prevista) values
      ('0190a000-0000-7000-8000-000000000030', '0190a000-0000-7000-8000-000000000001', 'OP1',
       '0190a000-0000-7000-8000-000000000022', 100, 'liberada', 'L-2612-01', date_trunc('day', now()) + interval '1 day'),
      ('0190a000-0000-7000-8000-000000000031', '0190a000-0000-7000-8000-000000000001', 'OP2',
       '0190a000-0000-7000-8000-000000000024', 20, 'liberada', 'L-2612-02', date_trunc('day', now()) + interval '2 days'),
      ('0190a000-0000-7000-8000-000000000032', '0190a000-0000-7000-8000-000000000001', 'OP3',
       '0190a000-0000-7000-8000-000000000022', 4, 'liberada', 'L-2612-03', date_trunc('day', now()));
    insert into estrutura_ordem_producao (ordem_producao_id, produto_id, quantidade, produto_tipo) values
      ('0190a000-0000-7000-8000-000000000030', '0190a000-0000-7000-8000-000000000020', 500, 'produto'),
      ('0190a000-0000-7000-8000-000000000030', '0190a000-0000-7000-8000-000000000021', 100, 'embalagem'),
      ('0190a000-0000-7000-8000-000000000031', '0190a000-0000-7000-8000-000000000020', 400, 'produto'),
      ('0190a000-0000-7000-8000-000000000031', '0190a000-0000-7000-8000-000000000023', 20, 'embalagem'),
      ('0190a000-0000-7000-8000-000000000032', '0190a000-0000-7000-8000-000000000020', 20, 'produto'),
      ('0190a000-0000-7000-8000-000000000032', '0190a000-0000-7000-8000-000000000021', 4, 'embalagem');
    insert into estacao_embalagem (estacao_id, produto_id) values
      ('0190a000-0000-7000-8000-000000000003', '0190a000-0000-7000-8000-000000000021'),
      ('0190a000-0000-7000-8000-000000000003', '0190a000-0000-7000-8000-000000000023');

    insert into valvula (id, clp_id, id_global, nome, estacao_id) values
      ('0190a000-0000-7000-8000-000000000040', '0190a000-0000-7000-8000-000000000002', 3, '101-Y-003',
       '0190a000-0000-7000-8000-000000000003'),
      ('0190a000-0000-7000-8000-000000000041', '0190a000-0000-7000-8000-000000000002', 9, '101-Y-009',
       '0190a000-0000-7000-8000-000000000004');
    -- O ácido esteve na válvula 3 e saiu; hoje está na 3 de novo e também na 9 (outra estação).
    insert into valvula_produto (valvula_id, produto_id, inicio, fim) values
      ('0190a000-0000-7000-8000-000000000040', '0190a000-0000-7000-8000-000000000020', now() - interval '2 days', now() - interval '1 day'),
      ('0190a000-0000-7000-8000-000000000040', '0190a000-0000-7000-8000-000000000020', now() - interval '1 hour', null),
      ('0190a000-0000-7000-8000-000000000041', '0190a000-0000-7000-8000-000000000020', now() - interval '1 hour', null);

    insert into equipamento_envase (estacao_id, porta_serial, parametros)
      values ('0190a000-0000-7000-8000-000000000003', '/dev/ttyS5', '{"valor_frasco": 0.05}');
    insert into reserva_op (ordem_producao_id, estacao_id)
      values ('0190a000-0000-7000-8000-000000000030', '0190a000-0000-7000-8000-000000000003');
  `);
}
