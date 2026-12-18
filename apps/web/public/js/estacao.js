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
  const VAZIO = '<span class="text-dz-cinza">—</span>';
  const num = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 });
  const seg = new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const dia = (iso) =>
    iso ? new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) : '';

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
    const ce = $('estacao-central');
    ce.className = `flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-sm font-bold ${FAIXA[p.central.nivel]}`;
    ce.title = p.central.detalhe || '';
    ce.innerHTML = `<span class="icone text-base">settings_input_component</span>${esc(p.central.texto)}`;

    $('equipamentos').innerHTML = p.equipamentos
      .map(
        (e) =>
          `<span class="flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-dz-grafite/70 px-3 text-xs font-semibold" title="${esc(e.detalhe)}">` +
          `<span class="h-2.5 w-2.5 rounded-full ${PONTO[e.nivel]}"></span>${esc(e.nome)}</span>`,
      )
      .join('');

    const f = $('fase');
    f.className = `flex h-12 shrink-0 items-center gap-3 rounded-2xl border px-4 ${FAIXA[p.fase.nivel]}`;
    f.innerHTML =
      `<span class="icone text-3xl">${esc(p.fase.icone)}</span>` +
      `<span class="truncate text-xl font-bold">${esc(p.fase.texto)}</span>` +
      (p.bloqueios.length
        ? `<span class="ml-auto truncate text-xs font-semibold">${esc(p.bloqueios.join(' · '))}</span>`
        : '');

    $('leituras').innerHTML = p.leituras.map(cartao).join('');
    desenharOp(p);

    const m = $('mensagem');
    if (p.mensagem) {
      m.className = `flex h-11 shrink-0 items-center gap-3 rounded-2xl border px-4 ${FAIXA[p.mensagem.nivel] || FAIXA.info}`;
      m.innerHTML =
        `<span class="icone text-2xl">${ICONE_MENSAGEM[p.mensagem.nivel] || 'info'}</span>` +
        `<span class="truncate text-base font-semibold">${esc(p.mensagem.texto)}</span>`;
    } else {
      m.className =
        'flex h-11 shrink-0 items-center gap-3 rounded-2xl border border-transparent px-4';
      m.innerHTML = '';
    }

    $('peso').textContent = p.peso.balanca ?? '—';
    $('setpoint').textContent = p.peso.setpoint ?? '—';
    $('frasco').textContent = p.peso.frasco ?? '—';
    const v = p.valvula;
    const cv = $('valvula');
    cv.className = `rounded-2xl border px-3 py-1.5 shadow-lg shadow-black/20 ${FAIXA[v.nivel]}`;
    cv.innerHTML =
      `<div class="flex items-center text-[10px] font-semibold uppercase tracking-wider opacity-80">Comando da válvula` +
      `<span class="ml-auto flex shrink-0 gap-1 normal-case tracking-normal">${v.validacoes
        .map(
          (x) =>
            `<span title="Validação ${esc(x.nome)}" class="rounded-full px-1.5 text-[10px] font-bold ${x.ok ? 'bg-emerald-500/25 text-emerald-200' : 'bg-white/10 text-white/40'}">${esc(x.nome[0])}</span>`,
        )
        .join('')}</span></div>` +
      `<div class="flex items-center gap-2"><span class="icone text-2xl ${v.abrir ? 'animate-pulse' : ''}">${v.abrir ? 'valve' : 'block'}</span>` +
      `<span class="truncate text-base font-extrabold">${esc(v.texto)}</span></div>` +
      `<div class="truncate text-xs font-semibold opacity-80">${esc(v.detalhe)}</div>`;
    $('ultimo').innerHTML = p.ultimo
      ? `<span class="${TEXTO[p.ultimo.nivel]}">${esc(p.ultimo.texto)}</span>`
      : VAZIO;
    $('ultimo-id').textContent = p.ultimo ? p.ultimo.id.slice(-8) : '';
    $('hoje').innerHTML = p.hoje
      ? `${esc(p.hoje.envases)} <span class="text-dz-cinza">· ${esc(p.hoje.kg)}</span>`
      : VAZIO;

    const b = $('principal');
    const pr = p.principal;
    b.disabled = !pr;
    b.className =
      'flex h-20 items-center justify-center gap-3 rounded-2xl text-2xl font-extrabold shadow-lg shadow-black/30 transition active:scale-[0.98] ' +
      (pr && p.op && p.op.completa ? 'animate-pulse ' : '') +
      (!pr
        ? 'bg-white/5 text-white/20'
        : pr.estilo === 'perigo'
          ? 'border-2 border-red-400/70 bg-red-500/15 text-red-200'
          : 'bg-dz-ciano text-dz-grafite');
    b.innerHTML = pr
      ? `<span class="icone text-4xl">${{ liberar: 'refresh', concluir_op: 'task_alt' }[pr.acao] || 'stop_circle'}</span>${esc(pr.texto)}`
      : '<span class="icone text-4xl">stop_circle</span>Encerrar OP';

    $('sair').classList.toggle('invisible', !p.sair);
    $('limpar').disabled = !p.limpar;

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

  // Cartão compacto de uma identificação: o que foi lido e a validação.
  function cartao(l) {
    let linha1;
    let linha2 = '';
    if (l.situacao === 'erro') {
      linha1 = `<span class="text-red-100">${esc(l.erro.valor)}</span>`;
      linha2 = `<span class="text-red-200">${esc(l.erro.motivo)}</span>`;
    } else if (l.codigo) {
      const apagado = l.situacao === 'confirmar' ? 'opacity-60' : '';
      linha1 = `<span class="${apagado}">${esc(l.codigo)}</span>`;
      if (l.situacao === 'confirmar')
        linha2 = '<span class="text-dz-ciano">Confirme: leia ou escolha</span>';
      else if (l.situacao === 'ok' && l.erro)
        linha2 = `<span class="text-red-300">Recusado: ${esc(l.erro.valor)}</span>`;
      else if (l.extra)
        linha2 = `<span class="${l.situacao === 'ok' ? 'text-emerald-200' : 'text-dz-ciano'}">${esc(l.extra)}</span>`;
      else linha2 = `<span class="text-white/70">${esc(l.descricao)}</span>`;
    } else if (l.situacao === 'escolher') {
      linha1 = '<span class="text-base font-semibold text-dz-ciano">Toque para escolher</span>';
    } else if (l.selecionado) {
      linha1 = '<span class="text-base font-semibold text-dz-ciano">Leia agora</span>';
    } else {
      linha1 = `<span class="text-base font-medium ${l.proxima ? 'text-dz-ciano' : 'text-white/30'}">${l.proxima ? 'Aguardando' : 'Não lido'}</span>`;
    }
    const modos = [
      l.modos.leitor ? 'barcode_reader' : '',
      l.modos.lista ? 'list' : '',
      l.modos.digitado ? 'keyboard' : '',
      l.modos.pin ? 'pin' : '',
    ]
      .filter(Boolean)
      .map((m) => `<span class="icone text-sm">${m}</span>`)
      .join('');
    return (
      `<button type="button" data-tipo="${esc(l.tipo)}" ${l.toque ? '' : 'disabled'} ` +
      `class="relative flex min-h-0 flex-1 items-center gap-3 rounded-2xl px-3 text-left shadow-lg shadow-black/20 transition ${CARTAO[l.situacao]} ${l.selecionado ? 'ring-4' : ''} ${l.toque ? 'active:scale-[0.98]' : ''}">` +
      `<span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-dz-grafite/70"><span class="icone text-2xl text-dz-ciano">${esc(l.icone)}</span></span>` +
      `<span class="flex min-w-0 flex-1 flex-col">` +
      `<span class="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-dz-cinza">${esc(l.titulo)}` +
      (l.selecionado
        ? '<span class="ml-1 rounded-full bg-dz-ciano px-1.5 text-[9px] font-extrabold text-dz-grafite">LEIA</span>'
        : '') +
      (l.toque && modos ? `<span class="ml-auto flex gap-0.5 text-white/50">${modos}</span>` : '') +
      `</span>` +
      `<span class="truncate text-xl font-extrabold leading-tight">${linha1}</span>` +
      (linha2
        ? `<span class="line-clamp-2 break-words text-xs font-semibold">${linha2}</span>`
        : '') +
      `</span>` +
      `<span class="shrink-0">${STATUS[l.situacao]}</span>` +
      `</button>`
    );
  }

  // OP em andamento: plano do ERP, progresso (envases e kg) e os envases registrados.
  function desenharOp(p) {
    const o = p.op;
    const el = $('op');
    if (!o) {
      el.innerHTML =
        '<div class="flex flex-1 flex-col items-center justify-center gap-2 text-dz-cinza">' +
        '<span class="icone text-6xl text-white/15">assignment</span>' +
        '<span class="text-lg font-semibold">Nenhuma OP em andamento</span>' +
        '<span class="text-sm">Os envases da OP aparecem aqui</span></div>';
      return;
    }
    const info = [o.lote ? `Lote ${o.lote}` : '', o.data ? `Prevista ${o.data}` : '']
      .filter(Boolean)
      .join(' · ');
    const barra =
      o.pct === null
        ? '<div class="mt-2 text-xs font-semibold text-dz-cinza">Sem quantidade prevista (OP fora da integração)</div>'
        : `<div class="mt-2 h-4 overflow-hidden rounded-full bg-dz-grafite">` +
          `<div class="h-full rounded-full transition-all ${o.completa ? 'bg-emerald-400' : 'bg-dz-ciano'}" style="width:${o.pct}%"></div></div>`;
    const linhas = p.registros.length
      ? p.registros
          .map(
            (r) =>
              `<tr class="border-t border-white/5">` +
              `<td class="py-1.5 pl-2 text-dz-cinza">${r.n}</td>` +
              `<td class="py-1.5">${esc(r.hora)}</td>` +
              `<td class="py-1.5 text-right font-bold ${TEXTO[r.nivel]}">${esc(r.peso)}</td>` +
              `<td class="py-1.5 text-right text-dz-cinza">${esc(r.tempo)}</td>` +
              `<td class="py-1.5 pr-2 text-right font-mono text-xs text-white/30">${esc(r.id.slice(-8))}</td></tr>`,
          )
          .join('')
      : '<tr><td colspan="5" class="py-6 text-center text-dz-cinza">Nenhum envase nesta OP ainda</td></tr>';
    el.innerHTML =
      `<div class="flex items-start gap-3">` +
      `<div class="min-w-0 flex-1">` +
      `<div class="flex items-center gap-2"><span class="truncate text-2xl font-extrabold">${esc(o.codigo)}</span>` +
      (o.manual
        ? '<span class="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-200">manual</span>'
        : '') +
      (o.completa
        ? '<span class="rounded-full bg-emerald-500/25 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-200">completa</span>'
        : '') +
      `<button type="button" id="cancelar-op-abrir" class="ml-auto flex h-9 shrink-0 items-center gap-1 rounded-full bg-white/5 px-3 text-sm font-semibold text-red-300 active:bg-red-500/30"><span class="icone text-xl">cancel</span>Cancelar OP</button>` +
      `</div>` +
      `<div class="truncate text-sm text-white/80">${esc(o.descricao)}</div>` +
      (info ? `<div class="truncate text-xs font-semibold text-dz-cinza">${esc(info)}</div>` : '') +
      `</div>` +
      `<div class="shrink-0 text-right">` +
      `<div class="text-4xl font-extrabold tabular-nums leading-none ${o.completa ? 'text-emerald-300' : ''}">${esc(o.contagem)}</div>` +
      `<div class="mt-1 text-sm font-semibold tabular-nums text-dz-cinza">${esc(o.kg)}</div>` +
      `</div></div>` +
      barra +
      `<div class="mt-3 min-h-0 flex-1 overflow-y-auto rounded-xl bg-dz-grafite/50">` +
      `<table class="w-full text-sm tabular-nums"><thead class="sticky top-0 bg-dz-grafite text-[11px] uppercase tracking-wider text-dz-cinza">` +
      `<tr><th class="py-1.5 pl-2 text-left">#</th><th class="text-left">Hora</th><th class="text-right">Peso</th><th class="text-right">Tempo</th><th class="pr-2 text-right">ID</th></tr></thead>` +
      `<tbody>${linhas}</tbody></table></div>`;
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
  $('limpar').addEventListener('click', () => {
    if (painel && painel.limpar)
      abrirConfirmacao(painel.limpar.confirmar, 'Limpar leituras', 'limpar_leituras');
  });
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
      if (campo === 'op') {
        lista.innerHTML = tabelaOps(j.opcoes, true);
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

  // OPs da estação em tabela: na escolha (linhas tocáveis) e na consulta.
  function tabelaOps(opcoes, escolher) {
    if (!opcoes.length)
      return '<div class="p-4 text-center text-dz-cinza">Nenhuma OP liberada para esta estação</div>';
    const linhas = opcoes
      .map((o) => {
        const i = o.op || {};
        const prev = i.envases_previstos;
        const pct = prev ? Math.min(100, Math.round(((i.envases_feitos || 0) / prev) * 100)) : 0;
        const kg = i.kg_previsto ?? i.quantidade;
        return (
          `<tr ${escolher ? `data-codigo="${esc(o.codigo)}"` : ''} class="border-t border-white/5 ${escolher ? 'active:bg-dz-ciano active:text-dz-grafite' : ''}">` +
          `<td class="py-3 pl-3 text-lg font-extrabold">${esc(o.codigo)}</td>` +
          `<td class="max-w-[220px] truncate py-3">${esc(o.descricao)}</td>` +
          `<td class="py-3">${esc(i.lote || '')}</td>` +
          `<td class="py-3">${esc(dia(i.data_prevista))}</td>` +
          `<td class="py-3 text-right font-semibold">${kg == null ? '' : `${esc(num.format(kg))} kg`}</td>` +
          `<td class="max-w-[120px] truncate py-3 pl-3">${esc(i.embalagem || '')}</td>` +
          `<td class="py-3 pr-3 text-right"><div class="font-semibold">${esc(i.envases_feitos || 0)}/${esc(prev ?? '—')}</div>` +
          (prev
            ? `<div class="ml-auto mt-1 h-1.5 w-16 overflow-hidden rounded-full bg-white/10"><div class="h-full rounded-full bg-dz-ciano" style="width:${pct}%"></div></div>`
            : '') +
          `</td></tr>`
        );
      })
      .join('');
    return (
      `<table class="w-full text-sm tabular-nums"><thead class="sticky top-0 bg-dz-slate text-[11px] uppercase tracking-wider text-dz-cinza">` +
      `<tr><th class="py-2 pl-3 text-left">OP</th><th class="text-left">Produto</th><th class="text-left">Lote</th><th class="text-left">Data</th>` +
      `<th class="text-right">Quantidade</th><th class="pl-3 text-left">Embalagem</th><th class="pr-3 text-right">Envases</th></tr></thead>` +
      `<tbody>${linhas}</tbody></table>`
    );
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

  // ---------- menu e consultas ----------

  // Recarregar a tela (ex.: depois de uma atualização, ou se algo parou de responder).
  $('recarregar').addEventListener('click', () => location.reload());
  $('menu-abrir').addEventListener('click', () => {
    $('menu-info').textContent = painel ? `Versão ${painel.versao}` : '';
    mostrar('menu', true);
  });
  $('menu').addEventListener('click', (ev) => {
    if (ev.target === $('menu')) return mostrar('menu', false);
    const b = ev.target.closest('[data-menu]');
    if (!b) return;
    mostrar('menu', false);
    const m = b.dataset.menu;
    if (m === 'envases') abrirConsultaEnvases(painel && painel.op ? 'op' : 'hoje');
    else if (m === 'ops') abrirConsultaOps();
    else if (m === 'agente') {
      if (painel && painel.agente) location.href = painel.agente;
      else
        abrirInfo(
          'Configurações do equipamento',
          'O agente de host não está configurado nesta estação.',
        );
    } else if (m === 'gerenciamento') {
      // ?quiosque=1: o gerenciamento liga o teclado virtual e o "Voltar à operação".
      if (painel && painel.gerenciamento)
        location.href =
          painel.gerenciamento + (painel.gerenciamento.includes('?') ? '&' : '?') + 'quiosque=1';
      else
        abrirInfo(
          'Gerenciamento',
          'A tela de gerenciamento (cadastros, usuários, parâmetros e relatórios) ainda não está instalada nesta unidade. Quando estiver, ela abre por aqui.',
        );
    }
  });

  function abrirInfo(titulo, texto) {
    $('info-titulo').textContent = titulo;
    $('info-texto').textContent = texto;
    mostrar('info', true);
  }
  $('info').addEventListener('click', (ev) => {
    if (ev.target.closest('[data-fechar]')) mostrar('info', false);
  });

  const FILTROS = [
    ['op', 'OP atual'],
    ['hoje', 'Hoje'],
    ['semana', '7 dias'],
  ];
  let consulta = null;
  let consultaMantemAviso = false; // recarregar depois do cancelamento mantém o aviso

  function cabecalhoConsulta(icone, titulo) {
    if (!consultaMantemAviso) limparAvisoConsulta();
    consultaMantemAviso = false;
    $('consulta-icone').textContent = icone;
    $('consulta-titulo').textContent = titulo;
    $('consulta-total').textContent = '';
    $('consulta-tabela').innerHTML = '<div class="p-6 text-center text-dz-cinza">Carregando…</div>';
    mostrar('consulta', true);
  }

  async function lerJson(url) {
    try {
      const r = await fetch(url);
      const j = await r.json();
      if (!r.ok) throw new Error(j.erro || `falha (${r.status})`);
      return j;
    } catch (e) {
      $('consulta-tabela').innerHTML =
        `<div class="p-6 text-center text-red-300">${esc(e.message === 'Failed to fetch' ? 'Sem conexão com o servidor da tela' : e.message)}</div>`;
      return null;
    }
  }

  async function abrirConsultaEnvases(filtro) {
    consulta = `envases:${filtro}`;
    cabecalhoConsulta('table_view', 'Envases');
    $('consulta-filtros').innerHTML = FILTROS.map(
      ([f, t]) =>
        `<button type="button" data-filtro="${f}" class="h-10 rounded-full px-4 text-sm font-semibold ${f === filtro ? 'bg-dz-ciano text-dz-grafite' : 'bg-white/10 active:bg-white/20'}">${t}</button>`,
    ).join('');
    const j = await lerJson(`/api/consulta/envases?filtro=${filtro}`);
    if (!j || consulta !== `envases:${filtro}`) return;
    $('consulta-total').textContent = `${j.total.envases} envases · ${j.total.kg || '0 kg'}`;
    const TOL = { alto: 'acima', baixo: 'abaixo' };
    $('consulta-tabela').innerHTML = j.envases.length
      ? `<table class="w-full text-sm tabular-nums"><thead class="sticky top-0 bg-dz-slate text-[11px] uppercase tracking-wider text-dz-cinza">` +
        `<tr><th class="py-2 pl-3 text-left">Data</th><th class="text-left">Hora</th><th class="text-left">OP</th><th class="text-left">Produto</th>` +
        `<th class="text-left">Embalagem</th><th class="text-right">Peso</th><th class="text-right">Tempo</th><th class="pl-3 text-left">Tolerância</th>` +
        `<th class="text-left">Operador</th><th class="text-right">ID</th><th class="pr-3"></th></tr></thead><tbody>` +
        j.envases
          .map(
            (e) =>
              `<tr class="border-t border-white/5">` +
              `<td class="py-2 pl-3 text-dz-cinza">${esc(e.dia)}</td><td>${esc(e.hora)}</td>` +
              `<td class="font-bold">${esc(e.op_codigo)}${e.op_manual ? ' <span class="text-[10px] text-amber-300">MANUAL</span>' : ''}</td>` +
              `<td>${esc(e.produto)}</td><td>${esc(e.embalagem)}</td>` +
              `<td class="text-right font-bold ${e.fora_tolerancia ? 'text-amber-300' : 'text-emerald-300'}">${esc(e.peso)}</td>` +
              `<td class="text-right text-dz-cinza">${e.tempo_envase == null ? '' : `${esc(seg.format(e.tempo_envase))} s`}</td>` +
              `<td class="pl-3 ${e.fora_tolerancia ? 'text-amber-300' : 'text-dz-cinza'}">${e.fora_tolerancia ? esc(TOL[e.fora_tolerancia]) : 'ok'}</td>` +
              `<td class="max-w-[140px] truncate">${esc(e.operador || '')}</td>` +
              `<td class="text-right font-mono text-xs text-white/30">${esc(e.id.slice(-8))}</td>` +
              `<td class="py-1 pl-2 pr-3 text-right"><button type="button" data-cancelar="${esc(e.id)}" data-descricao="${esc(`${e.op_codigo} · ${e.dia} ${e.hora} · ${e.peso}`)}" class="flex h-10 items-center gap-1 rounded-full bg-white/5 px-3 text-sm font-semibold text-red-300 active:bg-red-500/30"><span class="icone text-xl">block</span>Cancelar</button></td></tr>`,
          )
          .join('') +
        '</tbody></table>'
      : `<div class="p-6 text-center text-dz-cinza">${filtro === 'op' && !(painel && painel.op) ? 'Nenhuma OP em andamento' : 'Nenhum envase'}</div>`;
  }

  // ---------- consulta de OPs: período e envases de cada OP ----------

  const hoje0 = () => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  };
  const somarDias = (d, n) => {
    const r = new Date(d);
    r.setDate(r.getDate() + n);
    return r;
  };
  const aaaammdd = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const ddmmaaaa = (d) => d.toLocaleDateString('pt-BR');
  // [chave, texto, dias antes de hoje, dias depois de hoje]
  const PERIODOS = [
    ['hoje', 'Hoje', 0, 0],
    ['7', '7 dias', 6, 0],
    ['30', '30 dias', 29, 0],
    ['prox', 'Próximos 30 dias', 0, 30],
  ];
  const SITUACAO = {
    liberada: ['Liberada', 'bg-white/10 text-white/70'],
    andamento: ['Em andamento', 'bg-dz-ciano/20 text-dz-ciano'],
    completa: ['Completa', 'bg-emerald-500/25 text-emerald-200'],
    concluida: ['Concluída', 'bg-emerald-700/40 text-emerald-100'],
    manual: ['Manual', 'bg-amber-500/20 text-amber-200'],
  };
  let periodoOps = { de: somarDias(hoje0(), -6), ate: hoje0() };
  const expandidas = new Set();

  function filtrosOps() {
    const { de, ate } = periodoOps;
    const chip = (ativo) =>
      `h-10 rounded-full px-4 text-sm font-semibold ${ativo ? 'bg-dz-ciano text-dz-grafite' : 'bg-white/10 active:bg-white/20'}`;
    const seta = (alvo, passo, icone) =>
      `<button type="button" data-periodo="${alvo}" data-passo="${passo}" class="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 active:bg-white/20"><span class="icone text-xl">${icone}</span></button>`;
    return (
      PERIODOS.map(
        ([k, t, antes, depois]) =>
          `<button type="button" data-periodo="${k}" class="${chip(de.getTime() === somarDias(hoje0(), -antes).getTime() && ate.getTime() === somarDias(hoje0(), depois).getTime())}">${t}</button>`,
      ).join('') +
      `<span class="ml-auto flex items-center gap-1 rounded-full bg-dz-slate px-2 py-1 text-sm font-semibold">` +
      `<span class="px-1 text-dz-cinza">De</span>${seta('de', -1, 'chevron_left')}<span class="w-24 text-center tabular-nums">${ddmmaaaa(de)}</span>${seta('de', 1, 'chevron_right')}` +
      `<span class="ml-2 px-1 text-dz-cinza">até</span>${seta('ate', -1, 'chevron_left')}<span class="w-24 text-center tabular-nums">${ddmmaaaa(ate)}</span>${seta('ate', 1, 'chevron_right')}` +
      `</span>`
    );
  }

  async function abrirConsultaOps() {
    consulta = 'ops';
    cabecalhoConsulta('assignment', 'OPs da estação');
    $('consulta-filtros').innerHTML = filtrosOps();
    const chave = `ops:${aaaammdd(periodoOps.de)}:${aaaammdd(periodoOps.ate)}`;
    consulta = chave;
    const j = await lerJson(
      `/api/consulta/ops?de=${aaaammdd(periodoOps.de)}&ate=${aaaammdd(periodoOps.ate)}`,
    );
    if (!j || consulta !== chave) return;
    $('consulta-total').textContent = `${j.ops.length} ${j.ops.length === 1 ? 'OP' : 'OPs'}`;
    $('consulta-tabela').innerHTML = j.ops.length
      ? `<table class="w-full text-sm tabular-nums"><thead class="sticky top-0 z-10 bg-dz-slate text-[11px] uppercase tracking-wider text-dz-cinza">` +
        `<tr><th class="w-12"></th><th class="py-2 text-left">OP</th><th class="text-left">Produto</th><th class="text-left">Lote</th><th class="text-left">Data</th>` +
        `<th class="text-right">Quantidade</th><th class="pl-3 text-left">Embalagem</th><th class="text-right">Envases</th><th class="text-right">Envasado</th><th class="pl-3 pr-3 text-left">Situação</th></tr></thead>` +
        `<tbody>${j.ops.map(linhaOp).join('')}</tbody></table>`
      : '<div class="p-6 text-center text-dz-cinza">Nenhuma OP no período</div>';
    for (const codigo of expandidas) {
      if (j.ops.some((o) => o.codigo === codigo)) carregarEnvasesOp(codigo);
      else expandidas.delete(codigo);
    }
  }

  function linhaOp(o) {
    const prev = o.envases_previstos;
    const pct = prev ? Math.min(100, Math.round((o.envases_feitos / prev) * 100)) : 0;
    const qtd = o.kg_previsto ?? o.quantidade;
    const [sit, cor] = SITUACAO[o.situacao] || SITUACAO.liberada;
    const aberta = expandidas.has(o.codigo);
    const cod = esc(o.codigo);
    return (
      `<tr data-op="${cod}" class="border-t border-white/5 ${aberta ? 'bg-white/5' : ''}">` +
      `<td class="py-2 pl-2"><button type="button" data-expandir="${cod}" ${o.envases_feitos ? '' : 'disabled'} class="flex h-10 w-10 items-center justify-center rounded-full ${o.envases_feitos ? 'bg-white/10 active:bg-white/20' : 'text-white/15'}"><span class="icone text-2xl">${aberta ? 'expand_less' : 'expand_more'}</span></button></td>` +
      `<td class="py-2 text-base font-extrabold">${cod}</td>` +
      `<td class="max-w-[200px] truncate">${esc(o.descricao)}</td>` +
      `<td>${esc(o.lote || '')}</td>` +
      `<td>${esc(o.data)}</td>` +
      `<td class="text-right font-semibold">${qtd == null ? '' : `${esc(num.format(qtd))} kg`}</td>` +
      `<td class="max-w-[110px] truncate pl-3">${esc(o.embalagem || '')}</td>` +
      `<td class="text-right"><div class="font-semibold">${esc(o.envases_feitos)}${prev ? `/${esc(prev)}` : ''}</div>` +
      (prev
        ? `<div class="ml-auto mt-1 h-1.5 w-16 overflow-hidden rounded-full bg-white/10"><div class="h-full rounded-full ${o.situacao === 'andamento' ? 'bg-dz-ciano' : 'bg-emerald-400'}" style="width:${pct}%"></div></div>`
        : '') +
      `</td>` +
      `<td class="text-right">${o.envases_feitos ? esc(o.kg) : ''}</td>` +
      `<td class="pl-3 pr-3"><span class="whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold ${cor}">${sit}</span></td>` +
      `</tr>` +
      (aberta
        ? `<tr data-envases="${cod}"><td colspan="10" class="bg-dz-grafite/60 px-4 py-3"><div class="text-center text-dz-cinza">Carregando…</div></td></tr>`
        : '')
    );
  }

  async function carregarEnvasesOp(codigo) {
    const cel = () =>
      [...document.querySelectorAll('[data-envases]')]
        .find((tr) => tr.dataset.envases === codigo)
        ?.querySelector('td');
    try {
      const r = await fetch(`/api/consulta/envases?op=${encodeURIComponent(codigo)}`);
      const j = await r.json();
      if (!cel()) return;
      if (!r.ok) throw new Error(j.erro || `falha (${r.status})`);
      const TOL = { alto: 'acima', baixo: 'abaixo' };
      const n = j.envases.length;
      cel().innerHTML =
        `<div class="mb-2 text-xs font-semibold uppercase tracking-wider text-dz-cinza">${n} ${n === 1 ? 'envase' : 'envases'} nesta estação · ${esc(j.total.kg || '0 kg')}</div>` +
        `<table class="w-full text-sm tabular-nums"><thead class="text-[11px] uppercase tracking-wider text-dz-cinza"><tr>` +
        `<th class="py-1 text-left">#</th><th class="text-left">Data</th><th class="text-left">Hora</th><th class="text-left">Produto</th><th class="text-left">Embalagem</th>` +
        `<th class="text-right">Peso</th><th class="text-right">Tempo</th><th class="pl-3 text-left">Tolerância</th><th class="text-left">Operador</th><th class="text-right">ID</th></tr></thead><tbody>` +
        j.envases
          .map(
            (e, i) =>
              `<tr class="border-t border-white/5">` +
              `<td class="py-1.5 text-dz-cinza">${n - i}</td><td class="text-dz-cinza">${esc(e.dia)}</td><td>${esc(e.hora)}</td>` +
              `<td>${esc(e.produto)}</td><td>${esc(e.embalagem)}</td>` +
              `<td class="text-right font-bold ${e.fora_tolerancia ? 'text-amber-300' : 'text-emerald-300'}">${esc(e.peso)}</td>` +
              `<td class="text-right text-dz-cinza">${e.tempo_envase == null ? '' : `${esc(seg.format(e.tempo_envase))} s`}</td>` +
              `<td class="pl-3 ${e.fora_tolerancia ? 'text-amber-300' : 'text-dz-cinza'}">${e.fora_tolerancia ? esc(TOL[e.fora_tolerancia]) : 'ok'}</td>` +
              `<td class="max-w-[120px] truncate">${esc(e.operador || '')}</td>` +
              `<td class="text-right font-mono text-xs text-white/40">${esc(e.id.slice(-8))}</td></tr>`,
          )
          .join('') +
        '</tbody></table>';
    } catch (e) {
      if (cel()) cel().innerHTML = `<div class="text-center text-red-300">${esc(e.message)}</div>`;
    }
  }

  function ajustarPeriodo(b) {
    const k = b.dataset.periodo;
    const passo = Number(b.dataset.passo || 0);
    const p = periodoOps;
    if (passo) {
      p[k] = somarDias(p[k], passo);
      if (p.de > p.ate) {
        if (k === 'de') p.ate = p.de;
        else p.de = p.ate;
      }
    } else {
      const [, , antes, depois] = PERIODOS.find(([c]) => c === k);
      periodoOps = { de: somarDias(hoje0(), -antes), ate: somarDias(hoje0(), depois) };
    }
    abrirConsultaOps();
  }

  $('consulta').addEventListener('click', (ev) => {
    if (ev.target.closest('[data-fechar]')) {
      consulta = null;
      return mostrar('consulta', false);
    }
    const f = ev.target.closest('[data-filtro]');
    if (f) return abrirConsultaEnvases(f.dataset.filtro);
    const cx = ev.target.closest('[data-cancelar]');
    if (cx) return abrirCancelar(cx.dataset.cancelar, cx.dataset.descricao);
    const per = ev.target.closest('[data-periodo]');
    if (per) return ajustarPeriodo(per);
    const x = ev.target.closest('[data-expandir]');
    if (x && !x.disabled) {
      const codigo = x.dataset.expandir;
      if (expandidas.has(codigo)) expandidas.delete(codigo);
      else expandidas.add(codigo);
      // Redesenha só a linha da OP (e a dos envases), sem ir ao banco pelas outras.
      const tr = x.closest('tr');
      const det = tr.nextElementSibling;
      if (det && det.dataset.envases !== undefined) det.remove();
      x.querySelector('.icone').textContent = expandidas.has(codigo)
        ? 'expand_less'
        : 'expand_more';
      tr.classList.toggle('bg-white/5', expandidas.has(codigo));
      if (expandidas.has(codigo)) {
        tr.insertAdjacentHTML(
          'afterend',
          `<tr data-envases="${esc(codigo)}"><td colspan="10" class="bg-dz-grafite/60 px-4 py-3"><div class="text-center text-dz-cinza">Carregando…</div></td></tr>`,
        );
        carregarEnvasesOp(codigo);
      }
    }
  });

  // ---------- cancelar a OP (lida ou escolhida errada) ----------

  const MOTIVOS_OP = ['OP lida errada', 'OP escolhida errada', 'OP não é desta estação', 'Outro'];
  let opCancelando = null; // { codigo, supervisor }
  $('cancelar-op-motivos').innerHTML = MOTIVOS_OP.map(
    (m) =>
      `<button type="button" data-motivo-op="${esc(m)}" class="h-14 rounded-2xl bg-dz-grafite px-3 text-left text-base font-semibold active:bg-dz-ciano active:text-dz-grafite">${esc(m)}</button>`,
  ).join('');

  $('op').addEventListener('click', (ev) => {
    if (!ev.target.closest('#cancelar-op-abrir') || !painel || !painel.op) return;
    const o = painel.op;
    opCancelando = { codigo: o.codigo, supervisor: o.cancelarComSupervisor };
    $('cancelar-op-codigo').textContent = o.codigo;
    $('cancelar-op-aviso').textContent = o.cancelarComSupervisor
      ? 'Precisa de um supervisor (permissão para cancelar OP), com PIN e senha.'
      : '';
    mostrar('cancelar-op', true);
  });

  async function pedirCancelarOp(corpo) {
    try {
      const r = await fetch('/api/supervisor/cancelar-op', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(corpo),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) abrirInfo('Cancelar a OP', j.erro || `falha (${r.status})`);
    } catch {
      abrirInfo('Cancelar a OP', 'Sem conexão com o servidor da tela');
    }
  }

  $('cancelar-op').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-motivo-op]');
    if (!b) return;
    mostrar('cancelar-op', false);
    const motivo = b.dataset.motivoOp;
    const alvo = opCancelando;
    if (!motivo || !alvo) return;
    if (!alvo.supervisor) return void pedirCancelarOp({ motivo });
    abrirTeclado(
      'shield_person',
      'Autorização do supervisor',
      [{ rotulo: 'PIN' }, { rotulo: 'Senha', mascarar: true }],
      ([pin, senha]) => pedirCancelarOp({ motivo, pin, senha }),
    );
  });

  // ---------- cancelar envase (supervisor, se o parâmetro pedir) ----------

  const MOTIVOS = [
    'Peso fora do esperado',
    'Embalagem danificada',
    'Envase de teste',
    'Registro em duplicidade',
    'Produto ou embalagem errados',
    'Outro',
  ];
  let cancelando = null; // id da produção
  $('cancelar-motivos').innerHTML = MOTIVOS.map(
    (m) =>
      `<button type="button" data-motivo="${esc(m)}" class="h-14 rounded-2xl bg-dz-grafite px-3 text-left text-base font-semibold active:bg-dz-ciano active:text-dz-grafite">${esc(m)}</button>`,
  ).join('');

  function avisoConsulta(nivel, texto) {
    const el = $('consulta-aviso');
    el.className = `flex shrink-0 items-center gap-3 rounded-2xl px-4 py-3 text-lg font-semibold ${nivel === 'ok' ? 'bg-emerald-500/15 text-emerald-200' : 'bg-red-500/15 text-red-200'}`;
    el.innerHTML = `<span class="icone text-2xl">${nivel === 'ok' ? 'check_circle' : 'error'}</span>${esc(texto)}`;
  }
  function limparAvisoConsulta() {
    $('consulta-aviso').className = 'hidden';
  }

  function abrirCancelar(id, descricao) {
    cancelando = id;
    $('cancelar-envase').textContent = descricao;
    $('cancelar-aviso').textContent = comSupervisorEnvase()
      ? 'Precisa de um supervisor (permissão para cancelar envase), com PIN e senha.'
      : 'Fica registrado em nome do operador identificado.';
    mostrar('cancelar', true);
  }

  const comSupervisorEnvase = () => !painel || painel.cancelarEnvaseComSupervisor;

  async function pedirCancelarEnvase(corpo) {
    try {
      const r = await fetch('/api/supervisor/cancelar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(corpo),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return avisoConsulta('erro', j.erro || `falha (${r.status})`);
      avisoConsulta('ok', j.texto);
      consultaMantemAviso = true;
      const filtro = consulta && consulta.startsWith('envases:') ? consulta.slice(8) : 'hoje';
      abrirConsultaEnvases(filtro);
    } catch {
      avisoConsulta('erro', 'Sem conexão com o servidor da tela');
    }
  }

  $('cancelar').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-motivo]');
    if (!b) return;
    mostrar('cancelar', false);
    const motivo = b.dataset.motivo;
    const id = cancelando;
    if (!motivo || !id) return;
    if (!comSupervisorEnvase()) return void pedirCancelarEnvase({ producao_id: id, motivo });
    abrirTeclado(
      'shield_person',
      'Autorização do supervisor',
      [{ rotulo: 'PIN' }, { rotulo: 'Senha', mascarar: true }],
      ([pin, senha]) => pedirCancelarEnvase({ producao_id: id, motivo, pin, senha }),
    );
  });

  // ---------- teclado (um ou mais campos) ----------

  const LINHAS = [
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
    ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
    ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', '-'],
    ['⇧', 'Z', 'X', 'C', 'V', 'B', 'N', 'M', '.', '/', '⌫'],
  ];
  const TECLA =
    'flex h-14 flex-1 items-center justify-center rounded-xl bg-dz-grafite text-2xl font-bold active:bg-dz-ciano active:text-dz-grafite';
  let digitando = null; // { campos, valores, ativo, aoConfirmar }
  // ⇧ alterna maiúsculas e minúsculas (senhas); cada teclado novo começa em maiúsculas.
  let minusculas = false;
  const ehLetra = (t) => /^[A-Z]$/.test(t);
  const rotuloTecla = (t) => {
    if (t === '⌫') return '<span class="icone text-3xl">backspace</span>';
    if (t === '⇧')
      return `<span class="icone text-3xl">${minusculas ? 'keyboard_capslock' : 'shift'}</span>`;
    return esc(ehLetra(t) && minusculas ? t.toLowerCase() : t);
  };
  function desenharTeclas() {
    for (const b of $('teclado-teclas').querySelectorAll('[data-tecla]')) {
      const t = b.dataset.tecla;
      if (t.length === 1 || t === '⇧') b.innerHTML = rotuloTecla(t);
      if (t === '⇧') b.classList.toggle('ring-2', minusculas);
    }
  }

  $('teclado-teclas').innerHTML =
    LINHAS.map(
      (linha) =>
        `<div class="flex gap-2">${linha
          .map(
            (t) =>
              `<button type="button" data-tecla="${esc(t)}" class="${TECLA}${t === '⇧' ? ' ring-dz-ciano' : ''}">${rotuloTecla(t)}</button>`,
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
    minusculas = false;
    desenharTeclas();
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
    if (t === '⇧') {
      minusculas = !minusculas;
      return desenharTeclas();
    }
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
    } else if (v.length < 64)
      d.valores[d.ativo] = v + (ehLetra(t) && minusculas ? t.toLowerCase() : t);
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
