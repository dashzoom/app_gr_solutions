'use strict';

// Registro de adaptadores por hardware/SO — HOST_PLATFORM escolhe qual
// carregar (o instalar.sh de cada hardware grava no .env). Contrato de cada
// adapter (ver src/platforms/ixhub.js):
//   { name, async serviceStatus(logicalName), async serviceRestart(logicalName),
//     hardware: { serial(ler), units: [...], temperaturas?(zonas) } }
// logicalName ∈ ['app', 'conector', 'vpn', 'mqtt'] (core/actions.js);
// hardware = o que é da placa na coleta do hardware (core/hardware.js).
const KNOWN = {
  ixhub: () => require('./ixhub'),
  'orangepi-pc-plus': () => require('./orangepi-pc-plus'),
};

function load(name) {
  const factory = KNOWN[name];
  if (!factory) {
    throw new Error(`HOST_PLATFORM inválido/ausente ("${name}"). Aceitos: ${Object.keys(KNOWN).join(', ')}`);
  }
  return factory();
}

module.exports = { load };
