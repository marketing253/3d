// Cobrança dos clientes da Urna CIPA, do Canal de Denúncia e do SGI: boleto no Mercado Pago, e-mail com o boleto
// e o contrato em PDF, e renovação automática da licença quando o pagamento é confirmado
// (pelo webhook do Mercado Pago e, de reserva, conferindo os boletos em aberto de tempos em tempos).
const crypto = require("crypto");
const { contratoPdf, versaoContrato, docFmt, brl, CICLO, OBJETO } = require("./contratos-sis");

const UF = "AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" ");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const so = v => String(v ?? "").replace(/\D/g, "");
const hojeBR = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);

function cnpjOk(c) {
  c = so(c); if (c.length !== 14 || /^(\d)\1+$/.test(c)) return false;
  const dv = n => { let s = 0, p = n - 7; for (let i = 0; i < n; i++) { s += +c[i] * p--; if (p < 2) p = 9; } const r = s % 11; return r < 2 ? 0 : 11 - r; };
  return dv(12) === +c[12] && dv(13) === +c[13];
}
function cpfOk(c) {
  c = so(c); if (c.length !== 11 || /^(\d)\1+$/.test(c)) return false;
  const dv = n => { let s = 0; for (let i = 0; i < n; i++) s += +c[i] * (n + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
  return dv(9) === +c[9] && dv(10) === +c[10];
}
const docOk = d => cnpjOk(d) || cpfOk(d);

// campos de cobrança guardados junto dos dados comerciais do cliente
const CAMPOS_COB = { razao: 160, doc: 20, emailCob: 160, cep: 9, rua: 160, numero: 20, bairro: 80, cidade: 80, uf: 2 };
function limpaCob(b, d, txt) {
  for (const [k, max] of Object.entries(CAMPOS_COB)) if (b[k] !== undefined) d[k] = txt(b[k], max);
  if (b.doc !== undefined) d.doc = so(d.doc);
  if (b.cep !== undefined) d.cep = so(d.cep).slice(0, 8);
  if (b.uf !== undefined) d.uf = d.uf.toUpperCase();
  if (b.emailCob !== undefined) d.emailCob = d.emailCob.toLowerCase();
  return d;
}
// o que falta para emitir o boleto (o Mercado Pago exige nome, CPF/CNPJ, e-mail e endereço do pagador)
function faltaCob(com) {
  const f = [];
  if (!com.razao) f.push("razão social");
  if (!docOk(com.doc)) f.push("CNPJ ou CPF válido");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(com.emailCob || "")) f.push("e-mail de cobrança");
  if (so(com.cep).length !== 8) f.push("CEP");
  if (!com.rua) f.push("rua");
  if (!com.numero) f.push("número");
  if (!com.bairro) f.push("bairro");
  if (!com.cidade) f.push("cidade");
  if (!UF.includes(com.uf)) f.push("UF");
  if (!(Number(com.valor) > 0)) f.push("valor");
  return f;
}

module.exports = function instalarCobranca({ app, db, exigeLogin, exigeAdmin, SISTEMAS, SLUG_RE, txt, local, chamar, somaMeses, mpApi, mpLigado, notifica }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sis_config (chave TEXT PRIMARY KEY, valor TEXT NOT NULL DEFAULT '{}');
    CREATE TABLE IF NOT EXISTS sis_cobrancas (id TEXT PRIMARY KEY, sistema TEXT NOT NULL, slug TEXT NOT NULL, valor REAL NOT NULL,
      meses INTEGER NOT NULL, vencimento TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pendente', mp_id TEXT, link TEXT, linha TEXT,
      enviado_para TEXT, enviado_em TEXT, erro TEXT, conferido_em TEXT, pago_em TEXT, validade_nova TEXT,
      criado_em TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS sis_cob_cli ON sis_cobrancas (sistema, slug);
  `);
  // link do cliente (contrato + Pix ou boleto) e o Pix de cada cobrança
  for (const col of ["token TEXT", "pix_mp_id TEXT", "pix_qr TEXT", "pix_expira TEXT", "pago_via TEXT", "renovar INTEGER NOT NULL DEFAULT 0", "renovar_ate TEXT"])
    try { db.exec(`ALTER TABLE sis_cobrancas ADD COLUMN ${col}`); } catch {}
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS sis_cob_token ON sis_cobrancas (token)");
  const novoToken = () => crypto.randomBytes(16).toString("base64url");

  const contratada = () => { try { return JSON.parse(db.prepare("SELECT valor FROM sis_config WHERE chave = 'contratada'").get()?.valor || "{}"); } catch { return {}; } };
  const PADRAO_8ON = { razao: "8ON Digital", cidade: "Curitiba/PR", telefone: "(41) 98744-0009" };
  const ctd = () => ({ ...PADRAO_8ON, ...contratada() });

  let mailer = null;
  const emailPronto = () => !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
  function transporte() {
    if (!emailPronto()) return null;
    if (!mailer) { const porta = Number(process.env.SMTP_PORT) || 465; mailer = require("nodemailer").createTransport({ host: process.env.SMTP_HOST, port: porta, secure: porta === 465, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000, auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } }); }
    return mailer;
  }
  const remetente = () => { const f = process.env.SMTP_FROM || process.env.SMTP_USER; return /</.test(f) ? f : `"${ctd().razao}" <${f}>`; };

  async function clienteRemoto(s, slug) {
    const c = (await chamar(s, { acao: "listar" })).clientes?.find(x => x.slug === slug);
    if (!c) { const e = new Error("Cliente não encontrado no sistema."); e.status = 404; throw e; }
    return c;
  }
  const arquivoContrato = (s, slug) => `Contrato-${{ cipa: "Urna-CIPA", canal: "Canal-de-Denuncia", sgi: "SGI" }[s] || s}-${slug}.pdf`;

  // e-mail com o boleto (e o contrato anexo)
  async function enviaBoleto(s, cli, com, cob, comContrato) {
    const t = transporte(); if (!t) throw Object.assign(new Error("O envio de e-mail não está configurado no servidor (SMTP)."), { status: 409 });
    const C = ctd(), nomeSis = OBJETO[s].nome, ciclo = (CICLO[com.ciclo] || CICLO.mensal)[1];
    const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#111;line-height:1.5">
      <p style="color:#6b7280;font-size:13px;margin:0">${esc(nomeSis)} · ${esc(cli.nome)}</p>
      <h1 style="font-size:21px;margin:4px 0 14px">Seu boleto está pronto</h1>
      <p>Olá${com.contato ? ", " + esc(com.contato.split(" ")[0]) : ""}! Segue o boleto da licença do <b>${esc(nomeSis)}</b> da ${esc(com.razao || cli.nome)}.</p>
      <table style="width:100%;border-collapse:collapse;margin:14px 0;font-size:15px">
        <tr><td style="padding:8px 0;color:#6b7280">Valor</td><td style="padding:8px 0;text-align:right"><b>${brl(cob.valor)}</b> <span style="color:#6b7280;font-size:13px">${esc(ciclo)}</span></td></tr>
        <tr><td style="padding:8px 0;color:#6b7280;border-top:1px solid #e5e7eb">Vencimento</td><td style="padding:8px 0;text-align:right;border-top:1px solid #e5e7eb"><b>${cob.vencimento.split("-").reverse().join("/")}</b></td></tr>
        <tr><td style="padding:8px 0;color:#6b7280;border-top:1px solid #e5e7eb">Sistema</td><td style="padding:8px 0;text-align:right;border-top:1px solid #e5e7eb"><a href="${esc(cli.endereco)}" style="color:#111">${esc(cli.endereco.replace(/^https?:\/\//, ""))}</a></td></tr>
      </table>
      <p style="margin:20px 0"><a href="${esc(cob.link)}" style="background:#111827;color:#fff;padding:13px 20px;border-radius:10px;text-decoration:none;font-weight:bold">Abrir o boleto</a></p>
      ${process.env.PUBLIC_URL && cob.token ? `<p style="font-size:14px">Prefere Pix? <a href="${esc(process.env.PUBLIC_URL.replace(/\/$/, "") + "/fatura/" + cob.token)}" style="color:#111">Aceite o contrato e pague por Pix aqui</a>.</p>` : ""}
      ${cob.linha ? `<p style="font-size:13px;color:#374151;margin:0">Linha digitável:</p><p style="font-family:Consolas,monospace;font-size:14px;background:#f3f4f6;padding:10px 12px;border-radius:8px;word-break:break-all;margin:4px 0 16px">${esc(cob.linha)}</p>` : ""}
      ${comContrato ? `<p style="font-size:14px">O contrato de licença de uso vai anexo em PDF. O pagamento deste boleto vale como aceite do contrato.</p>` : ""}
      <p style="font-size:14px">Quando o pagamento for confirmado, a licença é renovada sozinha. Você não precisa mandar comprovante.</p>
      <p style="color:#9ca3af;font-size:12px;margin-top:26px">${esc(C.razao)}${C.cnpj ? " · CNPJ " + esc(docFmt(C.cnpj)) : ""}${C.telefone ? " · " + esc(C.telefone) : ""}${C.email ? " · " + esc(C.email) : ""}</p></div>`;
    const anexos = comContrato ? [{ filename: arquivoContrato(s, cli.slug), content: await contratoPdf(s, cli, com, C), contentType: "application/pdf" }] : [];
    await t.sendMail({ from: remetente(), to: com.emailCob, ...(C.email ? { replyTo: C.email } : {}), subject: `Boleto ${nomeSis} · ${cli.nome} · vence ${cob.vencimento.split("-").reverse().join("/")}`, html, attachments: anexos });
    db.prepare("UPDATE sis_cobrancas SET enviado_para = ?, enviado_em = datetime('now') WHERE id = ?").run(com.emailCob, cob.id);
  }

  async function enviaConfirmacao(s, cli, com, cob) {
    const t = transporte(); if (!t || !com.emailCob) return;
    const C = ctd();
    await t.sendMail({ from: remetente(), to: com.emailCob, ...(C.email ? { replyTo: C.email } : {}), subject: `Pagamento confirmado · ${OBJETO[s].nome} · ${cli.nome}`,
      html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#111;line-height:1.5"><h1 style="font-size:21px">Pagamento confirmado</h1>
        <p>Recebemos o pagamento de <b>${brl(cob.valor)}</b> do ${esc(OBJETO[s].nome)} da ${esc(com.razao || cli.nome)}. Obrigado!</p>
        <p>A licença está ativa${cob.validade_nova ? ` até <b>${cob.validade_nova.split("-").reverse().join("/")}</b>` : ""}.</p>
        <p style="color:#9ca3af;font-size:12px;margin-top:26px">${esc(C.razao)}${C.telefone ? " · " + esc(C.telefone) : ""}</p></div>` }).catch(e => console.error("[sis] e-mail de confirmação", e.message));
  }

  // emite o boleto no Mercado Pago e (se pedir) manda o e-mail. Devolve a cobrança.
  async function cobrar(s, slug, { enviar = true, contrato = true, dias = 5, origem = "" } = {}) {
    if (!mpLigado()) throw Object.assign(new Error("O Mercado Pago não está ligado neste painel (variável MP_ACCESS_TOKEN no servidor)."), { status: 409 });
    const com = local(s)[slug] || {};
    const falta = faltaCob(com);
    if (falta.length) throw Object.assign(new Error("Para gerar o boleto falta: " + falta.join(", ") + "."), { status: 422 });
    const aberta = db.prepare("SELECT id FROM sis_cobrancas WHERE sistema = ? AND slug = ? AND status = 'pendente' AND vencimento >= ?").get(s, slug, hojeBR());
    if (aberta) throw Object.assign(new Error("Já existe um boleto em aberto para este cliente. Reenvie ou espere vencer."), { status: 409 });
    const cli = await clienteRemoto(s, slug);
    const meses = (CICLO[com.ciclo] || CICLO.mensal)[2];
    dias = Math.max(1, Math.min(29, Math.round(Number(dias) || 5)));
    const venc = new Date(Date.now() - 3 * 3600 * 1000 + dias * 86400000).toISOString().slice(0, 10);
    const id = crypto.randomUUID();
    const valor = Math.round(Number(com.valor) * 100) / 100;
    const nome = com.razao.trim().split(/\s+/);
    const base = (process.env.PUBLIC_URL || origem || "").replace(/\/$/, "");
    db.prepare("INSERT INTO sis_cobrancas (id, sistema, slug, valor, meses, vencimento, token) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, s, slug, valor, meses, venc, novoToken());
    let p;
    try {
      p = await mpApi("POST", "/v1/payments", {
        transaction_amount: valor, payment_method_id: "bolbradesco",
        description: `${OBJETO[s].nome} · ${cli.nome} · ${meses} ${meses > 1 ? "meses" : "mês"}`,
        external_reference: `sis:${s}:${slug}:${id}`,
        date_of_expiration: `${venc}T23:59:59.000-03:00`,
        ...(/^https:\/\//.test(base) ? { notification_url: base + "/api/mp/webhook" } : {}),
        payer: {
          email: com.emailCob, first_name: nome[0].slice(0, 60), last_name: (nome.slice(1).join(" ") || nome[0]).slice(0, 60),
          identification: { type: so(com.doc).length === 14 ? "CNPJ" : "CPF", number: so(com.doc) },
          address: { zip_code: so(com.cep), street_name: com.rua, street_number: com.numero, neighborhood: com.bairro, city: com.cidade, federal_unit: com.uf },
        },
      });
    } catch (e) {
      db.prepare("UPDATE sis_cobrancas SET status = 'erro', erro = ? WHERE id = ?").run(String(e.message).slice(0, 300), id);
      throw Object.assign(new Error("O Mercado Pago recusou o boleto: " + e.message), { status: 502 });
    }
    const link = p.transaction_details?.external_resource_url || p.point_of_interaction?.transaction_data?.ticket_url || "";
    const linha = p.transaction_details?.digitable_line || p.barcode?.content || "";
    db.prepare("UPDATE sis_cobrancas SET mp_id = ?, link = ?, linha = ? WHERE id = ?").run(String(p.id), link, linha, id);
    const cob = db.prepare("SELECT * FROM sis_cobrancas WHERE id = ?").get(id);
    let aviso = "";
    if (enviar) {
      try { await enviaBoleto(s, cli, com, cob, contrato); }
      catch (e) { aviso = "Boleto gerado, mas o e-mail não foi: " + e.message; db.prepare("UPDATE sis_cobrancas SET erro = ? WHERE id = ?").run(aviso.slice(0, 300), id); }
    }
    return { cobranca: db.prepare("SELECT * FROM sis_cobrancas WHERE id = ?").get(id), aviso };
  }

  // pagamento lido de novo na API do Mercado Pago (nunca confia só no aviso)
  async function aplicaPagamento(p) {
    const m = /^sis:(cipa|canal|sgi):([a-z0-9-]{1,40}):([0-9a-f-]{36})$/.exec(p?.external_reference || "");
    if (!m) return false;
    const [, s, slug, id] = m;
    const cob = db.prepare("SELECT * FROM sis_cobrancas WHERE id = ? AND sistema = ? AND slug = ?").get(id, s, slug);
    if (!cob) return true;
    db.prepare("UPDATE sis_cobrancas SET conferido_em = datetime('now') WHERE id = ?").run(id);
    if (["cancelled", "rejected", "refunded", "charged_back"].includes(p.status) && cob.status === "pendente")
      db.prepare("UPDATE sis_cobrancas SET status = 'cancelado' WHERE id = ?").run(id);
    if (p.status !== "approved" || cob.status === "pago") return true;
    // marca como pago antes de renovar: dois avisos ao mesmo tempo não renovam duas vezes
    const via = String(p.id) === String(cob.pix_mp_id) ? "pix" : "boleto";
    const r = db.prepare("UPDATE sis_cobrancas SET status = 'pago', pago_em = datetime('now'), pago_via = ?, renovar = 1 WHERE id = ? AND status != 'pago'").run(via, id);
    if (!r.changes) return true;
    const outro = via === "pix" ? cob.mp_id : cob.pix_mp_id;   // a outra forma não pode ser paga depois
    if (outro && mpLigado()) mpApi("PUT", `/v1/payments/${encodeURIComponent(outro)}`, { status: "cancelled" }).catch(e => console.error("[sis] cancelar a outra forma", e.message));
    await renovaPagas(s, slug);
    return true;
  }
  // Renova a licença das cobranças pagas que ainda não foram aplicadas (renovar = 1), da mais antiga para a mais nova.
  // A data nova é calculada uma vez e guardada em renovar_ate: repetir a tentativa não soma meses de novo.
  const renovando = new Map();
  function renovaPagas(s, slug) {
    const k = s + ":" + slug;
    const t = (renovando.get(k) || Promise.resolve()).then(() => renovaCliente(s, slug)).catch(e => console.error("[sis] renovar", e.message));
    renovando.set(k, t);
    return t.finally(() => { if (renovando.get(k) === t) renovando.delete(k); });
  }
  async function renovaCliente(s, slug) {
    for (const c of db.prepare("SELECT * FROM sis_cobrancas WHERE sistema = ? AND slug = ? AND status = 'pago' AND renovar = 1 ORDER BY pago_em, criado_em").all(s, slug)) {
      try {
        const cli = await clienteRemoto(s, slug);
        const ate = c.renovar_ate || somaMeses(cli.validade || "", c.meses);
        if (!c.renovar_ate) db.prepare("UPDATE sis_cobrancas SET renovar_ate = ? WHERE id = ?").run(ate, c.id);
        // se a validade já passou desse dia (tentativa anterior chegou, ou renovação à mão), só confirma
        const validade = cli.validade && cli.validade > ate ? cli.validade : ate;
        await chamar(s, { acao: "salvar", slug, validade, status: "ativo" });
        db.prepare("UPDATE sis_cobrancas SET validade_nova = ?, renovar = 0, erro = NULL WHERE id = ?").run(validade, c.id);
        enviaConfirmacao(s, cli, local(s)[slug] || {}, { ...c, validade_nova: validade });
      } catch (e) {
        console.error("[sis] renovar após pagamento", e.message);
        const fim = e.status === 404; // cliente não existe mais no sistema: não adianta insistir
        db.prepare("UPDATE sis_cobrancas SET erro = ?, renovar = ? WHERE id = ?")
          .run(("Pago, mas a renovação falhou" + (fim ? ": " : " (tento de novo a cada 10 minutos): ") + e.message).slice(0, 300), fim ? 0 : 1, c.id);
        if (fim) notifica?.({ titulo: `⚠️ ${SISTEMAS[s].nome}: cliente excluído pagou`, corpo: `${brl(c.valor)} de ${slug}. Veja no Mercado Pago se precisa devolver.`, url: "/admin", tag: "sis-pago-" + c.id });
        if (!fim) return; // mantém a ordem: a próxima cobrança espera esta
      }
    }
  }
  // o administrador renovou à mão: o pagamento pendente já foi atendido
  const renovadaAMao = (s, slug) => db.prepare("UPDATE sis_cobrancas SET renovar = 0, erro = 'Pago; licença renovada à mão' WHERE sistema = ? AND slug = ? AND renovar = 1").run(s, slug);
  if (!process.env.SIS_SEM_CONFERENCIA) setInterval(async () => {
    for (const x of db.prepare("SELECT DISTINCT sistema, slug FROM sis_cobrancas WHERE status = 'pago' AND renovar = 1").all()) await renovaPagas(x.sistema, x.slug);
  }, Number(process.env.SIS_RENOVA_MS) || 10 * 60 * 1000).unref();
  async function pagamento(idMp) { if (!mpLigado()) return false; return aplicaPagamento(await mpApi("GET", `/v1/payments/${encodeURIComponent(idMp)}`)); }
  async function conferir(cob) {
    if (!mpLigado()) return;
    for (const id of [cob.mp_id, cob.pix_mp_id].filter(Boolean))
      try { await pagamento(id); } catch (e) { console.error("[sis] conferir pagamento", e.message); }
  }
  // reserva do webhook: confere os boletos em aberto (dos últimos 40 dias) a cada 2 horas
  if (!process.env.SIS_SEM_CONFERENCIA) setInterval(async () => {
    for (const c of db.prepare("SELECT * FROM sis_cobrancas WHERE status = 'pendente' AND (mp_id IS NOT NULL OR pix_mp_id IS NOT NULL) AND criado_em >= datetime('now', '-40 days')").all()) await conferir(c);
  }, 2 * 3600 * 1000).unref();

  const sistema = (req, res) => { const s = req.params.sistema; if (!SISTEMAS[s]) { res.status(404).json({ erro: "Sistema não encontrado." }); return null; } return s; };
  const falhou = (res, e) => res.status(e.status || 500).json({ erro: e.status ? e.message : "Erro no servidor." });
  const slugOk = (req, res) => { const v = String(req.params.slug || ""); if (!SLUG_RE.test(v)) { res.status(404).json({ erro: "Cliente não encontrado." }); return null; } return v; };
  const origem = req => `${req.protocol}://${req.get("host")}`;

  app.get("/api/siscob/config", exigeLogin, exigeAdmin, (req, res) => res.json({ contratada: ctd(), mp: mpLigado(), email: emailPronto() }));
  app.put("/api/siscob/config", exigeLogin, exigeAdmin, (req, res) => {
    const b = req.body || {}, d = {};
    for (const [k, max] of Object.entries({ razao: 160, cnpj: 20, endereco: 240, cidade: 80, email: 160, telefone: 30 })) d[k] = txt(b[k], max);
    d.cnpj = so(d.cnpj);
    if (d.cnpj && !cnpjOk(d.cnpj)) return res.status(422).json({ erro: "CNPJ da 8ON inválido." });
    if (d.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email)) return res.status(422).json({ erro: "E-mail inválido." });
    const mp = String(b.multaPct ?? "").trim();
    if (mp !== "") { const v = Number(mp.replace(",", ".")); if (!Number.isFinite(v) || v < 0 || v > 100) return res.status(422).json({ erro: "A multa precisa ficar entre 0 e 100%." }); d.multaPct = Math.round(v); }
    db.prepare("INSERT INTO sis_config (chave, valor) VALUES ('contratada', ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor").run(JSON.stringify(d));
    res.json({ contratada: ctd() });
  });

  app.get("/api/sis/:sistema/clientes/:slug/contrato.pdf", exigeLogin, exigeAdmin, async (req, res) => {
    const s = sistema(req, res); if (!s) return; const slug = slugOk(req, res); if (!slug) return;
    try {
      const com = local(s)[slug] || {}, C = ctd(), ac = com.aceite?.versao === versaoContrato(s, com, C) ? com.aceite : null;
      const pdf = await contratoPdf(s, await clienteRemoto(s, slug), com, C, ac ? ac.em.slice(0, 10) : undefined, ac);
      res.set({ "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${arquivoContrato(s, slug)}"`, "Cache-Control": "no-store" }).send(pdf);
    } catch (e) { falhou(res, e); }
  });

  app.get("/api/sis/:sistema/clientes/:slug/cobrancas", exigeLogin, exigeAdmin, async (req, res) => {
    const s = sistema(req, res); if (!s) return; const slug = slugOk(req, res); if (!slug) return;
    const pend = db.prepare("SELECT * FROM sis_cobrancas WHERE sistema = ? AND slug = ? AND status = 'pendente' AND (mp_id IS NOT NULL OR pix_mp_id IS NOT NULL) AND (conferido_em IS NULL OR conferido_em < datetime('now', '-5 minutes'))").all(s, slug);
    for (const c of pend) await conferir(c);
    if (db.prepare("SELECT 1 FROM sis_cobrancas WHERE sistema = ? AND slug = ? AND status = 'pago' AND renovar = 1").get(s, slug)) await renovaPagas(s, slug);
    for (const c of db.prepare("SELECT id FROM sis_cobrancas WHERE sistema = ? AND slug = ? AND token IS NULL AND status = 'pendente'").all(s, slug))
      db.prepare("UPDATE sis_cobrancas SET token = ? WHERE id = ?").run(novoToken(), c.id);
    const com = local(s)[slug] || {}, ac = com.aceite || null;
    res.set("Cache-Control", "no-store").json({ cobrancas: db.prepare("SELECT * FROM sis_cobrancas WHERE sistema = ? AND slug = ? ORDER BY criado_em DESC LIMIT 24").all(s, slug), falta: faltaCob(com),
      aceite: ac ? { ...ac, valido: ac.versao === versaoContrato(s, com, ctd()) } : null });
  });

  app.post("/api/sis/:sistema/clientes/:slug/cobranca", exigeLogin, exigeAdmin, async (req, res) => {
    const s = sistema(req, res); if (!s) return; const slug = slugOk(req, res); if (!slug) return;
    const b = req.body || {};
    try { res.json(await cobrar(s, slug, { enviar: b.enviar !== false, contrato: b.contrato !== false, dias: b.dias, origem: origem(req) })); }
    catch (e) { falhou(res, e); }
  });

  app.post("/api/sis/:sistema/cobrancas/:id/reenviar", exigeLogin, exigeAdmin, async (req, res) => {
    const s = sistema(req, res); if (!s) return;
    const cob = db.prepare("SELECT * FROM sis_cobrancas WHERE id = ? AND sistema = ?").get(String(req.params.id), s);
    if (!cob || !cob.link) return res.status(404).json({ erro: "Boleto não encontrado." });
    try { await enviaBoleto(s, await clienteRemoto(s, cob.slug), local(s)[cob.slug] || {}, cob, req.body?.contrato !== false); res.json({ ok: true }); }
    catch (e) { falhou(res, e); }
  });

  // cliente excluído: cancela o boleto e o Pix em aberto (no Mercado Pago também, para não serem pagos depois)
  async function cancelaAbertas(s, slug) {
    const abertas = db.prepare("SELECT * FROM sis_cobrancas WHERE sistema = ? AND slug = ? AND status = 'pendente'").all(s, slug);
    // primeiro aqui: um Pix que esteja sendo gerado agora vê a cobrança cancelada e se cancela sozinho
    for (const c of abertas) db.prepare("UPDATE sis_cobrancas SET status = 'cancelado', erro = 'Cliente excluído' WHERE id = ?").run(c.id);
    const falhas = [], pagas = [];
    for (const c of abertas) for (const [nome, id] of [["boleto", c.mp_id], ["Pix", c.pix_mp_id]]) {
      if (!id) continue;
      try { if (!mpLigado()) throw new Error("Mercado Pago desligado"); await mpApi("PUT", `/v1/payments/${encodeURIComponent(id)}`, { status: "cancelled" }); }
      catch (e) {
        // não cancelou: pode já estar pago, vencido ou cancelado
        let st = ""; try { const p = await mpApi("GET", `/v1/payments/${encodeURIComponent(id)}`); st = p.status; await aplicaPagamento(p); } catch {}
        if (st === "approved") pagas.push(`${nome} de ${brl(c.valor)}`);
        else if (!["cancelled", "rejected", "refunded", "charged_back"].includes(st)) { falhas.push(`${nome} de ${brl(c.valor)}`); console.error("[sis] cancelar", nome, e.message); }
      }
    }
    return [pagas.length ? `Atenção: já estava pago: ${pagas.join(", ")}. Veja no Mercado Pago se precisa devolver.` : "",
      falhas.length ? `Não consegui cancelar no Mercado Pago: ${falhas.join(", ")}. Cancele por lá.` : ""].filter(Boolean).join(" ");
  }

  require("./sistemas-fatura")({ app, db, SISTEMAS, local, ctd, clienteRemoto, conferir, mpApi, mpLigado, hojeBR, cpfOk, txt, so, esc, CICLO, OBJETO, contratoPdf, versaoContrato, arquivoContrato });

  return { cobrar, pagamento, limpaCob, faltaCob, emailPronto, cancelaAbertas, renovadaAMao };
};
module.exports.cnpjOk = cnpjOk;
module.exports.cpfOk = cpfOk;
