'use strict';

const mqtt = require('mqtt');
const config = require('../config');
const log = require('../log');

// Mesmo protocolo do agent.sh original: device/<id>/cmd/<ação> (comando) →
// device/<id>/res/<ação> (resposta, stdout/JSON). Mantido por compatibilidade
// com quem já publica nesses tópicos (debug manual via mosquitto_pub, etc.).
const CMD_BASE = `device/${config.device_id}/cmd`;
const RES_BASE = `device/${config.device_id}/res`;

// Hardware do equipamento (D6): retido, no tópico da estação (ou da unidade,
// no IOT2050), que sobe para a unidade pela bridge. Coleta ao conectar no
// broker, a cada 15 min e quando alguém publicar em .../coletar (não retido).
const { unidade, estacao } = config.envase;
const TOPICO_HARDWARE = unidade && estacao
  ? `u/${unidade}/e/${estacao}/agente/hardware`
  : unidade ? `u/${unidade}/agente/hardware` : `device/${config.device_id}/hardware`;
const TOPICO_COLETAR = `${TOPICO_HARDWARE}/coletar`;
const INTERVALO_HARDWARE_MS = 15 * 60 * 1000;
const INTERVALO_VPN_MS = 30 * 1000;

function start(actions, coletor) {
  const { url, user, pass } = config.mqtt_local;
  const client = mqtt.connect(url, {
    username: user,
    password: pass,
    reconnectPeriod: 5000,
    clientId: `host-agent-${config.device_id}-${process.pid}`,
  });

  // Uma coleta por vez: pedidos que chegam durante uma coleta usam a mesma.
  let emColeta = null;
  function publicarHardware(motivo) {
    if (emColeta) return emColeta;
    emColeta = coletor.coletar()
      .then((msg) => new Promise((resolve) => {
        client.publish(TOPICO_HARDWARE, JSON.stringify(msg), { qos: 1, retain: true }, (err) => {
          if (err) log.error('mqtt:agent', `hardware (${motivo}): falha ao publicar: ${err.message}`);
          else log.info('mqtt:agent', `hardware publicado (${motivo})`);
          resolve(msg);
        });
      }))
      .catch((err) => log.error('mqtt:agent', `hardware (${motivo}): falha na coleta: ${err.message}`))
      .finally(() => { emColeta = null; });
    return emColeta;
  }

  client.on('connect', () => {
    log.info('mqtt:agent', `conectado em ${url}`);
    client.subscribe([`${CMD_BASE}/#`, TOPICO_COLETAR], (err) => {
      if (err) log.error('mqtt:agent', `falha ao assinar: ${err.message}`);
      else log.info('mqtt:agent', `assinando ${CMD_BASE}/# e ${TOPICO_COLETAR}`);
    });
    // a cada (re)conexão: o broker pode ter reiniciado e perdido a retida
    publicarHardware('conexão');
  });

  setInterval(() => publicarHardware('15 min'), INTERVALO_HARDWARE_MS);
  coletor.conferirVpn();
  setInterval(() => coletor.conferirVpn(), INTERVALO_VPN_MS);

  client.on('message', async (topic, payload) => {
    if (topic === TOPICO_COLETAR) {
      publicarHardware('pedido');
      return;
    }
    const action = topic.slice(CMD_BASE.length + 1);
    let body = {};
    try {
      body = payload.length ? JSON.parse(payload.toString()) : {};
    } catch {
      body = {};
    }
    log.info('mqtt:agent', `cmd: ${action}`);
    const result = await dispatch(action, body, actions);
    client.publish(`${RES_BASE}/${action}`, JSON.stringify(result));
  });

  client.on('reconnect', () => log.warn('mqtt:agent', 'reconectando…'));
  client.on('error', (err) => log.error('mqtt:agent', err.message));

  return { client, publicarHardware };
}

// Mesmo vocabulário de ações usado pelas rotas web (core/actions.js) — um só
// dispatcher, dois transportes. O alias vpn/restart preserva o nome de ação do
// agent.sh (bash) original.
async function dispatch(action, body, actions) {
  try {
    switch (action) {
      case 'wifi/scan': return { ok: true, data: await actions.wifiScan() };
      case 'wifi/connections': return { ok: true, data: await actions.wifiConnections() };
      case 'wifi/connections/up': return { ok: true, data: await actions.wifiConnectionUp(body.name) };
      case 'wifi/connections/delete': return { ok: true, data: await actions.wifiConnectionDelete(body.name) };
      case 'wifi/connect': return { ok: true, data: await actions.wifiConnect(body.ssid, body.psk) };
      case 'interfaces': return { ok: true, data: await actions.interfaces() };
      case 'version': return { ok: true, data: await actions.version() };
      case 'reboot': return { ok: true, data: await actions.reboot() };
      case 'hostname': return { ok: true, data: await actions.hostname() };
      case 'hostname/set': return { ok: true, data: await actions.hostnameSet(body.hostname) };
      case 'service/status': return await actions.serviceStatus(body.name);
      case 'service/restart': return await actions.serviceRestart(body.name);
      case 'services': return { ok: true, data: await actions.services() };
      case 'vpn/restart': return await actions.serviceRestart('vpn');
      case 'network/status': return { ok: true, data: await actions.networkGet(body.iface) };
      case 'network/dhcp': return { ok: true, data: await actions.networkSetDhcp(body.iface) };
      case 'network/static': return { ok: true, data: await actions.networkSetStatic(body.iface, body) };
      default: return { ok: false, message: `ação desconhecida: ${action}` };
    }
  } catch (err) {
    return { ok: false, message: err.message };
  }
}

module.exports = { start, dispatch };
