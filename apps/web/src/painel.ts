// O que a tela da estação mostra, montado a partir do estado do core e do status dos
// conectores. Toda a regra de apresentação fica aqui (testável); o navegador só desenha.
import type { Conector, Mensagem } from '@envase/shared';

export type EstadoCore = Mensagem<'coreEstado'>['estado'];
export type Status = Mensagem<'status'>;
export type Nivel = 'ok' | 'info' | 'aviso' | 'erro' | 'off';
export type TipoLeitura = 'operador' | 'op' | 'produto' | 'embalagem';

export interface InfoEstacao {
  codigo: string;
  nome: string;
  unidade: string;
}

export interface Hoje {
  envases: number;
  kg: number;
}

export interface Entrada {
  versao: string;
  estacao: InfoEstacao;
  /** null enquanto o core não publicou o estado. */
  estado: EstadoCore | null;
  status: Partial<Record<Conector, Status>>;
  hoje: Hoje | null;
  digitacao: readonly string[];
}

export interface Equipamento {
  chave: Conector;
  nome: string;
  nivel: Nivel;
  detalhe: string;
}

export interface Leitura {
  tipo: TipoLeitura;
  titulo: string;
  icone: string;
  /** ok: lido e valendo; confirmar: veio da OP e falta ler; escolher: o operador escolhe na lista. */
  situacao: 'ok' | 'confirmar' | 'escolher' | 'aguardando' | 'vazio';
  codigo: string | null;
  descricao: string | null;
  extra: string | null;
  /** É a próxima leitura esperada. */
  proxima: boolean;
  /** Toque abre o teclado (digitar) ou a lista (escolher). */
  toque: 'digitar' | 'escolher' | null;
}

export type Acao =
  'liberar' | 'encerrar_op' | 'sair' | 'op_manual_confirmar' | 'op_manual_descartar';

export interface Painel {
  versao: string;
  estacao: InfoEstacao;
  /** false: o core não está publicando; a tela mostra o aviso por cima de tudo. */
  coreOnline: boolean;
  equipamentos: Equipamento[];
  fase: { texto: string; nivel: Nivel; icone: string };
  leituras: Leitura[];
  opcoesProduto: { codigo: string; descricao: string; valvula: string }[];
  /** OP fora da integração esperando o operador decidir. */
  opPendente: string | null;
  peso: { balanca: string | null; setpoint: string | null; frasco: string | null };
  ultimo: { texto: string; nivel: Nivel; id: string } | null;
  nestaOp: string | null;
  hoje: { envases: string; kg: string } | null;
  principal: {
    acao: Acao;
    texto: string;
    estilo: 'primario' | 'perigo';
    confirmar: string | null;
  } | null;
  sair: boolean;
  mensagem: { texto: string; nivel: Nivel } | null;
  bloqueios: string[];
}

const kg3 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const kg1 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const formatarKg = (v: number | null | undefined): string | null =>
  v === null || v === undefined ? null : `${kg3.format(v)} kg`;

const envases = (n: number) => `${n} ${n === 1 ? 'envase' : 'envases'}`;

const EQUIPAMENTOS: { chave: Conector; nome: string }[] = [
  { chave: 'balanca', nome: 'DA-300' },
  { chave: 'clp', nome: 'CLP' },
  { chave: 'leitor', nome: 'Leitor' },
  { chave: 'impressora', nome: 'Impressora' },
];

function equipamento(chave: Conector, nome: string, s: Status | undefined): Equipamento {
  if (!s) return { chave, nome, nivel: 'off', detalhe: 'sem sinal' };
  if (s.estado === 'offline') return { chave, nome, nivel: 'erro', detalhe: 'parado' };
  if (s.equipamento === 'sem_resposta') {
    return { chave, nome, nivel: 'erro', detalhe: 'sem resposta' };
  }
  return { chave, nome, nivel: 'ok', detalhe: 'ok' };
}

const LEITURAS: { tipo: TipoLeitura; titulo: string; icone: string; dica: string }[] = [
  { tipo: 'operador', titulo: 'Operador', icone: 'badge', dica: 'o crachá' },
  { tipo: 'op', titulo: 'Ordem de produção', icone: 'assignment', dica: 'a OP' },
  { tipo: 'produto', titulo: 'Produto', icone: 'science', dica: 'o produto' },
  { tipo: 'embalagem', titulo: 'Embalagem', icone: 'inventory_2', dica: 'a embalagem' },
];

