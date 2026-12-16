'use strict';

// Copia de oee_box_dashzoom/src/web/render.js — compila .hbs direto (sem
// engine registrada), injeta em {{{pageMain}}} do layout.
const fs = require('fs');
const path = require('path');
const Handlebars = require('handlebars');
const log = require('../log');

const VIEWS = path.join(__dirname, 'views');
const cache = new Map();

function compilar(nome) {
  if (cache.has(nome)) return cache.get(nome);
  const src = fs.readFileSync(path.join(VIEWS, `${nome}.hbs`), 'utf8');
  const t = Handlebars.compile(src, { noEscape: false });
  cache.set(nome, t);
  return t;
}

function render(nome, ctx = {}) {
  try {
    const pageMain = compilar(nome)(ctx);
    return compilar('layout')({ ...ctx, pageMain });
  } catch (err) {
    log.error('web', `falha ao renderizar ${nome}: ${err.message}`);
    return `<pre>Erro ao renderizar a página "${nome}": ${err.message}</pre>`;
  }
}

module.exports = { render };
