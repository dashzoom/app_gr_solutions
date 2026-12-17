'use strict';

// O que muda por plataforma na tela: placas de rede, Wi-Fi e VPN (IOT2050:
// eno1 e eno2, sem Wi-Fi, VPN por usuário e senha com volta automática).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createActions } = require('../src/core/actions');
const ixhub = require('../src/platforms/ixhub');
const iot2050 = require('../src/platforms/iot2050');

const CONFIG = { eth_iface: 'eno1', wifi_iface: 'wlan0', eth2_iface: undefined };

test('IOT2050: duas placas cabeadas, sem Wi-Fi, com VPN', async () => {
  const a = createActions({ adapter: iot2050, config: CONFIG, lerInterfaces: async () => [] });
  assert.deepStrictEqual(a.plataforma(), {
    redes: [
      { logico: 'eth', rotulo: 'Rede local (máquinas e IHMs)', iface: 'eno1' },
      { logico: 'eth2', rotulo: 'Internet', iface: 'eno2' },
    ],
    wifi: false,
    vpn: true,
  });
  await assert.rejects(a.wifiScan(), /não tem Wi-Fi/);
  await assert.rejects(a.wifiConnect('rede', 'x'), /não tem Wi-Fi/);
  assert.throws(() => a.networkGet('wifi'), /interface não permitida: wifi/);
  const outra = createActions({ adapter: iot2050, config: { ...CONFIG, eth2_iface: 'enp1s0' } });
  assert.strictEqual(outra.plataforma().redes[1].iface, 'enp1s0');
});

test('IHM: cabo e Wi-Fi, sem VPN configurável', async () => {
  const a = createActions({ adapter: ixhub, config: { eth_iface: 'eth0', wifi_iface: 'wlan0' } });
  assert.deepStrictEqual(a.plataforma(), {
    redes: [
      { logico: 'eth', rotulo: 'Cabo', iface: 'eth0' },
      { logico: 'wifi', rotulo: 'Wi-Fi', iface: 'wlan0' },
    ],
    wifi: true,
    vpn: false,
  });
  assert.throws(() => a.networkGet('eth2'), /interface não permitida: eth2/);
  await assert.rejects(a.vpnInfo(), /não tem VPN/);
});

// Plataforma falsa: o arquivo num diretório temporário e o túnel que sobe ou
// não depois de cada reinício (roteiro: no ar antes, depois do 1º, do 2º...).
function montarVpn(roteiro, conteudo = 'antigo\nsenha-antiga\n') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vpn-'));
  const arquivo = path.join(dir, 'auth.cfg');
  if (conteudo !== null) fs.writeFileSync(arquivo, conteudo, { mode: 0o600 });
  let reinicios = 0;
  const adapter = {
    ...iot2050,
    vpn: { servico: 'vpn', credenciais: arquivo, tunel: 'tun0' },
    serviceRestart: async () => { reinicios++; return { ok: true }; },
  };
  const lerInterfaces = async () => [{ nome: 'tun0', tipo: 'vpn', ipv4: roteiro[reinicios] ? ['172.16.0.2'] : [] }];
  const a = createActions({ adapter, config: CONFIG, lerInterfaces, vpnEsperaMs: 30, vpnIntervaloMs: 10 });
  return { a, arquivo, reinicios: () => reinicios, ler: () => fs.readFileSync(arquivo, 'utf8') };
}

test('VPN: grava usuário e senha (600), reinicia e confere o túnel', async () => {
  const v = montarVpn([true, true]);
  const r = await v.a.vpnCredenciais('novo', 'senha nova');
  assert.deepStrictEqual(r, { ok: true, no_ar: true, message: 'VPN conectada com o usuário novo.' });
  assert.strictEqual(v.ler(), 'novo\nsenha nova\n');
  assert.strictEqual(fs.statSync(v.arquivo).mode & 0o777, 0o600);
  assert.strictEqual(fs.readFileSync(`${v.arquivo}.anterior`, 'utf8'), 'antigo\nsenha-antiga\n');
  const info = await v.a.vpnInfo();
  assert.strictEqual(info.configurada, true);
  assert.strictEqual(info.no_ar, true);
  assert.ok(!JSON.stringify(info).includes('senha'), 'o estado não leva as credenciais');
});

test('VPN: não conectou com as novas e estava no ar → volta às anteriores', async () => {
  const v = montarVpn([true, false, true]);
  await assert.rejects(v.a.vpnCredenciais('novo', 'errada'), /voltei ao anterior \(conectada de novo\)/);
  assert.strictEqual(v.ler(), 'antigo\nsenha-antiga\n');
  assert.strictEqual(v.reinicios(), 2);
});

test('VPN: já estava fora → guarda as novas e avisa, sem voltar', async () => {
  const v = montarVpn([false, false]);
  const r = await v.a.vpnCredenciais('novo', 'x');
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /já estava fora/);
  assert.strictEqual(v.ler(), 'novo\nx\n');
  assert.strictEqual(v.reinicios(), 1);
});

test('VPN: recusa usuário ou senha inválidos sem tocar no arquivo', async () => {
  const v = montarVpn([true, true]);
  await assert.rejects(v.a.vpnCredenciais('a\nb', 'x'), /usuário inválido/);
  await assert.rejects(v.a.vpnCredenciais(' a', 'x'), /usuário inválido/);
  await assert.rejects(v.a.vpnCredenciais('a', ''), /senha inválida/);
  await assert.rejects(v.a.vpnCredenciais('a', 'x'.repeat(129)), /senha inválida/);
  assert.strictEqual(v.ler(), 'antigo\nsenha-antiga\n');
  assert.strictEqual(v.reinicios(), 0);
});
