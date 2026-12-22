// Página do cliente para cada cobrança dos sistemas (Urna CIPA, Canal de Denúncia e SGI): /fatura/<token>.
// 1) o cliente lê o resumo do contrato e aceita on-line (nome, CPF, cargo, data, hora, IP e navegador ficam registrados);
// 2) depois escolhe Pix (gerado na hora no Mercado Pago, confirma sozinho) ou o boleto já emitido.
// O aceite fica nos dados comerciais do cliente (sis_clientes.dados.aceite) e só vale para a versão do contrato
// em que foi dado (versaoContrato): se o valor, o ciclo, a multa ou as partes mudarem, o cliente aceita de novo.
const path = require("path");
const QRCode = require("qrcode");
const rateLimit = require("express-rate-limit");
const { multaPct, PRAZO_MINIMO } = require("./contratos-sis");

module.exports = function instalarFatura({ app, db, SISTEMAS, local, ctd, clienteRemoto, conferir, mpApi, mpLigado, hojeBR, cpfOk, txt, so, esc, CICLO, OBJETO, contratoPdf, versaoContrato, arquivoContrato }) {
  const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;
  const limite = rateLimit({ windowMs: 60 * 1000, limit: 60, standardHeaders: "draft-7", legacyHeaders: false });
  const limiteAcao = rateLimit({ windowMs: 10 * 60 * 1000, limit: 20, standardHeaders: "draft-7", legacyHeaders: false });
  const porToken = t => TOKEN_RE.test(String(t || "")) ? db.prepare("SELECT * FROM sis_cobrancas WHERE token = ?").get(String(t)) : null;
  const dadosCli = (s, slug) => local(s)[slug] || {};
  function gravaAceite(s, slug, aceite) {
    const row = db.prepare("SELECT dados FROM sis_clientes WHERE sistema = ? AND slug = ?").get(s, slug);
    const d = row ? JSON.parse(row.dados || "{}") : {};
    d.aceite = aceite;
    (d.aceites ||= []).push(aceite); d.aceites = d.aceites.slice(-10);   // histórico (aceites de versões anteriores)
    db.prepare("INSERT INTO sis_clientes (sistema, slug, dados) VALUES (?, ?, ?) ON CONFLICT(sistema, slug) DO UPDATE SET dados = excluded.dados, atualizado_em = datetime('now')")
      .run(s, slug, JSON.stringify(d));
  }
  const aceiteValido = (s, com) => com.aceite && com.aceite.versao === versaoContrato(s, com, ctd()) ? com.aceite : null;
  const falha = (res, st, erro) => res.status(st).json({ erro });

  async function estado(cob) {
    const s = cob.sistema, com = dadosCli(s, cob.slug), C = ctd(), ac = aceiteValido(s, com);
    const [, cicloTxt, meses] = CICLO[com.ciclo] || CICLO.mensal;
    const pixVale = cob.pix_qr && cob.pix_expira && cob.pix_expira > new Date(Date.now() + 5 * 60000).toISOString();
    return {
      sistema: OBJETO[s].nome, artigo: OBJETO[s].art, empresa: com.razao || cob.slug, contratada: C.razao, telefone: C.telefone || "",
      valor: cob.valor, ciclo: cicloTxt, vencimento: cob.vencimento, vencido: cob.status === "pendente" && cob.vencimento < hojeBR(),
      status: cob.status, pagoVia: cob.pago_via || "", validadeNova: cob.validade_nova || "",
      resumo: {
        prazoMinimo: PRAZO_MINIMO, multa: meses < PRAZO_MINIMO ? multaPct(C) : null,
        renovacao: meses, avisoDias: 30,
      },
      aceite: ac ? { nome: ac.nome, cargo: ac.cargo || "", em: ac.em } : null,
      boleto: ac && cob.status === "pendente" && cob.link ? { link: cob.link, linha: cob.linha || "" } : null,
      pix: ac && cob.status === "pendente" && pixVale ? { copia: cob.pix_qr, expira: cob.pix_expira, svg: await QRCode.toString(cob.pix_qr, { type: "svg", margin: 1, errorCorrectionLevel: "M" }) } : null,
      pixDisponivel: !!(ac && cob.status === "pendente" && mpLigado()),
    };
  }

  // a página em si (o conteúdo vem de /api/fatura/<token>)
  app.get("/fatura/:token", limite, (req, res) => {
    if (!porToken(req.params.token)) return res.status(404).send("Cobrança não encontrada. Peça um novo link para a 8ON.");
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }).sendFile(path.join(__dirname, "public", "fatura.html"));
  });

  app.get("/api/fatura/:token", limite, async (req, res) => {
    let cob = porToken(req.params.token); if (!cob) return falha(res, 404, "Cobrança não encontrada.");
    // Pix aberto: confere no Mercado Pago (no máximo a cada 20 s) para a página mostrar o pagamento sem depender do webhook
    if (cob.status === "pendente" && cob.pix_mp_id && (!cob.conferido_em || cob.conferido_em < new Date(Date.now() - 20000).toISOString().replace("T", " ").slice(0, 19))) {
      await conferir(cob); cob = porToken(req.params.token);
    }
    res.set("Cache-Control", "no-store").json(await estado(cob));
  });

  // contrato completo (com o registro do aceite, depois de aceito)
  app.get("/fatura/:token/contrato.pdf", limite, async (req, res) => {
    const cob = porToken(req.params.token); if (!cob) return res.status(404).send("Cobrança não encontrada.");
    try {
      const com = dadosCli(cob.sistema, cob.slug), ac = aceiteValido(cob.sistema, com);
      const pdf = await contratoPdf(cob.sistema, await clienteRemoto(cob.sistema, cob.slug), com, ctd(), ac ? ac.em.slice(0, 10) : undefined, ac);
      res.set({ "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${arquivoContrato(cob.sistema, cob.slug)}"`, "Cache-Control": "no-store" }).send(pdf);
    } catch (e) { res.status(e.status === 404 ? 404 : 502).send("Não foi possível gerar o contrato agora. Tente de novo em instantes."); }
  });

  app.post("/api/fatura/:token/aceite", limiteAcao, async (req, res) => {
    const cob = porToken(req.params.token); if (!cob) return falha(res, 404, "Cobrança não encontrada.");
    const b = req.body || {}, com = dadosCli(cob.sistema, cob.slug);
    if (cob.status === "cancelado") return falha(res, 409, "Esta cobrança foi cancelada.");
    const nome = txt(b.nome, 120).replace(/\s+/g, " "), cpf = so(b.cpf), cargo = txt(b.cargo, 80);
    if (nome.split(" ").length < 2 || nome.length < 5) return falha(res, 422, "Escreva o nome completo de quem está aceitando.");
    if (!cpfOk(cpf)) return falha(res, 422, "CPF inválido.");
    if (b.concordo !== true) return falha(res, 422, "Marque a caixa dizendo que leu e aceita o contrato.");
    const ja = aceiteValido(cob.sistema, com);
    if (ja) return res.json(await estado(cob));
    gravaAceite(cob.sistema, cob.slug, {
      versao: versaoContrato(cob.sistema, com, ctd()), nome, cpf, cargo, em: new Date().toISOString(),
      ip: String(req.ip || "").replace(/^::ffff:/, "").slice(0, 60), navegador: txt(req.get("user-agent"), 300), cobranca: cob.id,
    });
    res.json(await estado(porToken(req.params.token)));
  });

  // Pix: criado na hora no Mercado Pago (mesma referência do boleto: o pagamento de qualquer um renova a licença)
  app.post("/api/fatura/:token/pix", limiteAcao, async (req, res) => {
    const cob = porToken(req.params.token); if (!cob) return falha(res, 404, "Cobrança não encontrada.");
    const s = cob.sistema, com = dadosCli(s, cob.slug);
    if (cob.status !== "pendente") return falha(res, 409, cob.status === "pago" ? "Esta cobrança já está paga." : "Esta cobrança não está mais em aberto.");
    if (!aceiteValido(s, com)) return falha(res, 409, "Aceite o contrato antes de pagar.");
    if (!mpLigado()) return falha(res, 409, "Pix indisponível no momento. Use o boleto.");
    if (cob.pix_qr && cob.pix_expira > new Date(Date.now() + 5 * 60000).toISOString()) return res.json(await estado(cob));
    // vale até o fim do vencimento (e pelo menos 24 h, se o vencimento já passou ou é hoje)
    const fimVenc = new Date(`${cob.vencimento}T23:59:59-03:00`), expira = new Date(Math.max(fimVenc.getTime(), Date.now() + 24 * 3600000));
    const nome = String(com.razao || "").trim().split(/\s+/);
    const base = (process.env.PUBLIC_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
    try {
      const p = await mpApi("POST", "/v1/payments", {
        transaction_amount: cob.valor, payment_method_id: "pix",
        description: `${OBJETO[s].nome} · ${com.razao || cob.slug} · ${cob.meses} ${cob.meses > 1 ? "meses" : "mês"}`,
        external_reference: `sis:${s}:${cob.slug}:${cob.id}`,
        date_of_expiration: expira.toISOString().replace("Z", "+00:00"),
        ...(/^https:\/\//.test(base) ? { notification_url: base + "/api/mp/webhook" } : {}),
        payer: { email: com.emailCob, first_name: (nome[0] || "Cliente").slice(0, 60), last_name: (nome.slice(1).join(" ") || nome[0] || "").slice(0, 60),
          identification: { type: so(com.doc).length === 14 ? "CNPJ" : "CPF", number: so(com.doc) } },
      });
      const qr = p.point_of_interaction?.transaction_data?.qr_code;
      if (!qr) throw new Error("o Mercado Pago não devolveu o código Pix");
      const g = db.prepare("UPDATE sis_cobrancas SET pix_mp_id = ?, pix_qr = ?, pix_expira = ? WHERE id = ? AND status = 'pendente'").run(String(p.id), qr, expira.toISOString(), cob.id);
      if (!g.changes) { // foi paga ou cancelada enquanto o Pix era criado: este não pode ficar valendo
        mpApi("PUT", `/v1/payments/${encodeURIComponent(p.id)}`, { status: "cancelled" }).catch(e => console.error("[sis] cancelar pix", e.message));
        return falha(res, 409, "Esta cobrança não está mais em aberto.");
      }
      res.json(await estado(porToken(req.params.token)));
    } catch (e) {
      console.error("[sis] pix", e.message);
      falha(res, 502, "Não consegui gerar o Pix agora. Tente de novo ou use o boleto.");
    }
  });
};
