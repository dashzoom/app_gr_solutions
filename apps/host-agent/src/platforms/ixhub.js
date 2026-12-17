'use strict';

// Adapter da estação do envase: display IXHUB 7" (kernel Android/Rockchip,
// sem Docker, tudo via systemd nativo). Único lugar que sabe os nomes reais
// das units da estação.
const { serialDoSoc } = require('../core/hardware');
const { criarServicos } = require('./systemd');

const SERVICOS = [
  { name: 'core', unit: 'envase-core.service', rotulo: 'Core da estação' },
  { name: 'web', unit: 'envase-web.service', rotulo: 'Tela de operação' },
  { name: 'sync', unit: 'envase-sync.service', rotulo: 'Sync com a unidade' },
  { name: 'conn-envase', unit: 'envase-conn-envase.service', rotulo: 'Conector do DA-300' },
  { name: 'conn-leitor', unit: 'envase-conn-leitor.service', rotulo: 'Conector do leitor' },
  { name: 'conn-clp', unit: 'envase-conn-clp.service', rotulo: 'Conector do CLP' },
  { name: 'mqtt', unit: 'mosquitto.service', rotulo: 'MQTT local' },
  { name: 'banco', unit: 'postgresql.service', rotulo: 'Banco local' },
  // Bancada: unidade provisória e CLP simulado na própria IHM (só onde existem).
  { name: 'bancada-core-unidade', unit: 'envase-bancada-core-unidade.service', rotulo: 'Bancada: core da unidade' },
  { name: 'bancada-sync-unidade', unit: 'envase-bancada-sync-unidade.service', rotulo: 'Bancada: sync da unidade' },
  { name: 'bancada-clp-simulador', unit: 'envase-bancada-clp-simulador.service', rotulo: 'Bancada: CLP simulado' },
];

// Coleta do hardware (core/hardware.js, D6): o que é desta placa.
//   serial: device tree / Serial do /proc/cpuinfo (RK3568: 38ba80a353c83cd5)
//   units: o que entra em "servicos" — as que não existem ficam de fora
//   temperaturas: as zonas como vêm (soc-thermal, gpu-thermal)
const hardware = {
  serial: serialDoSoc,
  units: [...SERVICOS.map((s) => s.unit), 'envase-host-agent.service'],
};

// Rede: o cabo e o Wi-Fi (os devices vêm do host-agent.env). Sem VPN própria.
const redes = [
  { logico: 'eth', chave: 'eth_iface', padrao: 'eth0', rotulo: 'Cabo' },
  { logico: 'wifi', chave: 'wifi_iface', padrao: 'wlan0', rotulo: 'Wi-Fi' },
];

module.exports = { name: 'ixhub', ...criarServicos(SERVICOS), hardware, redes, wifi: true, vpn: null };
