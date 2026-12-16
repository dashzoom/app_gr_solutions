'use strict';

// Coleta do hardware (core/hardware.js) com arquivos e comandos falsos:
// IXHUB (dados reais da .129), Orange Pi PC+, sem Wi-Fi, sem VPN, sem serial.
const { test } = require('node:test');
const assert = require('node:assert');
const hardware = require('../src/core/hardware');
const ixhub = require('../src/platforms/ixhub');
const iot2050 = require('../src/platforms/iot2050');

const IP_IXHUB = [
  { ifname: 'lo', link_type: 'loopback', flags: ['LOOPBACK', 'UP', 'LOWER_UP'], addr_info: [{ family: 'inet', local: '127.0.0.1' }] },
  { ifname: 'eth0', link_type: 'ether', address: '2e:24:fd:11:22:33', flags: ['NO-CARRIER', 'BROADCAST', 'MULTICAST', 'UP'], operstate: 'DOWN', addr_info: [] },
  { ifname: 'wlan0', link_type: 'ether', address: '54:01:4a:4c:45:01', flags: ['BROADCAST', 'MULTICAST', 'UP', 'LOWER_UP'], operstate: 'UP',
    addr_info: [{ family: 'inet', local: '192.168.100.129' }, { family: 'inet6', local: 'fe80::1' }] },
  { ifname: 'ip6tnl0', link_type: 'tunnel6', flags: ['NOARP'], addr_info: [] },
  { ifname: 'tun0', link_type: 'none', flags: ['POINTOPOINT', 'UP', 'LOWER_UP'], operstate: 'UNKNOWN', addr_info: [{ family: 'inet', local: '172.16.0.3' }] },
  { ifname: 'docker0', link_type: 'ether', address: '02:42:00:00:00:01', flags: ['UP'], addr_info: [{ family: 'inet', local: '172.17.0.1' }] },
];

const SYSTEMCTL = [
  'Id=oeebox.service\nLoadState=loaded\nActiveState=active\nNRestarts=0',
  'Id=oeebox-conector.service\nLoadState=loaded\nActiveState=active\nNRestarts=2',
  'Id=oeebox-agent.service\nLoadState=loaded\nActiveState=active\nNRestarts=0',
  'Id=mosquitto.service\nLoadState=loaded\nActiveState=active\nNRestarts=0',
  'Id=oeebox-vpn.service\nLoadState=loaded\nActiveState=active\nNRestarts=1',
  'Id=openvpn@dashzoom.service\nLoadState=not-found\nActiveState=inactive\nNRestarts=0',
  'Id=oeebox-leitores.service\nLoadState=not-found\nActiveState=inactive\nNRestarts=0',
].join('\n\n');

const ARQUIVOS_IXHUB = {
  '/proc/device-tree/serial-number': '38ba80a353c83cd5\0',
  '/proc/device-tree/model': 'Rockchip RK3568 IXP LP4 V10 Board\0',
  '/proc/cpuinfo': 'processor\t: 0\nSerial\t\t: 38ba80a353c83cd5\n',
  '/etc/machine-id': '50cc4ae360b64010bc4cf74d5b4c69b6\n',
  '/etc/os-release': 'PRETTY_NAME="Debian GNU/Linux 11 (bullseye)"\nNAME="Debian GNU/Linux"\n',
  '/proc/sys/kernel/osrelease': '5.10.198\n',
  '/sys/class/thermal/thermal_zone0/type': 'soc-thermal\n',
  '/sys/class/thermal/thermal_zone0/temp': '50625\n',
  '/sys/class/thermal/thermal_zone1/type': 'gpu-thermal\n',
  '/sys/class/thermal/thermal_zone1/temp': '45000\n',
  '/proc/meminfo': 'MemTotal:        4000768 kB\nMemFree:          100000 kB\nMemAvailable:    3334144 kB\n',
  '/proc/self/mounts': '/dev/root / ext4 rw 0 0\nproc /proc proc rw 0 0\n/dev/mmcblk0p8 /userdata ext4 rw 0 0\n',
};

