(function () {
  'use strict';

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.from((root || document).querySelectorAll(sel)); }

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    return res.json();
  }

  async function loadStatus() {
    const r = await api('GET', '/api/status');
    if (!r.ok) return;
    const v = r.version || {};
    $('#status-version').textContent = v.commit ? `${v.branch || ''}@${v.commit}` : '—';
    $('#status-version').title = v.instalado ? `instalada em ${v.instalado}` : '';
    $('#status-uptime').textContent = `${r.uptime_s}s`;
  }

  // Tabela "Rede": uma linha por interface, com o MAC (para liberar o
  // equipamento no DHCP/firewall do cliente). Quais entram, o tipo e o estado
  // vêm prontos do servidor (core/hardware.js), a mesma regra da coleta do
  // hardware que vai para a plataforma.
  const TIPOS = { cabo: 'Cabo', wifi: 'Wi-Fi', vpn: 'VPN' };

  function el(tag, texto, classe) {
    const e = document.createElement(tag);
    if (texto) e.textContent = texto;
    if (classe) e.className = classe;
    return e;
  }

  async function loadInterfaces() {
    const tbody = $('#interfaces-table tbody');
    const r = await api('GET', '/api/interfaces');
    tbody.innerHTML = '';
    if (!r.ok) return;
    r.data.forEach(function (iface) {
      const ips = (iface.ipv4 || []).join(', ');

      // Uma célula por interface, em linhas (o card é estreito): nome com
      // tipo e estado; MAC com o botão de copiar; IPv4.
      const tr = document.createElement('tr');
      const tdEnd = el('td');
      const linhaNome = el('div', null, 'iface-linha');
      linhaNome.appendChild(el('span', iface.nome, 'iface-nome'));
      linhaNome.appendChild(el('span', `${TIPOS[iface.tipo] || iface.tipo} · ${iface.estado}`, 'iface-info'));
      tdEnd.appendChild(linhaNome);
      const mac = iface.mac || '';
      const linhaMac = el('div', null, 'iface-linha');
      linhaMac.appendChild(el('span', 'MAC', 'iface-rotulo'));
      linhaMac.appendChild(el('span', mac || '—', 'mac'));
      if (mac) {
        const btn = el('button', 'Copiar', 'btn-copiar');
        btn.type = 'button';
        btn.title = 'Copiar o MAC';
        btn.setAttribute('data-action', 'copy-mac');
        btn.setAttribute('data-mac', mac);
        linhaMac.appendChild(btn);
      }
      tdEnd.appendChild(linhaMac);
      const linhaIp = el('div', null, 'iface-linha');
      linhaIp.appendChild(el('span', 'IP', 'iface-rotulo'));
      linhaIp.appendChild(el('span', ips || '—'));
      tdEnd.appendChild(linhaIp);
      tr.appendChild(tdEnd);
      tbody.appendChild(tr);
    });
  }

  // Copia para a área de transferência. navigator.clipboard só existe em
  // contexto seguro; sem ele, cai no jeito antigo (textarea + execCommand).
  function copiarTexto(texto) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(texto).then(function () { return true; }, function () { return copiarAntigo(texto); });
    }
    return Promise.resolve(copiarAntigo(texto));
  }

  function copiarAntigo(texto) {
    const ta = document.createElement('textarea');
    ta.value = texto;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  async function loadServiceStatuses() {
    // Lista da plataforma (só as units instaladas neste equipamento).
    const corpo = document.getElementById('services-body');
    if (corpo && !corpo.dataset.carregado) {
      const lista = await api('GET', '/api/services');
      if (lista.ok) {
        corpo.innerHTML = '';
        for (const s of lista.data) {
          const tr = document.createElement('tr');
          tr.setAttribute('data-service', s.name);
          const nome = document.createElement('td');
          nome.textContent = s.rotulo;
          const st = document.createElement('td');
          st.className = 'svc-status';
          st.textContent = '…';
          const acao = document.createElement('td');
          const btn = document.createElement('button');
          btn.setAttribute('data-action', 'service-restart');
          btn.setAttribute('data-service', s.name);
          btn.textContent = 'Reiniciar';
          acao.appendChild(btn);
          tr.append(nome, st, acao);
          corpo.appendChild(tr);
        }
        corpo.dataset.carregado = '1';
      }
    }
    for (const tr of $all('tr[data-service]')) {
      const name = tr.getAttribute('data-service');
      const r = await api('GET', `/api/service/status?name=${encodeURIComponent(name)}`);
      $('.svc-status', tr).textContent = r.ok ? r.active : (r.message || 'erro');
    }
  }

  async function wifiScan() {
    const list = $('#wifi-list');
    list.innerHTML = '<li>buscando…</li>';
    const r = await api('GET', '/api/wifi/scan');
    list.innerHTML = '';
    if (!r.ok) { list.innerHTML = `<li>${r.message || 'erro'}</li>`; return; }
    r.data.forEach(function (net) {
      const li = document.createElement('li');
      const seguranca = net.security ? `(${net.security})` : '(aberta)';
      li.textContent = `${net.ssid || '(oculta)'} — sinal ${net.signal}% ${seguranca}`;
      li.addEventListener('click', function () {
        $('#wifi-connect-form [name=ssid]').value = net.ssid;
      });
      list.appendChild(li);
    });
  }

  async function loadSavedConnections() {
    const list = document.getElementById('wifi-saved-list');
    if (!list) return;
    const r = await api('GET', '/api/wifi/connections');
    list.innerHTML = '';
    if (!r.ok) { list.innerHTML = `<li>${r.message || 'erro'}</li>`; return; }
    if (!r.data.length) { list.innerHTML = '<li class="muted">nenhuma rede salva</li>'; return; }
    r.data.forEach(function (conn) {
      const li = document.createElement('li');
      li.className = 'saved-conn';

      const label = document.createElement('span');
      label.textContent = conn.name + (conn.active ? ' — conectada' : '');
      li.appendChild(label);

      if (!conn.active) {
        const btnUp = document.createElement('button');
        btnUp.type = 'button';
        btnUp.textContent = 'Conectar';
        btnUp.addEventListener('click', function () {
          btnUp.disabled = true;
          api('POST', '/api/wifi/connections/up', { name: conn.name }).then(function (r) {
            btnUp.disabled = false;
            if (!r.ok) alert(`Erro: ${r.message}`);
            loadSavedConnections();
            loadNetConfig('wifi');
          });
        });
        li.appendChild(btnUp);
      }

      const btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'danger';
      btnDel.textContent = 'Excluir';
      btnDel.addEventListener('click', function () {
        if (!confirm(`Excluir a rede salva "${conn.name}"?`)) return;
        api('POST', '/api/wifi/connections/delete', { name: conn.name }).then(function (r) {
          if (!r.ok) alert(`Erro: ${r.message}`);
          loadSavedConnections();
        });
      });
      li.appendChild(btnDel);

      list.appendChild(li);
    });
  }

  async function loadNetConfig(iface) {
    const box = document.querySelector(`.netcfg[data-iface="${iface}"] .net-current`);
    const form = document.querySelector(`.netcfg-form[data-iface="${iface}"]`);
    const r = await api('GET', `/api/network/${iface}`);
    if (!r.ok) {
      if (box) box.textContent = r.message || 'erro';
      return;
    }
    const d = r.data;
    if (box) {
      box.textContent = d.method === 'manual'
        ? `IP fixo: ${d.address} (gw ${d.gateway || '-'})`
        : 'DHCP (automático)';
    }
    if (form) {
      form.method.value = d.method;
      form.address.value = d.address || '';
      form.gateway.value = d.gateway || '';
      form.dns.value = (d.dns || []).join(' ');
      toggleStaticFields(form);
    }
  }

  function toggleStaticFields(form) {
    const fields = form.querySelector('.static-fields');
    if (fields) fields.hidden = form.method.value !== 'manual';
  }

  $all('.netcfg-form').forEach(function (form) {
    form.method.addEventListener('change', function () { toggleStaticFields(form); });
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      const iface = form.getAttribute('data-iface');
      const method = form.method.value;

      if (method === 'auto') {
        if (!confirm('Voltar essa interface pra DHCP (automático)?')) return;
        api('POST', `/api/network/${iface}/dhcp`).then(function (r) {
          alert(r.ok ? (r.data.aviso || 'DHCP aplicado.') : `Erro: ${r.message}`);
          loadNetConfig(iface);
        });
        return;
      }

      const address = form.address.value;
      const gateway = form.gateway.value;
      const dns = form.dns.value;
      if (!confirm('Aplicar um IP fixo errado pode derrubar o acesso a esta tela pela rede. Confirmar?')) return;
      api('POST', `/api/network/${iface}/static`, { address, gateway, dns }).then(function (r) {
        alert(r.ok ? (r.data.aviso || 'IP fixo aplicado.') : `Erro: ${r.message}`);
        loadNetConfig(iface);
      });
    });
  });

  document.addEventListener('click', function (ev) {
    const btn = ev.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.getAttribute('data-action');

    if (action === 'reload-interfaces') loadInterfaces();
    if (action === 'reload-hardware') loadHardware();

    if (action === 'copy-mac') {
      const mac = btn.getAttribute('data-mac');
      copiarTexto(mac).then(function (ok) {
        btn.textContent = ok ? 'Copiado' : 'Não copiou';
        setTimeout(function () { btn.textContent = 'Copiar'; }, 1500);
        if (!ok) prompt('Copie o MAC:', mac);
      });
    }
    if (action === 'wifi-scan') wifiScan();

    if (action === 'service-restart') {
      const name = btn.getAttribute('data-service');
      btn.disabled = true;
      api('POST', '/api/service/restart', { name }).then(function (r) {
        btn.disabled = false;
        alert(r.ok ? r.message : `Erro: ${r.message}`);
        loadServiceStatuses();
      });
    }

    if (action === 'reboot') {
      if (!confirm('Reiniciar o dispositivo agora?')) return;
      api('POST', '/api/reboot').then(function (r) {
        alert(r.message || 'Reiniciando…');
      });
    }
  });

  const wifiForm = document.getElementById('wifi-connect-form');
  if (wifiForm) {
    wifiForm.addEventListener('submit', function (ev) {
      ev.preventDefault();
      const ssid = wifiForm.ssid.value;
      const psk = wifiForm.psk.value;
      const result = document.getElementById('wifi-result');
      result.textContent = 'conectando…';
      api('POST', '/api/wifi/connect', { ssid, psk }).then(function (r) {
        result.textContent = r.ok ? `OK: ${r.data}` : `Erro: ${r.message}`;
        loadSavedConnections();
        loadNetConfig('wifi');
      });
    });
  }

  const senhaForm = document.getElementById('senha-form');
  if (senhaForm) {
    senhaForm.addEventListener('submit', function (ev) {
      ev.preventDefault();
      const result = document.getElementById('senha-result');
      const atual = senhaForm.atual.value;
      const nova = senhaForm.nova.value;
      const confirmacao = senhaForm.confirmacao.value;
      if (nova !== confirmacao) { result.textContent = 'Erro: a confirmação não confere com a nova senha.'; return; }
      result.textContent = 'salvando…';
      api('POST', '/api/senha', { atual, nova, confirmacao }).then(function (r) {
        result.textContent = r.ok ? 'OK: senha alterada.' : `Erro: ${r.message}`;
        if (r.ok) senhaForm.reset();
      });
    });
  }

  // Card "Hardware": a mesma coleta que vai para a plataforma (GET /api/hardware,
  // core/hardware.js; leva ~1 s por causa da medida da CPU)
  function nivel(valor, aviso, erro) {
    if (valor == null) return '';
    return valor >= erro ? 'erro' : valor >= aviso ? 'aviso' : '';
  }
  function num(v, casas) {
    return Number(v).toLocaleString('pt-BR', { minimumFractionDigits: casas || 0, maximumFractionDigits: casas || 0 });
  }
  function tamanho(mb) {
    return mb >= 1024 ? `${num(mb / 1024, 1)} GB` : `${num(mb)} MB`;
  }
  function duracao(s) {
    const d = Math.floor(s / 86400); const h = Math.floor((s % 86400) / 3600); const m = Math.floor((s % 3600) / 60);
    return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
  }
  function tile(id, valor, detalhe, classe) {
    const t = document.getElementById(id);
    t.className = `hw-tile ${classe || ''}`;
    t.querySelector('strong').textContent = valor;
    t.querySelector('small').textContent = detalhe || '';
  }
  async function loadHardware() {
    const info = $('#hw-coleta');
    info.textContent = 'coletando…';
    let r;
    try { r = await api('GET', '/api/hardware'); } catch (e) { r = { ok: false, message: 'sem resposta do agente' }; }
    if (!r.ok) { info.textContent = `Erro: ${r.message}`; return; }
    const h = r.data; const rec = h.recursos || {}; const eq = h.equipamento || {};
    info.textContent = `coletado às ${new Date(h.coletado_em).toLocaleTimeString('pt-BR')}`;

    const zonas = Object.entries(rec.temperaturas_c || {});
    const maior = zonas.length ? Math.max.apply(null, zonas.map((z) => z[1])) : null;
    tile('hw-temp', maior == null ? '—' : `${num(maior, 1)} °C`,
      // as 3 mais quentes (PC tem dezenas de zonas; a IXHUB, soc e gpu)
      zonas.sort((x, y) => y[1] - x[1]).slice(0, 3).map((z) => `${z[0].replace(/-thermal$/, '')} ${num(z[1], 1)}`).join(' · '), nivel(maior, 75, 85));

    tile('hw-cpu', rec.cpu_pct == null ? '—' : `${num(rec.cpu_pct)}%`,
      `${rec.cpu_nucleos || '?'} núcleos · carga ${(rec.carga || []).map((c) => num(c, 2)).join(' ')}`, nivel(rec.cpu_pct, 75, 90));

    const ramPct = rec.ram_total_mb ? (rec.ram_usada_mb / rec.ram_total_mb) * 100 : null;
    tile('hw-ram', ramPct == null ? '—' : `${num(ramPct)}%`,
      ramPct == null ? '' : `${tamanho(rec.ram_usada_mb)} de ${tamanho(rec.ram_total_mb)}`, nivel(ramPct, 80, 90));

    tile('hw-uptime', eq.uptime_s == null ? '—' : duracao(eq.uptime_s), '');

    const discos = $('#hw-discos');
    discos.innerHTML = '';
    (rec.discos || []).forEach(function (d) {
      const pct = d.total_mb ? (d.usado_mb / d.total_mb) * 100 : 0;
      const bloco = el('div', null, 'hw-disco');
      const linha = el('div', null, 'hw-disco-linha');
      linha.appendChild(el('span', d.ponto, 'mac'));
      linha.appendChild(el('span', `${num(pct)}% · ${tamanho(d.usado_mb)} de ${tamanho(d.total_mb)}`));
      const barra = el('div', null, `hw-barra ${nivel(pct, 80, 90)}`);
      const cheio = el('span'); cheio.style.width = `${Math.min(100, pct)}%`;
      barra.appendChild(cheio);
      bloco.appendChild(linha); bloco.appendChild(barra);
      discos.appendChild(bloco);
    });
    if (!discos.children.length) discos.appendChild(el('p', '—', 'result'));

    const ORIGEM = { serial: 'serial do processador', 'machine-id': 'machine-id', mac: 'MAC' };
    const ev = h.eventos || {};
    const linhas = [
      ['Modelo', eq.modelo],
      ['Sistema', [eq.so, eq.kernel && `kernel ${eq.kernel}`].filter(Boolean).join(' · ')],
      ['Equipamento', eq.id && `${eq.id} (${ORIGEM[eq.origem_id] || eq.origem_id})`],
      ['Quedas da VPN', ev.quedas_vpn == null ? null : `${ev.quedas_vpn}${ev.desde ? ` desde ${new Date(ev.desde).toLocaleString('pt-BR')}` : ''}`],
    ];
    const dl = $('#hw-detalhes');
    dl.innerHTML = '';
    linhas.forEach(function (l) {
      if (!l[1]) return;
      dl.appendChild(el('dt', l[0]));
      dl.appendChild(el('dd', String(l[1])));
    });
  }

  // Hostname do equipamento (D7)
  const hostnameForm = document.getElementById('hostname-form');
  const botaoPadrao = document.getElementById('hostname-padrao');
  const dicaPadrao = document.getElementById('hostname-padrao-dica');
  let hostnamePadrao = null;
  async function loadHostname() {
    const r = await api('GET', '/api/hostname');
    if (!r.ok) return;
    hostnameForm.hostname.value = r.data.hostname;
    // padrão = dashzoom-<MAC da placa de cabo>; some se não há placa de cabo
    hostnamePadrao = r.data.padrao || null;
    if (botaoPadrao) botaoPadrao.hidden = !hostnamePadrao;
    if (dicaPadrao) {
      dicaPadrao.hidden = !hostnamePadrao;
      dicaPadrao.textContent = hostnamePadrao
        ? `Padrão: ${hostnamePadrao.hostname} (MAC ${hostnamePadrao.mac} da placa ${hostnamePadrao.interface}).`
        : '';
    }
  }
  if (botaoPadrao) {
    // preenche com o padrão e salva pelo mesmo caminho (com a confirmação)
    botaoPadrao.addEventListener('click', function () {
      if (!hostnamePadrao) return;
      hostnameForm.hostname.value = hostnamePadrao.hostname;
      hostnameForm.requestSubmit();
    });
  }
  if (hostnameForm) {
    hostnameForm.hostname.addEventListener('input', function () {
      // o teclado da tela costuma mandar maiúsculas e espaços
      const campo = hostnameForm.hostname;
      const limpo = campo.value.toLowerCase().replace(/[\s_]+/g, '-');
      if (limpo !== campo.value) campo.value = limpo;
    });
    hostnameForm.addEventListener('submit', function (ev) {
      ev.preventDefault();
      const result = document.getElementById('hostname-result');
      const nome = hostnameForm.hostname.value.trim();
      if (!confirm(`Trocar o nome do equipamento para "${nome}"?`)) return;
      result.textContent = 'salvando…';
      api('POST', '/api/hostname', { hostname: nome }).then(function (r) {
        if (!r.ok) { result.textContent = `Erro: ${r.message}`; return; }
        const d = r.data;
        if (!d.mudou) { result.textContent = 'O nome já é esse.'; return; }
        let texto = `OK: ${d.antigo} → ${d.hostname}. A plataforma recebe o nome novo em instantes; não precisa reiniciar.`;
        if (d.avisos && d.avisos.length) texto += ` Avisos: ${d.avisos.join('; ')}. Se algo na tela parar de abrir, reinicie o dispositivo.`;
        result.textContent = texto;
      }, function () { result.textContent = 'Erro: sem resposta do agente.'; });
    });
  }

  // ---- VPN (IOT2050): estado e troca de usuário e senha ----
  async function loadVpn() {
    const estado = document.getElementById('vpn-estado');
    const r = await api('GET', '/api/vpn');
    if (!r.ok) { estado.textContent = r.message || 'erro'; return; }
    const d = r.data;
    estado.textContent = (d.no_ar ? `Conectada (${d.tunel})` : `Desconectada (${d.tunel} sem IP)`)
      + (d.configurada ? ` · credenciais alteradas em ${new Date(d.alterada_em).toLocaleString('pt-BR')}` : ' · sem credenciais salvas');
  }

  const vpnForm = document.getElementById('vpn-form');
  if (vpnForm) {
    vpnForm.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (!confirm('Trocar o usuário e a senha da VPN e reconectar agora?')) return;
      const result = document.getElementById('vpn-result');
      const botao = vpnForm.querySelector('button');
      result.textContent = 'Reconectando a VPN (até 45 s)…';
      botao.disabled = true;
      api('POST', '/api/vpn/credenciais', { usuario: vpnForm.usuario.value, senha: vpnForm.senha.value }).then(function (r) {
        result.textContent = r.ok ? r.data.message : `Erro: ${r.message}`;
        if (r.ok) vpnForm.reset();
      }, function () {
        result.textContent = 'Sem resposta do agente (se o acesso é pela VPN, recarregue em alguns segundos).';
      }).then(function () {
        botao.disabled = false;
        vpnForm.senha.value = '';
        loadVpn();
        loadInterfaces();
      });
    });
  }

  // ---- Internet para a rede local (IOT2050): NAT da WAN para a LAN ----
  let natLigado = false;
  async function loadNat() {
    const estado = document.getElementById('nat-estado');
    const botao = document.getElementById('nat-botao');
    const r = await api('GET', '/api/nat');
    if (!r.ok) { estado.textContent = r.message || 'erro'; return; }
    const d = r.data;
    natLigado = d.ligado;
    estado.textContent = (d.ativo
      ? `Ligada: a rede local (${d.lan}) sai para a internet por ${d.wan}.`
      : d.ligado ? `Ligada, mas sem valer agora (firewall ${d.liberado ? 'ok' : 'sem a liberação'}, NAT ${d.tabela ? 'ok' : 'ausente'}): desligue e ligue de novo.`
        : `Desligada: a rede local (${d.lan}) não sai para a internet.`)
      + (d.forward ? '' : ' Atenção: o encaminhamento de pacotes (ip_forward) está desligado; a VPN não alcança a rede local.');
    botao.textContent = d.ligado ? 'Desligar' : 'Ligar';
    botao.disabled = false;
  }

  const natBotao = document.getElementById('nat-botao');
  if (natBotao) {
    natBotao.addEventListener('click', function () {
      const ligar = !natLigado;
      if (!confirm(ligar ? 'Compartilhar a internet com a rede local agora?' : 'Parar de compartilhar a internet com a rede local?')) return;
      const result = document.getElementById('nat-result');
      natBotao.disabled = true;
      result.textContent = '';
      api('POST', '/api/nat', { ligado: ligar }).then(function (r) {
        result.textContent = r.ok ? (r.data.ligado ? 'Ligada.' : 'Desligada.') : `Erro: ${r.message}`;
      }, function () { result.textContent = 'Erro: sem resposta do agente.'; }).then(loadNat);
    });
  }

  if (document.getElementById('card-status')) {
    if (hostnameForm) loadHostname();
    if (document.getElementById('card-hardware')) {
      loadHardware();
      setInterval(function () { if (!document.hidden) loadHardware(); }, 60000);
    }
    loadStatus();
    loadInterfaces();
    loadServiceStatuses();
    $all('.netcfg[data-iface]').forEach(function (box) { loadNetConfig(box.getAttribute('data-iface')); });
    if (document.getElementById('card-wifi')) loadSavedConnections();
    if (document.getElementById('card-vpn')) loadVpn();
    if (natBotao) loadNat();
  }
})();
