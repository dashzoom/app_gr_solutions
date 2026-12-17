// Comportamento comum das telas do gerenciamento: tema claro/escuro e menu lateral (gaveta
// abaixo de 1024 px), como na plataforma OEE Box.
(function () {
  var html = document.documentElement;
  var temaBotao = document.getElementById('tema-botao');
  var temaIcone = document.getElementById('tema-icone');
  function mostrarTema() {
    if (temaIcone)
      temaIcone.textContent = html.classList.contains('dark') ? 'light_mode' : 'dark_mode';
  }
  mostrarTema();
  if (temaBotao) {
    temaBotao.addEventListener('click', function () {
      var escuro = !html.classList.contains('dark');
      html.classList.toggle('dark', escuro);
      localStorage.setItem('tema', escuro ? 'escuro' : 'claro');
      mostrarTema();
    });
  }

  var menu = document.getElementById('menu-lateral');
  var botao = document.getElementById('menu-botao');
  var fundo = document.getElementById('menu-fundo');
  if (!menu || !botao || !fundo) return;
  var movel = window.matchMedia('(max-width: 1023.98px)');
  function gaveta(abrir) {
    menu.classList.toggle('aberto', abrir);
    fundo.hidden = !abrir;
    botao.setAttribute('aria-expanded', String(abrir));
  }
  function modo() {
    menu.hidden = false;
    gaveta(false);
    if (!movel.matches) botao.setAttribute('aria-expanded', 'true');
  }
  modo();
  movel.addEventListener('change', modo);
  botao.addEventListener('click', function () {
    var aberto = botao.getAttribute('aria-expanded') === 'true';
    if (movel.matches) return gaveta(!aberto);
    botao.setAttribute('aria-expanded', String(!aberto));
    menu.hidden = aberto;
  });
  fundo.addEventListener('click', function () {
    gaveta(false);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && menu.classList.contains('aberto')) gaveta(false);
  });
})();