// /proc/stat muda entre as duas leituras do cpu_pct: 25 de 100 ocupados
function procStat() {
  let n = 0;
  return () => {
    n += 1;
    return n === 1 ? 'cpu  100 0 100 700 100 0 0 0 0 0\n' : 'cpu  115 0 110 770 105 0 0 0 0 0\n';
  };
}

function montar({ arquivos, comandos, adapter = ixhub, repoRoot = '/userdata/oeebox', realpath = (p) => p, semProcStat = false }) {
  const stat = procStat();
  const ler = (f) => (f === '/proc/stat' && !semProcStat ? stat() : (f in arquivos ? arquivos[f] : null));
  const listar = (pasta) => {
    const nomes = new Set();
    for (const f of Object.keys(arquivos)) {
      if (f.startsWith(`${pasta}/`)) nomes.add(f.slice(pasta.length + 1).split('/')[0]);
    }
    return [...nomes];
  };
  const executar = async (cmd, args) => {
    const chave = `${cmd} ${args.join(' ')}`;
    for (const [prefixo, saida] of Object.entries(comandos)) {
      if (chave.startsWith(prefixo)) {
        if (saida instanceof Error) throw saida;
        return typeof saida === 'function' ? saida(args) : saida;
      }
    }
    throw new Error(`${cmd}: falhou`);
  };
  let agora = 1765540000000;
  const deps = {
    ler, listar, executar, realpath,
    statfs: async (p) => {
      if (p === '/') return { bsize: 4096, blocks: 1546496, bfree: 602880 }; // 6041 MB, 3686 usados
      if (p === '/userdata') return { bsize: 4096, blocks: 6029312, bfree: 5952768 }; // 23552 MB, 299 usados
      throw new Error('sem disco');
    },
    hostname: () => 'dashzoom-38ba80a353c8',
    uptime: () => 480.7,
    nucleos: () => 4,
    carga: () => [2.523, 2.2, 1.19],
    agora: () => agora,
    esperar: async () => {},
  };
  const coletor = hardware.criarColetor({
    adapter,
    repoRoot,
    lerVersao: async () => ({ commit: 'a362661', branch: 'main', instalado: '2026-12-12 17:15' }),
    deps,
  });
  return { coletor, avancar: (ms) => { agora += ms; } };
}

const COMANDOS_IXHUB = {
  'ip -j a': JSON.stringify(IP_IXHUB),
  'ip -j route show default': JSON.stringify([{ dst: 'default', gateway: '192.168.100.1', dev: 'wlan0' }]),
  'nmcli -t -f ACTIVE,SSID,SIGNAL dev wifi list --rescan no': 'no:Lig+ 040\\:2G:97\nyes:Kini:100\nno:Gabriel:65\n',
  'systemctl show': SYSTEMCTL,
};

