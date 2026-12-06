/* Página inicial da 8ON: links de WhatsApp com a mensagem certa e o interruptor da empresa. */
(function () {
  var WHATS = "5541987440009";
  var PADRAO = "Olá! Vi o site da 8ON e quero deixar minha empresa ON. Pode me ajudar?";
  document.querySelectorAll(".wa-link, .wa").forEach(function (a) {
    a.href = "https://wa.me/" + WHATS + "?text=" + encodeURIComponent(a.getAttribute("data-msg") || PADRAO);
    a.target = "_blank"; a.rel = "noopener";
  });
  var ano = document.getElementById("ano-linha");
  if (ano) ano.textContent = "© " + new Date().getFullYear() + " 8ON · Sua empresa ON.";

  // a assinatura: a empresa sai do ar e entra no ar
  var liga = document.getElementById("liga"), chave = document.getElementById("interruptor");
  if (!liga || !chave) return;
  var sinal = liga.querySelector(".sinal-txt");
  function poe(on) {
    liga.setAttribute("data-on", on ? "true" : "false");
    chave.setAttribute("aria-checked", on ? "true" : "false");
    chave.setAttribute("aria-label", on ? "Desligar a empresa" : "Ligar a empresa");
    if (sinal) sinal.textContent = on ? "NO AR" : "FORA DO AR";
  }
  chave.addEventListener("click", function () { poe(liga.getAttribute("data-on") !== "true"); });
  // liga sozinho uma vez, quando aparece na tela (sem animação para quem prefere menos movimento)
  var calmo = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (calmo) { poe(true); return; }
  var feito = false;
  function ligaUmaVez() { if (feito) return; feito = true; setTimeout(function () { poe(true); }, 900); }
  if ("IntersectionObserver" in window) {
    var io = new IntersectionObserver(function (es) { if (es[0].isIntersecting) { ligaUmaVez(); io.disconnect(); } }, { threshold: .5 });
    io.observe(liga);
  } else ligaUmaVez();
})();
