/* Página inicial da 8ON: links de WhatsApp com a mensagem certa e o ano do rodapé. */
(function () {
  var WHATS = "5541987440009";
  var PADRAO = "Olá! Vi o site da 8ON e quero deixar minha empresa ON. Pode me ajudar?";
  document.querySelectorAll(".wa-link, .wa").forEach(function (a) {
    a.href = "https://wa.me/" + WHATS + "?text=" + encodeURIComponent(a.getAttribute("data-msg") || PADRAO);
    a.target = "_blank"; a.rel = "noopener";
  });
  var ano = document.getElementById("ano-linha");
  if (ano) ano.textContent = "© " + new Date().getFullYear() + " 8ON · Sua empresa ON.";
  // vitrine dos sistemas: entra ao rolar
  var cards = document.querySelectorAll(".sis-card");
  if (cards.length && "IntersectionObserver" in window && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    document.documentElement.classList.add("js-anima");
    var obs = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add("on"); obs.unobserve(e.target); } });
    }, { threshold: 0.2 });
    cards.forEach(function (c) { obs.observe(c); });
  }
})();
