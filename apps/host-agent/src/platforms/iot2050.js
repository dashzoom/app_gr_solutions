'use strict';

// Adapter da unidade do envase: Siemens SIMATIC IOT2050 (Industrial OS /
// Debian, systemd), que também é o gateway da unidade e mantém a VPN.
const { serialDoSoc } = require('../core/hardware');
const { criarServicos } = require('./systemd');

const SERVICOS = [
  { name: 'core', unit: 'envase-core.service', rotulo: 'Core da unidade' },
  { name: 'sync', unit: 'envase-sync.service', rotulo: 'Sync da unidade' },
  { name: 'gestao', unit: 'envase-gestao.service', rotulo: 'Gerenciamento' },
  { name: 'mqtt', unit: 'mosquitto.service', rotulo: 'MQTT da unidade' },
  { name: 'banco', unit: 'postgresql.service', rotulo: 'Banco da unidade' },
  { name: 'vpn', unit: 'openvpn-automazoom.service', rotulo: 'VPN' },
];

const hardware = {
  serial: serialDoSoc,
  units: [...SERVICOS.map((s) => s.unit), 'envase-host-agent.service'],
};

module.exports = { name: 'iot2050', ...criarServicos(SERVICOS), hardware };
