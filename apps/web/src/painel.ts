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

/** Um envase da OP em andamento, do banco local. */
export interface Registro {
  id: string;
  inicio: string;
  peso_envasado: number;
  tempo_envase: number | null;
  fora_tolerancia: 'alto' | 'baixo' | null;
}

export interface Entrada {
  versao: string;
  estacao: InfoEstacao;
  /** null enquanto o core não publicou o estado. */
  estado: EstadoCore | null;
  status: Partial<Record<Conector, Status>>;
  hoje: Hoje | null;
  /** Envases da OP em andamento, do mais novo ao mais antigo. */
  registros: Registro[];
  /** Endereço da tela de gerenciamento (na unidade); null enquanto não existe. */
  gerenciamento?: string | null;
  /** Endereço do agente de host (configurações do equipamento); null se não houver. */
  agente?: string | null;
  /** CLP e Central do cadastro (clp/config do core): undefined antes da 1ª mensagem. */
  clp?: { endereco: string; db: number; central: number } | null;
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
  /**
   * ok: lido e valendo (fundo verde); erro: lido e recusado (fundo vermelho); confirmar: veio
   * da OP e falta confirmar; escolher: o operador escolhe na lista; aguardando: o próximo.
   */
  situacao: 'ok' | 'erro' | 'confirmar' | 'escolher' | 'aguardando' | 'vazio';
  codigo: string | null;
  descricao: string | null;
  extra: string | null;
  /** Leitura recusada: o código lido e o motivo. */
  erro: { valor: string; motivo: string } | null;
  /** É a próxima leitura esperada (sem campo selecionado). */
  proxima: boolean;
  /** O operador tocou neste campo: a próxima leitura do leitor vai para ele. */
  selecionado: boolean;
  /** Pode tocar (selecionar e abrir lista, teclado ou PIN). */
  toque: boolean;
  /** Modos de entrada permitidos pelo administrador. */
  modos: { leitor: boolean; digitado: boolean; lista: boolean; pin: boolean };
}

export type Acao =
  | 'liberar'
  | 'encerrar_op'
  | 'concluir_op'
  | 'sair'
  | 'op_manual_confirmar'
  | 'op_manual_descartar';

export interface Painel {
  versao: string;
  estacao: InfoEstacao;
  /** false: o core não está publicando; a tela mostra o aviso por cima de tudo. */
  coreOnline: boolean;
  equipamentos: Equipamento[];
  fase: { texto: string; nivel: Nivel; icone: string };
  leituras: Leitura[];
  /** Modos de entrada de cada campo (null sem estado do core). */
  entradas: EstadoCore['entradas'] | null;
  /** OP fora da integração esperando o operador decidir. */
  opPendente: string | null;
  peso: { balanca: string | null; setpoint: string | null; frasco: string | null };
  /** O comando da válvula que o core manda ao CLP agora (Comando 1 = abrir). */
  valvula: {
    abrir: boolean;
    texto: string;
    detalhe: string;
    nivel: Nivel;
    validacoes: { nome: string; ok: boolean }[];
  };
  /** Cancelar envase (na consulta) pede PIN e senha de um supervisor. */
  cancelarEnvaseComSupervisor: boolean;
  ultimo: { texto: string; nivel: Nivel; id: string } | null;
  /** A OP em andamento: o que o ERP planejou e o andamento nesta estação. */
  op: {
    codigo: string;
    descricao: string;
    manual: boolean;
    lote: string | null;
    data: string | null;
    /** "2/4" com plano; "3" sem plano. */
    contagem: string;
    /** "99,804 / 200 kg" com plano; "149,903 kg" sem. */
    kg: string;
    /** 0 a 100, com plano. */
    pct: number | null;
    completa: boolean;
    /** Cancelar a OP (lida ou escolhida errada) pede PIN e senha de um supervisor. */
    cancelarComSupervisor: boolean;
  } | null;
  registros: { n: number; hora: string; peso: string; tempo: string; nivel: Nivel; id: string }[];
  hoje: { envases: string; kg: string } | null;
  gerenciamento: string | null;
  agente: string | null;
  principal: {
    acao: Acao;
    texto: string;
    estilo: 'primario' | 'perigo';
    confirmar: string | null;
  } | null;
  sair: boolean;
  /** Limpar leituras (o operador continua): null se não há o que limpar. */
  limpar: { confirmar: string } | null;
  /** A Central do CLP desta estação, pelo cadastro (o core publica em clp/config). */
  central: { texto: string; detalhe: string | null; nivel: Nivel };
  mensagem: { texto: string; nivel: Nivel } | null;
  bloqueios: string[];
}

const kg3 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const kg1 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const formatarKg = (v: number | null | undefined): string | null =>
  v === null || v === undefined ? null : `${kg3.format(v)} kg`;

