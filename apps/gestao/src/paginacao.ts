// Paginação das listas grandes (produtos, OPs): página e tamanho na query string, com o total
// contado no banco, para a tela não carregar milhares de linhas de uma vez.

export const TAMANHOS = [25, 50, 100, 200] as const;
export const TAMANHO_PADRAO = 50;

export type Pagina = { pagina: number; porPagina: number; offset: number };

export function lerPagina(q: Record<string, unknown>): Pagina {
  const n = Number(q.por_pagina);
  const porPagina = (TAMANHOS as readonly number[]).includes(n) ? n : TAMANHO_PADRAO;
  const p = Number(q.pagina);
  const pagina = Number.isInteger(p) && p >= 1 && p <= 100_000 ? p : 1;
  return { pagina, porPagina, offset: (pagina - 1) * porPagina };
}

/** Os parâmetros da página para um link (os padrões ficam de fora). */
export function paramsPagina(p: URLSearchParams, pagina: number, porPagina: number): void {
  if (pagina > 1) p.set('pagina', String(pagina));
  if (porPagina !== TAMANHO_PADRAO) p.set('por_pagina', String(porPagina));
}

export type Paginacao = {
  de: number;
  ate: number;
  total: number;
  pagina: number;
  paginas: number;
  anterior: string | null;
  proxima: string | null;
  primeira: string | null;
  ultima: string | null;
  tamanhos: { n: number; link: string; ativo: boolean }[];
};

/** link(pagina, porPagina): a URL da lista com os filtros atuais. */
export function paginacao(
  p: Pagina,
  total: number,
  link: (pagina: number, porPagina: number) => string,
): Paginacao {
  const paginas = Math.max(1, Math.ceil(total / p.porPagina));
  const pagina = Math.min(p.pagina, paginas);
  return {
    de: total ? (pagina - 1) * p.porPagina + 1 : 0,
    ate: Math.min(total, pagina * p.porPagina),
    total,
    pagina,
    paginas,
    anterior: pagina > 1 ? link(pagina - 1, p.porPagina) : null,
    proxima: pagina < paginas ? link(pagina + 1, p.porPagina) : null,
    primeira: pagina > 2 ? link(1, p.porPagina) : null,
    ultima: pagina < paginas - 1 ? link(paginas, p.porPagina) : null,
    tamanhos: TAMANHOS.map((n) => ({ n, link: link(1, n), ativo: n === p.porPagina })),
  };
}
