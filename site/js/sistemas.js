(function(){
  var WHATS="5541987440009";
  document.querySelectorAll(".wa").forEach(function(a){
    a.href="https://wa.me/"+WHATS+"?text="+encodeURIComponent(a.getAttribute("data-msg")||"Olá!");
    a.target="_blank"; a.rel="noopener";
  });
  document.getElementById("ano").textContent=new Date().getFullYear();
})();
