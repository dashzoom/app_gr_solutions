'use strict';

const test = require('node:test');
const assert = require('node:assert');
const {
  criarTrocaHostname, validar, hostsComNome, rcLocalSemHostname, cookiesDoNome, padraoPorMac,
} = require('../src/core/hostname');
const { createActions } = require('../src/core/actions');

// Sistema de arquivos falso: arquivos (texto), links simbólicos e donos.
function fsFalso(arquivos, links = {}) {
  const donos = {};
  const enoent = (p) => Object.assign(new Error(`ENOENT ${p}`), { code: 'ENOENT' });
  return {
    arquivos, links, donos,
    readFileSync: (p) => { if (!(p in arquivos)) throw enoent(p); return arquivos[p]; },
    writeFileSync: (p, t) => { arquivos[p] = String(t); },
    statSync: (p) => { if (!(p in arquivos)) throw enoent(p); return { uid: 1000, gid: 1000 }; },
    lstatSync: (p) => { if (!(p in links)) throw enoent(p); return { uid: 1000, gid: 1000 }; },
    readlinkSync: (p) => { if (!(p in links)) throw enoent(p); return links[p]; },
    unlinkSync: (p) => { delete links[p]; },
    symlinkSync: (alvo, p) => { links[p] = alvo; },
    chownSync: (p, u, g) => { donos[p] = `${u}:${g}`; },
    lchownSync: (p, u, g) => { donos[p] = `${u}:${g}`; },
  };
}

const XAUTH_DASHZOOM = [
  'linaro-alip/unix:0  MIT-MAGIC-COOKIE-1  abcf',
  'dashzoom-38ba80a353c8/unix:0  MIT-MAGIC-COOKIE-1  20e5',
].join('\n');

function montar({ hostnamectlFalha = false, arquivos, links } = {}) {
  let nome = 'dashzoom-38ba80a353c8';
  const comandos = [];
  const fs = fsFalso(arquivos || {
    '/etc/hosts': '127.0.0.1\tlocalhost\n127.0.1.1 dashzoom-38ba80a353c8\n',
    '/etc/rc.local': '#!/bin/sh\nhostname linaro-alip\nexit 0\n',
    '/home/dashzoom/.Xauthority': 'bin',
  }, links || {
    '/home/dashzoom/.config/chromium/SingletonLock': 'dashzoom-38ba80a353c8-20936',
  });
  const run = async (cmd, args) => {
    comandos.push([cmd, ...args].join(' '));
    if (cmd === 'hostnamectl') {
      if (hostnamectlFalha) throw new Error('sem dbus');
      nome = args[1];
      return '';
    }
    if (cmd === 'hostname') { nome = args[0]; return ''; }
    if (cmd === 'xauth' && args[2] === 'list') return args[1] === '/home/dashzoom/.Xauthority' ? XAUTH_DASHZOOM : '';
    return '';
  };
  const deps = { fs, run, hostname: () => nome, homes: () => ['/root', '/home/dashzoom', '/home/linaro'] };
  const avisos = [];
  const log = { info: () => {}, warn: (_e, t) => avisos.push(t) };
  return { troca: criarTrocaHostname({ deps, log }), fs, comandos, avisos, nome: () => nome };
}

test('validar: padrão I9', () => {
  assert.strictEqual(validar(' dashzoom-linha-3 '), 'dashzoom-linha-3');
  assert.strictEqual(validar('a'), 'a');
  assert.strictEqual(validar('a'.repeat(63)), 'a'.repeat(63));
  for (const ruim of ['', 'Dashzoom', '-abc', 'abc-', 'a_b', 'a b', 'a.b', 'ç', 'a'.repeat(64), 'a;reboot']) {
    assert.throws(() => validar(ruim), undefined, ruim);
  }
});

test('hostsComNome troca ou acrescenta o 127.0.1.1', () => {
  assert.strictEqual(hostsComNome('127.0.0.1 localhost\n127.0.1.1 velho\n', 'novo'), '127.0.0.1 localhost\n127.0.1.1\tnovo\n');
  assert.strictEqual(hostsComNome('127.0.0.1 localhost\n', 'novo'), '127.0.0.1 localhost\n127.0.1.1\tnovo\n');
  assert.strictEqual(hostsComNome('127.0.0.1 localhost', 'novo'), '127.0.0.1 localhost\n127.0.1.1\tnovo');
});

test('rcLocalSemHostname comenta só a linha de fábrica', () => {
  assert.strictEqual(rcLocalSemHostname('#!/bin/sh\nexit 0\n'), null);
  assert.strictEqual(rcLocalSemHostname('#!/bin/sh\nhostname linaro-alip\nexit 0\n'), '#!/bin/sh\n# (OEEBox) hostname linaro-alip\nexit 0\n');
});

test('cookiesDoNome acha só o display do nome', () => {
  assert.deepStrictEqual(cookiesDoNome(XAUTH_DASHZOOM, 'dashzoom-38ba80a353c8'),
    [{ display: 'unix:0', protocolo: 'MIT-MAGIC-COOKIE-1', cookie: '20e5' }]);
  assert.deepStrictEqual(cookiesDoNome(XAUTH_DASHZOOM, 'outro'), []);
});

