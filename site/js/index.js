
/* ============================================================
   CONFIG: personalize aqui e pronto.
   ============================================================ */
const CONFIG = {
  brand: '8ON',
  // WhatsApp com DDI 55 + DDD + número, só dígitos.
  whatsapp: '5541987440009',
  cidade: 'Curitiba - PR',
  email: '',             // opcional, aparece no rodapé se preenchido
  mensagem: 'Olá! Vi o site da 8ON e quero deixar minha empresa ON. Pode me ajudar?'
};

(function () {
  const url = 'https://wa.me/' + CONFIG.whatsapp + '?text=' + encodeURIComponent(CONFIG.mensagem);
  document.querySelectorAll('.wa-link').forEach(function (a) {
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener';
  });

  // "Saiba mais" dos serviços abre o WhatsApp já falando do serviço certo
  document.querySelectorAll('.wa-serv').forEach(function (a) {
    const msg = 'Olá! Vi o site da 8ON e quero saber mais sobre ' + a.dataset.serv + '. Pode me ajudar?';
    a.href = 'https://wa.me/' + CONFIG.whatsapp + '?text=' + encodeURIComponent(msg);
    a.target = '_blank';
    a.rel = 'noopener';
  });

  const parts = ['© ' + new Date().getFullYear() + ' ' + CONFIG.brand + ' · Sua empresa ON.'];
  if (CONFIG.cidade) parts.push(CONFIG.cidade);
  if (CONFIG.email) parts.push(CONFIG.email);
  document.getElementById('footer-line').textContent = parts.join(' · ');
})();

/* Menu mobile */
(function () {
  const btn = document.querySelector('.menu-btn');
  const nav = document.querySelector('.nav');
  if (!btn || !nav) return;
  btn.addEventListener('click', function () {
    const open = nav.classList.toggle('open');
    btn.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  nav.querySelectorAll('a').forEach(function (a) {
    a.addEventListener('click', function () {
      nav.classList.remove('open');
      btn.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
    });
  });
})();

/* Menu marca a seção visível */
(function () {
  const links = [];
  document.querySelectorAll('.nav a[href^="#"]').forEach(function (a) {
    const sel = a.getAttribute('href');
    if (sel.length < 2) return;
    const sec = document.querySelector(sel);
    if (sec) links.push({ a: a, sec: sec });
  });
  if (!links.length || !('IntersectionObserver' in window)) return;
  const io = new IntersectionObserver(function (entries) {
    entries.forEach(function (en) {
      if (!en.isIntersecting) return;
      links.forEach(function (l) { l.a.classList.toggle('active', l.sec === en.target); });
    });
  }, { rootMargin: '-35% 0px -55% 0px' });
  links.forEach(function (l) { io.observe(l.sec); });
})();

/* Efeitos: barra de progresso, revelação ao rolar, tilt 3D e botões magnéticos */
(function () {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const bar = document.createElement('div');
  bar.id = 'scroll-progress';
  document.body.appendChild(bar);
  let ticking = false;
  addEventListener('scroll', function () {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function () {
      const max = document.documentElement.scrollHeight - innerHeight;
      bar.style.width = (max > 0 ? (scrollY / max) * 100 : 0) + '%';
      ticking = false;
    });
  }, { passive: true });

  if (reduced) return;

  const els = document.querySelectorAll('.card, .step, .pcard, .plan, .faq-item, .bpanel, .chip, .contact-pill, section h2, .section-lead, .why-intro, .why-close p, .final p');
  const counts = new Map();
  els.forEach(function (el) {
    el.classList.add('reveal');
    const n = counts.get(el.parentElement) || 0;
    counts.set(el.parentElement, n + 1);
    el.style.transitionDelay = Math.min(n * 90, 450) + 'ms';
  });
  const io = new IntersectionObserver(function (entries) {
    entries.forEach(function (en) {
      if (!en.isIntersecting) return;
      const el = en.target;
      el.classList.add('in');
      io.unobserve(el);
      // depois de revelar, limpa as classes para não brigar com os hovers
      setTimeout(function () {
        el.classList.remove('reveal', 'in');
        el.style.transitionDelay = '';
      }, 1300);
    });
  }, { threshold: 0.12, rootMargin: '4000px 0px -40px 0px' });
  els.forEach(function (el) { io.observe(el); });
  // Garantia: âncoras e rolagens muito rápidas podem pular elementos sem
  // nunca intersectar; qualquer coisa que ficou acima da tela é revelada.
  addEventListener('scroll', function () {
    document.querySelectorAll('.reveal:not(.in)').forEach(function (el) {
      if (el.getBoundingClientRect().bottom < 0) {
        el.classList.add('in');
        io.unobserve(el);
        el.classList.remove('reveal', 'in');
        el.style.transitionDelay = '';
      }
    });
  }, { passive: true });

  if (matchMedia('(pointer: fine)').matches) {
    document.querySelectorAll('.pcard:not(.p-cta)').forEach(function (card) {
      card.addEventListener('mousemove', function (e) {
        const r = card.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width - 0.5;
        const y = (e.clientY - r.top) / r.height - 0.5;
        card.style.transform = 'translateY(-4px) rotateX(' + (-y * 5).toFixed(2) + 'deg) rotateY(' + (x * 5).toFixed(2) + 'deg)';
      });
      card.addEventListener('mouseleave', function () { card.style.transform = ''; });
    });

    // Botões magnéticos
    document.querySelectorAll('.btn-cta').forEach(function (btn) {
      btn.addEventListener('mousemove', function (e) {
        const r = btn.getBoundingClientRect();
        const x = e.clientX - r.left - r.width / 2;
        const y = e.clientY - r.top - r.height / 2;
        btn.style.transform = 'translate(' + (x * 0.18).toFixed(1) + 'px,' + (y * 0.3).toFixed(1) + 'px)';
      });
      btn.addEventListener('mouseleave', function () { btn.style.transform = ''; });
    });
  }
})();
