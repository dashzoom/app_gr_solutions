// Editor da grade de horários: turnos (nome, início, fim, dias e cor) com a prévia da semana ao
// vivo. Ao salvar, os turnos vão em JSON no campo "turnos"; o servidor valida de novo
// (apps/gestao/src/horarios.ts, validarTurnos), inclusive a sobreposição.
(function () {
  var PALETA = JSON.parse(document.getElementById('paleta').textContent);
  var turnos = JSON.parse(document.getElementById('turnos-iniciais').textContent);
  var lista = document.getElementById('turnos');
  var previa = document.getElementById('previa');
  var form = document.getElementById('form-grade');
  var campo = document.getElementById('turnos-campo');
  var LETRAS = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
  var NOMES = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  var SEMANA = [1, 2, 3, 4, 5, 6, 0];
  var HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

  function minutos(h) {
    return Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5));
  }
  function duracao(t) {
    var d = minutos(t.fim) - minutos(t.inicio);
    return d > 0 ? d : d + 1440;
  }
  function cor(t, i) {
    return PALETA[(t.cor === null || t.cor === undefined ? i : t.cor) % PALETA.length];
  }
  function valido(t) {
    return (
      t.nome.trim() &&
      HORA.test(t.inicio) &&
      HORA.test(t.fim) &&
      t.inicio !== t.fim &&
      t.dias.length
    );
  }
  function intervalos(t) {
    var r = [];
    t.dias.forEach(function (d) {
      var a = d * 1440 + minutos(t.inicio);
      var b = a + duracao(t);
      if (b <= 10080) r.push([a, b]);
      else r.push([a, 10080], [0, b - 10080]);
    });
    return r;
  }
  /** Índices dos turnos que se sobrepõem a outro. */
  function sobrepostos() {
    var s = {};
    for (var i = 0; i < turnos.length; i++) {
      for (var j = i + 1; j < turnos.length; j++) {
        if (!valido(turnos[i]) || !valido(turnos[j])) continue;
        intervalos(turnos[i]).forEach(function (x) {
          intervalos(turnos[j]).forEach(function (y) {
            if (Math.max(x[0], y[0]) < Math.min(x[1], y[1])) s[i] = s[j] = true;
          });
        });
      }
    }
    return s;
  }
  function el(tag, classe, texto) {
    var e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto;
    return e;
  }
  function botao(classe, icone, titulo, acao) {
    var b = el('button', classe);
    b.type = 'button';
    b.title = titulo;
    b.setAttribute('aria-label', titulo);
    b.appendChild(el('span', 'icone text-[20px]', icone));
    b.addEventListener('click', acao);
    return b;
  }

  function desenhar() {
    var ruins = sobrepostos();
    lista.textContent = '';
    turnos.forEach(function (t, i) {
      var linha = el(
        'div',
        'caixa flex flex-col gap-2 p-3' + (!valido(t) || ruins[i] ? ' ring-2 ring-red-500' : ''),
      );
      var topo = el('div', 'flex flex-wrap items-center gap-2');
      var quadrado = el('button', 'h-7 w-7 shrink-0 rounded-md ring-1 ring-black/10');
      quadrado.type = 'button';
      quadrado.title = 'Cor do turno (só na tela)';
      quadrado.style.background = cor(t, i);
      quadrado.addEventListener('click', function () {
        var atual = t.cor === null || t.cor === undefined ? i % PALETA.length : t.cor;
        t.cor = (atual + 1) % PALETA.length;
        desenhar();
      });
      var nome = el('input', 'campo min-w-[8rem] flex-1');
      nome.value = t.nome;
      nome.placeholder = 'Nome do turno';
      nome.maxLength = 60;
      nome.addEventListener('input', function () {
        t.nome = nome.value;
        desenharPrevia();
      });
      nome.addEventListener('change', desenhar);
      topo.append(quadrado, nome);
      ['inicio', 'fim'].forEach(function (k, n) {
        if (n === 1) topo.appendChild(el('span', 'suave', 'às'));
        var h = el('input', 'campo w-20 text-center tabular-nums');
        h.value = t[k];
        h.placeholder = '00:00';
        h.inputMode = 'numeric';
        h.maxLength = 5;
        h.setAttribute('aria-label', k === 'inicio' ? 'Início' : 'Fim');
        h.addEventListener('input', function () {
          var v = h.value.replace(/\D/g, '').slice(0, 4);
          if (v.length >= 3) v = v.slice(0, 2) + ':' + v.slice(2);
          h.value = v;
          t[k] = v;
          if (HORA.test(v)) desenhar();
        });
        topo.appendChild(h);
      });
      var info = '';
      if (HORA.test(t.inicio) && HORA.test(t.fim) && t.inicio !== t.fim) {
        var d = duracao(t);
        info = Math.floor(d / 60) + 'h' + (d % 60 ? String(d % 60).padStart(2, '0') : '');
        if (minutos(t.fim) <= minutos(t.inicio)) info += ', termina no dia seguinte';
      }
      topo.appendChild(el('span', 'text-xs suave', info));
      linha.appendChild(topo);

      var baixo = el('div', 'flex flex-wrap items-center gap-1');
      SEMANA.forEach(function (d) {
        var ligado = t.dias.indexOf(d) >= 0;
        var b = el(
          'button',
          'h-8 w-8 rounded-full text-xs font-bold ' +
            (ligado
              ? 'bg-blue-600 text-white'
              : 'bg-gray-200 text-gray-600 dark:bg-white/10 dark:text-gray-300'),
          LETRAS[d],
        );
        b.type = 'button';
        b.title = NOMES[d];
        b.setAttribute('aria-pressed', String(ligado));
        b.addEventListener('click', function () {
          t.dias = ligado
            ? t.dias.filter(function (x) {
                return x !== d;
              })
            : t.dias.concat([d]);
          desenhar();
        });
        baixo.appendChild(b);
      });
      [
        ['Seg–Sex', [1, 2, 3, 4, 5]],
        ['Todos', [0, 1, 2, 3, 4, 5, 6]],
        ['Nenhum', []],
      ].forEach(function (a) {
        var b = el('button', 'pilula ml-1 text-xs', a[0]);
        b.type = 'button';
        b.addEventListener('click', function () {
          t.dias = a[1].slice();
          desenhar();
        });
        baixo.appendChild(b);
      });
      baixo.appendChild(el('span', 'flex-1'));
      baixo.appendChild(
        botao('botao-icone', 'content_copy', 'Duplicar', function () {
          turnos.splice(i + 1, 0, {
            nome: t.nome + ' (cópia)',
            inicio: t.inicio,
            fim: t.fim,
            dias: [],
            cor: t.cor,
          });
          desenhar();
        }),
      );
      baixo.appendChild(
        botao('botao-icone', 'delete', 'Remover', function () {
          turnos.splice(i, 1);
          desenhar();
        }),
      );
      linha.appendChild(baixo);
      if (ruins[i])
        linha.appendChild(el('div', 'text-xs font-semibold text-red-600', 'Sobrepõe outro turno.'));
      else if (!t.dias.length)
        linha.appendChild(
          el('div', 'text-xs font-semibold text-red-600', 'Escolha ao menos um dia.'),
        );
      lista.appendChild(linha);
    });
    if (!turnos.length)
      lista.appendChild(el('div', 'text-sm suave', 'Nenhum turno: adicione o primeiro.'));
    desenharPrevia();
  }

  function desenharPrevia() {
    var colunas = SEMANA.map(function () {
      return [];
    });
    turnos.forEach(function (t, i) {
      if (!valido(t)) return;
      t.dias.forEach(function (d) {
        var a = minutos(t.inicio);
        var b = a + duracao(t);
        colunas[SEMANA.indexOf(d)].push([a, Math.min(b, 1440), cor(t, i), t.nome]);
        if (b > 1440) colunas[SEMANA.indexOf((d + 1) % 7)].push([0, b - 1440, cor(t, i), t.nome]);
      });
    });
    var html =
      '<div class="flex gap-1 text-[10px]"><div class="w-9 shrink-0"><div class="mb-1 h-4"></div>' +
      '<div class="relative h-48 suave"><span class="absolute right-1 top-0">00h</span>' +
      '<span class="absolute right-1 top-1/4 -translate-y-1/2">06h</span><span class="absolute right-1 top-1/2 -translate-y-1/2">12h</span>' +
      '<span class="absolute right-1 top-3/4 -translate-y-1/2">18h</span><span class="absolute bottom-0 right-1">24h</span></div></div>';
    colunas.forEach(function (blocos, c) {
      html +=
        '<div class="min-w-0 flex-1"><div class="mb-1 h-4 text-center font-semibold suave">' +
        NOMES[SEMANA[c]] +
        '</div><div class="relative h-48 overflow-hidden rounded-md bg-gray-100 dark:bg-white/5">';
      blocos.forEach(function (b) {
        var nome = document.createElement('span');
        nome.textContent = b[3];
        html +=
          '<div class="absolute inset-x-0.5 overflow-hidden rounded-sm px-1 font-semibold leading-tight text-white opacity-90" style="top:' +
          b[0] / 14.4 +
          '%;height:' +
          (b[1] - b[0]) / 14.4 +
          '%;background:' +
          b[2] +
          '">' +
          nome.innerHTML +
          '</div>';
      });
      html += '</div></div>';
    });
    previa.innerHTML = html + '</div>';
  }

  document.querySelector('[data-acao="novo"]').addEventListener('click', function () {
    var usadas = turnos.map(function (t, i) {
      return t.cor === null || t.cor === undefined ? i % PALETA.length : t.cor;
    });
    var livre = PALETA.findIndex(function (_c, i) {
      return usadas.indexOf(i) < 0;
    });
    turnos.push({
      nome: '',
      inicio: '',
      fim: '',
      dias: [1, 2, 3, 4, 5],
      cor: livre < 0 ? 0 : livre,
    });
    desenhar();
    var campos = lista.querySelectorAll('input');
    if (campos.length) campos[campos.length - 3].focus();
  });
  form.addEventListener('submit', function () {
    campo.value = JSON.stringify(
      turnos.map(function (t) {
        return {
          nome: t.nome.trim(),
          inicio: t.inicio,
          fim: t.fim,
          dias: t.dias,
          cor: t.cor === undefined ? null : t.cor,
        };
      }),
    );
  });
  desenhar();
})();
