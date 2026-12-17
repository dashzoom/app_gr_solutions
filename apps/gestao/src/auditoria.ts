// Apresentação da auditoria: rótulo de cada ação e o que mudou (campo: antes → depois), com os
// ids trocados por nomes. As ações da estação (operador, OP, envase) vêm pelo sync.

const ROTULOS_ACAO: Record<string, string> = {
  login: 'Entrou no gerenciamento',
  'login.falhou': 'Login recusado no gerenciamento',
  'senha.trocar': 'Trocou a própria senha',
  'gestao.admin_inicial': 'Administrador inicial criado',
  'estacao.criar': 'Criou estação',
  'estacao.editar': 'Alterou estação',
  'estacao.embalagens': 'Alterou embalagens da estação',
  'estacao.produtos': 'Alterou produtos e embalagens da estação',
  'horario.criar': 'Criou versão da grade de horários',
  'horario.editar': 'Alterou versão da grade de horários',
  'horario.excluir': 'Excluiu versão da grade de horários',
  'produto.criar': 'Criou produto',
  'produto.editar': 'Alterou produto',
  'produto.excluir': 'Excluiu produto',
  'produto.estrutura': 'Alterou a estrutura do produto',
  'op.criar': 'Criou OP manual',
  'op.editar': 'Alterou OP manual',
  'op.excluir': 'Excluiu OP manual',
  'programacao.editar': 'Alterou a programação da OP',
  'programacao.mover': 'Moveu a OP na programação',
  'programacao.importar': 'Importou a programação (CSV)',
  'clp.criar': 'Criou CLP',
  'clp.editar': 'Alterou CLP',
  'valvula.criar': 'Criou válvula',
  'valvula.editar': 'Alterou válvula',
  'valvula.produto': 'Trocou o produto da válvula',
  'parametro.editar': 'Alterou parâmetro',
  'usuario.criar': 'Criou usuário',
  'usuario.editar': 'Alterou usuário',
  'usuario.senha.definir': 'Definiu a senha de um usuário',
  'usuario.cracha': 'Gerou um crachá novo (o anterior deixou de valer)',
  'usuario.senha.remover': 'Removeu a senha de um usuário',
  'atribuicao.criar': 'Deu um papel',
  'atribuicao.remover': 'Tirou um papel',
  'papel.criar': 'Criou papel',
  'papel.editar': 'Alterou papel',
  'papel.excluir': 'Excluiu papel',
  'reserva.liberar': 'Liberou a reserva de uma OP',
  'operador.entrar': 'Operador entrou na estação',
  'operador.sair': 'Operador saiu da estação',
  'operador.recusado': 'Operador recusado na estação',
  'op.concluir': 'Concluiu OP na estação',
  'envase.cancelar': 'Cancelou envase',
  'op.cancelar': 'Cancelou OP na estação',
};

const ROTULOS_CAMPO: Record<string, string> = {
  codigo: 'Código',
  nome: 'Nome',
  descricao: 'Descrição',
  tipo: 'Tipo',
  ativa: 'Ativa',
  ativo: 'Ativo',
  clp_id: 'CLP',
  posicao_central: 'Posição no CLP',
  modelo: 'Modelo',
  endereco: 'Endereço',
  db_interface: 'DB',
  posicoes: 'Posições',
  id_global: 'Número',
  estacao_id: 'Estação',
  produto_id: 'Produto',
  usuario_id: 'Usuário',
  papel_id: 'Papel',
  ordem_producao_id: 'OP',
  permissoes: 'Permissões',
  embalagens: 'Embalagens',
  acabados: 'Produtos acabados',
  vigencia: 'Vigência',
  turnos: 'Turnos',
  componente_id: 'Componente',
  quantidade: 'Quantidade',
  unidade_medida: 'Unidade de medida',
  peso_nominal: 'Peso nominal',
  chave: 'Parâmetro',
  valor: 'Valor',
  login: 'Login (PIN)',
  motivo: 'Motivo',
  peso_envasado: 'Peso envasado',
  lote_codigo: 'Lote',
  data_prevista: 'Data prevista',
  status: 'Status',
  inicio_previsto: 'Início previsto',
  observacao: 'Observação',
  posicao: 'Posição na fila',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const rotuloAcao = (acao: string): string => ROTULOS_ACAO[acao] ?? acao;

/** Todos os ids (uuid) que aparecem nos valores, para buscar os nomes de uma vez. */
export function idsCitados(valores: unknown[]): string[] {
  const ids = new Set<string>();
  const visitar = (v: unknown) => {
    if (typeof v === 'string' && UUID.test(v)) ids.add(v);
    else if (Array.isArray(v)) v.forEach(visitar);
    else if (v && typeof v === 'object') Object.values(v).forEach(visitar);
  };
  valores.forEach(visitar);
  return [...ids];
}

function mostrar(v: unknown, nomes: Map<string, string>): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'Sim' : 'Não';
  if (typeof v === 'string') return UUID.test(v) ? (nomes.get(v) ?? `…${v.slice(-8)}`) : v;
  if (Array.isArray(v)) return v.length ? v.map((x) => mostrar(x, nomes)).join(', ') : 'nenhum';
  if (typeof v === 'number') return v.toLocaleString('pt-BR');
  return JSON.stringify(v);
}

const objeto = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** Campos que mudaram entre antes e depois; numa criação, os campos gravados. */
export function diferencas(
  antes: unknown,
  depois: unknown,
  nomes: Map<string, string>,
): { campo: string; antes: string | null; depois: string }[] {
  const a = objeto(antes);
  const d = objeto(depois);
  if (!a && !d) return [];
  const chaves = [...new Set([...Object.keys(a ?? {}), ...Object.keys(d ?? {})])].filter(
    (k) => k !== 'id' && k !== 'tem_senha',
  );
  const saida = [];
  for (const k of chaves) {
    const va = a?.[k];
    const vd = d?.[k];
    if (a && d && JSON.stringify(va ?? null) === JSON.stringify(vd ?? null)) continue;
    saida.push({
      campo: ROTULOS_CAMPO[k] ?? k,
      antes: a ? mostrar(va, nomes) : null,
      depois: d ? mostrar(vd, nomes) : '—',
    });
  }
  return saida;
}
