'use strict';

// Dispatcher único: compõe host.js (comum) + adapter de plataforma (o que
// muda por hardware) num só objeto de ações — usado IDENTICAMENTE pela web
// (src/web/server.js) e pelo MQTT (src/mqtt/agent.js). Nenhum dos dois
// transportes duplica lógica de host.
const host = require('./host');
const { resumirInterfaces } = require('./hardware');
const { padraoPorMac } = require('./hostname');

// Nomes de serviço aceitos: a lista da plataforma (adapter.nomes) — o adapter
// mapeia cada um pra unit real. Allowlist explícita (nunca repassa um nome de
// serviço arbitrário vindo de payload MQTT/HTTP pro shell).

// Nomes lógicos de interface expostos na API/UI — nunca o nome real do
// device direto do payload: a allowlist é adapter.redes (a plataforma diz
// quais placas existem: na IHM eth e wifi, no IOT2050 eth e eth2).
const NET_IFACES = { wifi: 'wifi_iface', eth: 'eth_iface', eth2: 'eth2_iface' };

const espera = (ms) => new Promise((r) => setTimeout(r, ms));

// trocaHostname: core/hostname.js (D7). aoTrocarHostname: avisado depois de
// uma troca (o index.js faz a coleta do hardware na hora, que leva o nome novo
// para a plataforma). lerInterfaces: só para os testes (padrão: `ip -j a`).
function createActions({
  adapter, config, coletor, trocaHostname, aoTrocarHostname, lerInterfaces,
  // testes: tempo para o túnel da VPN subir e o intervalo entre as conferências
  vpnEsperaMs = 45000, vpnIntervaloMs = 3000,
  // testes: onde ficam os arquivos do NAT e quem roda nft/sysctl
  natArquivos, executar,
}) {
  const interfaces = lerInterfaces || (() => host.getInterfaces().then(resumirInterfaces));
  const guardService = (name, fn) => {
    if (!adapter.nomes.includes(name)) {
      return Promise.resolve({ ok: false, message: `serviço não permitido: ${name}` });
    }
    return fn(name);
  };

  const redes = adapter.redes || [
    { logico: 'eth', chave: 'eth_iface', padrao: 'eth0', rotulo: 'Cabo' },
    { logico: 'wifi', chave: 'wifi_iface', padrao: 'wlan0', rotulo: 'Wi-Fi' },
  ];
  const temWifi = adapter.wifi !== false;
  const resolveIface = (logical) => {
    const r = redes.find((x) => x.logico === logical);
    if (!r) throw new Error(`interface não permitida: ${logical}`);
    return config[r.chave] || r.padrao;
  };
  const semWifi = () => Promise.reject(new Error('esta plataforma não tem Wi-Fi'));
  const comWifi = (fn) => (...a) => (temWifi ? fn(...a) : semWifi());

  // Túnel da VPN com IPv4 (o mesmo `ip -j a` do card Rede).
  const tunelNoAr = async () => {
    const lista = await interfaces().catch(() => []);
    return lista.some((i) => i.nome === adapter.vpn.tunel && (i.ipv4 || []).length > 0);
  };
  const esperarTunel = async () => {
    for (let t = 0; t < vpnEsperaMs; t += vpnIntervaloMs) {
      await espera(vpnIntervaloMs);
      if (await tunelNoAr()) return true;
    }
    return false;
  };
  const semVpn = () => Promise.reject(new Error('esta plataforma não tem VPN configurável'));
  const semNat = () => Promise.reject(new Error('esta plataforma não compartilha a internet'));
  const natInfo = async () => {
    const e = await host.natEstado(natArquivos, executar);
    return {
      ...e,
      // ligado no arquivo, mas sem valer agora (ex.: firewall recarregado sem o include)
      ativo: e.ligado && e.liberado && e.tabela,
      wan: resolveIface(adapter.nat.wan),
      lan: resolveIface(adapter.nat.lan),
    };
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
    wifiScan: comWifi(() => host.wifiScan(config.wifi_iface)),
    wifiConnections: comWifi(() => wifiSavedConnections()),
    wifiConnectionUp: comWifi((name) => guardWifiConnection(name, host.connectionUp)),
    wifiConnectionDelete: comWifi((name) => guardWifiConnection(name, host.connectionDelete)),
    wifiConnect: comWifi((ssid, psk) => host.wifiConnect(ssid, psk, config.wifi_iface)),
    // O que a tela monta: as placas configuráveis (com o device real), Wi-Fi e VPN.
    plataforma: () => ({
      redes: redes.map((r) => ({ logico: r.logico, rotulo: r.rotulo, iface: resolveIface(r.logico) })),
      wifi: temWifi,
      vpn: !!adapter.vpn,
      nat: !!adapter.nat,
    }),
    natInfo: () => (adapter.nat ? natInfo() : semNat()),
    // ligado: booleano de verdade (não "false" em texto vindo do formulário)
    natDefinir: async (ligado) => {
      if (!adapter.nat) return semNat();
      if (typeof ligado !== 'boolean') throw new Error('ligado deve ser true ou false');
      if (ligado) await host.natLigar(resolveIface(adapter.nat.wan), natArquivos, executar);
      else await host.natDesligar(natArquivos, executar);
      return natInfo();
    },
    vpnInfo: async () => {
      if (!adapter.vpn) return semVpn();
      return { ...host.vpnCredenciaisInfo(adapter.vpn.credenciais), tunel: adapter.vpn.tunel, no_ar: await tunelNoAr() };
    },
    // Troca usuário e senha, reinicia a VPN e confere o túnel. Se o túnel
    // estava no ar e não volta com as novas, restaura as anteriores (não perde
    // o acesso remoto por uma senha digitada errado).
    vpnCredenciais: async (usuario, senha) => {
      if (!adapter.vpn) return semVpn();
      const v = adapter.vpn;
      const estava = await tunelNoAr();
      const { haviaAnterior } = host.vpnGravarCredenciais(v.credenciais, usuario, senha);
      await adapter.serviceRestart(v.servico);
      if (await esperarTunel()) return { ok: true, no_ar: true, message: 'VPN conectada com o usuário novo.' };
      if (estava && haviaAnterior) {
        host.vpnRestaurarCredenciais(v.credenciais);
        await adapter.serviceRestart(v.servico);
        const voltou = await esperarTunel();
        throw new Error(`a VPN não conectou com o usuário novo; voltei ao anterior${voltou ? ' (conectada de novo)' : ', mas ela ainda não voltou'}`);
      }
      return {
        ok: false,
        no_ar: false,
        message: 'Credenciais salvas, mas a VPN ainda não conectou (ela já estava fora antes da troca). Confira o usuário e a senha.',
      };
    },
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
    services: () => adapter.listarServicos(),
    serviceStatus: (name) => guardService(name, adapter.serviceStatus),
    serviceRestart: (name) => guardService(name, adapter.serviceRestart),
    networkGet: (logical) => host.getIpConfig(resolveIface(logical)),
    networkSetDhcp: (logical) => host.setIpDhcp(resolveIface(logical)),
    networkSetStatic: (logical, params) => host.setIpStatic(resolveIface(logical), params),
  };
}

module.exports = { createActions, NET_IFACES };
