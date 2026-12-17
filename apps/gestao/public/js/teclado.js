// Teclado virtual do gerenciamento no quiosque da IHM (o onboard do sistema não abre lá).
// Mesmo teclado do agente de host (apps/host-agent/public/teclado.js): sobe na base da tela
// ao tocar num campo de texto e escreve direto nele. O layout só inclui este script quando
// o gerenciamento foi aberto pelo menu da IHM (?quiosque=1).
(function () {
  'use strict';

  var TIPOS = ['text', 'password', 'search', 'url', 'tel', 'email', 'number', ''];
  var PAGINAS = {
    letras: [
      ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
      ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
      ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', 'ç'],
      ['{shift}', 'z', 'x', 'c', 'v', 'b', 'n', 'm', '-', '{apagar}'],
      ['{simbolos}', '@', '.', '{espaco}', '_', '/', '{fechar}', '{ok}'],
    ],
    simbolos: [
      ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
      ['!', '@', '#', '$', '%', '&', '*', '(', ')', '?'],
      ['-', '_', '=', '+', '/', '\\', ':', ';', "'", '"'],
      ['[', ']', '{', '}', '<', '>', ',', '.', '~', '{apagar}'],
      ['{letras}', '|', '^', '{espaco}', '`', '´', '{fechar}', '{ok}'],
    ],
  };
  var ROTULOS = {
    '{shift}': '⇧',
    '{apagar}': '⌫',
    '{espaco}': 'espaço',
    '{simbolos}': '?123',
    '{letras}': 'abc',
    '{fechar}': 'Fechar',
    '{ok}': 'OK',
  };

  var pagina = 'letras';
  var maiuscula = false;
  var campo = null;

  var painel = document.createElement('div');
  painel.id = 'teclado';
  painel.setAttribute('aria-hidden', 'true');
  document.body.appendChild(painel);

  function desenhar() {
    var html = '';
    PAGINAS[pagina].forEach(function (linha) {
      html += '<div class="tecl-linha">';
      linha.forEach(function (t) {
        var especial = t.charAt(0) === '{' && t.length > 1;
        var texto = especial ? ROTULOS[t] : maiuscula ? t.toUpperCase() : t;
        var classe = 'tecl' + (especial ? ' tecl-' + t.slice(1, -1) : '');
        if (t === '{shift}' && maiuscula) classe += ' tecl-ativa';
        html +=
          '<button type="button" tabindex="-1" class="' +
          classe +
          '" data-t="' +
          t.replace(/"/g, '&quot;') +
          '">' +
          texto.replace(/</g, '&lt;') +
          '</button>';
      });
      html += '</div>';
    });
    painel.innerHTML = html;
  }

  function elegivel(el) {
    if (!el || el.disabled || el.readOnly) return false;
    if (el.tagName === 'TEXTAREA') return true;
    return (
      el.tagName === 'INPUT' && TIPOS.indexOf((el.getAttribute('type') || '').toLowerCase()) >= 0
    );
  }

  function abrir(el) {
    campo = el;
    if (!painel.classList.contains('aberto')) {
      pagina = 'letras';
      maiuscula = false;
      desenhar();
    }
    painel.classList.add('aberto');
    document.body.classList.add('com-teclado');
    document.body.style.paddingBottom = painel.offsetHeight + 'px';
    // O conteúdo fica num contêiner fixo (inset-0), que o padding do body não encolhe: sobe o
    // fundo dele para a área rolável (<main>) acabar onde o teclado começa.
    var area = areaFixa();
    if (area) area.style.bottom = painel.offsetHeight + 'px';
    setTimeout(function () {
      centralizar(el);
    }, 0);
  }

  function areaFixa() {
    var main = document.querySelector('main');
    var area = main && main.parentElement;
    return area && getComputedStyle(area).position === 'fixed' ? area : null;
  }
  // Com a área rolável (<main>) acabando no teclado, basta centralizar o campo nela.
  function centralizar(el) {
    (el.closest('label') || el).scrollIntoView({ block: 'center' });
  }

  function fechar() {
    painel.classList.remove('aberto');
    document.body.classList.remove('com-teclado');
    document.body.style.paddingBottom = '';
    var area = areaFixa();
    if (area) area.style.bottom = '';
    if (campo) campo.blur();
    campo = null;
  }

  function escrever(texto) {
    var el = campo;
    if (el.maxLength > 0 && el.value.length >= el.maxLength && texto) return;
    var ini;
    try {
      ini = el.selectionStart;
    } catch {
      ini = null;
    } // number/email não têm cursor
    if (ini === null || ini === undefined) {
      el.value = texto ? el.value + texto : el.value.slice(0, -1);
    } else {
      var fim = el.selectionEnd;
      if (!texto && ini === fim) ini = Math.max(0, ini - 1);
      el.setRangeText(texto, ini, fim, 'end');
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // OK: vai para o próximo campo do formulário; no último, envia (com a validação do form).
  function confirmar() {
    var form = campo.form;
    if (!form) return fechar();
    var campos = Array.prototype.filter.call(form.elements, elegivel);
    var prox = campos[campos.indexOf(campo) + 1];
    if (prox) {
      prox.focus();
      return;
    }
    var el = campo;
    fechar();
    if (form.requestSubmit) form.requestSubmit();
    else form.submit();
    if (!form.checkValidity()) el.focus();
  }

  // pointerdown com preventDefault: o campo não perde o foco ao tocar numa tecla.
  painel.addEventListener('pointerdown', function (ev) {
    ev.preventDefault();
    var b = ev.target.closest('[data-t]');
    if (!b || !campo) return;
    b.classList.add('tecl-tocada');
    setTimeout(function () {
      b.classList.remove('tecl-tocada');
    }, 150);
    var t = b.getAttribute('data-t');
    if (t === '{shift}') {
      maiuscula = !maiuscula;
      desenhar();
      return;
    }
    if (t === '{simbolos}' || t === '{letras}') {
      pagina = t.slice(1, -1);
      desenhar();
      return;
    }
    if (t === '{fechar}') return fechar();
    if (t === '{ok}') return confirmar();
    if (t === '{apagar}') return escrever('');
    escrever(t === '{espaco}' ? ' ' : maiuscula ? t.toUpperCase() : t);
    if (maiuscula) {
      maiuscula = false;
      desenhar();
    } // maiúscula vale para uma letra
  });

  document.addEventListener('focusin', function (ev) {
    if (elegivel(ev.target)) abrir(ev.target);
  });
  // Tocar de novo no campo já focado (depois do Fechar) reabre.
  document.addEventListener('pointerup', function (ev) {
    if (elegivel(ev.target) && !painel.classList.contains('aberto')) abrir(ev.target);
  });
  document.addEventListener('focusout', function () {
    setTimeout(function () {
      if (campo && !elegivel(document.activeElement)) fechar();
    }, 0);
  });

  // autofocus do login: pode vir antes ou depois deste script
  function conferirFoco() {
    if (elegivel(document.activeElement) && !campo) abrir(document.activeElement);
  }
  conferirFoco();
  window.addEventListener('load', conferirFoco);
})();
