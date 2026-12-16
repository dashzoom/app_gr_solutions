'use strict';

// Coleta do hardware da borda (D6): monta a mensagem que o agente publica no
// broker local em oeebox/equipamento/hardware e que o OEE Box repassa para a
// plataforma. Formato: plataforma_oee_box/docs/roadmap_info_borda.md
// (mensagem 1) e oee_box_dashzoom/docs/CONTRATOS.md.
//
// O que é comum a qualquer Linux fica aqui (/proc, /sys, ip, nmcli, systemctl);
// o que muda por hardware vem do adaptador (src/platforms/<HOST_PLATFORM>.js:
// serial do SoC, zonas de temperatura, units). Cada leitura é independente:
// o que falhar (sem Wi-Fi, sem VPN, sem sensor) fica de fora, sem derrubar o
// resto. Arquivos e comandos chegam por `deps`, para os testes usarem falsos.

const fs = require('fs');
const os = require('os');

// ---- interfaces (a mesma regra do card "Rede" do agente, D5) ----------------
// Placas de rede (cabo e Wi-Fi) entram mesmo sem IP: é justamente quando o MAC
// ainda precisa ser liberado no DHCP/firewall do cliente. As demais (VPN etc.)
// só com IP. Fora: loopback e as virtuais do Docker.
const IGNORAR = /^(lo|veth|docker|br-|virbr)/;
const VPN = /^(tun|tap|wg)/;

function tipoInterface(iface) {
  if (/^wl/.test(iface.ifname)) return 'wifi';
  if (VPN.test(iface.ifname)) return 'vpn';
  if (iface.link_type === 'ether') return 'cabo';
  return iface.link_type || 'outra';
}

function estadoInterface(iface, tipo, temIp) {
  const flags = iface.flags || [];
  if (!flags.includes('UP')) return 'desligada';
  if (flags.includes('NO-CARRIER')) return tipo === 'cabo' ? 'sem cabo' : 'desconectada';
  if (iface.operstate === 'UP' || flags.includes('LOWER_UP')) return temIp ? 'conectada' : 'sem IP';
  return String(iface.operstate || 'desconhecido').toLowerCase();
}

// `ip -j a` → [{ nome, tipo, mac, ipv4: [], estado }]
function resumirInterfaces(ipJson) {
  const saida = [];
  for (const iface of ipJson || []) {
    if (iface.link_type === 'loopback' || IGNORAR.test(iface.ifname)) continue;
    const ipv4 = (iface.addr_info || []).filter((a) => a.family === 'inet').map((a) => a.local);
    if (iface.link_type !== 'ether' && !ipv4.length) continue;
    const tipo = tipoInterface(iface);
    saida.push({
      nome: iface.ifname,
      tipo,
      mac: iface.link_type === 'ether' && iface.address ? iface.address.toUpperCase() : '',
      ipv4,
      estado: estadoInterface(iface, tipo, ipv4.length > 0),
    });
  }
  return saida;
}

// IP da VPN: a primeira interface tun/tap/wg com IPv4.
function ipDaVpn(interfaces) {
  const vpn = interfaces.find((i) => i.tipo === 'vpn' && i.ipv4.length);
  return vpn ? vpn.ipv4[0] : null;
}

// ---- leituras simples ---------------------------------------------------------

// Serial do SoC (I3): device tree e, sem ele, a linha "Serial" do /proc/cpuinfo
// (os dois existem na IXHUB/RK3568 e no Orange Pi/Allwinner H3). Só hex,
// minúsculo; zeros = sem serial.
function serialDoSoc(ler) {
  const limpar = (v) => String(v || '').replace(/\0/g, '').trim().toLowerCase().replace(/[^0-9a-f]/g, '');
  let s = limpar(ler('/proc/device-tree/serial-number'));
  if (!s) {
    const m = /^Serial\s*:\s*(\S+)/mi.exec(ler('/proc/cpuinfo') || '');
    s = limpar(m && m[1]);
  }
  return /^0*$/.test(s) ? '' : s;
}

