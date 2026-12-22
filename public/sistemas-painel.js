/* Área "Sistemas" do painel: clientes da Urna CIPA, do Canal de Denúncia e do SGI (sistemas.js no servidor).
   Cadastrar, liberar, suspender, renovar, nome, logo e cores, e mandar o acesso ao cliente.
   Usa só window.painel (api, toast, esc, brl). */
(() => {
  "use strict";
  const P = () => window.painel;
  const $ = s => document.querySelector(s);
  const esc = s => P().esc(s);
  const ALVO = { "sis-cipa": ["cipa", "#sisCipa"], "sis-canal": ["canal", "#sisCanal"], "sis-sgi": ["sgi", "#sisSgi"] };
  // textos de cada sistema
  const TX = {
    cipa: { art: "a", ao: "à", doa: "da", sistema: "Urna Eletrônica da CIPA", oSis: "A urna", env: "CIPA_CENTRAL_CHAVE", ex: "https://cipa.8ondigital.com.br", cor: "#2f3a8f", cor2: "#d29500",
      nota: "Cada empresa tem a urna dela, separada das outras, com o nome, a logo e as cores dela. O sistema é o mesmo para todos." },
    canal: { art: "o", ao: "ao", doa: "do", sistema: "Canal de Denúncia", oSis: "O canal", env: "CANAL_CENTRAL_CHAVE", ex: "https://canal.8ondigital.com.br", cor: "#16224a",
      nota: "Cada empresa tem o canal dela em /c/nome-da-empresa, com o nome, a logo e a cor dela. O sistema é o mesmo para todos." },
    sgi: { art: "o", ao: "ao", doa: "do", sistema: "SGI (Sistema de Gestão Integrada)", oSis: "O SGI", env: "SGI_CENTRAL_CHAVE", ex: "https://sgi.8ondigital.com.br", cor: "#3b4192", cor2: "#d9a93f",
      nota: "Cada empresa tem o SGI dela em /c/nome-da-empresa, com banco, documentos, nome, logo e cores dela. O sistema é o mesmo para todos." },
  };
  const temCor2 = s => s === "cipa" || s === "sgi";
  const temAdmin = s => s === "canal" || s === "sgi";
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
    if (s === "sgi") return [[n.documentos, "documentos"], [n.ocorrencias_abertas, "ocorrências abertas"], [n.usuarios, "usuários"]];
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
      <div class="row spread"><div><h2>${esc(d.nome)}</h2><p class="note" style="margin:4px 0 0">${TX[s].nota}</p></div>
        <div class="row"><button class="btn sm" type="button" data-acao="ctd">Dados da 8ON</button><button class="btn sm" type="button" data-acao="conexao">Conexão</button><button class="btn primary" type="button" data-acao="novo">+ Novo cliente</button></div></div>
      ${d.erro ? `<div class="warnbox">${esc(d.erro)}</div>` : ""}
      <div class="sis-kpis"><div class="card"><span>Clientes ativos</span><b>${ativos}</b></div><div class="card"><span>Receita por mês</span><b>${P().brl(receita)}</b></div><div class="card"><span>Vencendo em 30 dias</span><b>${vencendo}</b></div></div>
      <div id="sisForm-${s}"></div>
      ${cl.length ? `<div class="sis-lista">${cl.map(c => cartao(s, c)).join("")}</div>` : (d.erro ? "" : `<div class="card empty"><h2>Nenhum cliente ainda</h2><p>Clique em <b>+ Novo cliente</b> para liberar o primeiro.</p></div>`)}
    </div>`;
    box.querySelector('[data-acao="novo"]').onclick = () => abrirForm(s, null);
    box.querySelector('[data-acao="ctd"]').onclick = () => dadosOito(s);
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
        <button class="btn sm" type="button" data-a="cobranca">Cobrança</button>
        <button class="btn sm" type="button" data-a="renovar">Renovar 12 meses</button>
        <button class="btn sm" type="button" data-a="status">${c.status === "ativo" ? "Suspender" : "Reativar"}</button>
        <button class="btn sm" type="button" data-a="senha">Nova senha</button>
        <a class="btn sm" href="${esc(s === "cipa" ? c.endereco + "/admin" : c.painel || c.endereco)}" target="_blank" rel="noopener">Abrir painel</a>
        <button class="btn sm danger" type="button" data-a="excluir">Excluir</button>
      </div></article>`;
  }

  async function acao(s, c, a, b) {
    if (a === "editar") return abrirForm(s, c);
    if (a === "cobranca") return telaCobranca(s, c);
    if (a === "excluir") return telaExcluir(s, c);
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
    const env = TX[s].env, ex = TX[s].ex;
    return `<form class="card stack" id="sisCx-${s}">
      <div><h2>${(primeira ? "Ligar " : "Conexão com ") + TX[s].art + " " + esc(d.nome)}</h2>
      <p class="note">O painel conversa com o servidor do sistema por uma chave secreta. No EasyPanel, no serviço ${TX[s].doa} ${esc(d.nome)}, crie a variável <b>${env}</b> com uma chave longa e cole a mesma chave aqui.</p></div>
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
        <label class="f">Cor principal<input type="color" id="sfCor" value="${esc(/^#[0-9a-f]{6}$/i.test(c?.cor || "") ? c.cor : TX[s].cor)}"></label>
        ${temCor2(s) ? `<label class="f">Cor de destaque<input type="color" id="sfCor2" value="${esc(/^#[0-9a-f]{6}$/i.test(c?.cor2 || "") ? c.cor2 : TX[s].cor2)}"></label>` : ""}
        <label class="f wide2">Logo<span class="hint">PNG, JPG, WebP ou SVG</span><span class="sis-logo"><input type="file" id="sfLogo" accept="image/png,image/jpeg,image/webp,image/svg+xml">${c?.logo ? '<label class="chk"><input type="checkbox" id="sfSemLogo"> Tirar a logo atual</label>' : ""}<img id="sfLogoPrev" alt="" hidden></span></label>
        <label class="f">Liberado até<span class="hint">vazio = sem prazo</span><input type="date" id="sfVal" value="${esc(c?.validade || (novo ? somaMeses("", 12) : ""))}"></label>
        <label class="f">Situação<select id="sfStatus"><option value="ativo"${c?.status !== "suspenso" ? " selected" : ""}>Ativo</option><option value="suspenso"${c?.status === "suspenso" ? " selected" : ""}>Suspenso</option></select></label>
        ${temAdmin(s) && novo ? `<label class="f">Nome do administrador<input id="sfAdmNome" required maxlength="120" placeholder="${s === "sgi" ? "Pessoa da Qualidade" : "Pessoa do RH ou compliance"}"></label>
        <label class="f">E-mail do administrador<input id="sfAdmEmail" type="email" required maxlength="160"></label>` : ""}
        <label class="f">Contato na empresa<input id="sfContato" maxlength="160" value="${esc(com.contato || "")}"></label>
        <label class="f">WhatsApp do contato<input id="sfZap" type="tel" maxlength="30" value="${esc(com.whatsapp || "")}" placeholder="41 99999-9999"></label>
        <label class="f">Valor (R$)<input id="sfValor" inputmode="decimal" maxlength="12" value="${com.valor ? String(com.valor).replace(".", ",") : ""}"></label>
        <label class="f">Cobrança<select id="sfCiclo">${[["mensal", "Por mês"], ["anual", "Por ano"], ["evento", "Por eleição"]].filter(([v]) => v !== "evento" || s !== "sgi" || com.ciclo === "evento").map(([v, n]) => `<option value="${v}"${(com.ciclo || "mensal") === v ? " selected" : ""}>${n}</option>`).join("")}</select></label>
        <div class="f wide sis-sep"><b>Cobrança e contrato</b><span class="hint">Dados do pagador do boleto (o Mercado Pago exige) e do contrato.</span></div>
        <label class="f wide2">Razão social<input id="sfRazao" maxlength="160" value="${esc(com.razao || "")}" placeholder="Transvale Transportes Ltda"></label>
        <label class="f">CNPJ<input id="sfDoc" inputmode="numeric" maxlength="20" value="${esc(fmtDoc(com.doc))}" placeholder="00.000.000/0000-00"></label>
        <label class="f">E-mail de cobrança<input id="sfEmailCob" type="email" maxlength="160" value="${esc(com.emailCob || "")}" placeholder="financeiro@empresa.com.br"></label>
        <label class="f">CEP<input id="sfCep" inputmode="numeric" maxlength="9" value="${esc(com.cep || "")}"></label>
        <label class="f wide2">Rua<input id="sfRua" maxlength="160" value="${esc(com.rua || "")}"></label>
        <label class="f">Número<input id="sfNum" maxlength="20" value="${esc(com.numero || "")}"></label>
        <label class="f">Bairro<input id="sfBairro" maxlength="80" value="${esc(com.bairro || "")}"></label>
        <label class="f">Cidade<input id="sfCidade" maxlength="80" value="${esc(com.cidade || "")}"></label>
        <label class="f">UF<input id="sfUf" maxlength="2" value="${esc(com.uf || "")}" placeholder="PR" style="text-transform:uppercase"></label>
        <label class="chk" style="grid-column:1/-1"><input type="checkbox" id="sfCobrar"${novo ? " checked" : ""}> Gerar o boleto agora (aparece aqui para mandar no WhatsApp; vai também por e-mail se o servidor tiver e-mail)</label>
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

  const fmtDoc = d => { const x = String(d || "").replace(/\D/g, ""); return x.length === 14 ? x.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : x; };

  /* ---------- cobrança: boletos do cliente, gerar, reenviar, contrato ---------- */
  const ST_COB = { pendente: ["Em aberto", "warn"], pago: ["Pago", "good"], cancelado: ["Cancelado", "bad"], erro: ["Não emitido", "bad"] };
  function dlgSis() {
    let dlg = $("#sisDlg");
    if (!dlg) { dlg = document.createElement("dialog"); dlg.id = "sisDlg"; dlg.className = "pres"; document.body.appendChild(dlg); }
    return dlg;
  }
  async function telaCobranca(s, c) {
    const dlg = dlgSis();
    dlg.innerHTML = '<div class="stack" style="padding:22px"><p class="note">Carregando…</p></div>'; if (!dlg.open) dlg.showModal();
    let r, cfg;
    try { [r, cfg] = await Promise.all([P().api("GET", `/api/sis/${s}/clientes/${encodeURIComponent(c.slug)}/cobrancas`), P().api("GET", "/api/siscob/config")]); }
    catch (e) { dlg.innerHTML = `<div class="stack" style="padding:22px"><div class="warnbox">${esc(e.message)}</div><div class="row"><button class="btn sm" type="button" id="sisFecha">Fechar</button></div></div>`; dlg.querySelector("#sisFecha").onclick = () => dlg.close(); return; }
    const com = c.comercial || {}, aberto = r.cobrancas.find(x => x.status === "pendente" && x.vencimento >= hojeBR());
    const avisos = [!cfg.mp && "O Mercado Pago não está ligado no servidor (variável MP_ACCESS_TOKEN).",
      r.falta.length && "Para gerar o boleto falta no cadastro: " + r.falta.join(", ") + ". Clique em Editar."].filter(Boolean);
    const valor = com.valor ? P().brl(com.valor) + (com.ciclo === "anual" ? " por ano" : com.ciclo === "evento" ? " por eleição" : " por mês") : "Sem valor no cadastro";
    dlg.innerHTML = `<div class="stack" style="padding:22px;width:min(560px,100%);box-sizing:border-box">
      <div><h2>Cobrança · ${esc(c.nome)}</h2><p class="note">${valor}${com.emailCob && cfg.email ? " · e-mail de cobrança " + esc(com.emailCob) : ""}. Quando o boleto é pago, a licença renova sozinha.</p></div>
      ${avisos.map(t => `<div class="warnbox">${esc(t)}</div>`).join("")}
      ${r.aceite?.valido ? `<p class="sis-aceite ok">✓ Contrato aceito on-line por <b>${esc(r.aceite.nome)}</b>${r.aceite.cargo ? ", " + esc(r.aceite.cargo) : ""} em ${new Date(r.aceite.em).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" })} (IP ${esc(r.aceite.ip || "?")})</p>`
        : `<p class="sis-aceite">${r.aceite ? "O contrato mudou desde o último aceite (valor, ciclo ou multa): o cliente aceita de novo pelo link." : "Contrato ainda não aceito on-line. O cliente aceita pelo link da cobrança, antes de pagar."}</p>`}
      <div class="row"><button class="btn primary" type="button" id="cobGerar"${avisos.length || aberto ? " disabled" : ""}>Gerar cobrança</button>
        ${cfg.email ? `<label class="chk"><input type="checkbox" id="cobEmail"> mandar também por e-mail</label><label class="chk"><input type="checkbox" id="cobContrato" checked> com o contrato</label>` : ""}
        <a class="btn sm" href="/api/sis/${s}/clientes/${encodeURIComponent(c.slug)}/contrato.pdf" target="_blank" rel="noopener">Ver contrato (PDF)</a></div>
      <p class="note" style="margin:0">Gera a cobrança e um link para o cliente: ele aceita o contrato e paga por Pix ou boleto.${cfg.email ? "" : " (E-mail desligado: falta SMTP no servidor.)"}</p>
      ${aberto ? '<p class="note" style="margin:0">Já tem um boleto em aberto: use os botões dele abaixo ou espere vencer para gerar outro.</p>' : ""}
      ${r.cobrancas.length ? `<div class="sis-cobs">${r.cobrancas.map(b => { const [t, tom] = ST_COB[b.status] || [b.status, ""]; return `<div class="sis-cob">
        <span><b>${P().brl(b.valor)}</b> · vence ${dataBR(b.vencimento)}${b.pago_em ? " · pago em " + new Date(b.pago_em.replace(" ", "T") + "Z").toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) : ""}${b.validade_nova ? " · ativo até " + dataBR(b.validade_nova) : ""}${b.erro ? `<br><small class="note">${esc(b.erro)}</small>` : ""}</span>
        <span class="pill ${tom}">${esc(t)}${b.status === "pago" && b.pago_via ? (b.pago_via === "pix" ? " · Pix" : " · boleto") : ""}</span>
        <span class="row" style="gap:6px">${b.link ? `<a class="btn sm" href="${esc(b.link)}" target="_blank" rel="noopener">Boleto</a>` : ""}${b.link && b.status === "pendente" ? `<button class="btn sm" type="button" data-ver="${esc(b.id)}">Mandar</button>${cfg.email ? `<button class="btn sm" type="button" data-reenviar="${esc(b.id)}">E-mail</button>` : ""}` : ""}</span></div>`; }).join("")}</div>` : '<p class="note">Nenhum boleto ainda.</p>'}
      <div class="row"><button class="btn sm" type="button" id="sisFecha">Fechar</button></div></div>`;
    dlg.querySelector("#sisFecha").onclick = () => dlg.close();
    const g = dlg.querySelector("#cobGerar"), comContrato = () => dlg.querySelector("#cobContrato")?.checked !== false;
    g.onclick = async () => {
      g.disabled = true; g.textContent = "Gerando…";
      const email = !!dlg.querySelector("#cobEmail")?.checked;
      try {
        const x = await P().api("POST", `/api/sis/${s}/clientes/${encodeURIComponent(c.slug)}/cobranca`, { enviar: email, contrato: comContrato() });
        if (x.aviso) P().toast(x.aviso, 9000); else if (email) P().toast("Também enviado para " + (x.cobranca.enviado_para || com.emailCob) + ".", 5000);
        telaBoleto(s, c, x.cobranca);
      } catch (e) { P().toast(e.message, 8000); g.disabled = false; g.textContent = "Gerar cobrança"; }
    };
    dlg.querySelectorAll("[data-ver]").forEach(b => b.onclick = () => { const x = r.cobrancas.find(k => k.id === b.dataset.ver); if (x) telaBoleto(s, c, x); });
    dlg.querySelectorAll("[data-reenviar]").forEach(b => b.onclick = async () => {
      b.disabled = true;
      try { await P().api("POST", `/api/sis/${s}/cobrancas/${b.dataset.reenviar}/reenviar`, { contrato: comContrato() }); P().toast("Boleto enviado por e-mail."); }
      catch (e) { P().toast(e.message, 7000); }
      b.disabled = false;
    });
  }

  /* cobrança pronta, ali mesmo: link do cliente (contrato + Pix ou boleto), boleto e linha digitável */
  function telaBoleto(s, c, b) {
    const dlg = dlgSis(), com = c.comercial || {}, tel = zap(com.whatsapp);
    const sistema = TX[s].doa + " " + TX[s].sistema;
    const link = b.token ? `${location.origin}/fatura/${b.token}` : "";
    const msg = `Olá${com.contato ? ", " + com.contato.split(" ")[0] : ""}! Segue a cobrança da licença ${sistema} da ${com.razao || c.nome}.\n\n` +
      `Valor: ${P().brl(b.valor)}\nVencimento: ${dataBR(b.vencimento)}\n\n` +
      (link ? `Para ver o contrato e pagar por Pix ou boleto:\n${link}` : `Boleto: ${b.link}` + (b.linha ? `\n\nLinha digitável:\n${b.linha}` : "")) +
      `\n\nQuando o pagamento for confirmado, a licença renova sozinha. Não precisa mandar comprovante.`;
    const copia = (t, ok) => navigator.clipboard.writeText(t).then(() => P().toast(ok), () => P().toast("Não consegui copiar. Selecione e copie à mão.", 5000));
    dlg.innerHTML = `<div class="stack" style="padding:22px;width:min(560px,100%);box-sizing:border-box">
      <div><h2>Cobrança pronta · ${esc(c.nome)}</h2><p class="note">${P().brl(b.valor)} · vence ${dataBR(b.vencimento)}. Quando for pago, a licença renova sozinha.</p></div>
      ${link ? `<div class="sis-linha"><span class="note">Link do cliente: contrato, Pix e boleto</span><code>${esc(link)}</code><button class="btn sm" type="button" id="bolLink">Copiar link</button></div>` : ""}
      <div class="row"><a class="btn primary" target="_blank" rel="noopener" href="https://wa.me/${tel}?text=${encodeURIComponent(msg)}">${tel ? "Mandar no WhatsApp" : "Abrir no WhatsApp"}</a>
        <button class="btn sm" type="button" id="bolMsg">Copiar mensagem</button>
        ${link ? `<a class="btn sm" href="${esc(link)}" target="_blank" rel="noopener">Ver como o cliente vê</a>` : ""}
        ${b.link ? `<a class="btn sm" href="${esc(b.link)}" target="_blank" rel="noopener">Abrir boleto</a>` : ""}</div>
      ${b.linha ? `<div class="sis-linha"><span class="note">Linha digitável</span><code>${esc(b.linha)}</code><button class="btn sm" type="button" id="bolLinha">Copiar linha</button></div>` : ""}
      <div class="row"><button class="btn sm" type="button" id="bolVoltar">Ver cobranças</button><button class="btn sm" type="button" id="sisFecha">Fechar</button></div></div>`;
    if (!dlg.open) dlg.showModal();
    dlg.querySelector("#bolMsg").onclick = () => copia(msg, "Mensagem copiada.");
    const l = dlg.querySelector("#bolLinha"); if (l) l.onclick = () => copia(b.linha, "Linha digitável copiada.");
    const lk = dlg.querySelector("#bolLink"); if (lk) lk.onclick = () => copia(link, "Link do cliente copiado.");
    dlg.querySelector("#bolVoltar").onclick = () => telaCobranca(s, c);
    dlg.querySelector("#sisFecha").onclick = () => dlg.close();
  }

  /* ---------- excluir cliente: duas etapas (aviso, depois digitar o endereço) ---------- */
  function telaExcluir(s, c) {
    const dlg = dlgSis(), n = c.numeros || {}, q = v => Number(v || 0).toLocaleString("pt-BR");
    const dadosTxt = s === "cipa" ? `${q(n.eleitores)} eleitores, ${q(n.candidatos)} candidatos e os votos`
      : s === "sgi" ? `${q(n.documentos)} documentos vigentes, ${q(n.ocorrencias_abertas)} ocorrências abertas, ${q(n.usuarios)} usuários e os arquivos`
      : `${q(n.denuncias)} denúncias e ${q(n.usuarios)} usuários`;
    const fecha = () => dlg.close();
    // etapa 1: o que acontece
    dlg.innerHTML = `<div class="stack" style="padding:22px;width:min(520px,100%);box-sizing:border-box">
      <div><small class="note">Etapa 1 de 2</small><h2>Excluir ${esc(c.nome)}?</h2></div>
      <ul class="sis-exc">
        <li>${TX[s].oSis} em <b>${esc(String(c.endereco || "").replace(/^https?:\/\//, ""))}</b> sai do ar na hora.</li>
        <li>Os dados (${dadosTxt}) saem do sistema e ficam guardados à parte no servidor.</li>
        <li>Os boletos em aberto deste cliente são cancelados.</li>
        <li>Os dados comerciais e de cobrança somem deste painel. O histórico de boletos pagos fica.</li>
      </ul>
      <p class="note" style="margin:0">Se a ideia é só parar o acesso por um tempo, use <b>Suspender</b>.</p>
      <div class="row"><button class="btn danger" type="button" id="excSeg">Continuar</button><button class="btn sm" type="button" id="excNao">Cancelar</button></div></div>`;
    if (!dlg.open) dlg.showModal();
    dlg.querySelector("#excNao").onclick = fecha;
    dlg.querySelector("#excSeg").onclick = () => {
      // etapa 2: digitar o endereço do cliente
      dlg.innerHTML = `<form class="stack" id="excF" style="padding:22px;width:min(520px,100%);box-sizing:border-box" autocomplete="off">
        <div><small class="note">Etapa 2 de 2</small><h2>Confirme a exclusão</h2>
        <p class="note">Para excluir <b>${esc(c.nome)}</b>, digite o endereço do cliente: <b class="sis-senha">${esc(c.slug)}</b></p></div>
        <label class="f">Endereço do cliente<input id="excTxt" maxlength="40" spellcheck="false" autocapitalize="off" placeholder="${esc(c.slug)}"></label>
        <div class="row"><button class="btn danger" type="submit" id="excOk" disabled>Excluir para sempre</button><button class="btn sm" type="button" id="excNao2">Cancelar</button></div></form>`;
      const i = dlg.querySelector("#excTxt"), ok = dlg.querySelector("#excOk");
      i.oninput = () => { ok.disabled = i.value.trim().toLowerCase() !== c.slug; };
      dlg.querySelector("#excNao2").onclick = fecha;
      dlg.querySelector("#excF").onsubmit = async ev => {
        ev.preventDefault(); if (ok.disabled) return;
        ok.disabled = true; ok.textContent = "Excluindo…";
        try {
          const r = await P().api("POST", `/api/sis/${s}/clientes/${encodeURIComponent(c.slug)}/excluir`, { confirma: i.value.trim().toLowerCase() });
          fecha(); P().toast(r.aviso || `${c.nome} excluído.`, r.aviso ? 9000 : 4000);
          await carregar(s, true);
        } catch (e) { P().toast(e.message, 8000); ok.disabled = false; ok.textContent = "Excluir para sempre"; }
      };
      i.focus();
    };
  }

  /* ---------- dados da 8ON que vão no contrato ---------- */
  async function dadosOito(s) {
    const f = $("#sisForm-" + s);
    let cfg; try { cfg = await P().api("GET", "/api/siscob/config"); } catch (e) { return P().toast(e.message, 5000); }
    const C = cfg.contratada || {};
    f.innerHTML = `<form class="card stack" id="sisCtd">
      <div class="row spread"><div><h2>Dados da 8ON no contrato</h2><p class="note" style="margin:4px 0 0">Aparecem como CONTRATADA nos contratos da Urna, do Canal e do SGI e no rodapé do e-mail do boleto.</p></div><button class="btn sm" type="button" id="ctdFx">Fechar</button></div>
      <div class="row" style="gap:8px"><span class="pill ${cfg.mp ? "good" : "bad"}">Mercado Pago ${cfg.mp ? "ligado" : "desligado"}</span><span class="pill ${cfg.email ? "good" : "bad"}">E-mail ${cfg.email ? "configurado" : "sem SMTP"}</span></div>
      <div class="fields">
        <label class="f wide2">Razão social<input id="ctdRazao" maxlength="160" value="${esc(C.razao || "")}"></label>
        <label class="f">CNPJ<input id="ctdCnpj" inputmode="numeric" maxlength="20" value="${esc(fmtDoc(C.cnpj))}"></label>
        <label class="f wide2">Endereço completo<input id="ctdEnd" maxlength="240" value="${esc(C.endereco || "")}" placeholder="Rua, número, bairro, Curitiba/PR, CEP"></label>
        <label class="f">Cidade do foro<input id="ctdCidade" maxlength="80" value="${esc(C.cidade || "")}" placeholder="Curitiba/PR"></label>
        <label class="f">E-mail<input id="ctdEmail" type="email" maxlength="160" value="${esc(C.email || "")}"></label>
        <label class="f">Telefone<input id="ctdTel" maxlength="30" value="${esc(C.telefone || "")}"></label>
        <label class="f">Multa por sair antes de 12 meses<span class="hint">% sobre as mensalidades que faltam (vazio = 50%)</span><input id="ctdMulta" inputmode="numeric" maxlength="3" value="${esc(C.multaPct ?? "")}" placeholder="50"></label>
      </div>
      <p class="note" style="margin:0">Todo contrato tem prazo mínimo de 12 meses a partir do primeiro pagamento. A multa vale para a cobrança mensal; na anual e por eleição, o valor pago não é devolvido.</p>
      <div class="row"><button class="btn primary" type="submit">Salvar</button></div></form>`;
    $("#ctdFx").onclick = () => { f.innerHTML = ""; };
    $("#sisCtd").onsubmit = async ev => {
      ev.preventDefault();
      try { await P().api("PUT", "/api/siscob/config", { razao: $("#ctdRazao").value, cnpj: $("#ctdCnpj").value, endereco: $("#ctdEnd").value, cidade: $("#ctdCidade").value, email: $("#ctdEmail").value, telefone: $("#ctdTel").value, multaPct: $("#ctdMulta").value }); P().toast("Dados da 8ON salvos."); f.innerHTML = ""; }
      catch (e) { P().toast(e.message, 6000); }
    };
    f.scrollIntoView({ block: "nearest" });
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
    if (temCor2(s)) corpo.cor2 = $("#sfCor2").value;
    if (s === "cipa") corpo.dominios = $("#sfDom").value;
    if (temAdmin(s) && !c) corpo.admin = { nome: $("#sfAdmNome").value, email: $("#sfAdmEmail").value };
    Object.assign(corpo, { razao: $("#sfRazao").value, doc: $("#sfDoc").value, emailCob: $("#sfEmailCob").value, cep: $("#sfCep").value, rua: $("#sfRua").value,
      numero: $("#sfNum").value, bairro: $("#sfBairro").value, cidade: $("#sfCidade").value, uf: $("#sfUf").value, gerarCobranca: $("#sfCobrar").checked });
    if ($("#sfSemLogo")?.checked) corpo.logo = ""; else if (logoNova !== undefined) corpo.logo = logoNova;
    b.disabled = true;
    try {
      const r = await P().api("POST", `/api/sis/${s}/clientes`, corpo);
      $("#sisForm-" + s).innerHTML = ""; editando = null;
      if (r.acesso) mostraAcesso(s, r.cliente, r.acesso, true, r.cobranca);
      else if (r.cobranca) telaBoleto(s, r.cliente, r.cobranca);
      else P().toast("Salvo.");
      if (r.aviso) P().toast(r.aviso, 9000);
      await carregar(s, true);
    } catch (e) { P().toast(e.message, 6000); b.disabled = false; }
  }

  /* ---------- acesso do cliente: mostrado uma vez, com a mensagem pronta ---------- */
  function mostraAcesso(s, c, ac, novo, boleto) {
    const painel = s === "cipa" ? c.endereco + "/admin" : (c.painel || c.endereco);
    const { ao, doa, sistema } = TX[s];
    const msg = `Olá! ${novo ? `Seu acesso ${ao} ${sistema} da ${c.nome} está liberado.` : `Segue a nova senha ${doa} ${sistema} da ${c.nome}.`}\n\n` +
      `Painel: ${painel}\nUsuário: ${ac.usuario}\nSenha: ${ac.senha}\n\n` +
      (s === "cipa" ? `Endereço para os colaboradores votarem: ${c.endereco}\n\nNo primeiro acesso, troque a senha em Configuração.`
        : s === "sgi" ? `No primeiro acesso o sistema pede uma senha nova. Depois, em Configurações, cadastre os usuários da empresa: cada um recebe o acesso por e-mail.`
        : `Link do canal para divulgar: ${c.endereco}\n\nNo primeiro acesso o sistema pede uma senha nova.`) +
      `\n\nQualquer dúvida, fale com a 8ON.`;
    const dlg = dlgSis();
    const tel = zap(c.comercial?.whatsapp);
    dlg.innerHTML = `<div class="stack" style="padding:22px">
      <div><h2>${novo ? "Cliente liberado" : "Senha nova"}</h2><p class="note">A senha aparece só agora. Mande para o cliente antes de fechar.</p></div>
      <div class="kv sis-ac"><span>Painel</span><b>${esc(painel)}</b><span></span><span>Usuário</span><b>${esc(ac.usuario)}</b><span></span><span>Senha</span><b class="sis-senha">${esc(ac.senha)}</b><span></span></div>
      <textarea id="sisMsg" rows="9" readonly>${esc(msg)}</textarea>
      <div class="row"><button class="btn primary" type="button" id="sisCop">Copiar mensagem</button>
        <a class="btn" target="_blank" rel="noopener" href="https://wa.me/${tel}?text=${encodeURIComponent(msg)}">${tel ? "Mandar no WhatsApp" : "Abrir no WhatsApp"}</a>
        ${boleto ? '<button class="btn sm" type="button" id="sisBol">Ver o boleto</button>' : ""}<button class="btn sm" type="button" id="sisFecha">Fechar</button></div></div>`;
    if (boleto) dlg.querySelector("#sisBol").onclick = () => telaBoleto(s, c, boleto);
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
