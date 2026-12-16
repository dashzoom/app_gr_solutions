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
    // A lista de produtos fecha sozinha quando deixa de valer.
    if (!p.opcoesProduto.length) mostrar('escolha', false);

    cortina();
  }

  function cartao(l) {
    const anel =
      l.proxima || l.situacao === 'confirmar' || l.situacao === 'escolher'
        ? 'ring-2 ring-dz-ciano'
        : l.situacao === 'ok'
          ? 'ring-1 ring-emerald-400/30'
          : '';
    const status = {
      ok: '<span class="icone text-3xl text-emerald-400">check_circle</span>',
      confirmar: '<span class="icone text-3xl text-dz-ciano animate-pulse">barcode_reader</span>',
      escolher: '<span class="icone text-3xl text-dz-ciano animate-pulse">touch_app</span>',
      aguardando: '<span class="icone text-3xl text-dz-ciano animate-pulse">barcode_reader</span>',
      vazio: '<span class="icone text-3xl text-white/20">radio_button_unchecked</span>',
    }[l.situacao];
    let corpo;
    if (l.codigo) {
      const apagado = l.situacao === 'confirmar' ? 'opacity-60' : '';
      corpo =
        `<div class="truncate text-2xl font-extrabold ${apagado}">${esc(l.codigo)}</div>` +
        `<div class="line-clamp-2 text-sm font-medium text-white/80 ${apagado}">${esc(l.descricao)}</div>` +
        (l.situacao === 'confirmar'
          ? '<div class="mt-1 text-xs font-semibold text-dz-ciano">Confirme lendo o código</div>'
          : l.extra
            ? `<div class="mt-1 truncate text-xs font-semibold text-dz-ciano">${esc(l.extra)}</div>`
            : '');
    } else if (l.situacao === 'escolher') {
      corpo = '<div class="text-base font-semibold text-dz-ciano">Toque para escolher</div>';
    } else {
      corpo = `<div class="text-base font-medium ${l.proxima ? 'text-dz-ciano' : 'text-white/30'}">${l.proxima ? 'Aguardando leitura' : 'Não lido'}</div>`;
    }
    const canto =
      l.toque === 'digitar'
        ? '<span class="icone text-lg">keyboard</span>Digitar'
        : l.toque === 'escolher'
          ? '<span class="icone text-lg">list</span>Escolher'
          : '';
    return (
      `<button type="button" data-tipo="${esc(l.tipo)}" ${l.toque ? '' : 'disabled'} ` +
      `class="relative flex min-h-0 flex-col rounded-2xl bg-dz-slate p-4 text-left shadow-lg shadow-black/20 transition ${anel} ${l.toque ? 'active:scale-[0.98]' : ''}">` +
      `<div class="mb-2 flex items-center gap-3">` +
      `<span class="flex h-10 w-10 items-center justify-center rounded-full bg-dz-grafite/70"><span class="icone text-2xl text-dz-ciano">${esc(l.icone)}</span></span>` +
      `<span class="text-xs font-semibold uppercase tracking-wider text-dz-cinza">${esc(l.titulo)}</span>` +
      `<span class="ml-auto">${status}</span></div>` +
      `<div class="min-h-0">${corpo}</div>` +
      (canto
        ? `<span class="absolute bottom-3 right-3 flex h-9 items-center gap-1 rounded-full bg-white/10 px-3 text-xs font-semibold text-white/70">${canto}</span>`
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
    } catch {
      avisoLocal('sem conexão com o servidor da tela');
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

  $('leituras').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-tipo]');
    if (!b || b.disabled) return;
    const l = painel.leituras.find((x) => x.tipo === b.dataset.tipo);
    if (l && l.toque === 'digitar') abrirTeclado(l);
    if (l && l.toque === 'escolher') abrirEscolha();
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

  // ---------- escolha do produto ----------

  function abrirEscolha() {
    $('escolha-lista').innerHTML = painel.opcoesProduto
      .map(
        (o) =>
          `<button type="button" data-codigo="${esc(o.codigo)}" class="flex min-h-[64px] items-center gap-4 rounded-2xl bg-dz-grafite px-4 text-left active:bg-dz-ciano active:text-dz-grafite">` +
          `<span class="text-xl font-extrabold">${esc(o.codigo)}</span>` +
          `<span class="min-w-0 flex-1 truncate text-base">${esc(o.descricao)}</span>` +
          `<span class="rounded-full bg-white/10 px-3 py-1 text-xs font-semibold">Válvula ${esc(o.valvula)}</span></button>`,
      )
      .join('');
    mostrar('escolha', true);
  }
  $('escolha').addEventListener('click', (ev) => {
    if (ev.target.closest('[data-fechar]')) return mostrar('escolha', false);
    const b = ev.target.closest('[data-codigo]');
    if (!b) return;
    mostrar('escolha', false);
    enviar('/api/escolher', { codigo: b.dataset.codigo });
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
    mostrar('teclado', true);
  }

  function fecharTeclado() {
    digitando = null;
    mostrar('teclado', false);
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
    // A leitura deixou de aceitar digitação: fecha o teclado.
    if (digitando && !p.leituras.some((l) => l.tipo === digitando.tipo && l.toque === 'digitar')) {
      fecharTeclado();
    }
    desenhar();
  };

  desenhar();
})();
