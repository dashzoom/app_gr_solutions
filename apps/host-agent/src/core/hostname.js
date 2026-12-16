'use strict';

// Troca do hostname do equipamento (D7). O nome vai para a plataforma no
// heartbeat (o OEE Box lê os.hostname() a cada envio) e na coleta do hardware
// (o agente coleta logo depois de trocar). O DEVICE_ID do agente (tópicos
// device/<id>/cmd) e os certificados HTTPS NÃO mudam: o kiosk abre
// https://localhost (decisão I9 do roteiro docs/roadmap_info_borda.md).
//
// Além do /etc/hostname, o que guarda o nome e quebraria sem reiniciar:
//   - /etc/hosts (127.0.1.1): sem ele, sudo e alguns programas demoram
//     resolvendo o próprio nome;
//   - /etc/rc.local de fábrica de algumas telas roda "hostname <nome>" no boot
//     e desfaria a troca (o instalar-fabrica.sh também tira essa linha);
//   - o cookie do X (~/.Xauthority) é gravado por hostname: um programa que
//     abre janela depois da troca (teclado, kiosk reaberto) não acharia o
//     cookie. Copiamos o cookie do nome antigo para o novo;
//   - a trava do perfil do Chromium (SingletonLock -> <hostname>-<pid>): com o
//     nome novo, o kiosk reaberto acharia o perfil "em uso por outro
//     computador". Apontamos a trava para o nome novo, mesmo pid.
// Depois de um reboot tudo isso é recriado com o nome novo.
const fsReal = require('fs');
const os = require('os');
const path = require('path');

// I9: letras minúsculas, números e hífen, até 63, sem hífen nas pontas
const PADRAO = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const SUGESTAO = 'dashzoom-';

// Nome padrão do equipamento: dashzoom-<MAC da placa cabeada>, sem ":" e em
// minúsculas (dashzoom-8a1b2c3d4e5f). A placa é a configurada (eth_iface,
// padrão eth0); sem ela, a primeira de cabo da lista. `interfaces` = lista
// do resumirInterfaces (hardware.js). null se não há placa de cabo com MAC.
function padraoPorMac(interfaces, preferida) {
  const comMac = (interfaces || []).filter((i) => i.tipo === 'cabo' && /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i.test(i.mac || '')
    && !/^(00:){5}00$/.test(i.mac));
  const placa = comMac.find((i) => i.nome === preferida) || comMac[0];
  if (!placa) return null;
  return { hostname: `${SUGESTAO}${placa.mac.replace(/:/g, '').toLowerCase()}`, interface: placa.nome, mac: placa.mac };
}

function validar(nome) {
  const n = String(nome == null ? '' : nome).trim();
  if (!n) throw new Error('informe o nome');
  if (n.length > 63) throw new Error('o nome tem mais de 63 caracteres');
  if (!PADRAO.test(n)) {
    throw new Error('use só letras minúsculas, números e hífen (sem hífen no começo ou no fim)');
  }
  return n;
}

// /etc/hosts com a linha 127.0.1.1 trocada (ou acrescentada) — texto puro
function hostsComNome(texto, nome) {
  const linhas = String(texto || '').split('\n');
  let achou = false;
  const saida = linhas.map((l) => {
    if (/^127\.0\.1\.1\s/.test(l)) { achou = true; return `127.0.1.1\t${nome}`; }
    return l;
  });
  if (!achou) {
    if (saida.length && saida[saida.length - 1] === '') saida.splice(saida.length - 1, 0, `127.0.1.1\t${nome}`);
    else saida.push(`127.0.1.1\t${nome}`);
  }
  return saida.join('\n');
}

// rc.local sem as linhas "hostname <nome>" de fábrica (comentadas, como o
// instalar-fabrica.sh faz); null se não tem nada para mudar
function rcLocalSemHostname(texto) {
  if (!/^hostname\s/m.test(texto || '')) return null;
  return texto.replace(/^hostname\s/mg, '# (OEEBox) hostname ');
}

// entradas do "xauth list" para <nome>/unix:<display>
function cookiesDoNome(saidaXauth, nome) {
  const out = [];
  for (const linha of String(saidaXauth || '').split('\n')) {
    const [display, protocolo, cookie] = linha.trim().split(/\s+/);
    if (!display || !cookie) continue;
    const i = display.indexOf('/unix:');
    if (i > 0 && display.slice(0, i) === nome) out.push({ display: display.slice(i + 1), protocolo, cookie });
  }
  return out;
}

function depsReais(run) {
  return {
    fs: fsReal,
    run,
    hostname: () => os.hostname(),
    // usuários com sessão gráfica possível: /root e /home/*
    homes: () => {
      let homes = ['/root'];
      try { homes = homes.concat(fsReal.readdirSync('/home').map((u) => path.join('/home', u))); } catch { /* sem /home */ }
      return homes;
    },
  };
}

