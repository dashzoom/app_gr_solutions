// O CLP e a Central da estação vêm do cadastro (estação → CLP e posição na DB). O core os lê do
// banco local em ciclo e os publica retidos em clp/config: o conn-clp segue o cadastro, também
// quando o core para, e não grava em nenhuma Central se a estação não tiver CLP.
import type { ConexaoMqtt, Registro } from '@envase/conector';
import { mensagens, topicos, uuidv7, type EstacaoRef, type Mensagem } from '@envase/shared';
import type pg from 'pg';

export type ConfigClp = Mensagem<'clpConfig'>['clp'];

/** O CLP da estação no cadastro; null sem estação, sem CLP, sem Central ou com o CLP inativo. */
export async function lerConfigClp(
  db: Pick<pg.Pool, 'query'>,
  estacao: EstacaoRef,
): Promise<ConfigClp> {
  const r = await db.query<{ endereco: string; db: number; central: number }>(
    `select c.endereco, c.db_interface as db, e.posicao_central as central
       from estacao e
       join unidade u on u.id = e.unidade_id and u.excluido_em is null
       join clp c on c.id = e.clp_id and c.excluido_em is null and c.ativo
      where u.codigo = $1 and e.codigo = $2 and e.excluido_em is null
        and e.posicao_central is not null`,
    [estacao.unidade, estacao.estacao],
  );
  const l = r.rows[0];
  return l ? { endereco: l.endereco.trim(), db: l.db, central: l.central } : null;
}

/**
 * Publica a configuração do CLP ao mudar e de tempos em tempos (retida, para o conn-clp que
 * reinicia). Devolve a função que para o ciclo.
 */
export function publicarConfigClp(
  db: Pick<pg.Pool, 'query'>,
  mqtt: Pick<ConexaoMqtt, 'publicar'>,
  estacao: EstacaoRef,
  log: Registro,
  o: { intervaloMs?: number; repetirMs?: number } = {},
): () => void {
  const intervaloMs = o.intervaloMs ?? 5000;
  const repetirMs = o.repetirMs ?? 60_000;
  let ultima: string | null = null;
  let em = 0;
  const rodar = async () => {
    try {
      const clp = await lerConfigClp(db, estacao);
      const chave = JSON.stringify(clp);
      if (chave === ultima && Date.now() - em < repetirMs) return;
      const msg = mensagens.clpConfig.parse({ ts: Date.now(), msg_id: uuidv7(), clp });
      await mqtt.publicar(topicos.clpConfig(estacao), msg, { qos: 1, retain: true });
      if (chave !== ultima) {
        log.info(
          clp
            ? `CLP da estação no cadastro: ${clp.endereco} DB${clp.db} Central[${clp.central}]`
            : 'estação sem CLP e Central no cadastro: o conn-clp não grava no CLP',
        );
      }
      ultima = chave;
      em = Date.now();
    } catch (e) {
      log.erro(`configuração do CLP: ${(e as Error).message}`);
    }
  };
  void rodar();
  const t = setInterval(() => void rodar(), intervaloMs);
  return () => clearInterval(t);
}
