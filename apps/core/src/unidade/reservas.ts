// Unidade: concede ou recusa a reserva de uma OP pedida por uma estação.
// Uma OP só envasa numa estação por vez (índice único reserva_op_aberta).
// A reserva gravada aqui desce para as estações pelo sync, e assim a estação
// pode continuar a OP mesmo sem a unidade.
import { mensagens, uuidv7, type Mensagem } from '@envase/shared';
import type pg from 'pg';

type Banco = Pick<pg.Pool, 'connect'>;
type Resposta = Mensagem<'opReservaResposta'>;

const resposta = (r: Omit<Resposta, 'ts' | 'msg_id'>): Resposta =>
  mensagens.opReservaResposta.parse({ ts: Date.now(), msg_id: uuidv7(), ...r });

export async function decidirReserva(
  db: Banco,
  unidadeId: string,
  pedido: unknown,
): Promise<Resposta> {
  const p = mensagens.opReservaPedido.safeParse(pedido);
  if (!p.success) return resposta({ concedida: false, motivo: 'pedido inválido' });
  const { ordem_producao_id: opId, estacao_id: estacaoId } = p.data;
  const c = await db.connect();
  try {
    await c.query('begin');
    const op = await c.query<{ codigo: string; data_conclusao: Date | null }>(
      `select codigo, data_conclusao from ordem_producao
        where id = $1 and unidade_id = $2 and excluido_em is null for update`,
      [opId, unidadeId],
    );
    const estacao = await c.query(
      `select 1 from estacao where id = $1 and unidade_id = $2 and ativa and excluido_em is null`,
      [estacaoId, unidadeId],
    );
    const programada = await c.query<{ nome: string }>(
      `select e.nome from programacao_op pg join estacao e on e.id = pg.estacao_id
        where pg.ordem_producao_id = $1 and pg.excluido_em is null and pg.estacao_id <> $2`,
      [opId, estacaoId],
    );
    let r: Resposta;
    if (!op.rows[0]) r = resposta({ concedida: false, motivo: 'OP desconhecida na unidade' });
    else if (!estacao.rowCount)
      r = resposta({ concedida: false, motivo: 'estação desconhecida ou inativa na unidade' });
    else if (op.rows[0].data_conclusao)
      r = resposta({ concedida: false, motivo: 'OP já concluída' });
    else if (programada.rows[0])
      r = resposta({
        concedida: false,
        motivo: `programada para a estação ${programada.rows[0].nome}`,
      });
    else {
      const aberta = await c.query<{ id: string; estacao_id: string; nome: string }>(
        `select r.id, r.estacao_id, e.nome from reserva_op r join estacao e on e.id = r.estacao_id
          where r.ordem_producao_id = $1 and r.fim is null and r.excluido_em is null`,
        [opId],
      );
      const atual = aberta.rows[0];
      if (!atual) {
        const nova = await c.query<{ id: string }>(
          `insert into reserva_op (ordem_producao_id, estacao_id) values ($1, $2) returning id`,
          [opId, estacaoId],
        );
        r = resposta({ concedida: true, reserva_id: nova.rows[0]!.id });
      } else if (atual.estacao_id === estacaoId) {
        r = resposta({ concedida: true, reserva_id: atual.id });
      } else {
        r = resposta({ concedida: false, motivo: `reservada na estação ${atual.nome}` });
      }
    }
    await c.query('commit');
    return r;
  } catch (e) {
    await c.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}
