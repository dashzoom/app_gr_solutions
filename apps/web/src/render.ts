// Páginas em Handlebars dentro do layout. As views e os estáticos ficam fora do dist
// (apps/web/views e apps/web/public), iguais em desenvolvimento e na IHM.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Handlebars from 'handlebars';

export const PASTA_VIEWS = fileURLToPath(new URL('../views/', import.meta.url));
export const PASTA_PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));

const hash = (partes: (string | Buffer)[]) => {
  const h = createHash('sha256');
  for (const p of partes) h.update(p);
  return h.digest('hex').slice(0, 10);
};

const lerOuVazio = (caminho: string) => {
  try {
    return readFileSync(caminho);
  } catch {
    return '';
  }
};

/** Versão dos estáticos nossos (?v= no layout): o navegador guarda e só busca de novo se mudar. */
export const VERSAO_ASSETS = hash(
  ['css/envase.css', 'js/estacao.js'].map((f) => lerOuVazio(PASTA_PUBLIC + f)),
);

/**
 * Versão das telas (views + estáticos). Vai em cada painel: um quiosque que ficou aberto
 * durante uma atualização vê a versão mudar e recarrega sozinho.
 */
export const VERSAO_TELAS = hash([
  ...readdirSync(PASTA_VIEWS)
    .sort()
    .map((f) => readFileSync(PASTA_VIEWS + f)),
  VERSAO_ASSETS,
]);

// {{{json valor}}}: literal JS seguro dentro de <script> ("</script>" não fecha a tag).
Handlebars.registerHelper('json', (v: unknown) =>
  JSON.stringify(v === undefined ? null : v).replace(/</g, '\\u003c'),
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
