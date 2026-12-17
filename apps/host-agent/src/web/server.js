'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const express = require('express');
const config = require('../config');
const log = require('../log');
const auth = require('./auth');
const { render } = require('./render');

const PUBLIC = path.join(__dirname, '..', '..', 'public');

function start(actions) {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(express.static(PUBLIC));

  // Públicas: health check (kiosk/monitoramento) e login.
  app.get('/health', (_req, res) => {
    res.json({ ok: true, device_id: config.device_id, uptime_s: Math.floor(process.uptime()) });
  });

  app.get('/login', (_req, res) => res.send(render('login', {})));

  app.post('/login', (req, res) => {
    const token = auth.login(req.body.username, req.body.password);
    if (!token) return res.status(401).send(render('login', { erro: 'Usuário ou senha inválidos.' }));
    res.setHeader('Set-Cookie', auth.cookieHeader(token));
    res.redirect('/');
  });

  // A partir daqui, toda rota exige sessão válida (auth.requireAuth BLOQUEIA
  // de verdade — ver src/web/auth.js).
  app.use(auth.requireAuth);

  app.post('/logout', (_req, res) => {
    res.setHeader('Set-Cookie', auth.clearCookieHeader());
    res.redirect('/login');
  });

  app.get('/', (req, res) => {
    res.send(render('dashboard', {
      device_id: config.device_id,
      host_platform: config.host_platform,
      username: req.user.username,
      ...actions.plataforma(),
    }));
  });

  app.post('/api/senha', (req, res) => {
    const { atual, nova, confirmacao } = req.body;
    if (nova !== confirmacao) return res.status(400).json({ ok: false, message: 'a confirmação não confere com a nova senha' });
    try {
      const token = auth.changePassword(req.user.username, atual, nova);
      res.setHeader('Set-Cookie', auth.cookieHeader(token));
      log.info('web', `senha do ${req.user.username} alterada`);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ ok: false, message: err.message });
    }
  });

  app.get('/api/status', async (_req, res) => {
    res.json({
      ok: true,
      device_id: config.device_id,
      host_platform: config.host_platform,
      version: await actions.version(),
      uptime_s: Math.floor(process.uptime()),
    });
  });

  app.get('/api/interfaces', async (_req, res) => {
    try {
      res.json({ ok: true, data: await actions.interfaces() });
    } catch (err) {
      res.status(500).json({ ok: false, message: err.message });
    }
  });

  // Coleta do hardware na hora (a mesma que vai ao broker local; leva ~1 s)
  app.get('/api/hardware', async (_req, res) => {
    try {
      res.json({ ok: true, data: await actions.hardware() });
    } catch (err) {
      res.status(500).json({ ok: false, message: err.message });
    }
  });

  // Hostname do equipamento (D7): nome atual e troca
  app.get('/api/hostname', async (_req, res) => {
    res.json({ ok: true, data: await actions.hostname() });
  });

  app.post('/api/hostname', async (req, res) => {
    try {
      res.json({ ok: true, data: await actions.hostnameSet(req.body.hostname) });
    } catch (err) {
      res.status(400).json({ ok: false, message: err.message });
    }
  });

  app.get('/api/wifi/scan', async (_req, res) => {
    try {
      res.json({ ok: true, data: await actions.wifiScan() });
    } catch (err) {
      res.status(500).json({ ok: false, message: err.message });
    }
  });

  app.get('/api/wifi/connections', async (_req, res) => {
    try {
      res.json({ ok: true, data: await actions.wifiConnections() });
    } catch (err) {
      res.status(500).json({ ok: false, message: err.message });
    }
  });

  app.post('/api/wifi/connections/up', async (req, res) => {
    try {
      res.json({ ok: true, data: await actions.wifiConnectionUp(req.body.name) });
    } catch (err) {
      res.status(400).json({ ok: false, message: err.message });
    }
  });

  app.post('/api/wifi/connections/delete', async (req, res) => {
    try {
      res.json({ ok: true, data: await actions.wifiConnectionDelete(req.body.name) });
    } catch (err) {
      res.status(400).json({ ok: false, message: err.message });
    }
  });

  app.post('/api/wifi/connect', async (req, res) => {
    try {
      const out = await actions.wifiConnect(req.body.ssid, req.body.psk);
      res.json({ ok: true, data: out });
    } catch (err) {
      res.status(400).json({ ok: false, message: err.message });
    }
  });

  app.get('/api/services', async (_req, res) => {
    try {
      res.json({ ok: true, data: await actions.services() });
    } catch (err) {
      res.status(500).json({ ok: false, message: err.message });
    }
  });

  app.get('/api/service/status', async (req, res) => {
    res.json(await actions.serviceStatus(req.query.name));
  });

  app.post('/api/service/restart', async (req, res) => {
    res.json(await actions.serviceRestart(req.body.name));
  });

  app.post('/api/reboot', async (_req, res) => {
    res.json({ ok: true, message: await actions.reboot() });
  });


  // VPN (só onde a plataforma tem): estado e troca de usuário e senha. Nunca
  // devolve nem registra as credenciais.
  app.get('/api/vpn', async (_req, res) => {
    try {
      res.json({ ok: true, data: await actions.vpnInfo() });
    } catch (err) {
      res.status(400).json({ ok: false, message: err.message });
    }
  });

  app.post('/api/vpn/credenciais', async (req, res) => {
    try {
      const r = await actions.vpnCredenciais(req.body.usuario, req.body.senha);
      log.info('web', `credenciais da VPN trocadas por ${req.user.username}: ${r.message}`);
      res.json({ ok: true, data: r });
    } catch (err) {
      log.warn('web', `troca das credenciais da VPN: ${err.message}`);
      res.status(400).json({ ok: false, message: err.message });
    }
  });

  // Internet para a rede local (NAT da WAN), só onde a plataforma tem.
  app.get('/api/nat', async (_req, res) => {
    try {
      res.json({ ok: true, data: await actions.natInfo() });
    } catch (err) {
      res.status(400).json({ ok: false, message: err.message });
    }
  });

  app.post('/api/nat', async (req, res) => {
    try {
      const r = await actions.natDefinir(req.body.ligado);
      log.info('web', `internet para a rede local ${r.ligado ? 'ligada' : 'desligada'} por ${req.user.username}`);
      res.json({ ok: true, data: r });
    } catch (err) {
      log.warn('web', `internet para a rede local: ${err.message}`);
      res.status(400).json({ ok: false, message: err.message });
    }
  });

  // :iface é um nome LÓGICO ('wifi'|'eth'|'eth2'), nunca o device real — ver
  // NET_IFACES em core/actions.js.
  app.get('/api/network/:iface', async (req, res) => {
    try {
      res.json({ ok: true, data: await actions.networkGet(req.params.iface) });
    } catch (err) {
      res.status(400).json({ ok: false, message: err.message });
    }
  });

  app.post('/api/network/:iface/dhcp', async (req, res) => {
    try {
      res.json({ ok: true, data: await actions.networkSetDhcp(req.params.iface) });
    } catch (err) {
      res.status(400).json({ ok: false, message: err.message });
    }
  });

  app.post('/api/network/:iface/static', async (req, res) => {
    try {
      const { address, gateway, dns } = req.body;
      res.json({ ok: true, data: await actions.networkSetStatic(req.params.iface, { address, gateway, dns }) });
    } catch (err) {
      res.status(400).json({ ok: false, message: err.message });
    }
  });

  const { server, proto, porta } = criarServidor(app);
  server.listen(porta, () => log.info('web', `Express ouvindo em ${proto}://0.0.0.0:${porta}`));
  return { server };
}

// Mesmo padrão do oee_box_dashzoom/src/web/server.js: HTTPS por padrão, cai
// pro HTTP puro (config.agent_port) se TLS_ENABLED=false ou o cert falhar.
function criarServidor(app) {
  const { tls } = config;
  if (tls.enabled) {
    try {
      const opcoes = { key: fs.readFileSync(tls.key_path), cert: fs.readFileSync(tls.cert_path) };
      return { server: https.createServer(opcoes, app), proto: 'https', porta: tls.port };
    } catch (err) {
      log.error('web', `HTTPS habilitado mas falhou ao ler cert/key (${err.message}) — usando HTTP`);
    }
  }
  return { server: http.createServer(app), proto: 'http', porta: config.agent_port };
}

module.exports = { start };
