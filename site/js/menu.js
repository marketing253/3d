/* Menu do site 8ON: submenus (passar o mouse ou clicar no computador, sanfona no celular), teclado e Esc. */
(function () {
  var nav = document.getElementById("mnav"), btn = document.querySelector(".mnav-btn");
  if (!nav) return;
  var celular = window.matchMedia("(max-width: 960px)"), mouse = window.matchMedia("(hover: hover) and (pointer: fine)");
  var itens = Array.prototype.slice.call(nav.querySelectorAll(".mnav-item.tem-sub"));

  function fecha(exceto) {
    itens.forEach(function (it) {
      if (it === exceto) return;
      it.classList.remove("open");
      it.querySelector(".mnav-top").setAttribute("aria-expanded", "false");
    });
  }
  function abre(it, sim) {
    if (sim) fecha(it);
    it.classList.toggle("open", sim);
    it.querySelector(".mnav-top").setAttribute("aria-expanded", sim ? "true" : "false");
  }
  function fechaMenu() {
    nav.classList.remove("aberto");
    if (btn) btn.setAttribute("aria-expanded", "false");
    fecha();
  }

  itens.forEach(function (it) {
    var top = it.querySelector(".mnav-top"), t;
    // com mouse o passar já abre: o clique só garante aberto (senão o clique fecharia o que o mouse abriu)
    top.addEventListener("click", function () { abre(it, mouse.matches && !celular.matches ? true : !it.classList.contains("open")); });
    it.addEventListener("mouseenter", function () { if (mouse.matches && !celular.matches) { clearTimeout(t); abre(it, true); } });
    it.addEventListener("mouseleave", function () { if (mouse.matches && !celular.matches) t = setTimeout(function () { abre(it, false); }, 160); });
    it.addEventListener("keydown", function (e) {
      var links = Array.prototype.slice.call(it.querySelectorAll(".mnav-drop a")), i = links.indexOf(document.activeElement);
      if (e.key === "ArrowDown") { e.preventDefault(); abre(it, true); (links[i + 1] || links[0]).focus(); }
      if (e.key === "ArrowUp" && i >= 0) { e.preventDefault(); (links[i - 1] || top).focus(); }
    });
  });

  if (btn) btn.addEventListener("click", function () {
    var ab = nav.classList.toggle("aberto");
    btn.setAttribute("aria-expanded", ab ? "true" : "false");
    if (!ab) fecha();
  });
  nav.addEventListener("click", function (e) { if (e.target.closest("a")) fechaMenu(); });
  document.addEventListener("click", function (e) { if (!nav.contains(e.target) && !(btn && btn.contains(e.target))) { fecha(); if (celular.matches) fechaMenu(); } });
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    var aberto = itens.filter(function (it) { return it.classList.contains("open"); })[0];
    fecha(); if (aberto) aberto.querySelector(".mnav-top").focus();
    if (celular.matches && !aberto) fechaMenu();
  });
  celular.addEventListener ? celular.addEventListener("change", fechaMenu) : celular.addListener(fechaMenu);

  // marca o item da seção que está na tela
  var marcas = [];
  nav.querySelectorAll(".mnav-link[href*='#']").forEach(function (a) {
    var u = new URL(a.href, location.href);
    if (u.pathname !== location.pathname) return;
    var sec = document.getElementById(u.hash.slice(1));
    if (sec) marcas.push({ a: a, sec: sec });
  });
  if (marcas.length && "IntersectionObserver" in window) {
    var io = new IntersectionObserver(function (es) {
      es.forEach(function (en) { if (en.isIntersecting) marcas.forEach(function (m) { m.a.classList.toggle("active", m.sec === en.target); }); });
    }, { rootMargin: "-35% 0px -55% 0px" });
    marcas.forEach(function (m) { io.observe(m.sec); });
  }
})();