function modelo(ler) {
  const dt = String(ler('/proc/device-tree/model') || '').replace(/\0/g, '').trim();
  if (dt) return dt;
  const cpu = ler('/proc/cpuinfo') || '';
  const m = /^(Hardware|model name)\s*:\s*(.+)$/mi.exec(cpu);
  return m ? m[2].trim() : '';
}

function sistema(ler) {
  const m = /^PRETTY_NAME="?([^"\n]*)"?/m.exec(ler('/etc/os-release') || '');
  return m ? m[1] : '';
}

// Zonas de /sys/class/thermal: { tipo: graus } (1 casa). Tipos repetidos
// ganham sufixo (-2, -3…).
function zonasTermicas(ler, listar) {
  const zonas = {};
  for (const z of listar('/sys/class/thermal').filter((n) => /^thermal_zone\d+$/.test(n)).sort((a, b) => Number(a.slice(12)) - Number(b.slice(12)))) {
    const tipo = String(ler(`/sys/class/thermal/${z}/type`) || '').trim() || z;
    const bruto = String(ler(`/sys/class/thermal/${z}/temp`) || '').trim();
    const mili = Number(bruto);
    if (!bruto || !Number.isFinite(mili)) continue;
    let nome = tipo;
    for (let n = 2; nome in zonas; n += 1) nome = `${tipo}-${n}`;
    zonas[nome] = Math.round(mili / 100) / 10;
  }
  return zonas;
}

// RAM usada = total − MemAvailable (o que os programas ainda podem usar).
function memoria(ler) {
  const info = ler('/proc/meminfo') || '';
  const kb = (campo) => {
    const m = new RegExp(`^${campo}:\\s*(\\d+)`, 'm').exec(info);
    return m ? Number(m[1]) : null;
  };
  const total = kb('MemTotal');
  const livre = kb('MemAvailable');
  if (total == null || livre == null) return {};
  return { ram_total_mb: Math.round(total / 1024), ram_usada_mb: Math.round((total - livre) / 1024) };
}

// /proc/stat, linha "cpu": [ocupado, total]
function lerCpu(ler) {
  const linha = (ler('/proc/stat') || '').split('\n').find((l) => /^cpu\s/.test(l));
  if (!linha) return null;
  const v = linha.trim().split(/\s+/).slice(1).map(Number);
  const ocioso = (v[3] || 0) + (v[4] || 0); // idle + iowait
  const total = v.reduce((a, b) => a + (b || 0), 0);
  return [total - ocioso, total];
}

// Ponto de montagem de um caminho: o mais longo de /proc/self/mounts que o contém.
function pontoDeMontagem(ler, caminho) {
  const pontos = (ler('/proc/self/mounts') || '').split('\n')
    .map((l) => l.split(' ')[1])
    .filter(Boolean)
    .map((p) => p.replace(/\\040/g, ' '));
  let melhor = '/';
  for (const p of pontos) {
    const dentro = p === '/' || caminho === p || caminho.startsWith(`${p}/`);
    if (dentro && p.length > melhor.length) melhor = p;
  }
  return melhor;
}

// nmcli -t separa por ":" e escapa ":" e "\" com "\".
function camposNmcli(linha) {
  const campos = [];
  let atual = '';
  for (let i = 0; i < linha.length; i += 1) {
    const c = linha[i];
    if (c === '\\' && i + 1 < linha.length) { atual += linha[i + 1]; i += 1; } else if (c === ':') { campos.push(atual); atual = ''; } else atual += c;
  }
  campos.push(atual);
  return campos;
}

// "systemctl show -p Id,LoadState,ActiveState,NRestarts a b c": blocos
// separados por linha em branco.
function servicosDoSystemctl(saida) {
  const servicos = {};
  for (const bloco of String(saida || '').split(/\n\s*\n/)) {
    const campos = {};
    for (const l of bloco.split('\n')) {
      const i = l.indexOf('=');
      if (i > 0) campos[l.slice(0, i)] = l.slice(i + 1).trim();
    }
    if (!campos.Id || campos.LoadState === 'not-found') continue;
    servicos[campos.Id.replace(/\.service$/, '')] = {
      estado: campos.ActiveState || 'desconhecido',
      reinicios: Number(campos.NRestarts) || 0,
    };
  }
  return servicos;
}

