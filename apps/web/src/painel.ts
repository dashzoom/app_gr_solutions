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
  codigo: string | null;
  descricao: string | null;
  extra: string | null;
  /** É a próxima leitura esperada. */
  proxima: boolean;
  /** Pode ser digitada agora na tela. */
  digitavel: boolean;
}

export interface Painel {
  versao: string;
  estacao: InfoEstacao;
  /** false: o core não está publicando; a tela mostra o aviso por cima de tudo. */
  coreOnline: boolean;
  equipamentos: Equipamento[];
  fase: { texto: string; nivel: Nivel; icone: string };
  leituras: Leitura[];
  peso: { balanca: string | null; setpoint: string | null; frasco: string | null };
  ultimo: { texto: string; nivel: Nivel } | null;
  hoje: { envases: string; kg: string } | null;
  principal: { acao: 'confirmar' | 'cancelar'; texto: string; habilitado: boolean };
  sair: boolean;
  mensagem: { texto: string; nivel: Nivel } | null;
  bloqueios: string[];
}

const kg3 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const kg1 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const seg1 = kg1;

export const formatarKg = (v: number | null | undefined): string | null =>
  v === null || v === undefined ? null : `${kg3.format(v)} kg`;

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

const NIVEL_MENSAGEM: Record<'info' | 'aviso' | 'erro', Nivel> = {
  info: 'info',
  aviso: 'aviso',
  erro: 'erro',
};

export function montarPainel(e: Entrada): Painel {
  const est = e.estado;
  const coreOnline = !!est && e.status.core?.estado !== 'offline';
  const emLeitura = !est || ['sem_operador', 'lendo', 'pronto'].includes(est.fase);
  const valores = {
    operador: est?.operador ?? null,
    op: est?.op ?? null,
    produto: est?.produto ?? null,
    embalagem: est?.embalagem ?? null,
  };
  const proxima = emLeitura ? LEITURAS.find((l) => !valores[l.tipo]) : undefined;

  const leituras: Leitura[] = LEITURAS.map((l) => {
    const v = valores[l.tipo];
    // O core só aceita leitura fora do envase e, sem operador, só o crachá.
    const liberada = coreOnline && emLeitura && (l.tipo === 'operador' || !!valores.operador);
    return {
      tipo: l.tipo,
      titulo: l.titulo,
      icone: l.icone,
      codigo: v?.codigo ?? null,
      descricao: v?.descricao ?? null,
      extra:
        l.tipo === 'produto' && est?.valvula
          ? `Válvula ${est.valvula.nome}`
          : l.tipo === 'op' && est?.reserva_offline
            ? 'Reserva local (unidade sem resposta)'
            : null,
      proxima: proxima?.tipo === l.tipo,
      digitavel: liberada && e.digitacao.includes(l.tipo),
    };
  });

  const bloqueios = est?.bloqueios ?? [];
  let fase: Painel['fase'];
  if (!est) fase = { texto: 'Aguardando o core da estação', nivel: 'off', icone: 'hourglass_top' };
  else if (est.fase === 'preparando')
    fase = { texto: 'Preparando o DA-300', nivel: 'info', icone: 'hourglass_top' };
  else if (est.fase === 'envasando')
    fase = { texto: 'Envasando: inicie no DA-300', nivel: 'ok', icone: 'water_drop' };
  else if (est.fase === 'pronto' && bloqueios.length > 0)
    fase = { texto: 'Bloqueado', nivel: 'erro', icone: 'block' };
  else if (est.fase === 'pronto')
    fase = { texto: 'Pronto para envasar', nivel: 'ok', icone: 'check_circle' };
  else
    fase = { texto: `Leia ${proxima?.dica ?? 'o crachá'}`, nivel: 'info', icone: 'barcode_reader' };

  const emEnvase = est?.fase === 'preparando' || est?.fase === 'envasando';
  const principal: Painel['principal'] = emEnvase
    ? { acao: 'cancelar', texto: 'Cancelar envase', habilitado: coreOnline }
    : {
        acao: 'confirmar',
        texto: 'Iniciar envase',
        habilitado: coreOnline && est?.fase === 'pronto' && bloqueios.length === 0,
      };

  const u = est?.ultimo_envase;
  const ultimo: Painel['ultimo'] = u
    ? {
        texto: `${formatarKg(u.peso_envasado)} em ${seg1.format(u.tempo_envase)} s${
          u.fora_tolerancia ? ` (peso ${u.fora_tolerancia})` : ''
        }`,
        nivel: u.fora_tolerancia ? 'aviso' : 'ok',
      }
    : null;

  return {
    versao: e.versao,
    estacao: e.estacao,
    coreOnline,
    equipamentos: EQUIPAMENTOS.map((q) => equipamento(q.chave, q.nome, e.status[q.chave])),
    fase,
    leituras,
    peso: {
      balanca: formatarKg(est?.peso_balanca),
      setpoint: formatarKg(est?.setpoint),
      frasco: formatarKg(est?.valor_frasco),
    },
    ultimo,
    hoje: e.hoje
      ? {
          envases: `${e.hoje.envases} ${e.hoje.envases === 1 ? 'envase' : 'envases'}`,
          kg: `${kg1.format(e.hoje.kg)} kg`,
        }
      : null,
    principal,
    sair: coreOnline && !!valores.operador && !emEnvase,
    mensagem: est?.mensagem
      ? { texto: est.mensagem.texto, nivel: NIVEL_MENSAGEM[est.mensagem.nivel] }
      : null,
    bloqueios,
  };
}
