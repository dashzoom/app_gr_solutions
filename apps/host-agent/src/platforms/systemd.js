'use strict';

// Serviços de uma plataforma (envase): cada adapter declara a sua lista
// { name, unit, rotulo } e daqui saem consultar, reiniciar e listar. Só nomes
// da lista chegam ao systemctl (core/actions.js confere antes).
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileP = promisify(execFile);

function criarServicos(lista, executar = execFileP) {
  const porNome = new Map(lista.map((s) => [s.name, s]));

  async function serviceStatus(name) {
    const s = porNome.get(name);
    if (!s) return { ok: false, message: `serviço desconhecido: ${name}` };
    try {
      const { stdout } = await executar('systemctl', ['is-active', s.unit]);
      return { ok: true, service: s.unit, active: stdout.trim() };
    } catch (err) {
      // `systemctl is-active` sai com código != 0 quando inativo, mas ainda
      // imprime o estado (ex. "inactive"/"failed") no stdout do processo.
      return { ok: true, service: s.unit, active: String(err.stdout || 'unknown').trim() };
    }
  }

  async function serviceRestart(name) {
    const s = porNome.get(name);
    if (!s) return { ok: false, message: `serviço desconhecido: ${name}` };
    await executar('systemctl', ['restart', s.unit]);
    return { ok: true, message: `${s.unit} reiniciado` };
  }

  // Para a tela: só as units instaladas neste equipamento (as da bancada, por
  // exemplo, não existem numa estação de produção).
  async function listarServicos() {
    let saida = '';
    try {
      ({ stdout: saida } = await executar('systemctl', ['show', '-p', 'Id,LoadState', ...lista.map((s) => s.unit)]));
    } catch (err) {
      saida = String(err.stdout || '');
    }
    const carregadas = new Set();
    for (const bloco of saida.split('\n\n')) {
      const id = /^Id=(.+)$/m.exec(bloco);
      if (id && /^LoadState=loaded$/m.test(bloco)) carregadas.add(id[1].trim());
    }
    return lista.filter((s) => carregadas.has(s.unit)).map(({ name, rotulo }) => ({ name, rotulo }));
  }

  return { nomes: lista.map((s) => s.name), serviceStatus, serviceRestart, listarServicos };
}

module.exports = { criarServicos };
