'use strict';

// Registro de adaptadores por hardware/SO — HOST_PLATFORM escolhe qual
// carregar (o aplicar.sh do envase grava no host-agent.env). Contrato de cada
// adapter (ver src/platforms/ixhub.js e systemd.js):
//   { name, nomes: [...], async serviceStatus(name), async serviceRestart(name),
//     async listarServicos(), hardware: { serial(ler), units: [...], temperaturas?(zonas) },
//     redes: [{ logico, chave, padrao, rotulo }], wifi: boolean,
//     vpn: null | { servico, credenciais (arquivo usuário/senha), tunel } }
// redes = as placas que a tela e a API deixam configurar (IP fixo/DHCP).
// nomes = os serviços que esta plataforma aceita (lista por plataforma);
// hardware = o que é da placa na coleta do hardware (core/hardware.js).
const KNOWN = {
  // estação do envase (IXHUB 7")
  ixhub: () => require('./ixhub'),
  // unidade do envase (IOT2050, gateway)
  iot2050: () => require('./iot2050'),
};

function load(name) {
  const factory = KNOWN[name];
  if (!factory) {
    throw new Error(`HOST_PLATFORM inválido/ausente ("${name}"). Aceitos: ${Object.keys(KNOWN).join(', ')}`);
  }
  return factory();
}

module.exports = { load };
