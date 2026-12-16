'use strict';

// Primitivas de host COMUNS a qualquer hardware/SO (nmcli, ip, reboot, git).
// Nada aqui muda por dispositivo — o que varia (como reiniciar app/vpn/
// conector/mqtt) fica isolado em src/platforms/<HOST_PLATFORM>.js.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileP = promisify(execFile);

// Leitura direta do kernel (sysfs), não via nmcli/NetworkManager: no IXHUB, o
// driver do eth0 (rk_gmac-dwmac) não reporta detecção de cabo pro NM ("driver
// does not support carrier detection" no log de boot). Isso faz o NM tratar
// um `connection up` explícito como válido mesmo sem cabo plugado — e, ao
// "ativar" a interface, a policy do NM rouba a rota padrão de IPv4 da Wi-Fi
// pro eth0 (que não vai a lugar nenhum), derrubando o acesso remoto (visto em
// produção: usuário aplicou IP fixo no eth0 sem cabo e perdeu a Wi-Fi). O
// sysfs `carrier` reflete o link físico de verdade independente do que o NM
// consegue enxergar, então serve de checagem antes de forçar ativação.
function hasCarrier(iface) {
  try {
    return fs.readFileSync(`/sys/class/net/${iface}/carrier`, 'utf8').trim() === '1';
  } catch {
    // Sem esse arquivo (ex. wifi) ou interface inexistente — não é o caso que
    // essa checagem existe pra cobrir, deixa o nmcli decidir como antes.
    return true;
  }
}

// Nunca repassa err.message pro chamador: o default do child_process inclui
// a linha de comando inteira (args e tudo) — pro wifiConnect isso vazaria a
// senha em texto puro pra quem vê o erro (era exatamente o bug reportado).
async function run(cmd, args, { timeout = 15000 } = {}) {
  try {
    const { stdout } = await execFileP(cmd, args, { timeout });
    const saida = stdout.trim();
    // nmcli (pelo menos 1.30.6, visto em produção) sai com exit code 0 mesmo
    // quando a ativação falha — ex. secrets/senha errada — só reportando
    // "Erro: ..." no stdout. Sem isso, uma senha de wifi errada vira "sucesso".
    if (cmd === 'nmcli' && /^erro:|^error:/i.test(saida)) throw new Error(saida);
    return saida;
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr).trim() : '';
    if (stderr) throw new Error(stderr);
    if (err.message && /^erro:|^error:/i.test(err.message)) throw err;
    if (err.killed || err.signal) throw new Error(`${cmd}: tempo limite excedido`);
    throw new Error(`${cmd}: falhou`);
  }
}

// nmcli -t (terse, separado por ":") — suficiente pra listar; SSIDs com ":"
// literal no nome não são desescapados aqui (limitação aceita pro v1).
async function wifiScan(iface) {
  const out = await run('nmcli', [
    '-t', '-f', 'SSID,SIGNAL,SECURITY',
    'dev', 'wifi', 'list', 'ifname', iface, '--rescan', 'yes',
  ]);
  return out.split('\n').filter(Boolean).map((line) => {
    const [ssid, signal, security] = line.split(':');
    return { ssid, signal: Number(signal) || 0, security: security || '' };
  });
}

async function wifiConnections() {
  const out = await run('nmcli', ['-t', '-f', 'NAME,DEVICE,ACTIVE,TYPE', 'con', 'show']);
  return out.split('\n').filter(Boolean).map((line) => {
    const [name, device, active, type] = line.split(':');
    return { name, device, active: active === 'yes', type };
  });
}

async function wifiConnect(ssid, psk, iface) {
  if (!ssid) throw new Error('ssid ausente');

  // Perfil recriado do zero: se uma tentativa anterior deixou salvo um
  // profile quebrado com esse nome, `connection add` duplicaria — e
  // "connection up <nome>" fica ambíguo com duas conexões de mesmo nome.
  await run('nmcli', ['connection', 'delete', ssid]).catch(() => {});

  const addArgs = ['connection', 'add', 'type', 'wifi', 'con-name', ssid, 'ifname', iface, 'ssid', ssid];
  if (psk) {
    // Trava em WPA2-PSK em vez de deixar o `dev wifi connect ... password
    // ...` escolher key-mgmt sozinho: o chip wifi desse hardware (driver
    // aicwf_sdio) não fala WPA3-SAE direito, e em redes WPA2/WPA3 mistas o
    // NetworkManager prefere SAE por padrão — a associação fica em loop
    // (scanning→associating→disconnected) até desistir em ~25s, sem nunca
    // completar (visto em produção com a rede "Kini"). WPA2-PSK puro conecta
    // normalmente nesse mesmo hardware.
    addArgs.push('wifi-sec.key-mgmt', 'wpa-psk', 'wifi-sec.psk', psk);
  }
  await run('nmcli', addArgs);
  // nmcli demora mais que os outros comandos aqui — sinal fraco ou retry de
  // handshake pode levar bem mais que o timeout padrão de 15s.
  return run('nmcli', ['connection', 'up', ssid], { timeout: 45000 });
}

