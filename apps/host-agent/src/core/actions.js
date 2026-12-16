'use strict';

// Dispatcher único: compõe host.js (comum) + adapter de plataforma (o que
// muda por hardware) num só objeto de ações — usado IDENTICAMENTE pela web
// (src/web/server.js) e pelo MQTT (src/mqtt/agent.js). Nenhum dos dois
// transportes duplica lógica de host.
const host = require('./host');
const { resumirInterfaces } = require('./hardware');
const { padraoPorMac } = require('./hostname');

// Únicos nomes lógicos de serviço aceitos — o adapter mapeia cada um pra
// unit/container reais. Mantido como allowlist explícita (nunca repassa um
// nome de serviço arbitrário vindo de payload MQTT/HTTP pro shell).
const ALLOWED_SERVICES = ['app', 'conector', 'vpn', 'mqtt'];

// Nomes lógicos de interface expostos na API/UI — nunca o nome real do
// device direto do payload (mesma allowlist explícita do ALLOWED_SERVICES).
const NET_IFACES = { wifi: 'wifi_iface', eth: 'eth_iface' };

// trocaHostname: core/hostname.js (D7). aoTrocarHostname: avisado depois de
// uma troca (o index.js faz a coleta do hardware na hora, que leva o nome novo
// para a plataforma). lerInterfaces: só para os testes (padrão: `ip -j a`).
function createActions({ adapter, config, coletor, trocaHostname, aoTrocarHostname, lerInterfaces }) {
  const interfaces = lerInterfaces || (() => host.getInterfaces().then(resumirInterfaces));
  const guardService = (name, fn) => {
    if (!ALLOWED_SERVICES.includes(name)) {
      return Promise.resolve({ ok: false, message: `serviço não permitido: ${name}` });
    }
    return fn(name);
  };

  const resolveIface = (logical) => {
    const key = NET_IFACES[logical];
    if (!key) throw new Error(`interface não permitida: ${logical}`);
    return config[key];
  };

  // Só profiles wifi — nunca deixa essa lista (nem os botões conectar/
  // excluir que ela alimenta) alcançar o profile do eth0/vpn/tun por engano.
  const wifiSavedConnections = () => host.wifiConnections()
    .then((list) => list.filter((c) => c.type === '802-11-wireless'));

  const guardWifiConnection = async (name, fn) => {
    const list = await wifiSavedConnections();
    if (!list.some((c) => c.name === name)) {
      throw new Error(`conexão wifi não encontrada: ${name}`);
    }
    return fn(name);
  };

  return {
    wifiScan: () => host.wifiScan(config.wifi_iface),
    wifiConnections: () => wifiSavedConnections(),
    wifiConnectionUp: (name) => guardWifiConnection(name, host.connectionUp),
    wifiConnectionDelete: (name) => guardWifiConnection(name, host.connectionDelete),
    wifiConnect: (ssid, psk) => host.wifiConnect(ssid, psk, config.wifi_iface),
    // Sobrescreve o .ovpn que o oeebox-vpn.service usa e já reinicia o
    // serviço com a config nova — upload sozinho não aplicaria nada.
    vpnConfigUpload: (content) => host.saveVpnConfig(config.repo_root, content)
      .then((out) => adapter.serviceRestart('vpn').then((r) => ({ ...out, restart: r.message }))),
    // resumidas com a mesma regra da coleta do hardware (card "Rede", D5/D6)
    interfaces: () => interfaces(),
    hardware: () => coletor.coletar(),
    // nome atual e o padrão dashzoom-<MAC do cabo> (botão "Usar o padrão");
    // sem ler as interfaces, o padrão vai null
    hostname: async () => {
      let padrao = null;
      try { padrao = padraoPorMac(await interfaces(), config.eth_iface); } catch { /* sem `ip`: sem padrão */ }
      return { hostname: trocaHostname.atual(), padrao };
    },
    hostnameSet: async (nome) => {
      const r = await trocaHostname.trocar(nome);
      if (r.mudou && aoTrocarHostname) aoTrocarHostname(r);
      return r;
    },
    reboot: () => host.reboot(),
    version: () => host.getVersion(config.repo_root),
    serviceStatus: (name) => guardService(name, adapter.serviceStatus),
    serviceRestart: (name) => guardService(name, adapter.serviceRestart),
    networkGet: (logical) => host.getIpConfig(resolveIface(logical)),
    networkSetDhcp: (logical) => host.setIpDhcp(resolveIface(logical)),
    networkSetStatic: (logical, params) => host.setIpStatic(resolveIface(logical), params),
  };
}

module.exports = { createActions, ALLOWED_SERVICES, NET_IFACES };
