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

// Rede: duas placas cabeadas, sem Wi-Fi. eno1 = rede local (máquinas, IHMs,
// CLP); eno2 = internet (DHCP do cliente). chave = a variável do config que
// troca o device (host-agent.env), padrao = o nome no IOT2050.
const redes = [
  { logico: 'eth', chave: 'eth_iface', padrao: 'eno1', rotulo: 'Rede local (máquinas e IHMs)' },
  { logico: 'eth2', chave: 'eth2_iface', padrao: 'eno2', rotulo: 'Internet' },
];

// VPN: openvpn-automazoom com auth-user-pass; a tela troca usuário e senha
// (o .ovpn e o certificado ficam como estão). Confere o túnel em `tun`.
const vpn = {
  servico: 'vpn',
  credenciais: process.env.AGENT_VPN_AUTH || '/root/vpn_automazoom/auth.cfg',
  tunel: 'tun0',
};

// Internet para a rede local: a placa (lógica) por onde sai o NAT. Desligada
// por padrão; quem administra liga para as IHMs atualizarem e desliga depois.
const nat = { wan: 'eth2', lan: 'eth' };

module.exports = { name: 'iot2050', ...criarServicos(SERVICOS), hardware, redes, wifi: false, vpn, nat };
