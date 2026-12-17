// Páginas em Handlebars dentro do layout (views e estáticos fora do dist, como na apps/web).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Handlebars from 'handlebars';
import { TIPOS_PRODUTO, type TipoProduto } from './produtos.js';

export const PASTA_VIEWS = fileURLToPath(new URL('../views/', import.meta.url));
export const PASTA_PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));

const lerOuVazio = (caminho: string) => {
  try {
    return readFileSync(caminho);
  } catch {
    return '';
  }
};

/** Versão dos estáticos nossos (?v= no layout). */
export const VERSAO_ASSETS = (() => {
  const h = createHash('sha256');
  for (const f of [
    'css/gestao.css',
    'js/gestao.js',
    'js/grade.js',
    'js/monitor.js',
    'js/programacao.js',
    'js/teclado.js',
  ])
    h.update(lerOuVazio(PASTA_PUBLIC + f));
  return h.digest('hex').slice(0, 10);
})();

Handlebars.registerHelper('eq', (a: unknown, b: unknown) => a === b);
Handlebars.registerHelper('concat', (...a: unknown[]) => a.slice(0, -1).join(''));
Handlebars.registerHelper('ou', (a: unknown, b: unknown) => a || b);
Handlebars.registerHelper(
  'contem',
  (lista: unknown, v: unknown) => Array.isArray(lista) && lista.includes(v),
);
// Texto que não é número (o que a pessoa digitou, de volta no formulário) fica como está.
Handlebars.registerHelper('kg', (v: unknown) =>
  v === null || v === undefined || v === ''
    ? ''
    : Number.isNaN(Number(v))
      ? String(v)
      : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 3 }),
);
Handlebars.registerHelper('tipo_produto', (v: unknown) =>
  typeof v === 'string' && v in TIPOS_PRODUTO ? TIPOS_PRODUTO[v as TipoProduto] : v,
);
Handlebars.registerHelper('data', (v: unknown) =>
  v
    ? new Date(v as string).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
    : '',
);

/** Número com casas fixas (pt-BR); vazio para nulo. */
Handlebars.registerHelper('dec', (v: unknown, casas: unknown) =>
  v === null || v === undefined || v === ''
    ? ''
    : Number(v).toLocaleString('pt-BR', {
        minimumFractionDigits: Number(casas),
        maximumFractionDigits: Number(casas),
      }),
);
/** Desvio com sinal (+0,012 / −0,030). */
Handlebars.registerHelper('desvio', (v: unknown) => {
  if (v === null || v === undefined) return '';
  const n = Number(v);
  const t = Math.abs(n).toLocaleString('pt-BR', {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  });
  return n > 0.0005 ? `+${t}` : n < -0.0005 ? `−${t}` : t;
});

// Partials: arquivos que começam com _ (ex.: _filtro-producao.hbs → {{> filtro-producao}}).
for (const nome of [
  'cabecalho',
  'filtro-producao',
  'tabela-envases',
  'quadro',
  'versao-grade',
  'campos-programacao',
  'paginacao',
])
  Handlebars.registerPartial(nome, readFileSync(`${PASTA_VIEWS}_${nome}.hbs`, 'utf8'));

const cache = new Map<string, Handlebars.TemplateDelegate>();
function compilar(nome: string): Handlebars.TemplateDelegate {
  let t = cache.get(nome);
  if (!t) {
    t = Handlebars.compile(readFileSync(`${PASTA_VIEWS}${nome}.hbs`, 'utf8'));
    cache.set(nome, t);
  }
  return t;
}

export function render(nome: string, ctx: Record<string, unknown> = {}): string {
  const tudo = { ...ctx, versao_assets: VERSAO_ASSETS };
  return compilar('layout')({ ...tudo, corpo: compilar(nome)(tudo) });
}
