// Portas do motor: tudo que ele consulta ou faz fora de si. Em produção, Postgres
// e MQTT (src/adaptadores); nos testes, falsos em memória.
import type { Da300Valores, Mensagem, Sistema } from '@envase/shared';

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
}

export interface Produto {
  id: string;
  codigo: string;
  descricao: string;
  tipo: 'produto' | 'embalagem' | 'outro';
  peso_nominal: number | null;
  ativo: boolean;
}

export interface Valvula {
  id: string;
  id_global: number;
  nome: string;
}

/** Leituras do cadastro local (replicado da unidade). */
export interface Cadastro {
  operador(codigo: string): Promise<Operador | null>;
  op(codigo: string): Promise<OrdemProducao | null>;
  produto(codigo: string): Promise<Produto | null>;
  naEstrutura(opId: string, produtoId: string): Promise<boolean>;
  /** Válvula ativa desta estação que tem hoje o produto. */
  valvulaComProduto(produtoId: string): Promise<Valvula | null>;
  /** Reserva aberta da OP no banco local: desta estação, de outra, ou nenhuma. */
  reservaLocal(opId: string): Promise<'minha' | 'outra' | null>;
  /** equipamento_envase.parametros da estação. */
  parametrosEnvase(): Promise<Record<string, unknown>>;
}

export interface NovaProducao {
  ordem_producao_id: string;
  produto_id: string;
  embalagem_id: string;
  valvula_id: string;
  operador_id: string;
  peso_alvo: number;
  peso_frasco: number;
}

export interface ResultadoEnvase {
  peso_envasado: number;
  tempo_envase: number;
  fora_tolerancia: 'alto' | 'baixo' | null;
}

/** Gravações da estação (producao e evento, que sobem para a unidade). */
export interface Producoes {
  abrir(p: NovaProducao): Promise<string>;
  concluir(id: string, r: ResultadoEnvase): Promise<void>;
  encerrar(id: string, status: 'cancelado' | 'falha'): Promise<void>;
  evento(tipo: string, dados: Record<string, unknown>): Promise<void>;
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
  clp(sistema: Omit<Sistema, 'lifebit'>, balanca: Da300Valores): void;
  imprimir(producaoId: string, dados: Record<string, string | number>): void;
  estado(e: EstadoEstacao): void;
}
