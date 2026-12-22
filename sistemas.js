// Sistemas vendidos pela 8ON (Urna CIPA, Canal de Denúncia e SGI): cadastrar o cliente, liberar, suspender,
// renovar, trocar nome, logo e cores e gerar a senha do administrador. Módulo separado do precificador.
// Quem guarda e aplica a licença é cada sistema (rota /central dele, com a chave); aqui ficam a ligação
// e os dados comerciais de cada cliente (contato, valor, observações). Só administradores.
const SISTEMAS = {
  cipa: { nome: "Urna CIPA", rota: "/central.php", envUrl: "CIPA_URL", envChave: "CIPA_CHAVE" },
  canal: { nome: "Canal de Denúncia", rota: "/central", envUrl: "CANAL_URL", envChave: "CANAL_CHAVE" },
  sgi: { nome: "SGI", rota: "/central.php", envUrl: "SGI_URL", envChave: "SGI_CHAVE" },
};
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

module.exports = function instalar({ app, db, exigeLogin, exigeAdmin, mpApi, mpLigado, notifica }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sis_conexoes (sistema TEXT PRIMARY KEY, url TEXT NOT NULL DEFAULT '', chave TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS sis_clientes (sistema TEXT NOT NULL, slug TEXT NOT NULL, dados TEXT NOT NULL DEFAULT '{}',
      atualizado_em TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (sistema, slug));
  `);
  const txt = (v, max = 200) => String(v ?? "").trim().slice(0, max);

  function conexao(s) {
    const r = db.prepare("SELECT url, chave FROM sis_conexoes WHERE sistema = ?").get(s) || {};
    const url = (r.url || process.env[SISTEMAS[s].envUrl] || "").replace(/\/+$/, "");
    const chave = r.chave || process.env[SISTEMAS[s].envChave] || "";
    return { url, chave };
  }
  function urlOk(u) {
    try { const x = new URL(u); return x.protocol === "https:" || (x.protocol === "http:" && /^(localhost|127\.0\.0\.1)$/.test(x.hostname)); } catch { return false; }
  }
  async function chamar(s, corpo) {
    const { url, chave } = conexao(s);
    if (!url || !chave) { const e = new Error("Ligue o sistema primeiro: endereço e chave em Conexão."); e.status = 409; throw e; }
    let r;
    try {
      r = await fetch(url + SISTEMAS[s].rota, { method: "POST", headers: { "Content-Type": "application/json", "X-Central-Chave": chave },
        body: JSON.stringify(corpo), signal: AbortSignal.timeout(20000) });
    } catch (e) { const x = new Error(`Não consegui falar com ${SISTEMAS[s].nome} (${url}). Confira o endereço.`); x.status = 502; throw x; }
    let d = null; try { d = await r.json(); } catch {}
    if (!r.ok || !d || d.erro) { const x = new Error((d && d.erro) || `${SISTEMAS[s].nome} respondeu com erro ${r.status}.`); x.status = r.status === 401 ? 502 : (r.status >= 400 && r.status < 500 ? 422 : 502); throw x; }
    return d;
  }
  const local = s => Object.fromEntries(db.prepare("SELECT slug, dados FROM sis_clientes WHERE sistema = ?").all(s).map(r => [r.slug, JSON.parse(r.dados || "{}")]));
  function guardaLocal(s, slug, b) {
    const ant = local(s)[slug] || {};
    const d = { ...ant };
    for (const k of ["contato", "whatsapp", "email", "obs"]) if (b[k] !== undefined) d[k] = txt(b[k], k === "obs" ? 1000 : 160);
    if (b.valor !== undefined) { const v = Number(String(b.valor).replace(",", ".")); d.valor = Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : 0; }
    if (b.ciclo !== undefined) d.ciclo = ["mensal", "anual", "evento"].includes(b.ciclo) ? b.ciclo : "mensal";
    cob.limpaCob(b, d, txt);
    db.prepare("INSERT INTO sis_clientes (sistema, slug, dados) VALUES (?, ?, ?) ON CONFLICT(sistema, slug) DO UPDATE SET dados = excluded.dados, atualizado_em = datetime('now')")
      .run(s, slug, JSON.stringify(d));
    return d;
  }
  const sistema = (req, res) => { const s = req.params.sistema; if (!SISTEMAS[s]) { res.status(404).json({ erro: "Sistema não encontrado." }); return null; } return s; };
  const falhou = (res, e) => res.status(e.status || 500).json({ erro: e.status ? e.message : "Erro no servidor." });
  // campos que vão para o sistema (o que não veio fica como está lá)
  function remoto(s, b) {
    const o = {};
    for (const k of ["nome", "status", "validade", "cor", "logo"]) if (b[k] !== undefined) o[k] = b[k];
    if (s === "cipa") { if (b.cor2 !== undefined) o.cor2 = b.cor2; if (b.dominios !== undefined) o.dominios = String(b.dominios).split(/[\s,;]+/).filter(Boolean); }
    if (s === "sgi" && b.cor2 !== undefined) o.cor2 = b.cor2;
    if ((s === "canal" || s === "sgi") && b.admin) o.admin = { nome: txt(b.admin.nome, 120), email: txt(b.admin.email, 160) };
    return o;
  }
  // nova validade: soma meses a partir do maior entre hoje e a validade atual
  function somaMeses(validade, meses) {
    const hoje = new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
    const base = validade && validade > hoje ? validade : hoje;
    const d = new Date(base + "T12:00:00Z"), dia = d.getUTCDate();
    d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + meses);
    d.setUTCDate(Math.min(dia, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
    return d.toISOString().slice(0, 10);
  }

  // cobrança (boleto no Mercado Pago, e-mail com contrato, renovação ao pagar): sistemas-cobranca.js
  const cob = require("./sistemas-cobranca")({ app, db, exigeLogin, exigeAdmin, SISTEMAS, SLUG_RE, txt, local, chamar, somaMeses, mpApi, mpLigado, notifica });

  app.get("/api/sis/:sistema", exigeLogin, exigeAdmin, async (req, res) => {
    const s = sistema(req, res); if (!s) return;
    const c = conexao(s), L = local(s);
    const base = { sistema: s, nome: SISTEMAS[s].nome, conexao: { url: c.url, temChave: !!c.chave } };
    if (!c.url || !c.chave) return res.json({ ...base, clientes: [], ligado: false });
    try {
      const d = await chamar(s, { acao: "listar" });
      res.json({ ...base, ligado: true, dominioBase: d.dominioBase || "", clientes: (d.clientes || []).map(x => ({ ...x, comercial: L[x.slug] || {} })) });
    } catch (e) { res.json({ ...base, ligado: true, clientes: [], erro: e.message }); }
  });

  // logo do cliente para o cartão (buscada no próprio sistema: a página do painel só carrega imagens daqui)
  const LOGO_CAMINHO = { cipa: "logo-cliente", canal: "logo", sgi: "logo-cliente" };
  app.get("/api/sis/:sistema/logo/:slug", exigeLogin, exigeAdmin, async (req, res) => {
    const s = sistema(req, res); if (!s) return;
    const slug = String(req.params.slug || "");
    const { url } = conexao(s);
    if (!SLUG_RE.test(slug) || !url) return res.status(404).end();
    try {
      const r = await fetch(`${url}/c/${slug}/${LOGO_CAMINHO[s]}`, { redirect: "manual", signal: AbortSignal.timeout(10000) });
      const tipo = r.headers.get("content-type") || "";
      if (!r.ok || !/^image\/(png|jpeg|webp|svg\+xml)/.test(tipo)) return res.status(404).end();
      const b = Buffer.from(await r.arrayBuffer());
      if (b.length > 800000) return res.status(404).end();
      res.set({ "Content-Type": tipo, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" }).send(b);
    } catch { res.status(404).end(); }
  });

  app.put("/api/sis/:sistema/conexao", exigeLogin, exigeAdmin, async (req, res) => {
    const s = sistema(req, res); if (!s) return;
    const url = txt(req.body.url, 200).replace(/\/+$/, "");
    if (!urlOk(url)) return res.status(422).json({ erro: "Endereço inválido. Use https://… (ex.: https://cipa.8ondigital.com.br)." });
    const atual = db.prepare("SELECT chave FROM sis_conexoes WHERE sistema = ?").get(s);
    const chave = txt(req.body.chave, 200) || atual?.chave || "";
    if (chave.length < 24) return res.status(422).json({ erro: "A chave precisa ter pelo menos 24 caracteres (a mesma da variável do servidor do sistema)." });
    db.prepare("INSERT INTO sis_conexoes (sistema, url, chave) VALUES (?, ?, ?) ON CONFLICT(sistema) DO UPDATE SET url = excluded.url, chave = excluded.chave").run(s, url, chave);
    try { await chamar(s, { acao: "listar" }); res.json({ ok: true }); }
    catch (e) { res.status(e.status || 500).json({ erro: "Salvei, mas a ligação falhou: " + e.message }); }
  });

  // criar ou alterar um cliente
  app.post("/api/sis/:sistema/clientes", exigeLogin, exigeAdmin, async (req, res) => {
    const s = sistema(req, res); if (!s) return;
    const b = req.body || {};
    const slug = txt(b.slug, 40).toLowerCase();
    if (!SLUG_RE.test(slug)) return res.status(422).json({ erro: "Endereço inválido: use letras minúsculas, números e hífen (ex.: transvale)." });
    try {
      if (b.renovarMeses) {
        const atual = (await chamar(s, { acao: "listar" })).clientes?.find(x => x.slug === slug);
        b.validade = somaMeses(atual?.validade || "", Math.max(1, Math.min(60, Number(b.renovarMeses) || 12)));
        b.status = "ativo";
      }
      const d = await chamar(s, { acao: "salvar", slug, ...remoto(s, b) });
      if (b.renovarMeses) cob.renovadaAMao(s, slug);
      const comercial = guardaLocal(s, d.cliente.slug, b);
      // "gerar cobrança": emite o boleto e manda o e-mail com o contrato logo depois de salvar
      let cobranca = null, aviso = "";
      if (b.gerarCobranca) {
        try { ({ cobranca, aviso } = await cob.cobrar(s, d.cliente.slug, { enviar: b.enviarEmail !== false && cob.emailPronto(), contrato: b.contrato !== false, dias: b.dias, origem: `${req.protocol}://${req.get("host")}` })); }
        catch (e) { aviso = "Cliente salvo, mas o boleto não saiu: " + e.message; }
      }
      res.json({ cliente: { ...d.cliente, comercial }, acesso: d.acesso || null, cobranca, aviso });
    } catch (e) { falhou(res, e); }
  });

  app.post("/api/sis/:sistema/clientes/:slug/senha", exigeLogin, exigeAdmin, async (req, res) => {
    const s = sistema(req, res); if (!s) return;
    try { res.json(await chamar(s, { acao: "senha", slug: txt(req.params.slug, 40) })); } catch (e) { falhou(res, e); }
  });

  // excluir um cliente: só com o endereço (slug) digitado de novo, a segunda confirmação do painel.
  // O sistema tira o cliente do ar e guarda os dados à parte; aqui somem os dados comerciais e os boletos em aberto são cancelados.
  app.post("/api/sis/:sistema/clientes/:slug/excluir", exigeLogin, exigeAdmin, async (req, res) => {
    const s = sistema(req, res); if (!s) return;
    const slug = txt(req.params.slug, 40);
    if (!SLUG_RE.test(slug)) return res.status(404).json({ erro: "Cliente não encontrado." });
    if (txt(req.body?.confirma, 40).toLowerCase() !== slug) return res.status(422).json({ erro: `Para excluir, digite o endereço do cliente exatamente: ${slug}` });
    try {
      await chamar(s, { acao: "excluir", slug, confirma: slug });
    } catch (e) {
      if (/desconhecida/i.test(e.message)) e.message = `${SISTEMAS[s].nome} ainda não aceita exclusão pelo painel: atualize o sistema (falta a ação "excluir" na central).`;
      return falhou(res, e);
    }
    db.prepare("DELETE FROM sis_clientes WHERE sistema = ? AND slug = ?").run(s, slug);
    const aviso = await cob.cancelaAbertas(s, slug);
    res.json({ ok: true, aviso });
  });

  return { pagamento: cob.pagamento };
};
