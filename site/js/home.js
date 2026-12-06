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

})();
