'use strict';

// Logger mínimo, sem dependências. Formato: ISO [NIVEL] escopo: mensagem
// (copia de oee_box_dashzoom/src/log.js — mesmo padrão nos dois apps)
function line(level, scope, msg) {
  return `${new Date().toISOString()} [${level}] ${scope}: ${msg}`;
}

module.exports = {
  info: (scope, msg) => console.log(line('INFO', scope, msg)),
  warn: (scope, msg) => console.warn(line('WARN', scope, msg)),
  error: (scope, msg) => console.error(line('ERROR', scope, msg)),
};
