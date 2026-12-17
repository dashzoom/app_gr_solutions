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
    nat: true,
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
    nat: false,
  });
  assert.throws(() => a.networkGet('eth2'), /interface não permitida: eth2/);
  await assert.rejects(a.vpnInfo(), /não tem VPN/);
  await assert.rejects(a.natDefinir(true), /não compartilha a internet/);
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

// NAT: o arquivo num diretório temporário; o nft falso guarda o estado (a
// liberação em lan_internet e a tabela do NAT) como o kernel faria. O
// ip_forward fica em 1 o tempo todo: a chave não pode mexer nele (VPN).
function montarNat({ nftCheckFalha = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nat-'));
  const arquivos = {
    nft: path.join(dir, 'nftables.d', 'envase-nat.nft'),
    forward: path.join(dir, 'ip_forward'),
  };
  fs.writeFileSync(arquivos.forward, '1\n');
  const estado = { tabela: false, liberado: false, comandos: [] };
  const executar = async (cmd, args) => {
    estado.comandos.push([cmd, ...args].join(' '));
    const c = args.join(' ');
    if (args[0] === '-c') { if (nftCheckFalha) throw new Error('nft: erro de sintaxe'); }
    else if (args[0] === '-f') { estado.tabela = true; estado.liberado = true; }
    else if (c === 'flush chain inet filter lan_internet') estado.liberado = false;
    else if (c === 'delete table ip envase_nat') estado.tabela = false;
    else if (c === 'list table ip envase_nat') { if (!estado.tabela) throw new Error('No such file or directory'); }
    else if (c === 'list chain inet filter lan_internet') {
      return `table inet filter {\n\tchain lan_internet {\n${estado.liberado ? '\t\taccept\n' : ''}\t}\n}`;
    }
    return '';
  };
  const a = createActions({ adapter: iot2050, config: CONFIG, natArquivos: arquivos, executar });
  return { a, arquivos, estado };
}

test('NAT: só firewall (liberação em lan_internet e masquerade pela eno2); o ip_forward não muda', async () => {
  const { a, arquivos, estado } = montarNat();
  assert.deepStrictEqual(await a.natInfo(), {
    ligado: false, liberado: false, tabela: false, forward: true, ativo: false, wan: 'eno2', lan: 'eno1',
  });
  const ligado = await a.natDefinir(true);
  assert.strictEqual(ligado.ativo, true);
  const regras = fs.readFileSync(arquivos.nft, 'utf8');
  assert.match(regras, /^flush chain inet filter lan_internet$/m);
  assert.match(regras, /chain lan_internet \{\n\s+accept\n/);
  assert.match(regras, /oifname "eno2" masquerade/);
  assert.match(regras, /^delete table ip envase_nat$/m);
  assert.ok(estado.comandos.indexOf(`nft -c -f ${arquivos.nft}.novo`) < estado.comandos.indexOf(`nft -f ${arquivos.nft}`));

  const desligado = await a.natDefinir(false);
  assert.deepStrictEqual(
    { ligado: desligado.ligado, liberado: desligado.liberado, tabela: desligado.tabela, forward: desligado.forward },
    { ligado: false, liberado: false, tabela: false, forward: true },
  );
  assert.ok(!fs.existsSync(arquivos.nft));
  assert.ok(!estado.comandos.some((c) => c.startsWith('sysctl')));
  assert.strictEqual(fs.readFileSync(arquivos.forward, 'utf8'), '1\n');
});

test('NAT: regra que o nft recusa não é gravada; só aceita booleano', async () => {
  const { a, arquivos, estado } = montarNat({ nftCheckFalha: true });
  await assert.rejects(a.natDefinir(true), /erro de sintaxe/);
  assert.ok(!fs.existsSync(arquivos.nft) && !fs.existsSync(`${arquivos.nft}.novo`));
  assert.ok(!estado.comandos.some((c) => c === `nft -f ${arquivos.nft}`));
  await assert.rejects(a.natDefinir('false'), /true ou false/);
  const outra = createActions({ adapter: iot2050, config: { ...CONFIG, eth2_iface: 'eno2;reboot' }, natArquivos: arquivos, executar: async () => '' });
  await assert.rejects(outra.natDefinir(true), /interface inválida/);
});
