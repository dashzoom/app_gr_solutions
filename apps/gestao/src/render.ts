// Páginas em Handlebars dentro do layout (views e estáticos fora do dist, como na apps/web).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Handlebars from 'handlebars';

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
  for (const f of ['css/gestao.css', 'js/gestao.js', 'js/teclado.js'])
    h.update(lerOuVazio(PASTA_PUBLIC + f));
  return h.digest('hex').slice(0, 10);
})();

Handlebars.registerHelper('eq', (a: unknown, b: unknown) => a === b);
Handlebars.registerHelper('ou', (a: unknown, b: unknown) => a || b);
Handlebars.registerHelper(
  'contem',
  (lista: unknown, v: unknown) => Array.isArray(lista) && lista.includes(v),
);
Handlebars.registerHelper('kg', (v: unknown) =>
  v === null || v === undefined || v === ''
    ? ''
    : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 3 }),
);
Handlebars.registerHelper('data', (v: unknown) =>
  v
    ? new Date(v as string).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
    : '',
);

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