const envases = (n: number) => `${n} ${n === 1 ? 'envase' : 'envases'}`;
const kgPlano = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 });
const hora = new Intl.DateTimeFormat('pt-BR', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
const dia = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' });

export const formatarHora = (iso: string) => hora.format(new Date(iso));
export const formatarDia = (iso: string) => dia.format(new Date(iso));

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
  { tipo: 'produto', titulo: 'Produto acabado', icone: 'science', dica: 'o produto acabado' },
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
  const selecionado = est?.selecionado ?? null;
  const erros = new Map((est?.erros ?? []).map((x) => [x.campo, x]));
  const proxima = est?.op_pendente ? undefined : LEITURAS.find((l) => !confirmado[l.tipo]);

  const leituras: Leitura[] = LEITURAS.map((l) => {
    const v = item[l.tipo];
    const erro = erros.get(l.tipo);
    const escolher = l.tipo === 'produto' && opcoes.length > 0 && !confirmado.produto;
    const situacao: Leitura['situacao'] = confirmado[l.tipo]
      ? 'ok'
      : erro
        ? 'erro'
        : escolher
          ? 'escolher'
          : v
            ? 'confirmar'
            : (selecionado ?? proxima?.tipo) === l.tipo
              ? 'aguardando'
              : 'vazio';
    const m = est?.entradas[l.tipo] ?? [];
    return {
      tipo: l.tipo,
      titulo: l.titulo,
      icone: l.icone,
      situacao,
      codigo: v?.codigo ?? null,
      descricao: v?.descricao ?? null,
      extra:
        l.tipo === 'produto' && est?.valvula && item.produto
          ? `Válvula ${est.valvula.nome}${est.granel ? ` · ${est.granel.descricao}` : ''}`
          : l.tipo === 'op' && est?.op_manual
            ? 'OP manual (fora da integração)'
            : l.tipo === 'op' && est?.reserva_offline
              ? 'Reserva local (unidade sem resposta)'
              : null,
      erro: erro ? { valor: erro.valor, motivo: erro.motivo } : null,
      proxima: !selecionado && proxima?.tipo === l.tipo,
      selecionado: selecionado === l.tipo,
      // O core só aceita os outros campos com o operador já identificado.
      toque: coreOnline && (l.tipo === 'operador' || !!item.operador),
      modos: {
        leitor: m.includes('leitor'),
        digitado: m.includes('digitado'),
        lista: m.includes('lista'),
        pin: m.includes('pin'),
      },
    };
  });

  const bloqueios = est?.bloqueios ?? [];
  const alvo = LEITURAS.find((l) => l.tipo === selecionado) ?? proxima;
  const fase = montarFase(est, alvo, confirmado);

  let principal: Painel['principal'] = null;
  if (est?.preparo_falhou && !bloqueios.length) {
    principal = { acao: 'liberar', texto: 'Liberar de novo', estilo: 'primario', confirmar: null };
  } else if (est?.op && est.op_completa && !est.op_manual) {
    // Feitos os envases previstos: concluir é o próximo passo (a OP sai das listas).
    const previstos = est.op_plano?.envases_previstos ?? est.envases_na_op;
    principal = {
      acao: 'concluir_op',
      texto: 'Concluir OP',
      estilo: 'primario',
      confirmar: `Concluir a OP ${est.op.codigo}? ${est.envases_na_op}/${previstos} envases, ${formatarKg(est.kg_na_op)}. Ela sai da lista de OPs.`,
    };
  } else if (est?.op) {
    principal = {
      acao: 'encerrar_op',
      texto: 'Encerrar OP',
      estilo: 'perigo',
      confirmar: `Encerrar a OP ${est.op.codigo}? ${envases(est.envases_na_op)} nesta OP.`,
    };
  }

  let op: Painel['op'] = null;
  if (est?.op) {
    const plano = est.op_plano;
    const previstos = plano?.envases_previstos ?? null;
    op = {
      codigo: est.op.codigo,
      descricao: est.op.descricao,
      manual: est.op_manual,
      lote: plano?.lote ?? null,
      data: plano?.data_prevista ? formatarDia(plano.data_prevista) : null,
      contagem: previstos ? `${est.envases_na_op}/${previstos}` : `${est.envases_na_op}`,
      // Mesma precisão dos registros do DA-300.
      kg: plano?.kg_previsto
        ? `${kg3.format(est.kg_na_op)} / ${kgPlano.format(plano.kg_previsto)} kg`
        : `${kg3.format(est.kg_na_op)} kg`,
      pct: previstos ? Math.min(100, Math.round((est.envases_na_op / previstos) * 100)) : null,
      completa: est.op_completa,
      cancelarComSupervisor: est.cancelar_op_supervisor,
    };
  }
  const total = e.registros.length;
  const registros = (est?.op ? e.registros : []).map((r, i) => ({
    n: total - i,
    hora: formatarHora(r.inicio),
    peso: formatarKg(r.peso_envasado) ?? '',
    tempo: r.tempo_envase === null ? '' : `${kg1.format(r.tempo_envase)} s`,
    nivel: (r.fora_tolerancia ? 'aviso' : 'ok') as Nivel,
    id: r.id,
  }));

  const u = est?.ultimo_envase;
  const equipamentos = EQUIPAMENTOS.map((q) => equipamento(q.chave, q.nome, e.status[q.chave]));
  return {
    versao: e.versao,
    estacao: e.estacao,
    coreOnline,
    equipamentos,
    fase,
    leituras,
    entradas: coreOnline ? (est?.entradas ?? null) : null,
    opPendente: est?.op_pendente ?? null,
    peso: {
      balanca: formatarKg(est?.peso_balanca),
      setpoint: formatarKg(est?.setpoint),
      frasco: formatarKg(est?.valor_frasco),
    },
    valvula: montarValvula(
      coreOnline ? est : null,
      equipamentos.find((q) => q.chave === 'clp'),
    ),
    cancelarEnvaseComSupervisor: est?.cancelar_envase_supervisor ?? true,
    ultimo: u
      ? {
          texto: `${formatarKg(u.peso_envasado)} em ${kg1.format(u.tempo_envase)} s${
            u.fora_tolerancia ? ` (peso ${u.fora_tolerancia})` : ''
          }`,
          nivel: u.fora_tolerancia ? 'aviso' : 'ok',
          id: u.id,
        }
      : null,
    op,
    registros,
    hoje: e.hoje ? { envases: envases(e.hoje.envases), kg: `${kg1.format(e.hoje.kg)} kg` } : null,
    principal,
    gerenciamento: e.gerenciamento ?? null,
    agente: e.agente ?? null,
    sair: coreOnline && !!item.operador,
    limpar: montarLimpar(coreOnline ? est : null),
    central: montarCentral(e.clp),
    mensagem: est?.mensagem ?? null,
    bloqueios,
  };
}