function criarTrocaHostname({ deps, log }) {
  const { fs, run } = deps;
  const aviso = (texto) => log && log.warn('hostname', texto);

  // troca o nome do sistema: hostnamectl; sem ele (ou se falhar), o arquivo
  // e o comando "hostname", como o primeiro boot dos clones
  async function trocarNoSistema(nome) {
    try {
      await run('hostnamectl', ['set-hostname', nome]);
    } catch (err) {
      aviso(`hostnamectl falhou (${err.message}); gravando /etc/hostname`);
      fs.writeFileSync('/etc/hostname', `${nome}\n`);
      await run('hostname', [nome]);
    }
  }

  function ajustarHosts(nome) {
    let texto = '';
    try { texto = fs.readFileSync('/etc/hosts', 'utf8'); } catch { /* sem hosts: cria */ }
    const novo = hostsComNome(texto, nome);
    if (novo !== texto) fs.writeFileSync('/etc/hosts', novo);
  }

  function ajustarRcLocal() {
    let texto;
    try { texto = fs.readFileSync('/etc/rc.local', 'utf8'); } catch { return false; }
    const novo = rcLocalSemHostname(texto);
    if (novo === null) return false;
    fs.writeFileSync('/etc/rc.local', novo);
    return true;
  }

  // copia o cookie do X do nome antigo para o novo em cada .Xauthority; o
  // xauth regrava o arquivo, então devolve o dono original
  async function copiarCookiesX(antigo, nome) {
    let copiados = 0;
    for (const home of deps.homes()) {
      const arq = path.join(home, '.Xauthority');
      let st;
      try { st = fs.statSync(arq); } catch { continue; }
      try {
        const lista = await run('xauth', ['-f', arq, 'list']);
        for (const c of cookiesDoNome(lista, antigo)) {
          await run('xauth', ['-f', arq, 'add', `${nome}/${c.display}`, c.protocolo, c.cookie]);
          copiados++;
        }
        fs.chownSync(arq, st.uid, st.gid);
      } catch (err) {
        aviso(`cookie do X em ${arq}: ${err.message}`);
      }
    }
    return copiados;
  }

  // SingletonLock -> <antigo>-<pid> vira <nome>-<pid> (o Chromium aberto
  // continua dono da trava; o reaberto não pergunta nada)
  function ajustarTravaChromium(antigo, nome) {
    let ajustadas = 0;
    // perfil padrão e o do quiosque do envase (--user-data-dir)
    const travas = deps.homes().flatMap((home) => ['chromium', 'envase-quiosque']
      .map((perfil) => path.join(home, '.config', perfil, 'SingletonLock')));
    for (const trava of travas) {
      let alvo;
      try { alvo = fs.readlinkSync(trava); } catch { continue; }
      if (!alvo.startsWith(`${antigo}-`)) continue;
      try {
        const st = fs.lstatSync(trava);
        fs.unlinkSync(trava);
        fs.symlinkSync(`${nome}-${alvo.slice(antigo.length + 1)}`, trava);
        try { fs.lchownSync(trava, st.uid, st.gid); } catch { /* sem lchown: fica do root, o Chromium só lê */ }
        ajustadas++;
      } catch (err) {
        aviso(`trava do Chromium em ${trava}: ${err.message}`);
      }
    }
    return ajustadas;
  }

  async function trocar(pedido) {
    const nome = validar(pedido);
    const antigo = deps.hostname();
    if (nome === antigo) return { antigo, hostname: nome, mudou: false };

    await trocarNoSistema(nome);
    const resultado = { antigo, hostname: nome, mudou: true };
    // daqui em diante o nome já mudou: o que falhar vira aviso, não erro
    const avisos = [];
    try { ajustarHosts(nome); } catch (err) { avisos.push(`/etc/hosts: ${err.message}`); }
    try { resultado.rc_local = ajustarRcLocal(); } catch (err) { avisos.push(`/etc/rc.local: ${err.message}`); }
    resultado.cookies_x = await copiarCookiesX(antigo, nome);
    resultado.travas_chromium = ajustarTravaChromium(antigo, nome);
    if (avisos.length) {
      resultado.avisos = avisos;
      avisos.forEach(aviso);
    }
    if (log) log.info('hostname', `hostname trocado: ${antigo} -> ${nome}`);
    return resultado;
  }

  return { trocar, atual: () => deps.hostname() };
}

module.exports = {
  criarTrocaHostname, depsReais, validar, hostsComNome, rcLocalSemHostname, cookiesDoNome,
  padraoPorMac, PADRAO, SUGESTAO,
};
