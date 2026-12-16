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
  const ICONE_MENSAGEM = { ok: 'check_circle', info: 'info', aviso: 'warning', erro: 'error' };

  let painel = window.PAINEL_INICIAL;
  let versao = painel ? painel.versao : null;
  let conectado = true;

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
      `<span class="text-2xl font-bold">${esc(p.fase.texto)}</span>` +
      (p.bloqueios.length
        ? `<span class="ml-auto truncate text-sm font-semibold">${esc(p.bloqueios.join(' · '))}</span>`
        : '');

    $('leituras').innerHTML = p.leituras.map(cartao).join('');

    const m = $('mensagem');
    if (p.mensagem) {
      m.className = `flex h-12 shrink-0 items-center gap-3 rounded-2xl border px-4 ${FAIXA[p.mensagem.nivel]}`;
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
    $('hoje').innerHTML = p.hoje
      ? `${esc(p.hoje.envases)}<br><span class="text-dz-cinza">${esc(p.hoje.kg)}</span>`
      : '<span class="text-dz-cinza">—</span>';

    const b = $('principal');
    const cancelar = p.principal.acao === 'cancelar';
    b.disabled = !p.principal.habilitado;
    b.dataset.acao = p.principal.acao;
    b.className =
      'flex h-24 items-center justify-center gap-3 rounded-2xl text-2xl font-extrabold shadow-lg shadow-black/30 transition active:scale-[0.98] ' +
      (!p.principal.habilitado
        ? 'bg-white/10 text-white/30'
        : cancelar
          ? 'bg-red-500 text-white'
          : 'bg-dz-ciano text-dz-grafite');
    b.innerHTML = `<span class="icone text-4xl">${cancelar ? 'stop_circle' : 'play_circle'}</span>${esc(p.principal.texto)}`;

    $('sair').classList.toggle('invisible', !p.sair);

    cortina();
  }

  function cartao(l) {
    const lido = !!l.codigo;
    const borda = l.proxima ? 'ring-2 ring-dz-ciano' : lido ? 'ring-1 ring-emerald-400/30' : '';
    const status = lido
      ? '<span class="icone text-3xl text-emerald-400">check_circle</span>'
      : l.proxima
        ? '<span class="icone text-3xl text-dz-ciano animate-pulse">barcode_reader</span>'
        : '<span class="icone text-3xl text-white/20">radio_button_unchecked</span>';
    const corpo = lido
      ? `<div class="truncate text-2xl font-extrabold">${esc(l.codigo)}</div>` +
        `<div class="line-clamp-2 text-sm font-medium text-white/80">${esc(l.descricao)}</div>` +
        (l.extra
          ? `<div class="mt-1 truncate text-xs font-semibold text-dz-ciano">${esc(l.extra)}</div>`
          : '')
      : `<div class="text-base font-medium ${l.proxima ? 'text-dz-ciano' : 'text-white/30'}">${l.proxima ? 'Aguardando leitura' : 'Não lido'}</div>`;
    const digitar = l.digitavel
      ? `<span class="absolute bottom-3 right-3 flex h-9 items-center gap-1 rounded-full bg-white/10 px-3 text-xs font-semibold text-white/70"><span class="icone text-lg">keyboard</span>Digitar</span>`
      : '';
    return (
      `<button type="button" data-tipo="${esc(l.tipo)}" ${l.digitavel ? '' : 'disabled'} ` +
      `class="relative flex min-h-0 flex-col rounded-2xl bg-dz-slate p-4 text-left shadow-lg shadow-black/20 transition ${borda} ${l.digitavel ? 'active:scale-[0.98]' : ''}">` +
      `<div class="mb-2 flex items-center gap-3">` +
      `<span class="flex h-10 w-10 items-center justify-center rounded-full bg-dz-grafite/70"><span class="icone text-2xl text-dz-ciano">${esc(l.icone)}</span></span>` +
      `<span class="text-xs font-semibold uppercase tracking-wider text-dz-cinza">${esc(l.titulo)}</span>` +
      `<span class="ml-auto">${status}</span></div>` +
      `<div class="min-h-0">${corpo}</div>${digitar}</button>`
    );
  }

  function cortina() {
    const c = $('cortina');
    let texto = null;
    let detalhe = '';
    if (!conectado) {
      texto = 'Sem conexão com o servidor da tela';
      detalhe = 'Tentando reconectar…';
    } else if (painel && !painel.coreOnline) {
      texto = 'Aguardando o core da estação';
      detalhe = 'O serviço de envase não está respondendo.';
    }
    c.classList.toggle('hidden', !texto);
    c.classList.toggle('flex', !!texto);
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
    } catch {
      avisoLocal('sem conexão com o servidor da tela');
    }
  }

  function avisoLocal(texto) {
    if (!painel) return;
    painel = { ...painel, mensagem: { nivel: 'erro', texto } };
    desenhar();
  }

  $('principal').addEventListener('click', () => {
    const acao = $('principal').dataset.acao;
    if (acao === 'cancelar') return abrirConfirmacao('Cancelar o envase em andamento?');
    enviar('/api/cmd', { acao });
  });
  $('sair').addEventListener('click', () => enviar('/api/cmd', { acao: 'sair' }));

  $('leituras').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-tipo]');
    if (!b || b.disabled) return;
    const l = painel.leituras.find((x) => x.tipo === b.dataset.tipo);
    if (l && l.digitavel) abrirTeclado(l);
  });

  // ---------- confirmação ----------

  function abrirConfirmacao(texto) {
    $('confirmar-texto').textContent = texto;
    $('confirmar').classList.replace('hidden', 'flex');
  }
  $('confirmar').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-confirmar]');
    if (!b) return;
    $('confirmar').classList.replace('flex', 'hidden');
    if (b.dataset.confirmar === 'sim') enviar('/api/cmd', { acao: 'cancelar' });
  });

  // ---------- teclado ----------

  const LINHAS = [
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
    ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
    ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', '-'],
    ['Z', 'X', 'C', 'V', 'B', 'N', 'M', '.', '/', '⌫'],
  ];
  const TECLA =
    'flex h-14 flex-1 items-center justify-center rounded-xl bg-dz-grafite text-2xl font-bold active:bg-dz-ciano active:text-dz-grafite';
  let digitando = null;
  let valor = '';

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

  function abrirTeclado(l) {
    digitando = l;
    valor = '';
    $('teclado-icone').textContent = l.icone;
    $('teclado-titulo').textContent = `Digitar: ${l.titulo}`;
    mostrarValor();
    $('teclado').classList.replace('hidden', 'flex');
  }

  function fecharTeclado() {
    digitando = null;
    $('teclado').classList.replace('flex', 'hidden');
  }

  function mostrarValor() {
    $('teclado-valor').innerHTML = valor
      ? esc(valor)
      : '<span class="text-white/25">Digite o código</span>';
  }

  $('teclado-teclas').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-tecla]');
    if (!b || !digitando) return;
    const t = b.dataset.tecla;
    if (t === 'cancelar') return fecharTeclado();
    if (t === 'limpar') valor = '';
    else if (t === '⌫') valor = valor.slice(0, -1);
    else if (t === 'ok') {
      if (!valor) return;
      const tipo = digitando.tipo;
      fecharTeclado();
      return enviar('/api/leitura', { tipo, valor });
    } else if (valor.length < 64) valor += t;
    mostrarValor();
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
    // Durante o envase não há o que digitar: fecha o teclado se a fase mudou.
    if (digitando && !p.leituras.some((l) => l.tipo === digitando.tipo && l.digitavel)) {
      fecharTeclado();
    }
    desenhar();
  };

  desenhar();
})();
