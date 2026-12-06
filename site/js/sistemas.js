(function(){
  var WHATS="5541987440009";
  document.querySelectorAll(".wa").forEach(function(a){
    a.href="https://wa.me/"+WHATS+"?text="+encodeURIComponent(a.getAttribute("data-msg")||"Olá!");
    a.target="_blank"; a.rel="noopener";
  });
  var b=document.querySelector(".menu-btn"), n=document.getElementById("nav");
  b.addEventListener("click",function(){ var ab=n.classList.toggle("aberto"); b.setAttribute("aria-expanded",ab); });
  n.addEventListener("click",function(e){ if(e.target.closest("a")){ n.classList.remove("aberto"); b.setAttribute("aria-expanded","false"); } });
  document.getElementById("ano").textContent=new Date().getFullYear();
})();