test('IXHUB: mensagem completa no formato do roteiro', async () => {
  const { coletor } = montar({ arquivos: ARQUIVOS_IXHUB, comandos: COMANDOS_IXHUB });
  const m = await coletor.coletar();
  assert.strictEqual(m.coletado_em, 1765540000000);
  assert.strictEqual(m.adaptador, 'ixhub');
  assert.deepStrictEqual(m.equipamento, {
    id: '38ba80a353c83cd5', origem_id: 'serial', hostname: 'dashzoom-38ba80a353c8',
    modelo: 'Rockchip RK3568 IXP LP4 V10 Board', so: 'Debian GNU/Linux 11 (bullseye)',
    kernel: '5.10.198', uptime_s: 480,
  });
  assert.deepStrictEqual(m.versao, { commit: 'a362661', ramo: 'main', instalado: '2026-12-12 17:15' });
  assert.deepStrictEqual(m.rede, {
    interfaces: [
      { nome: 'eth0', tipo: 'cabo', mac: '2E:24:FD:11:22:33', ipv4: [], estado: 'sem cabo' },
      { nome: 'wlan0', tipo: 'wifi', mac: '54:01:4A:4C:45:01', ipv4: ['192.168.100.129'], estado: 'conectada' },
      { nome: 'tun0', tipo: 'vpn', mac: '', ipv4: ['172.16.0.3'], estado: 'conectada' },
    ],
    gateway: '192.168.100.1',
    vpn_ip: '172.16.0.3',
    wifi: { ssid: 'Kini', sinal: 100 },
  });
  assert.deepStrictEqual(m.recursos, {
    cpu_nucleos: 4, carga: [2.52, 2.2, 1.19], cpu_pct: 25,
    ram_total_mb: 3907, ram_usada_mb: 651,
    discos: [{ ponto: '/', total_mb: 6041, usado_mb: 3686 }, { ponto: '/userdata', total_mb: 23552, usado_mb: 299 }],
    temperaturas_c: { 'soc-thermal': 50.6, 'gpu-thermal': 45 },
  });
  assert.deepStrictEqual(m.servicos, {
    oeebox: { estado: 'active', reinicios: 0 },
    'oeebox-conector': { estado: 'active', reinicios: 2 },
    'oeebox-agent': { estado: 'active', reinicios: 0 },
    mosquitto: { estado: 'active', reinicios: 0 },
    'oeebox-vpn': { estado: 'active', reinicios: 1 },
  });
  assert.deepStrictEqual(m.eventos, { desde: 1765540000000, quedas_vpn: 0 });
  assert.ok(JSON.stringify(m).length < 3000, 'mensagem com menos de 3 KB');
});

test('IOT2050: serial do cpuinfo, dados na mesma partição do /, VPN da unidade', async () => {
  const arquivos = {
    '/proc/cpuinfo': 'processor\t: 0\nHardware\t: Allwinner sun8i Family\nSerial\t\t: 02816b0c4ab0a1b2\n',
    '/proc/device-tree/model': 'SIMATIC IOT2050 Advanced\0',
    '/etc/os-release': 'PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\n',
    '/sys/class/thermal/thermal_zone0/type': 'cpu_thermal\n',
    '/sys/class/thermal/thermal_zone0/temp': '41234\n',
    '/sys/class/thermal/thermal_zone1/type': 'gpu_thermal\n',
    '/sys/class/thermal/thermal_zone1/temp': '',
    '/proc/meminfo': 'MemTotal: 494592 kB\nMemAvailable: 247296 kB\n',
    '/proc/self/mounts': '/dev/mmcblk1p1 / ext4 rw 0 0\n',
  };
  const ip = [
    { ifname: 'eth0', link_type: 'ether', address: '02:81:6b:0c:4a:b0', flags: ['UP', 'LOWER_UP'], operstate: 'UP', addr_info: [{ family: 'inet', local: '192.168.88.237' }] },
    { ifname: 'tun0', link_type: 'none', flags: ['UP', 'LOWER_UP'], operstate: 'UNKNOWN', addr_info: [{ family: 'inet', local: '172.16.0.62' }] },
  ];
  const { coletor } = montar({
    arquivos,
    adapter: iot2050,
    repoRoot: '/opt/envase/app',
    comandos: {
      'ip -j a': JSON.stringify(ip),
      'ip -j route show default': JSON.stringify([{ gateway: '192.168.88.1' }]),
      'nmcli ': new Error('nmcli: falhou'), // sem NetworkManager
      'systemctl show': 'Id=envase-core.service\nLoadState=loaded\nActiveState=active\nNRestarts=0\n\n'
        + 'Id=envase-sync.service\nLoadState=loaded\nActiveState=inactive\nNRestarts=0\n\n'
        + 'Id=openvpn-automazoom.service\nLoadState=loaded\nActiveState=active\nNRestarts=3',
    },
  });
  const m = await coletor.coletar();
  assert.strictEqual(m.adaptador, 'iot2050');
  assert.strictEqual(m.equipamento.id, '02816b0c4ab0a1b2');
  assert.strictEqual(m.equipamento.modelo, 'SIMATIC IOT2050 Advanced');
  assert.strictEqual(m.equipamento.kernel, '');
  assert.deepStrictEqual(m.recursos.discos, [{ ponto: '/', total_mb: 6041, usado_mb: 3686 }]);
  assert.deepStrictEqual(m.recursos.temperaturas_c, { cpu_thermal: 41.2 });
  assert.deepStrictEqual(m.rede.wifi, null);
  assert.strictEqual(m.rede.vpn_ip, '172.16.0.62');
  assert.deepStrictEqual(m.servicos['openvpn-automazoom'], { estado: 'active', reinicios: 3 });
  assert.deepStrictEqual(m.recursos.ram_total_mb, 483);
});

