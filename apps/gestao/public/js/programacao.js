// Programação da produção: arrastar as OPs entre as colunas (estações) e dentro delas, ou usar as
// setas e o "Mover para…" (tela de toque). Cada mudança vai para /programacao/mover com a nova
// ordem da coluna; se o servidor recusar (produto fora da estação, OP em envase), avisa e recarrega.
// Também a importação do CSV (o arquivo vai como texto para /programacao/importar).
(function () {
  var quadro = document.getElementById('quadro');

  function coluna(el) {
    return el.closest('[data-coluna]');
  }
  function ids(col) {
    return Array.prototype.map.call(col.querySelectorAll('[data-op]'), function (c) {
      return c.getAttribute('data-op');
    });
  }
  function contar() {
    document.querySelectorAll('[data-coluna]').forEach(function (col) {
      var n = col.querySelector('[data-n]');
      if (n) n.textContent = col.querySelectorAll('[data-op]').length;
    });
  }

  function salvar(card) {
    var col = coluna(card);
    card.classList.add('opacity-50');
    fetch('/programacao/mover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        op: card.getAttribute('data-op'),
        estacao: col.getAttribute('data-coluna') || null,
        ordem: ids(col),
      }),
    })
      .then(function (r) {
        return r.json().then(function (j) {
          if (!r.ok) throw new Error(j.erro || 'não foi possível mover');
        });
      })
      .then(function () {
        card.classList.remove('opacity-50');
        contar();
        // o "Mover para…" do card muda de opções com a coluna: recarrega quando muda de coluna
        if (card.getAttribute('data-de') !== col.getAttribute('data-coluna')) location.reload();
      })
      .catch(function (e) {
        alert(e.message);
        location.reload();
      });
  }

  if (quadro) {
    var arrastado = null;

    quadro.addEventListener('dragstart', function (e) {
      var card = e.target.closest && e.target.closest('[data-op]');
      if (!card) return;
      arrastado = card;
      card.setAttribute('data-de', coluna(card).getAttribute('data-coluna'));
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', card.getAttribute('data-codigo'));
      setTimeout(function () {
        card.classList.add('opacity-40');
      }, 0);
    });
    quadro.addEventListener('dragend', function () {
      if (arrastado) arrastado.classList.remove('opacity-40');
      document.querySelectorAll('[data-lista]').forEach(function (l) {
        l.classList.remove('ring-2', 'ring-blue-400');
      });
    });
    quadro.addEventListener('dragover', function (e) {
      if (!arrastado) return;
      var col = e.target.closest && e.target.closest('[data-coluna]');
      if (!col) return;
      e.preventDefault();
      var lista = col.querySelector('[data-lista]');
      document.querySelectorAll('[data-lista]').forEach(function (l) {
        l.classList.toggle('ring-2', l === lista);
        l.classList.toggle('ring-blue-400', l === lista);
      });
      // antes do primeiro card cujo meio está abaixo do ponteiro
      var depois = null;
      lista.querySelectorAll('[data-op]').forEach(function (c) {
        if (depois || c === arrastado) return;
        var r = c.getBoundingClientRect();
        if (e.clientY < r.top + r.height / 2) depois = c;
      });
      if (depois) lista.insertBefore(arrastado, depois);
      else lista.appendChild(arrastado);
    });
    quadro.addEventListener('drop', function (e) {
      if (!arrastado) return;
      e.preventDefault();
      var card = arrastado;
      arrastado = null;
      card.classList.remove('opacity-40');
      salvar(card);
    });

    quadro.addEventListener('click', function (e) {
      var b = e.target.closest('[data-subir],[data-descer]');
      if (!b) return;
      var card = b.closest('[data-op]');
      card.setAttribute('data-de', coluna(card).getAttribute('data-coluna'));
      if (b.hasAttribute('data-subir')) {
        if (!card.previousElementSibling) return;
        card.parentNode.insertBefore(card, card.previousElementSibling);
      } else {
        if (!card.nextElementSibling) return;
        card.parentNode.insertBefore(card.nextElementSibling, card);
      }
      salvar(card);
    });

    quadro.addEventListener('change', function (e) {
      var s = e.target.closest('[data-mover]');
      if (!s || !s.value) return;
      var card = s.closest('[data-op]');
      card.setAttribute('data-de', coluna(card).getAttribute('data-coluna'));
      var destino = document.querySelector(
        '[data-coluna="' + (s.value === '-' ? '' : s.value) + '"] [data-lista]',
      );
      destino.appendChild(card);
      salvar(card);
    });
  }

  // ---------- importação ----------

  var arquivo = document.getElementById('arquivo-csv');
  var dialogo = document.getElementById('resultado');
  document.querySelector('[data-acao="importar"]').addEventListener('click', function () {
    arquivo.value = '';
    arquivo.click();
  });
  arquivo.addEventListener('change', function () {
    var f = arquivo.files[0];
    if (!f) return;
    var leitor = new FileReader();
    leitor.onload = function () {
      // O Excel no Windows salva o CSV em Windows-1252; se não for UTF-8 válido, lê assim.
      var texto;
      try {
        texto = new TextDecoder('utf-8', { fatal: true }).decode(leitor.result);
      } catch {
        texto = new TextDecoder('windows-1252').decode(leitor.result);
      }
      fetch('/programacao/importar', {
        method: 'POST',
        headers: { 'Content-Type': 'text/csv; charset=utf-8' },
        body: texto,
      })
        .then(function (r) {
          return r.json().then(function (j) {
            if (!r.ok) throw new Error(j.erro || 'importação recusada');
            return j;
          });
        })
        .then(function (j) {
          document.getElementById('resultado-texto').textContent =
            j.criadas +
            ' OP(s) cadastrada(s), ' +
            j.atualizadas +
            ' programação(ões) atualizada(s)' +
            (j.erros.length ? ', ' + j.erros.length + ' linha(s) recusada(s):' : '.');
          var ul = document.getElementById('resultado-erros');
          ul.textContent = '';
          j.erros.forEach(function (t) {
            var li = document.createElement('li');
            li.textContent = t;
            ul.appendChild(li);
          });
          dialogo.showModal();
        })
        .catch(function (e) {
          alert(e.message);
        });
    };
    leitor.readAsArrayBuffer(f);
  });
  dialogo.querySelector('[data-acao="fechar"]').addEventListener('click', function () {
    dialogo.close();
    location.reload();
  });
})();
