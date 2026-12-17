// Portas do motor: tudo que ele consulta ou faz fora de si. Em produção, Postgres
// e MQTT (src/adaptadores); nos testes, falsos em memória.
import type { Mensagem, Sistema } from '@envase/shared';
import type { Parametros } from './parametros.js';

export interface Operador {
  id: string;
  codigo: string;
  nome: string;
  ativo: boolean;
  /** Tem envase.operar com escopo que cobre esta estação. */
  pode_operar: boolean;
}

export interface OrdemProducao {
  id: string;
  codigo: string;
  status: string;
  data_conclusao: Date | null;
  /** Descrição do produto final, para a tela. */
  descricao: string;
  /** O produto acabado da OP. */
  produto_final_id: string;
  quantidade: number;
  data_prevista: Date | null;
  lote_codigo: string | null;
}

export interface Produto {
  id: string;
  codigo: string;
  descricao: string;
  tipo: 'granel' | 'acabado' | 'embalagem' | 'outro';
  peso_nominal: number | null;
  ativo: boolean;
}

export interface Valvula {
  id: string;
  id_global: number;
  nome: string;
}

/** Item da estrutura da OP, com a quantidade planejada pelo ERP. */
export type ItemEstrutura = Produto & { quantidade: number };

export interface ProdutoNaValvula {
  produto: Produto;
  valvula: Valvula;
}

/** Leituras do cadastro local (replicado da unidade). */
export interface Cadastro {
  operador(codigo: string): Promise<Operador | null>;
  /** Operador pelo PIN (usuario.login), com o hash da senha para conferir. */
  operadorPorPin(pin: string): Promise<(Operador & { senha_hash: string | null }) | null>;
  op(codigo: string): Promise<OrdemProducao | null>;
  produto(codigo: string): Promise<Produto | null>;
  produtoPorId(id: string): Promise<Produto | null>;
  /** Componentes ativos da estrutura de um produto (produto_estrutura: granel, embalagem...). */
  estruturaProduto(produtoId: string): Promise<ItemEstrutura[]>;
  /** Itens da estrutura da OP (produtos ativos). */
  estrutura(opId: string): Promise<ItemEstrutura[]>;
  /** Envases concluídos desta OP (pelo código) nesta estação. */
  envasesDaOp(codigo: string): Promise<{ envases: number; kg: number }>;
  /** Válvula ativa desta estação que tem hoje o produto. */
  valvulaComProduto(produtoId: string): Promise<Valvula | null>;
  /** Produtos que estão hoje nas válvulas ativas desta estação. */
  produtosDaEstacao(): Promise<ProdutoNaValvula[]>;
  /** Embalagens vinculadas a esta estação (estacao_embalagem). */
  embalagensDaEstacao(): Promise<Produto[]>;
  /** Ids dos acabados que esta estação pode produzir (estacao_produto); vazio: qualquer um. */
  acabadosDaEstacao(): Promise<string[]>;
  /** Estação para onde a OP foi programada (programacao_op), se for outra que não esta. */
  programadaParaOutra(opId: string): Promise<string | null>;
  /** Reserva aberta da OP no banco local: desta estação, de outra, ou nenhuma. */
  reservaLocal(opId: string): Promise<'minha' | 'outra' | null>;
  /** Parâmetros do processo (tabela parametro, unidade e estação). */
  parametros(): Promise<Parametros>;
  /** O usuário tem a permissão num escopo que cobre esta estação. */
  temPermissao(usuarioId: string, permissao: string): Promise<boolean>;
}

export interface Consumo {
  produto_id: string;
  quantidade: number;
  unidade_medida: string;
}

/** Um envase concluído, como vai para producao (e os consumos, na mesma transação). */
export interface NovoEnvase {
  ordem_producao_id: string | null;
  op_codigo: string;
  op_manual: boolean;
  produto_id: string;
  embalagem_id: string;
  valvula_id: string;
  operador_id: string;
  peso_alvo: number;
  peso_frasco: number;
  peso_envasado: number;
  tempo_envase: number;
  fora_tolerancia: 'alto' | 'baixo' | null;
  consumos: Consumo[];
}

/** Registro da auditoria (sobe para a unidade com o escopo desta estação). */
export interface Auditoria {
  acao: string;
  usuario_id: string | null;
  entidade?: string;
  registro_id?: string | null;
  antes?: unknown;
  depois?: unknown;
}

/** Gravações da estação (producao, consumo, evento e auditoria, que sobem para a unidade). */
export interface Producoes {
  /** Grava o envase concluído e devolve o UUID da produção. */
  registrar(e: NovoEnvase): Promise<string>;
  evento(tipo: string, dados: Record<string, unknown>): Promise<void>;
  /** Marca a OP da integração como concluída e fecha a reserva desta estação. */
  concluirOp(opId: string): Promise<void>;
  /** Fecha a reserva desta estação para a OP (cancelada aqui), registrando quem liberou. */
  liberarReserva(opId: string, usuarioId: string | null): Promise<void>;
  auditar(a: Auditoria): Promise<void>;
  /** Cancela um envase concluído desta estação; null se não há (ou já cancelado). */
  cancelar(producaoId: string): Promise<{ op_codigo: string; peso_envasado: number | null } | null>;
}

export type RespostaReserva =
  { concedida: true } | { concedida: false; motivo: string } | 'sem_resposta';

/** Pedido de reserva da OP à unidade (MQTT 5 com resposta). */
export interface Reservas {
  pedir(opId: string): Promise<RespostaReserva>;
}

export type EstadoEstacao = Mensagem<'coreEstado'>['estado'];

/** Comandos que o motor manda aos conectores e às telas. */
export interface Saidas {
  setpoint(setpoint: number, valorFrasco: number): void;
  clp(sistema: Omit<Sistema, 'lifebit'>): void;
  imprimir(producaoId: string, dados: Record<string, string | number>): void;
  estado(e: EstadoEstacao): void;
}