export function montarPainel(e: Entrada): Painel {
  const est = e.estado;
  const coreOnline = !!est && e.status.core?.estado !== 'offline';
  const item = {
    operador: est?.operador ?? null,
    op: est?.op ?? null,
    produto: est?.produto ?? null,
    embalagem: est?.embalagem ?? null,
  };
  const confirmado: Record<TipoLeitura, boolean> = {
    operador: !!item.operador,
    op: !!item.op,
    produto: !!item.produto && !!est?.produto_confirmado,
    embalagem: !!item.embalagem && !!est?.embalagem_confirmada,
  };
  const opcoes = est?.opcoes_produto ?? [];
  const proxima = est?.op_pendente ? undefined : LEITURAS.find((l) => !confirmado[l.tipo]);

  const leituras: Leitura[] = LEITURAS.map((l) => {
    const v = item[l.tipo];
    const escolher = l.tipo === 'produto' && opcoes.length > 0 && !confirmado.produto;
    const situacao: Leitura['situacao'] = confirmado[l.tipo]
      ? 'ok'
      : escolher
        ? 'escolher'
        : v
          ? 'confirmar'
          : proxima?.tipo === l.tipo
            ? 'aguardando'
            : 'vazio';
    // O core só aceita leitura com o operador já identificado (menos o próprio crachá).
    const liberada = coreOnline && (l.tipo === 'operador' || !!item.operador);
    return {
      tipo: l.tipo,
      titulo: l.titulo,
      icone: l.icone,
      situacao,
      codigo: v?.codigo ?? null,
      descricao: v?.descricao ?? null,
      extra:
        l.tipo === 'produto' && est?.valvula && confirmado.produto
          ? `Válvula ${est.valvula.nome}`
          : l.tipo === 'op' && est?.op_manual
            ? 'OP manual (fora da integração)'
            : l.tipo === 'op' && est?.reserva_offline
              ? 'Reserva local (unidade sem resposta)'
              : null,
      proxima: proxima?.tipo === l.tipo,
      toque: !liberada
        ? null
        : escolher
          ? 'escolher'
          : e.digitacao.includes(l.tipo) && (l.tipo !== 'produto' || !!item.op)
            ? 'digitar'
            : null,
    };
  });

  const bloqueios = est?.bloqueios ?? [];
  const fase = montarFase(est, proxima, confirmado);

  let principal: Painel['principal'] = null;
  if (est?.preparo_falhou && !bloqueios.length) {
    principal = { acao: 'liberar', texto: 'Liberar de novo', estilo: 'primario', confirmar: null };
  } else if (est?.op) {
    principal = {
      acao: 'encerrar_op',
      texto: 'Encerrar OP',
      estilo: 'perigo',
      confirmar: `Encerrar a OP ${est.op.codigo}? ${envases(est.envases_na_op)} nesta OP.`,
    };
  }

  const u = est?.ultimo_envase;
  return {
    versao: e.versao,
    estacao: e.estacao,
    coreOnline,
    equipamentos: EQUIPAMENTOS.map((q) => equipamento(q.chave, q.nome, e.status[q.chave])),
    fase,
    leituras,
    opcoesProduto: coreOnline ? opcoes : [],
    opPendente: est?.op_pendente ?? null,
    peso: {
      balanca: formatarKg(est?.peso_balanca),
      setpoint: formatarKg(est?.setpoint),
      frasco: formatarKg(est?.valor_frasco),
    },
    ultimo: u
      ? {
          texto: `${formatarKg(u.peso_envasado)} em ${kg1.format(u.tempo_envase)} s${
            u.fora_tolerancia ? ` (peso ${u.fora_tolerancia})` : ''
          }`,
          nivel: u.fora_tolerancia ? 'aviso' : 'ok',
          id: u.id,
        }
      : null,
    nestaOp: est?.op ? envases(est.envases_na_op) : null,
    hoje: e.hoje ? { envases: envases(e.hoje.envases), kg: `${kg1.format(e.hoje.kg)} kg` } : null,
    principal,
    sair: coreOnline && !!item.operador,
    mensagem: est?.mensagem ?? null,
    bloqueios,
  };
}

function montarFase(
  est: EstadoCore | null,
  proxima: (typeof LEITURAS)[number] | undefined,
  confirmado: Record<TipoLeitura, boolean>,
): Painel['fase'] {
  if (!est) return { texto: 'Aguardando o core da estação', nivel: 'off', icone: 'hourglass_top' };
  if (est.op_pendente) {
    return { texto: `OP ${est.op_pendente} fora da integração`, nivel: 'aviso', icone: 'help' };
  }
  if (est.fase === 'liberado') {
    return { texto: 'Liberado: envase no DA-300', nivel: 'ok', icone: 'water_drop' };
  }
  if (est.fase === 'preparando') {
    return { texto: 'Preparando o DA-300', nivel: 'info', icone: 'hourglass_top' };
  }
  if (est.fase === 'pronto') {
    if (est.bloqueios.length) return { texto: 'Bloqueado', nivel: 'erro', icone: 'block' };
    return { texto: 'O DA-300 não confirmou o setpoint', nivel: 'erro', icone: 'error' };
  }
  if (proxima?.tipo === 'produto' && est.opcoes_produto.length) {
    return { texto: 'Escolha o produto', nivel: 'info', icone: 'touch_app' };
  }
  if (
    proxima &&
    proxima.tipo !== 'operador' &&
    proxima.tipo !== 'op' &&
    !confirmado[proxima.tipo]
  ) {
    const pre = proxima.tipo === 'produto' ? est.produto : est.embalagem;
    if (pre)
      return {
        texto: `Confirme ${proxima.dica}: leia o código`,
        nivel: 'info',
        icone: 'barcode_reader',
      };
  }
  return { texto: `Leia ${proxima?.dica ?? 'o crachá'}`, nivel: 'info', icone: 'barcode_reader' };
}