test('trocar: sistema, hosts, rc.local, cookie do X e trava do Chromium', async () => {
  const t = montar();
  const r = await t.troca.trocar('dashzoom-linha-3');
  assert.deepStrictEqual(r, {
    antigo: 'dashzoom-38ba80a353c8', hostname: 'dashzoom-linha-3', mudou: true,
    rc_local: true, cookies_x: 1, travas_chromium: 1,
  });
  assert.strictEqual(t.nome(), 'dashzoom-linha-3');
  assert.ok(t.comandos.includes('hostnamectl set-hostname dashzoom-linha-3'));
  assert.ok(t.comandos.includes('xauth -f /home/dashzoom/.Xauthority add dashzoom-linha-3/unix:0 MIT-MAGIC-COOKIE-1 20e5'));
  assert.match(t.fs.arquivos['/etc/hosts'], /^127\.0\.1\.1\tdashzoom-linha-3$/m);
  assert.doesNotMatch(t.fs.arquivos['/etc/hosts'], /38ba80a353c8/);
  assert.match(t.fs.arquivos['/etc/rc.local'], /^# \(OEEBox\) hostname linaro-alip$/m);
  assert.strictEqual(t.fs.links['/home/dashzoom/.config/chromium/SingletonLock'], 'dashzoom-linha-3-20936');
  assert.strictEqual(t.fs.donos['/home/dashzoom/.Xauthority'], '1000:1000');
  assert.deepStrictEqual(t.avisos, []);
});

test('trocar: mesmo nome não faz nada; nome inválido não roda comando', async () => {
  const t = montar();
  assert.deepStrictEqual(await t.troca.trocar('dashzoom-38ba80a353c8'),
    { antigo: 'dashzoom-38ba80a353c8', hostname: 'dashzoom-38ba80a353c8', mudou: false });
  await assert.rejects(t.troca.trocar('Linha 3'));
  assert.deepStrictEqual(t.comandos, []);
});

test('trocar: sem hostnamectl grava /etc/hostname; Orange sem X e sem rc.local', async () => {
  const t = montar({ hostnamectlFalha: true, arquivos: { '/etc/hosts': '127.0.0.1 localhost\n' }, links: {} });
  const r = await t.troca.trocar('orange-linha-1');
  assert.strictEqual(t.nome(), 'orange-linha-1');
  assert.strictEqual(t.fs.arquivos['/etc/hostname'], 'orange-linha-1\n');
  assert.strictEqual(t.fs.arquivos['/etc/hosts'], '127.0.0.1 localhost\n127.0.1.1\torange-linha-1\n');
  assert.strictEqual(r.rc_local, false);
  assert.strictEqual(r.cookies_x, 0);
  assert.strictEqual(r.travas_chromium, 0);
  assert.strictEqual(t.avisos.length, 1); // o do hostnamectl
});

test('actions.hostnameSet avisa só quando o nome muda', async () => {
  const t = montar();
  const trocas = [];
  const actions = createActions({
    adapter: {}, config: { eth_iface: 'eth0' }, coletor: {}, trocaHostname: t.troca, aoTrocarHostname: (r) => trocas.push(r.hostname),
    lerInterfaces: async () => [{ nome: 'eth0', tipo: 'cabo', mac: '8A:1B:2C:3D:4E:5F' }],
  });
  assert.deepStrictEqual(await actions.hostname(), {
    hostname: 'dashzoom-38ba80a353c8',
    padrao: { hostname: 'dashzoom-8a1b2c3d4e5f', interface: 'eth0', mac: '8A:1B:2C:3D:4E:5F' },
  });
  await actions.hostnameSet('dashzoom-38ba80a353c8');
  await actions.hostnameSet('dashzoom-linha-3');
  assert.deepStrictEqual(trocas, ['dashzoom-linha-3']);
});

test('padraoPorMac: placa configurada, senão a 1ª de cabo; Wi-Fi e MAC zerado não valem', () => {
  const lista = [
    { nome: 'wlan0', tipo: 'wifi', mac: 'AA:AA:AA:AA:AA:AA' },
    { nome: 'eth1', tipo: 'cabo', mac: '11:22:33:44:55:66' },
    { nome: 'eth0', tipo: 'cabo', mac: '8A:1B:2C:3D:4E:5F' },
    { nome: 'tun0', tipo: 'vpn', mac: '' },
  ];
  assert.strictEqual(padraoPorMac(lista, 'eth0').hostname, 'dashzoom-8a1b2c3d4e5f');
  assert.strictEqual(padraoPorMac(lista, 'end0').hostname, 'dashzoom-112233445566');
  assert.strictEqual(validar(padraoPorMac(lista, 'eth0').hostname), 'dashzoom-8a1b2c3d4e5f');
  assert.strictEqual(padraoPorMac([{ nome: 'eth0', tipo: 'cabo', mac: '00:00:00:00:00:00' }], 'eth0'), null);
  assert.strictEqual(padraoPorMac([lista[0], lista[3]], 'eth0'), null);
  assert.strictEqual(padraoPorMac(null, 'eth0'), null);
});

test('actions.hostname: sem ler as interfaces, o padrão vai null', async () => {
  const t = montar();
  const actions = createActions({
    adapter: {}, config: {}, coletor: {}, trocaHostname: t.troca,
    lerInterfaces: async () => { throw new Error('sem ip'); },
  });
  assert.deepStrictEqual(await actions.hostname(), { hostname: 'dashzoom-38ba80a353c8', padrao: null });
});