// Ativa um profile salvo (troca de rede sem digitar senha de novo).
async function connectionUp(name) {
  if (!name) throw new Error('nome da conexão ausente');
  return run('nmcli', ['connection', 'up', name]);
}

// Apaga um profile salvo (equivalente ao "Esquecer rede").
async function connectionDelete(name) {
  if (!name) throw new Error('nome da conexão ausente');
  return run('nmcli', ['connection', 'delete', name]);
}

async function getInterfaces() {
  const out = await run('ip', ['-j', 'a']);
  return JSON.parse(out);
}

// Responde antes de reiniciar de fato (agenda com um pequeno atraso), pra dar
// tempo da resposta HTTP/MQTT sair antes do processo morrer.
async function reboot() {
  setTimeout(() => {
    execFile('reboot', [], () => {});
  }, 300);
  return 'reiniciando em instantes';
}

// Versão da borda: <stack>/VERSAO_BORDA, gravado pelos scripts de deploy
// (deploy/comum/versao-borda.sh); sem ele (notebook), o git do repo.
function lerVersaoBorda(repoRoot) {
  let texto;
  try { texto = fs.readFileSync(path.join(repoRoot, 'VERSAO_BORDA'), 'utf8'); } catch { return null; }
  const campos = {};
  for (const linha of texto.split('\n')) {
    const i = linha.indexOf('=');
    if (i > 0) campos[linha.slice(0, i).trim()] = linha.slice(i + 1).trim();
  }
  if (!campos.commit) return null;
  return { commit: campos.commit, branch: campos.ramo || '', instalado: campos.instalado || '', modo: campos.modo || '' };
}

async function getVersion(repoRoot) {
  const arquivo = lerVersaoBorda(repoRoot);
  if (arquivo) return arquivo;
  try {
    const commit = await run('git', ['-C', repoRoot, 'rev-parse', '--short', 'HEAD']);
    const branch = await run('git', ['-C', repoRoot, 'rev-parse', '--abbrev-ref', 'HEAD']);
    return { commit, branch };
  } catch {
    return { commit: '', branch: '' };
  }
}

// ---- IP fixo / DHCP (nmcli — mesma ferramenta do wifi, cobre eth0 também;
// no NetworkManager cabo e wifi são só "connections" de tipo diferente) -----

function parseNmcliFields(out) {
  const map = {};
  for (const line of out.split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) map[line.slice(0, i)] = line.slice(i + 1);
  }
  return map;
}

// Acha o profile nmcli (connection) associado a um device (ex. "eth0",
// "wlan0"). A coluna DEVICE de `connection show` só vem preenchida pra
// conexões ATIVAS — um cabo desconectado (comum: eth0 sem plugue) tem
// profile salvo mas DEVICE vazio, então isso não pode ser o único caminho.
async function resolveConnection(iface) {
  // 1) conexão ativa nesse device agora.
  const active = await run('nmcli', ['-g', 'GENERAL.CONNECTION', 'device', 'show', iface]).catch(() => '');
  if (active && active !== '--') return active;

  // 2) convenção comum do NetworkManager: profile com o mesmo nome do
  // device (é o caso do "eth0" real) — confirma via connection.interface-name.
  const directIface = await run('nmcli', ['-g', 'connection.interface-name', 'connection', 'show', iface]).catch(() => '');
  if (directIface === iface) return iface;

  // 3) varre todos os profiles salvos procurando o que está amarrado a esse
  // device (mesmo desconectado) via connection.interface-name.
  const names = (await run('nmcli', ['-t', '-f', 'NAME', 'connection', 'show'])).split('\n').filter(Boolean);
  for (const name of names) {
    const boundIface = await run('nmcli', ['-g', 'connection.interface-name', 'connection', 'show', name]).catch(() => '');
    if (boundIface === iface) return name;
  }

  throw new Error(`nenhuma conexão nmcli encontrada para ${iface}`);
}

