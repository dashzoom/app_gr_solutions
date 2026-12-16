'use strict';

// Adapter do Orange Pi PC+ (Allwinner H3, Armbian, sem tela). Os serviços são
// as mesmas units systemd da IXHUB (deploy/comum/systemd), então o
// reiniciar/consultar vem do adapter ixhub; muda o que é desta placa na
// coleta do hardware (core/hardware.js, D6).
const ixhub = require('./ixhub');
const { serialDoSoc } = require('../core/hardware');

const hardware = {
  // H3: o serial do SID aparece no device tree e no Serial do /proc/cpuinfo
  serial: serialDoSoc,
  // sem leitores; a VPN dos Orange migrados do sistema antigo é a openvpn@dashzoom
  units: [
    'oeebox.service', 'oeebox-conector.service', 'oeebox-agent.service', 'mosquitto.service',
    'oeebox-vpn.service', 'openvpn@dashzoom.service',
  ],
};

module.exports = {
  name: 'orangepi-pc-plus',
  serviceStatus: ixhub.serviceStatus,
  serviceRestart: ixhub.serviceRestart,
  hardware,
};