// ---- dependências reais ----------------------------------------------------------
function depsReais(run) {
  return {
    ler: (arquivo) => { try { return fs.readFileSync(arquivo, 'utf8'); } catch { return null; } },
    listar: (pasta) => { try { return fs.readdirSync(pasta); } catch { return []; } },
    executar: (cmd, args) => run(cmd, args, { timeout: 10000 }),
    statfs: (p) => fs.promises.statfs(p),
    realpath: (p) => { try { return fs.realpathSync(p); } catch { return p; } },
    hostname: () => os.hostname(),
    uptime: () => os.uptime(),
    nucleos: () => os.cpus().length,
    carga: () => os.loadavg(),
    agora: () => Date.now(),
    esperar: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

// ---- coletor ------------------------------------------------------------------------
// adapter: { name, hardware: { serial(ler), temperaturas(zonas), units } }
// lerVersao: () => Promise<{ commit, branch, instalado }>
function criarColetor({ adapter, repoRoot, lerVersao, deps }) {
  const d = deps;
  const hw = adapter.hardware || {};
  const inicio = d.agora();
  const eventos = { desde: inicio, quedas_vpn: 0 };
  let vpnNoAr = null; // null = ainda não conferida
  let vpnNoInicio = null; // a VPN estava no ar quando o agente subiu?
  let quedasPorInterface = 0;
  // Reconexões pelo log do OpenVPN: cada "Initialization Sequence Completed"
  // depois que o agente subiu. É a fonte boa: com persist-tun (a config das
  // telas) o tun0 fica com o IP durante a queda, e um restart leva ~1 s —
  // olhando só a interface, quase nada seria contado. Lido aos pedaços pelo
  // cursor do journal (o OpenVPN grava várias linhas no mesmo microssegundo:
  // pelo horário, linhas se perderiam). Sem linha nova o journalctl sai com
  // 1, igual a um erro: o journal só passa a valer depois da 1ª leitura que dá
  // certo; até lá (ou sem journal), vale a interface.
  const unitsVpn = (hw.units || []).filter((u) => /vpn/.test(u));
  let cursorVpn = null;
  let conexoesVpn = 0;
  let journalOk = false;

  const tentar = async (fn, padrao) => {
    try { return await fn(); } catch { return padrao; }
  };

  async function interfaces() {
    return resumirInterfaces(JSON.parse(await d.executar('ip', ['-j', 'a'])));
  }

  // Conferida a cada 30 s pelo agente: conta quando a VPN (interface tun/tap/wg
  // com IPv4) some. A primeira leitura só marca o estado.
  async function lerJournalVpn() {
    const args = [];
    unitsVpn.forEach((u) => args.push('-u', u));
    if (cursorVpn) args.push(`--after-cursor=${cursorVpn}`);
    else args.push('--since', `@${Math.floor(inicio / 1000)}`);
    args.push('-o', 'cat', '--no-pager', '--show-cursor');
    const saida = await d.executar('journalctl', args);
    for (const linha of String(saida).split('\n')) {
      const c = /^-- cursor: (\S+)/.exec(linha);
      if (c) cursorVpn = c[1];
      else if (linha.includes('Initialization Sequence Completed')) conexoesVpn += 1;
    }
    journalOk = true;
  }

  async function conferirVpn() {
    const lista = await tentar(interfaces, null);
    if (lista) {
      const agora = ipDaVpn(lista) != null;
      if (vpnNoAr === true && !agora) quedasPorInterface += 1;
      if (vpnNoInicio === null) vpnNoInicio = agora;
      vpnNoAr = agora;
    }
    if (unitsVpn.length) await tentar(lerJournalVpn, null);
    // se a VPN subiu depois do agente (boot), a 1ª conexão não é queda
    eventos.quedas_vpn = journalOk
      ? Math.max(0, conexoesVpn - (vpnNoInicio === false ? 1 : 0))
      : quedasPorInterface;
  }

  function identificar(lista) {
    const serial = hw.serial ? hw.serial(d.ler) : serialDoSoc(d.ler);
    if (serial) return { id: serial, origem_id: 'serial' };
    const mid = String(d.ler('/etc/machine-id') || '').trim();
    if (/^[0-9a-f]{32}$/.test(mid)) return { id: mid, origem_id: 'machine-id' };
    const cabo = (lista || []).find((i) => i.tipo === 'cabo' && i.mac);
    if (cabo) return { id: cabo.mac.replace(/:/g, '').toLowerCase(), origem_id: 'mac' };
    return { id: '', origem_id: null };
  }

  async function wifi() {
    const saida = await d.executar('nmcli', ['-t', '-f', 'ACTIVE,SSID,SIGNAL', 'dev', 'wifi', 'list', '--rescan', 'no']);
    for (const linha of saida.split('\n')) {
      const [ativo, ssid, sinal] = camposNmcli(linha);
      if (ativo === 'yes' || ativo === 'sim') return { ssid, sinal: Number(sinal) || 0 };
    }
    return null;
  }

  async function gateway() {
    const rotas = JSON.parse(await d.executar('ip', ['-j', 'route', 'show', 'default']));
    return (rotas[0] && rotas[0].gateway) || null;
  }

  async function discos() {
    const pontos = ['/'];
    const daBorda = pontoDeMontagem(d.ler, d.realpath(repoRoot));
    if (!pontos.includes(daBorda)) pontos.push(daBorda);
    const lista = [];
    for (const ponto of pontos) {
      const s = await tentar(() => d.statfs(ponto), null);
      if (!s) continue;
      const mb = (blocos) => Math.round((blocos * s.bsize) / 1048576);
      lista.push({ ponto, total_mb: mb(s.blocks), usado_mb: mb(s.blocks - s.bfree) });
    }
    return lista;
  }

  async function cpuPct() {
    const a = lerCpu(d.ler);
    await d.esperar(1000);
    const b = lerCpu(d.ler);
    if (!a || !b || b[1] <= a[1]) return null;
    return Math.round(((b[0] - a[0]) / (b[1] - a[1])) * 100);
  }

  async function servicos() {
    const units = hw.units || [];
    if (!units.length) return {};
    // systemctl show sai com 0 mesmo para unit que não existe (LoadState=not-found)
    return servicosDoSystemctl(await d.executar('systemctl', ['show', '-p', 'Id,LoadState,ActiveState,NRestarts', ...units]));
  }

  async function coletar() {
    const coletado_em = d.agora();
    const [lista, gw, sinalWifi, cpu, listaDiscos, units, versao] = await Promise.all([
      tentar(interfaces, []),
      tentar(gateway, null),
      tentar(wifi, null),
      tentar(cpuPct, null),
      tentar(discos, []),
      tentar(servicos, {}),
      tentar(lerVersao, {}),
    ]);
    const zonas = zonasTermicas(d.ler, d.listar);
    const temperaturas = hw.temperaturas ? hw.temperaturas(zonas) : zonas;
    const { id, origem_id } = identificar(lista);
    return {
      coletado_em,
      adaptador: adapter.name,
      equipamento: {
        id,
        origem_id,
        hostname: d.hostname(),
        modelo: modelo(d.ler),
        so: sistema(d.ler),
        kernel: String(d.ler('/proc/sys/kernel/osrelease') || '').trim(),
        uptime_s: Math.floor(d.uptime()),
      },
      versao: { commit: versao.commit || '', ramo: versao.branch || '', instalado: versao.instalado || '' },
      rede: { interfaces: lista, gateway: gw, vpn_ip: ipDaVpn(lista), wifi: sinalWifi },
      recursos: {
        cpu_nucleos: d.nucleos(),
        carga: d.carga().map((x) => Math.round(x * 100) / 100),
        cpu_pct: cpu,
        ...memoria(d.ler),
        discos: listaDiscos,
        temperaturas_c: temperaturas,
      },
      servicos: units,
      eventos: { ...eventos },
    };
  }

  return { coletar, conferirVpn, interfaces };
}

module.exports = {
  criarColetor,
  depsReais,
  resumirInterfaces,
  serialDoSoc,
  zonasTermicas,
  servicosDoSystemctl,
  pontoDeMontagem,
  camposNmcli,
};