async function getIpConfig(iface) {
  const conn = await resolveConnection(iface);
  const out = await run('nmcli', [
    '-t', '-f', 'ipv4.method,ipv4.addresses,ipv4.gateway,ipv4.dns',
    'connection', 'show', conn,
  ]);
  const map = parseNmcliFields(out);
  return {
    connection: conn,
    method: map['ipv4.method'] === 'manual' ? 'manual' : 'auto',
    address: (map['ipv4.addresses'] || '').split(',')[0] || '',
    gateway: map['ipv4.gateway'] || '',
    dns: (map['ipv4.dns'] || '').split(',').filter(Boolean),
  };
}

async function setIpDhcp(iface) {
  const conn = await resolveConnection(iface);
  await run('nmcli', [
    'connection', 'modify', conn,
    'ipv4.method', 'auto', 'ipv4.addresses', '', 'ipv4.gateway', '', 'ipv4.dns', '',
  ]);
  const resultado = { connection: conn, method: 'auto' };
  if (hasCarrier(iface)) {
    await run('nmcli', ['connection', 'up', conn]);
  } else {
    resultado.aviso = `Sem cabo conectado em ${iface} — configuração salva, mas não ativada agora (evita roubar a rota padrão de outra conexão já ativa). Vale ao conectar o cabo.`;
  }
  return resultado;
}

const CIDR_RE = /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/;
const IP_RE = /^(\d{1,3}\.){3}\d{1,3}$/;

async function setIpStatic(iface, { address, gateway, dns } = {}) {
  if (!CIDR_RE.test(String(address || ''))) {
    throw new Error('endereço inválido — use IP/prefixo, ex. 192.168.1.50/24');
  }
  if (gateway && !IP_RE.test(gateway)) {
    throw new Error('gateway inválido — use um IP, ex. 192.168.1.1');
  }
  const dnsList = Array.isArray(dns) ? dns : String(dns || '').split(/\s+/).filter(Boolean);
  for (const d of dnsList) {
    if (!IP_RE.test(d)) throw new Error(`DNS inválido: ${d}`);
  }

  const conn = await resolveConnection(iface);
  const args = ['connection', 'modify', conn, 'ipv4.method', 'manual', 'ipv4.addresses', address];
  args.push('ipv4.gateway', gateway || '');
  args.push('ipv4.dns', dnsList.join(' '));
  await run('nmcli', args);
  const resultado = { connection: conn, method: 'manual', address, gateway: gateway || '', dns: dnsList };
  if (hasCarrier(iface)) {
    await run('nmcli', ['connection', 'up', conn]);
  } else {
    resultado.aviso = `Sem cabo conectado em ${iface} — configuração salva, mas não ativada agora (evita roubar a rota padrão de outra conexão já ativa). Vale ao conectar o cabo.`;
  }
  return resultado;
}

// Caminho fixo consumido pelo oeebox-vpn.service (deploy/comum/systemd/oeebox-vpn.service:
// `openvpn --config <repo>/vpn_dashzoom/dashzoom_vpn_config.ovpn`) — repoRoot
// vem de config.repo_root (mesmo valor usado por getVersion).
function vpnConfigPath(repoRoot) {
  return path.join(repoRoot, 'vpn_dashzoom', 'dashzoom_vpn_config.ovpn');
}

// Validação mínima (não é um parser de .ovpn): só garante que não é lixo/
// outro tipo de arquivo antes de sobrescrever a config que o openvpn usa.
async function saveVpnConfig(repoRoot, content) {
  const texto = String(content || '');
  if (!texto.trim()) throw new Error('arquivo vazio');
  if (!/^\s*client\b/m.test(texto) || !/^\s*remote\s+\S+/m.test(texto)) {
    throw new Error('não parece um .ovpn válido (faltam as diretivas "client"/"remote")');
  }
  const dest = vpnConfigPath(repoRoot);
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  await fs.promises.writeFile(dest, texto, { mode: 0o600 });
  return { path: dest };
}

module.exports = {
  run,
  wifiScan,
  wifiConnections,
  wifiConnect,
  connectionUp,
  connectionDelete,
  getInterfaces,
  reboot,
  getVersion,
  getIpConfig,
  setIpDhcp,
  setIpStatic,
  saveVpnConfig,
};