test('sem serial: machine-id; sem os dois: MAC do primeiro cabo', async () => {
  const semSerial = { ...ARQUIVOS_IXHUB };
  delete semSerial['/proc/device-tree/serial-number'];
  semSerial['/proc/cpuinfo'] = 'Serial\t\t: 0000000000000000\n';
  let m = await montar({ arquivos: semSerial, comandos: COMANDOS_IXHUB }).coletor.coletar();
  assert.deepStrictEqual([m.equipamento.id, m.equipamento.origem_id], ['50cc4ae360b64010bc4cf74d5b4c69b6', 'machine-id']);

  delete semSerial['/etc/machine-id'];
  m = await montar({ arquivos: semSerial, comandos: COMANDOS_IXHUB }).coletor.coletar();
  assert.deepStrictEqual([m.equipamento.id, m.equipamento.origem_id], ['2e24fd112233', 'mac']);
});

test('tudo falhando: a mensagem sai mesmo assim, só com o que deu para ler', async () => {
  const { coletor } = montar({ arquivos: {}, comandos: {}, semProcStat: true });
  const m = await coletor.coletar();
  assert.strictEqual(m.equipamento.id, '');
  assert.strictEqual(m.equipamento.hostname, 'dashzoom-38ba80a353c8');
  assert.deepStrictEqual(m.rede, { interfaces: [], gateway: null, vpn_ip: null, wifi: null });
  assert.deepStrictEqual(m.servicos, {});
  assert.deepStrictEqual(m.recursos.temperaturas_c, {});
  assert.strictEqual(m.recursos.cpu_pct, null);
});

test('quedas da VPN: conta quando o tun some, não na primeira leitura', async () => {
  const comandos = { ...COMANDOS_IXHUB };
  const { coletor } = montar({ arquivos: ARQUIVOS_IXHUB, comandos });
  const semVpn = JSON.stringify(IP_IXHUB.filter((i) => i.ifname !== 'tun0'));
  const comVpn = JSON.stringify(IP_IXHUB);

  comandos['ip -j a'] = semVpn; await coletor.conferirVpn(); // 1ª: sem VPN, não conta
  comandos['ip -j a'] = comVpn; await coletor.conferirVpn();
  comandos['ip -j a'] = semVpn; await coletor.conferirVpn(); // caiu: 1
  await coletor.conferirVpn(); // continua fora: não conta de novo
  comandos['ip -j a'] = comVpn; await coletor.conferirVpn();
  comandos['ip -j a'] = semVpn; await coletor.conferirVpn(); // caiu: 2
  comandos['ip -j a'] = new Error('ip: falhou'); await coletor.conferirVpn(); // erro: não muda
  comandos['ip -j a'] = comVpn;
  const m = await coletor.coletar();
  assert.strictEqual(m.eventos.quedas_vpn, 2);
});

