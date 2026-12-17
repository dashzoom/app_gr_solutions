'use strict';

const fs = require('fs');
const path = require('path');

// Carrega o .env sem dependência externa (mesmo loader de
// oee_box_dashzoom/src/config/index.js). Variáveis já presentes no ambiente
// têm precedência (útil para systemd). O .env é opcional.
function loadDotenv(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const rawLine of raw.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

// No envase o arquivo fica fora do app (sobrevive às atualizações):
// AGENT_ENV_PATH=/etc/envase/host-agent.env, no envase-host-agent.service.
const ENV_PATH = process.env.AGENT_ENV_PATH || path.resolve(__dirname, '../../.env');
loadDotenv(ENV_PATH);

function num(v, def) {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

function str(v) {
  return v && v.length ? v : undefined;
}

function bool(v) {
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}

// Chaves sem default sensato — ausência derruba o boot com erro claro, em vez
// de cair num default inseguro (era exatamente o problema do WEB_SECRET/
// WEB_USER/WEB_PASS do oee_box_dashzoom, que este agente não deve repetir).
function required(name) {
  const v = process.env[name];
  if (!v) {
    // eslint-disable-next-line no-console
    console.error(`ERRO: defina ${name} em ${ENV_PATH}`);
    process.exit(1);
  }
  return v;
}

const config = {
  device_id: required('DEVICE_ID'),
  // Seleciona o adaptador em src/platforms/ — sem default (ver src/platforms/index.js).
  host_platform: required('HOST_PLATFORM'),
  // Raiz do app do envase (/userdata/envase/app na IHM): arquivo VERSAO, git
  // no notebook e o disco de dados na coleta do hardware.
  repo_root: path.resolve(__dirname, '..', '..', '..', '..'),

  // Identidade no envase (de /etc/envase/estacao.env): o hardware sai no
  // tópico da estação (u/<unidade>/e/<estacao>/agente/hardware) ou, sem
  // estação (IOT2050), no da unidade.
  envase: {
    unidade: str(process.env.UNIDADE),
    estacao: str(process.env.ESTACAO),
  },

  // Usada só se HTTPS_ENABLED=false (fallback HTTP puro — ver web/server.js).
  agent_port: num(process.env.AGENT_PORT, 4006),
  wifi_iface: process.env.AGENT_WIFI_IFACE || 'wlan0',
  eth_iface: process.env.AGENT_ETH_IFACE || 'eth0',
  // Segunda placa cabeada (IOT2050: eno2, a da internet); vazio = o padrão da plataforma.
  eth2_iface: str(process.env.AGENT_ETH2_IFACE),

  // HTTPS (cert self-signed — ver certs/). Padrão habilitado, porta 8443 —
  // mesmo padrão HTTPS do oee_box_dashzoom (:443) e do node_red_dashzoom (:1880).
  tls: {
    enabled: bool(process.env.HTTPS_ENABLED ?? 'true'),
    cert_path: process.env.TLS_CERT_PATH || './certs/cert.pem',
    key_path: process.env.TLS_KEY_PATH || './certs/key.pem',
    port: num(process.env.HTTPS_PORT, 8443),
  },

  mqtt_local: {
    url: process.env.MQTT_LOCAL_URL || 'mqtt://localhost:1883',
    user: str(process.env.MQTT_LOCAL_USER),
    pass: str(process.env.MQTT_LOCAL_PASS),
  },

  auth: {
    // Onde auth.changePassword() regrava AGENT_PASSWORD_HASH.
    env_path: ENV_PATH,
    user: required('AGENT_USER'),
    password_hash: required('AGENT_PASSWORD_HASH'),
    secret: required('AGENT_SECRET'),
    session_ttl_s: num(process.env.AGENT_SESSION_TTL_S, 28800),
  },
};

module.exports = config;
