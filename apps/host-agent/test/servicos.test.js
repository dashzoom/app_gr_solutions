'use strict';

// Serviços por plataforma (envase): lista de cada adapter, só ela chega ao
// systemctl, e a tela vê só as units instaladas.
const test = require('node:test');
const assert = require('node:assert');
const { criarServicos } = require('../src/platforms/systemd');
const { createActions } = require('../src/core/actions');
const ixhub = require('../src/platforms/ixhub');
const iot2050 = require('../src/platforms/iot2050');

const LISTA = [
  { name: 'core', unit: 'envase-core.service', rotulo: 'Core da estação' },
  { name: 'bancada-clp-simulador', unit: 'envase-bancada-clp-simulador.service', rotulo: 'Bancada: CLP simulado' },
];

function falso(saidas) {
  const chamadas = [];
  const executar = async (cmd, args) => {
    chamadas.push([cmd, ...args].join(' '));
    const r = saidas[args[0]];
    if (r instanceof Error) throw r;
    return { stdout: r || '' };
  };
  return { executar, chamadas };
}

test('lista só as units instaladas (a da bancada fica de fora na produção)', async () => {
  const { executar } = falso({
    show: 'Id=envase-core.service\nLoadState=loaded\n\nId=envase-bancada-clp-simulador.service\nLoadState=not-found\n',
  });
  const s = criarServicos(LISTA, executar);
  assert.deepStrictEqual(await s.listarServicos(), [{ name: 'core', rotulo: 'Core da estação' }]);
});

test('status e reinício pela unit da lista; inativo vem do stdout do erro', async () => {
  const erro = Object.assign(new Error('exit 3'), { stdout: 'inactive\n' });
  const { executar, chamadas } = falso({ 'is-active': erro });
  const s = criarServicos(LISTA, executar);
  assert.deepStrictEqual(await s.serviceStatus('core'), { ok: true, service: 'envase-core.service', active: 'inactive' });
  assert.deepStrictEqual(await s.serviceRestart('core'), { ok: true, message: 'envase-core.service reiniciado' });
  assert.deepStrictEqual(chamadas, ['systemctl is-active envase-core.service', 'systemctl restart envase-core.service']);
});

test('ações: só nomes da plataforma chegam ao adapter', async () => {
  const chamados = [];
  const adapter = {
    nomes: ['core', 'mqtt'],
    serviceStatus: async (n) => { chamados.push(n); return { ok: true }; },
    serviceRestart: async (n) => { chamados.push(n); return { ok: true }; },
    listarServicos: async () => [],
  };
  const actions = createActions({ adapter, config: {}, coletor: {}, trocaHostname: {} });
  assert.deepStrictEqual(await actions.serviceRestart('oeebox'), { ok: false, message: 'serviço não permitido: oeebox' });
  assert.deepStrictEqual(await actions.serviceRestart('vpn'), { ok: false, message: 'serviço não permitido: vpn' });
  await actions.serviceRestart('core');
  assert.deepStrictEqual(chamados, ['core']);
});

test('estação e unidade: listas próprias, VPN só no IOT2050', () => {
  assert.ok(ixhub.nomes.includes('conn-envase') && !ixhub.nomes.includes('vpn'));
  assert.ok(iot2050.nomes.includes('vpn') && !iot2050.nomes.includes('conn-envase'));
  assert.ok(ixhub.hardware.units.includes('envase-host-agent.service'));
});
