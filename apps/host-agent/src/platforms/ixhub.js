'use strict';

// Adapter para o display IXHUB (kernel Android/Rockchip, sem Docker — tudo
// roda via systemd nativo). Único lugar que sabe os nomes reais das units.
const { execFile } = require('child_process');
const { promisify } = require('util');
const { serialDoSoc } = require('../core/hardware');

const execFileP = promisify(execFile);

const SERVICE_UNITS = {
  app: 'oeebox.service',
  conector: 'oeebox-conector.service',
  vpn: 'oeebox-vpn.service',
  mqtt: 'mosquitto.service',
};

async function serviceStatus(logicalName) {
  const unit = SERVICE_UNITS[logicalName];
  if (!unit) return { ok: false, message: `serviço desconhecido: ${logicalName}` };
  try {
    const { stdout } = await execFileP('systemctl', ['is-active', unit]);
    return { ok: true, service: unit, active: stdout.trim() };
  } catch (err) {
    // `systemctl is-active` sai com código != 0 quando inativo, mas ainda
    // imprime o estado (ex. "inactive"/"failed") no stdout do processo.
    return { ok: true, service: unit, active: String(err.stdout || 'unknown').trim() };
  }
}

async function serviceRestart(logicalName) {
  const unit = SERVICE_UNITS[logicalName];
  if (!unit) return { ok: false, message: `serviço desconhecido: ${logicalName}` };
  await execFileP('systemctl', ['restart', unit]);
  return { ok: true, message: `${unit} reiniciado` };
}

// Coleta do hardware (core/hardware.js, D6): o que é desta placa.
//   serial: device tree / Serial do /proc/cpuinfo (RK3568: 38ba80a353c83cd5)
//   units: o que entra em "servicos" — as que não existem na tela ficam de fora
//     (openvpn@dashzoom = VPN das telas migradas do sistema antigo;
//      oeebox-leitores = QR/RFID da 8")
//   temperaturas: as zonas como vêm (soc-thermal, gpu-thermal)
const hardware = {
  serial: serialDoSoc,
  units: [
    'oeebox.service', 'oeebox-conector.service', 'oeebox-agent.service', 'mosquitto.service',
    'oeebox-vpn.service', 'openvpn@dashzoom.service', 'oeebox-leitores.service',
  ],
};

module.exports = { name: 'ixhub', serviceStatus, serviceRestart, hardware };
