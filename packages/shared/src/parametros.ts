// Catálogo dos parâmetros do processo (tabela parametro), para a tela de gerenciamento:
// rótulo, explicação, tipo e opções de cada chave. Quem valida e aplica é o core
// (apps/core/src/motor/parametros.ts); um teste lá confere que as chaves são as mesmas.

export type TipoParametro =
  | { tipo: 'opcao'; opcoes: { valor: string; rotulo: string }[] }
  | { tipo: 'booleano' }
  | { tipo: 'numero'; minimo?: number; passo?: number; unidade?: string; nulo?: string }
  | { tipo: 'lista'; opcoes: { valor: string; rotulo: string }[]; peloMenosUm?: boolean };

export type DefinicaoParametro = TipoParametro & {
  chave: string;
  grupo: string;
  rotulo: string;
  explicacao: string;
  padrao: unknown;
};

const ENTRADAS = [
  { valor: 'leitor', rotulo: 'Leitor' },
  { valor: 'digitado', rotulo: 'Digitado na tela' },
  { valor: 'lista', rotulo: 'Escolhido na lista' },
];

export const CATALOGO_PARAMETROS: DefinicaoParametro[] = [
  {
    chave: 'operador.identificacao',
    grupo: 'Operador',
    rotulo: 'Identificação do operador',
    explicacao: 'Por OP: o operador se identifica a cada OP. Por turno: uma vez, para várias OPs.',
    tipo: 'opcao',
    opcoes: [
      { valor: 'por_op', rotulo: 'A cada OP' },
      { valor: 'por_turno', rotulo: 'Por turno' },
    ],
    padrao: 'por_op',
  },
  {
    chave: 'operador.turno_horas',
    grupo: 'Operador',
    rotulo: 'Duração do turno',
    explicacao: 'No modo por turno, depois de quantas horas o crachá é pedido de novo.',
    tipo: 'numero',
    minimo: 0.5,
    passo: 0.5,
    unidade: 'h',
    padrao: 8,
  },
  {
    chave: 'entrada.operador',
    grupo: 'Operador',
    rotulo: 'Como o operador entra',
    explicacao: 'Crachá no leitor e/ou PIN e senha na tela.',
    tipo: 'lista',
    opcoes: [
      { valor: 'leitor', rotulo: 'Crachá no leitor' },
      { valor: 'pin', rotulo: 'PIN e senha' },
    ],
    peloMenosUm: true,
    padrao: ['leitor', 'pin'],
  },
  {
    chave: 'entrada.op',
    grupo: 'Leituras',
    rotulo: 'Como a OP é informada',
    explicacao: 'Ex.: só pela lista das OPs prontas para a estação.',
    tipo: 'lista',
    opcoes: ENTRADAS,
    peloMenosUm: true,
    padrao: ['leitor', 'digitado', 'lista'],
  },
  {
    chave: 'entrada.produto',
    grupo: 'Leituras',
    rotulo: 'Como o produto é informado',
    explicacao: '',
    tipo: 'lista',
    opcoes: ENTRADAS,
    peloMenosUm: true,
    padrao: ['leitor', 'digitado', 'lista'],
  },
  {
    chave: 'entrada.embalagem',
    grupo: 'Leituras',
    rotulo: 'Como a embalagem é informada',
    explicacao: '',
    tipo: 'lista',
    opcoes: ENTRADAS,
    peloMenosUm: true,
    padrao: ['leitor', 'digitado', 'lista'],
  },
  {
    chave: 'op.confirmar_produto',
    grupo: 'OP',
    rotulo: 'Confirmar o produto acabado da OP',
    explicacao:
      'OP da integração: o código do produto acabado da OP precisa ser lido ou escolhido.',
    tipo: 'booleano',
    padrao: true,
  },
  {
    chave: 'op.confirmar_embalagem',
    grupo: 'OP',
    rotulo: 'Confirmar a embalagem da OP',
    explicacao: 'OP da integração: a embalagem da estrutura precisa ser lida ou digitada.',
    tipo: 'booleano',
    padrao: true,
  },
  {
    chave: 'op.permitir_manual',
    grupo: 'OP',
    rotulo: 'Permitir OP manual',
    explicacao: 'Uma OP fora da integração pode ser envasada como OP manual.',
    tipo: 'booleano',
    padrao: true,
  },
  {
    chave: 'op.cancelar_exige_supervisor',
    grupo: 'OP',
    rotulo: 'Cancelar OP só com supervisor',
    explicacao:
      'Cancelar a OP na estação (lida ou escolhida errada) pede PIN e senha de quem tem a permissão de cancelar OP. Desligado, o próprio operador cancela.',
    tipo: 'booleano',
    padrao: true,
  },
  {
    chave: 'op.bloquear_ao_completar',
    grupo: 'OP',
    rotulo: 'Bloquear ao completar a OP',
    explicacao: 'Feitos os envases previstos, a válvula fecha até o operador concluir a OP.',
    tipo: 'booleano',
    padrao: true,
  },
  {
    chave: 'envase.cancelar_exige_supervisor',
    grupo: 'Envase',
    rotulo: 'Cancelar envase só com supervisor',
    explicacao:
      'Cancelar um envase na consulta da estação pede PIN e senha de quem tem a permissão de cancelar envase. Desligado, o operador identificado na estação cancela.',
    tipo: 'booleano',
    padrao: true,
  },
  {
    chave: 'envase.reler',
    grupo: 'Envase',
    rotulo: 'Confirmar de novo a cada envase',
    explicacao: 'O que o operador precisa ler outra vez depois de cada envase.',
    tipo: 'lista',
    opcoes: [
      { valor: 'produto', rotulo: 'Produto' },
      { valor: 'embalagem', rotulo: 'Embalagem' },
    ],
    padrao: [],
  },
  {
    chave: 'envase.intervalo_minimo_s',
    grupo: 'Envase',
    rotulo: 'Intervalo mínimo entre envases',
    explicacao: 'Filtro de repique: um envase mais perto do anterior é ignorado. 0 desliga.',
    tipo: 'numero',
    minimo: 0,
    passo: 0.5,
    unidade: 's',
    padrao: 2,
  },
  {
    chave: 'envase.peso_rearme',
    grupo: 'Envase',
    rotulo: 'Peso de rearme',
    explicacao:
      'O próximo envase só conta depois que a balança descer abaixo deste peso. Vazio: o valor de frasco do DA-300; 0 desliga.',
    tipo: 'numero',
    minimo: 0,
    passo: 0.01,
    unidade: 'kg',
    nulo: 'Valor de frasco do DA-300',
    padrao: null,
  },
];
