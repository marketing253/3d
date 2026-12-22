// Backup fora da VPS: um script na conta Google do administrador (copia-drive.gs) busca o banco e as fotos todo dia.
// O script entra com uma chave própria, que só serve para baixar a cópia; aqui fica guardado apenas o hash dela.
const crypto = require("crypto"), fs = require("fs"), os = require("os"), path = require("path"), zlib = require("zlib");
const { pipeline } = require("stream/promises");

module.exports = function instalar({ app, db, exigeLogin, exigeAdmin, FOTOS_DIR, FOTO_RE, enderecoPublico, notifica }) {
  db.exec("CREATE TABLE IF NOT EXISTS copia_externa (id INTEGER PRIMARY KEY CHECK (id = 1), hash TEXT NOT NULL, criado_em TEXT NOT NULL, dados TEXT NOT NULL DEFAULT '{}')");
  const ler = () => { const r = db.prepare("SELECT * FROM copia_externa WHERE id = 1").get(); return r ? { ...r, d: JSON.parse(r.dados) } : null; };
  const gravar = d => db.prepare("UPDATE copia_externa SET dados = ? WHERE id = 1").run(JSON.stringify(d));
  const sha = v => crypto.createHash("sha256").update(v).digest("hex");
  const ATRASO = 50 * 3600 * 1000; // uma falha isolada não incomoda; dois dias sem cópia, sim
  const atrasada = r => Date.now() - Date.parse(r.d.ultima || r.criado_em) > ATRASO;

  // ---------- painel (administrador) ----------
  app.get("/api/copia-externa", exigeLogin, exigeAdmin, (req, res) => {
    const r = ler();
    res.set("Cache-Control", "no-store").json(r ? { ligada: true, desde: r.criado_em, atrasada: atrasada(r), ...r.d } : { ligada: false });
  });
  // chave nova a cada geração: o script anterior para de funcionar
  app.post("/api/copia-externa", exigeLogin, exigeAdmin, (req, res) => {
    const chave = crypto.randomBytes(32).toString("base64url");
    db.prepare("INSERT INTO copia_externa (id, hash, criado_em) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET hash = excluded.hash, criado_em = excluded.criado_em, dados = '{}'").run(sha(chave), new Date().toISOString());
    const script = fs.readFileSync(path.join(__dirname, "copia-drive.gs"), "utf8").replace("__ENDERECO__", enderecoPublico(req)).replace("__CHAVE__", chave);
    res.set("Cache-Control", "no-store").json({ script });
  });
  app.delete("/api/copia-externa", exigeLogin, exigeAdmin, (req, res) => { db.prepare("DELETE FROM copia_externa").run(); res.json({ ok: true }); });

  // ---------- script do Google ----------
  function exigeChave(req, res, next) {
    const r = ler(), m = /^Bearer ([\w-]{43})$/.exec(req.get("authorization") || "");
    if (!r || !m || !crypto.timingSafeEqual(Buffer.from(sha(m[1])), Buffer.from(r.hash))) return res.status(401).json({ erro: "Chave inválida." });
    res.set("Cache-Control", "no-store"); next();
  }
  app.get("/api/copia/lista", exigeChave, (req, res) => res.json({ fotos: fs.readdirSync(FOTOS_DIR).filter(f => FOTO_RE.test(f)) }));
  app.get("/api/copia/foto/:nome", exigeChave, (req, res) => {
    if (!FOTO_RE.test(req.params.nome)) return res.status(404).end();
    res.sendFile(path.join(FOTOS_DIR, req.params.nome), { cacheControl: false }, err => { if (err && !res.headersSent) res.status(404).end(); });
  });
  app.get("/api/copia/banco", exigeChave, async (req, res) => {
    const pasta = await fs.promises.mkdtemp(path.join(os.tmpdir(), "copia-")), arq = path.join(pasta, "c.db");
    try {
      await db.backup(arq);
      // confere a cópia e tira dela as sessões de quem está logado
      const c = new db.constructor(arq);
      try {
        c.pragma("journal_mode = DELETE");
        if (c.pragma("quick_check", { simple: true }) !== "ok") throw new Error("a cópia do banco não passou na conferência");
        c.exec("DELETE FROM sessoes; VACUUM;");
      } finally { c.close(); }
      await pipeline(fs.createReadStream(arq), zlib.createGzip(), fs.createWriteStream(arq + ".gz"));
      const gz = await fs.promises.readFile(arq + ".gz");
      res.set({ "Content-Type": "application/octet-stream", "X-Copia-Sha256": sha(gz) }).send(gz);
    } finally { fs.promises.rm(pasta, { recursive: true, force: true }).catch(() => {}); }
  });
  app.post("/api/copia/feito", exigeChave, (req, res) => {
    const b = req.body || {}, { d } = ler(), agora = new Date().toISOString();
    if (b.ok === true) {
      if (b.banco === true) { d.ultima = agora; d.novas = 0; }
      d.novas = (d.novas || 0) + (Math.max(0, Math.round(Number(b.novas))) || 0); d.faltam = Math.max(0, Math.round(Number(b.faltam))) || 0;
      delete d.erro; delete d.erroEm;
    } else { d.erro = String(b.erro ?? "").slice(0, 300) || "Falha sem detalhes."; d.erroEm = agora; }
    gravar(d); res.json({ ok: true });
  });

  // dois dias sem cópia: avisa os administradores no celular, uma vez por dia
  function confereAtraso() {
    const r = ler(); if (!r || !atrasada(r) || Date.now() - Date.parse(r.d.avisado || 0) < 24 * 3600 * 1000) return;
    gravar({ ...r.d, avisado: new Date().toISOString() });
    for (const u of db.prepare("SELECT id FROM usuarios WHERE papel = 'admin'").all())
      notifica({ titulo: "⚠️ O backup no Google Drive parou", corpo: "Faz mais de 2 dias que não chega uma cópia nova. Veja em Minha conta > Backup.", url: "/admin", tag: "copia-externa" }, u.id);
  }
  setInterval(confereAtraso, Number(process.env.COPIA_CONFERE_MS) || 3600 * 1000).unref();
};
