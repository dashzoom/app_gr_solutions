// Monitor de dados e comunicação: recebe as mensagens por SSE (/monitor/fluxo), filtra por tipo, origem e texto,
// pausa, limpa e baixa em JSON; mostra os conectores de cada estação (/monitor/conectores) e liga
// o espelho do tráfego local de uma estação, renovando o pedido enquanto a página estiver aberta.
(function () {
  var MAXIMO = 300;
  var RENOVAR_MS = 150000; // o pedido vale 3 min no servidor
  var ROTULO = {
    sync: 'sync',
    operacao: 'operação',
    equipamento: 'equipamento',
    status: 'status',
    hardware: 'hardware',
    agente: 'agente',
    outros: 'outros',
  };
  var COR = {
    sync: 'bg-blue-100 text-blue-900 dark:bg-blue-900/50 dark:text-blue-100',
    operacao: 'bg-green-100 text-green-900 dark:bg-green-900/50 dark:text-green-100',
    equipamento: 'bg-purple-100 text-purple-900 dark:bg-purple-900/50 dark:text-purple-100',
    status: 'bg-gray-200 text-gray-900 dark:bg-gray-700 dark:text-gray-100',
    hardware: 'bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-100',
    agente: 'bg-cyan-100 text-cyan-900 dark:bg-cyan-900/50 dark:text-cyan-100',
    outros: 'bg-gray-200 text-gray-900 dark:bg-gray-700 dark:text-gray-100',
  };

  var msgs = [];
  var pendentes = [];
  var pausado = false;
  var abertos = {};
  var filtro = { tipo: '', estacao: '*', topico: '', texto: '' };
  var espelhos = {}; // codigo → { ate, timer }
  var estacoes = JSON.parse(document.getElementById('estacoes-iniciais').textContent);

  var lista = document.getElementById('mensagens');
  var vazio = document.getElementById('vazio');
  var conexao = document.getElementById('conexao');

  function el(tag, classe, texto) {
    var e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined && texto !== null) e.textContent = texto;
    return e;
  }
  function icone(nome, classe) {
    return el('span', 'icone ' + (classe || ''), nome);
  }
  function dois(n) {
    return (n < 10 ? '0' : '') + n;
  }
  function hora(ts) {
    var d = new Date(ts);
    var ms = String(d.getMilliseconds());
    return (
      dois(d.getHours()) +
      ':' +
      dois(d.getMinutes()) +
      ':' +
      dois(d.getSeconds()) +
      '.' +
      '000'.slice(ms.length) +
      ms
    );
  }
  function ha(ts) {
    if (!ts) return '—';
    var s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 60) return 'há ' + s + ' s';
    if (s < 3600) return 'há ' + Math.round(s / 60) + ' min';
    if (s < 86400) return 'há ' + Math.round(s / 3600) + ' h';
    return 'há ' + Math.round(s / 86400) + ' d';
  }
  function tamanho(n) {
    return n >= 1024 ? (n / 1024).toFixed(1) + ' kB' : n + ' B';
  }
  function texto(m) {
    return typeof m.dados === 'string' ? m.dados : JSON.stringify(m.dados);
  }

  // ---------- mensagens ----------

  // Filtro MQTT: + casa um nível, # casa o resto (como na assinatura do broker).
  function casaTopico(f, topico) {
    var a = f.split('/');
    var b = topico.split('/');
    for (var i = 0; i < a.length; i++) {
      if (a[i] === '#') return true;
      if (i >= b.length || (a[i] !== '+' && a[i] !== b[i])) return false;
    }
    return a.length === b.length;
  }

  function passaTopico(topico) {
    var f = filtro.topico;
    if (!f) return true;
    if (f.indexOf('+') >= 0 || f.indexOf('#') >= 0) return casaTopico(f, topico);
    return topico.toLowerCase().indexOf(f.toLowerCase()) >= 0;
  }

  function passa(m) {
    if (filtro.tipo && m.tipo !== filtro.tipo) return false;
    if (filtro.estacao !== '*' && m.estacao !== filtro.estacao) return false;
    if (!passaTopico(m.topico)) return false;
    if (filtro.texto && texto(m).toLowerCase().indexOf(filtro.texto.toLowerCase()) < 0)
      return false;
    return true;
  }

  function filtrarTopico(v) {
    var campo = document.getElementById('filtro-topico');
    campo.value = v;
    filtro.topico = v;
    desenhar();
  }

  // A última mensagem (a de cima, com o filtro) fica aberta para acompanhar os dados; abertos
  // guarda o que foi clicado: true aberta, false fechada, sem valor segue a regra da última.
  var ultimaId = null;
  function aberta(id) {
    return abertos[id] !== undefined ? abertos[id] : id === ultimaId;
  }
  function marcarUltima(id) {
    var anterior = ultimaId;
    ultimaId = id;
    if (anterior && anterior !== id && abertos[anterior] === undefined) {
      var item = lista.querySelector('[data-id="' + anterior + '"]');
      if (item) item.lastChild.classList.add('hidden');
    }
  }

  function linha(m) {
    var item = el('div', '');
    var topo = el(
      'button',
      'flex w-full items-center gap-2 px-2 py-1.5 text-left hover:bg-gray-50 dark:hover:bg-white/5',
    );
    topo.type = 'button';
    topo.appendChild(el('span', 'shrink-0 apagado', hora(m.ts)));
    topo.appendChild(
      el(
        'span',
        'selo shrink-0 font-sans ' + (COR[m.tipo] || COR.outros),
        ROTULO[m.tipo] || m.tipo,
      ),
    );
    if (m.origem === 'espelho') {
      var esp = el('span', 'shrink-0 acento', null);
      esp.title = 'Tráfego local da estação, via espelho';
      esp.appendChild(icone('flip', 'text-sm'));
      topo.appendChild(esp);
    }
    topo.appendChild(el('span', 'min-w-0 flex-1 truncate forte', m.topico));
    topo.appendChild(el('span', 'hidden min-w-0 max-w-[40%] truncate suave md:inline', texto(m)));
    topo.appendChild(el('span', 'shrink-0 apagado', tamanho(m.tamanho)));
    var corpo = el('div', 'mx-2 mb-2' + (aberta(m.id) ? '' : ' hidden'));
    var acoes = el('div', 'mb-1 flex flex-wrap gap-3 font-sans');
    [
      ['filter_alt', 'Só este tópico', m.topico],
      ['account_tree', 'Mesmo serviço', m.topico.replace(/\/[^/]+$/, '/#')],
    ].forEach(function (a) {
      var b = el('button', 'link inline-flex items-center gap-1 text-xs');
      b.type = 'button';
      b.title = a[2];
      b.appendChild(icone(a[0], 'text-sm'));
      b.appendChild(document.createTextNode(a[1]));
      b.addEventListener('click', function () {
        filtrarTopico(a[2]);
      });
      acoes.appendChild(b);
    });
    corpo.appendChild(acoes);
    corpo.appendChild(
      el(
        'pre',
        'caixa max-h-80 overflow-auto whitespace-pre-wrap break-all p-3',
        typeof m.dados === 'string' ? m.dados : JSON.stringify(m.dados, null, 2),
      ),
    );
    topo.addEventListener('click', function () {
      abertos[m.id] = !aberta(m.id);
      corpo.classList.toggle('hidden', !abertos[m.id]);
    });
    item.setAttribute('data-id', m.id);
    item.appendChild(topo);
    item.appendChild(corpo);
    return item;
  }

  function contar() {
    var n = { '': msgs.length };
    msgs.forEach(function (m) {
      n[m.tipo] = (n[m.tipo] || 0) + 1;
    });
    document.querySelectorAll('[data-n]').forEach(function (s) {
      var v = n[s.getAttribute('data-n')] || 0;
      s.textContent = v ? '(' + v + ')' : '';
    });
  }

  function desenhar() {
    lista.textContent = '';
    var visiveis = msgs.filter(passa);
    ultimaId = visiveis.length ? visiveis[visiveis.length - 1].id : null;
    for (var i = visiveis.length - 1; i >= 0; i--) lista.appendChild(linha(visiveis[i]));
    vazio.classList.toggle('hidden', visiveis.length > 0);
    vazio.textContent = msgs.length
      ? 'Nenhuma mensagem com esse filtro.'
      : 'Nenhuma mensagem ainda.';
    document.getElementById('contagem').textContent =
      visiveis.length + ' de ' + msgs.length + ' (guarda as últimas ' + MAXIMO + ')';
    contar();
  }

  function receber(m) {
    if (pausado) {
      pendentes.push(m);
      document.getElementById('pendentes').textContent = pendentes.length;
      return;
    }
    msgs.push(m);
    if (msgs.length > MAXIMO) {
      var fora = msgs.shift();
      delete abertos[fora.id];
      if (passa(fora) && lista.lastChild) lista.removeChild(lista.lastChild);
    }
    if (passa(m)) {
      marcarUltima(m.id);
      lista.insertBefore(linha(m), lista.firstChild);
      vazio.classList.add('hidden');
    }
    document.getElementById('contagem').textContent =
      lista.childNodes.length + ' de ' + msgs.length + ' (guarda as últimas ' + MAXIMO + ')';
    contar();
  }

  function estadoConexao(classe, ico, txt) {
    conexao.className = classe + ' self-center px-3 py-1.5 text-sm';
    conexao.textContent = '';
    conexao.appendChild(icone(ico, 'text-base'));
    conexao.appendChild(document.createTextNode(txt));
  }

  var fluxo = new EventSource('/monitor/fluxo');
  fluxo.addEventListener('inicio', function (e) {
    msgs = JSON.parse(e.data).slice(-MAXIMO);
    desenhar();
  });
  fluxo.onmessage = function (e) {
    receber(JSON.parse(e.data));
  };
  fluxo.onopen = function () {
    estadoConexao('selo-ok', 'wifi_tethering', 'Ao vivo');
  };
  fluxo.onerror = function () {
    estadoConexao('selo-erro', 'wifi_off', 'Reconectando…');
  };

  document.getElementById('tipos').addEventListener('click', function (e) {
    var b = e.target.closest('[data-tipo]');
    if (!b) return;
    filtro.tipo = b.getAttribute('data-tipo');
    document.querySelectorAll('[data-tipo]').forEach(function (x) {
      x.className = x === b ? 'pilula-ativa' : 'pilula';
    });
    desenhar();
  });
  document.getElementById('filtro-estacao').addEventListener('change', function (e) {
    filtro.estacao = e.target.value;
    desenhar();
  });
  var espera;
  var esperaTopico;
  document.getElementById('filtro-topico').addEventListener('input', function (e) {
    clearTimeout(esperaTopico);
    esperaTopico = setTimeout(function () {
      filtro.topico = e.target.value.trim();
      desenhar();
    }, 200);
  });
  document.getElementById('filtro-texto').addEventListener('input', function (e) {
    clearTimeout(espera);
    espera = setTimeout(function () {
      filtro.texto = e.target.value.trim();
      desenhar();
    }, 200);
  });

  document.querySelector('[data-acao="pausar"]').addEventListener('click', function (e) {
    var b = e.currentTarget;
    pausado = !pausado;
    b.querySelector('.icone').textContent = pausado ? 'play_arrow' : 'pause';
    b.querySelector('span:last-child').textContent = pausado ? 'Continuar' : 'Pausar';
    document.getElementById('pausado').classList.toggle('hidden', !pausado);
    if (!pausado && pendentes.length) {
      msgs = msgs.concat(pendentes).slice(-MAXIMO);
      pendentes = [];
      desenhar();
    }
    document.getElementById('pendentes').textContent = '0';
  });
  document.querySelector('[data-acao="limpar"]').addEventListener('click', function () {
    if (!confirm('Limpar as mensagens guardadas? Isto vale para todos que estão vendo o monitor.'))
      return;
    fetch('/monitor/limpar', { method: 'POST' }).then(function () {
      msgs = [];
      pendentes = [];
      abertos = {};
      desenhar();
    });
  });
  document.querySelector('[data-acao="baixar"]').addEventListener('click', function () {
    var blob = new Blob([JSON.stringify(msgs.filter(passa), null, 2)], {
      type: 'application/json',
    });
    var a = document.createElement('a');
    var d = new Date();
    a.href = URL.createObjectURL(blob);
    a.download =
      'mqtt-' +
      d.getFullYear() +
      dois(d.getMonth() + 1) +
      dois(d.getDate()) +
      '-' +
      dois(d.getHours()) +
      dois(d.getMinutes()) +
      '.json';
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(a.href);
    }, 1000);
  });

  // ---------- conectores e espelho ----------

  function seloServico(estado) {
    if (estado === 'online' || estado === 'ativo') return 'selo-ok';
    if (estado === 'offline') return 'selo-erro';
    if (estado === 'sem status') return 'selo-neutro';
    return 'selo-aviso';
  }

  function pedir(codigo, parar) {
    return fetch('/monitor/espelho/' + encodeURIComponent(codigo) + (parar ? '?parar=1' : ''), {
      method: 'POST',
    }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok) throw new Error(j.erro || 'falhou');
        return j;
      });
    });
  }

  function ligar(codigo) {
    pedir(codigo, false)
      .then(function (j) {
        var e = espelhos[codigo] || {};
        e.ate = j.ate;
        clearTimeout(e.timer);
        e.timer = setTimeout(function () {
          ligar(codigo);
        }, RENOVAR_MS);
        espelhos[codigo] = e;
        desenharConectores();
      })
      .catch(function (err) {
        alert('Não foi possível ligar o espelho: ' + err.message);
      });
  }

  function desligar(codigo) {
    var e = espelhos[codigo];
    if (e) clearTimeout(e.timer);
    delete espelhos[codigo];
    desenharConectores();
    pedir(codigo, true).catch(function () {});
  }

  function desenharConectores() {
    var alvo = document.getElementById('conectores');
    alvo.textContent = '';
    if (!estacoes.length) {
      alvo.appendChild(el('div', 'cartao suave', 'Nenhuma estação cadastrada.'));
      return;
    }
    estacoes.forEach(function (e) {
      var c = el('div', 'cartao flex flex-col gap-3');
      var topo = el('div', 'flex items-start justify-between gap-2');
      var nome = el('div', '');
      nome.appendChild(el('div', 'subtitulo', e.codigo));
      nome.appendChild(el('div', 'text-lg font-bold', e.nome));
      topo.appendChild(nome);
      var ligado = !!espelhos[e.codigo];
      var b = el('button', ligado ? 'botao-primario' : 'botao');
      b.type = 'button';
      b.title = ligado
        ? 'Parar de copiar o tráfego local desta estação'
        : 'Copiar para cá o tráfego local desta estação';
      b.appendChild(icone(ligado ? 'stop_circle' : 'flip'));
      b.appendChild(document.createTextNode(ligado ? 'Espelhando' : 'Espelhar'));
      b.addEventListener('click', function () {
        if (ligado) desligar(e.codigo);
        else ligar(e.codigo);
      });
      topo.appendChild(b);
      c.appendChild(topo);
      if (!e.servicos.length) {
        c.appendChild(el('p', 'text-sm suave', 'Nenhum serviço deu sinal ainda.'));
      } else {
        var t = el('div', 'flex flex-col divide-y divide-gray-100 text-sm dark:divide-white/10');
        e.servicos.forEach(function (s) {
          var l = el('div', 'flex items-center gap-2 py-1.5');
          l.appendChild(el('span', 'min-w-0 flex-1 truncate font-medium', s.rotulo));
          var ult = el('span', 'text-xs apagado', s.ultima ? ha(s.ultima) : '');
          ult.title =
            'Última mensagem' + (s.ultima ? ': ' + new Date(s.ultima).toLocaleString() : '');
          l.appendChild(ult);
          var selo = el('span', seloServico(s.estado), s.estado);
          if (s.desde) selo.title = 'Desde ' + new Date(s.desde).toLocaleString();
          l.appendChild(selo);
          t.appendChild(l);
        });
        c.appendChild(t);
      }
      alvo.appendChild(c);
    });
  }

  function atualizarConectores() {
    fetch('/monitor/conectores')
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (j) {
        if (!j) return;
        estacoes = j.estacoes;
        desenharConectores();
      })
      .catch(function () {});
  }

  desenharConectores();
  setInterval(atualizarConectores, 5000);

  // Fechou a página: avisa as estações espelhadas para pararem já (senão param no vencimento).
  window.addEventListener('pagehide', function () {
    Object.keys(espelhos).forEach(function (codigo) {
      navigator.sendBeacon('/monitor/espelho/' + encodeURIComponent(codigo) + '?parar=1');
    });
  });
})();