function montarLimpar(est: EstadoCore | null): Painel['limpar'] {
  if (!est) return null;
  const algo = est.op || est.op_pendente || est.produto || est.embalagem || est.erros.length > 0;
  if (!algo) return null;
  return {
    confirmar: est.op
      ? `Limpar as leituras? A OP ${est.op.codigo} sai da estação; o operador continua.`
      : 'Limpar as leituras? O operador continua identificado.',
  };
}

function montarCentral(clp: Entrada['clp']): Painel['central'] {
  if (clp === undefined) return { texto: 'Central —', detalhe: null, nivel: 'off' };
  if (clp === null) return { texto: 'Sem Central', detalhe: 'sem CLP no cadastro', nivel: 'aviso' };
  return {
    texto: `Central ${clp.central}`,
    detalhe: `CLP ${clp.endereco} · DB${clp.db}`,
    nivel: 'info',
  };
}

/** O cartão do comando da válvula: o que o core está mandando à Central[n] do CLP. */
function montarValvula(est: EstadoCore | null, clp: Equipamento | undefined): Painel['valvula'] {
  const c = est?.clp_comando;
  const validacoes = [
    { nome: 'Operador', ok: !!c?.validacao_operador },
    { nome: 'Produto', ok: !!c?.validacao_produto },
    { nome: 'Embalagem', ok: !!c?.validacao_embalagem },
  ];
  if (!c)
    return { abrir: false, texto: 'Sem comando', detalhe: 'core parado', nivel: 'off', validacoes };
  const nome =
    c.valvula_ativa === 0
      ? null
      : est?.valvula?.id_global === c.valvula_ativa
        ? est.valvula.nome
        : `nº ${c.valvula_ativa}`;
  const semClp = clp && clp.nivel !== 'ok' ? ` · CLP ${clp.detalhe}` : '';
  if (c.comando && nome) {
    return {
      abrir: true,
      texto: 'Mandando abrir',
      detalhe: `Válvula ${nome} · Comando 1${semClp}`,
      nivel: semClp ? 'erro' : 'ok',
      validacoes,
    };
  }
  return {
    abrir: false,
    texto: 'Fechada',
    detalhe: `${nome ? `Válvula ${nome}` : 'Sem válvula'} · Comando 0${semClp}`,
    nivel: semClp ? 'erro' : nome ? 'info' : 'off',
    validacoes,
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
  if (est.op_completa) {
    return { texto: 'OP completa: conclua a OP', nivel: 'ok', icone: 'task_alt' };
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
  if (proxima?.tipo === 'produto' && est.opcoes_produto.length && !confirmado.produto) {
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
        texto: `Confirme ${proxima.dica}`,
        nivel: 'info',
        icone: 'barcode_reader',
      };
  }
  if (!proxima || proxima.tipo === 'operador') {
    return { texto: 'Identifique o operador', nivel: 'info', icone: 'badge' };
  }
  return { texto: `Informe ${proxima.dica}`, nivel: 'info', icone: 'barcode_reader' };
}
