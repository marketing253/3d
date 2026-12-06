/* Área "Sistemas" do painel: clientes da Urna CIPA e do Canal de Denúncia (sistemas.js no servidor).
   Cadastrar, liberar, suspender, renovar, nome, logo e cores, e mandar o acesso ao cliente.
   Usa só window.painel (api, toast, esc, brl). */
(() => {
  "use strict";
  const P = () => window.painel;
  const $ = s => document.querySelector(s);
  const esc = s => P().esc(s);
  const ALVO = { "sis-cipa": ["cipa", "#sisCipa"], "sis-canal": ["canal", "#sisCanal"] };
  const dados = {};          // por sistema: resposta do servidor
  let aberto = null;          // aba aberta
  let editando = null;        // {sistema, cliente|null}

  const hojeBR = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
  const dataBR = d => d ? d.split("-").reverse().join("/") : "";
  const diasAte = d => Math.round((new Date(d + "T12:00:00Z") - new Date(hojeBR() + "T12:00:00Z")) / 86400000);
  const somaMeses = (base, m) => { const d = new Date((base && base > hojeBR() ? base : hojeBR()) + "T12:00:00Z"); d.setUTCMonth(d.getUTCMonth() + m); return d.toISOString().slice(0, 10); };
  const slugDe = t => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  const zap = n => { const d = String(n || "").replace(/\D/g, ""); return d ? (d.length <= 11 ? "55" + d : d) : ""; };

  function situacao(c) {
    if (c.status !== "ativo") return ["Suspenso", "bad"];
    if (!c.validade) return ["Ativo, sem prazo", "good"];
    const d = diasAte(c.validade);
    if (d < 0) return ["Vencido em " + dataBR(c.validade), "bad"];
    if (d <= 30) return [d === 0 ? "Vence hoje" : `Vence em ${d} dia${d > 1 ? "s" : ""}`, "warn"];
    return ["Ativo até " + dataBR(c.validade), "good"];
  }
  function numeros(s, c) {
    const n = c.numeros || {};
    if (s === "cipa") return [[n.eleitores, "eleitores"], [n.votaram, "votaram"], [n.candidatos, "candidatos"]];
    return [[n.denuncias, "denúncias"], [n.abertas, "em aberto"], [n.usuarios, "usuários"]];
  }
  const FASE = { preparacao: "Em preparação", aberta: "Votação aberta", encerrada: "Votação encerrada" };

  async function carregar(s, quieto) {
    const box = $(ALVO["sis-" + s][1]);
    if (!quieto && !dados[s]) box.innerHTML = '<div class="empty">Carregando…</div>';
    try { dados[s] = await P().api("GET", "/api/sis/" + s); }
    catch (e) { box.innerHTML = `<div class="warnbox">${esc(e.message)}</div>`; return; }
    const naTela = aberto === "sis-" + s || !box.closest("section")?.hidden;
    if (naTela && editando?.s !== s) render(s);   // não apaga um cadastro aberto deste sistema
  }

  function render(s) {
    const d = dados[s], box = $(ALVO["sis-" + s][1]);
    if (!d) return;
    if (!d.ligado) { box.innerHTML = telaConexao(s, d, true); ligaConexao(s); return; }
    const cl = d.clientes || [];
    const ativos = cl.filter(c => situacao(c)[1] !== "bad").length;
    const receita = cl.filter(c => situacao(c)[1] !== "bad").reduce((a, c) => a + (c.comercial?.ciclo === "anual" ? (c.comercial.valor || 0) / 12 : c.comercial?.ciclo === "evento" ? 0 : (c.comercial?.valor || 0)), 0);
    const vencendo = cl.filter(c => situacao(c)[1] === "warn").length;
    box.innerHTML = `<div class="stack sis">
      <div class="row spread"><div><h2>${esc(d.nome)}</h2><p class="note" style="margin:4px 0 0">${s === "cipa"
        ? "Cada empresa tem a urna dela, separada das outras, com o nome, a logo e as cores dela. O sistema é o mesmo para todos."
        : "Cada empresa tem o canal dela em /c/nome-da-empresa, com o nome, a logo e a cor dela. O sistema é o mesmo para todos."}</p></div>
        <div class="row"><button class="btn sm" type="button" data-acao="conexao">Conexão</button><button class="btn primary" type="button" data-acao="novo">+ Novo cliente</button></div></div>
      ${d.erro ? `<div class="warnbox">${esc(d.erro)}</div>` : ""}
      <div class="sis-kpis"><div class="card"><span>Clientes ativos</span><b>${ativos}</b></div><div class="card"><span>Receita por mês</span><b>${P().brl(receita)}</b></div><div class="card"><span>Vencendo em 30 dias</span><b>${vencendo}</b></div></div>
      <div id="sisForm-${s}"></div>
      ${cl.length ? `<div class="sis-lista">${cl.map(c => cartao(s, c)).join("")}</div>` : (d.erro ? "" : `<div class="card empty"><h2>Nenhum cliente ainda</h2><p>Clique em <b>+ Novo cliente</b> para liberar o primeiro.</p></div>`)}
    </div>`;
    box.querySelector('[data-acao="novo"]').onclick = () => abrirForm(s, null);
    box.querySelector('[data-acao="conexao"]').onclick = () => { const f = $("#sisForm-" + s); f.innerHTML = telaConexao(s, d, false); ligaConexao(s); f.scrollIntoView({ block: "nearest" }); };
    box.querySelectorAll("[data-cli]").forEach(el => el.addEventListener("click", ev => {
      const b = ev.target.closest("[data-a]"); if (!b) return;
      const c = cl.find(x => x.slug === el.dataset.cli); if (c) acao(s, c, b.dataset.a, b);
    }));
  }

  function cartao(s, c) {
    const [st, tom] = situacao(c), com = c.comercial || {};
    const cor = /^#[0-9a-f]{6}$/i.test(c.cor || "") ? c.cor : "#5f6f6c";
    return `<article class="card sis-cli" data-cli="${esc(c.slug)}" style="--cli:${cor}">
      <div class="sis-topo">${c.logo && c.logoUrl
        ? `<span class="sis-marca tem-logo" aria-hidden="true"><img src="/api/sis/${s}/logo/${encodeURIComponent(c.slug)}?v=${encodeURIComponent((String(c.logoUrl).split("v=")[1] || "").slice(0, 16))}" alt="" loading="lazy"></span>`
        : `<span class="sis-marca" aria-hidden="true">${esc((c.nome || "?").trim().charAt(0).toUpperCase())}</span>`}
        <div class="sis-nome"><b>${esc(c.nome)}</b><a href="${esc(c.endereco)}" target="_blank" rel="noopener">${esc(c.endereco.replace(/^https?:\/\//, ""))}</a></div>
        <span class="pill ${tom}">${esc(st)}</span></div>
      <div class="sis-num">${numeros(s, c).map(([v, r]) => `<span><b>${Number(v || 0).toLocaleString("pt-BR")}</b> ${r}</span>`).join("")}${s === "cipa" && c.numeros?.fase ? `<span>${esc(FASE[c.numeros.fase] || c.numeros.fase)}</span>` : ""}</div>
      <div class="sis-com">${com.contato ? `<span>${esc(com.contato)}</span>` : ""}${com.valor ? `<span>${P().brl(com.valor)}${com.ciclo === "anual" ? " por ano" : com.ciclo === "evento" ? " por eleição" : " por mês"}</span>` : ""}${s === "canal" && c.admin ? `<span>Admin: ${esc(c.admin.email)}</span>` : ""}</div>
      <div class="sis-acoes">
        <button class="btn sm" type="button" data-a="editar">Editar</button>
        <button class="btn sm" type="button" data-a="renovar">Renovar 12 meses</button>
        <button class="btn sm" type="button" data-a="status">${c.status === "ativo" ? "Suspender" : "Reativar"}</button>
        <button class="btn sm" type="button" data-a="senha">Nova senha</button>
        <a class="btn sm" href="${esc(s === "cipa" ? c.endereco + "/admin" : c.painel || c.endereco)}" target="_blank" rel="noopener">Abrir painel</a>
      </div></article>`;
  }

  async function acao(s, c, a, b) {
    if (a === "editar") return abrirForm(s, c);
    if (a === "status" && !confirm(c.status === "ativo" ? `Suspender ${c.nome}? O sistema sai do ar para a empresa até você reativar.` : `Reativar ${c.nome}?`)) return;
    if (a === "senha" && !confirm(`Gerar uma senha nova para o administrador de ${c.nome}? A senha atual deixa de valer.`)) return;
    if (a === "renovar" && !confirm(`Renovar ${c.nome} por 12 meses? Fica ativo até ${dataBR(somaMeses(c.validade, 12))}.`)) return;
    b.disabled = true;
    try {
      if (a === "senha") { const r = await P().api("POST", `/api/sis/${s}/clientes/${encodeURIComponent(c.slug)}/senha`); mostraAcesso(s, c, r.acesso, false); }
      else {
        const corpo = a === "renovar" ? { slug: c.slug, renovarMeses: 12 } : { slug: c.slug, status: c.status === "ativo" ? "suspenso" : "ativo" };
        await P().api("POST", `/api/sis/${s}/clientes`, corpo);
        P().toast(a === "renovar" ? "Renovado por 12 meses." : c.status === "ativo" ? "Cliente suspenso." : "Cliente reativado.");
      }
      await carregar(s, true);
    } catch (e) { P().toast(e.message, 5000); b.disabled = false; }
  }

  function telaConexao(s, d, primeira) {
    const env = s === "cipa" ? "CIPA_CENTRAL_CHAVE" : "CANAL_CENTRAL_CHAVE";
    const ex = s === "cipa" ? "https://cipa.8ondigital.com.br" : "https://canal.8ondigital.com.br";
    return `<form class="card stack" id="sisCx-${s}">
      <div><h2>${(primeira ? "Ligar " : "Conexão com ") + (s === "cipa" ? "a " : "o ") + esc(d.nome)}</h2>
      <p class="note">O painel conversa com o servidor do sistema por uma chave secreta. No EasyPanel, no serviço ${s === "cipa" ? "da" : "do"} ${esc(d.nome)}, crie a variável <b>${env}</b> com uma chave longa e cole a mesma chave aqui.</p></div>
      <div class="fields">
        <label class="f wide2">Endereço do sistema<input id="sisCxUrl-${s}" required maxlength="200" placeholder="${ex}" value="${esc(d.conexao?.url || "")}"></label>
        <label class="f wide2">Chave${d.conexao?.temChave ? " (deixe em branco para manter a atual)" : ""}<input id="sisCxChave-${s}" maxlength="200" autocomplete="off" spellcheck="false" ${d.conexao?.temChave ? "" : "required"}></label>
      </div>
      <div class="row"><button class="btn primary" type="submit">Salvar e testar</button><button class="btn sm" type="button" id="sisCxGerar-${s}">Gerar uma chave</button>${primeira ? "" : `<button class="btn sm" type="button" id="sisCxFechar-${s}">Fechar</button>`}</div>
    </form>`;
  }
  function ligaConexao(s) {
    const f = $("#sisCx-" + s); if (!f) return;
    $("#sisCxGerar-" + s).onclick = () => {
      const a = new Uint8Array(24); crypto.getRandomValues(a);
      const k = Array.from(a, x => x.toString(16).padStart(2, "0")).join("");
      const i = $("#sisCxChave-" + s); i.value = k; i.select();
      navigator.clipboard?.writeText(k).then(() => P().toast("Chave copiada. Cole no EasyPanel e depois salve aqui."), () => {});
    };
    const fe = $("#sisCxFechar-" + s); if (fe) fe.onclick = () => { f.remove(); };
    f.onsubmit = async ev => {
      ev.preventDefault(); const b = f.querySelector('[type="submit"]'); b.disabled = true;
      try { await P().api("PUT", `/api/sis/${s}/conexao`, { url: $("#sisCxUrl-" + s).value.trim(), chave: $("#sisCxChave-" + s).value.trim() }); P().toast("Ligado."); dados[s] = null; await carregar(s); }
      catch (e) { P().toast(e.message, 6000); b.disabled = false; }
    };
  }

  /* ---------- cadastro e edição ---------- */
  let logoNova; // undefined = não mexeu; "" = tirar; data URL = nova
  function abrirForm(s, c) {
    editando = { s, c }; logoNova = undefined;
    const d = dados[s], com = c?.comercial || {}, novo = !c;
    const base = d.dominioBase || "";
    const f = $("#sisForm-" + s);
    f.innerHTML = `<form class="card stack" id="sisF">
      <div class="row spread"><h2>${novo ? "Novo cliente" : "Editar " + esc(c.nome)}</h2><button class="btn sm" type="button" id="sisFx">Fechar</button></div>
      <div class="fields">
        <label class="f wide2">Nome da empresa<input id="sfNome" required maxlength="120" value="${esc(c?.nome || "")}" placeholder="Ex.: Transvale Transportes"></label>
        <label class="f">Endereço<span class="hint">${s === "cipa" && base ? "fica " + esc(base) + "/c/nome" : "fica /c/nome"}</span><input id="sfSlug" required maxlength="40" pattern="[a-z0-9](?:[a-z0-9-]*[a-z0-9])?" value="${esc(c?.slug || "")}" ${novo ? "" : "readonly"} placeholder="transvale"></label>
        ${s === "cipa" ? `<label class="f">Domínio próprio (opcional)<span class="hint">ex.: cipa.empresa.com.br</span><input id="sfDom" maxlength="200" value="${esc((c?.dominios || []).join(" "))}"></label>` : ""}
        <label class="f">Cor principal<input type="color" id="sfCor" value="${esc(/^#[0-9a-f]{6}$/i.test(c?.cor || "") ? c.cor : (s === "cipa" ? "#2f3a8f" : "#16224a"))}"></label>
        ${s === "cipa" ? `<label class="f">Cor de destaque<input type="color" id="sfCor2" value="${esc(/^#[0-9a-f]{6}$/i.test(c?.cor2 || "") ? c.cor2 : "#d29500")}"></label>` : ""}
        <label class="f wide2">Logo<span class="hint">PNG, JPG, WebP ou SVG</span><span class="sis-logo"><input type="file" id="sfLogo" accept="image/png,image/jpeg,image/webp,image/svg+xml">${c?.logo ? '<label class="chk"><input type="checkbox" id="sfSemLogo"> Tirar a logo atual</label>' : ""}<img id="sfLogoPrev" alt="" hidden></span></label>
        <label class="f">Liberado até<span class="hint">vazio = sem prazo</span><input type="date" id="sfVal" value="${esc(c?.validade || (novo ? somaMeses("", 12) : ""))}"></label>
        <label class="f">Situação<select id="sfStatus"><option value="ativo"${c?.status !== "suspenso" ? " selected" : ""}>Ativo</option><option value="suspenso"${c?.status === "suspenso" ? " selected" : ""}>Suspenso</option></select></label>
        ${s === "canal" && novo ? `<label class="f">Nome do administrador<input id="sfAdmNome" required maxlength="120" placeholder="Pessoa do RH ou compliance"></label>
        <label class="f">E-mail do administrador<input id="sfAdmEmail" type="email" required maxlength="160"></label>` : ""}
        <label class="f">Contato na empresa<input id="sfContato" maxlength="160" value="${esc(com.contato || "")}"></label>
        <label class="f">WhatsApp do contato<input id="sfZap" type="tel" maxlength="30" value="${esc(com.whatsapp || "")}" placeholder="41 99999-9999"></label>
        <label class="f">Valor (R$)<input id="sfValor" inputmode="decimal" maxlength="12" value="${com.valor ? String(com.valor).replace(".", ",") : ""}"></label>
        <label class="f">Cobrança<select id="sfCiclo">${[["mensal", "Por mês"], ["anual", "Por ano"], ["evento", "Por eleição"]].map(([v, n]) => `<option value="${v}"${(com.ciclo || "mensal") === v ? " selected" : ""}>${n}</option>`).join("")}</select></label>
        <label class="f wide">Observações<textarea id="sfObs" rows="2" maxlength="1000">${esc(com.obs || "")}</textarea></label>
      </div>
      <div class="row"><button class="btn primary" type="submit">${novo ? "Cadastrar e liberar" : "Salvar"}</button>
        <span class="row" style="gap:6px"><button class="btn sm" type="button" data-m="1">+1 mês</button><button class="btn sm" type="button" data-m="12">+12 meses</button></span></div>
      ${novo ? `<p class="note" style="margin:0">Ao cadastrar, o sistema cria o acesso do administrador e mostra a senha uma vez, com a mensagem pronta para mandar ao cliente.</p>` : ""}
    </form>`;
    const nome = $("#sfNome"), slug = $("#sfSlug");
    if (novo) { let mexeu = false; slug.addEventListener("input", () => { mexeu = true; }); nome.addEventListener("input", () => { if (!mexeu) slug.value = slugDe(nome.value); }); }
    f.querySelectorAll("[data-m]").forEach(b => b.onclick = () => { $("#sfVal").value = somaMeses($("#sfVal").value, Number(b.dataset.m)); });
    $("#sisFx").onclick = () => { f.innerHTML = ""; editando = null; };
    $("#sfLogo").onchange = async ev => {
      const arq = ev.target.files[0]; if (!arq) return;
      try { logoNova = await reduzLogo(arq); const i = $("#sfLogoPrev"); i.src = logoNova; i.hidden = false; }
      catch (e) { P().toast(e.message, 5000); ev.target.value = ""; logoNova = undefined; }
    };
    $("#sisF").onsubmit = salvar;
    f.scrollIntoView({ block: "start", behavior: "smooth" }); nome.focus();
  }

  /* logo leve: até 600 px no lado maior (o corpo da requisição tem limite) */
  function reduzLogo(arq) {
    return new Promise((ok, erro) => {
      if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(arq.type)) return erro(new Error("Use PNG, JPG, WebP ou SVG."));
      const r = new FileReader();
      r.onerror = () => erro(new Error("Não consegui ler o arquivo."));
      r.onload = () => {
        if (arq.type === "image/svg+xml") return r.result.length <= 200000 ? ok(r.result) : erro(new Error("SVG grande demais (máx. 150 KB)."));
        const img = new Image();
        img.onerror = () => erro(new Error("Imagem inválida."));
        img.onload = () => {
          const k = Math.min(1, 600 / Math.max(img.width, img.height)), cv = document.createElement("canvas");
          cv.width = Math.max(1, Math.round(img.width * k)); cv.height = Math.max(1, Math.round(img.height * k));
          cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
          let u = cv.toDataURL("image/png"); if (u.length > 200000) u = cv.toDataURL("image/webp", .9);
          u.length > 220000 ? erro(new Error("Logo pesada demais, mesmo reduzida. Tente outra imagem.")) : ok(u);
        };
        img.src = r.result;
      };
      r.readAsDataURL(arq);
    });
  }

  async function salvar(ev) {
    ev.preventDefault();
    const { s, c } = editando, b = ev.target.querySelector('[type="submit"]');
    const corpo = { slug: $("#sfSlug").value.trim().toLowerCase(), nome: $("#sfNome").value.trim(), cor: $("#sfCor").value, validade: $("#sfVal").value, status: $("#sfStatus").value,
      contato: $("#sfContato").value, whatsapp: $("#sfZap").value, valor: $("#sfValor").value || "0", ciclo: $("#sfCiclo").value, obs: $("#sfObs").value };
    if (s === "cipa") { corpo.cor2 = $("#sfCor2").value; corpo.dominios = $("#sfDom").value; }
    if (s === "canal" && !c) corpo.admin = { nome: $("#sfAdmNome").value, email: $("#sfAdmEmail").value };
    if ($("#sfSemLogo")?.checked) corpo.logo = ""; else if (logoNova !== undefined) corpo.logo = logoNova;
    b.disabled = true;
    try {
      const r = await P().api("POST", `/api/sis/${s}/clientes`, corpo);
      $("#sisForm-" + s).innerHTML = ""; editando = null;
      if (r.acesso) mostraAcesso(s, r.cliente, r.acesso, true); else P().toast("Salvo.");
      await carregar(s, true);
    } catch (e) { P().toast(e.message, 6000); b.disabled = false; }
  }

  /* ---------- acesso do cliente: mostrado uma vez, com a mensagem pronta ---------- */
  function mostraAcesso(s, c, ac, novo) {
    const painel = s === "cipa" ? c.endereco + "/admin" : (c.painel || c.endereco);
    const [ao, doa, sistema] = s === "cipa" ? ["à", "da", "Urna Eletrônica da CIPA"] : ["ao", "do", "Canal de Denúncia"];
    const msg = `Olá! ${novo ? `Seu acesso ${ao} ${sistema} da ${c.nome} está liberado.` : `Segue a nova senha ${doa} ${sistema} da ${c.nome}.`}\n\n` +
      `Painel: ${painel}\nUsuário: ${ac.usuario}\nSenha: ${ac.senha}\n\n` +
      (s === "cipa" ? `Endereço para os colaboradores votarem: ${c.endereco}\n\nNo primeiro acesso, troque a senha em Configuração.` : `Link do canal para divulgar: ${c.endereco}\n\nNo primeiro acesso o sistema pede uma senha nova.`) +
      `\n\nQualquer dúvida, fale com a 8ON.`;
    let dlg = $("#sisDlg");
    if (!dlg) { dlg = document.createElement("dialog"); dlg.id = "sisDlg"; dlg.className = "pres"; document.body.appendChild(dlg); }
    const tel = zap(c.comercial?.whatsapp);
    dlg.innerHTML = `<div class="stack" style="padding:22px">
      <div><h2>${novo ? "Cliente liberado" : "Senha nova"}</h2><p class="note">A senha aparece só agora. Mande para o cliente antes de fechar.</p></div>
      <div class="kv sis-ac"><span>Painel</span><b>${esc(painel)}</b><span></span><span>Usuário</span><b>${esc(ac.usuario)}</b><span></span><span>Senha</span><b class="sis-senha">${esc(ac.senha)}</b><span></span></div>
      <textarea id="sisMsg" rows="9" readonly>${esc(msg)}</textarea>
      <div class="row"><button class="btn primary" type="button" id="sisCop">Copiar mensagem</button>
        <a class="btn" target="_blank" rel="noopener" href="https://wa.me/${tel}?text=${encodeURIComponent(msg)}">${tel ? "Mandar no WhatsApp" : "Abrir no WhatsApp"}</a>
        <button class="btn sm" type="button" id="sisFecha">Fechar</button></div></div>`;
    dlg.querySelector("#sisCop").onclick = () => navigator.clipboard.writeText(msg).then(() => P().toast("Mensagem copiada."), () => { dlg.querySelector("#sisMsg").select(); });
    dlg.querySelector("#sisFecha").onclick = () => dlg.close();
    dlg.showModal();
  }

  window.sisPainel = {
    abrir(t) {
      if (!ALVO[t]) return;
      aberto = t; const s = ALVO[t][0];
      if (dados[s]) render(s);
      carregar(s, !!dados[s]);
    },
  };
})();
