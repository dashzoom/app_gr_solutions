// Tela de operação da estação. O servidor manda o painel pronto (apps/web/src/painel.ts)
// por SSE; aqui só se desenha e se mandam as ações. Sem dependências: roda no Chromium
// do quiosque, offline.
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const esc = (v) =>
    String(v ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );

  const mostrar = (id, sim) => {
    $(id).classList.toggle('hidden', !sim);
    $(id).classList.toggle('flex', sim);
  };

  // Classes completas (o Tailwind pré-compilado só gera as que aparecem escritas).
  const PONTO = {
    ok: 'bg-emerald-400',
    info: 'bg-dz-ciano',
    aviso: 'bg-amber-400',
    erro: 'bg-red-500',
    off: 'bg-gray-500',
  };
  const FAIXA = {
    ok: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200',
    info: 'border-dz-ciano/40 bg-dz-ciano/10 text-dz-ciano',
    aviso: 'border-amber-400/40 bg-amber-500/15 text-amber-200',
    erro: 'border-red-400/50 bg-red-500/20 text-red-200',
    off: 'border-white/10 bg-white/5 text-dz-cinza',
  };
  const TEXTO = {
    ok: 'text-emerald-300',
    info: 'text-dz-ciano',
    aviso: 'text-amber-300',
    erro: 'text-red-300',
    off: 'text-dz-cinza',
  };
  const ICONE_MENSAGEM = { info: 'info', aviso: 'warning', erro: 'error' };
  // Fundo do cartão de cada leitura: verde validado, vermelho recusado.
  const CARTAO = {
    ok: 'bg-emerald-600/25 ring-2 ring-emerald-400/70',
    erro: 'bg-red-600/30 ring-2 ring-red-400/80',
    confirmar: 'bg-dz-slate ring-2 ring-dz-ciano',
    escolher: 'bg-dz-slate ring-2 ring-dz-ciano',
    aguardando: 'bg-dz-slate ring-2 ring-dz-ciano',
    vazio: 'bg-dz-slate',
  };
  const STATUS = {
    ok: '<span class="icone text-3xl text-emerald-300">check_circle</span>',
    erro: '<span class="icone text-3xl text-red-300">cancel</span>',
    confirmar: '<span class="icone text-3xl text-dz-ciano animate-pulse">barcode_reader</span>',
    escolher: '<span class="icone text-3xl text-dz-ciano animate-pulse">touch_app</span>',
    aguardando: '<span class="icone text-3xl text-dz-ciano animate-pulse">barcode_reader</span>',
    vazio: '<span class="icone text-3xl text-white/20">radio_button_unchecked</span>',
  };

  let painel = window.PAINEL_INICIAL;
  let versao = painel ? painel.versao : null;
  let conectado = true;

  // O leitor USB também chega como teclado: nada de Enter ou espaço apertando um botão.
  document.addEventListener(
    'keydown',
    (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    },
    true,
  );

  // ---------- desenho ----------

  function desenhar() {
    if (!painel) return;
    const p = painel;
    $('estacao-nome').textContent = p.estacao.nome;
    $('estacao-unidade').textContent = p.estacao.unidade;

    $('equipamentos').innerHTML = p.equipamentos
      .map(
        (e) =>
          `<span class="flex h-7 items-center gap-1.5 rounded-full bg-dz-grafite/70 px-3 text-xs font-semibold" title="${esc(e.detalhe)}">` +
          `<span class="h-2.5 w-2.5 rounded-full ${PONTO[e.nivel]}"></span>${esc(e.nome)}</span>`,
      )
      .join('');

    const f = $('fase');
    f.className = `flex h-14 shrink-0 items-center gap-3 rounded-2xl border px-5 ${FAIXA[p.fase.nivel]}`;
    f.innerHTML =
      `<span class="icone text-3xl">${esc(p.fase.icone)}</span>` +
      `<span class="truncate text-2xl font-bold">${esc(p.fase.texto)}</span>` +
      (p.bloqueios.length
        ? `<span class="ml-auto truncate text-sm font-semibold">${esc(p.bloqueios.join(' · '))}</span>`
        : '');

    $('leituras').innerHTML = p.leituras.map(cartao).join('');

    const m = $('mensagem');
    if (p.mensagem) {
      m.className = `flex h-12 shrink-0 items-center gap-3 rounded-2xl border px-4 ${FAIXA[p.mensagem.nivel] || FAIXA.info}`;
      m.innerHTML =
        `<span class="icone text-2xl">${ICONE_MENSAGEM[p.mensagem.nivel] || 'info'}</span>` +
        `<span class="truncate text-lg font-semibold">${esc(p.mensagem.texto)}</span>`;
    } else {
      m.className =
        'flex h-12 shrink-0 items-center gap-3 rounded-2xl border border-transparent px-4';
      m.innerHTML = '';
    }

    $('peso').textContent = p.peso.balanca ?? '—';
    $('setpoint').textContent = p.peso.setpoint ?? '—';
    $('frasco').textContent = p.peso.frasco ?? '—';
    $('ultimo').innerHTML = p.ultimo
      ? `<span class="${TEXTO[p.ultimo.nivel]}">${esc(p.ultimo.texto)}</span>`
      : '<span class="text-dz-cinza">—</span>';
    $('ultimo-id').textContent = p.ultimo ? p.ultimo.id.slice(0, 8) : '';
    $('nesta-op').innerHTML = p.nestaOp ? esc(p.nestaOp) : '<span class="text-dz-cinza">—</span>';
    $('hoje').innerHTML = p.hoje
      ? `${esc(p.hoje.envases)}<br><span class="text-dz-cinza">${esc(p.hoje.kg)}</span>`
      : '<span class="text-dz-cinza">—</span>';

    const b = $('principal');
    const pr = p.principal;
    b.disabled = !pr;
    b.className =
      'flex h-20 items-center justify-center gap-3 rounded-2xl text-2xl font-extrabold shadow-lg shadow-black/30 transition active:scale-[0.98] ' +
      (!pr
        ? 'bg-white/5 text-white/20'
        : pr.estilo === 'perigo'
          ? 'border-2 border-red-400/70 bg-red-500/15 text-red-200'
          : 'bg-dz-ciano text-dz-grafite');
    b.innerHTML = pr
      ? `<span class="icone text-4xl">${pr.acao === 'liberar' ? 'refresh' : 'stop_circle'}</span>${esc(pr.texto)}`
      : '<span class="icone text-4xl">stop_circle</span>Encerrar OP';

    $('sair').classList.toggle('invisible', !p.sair);

    // OP fora da integração: pergunta ao operador.
    mostrar('op-manual', !!p.opPendente && p.coreOnline);
    $('op-manual-codigo').textContent = p.opPendente || '';

    // O painel de entrada fecha sozinho quando o campo deixa de estar selecionado
    // (a leitura chegou, pelo leitor, pela lista ou digitada).
    if (entradaAberta) {
      const l = p.leituras.find((x) => x.tipo === entradaAberta);
      if (l && l.selecionado) entradaVista = true;
      if (!l || !l.toque || (entradaVista && !l.selecionado && !digitando)) fecharEntrada();
    }

    cortina();
  }

  function cartao(l) {
    let corpo;
    if (l.situacao === 'erro') {
      corpo =
        `<div class="truncate text-2xl font-extrabold text-red-100">${esc(l.erro.valor)}</div>` +
        `<div class="line-clamp-2 text-sm font-semibold text-red-200">${esc(l.erro.motivo)}</div>`;
    } else if (l.codigo) {
      const apagado = l.situacao === 'confirmar' ? 'opacity-60' : '';
      corpo =
        `<div class="truncate text-2xl font-extrabold ${apagado}">${esc(l.codigo)}</div>` +
        `<div class="line-clamp-2 text-sm font-medium text-white/80 ${apagado}">${esc(l.descricao)}</div>` +
        (l.situacao === 'confirmar'
          ? '<div class="mt-1 text-xs font-semibold text-dz-ciano">Confirme: leia ou escolha</div>'
          : l.extra
            ? `<div class="mt-1 truncate text-xs font-semibold ${l.situacao === 'ok' ? 'text-emerald-200' : 'text-dz-ciano'}">${esc(l.extra)}</div>`
            : '') +
        (l.situacao === 'ok' && l.erro
          ? `<div class="mt-1 truncate text-xs font-semibold text-red-300">Recusado: ${esc(l.erro.valor)}</div>`
          : '');
    } else if (l.situacao === 'escolher') {
      corpo = '<div class="text-base font-semibold text-dz-ciano">Toque para escolher</div>';
    } else if (l.selecionado) {
      corpo = '<div class="text-base font-semibold text-dz-ciano">Leia agora</div>';
    } else {
      corpo = `<div class="text-base font-medium ${l.proxima ? 'text-dz-ciano' : 'text-white/30'}">${l.proxima ? 'Aguardando' : 'Não lido'}</div>`;
    }
    const modos = [
      l.modos.leitor ? '<span class="icone text-lg">barcode_reader</span>' : '',
      l.modos.lista ? '<span class="icone text-lg">list</span>' : '',
      l.modos.digitado ? '<span class="icone text-lg">keyboard</span>' : '',
      l.modos.pin ? '<span class="icone text-lg">pin</span>' : '',
    ].join('');
    const selo = l.selecionado
      ? '<span class="absolute left-3 top-3 rounded-full bg-dz-ciano px-2 py-0.5 text-[10px] font-extrabold uppercase text-dz-grafite">selecionado</span>'
      : '';
    return (
      `<button type="button" data-tipo="${esc(l.tipo)}" ${l.toque ? '' : 'disabled'} ` +
      `class="relative flex min-h-0 flex-col rounded-2xl p-4 text-left shadow-lg shadow-black/20 transition ${CARTAO[l.situacao]} ${l.selecionado ? 'ring-4' : ''} ${l.toque ? 'active:scale-[0.98]' : ''}">` +
      selo +
      `<div class="mb-2 flex items-center gap-3">` +
      `<span class="flex h-10 w-10 items-center justify-center rounded-full bg-dz-grafite/70"><span class="icone text-2xl text-dz-ciano">${esc(l.icone)}</span></span>` +
      `<span class="text-xs font-semibold uppercase tracking-wider text-dz-cinza">${esc(l.titulo)}</span>` +
      `<span class="ml-auto">${STATUS[l.situacao]}</span></div>` +
      `<div class="min-h-0">${corpo}</div>` +
      (l.toque && modos
        ? `<span class="absolute bottom-3 right-3 flex h-9 items-center gap-1.5 rounded-full bg-black/20 px-3 text-white/70">${modos}</span>`
        : '') +
      `</button>`
    );
  }

  function cortina() {
    let texto = null;
    let detalhe = '';
    if (!conectado) {
      texto = 'Sem conexão com o servidor da tela';
      detalhe = 'Tentando reconectar…';
    } else if (painel && !painel.coreOnline) {
      texto = 'Aguardando o core da estação';
      detalhe = 'O serviço de envase não está respondendo.';
    }
    mostrar('cortina', !!texto);
    if (texto) {
      $('cortina-texto').textContent = texto;
      $('cortina-detalhe').textContent = detalhe;
    }
  }

  // ---------- ações ----------

  async function enviar(url, corpo) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(corpo),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        avisoLocal(j.erro || `falha (${r.status})`);
      }
      return r.ok;
    } catch {
      avisoLocal('sem conexão com o servidor da tela');
      return false;
    }
  }

  function avisoLocal(texto) {
    if (!painel) return;
    painel = { ...painel, mensagem: { nivel: 'erro', texto } };
    desenhar();
  }

  const comando = (acao) => enviar('/api/cmd', { acao });

  $('principal').addEventListener('click', () => {
    const pr = painel && painel.principal;
    if (!pr) return;
    if (pr.confirmar) return abrirConfirmacao(pr.confirmar, pr.texto, pr.acao);
    comando(pr.acao);
  });
  $('sair').addEventListener('click', () => comando('sair'));
  $('op-manual').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-acao]');
    if (b) comando(b.dataset.acao);
  });

  // Tocar num campo: o leitor passa a ler para ele, e abre a lista, o teclado ou o PIN.
  $('leituras').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-tipo]');
    if (!b || b.disabled) return;
    const l = painel.leituras.find((x) => x.tipo === b.dataset.tipo);
    if (!l) return;
    enviar('/api/selecionar', { campo: l.tipo });
    if (l.modos.lista || l.modos.digitado || l.modos.pin) abrirEntrada(l);
  });

  // ---------- confirmação ----------

  let acaoConfirmada = null;
  function abrirConfirmacao(texto, botao, acao) {
    acaoConfirmada = acao;
    $('confirmar-texto').textContent = texto;
    $('confirmar-sim').textContent = botao;
    mostrar('confirmar', true);
  }
  $('confirmar').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-confirmar]');
    if (!b) return;
    mostrar('confirmar', false);
    if (b.dataset.confirmar === 'sim' && acaoConfirmada) comando(acaoConfirmada);
    acaoConfirmada = null;
  });

  // ---------- painel de entrada do campo ----------

  let entradaAberta = null;
  // O core já mostrou o campo selecionado (antes disso, o painel ainda é o anterior ao toque).
  let entradaVista = false;
  const BOTAO =
    'flex h-14 items-center justify-center gap-2 rounded-2xl border border-white/15 text-lg font-semibold active:bg-white/10';

  function abrirEntrada(l) {
    entradaAberta = l.tipo;
    entradaVista = false;
    $('entrada-icone').textContent = l.icone;
    $('entrada-titulo').textContent = l.titulo;
    mostrar('entrada-leitor', l.modos.leitor);
    const botoes = [];
    if (l.modos.pin) {
      botoes.push(
        `<button type="button" data-entrada="pin" class="${BOTAO}"><span class="icone text-2xl">pin</span>PIN e senha</button>`,
      );
    }
    if (l.modos.digitado) {
      botoes.push(
        `<button type="button" data-entrada="digitar" class="${BOTAO}"><span class="icone text-2xl">keyboard</span>Digitar o código</button>`,
      );
    }
    $('entrada-botoes').innerHTML = botoes.join('');
    $('entrada-botoes').classList.toggle('hidden', !botoes.length);
    const lista = $('entrada-lista');
    lista.innerHTML = '';
    if (l.modos.lista) {
      lista.innerHTML = '<div class="p-4 text-center text-dz-cinza">Carregando…</div>';
      carregarLista(l.tipo);
    }
    mostrar('entrada', true);
  }

  async function carregarLista(campo) {
    const lista = $('entrada-lista');
    try {
      const r = await fetch(`/api/opcoes/${campo}`);
      const j = await r.json();
      if (entradaAberta !== campo) return;
      if (!r.ok) {
        lista.innerHTML = `<div class="p-4 text-center text-red-300">${esc(j.erro || 'falha')}</div>`;
        return;
      }
      lista.innerHTML = j.opcoes.length
        ? j.opcoes
            .map(
              (o) =>
                `<button type="button" data-codigo="${esc(o.codigo)}" class="flex min-h-[64px] shrink-0 items-center gap-4 rounded-2xl bg-dz-grafite px-4 text-left active:bg-dz-ciano active:text-dz-grafite">` +
                `<span class="text-xl font-extrabold">${esc(o.codigo)}</span>` +
                `<span class="min-w-0 flex-1 truncate text-base">${esc(o.descricao)}</span>` +
                (o.detalhe
                  ? `<span class="shrink-0 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold">${esc(o.detalhe)}</span>`
                  : '') +
                `</button>`,
            )
            .join('')
        : '<div class="p-4 text-center text-dz-cinza">Nada para escolher nesta estação</div>';
    } catch {
      lista.innerHTML =
        '<div class="p-4 text-center text-red-300">Sem conexão com o servidor da tela</div>';
    }
  }

  function fecharEntrada() {
    entradaAberta = null;
    mostrar('entrada', false);
  }

  $('entrada').addEventListener('click', (ev) => {
    if (ev.target.closest('[data-fechar]')) return fecharEntrada();
    const campo = entradaAberta;
    const l = painel.leituras.find((x) => x.tipo === campo);
    if (!l) return;
    const e = ev.target.closest('[data-entrada]');
    if (e && e.dataset.entrada === 'digitar') {
      return abrirTeclado(l.icone, `Digitar: ${l.titulo}`, [{ rotulo: 'Código' }], ([valor]) =>
        enviar('/api/leitura', { campo, valor }),
      );
    }
    if (e && e.dataset.entrada === 'pin') {
      return abrirTeclado(
        'pin',
        'Identificação por PIN',
        [{ rotulo: 'PIN' }, { rotulo: 'Senha', mascarar: true }],
        ([pin, senha]) => enviar('/api/identificar', { pin, senha }),
      );
    }
    const o = ev.target.closest('[data-codigo]');
    if (o) enviar('/api/escolher', { campo, valor: o.dataset.codigo });
  });

  // ---------- teclado (um ou mais campos) ----------

  const LINHAS = [
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
    ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
    ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', '-'],
    ['Z', 'X', 'C', 'V', 'B', 'N', 'M', '.', '/', '⌫'],
  ];
  const TECLA =
    'flex h-14 flex-1 items-center justify-center rounded-xl bg-dz-grafite text-2xl font-bold active:bg-dz-ciano active:text-dz-grafite';
  let digitando = null; // { campos, valores, ativo, aoConfirmar }

  $('teclado-teclas').innerHTML =
    LINHAS.map(
      (linha) =>
        `<div class="flex gap-2">${linha
          .map(
            (t) =>
              `<button type="button" data-tecla="${esc(t)}" class="${TECLA}">${t === '⌫' ? '<span class="icone text-3xl">backspace</span>' : esc(t)}</button>`,
          )
          .join('')}</div>`,
    ).join('') +
    `<div class="mt-1 flex gap-2">` +
    `<button type="button" data-tecla="cancelar" class="h-14 flex-1 rounded-xl border border-white/15 text-lg font-semibold active:bg-white/10">Cancelar</button>` +
    `<button type="button" data-tecla="limpar" class="h-14 flex-1 rounded-xl border border-white/15 text-lg font-semibold active:bg-white/10">Limpar</button>` +
    `<button type="button" data-tecla="ok" class="h-14 flex-[2] rounded-xl bg-dz-ciano text-xl font-extrabold text-dz-grafite active:opacity-80">Confirmar</button>` +
    `</div>`;

  function abrirTeclado(icone, titulo, campos, aoConfirmar) {
    digitando = { campos, valores: campos.map(() => ''), ativo: 0, aoConfirmar };
    $('teclado-icone').textContent = icone;
    $('teclado-titulo').textContent = titulo;
    mostrarCampos();
    mostrar('teclado', true);
  }

  function fecharTeclado() {
    digitando = null;
    mostrar('teclado', false);
  }

  function mostrarCampos() {
    const d = digitando;
    $('teclado-campos').innerHTML = d.campos
      .map((c, i) => {
        const v = d.valores[i];
        const texto = v
          ? esc(c.mascarar ? '•'.repeat(v.length) : v)
          : `<span class="text-white/25">${esc(c.rotulo)}</span>`;
        const ativo = i === d.ativo ? 'border-dz-ciano' : 'border-white/10';
        return (
          `<button type="button" data-campo="${i}" class="flex h-14 items-center gap-4 rounded-xl border-2 ${ativo} bg-dz-grafite px-4 text-left">` +
          (d.campos.length > 1
            ? `<span class="w-20 text-sm font-semibold uppercase text-dz-cinza">${esc(c.rotulo)}</span>`
            : '') +
          `<span class="text-3xl font-bold tracking-wide">${texto}</span></button>`
        );
      })
      .join('');
  }

  $('teclado-campos').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-campo]');
    if (!b || !digitando) return;
    digitando.ativo = Number(b.dataset.campo);
    mostrarCampos();
  });

  $('teclado-teclas').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-tecla]');
    const d = digitando;
    if (!b || !d) return;
    const t = b.dataset.tecla;
    const v = d.valores[d.ativo];
    if (t === 'cancelar') return fecharTeclado();
    if (t === 'limpar') d.valores[d.ativo] = '';
    else if (t === '⌫') d.valores[d.ativo] = v.slice(0, -1);
    else if (t === 'ok') {
      if (!v) return;
      // Com mais de um campo, Confirmar passa ao próximo vazio antes de enviar.
      const vazio = d.valores.findIndex((x) => !x);
      if (vazio >= 0) d.ativo = vazio;
      else {
        fecharTeclado();
        return d.aoConfirmar(d.valores);
      }
    } else if (v.length < 64) d.valores[d.ativo] = v + t;
    mostrarCampos();
  });

  // ---------- relógio e eventos ----------

  function relogio() {
    const d = new Date();
    $('relogio').textContent =
      `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  setInterval(relogio, 5000);
  relogio();

  const fonte = new EventSource('/eventos');
  fonte.onopen = () => {
    conectado = true;
    cortina();
  };
  fonte.onerror = () => {
    conectado = false;
    cortina();
  };
  fonte.onmessage = (ev) => {
    const p = JSON.parse(ev.data);
    // Atualizaram as telas com o quiosque aberto: recarrega para pegar a versão nova.
    if (versao && p.versao !== versao) return location.reload();
    versao = p.versao;
    painel = p;
    desenhar();
  };

  desenhar();
})();