// A VPN é da unidade (IOT2050): a estação não tem unit de VPN.
test('quedas da VPN pelo log do OpenVPN (persist-tun: o tun não some)', async () => {
  const comandos = { ...COMANDOS_IXHUB };
  const { coletor } = montar({ arquivos: ARQUIVOS_IXHUB, comandos, adapter: iot2050 });
  // a VPN já estava no ar quando o agente subiu; sem linha nova o journalctl
  // sai com 1 (vira erro): não desliga a leitura
  comandos.journalctl = new Error('journalctl: falhou');
  await coletor.conferirVpn();
  comandos.journalctl = [
    'SIGTERM[hard,] received, process exiting',
    'net_addr_v4_add: 172.16.0.3/16 dev tun0',
    'Initialization Sequence Completed',
    '-- cursor: s=a;i=1',
  ].join('\n');
  await coletor.conferirVpn(); // reconectou: 1
  comandos.journalctl = '-- No entries --\n-- cursor: s=a;i=1';
  await coletor.conferirVpn(); // nada novo
  comandos.journalctl = [
    'Inactivity timeout (--ping-restart), restarting',
    'Initialization Sequence Completed',
    '-- cursor: s=a;i=9',
  ].join('\n');
  await coletor.conferirVpn(); // 2
  comandos.journalctl = new Error('journalctl: falhou'); // nada novo
  await coletor.conferirVpn();
  const m = await coletor.coletar();
  assert.strictEqual(m.eventos.quedas_vpn, 2);
});

test('quedas da VPN pelo log: pede pelo horário do início e depois pelo cursor', async () => {
  const pedidos = [];
  const comandos = { ...COMANDOS_IXHUB };
  comandos.journalctl = (args) => { pedidos.push(args.join(' ')); return '-- cursor: s=a;i=5'; };
  const { coletor } = montar({ arquivos: ARQUIVOS_IXHUB, comandos, adapter: iot2050 });
  await coletor.conferirVpn();
  await coletor.conferirVpn();
  assert.deepStrictEqual(pedidos, [
    '-u openvpn-automazoom.service --since @1765540000 -o cat --no-pager --show-cursor',
    '-u openvpn-automazoom.service --after-cursor=s=a;i=5 -o cat --no-pager --show-cursor',
  ]);
});

test('quedas da VPN pelo log: VPN que sobe depois do agente (boot) não conta', async () => {
  const comandos = { ...COMANDOS_IXHUB };
  comandos['ip -j a'] = JSON.stringify(IP_IXHUB.filter((i) => i.ifname !== 'tun0'));
  comandos.journalctl = '-- No entries --';
  const { coletor } = montar({ arquivos: ARQUIVOS_IXHUB, comandos, adapter: iot2050 });
  await coletor.conferirVpn();
  comandos['ip -j a'] = JSON.stringify(IP_IXHUB);
  comandos.journalctl = 'Initialization Sequence Completed\n-- cursor: s=b;i=2';
  await coletor.conferirVpn();
  const m = await coletor.coletar();
  assert.strictEqual(m.eventos.quedas_vpn, 0);
});

test('auxiliares: nmcli com ":" escapado, ponto de montagem, temperatura repetida', () => {
  assert.deepStrictEqual(hardware.camposNmcli('yes:Rede\\:2G:80'), ['yes', 'Rede:2G', '80']);
  const mounts = '/dev/root / ext4 rw 0 0\n/dev/a /userdata ext4 rw 0 0\n/dev/b /userdata2 ext4 rw 0 0\n';
  const ler = () => mounts;
  assert.strictEqual(hardware.pontoDeMontagem(ler, '/userdata/oeebox'), '/userdata');
  assert.strictEqual(hardware.pontoDeMontagem(ler, '/userdata2'), '/userdata2');
  assert.strictEqual(hardware.pontoDeMontagem(ler, '/opt/oeebox'), '/');
  const arq = {
    '/sys/class/thermal/thermal_zone0/type': 'cpu', '/sys/class/thermal/thermal_zone0/temp': '40000',
    '/sys/class/thermal/thermal_zone10/type': 'cpu', '/sys/class/thermal/thermal_zone10/temp': '42000',
    '/sys/class/thermal/thermal_zone2/type': 'cpu', '/sys/class/thermal/thermal_zone2/temp': '41000',
  };
  const zonas = hardware.zonasTermicas((f) => arq[f], () => ['thermal_zone0', 'thermal_zone10', 'thermal_zone2', 'cooling_device0']);
  assert.deepStrictEqual(zonas, { cpu: 40, 'cpu-2': 41, 'cpu-3': 42 });
});
