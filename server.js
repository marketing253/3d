// Precificador 3D — servidor com login.
// Uso: npm start   (variáveis em .env.example)
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const https = require("https");
const express = require("express");
const session = require("express-session");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const planilhas = require("./planilhas");
const bcrypt = require("bcryptjs");
const QRCode = require("qrcode");
const { db, DATA_DIR } = require("./db");
const push = require("./push");

// Carrega .env simples (sem dependência extra)
const envFile = path.join(__dirname, ".env");
if (fs.existsSync(envFile)) {
  for (const linha of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = linha.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const COOKIE_SECURE = process.env.COOKIE_SECURE === "true";
const FOTOS_DIR = path.join(DATA_DIR, "fotos");

// Segredo da sessão: usa SESSION_SECRET ou cria um e guarda em data/.segredo
function segredoSessao() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32) return process.env.SESSION_SECRET;
  const arq = path.join(DATA_DIR, ".segredo");
  if (fs.existsSync(arq)) return fs.readFileSync(arq, "utf8").trim();
  const s = crypto.randomBytes(48).toString("hex");
  fs.writeFileSync(arq, s, { mode: 0o600 });
  return s;
}

// Armazena sessões no SQLite
class SqliteStore extends session.Store {
  constructor() {
    super();
    this.qGet = db.prepare("SELECT sess FROM sessoes WHERE sid = ? AND expira > ?");
    this.qSet = db.prepare("INSERT INTO sessoes (sid, sess, expira) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expira = excluded.expira");
    this.qDel = db.prepare("DELETE FROM sessoes WHERE sid = ?");
    this.qTouch = db.prepare("UPDATE sessoes SET expira = ? WHERE sid = ?");
    this.qClean = db.prepare("DELETE FROM sessoes WHERE expira <= ?");
    setInterval(() => this.qClean.run(Date.now()), 60 * 60 * 1000).unref();
  }
  expira(sess) { return sess?.cookie?.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 86400000; }
  get(sid, cb) { try { const r = this.qGet.get(sid, Date.now()); cb(null, r ? JSON.parse(r.sess) : null); } catch (e) { cb(e); } }
  set(sid, sess, cb) { try { this.qSet.run(sid, JSON.stringify(sess), this.expira(sess)); cb && cb(null); } catch (e) { cb && cb(e); } }
  destroy(sid, cb) { try { this.qDel.run(sid); cb && cb(null); } catch (e) { cb && cb(e); } }
  touch(sid, sess, cb) { try { this.qTouch.run(this.expira(sess), sid); cb && cb(null); } catch (e) { cb && cb(e); } }
}

const app = express();
app.disable("x-powered-by");
// O Express 4 não trata erro de rota async: sem isto, um pedido malformado encerraria o servidor inteiro.
// Toda rota async registrada em app (aqui e nos módulos) passa o erro para o tratador do fim do arquivo.
for (const m of ["get", "post", "put", "patch", "delete", "use"]) {
  const registra = app[m].bind(app);
  app[m] = (...a) => registra(...a.map(f => typeof f === "function" && f.constructor.name === "AsyncFunction" ? (req, res, next) => f(req, res, next).catch(next) : f));
}
// tarefas em segundo plano (avisos, conferências): registra o erro e segue no ar
process.on("unhandledRejection", e => console.error("[erro em segundo plano]", e));
app.set("trust proxy", 1); // atrás do nginx

// Cartão pelo Mercado Pago: o formulário (Card Payment Brick) vem dos domínios deles, só quando MP_PUBLIC_KEY existe.
const MP_DOMINIOS = process.env.MP_PUBLIC_KEY ? ["https://*.mercadopago.com", "https://*.mercadolibre.com", "https://*.mercadolivre.com", "https://*.mlstatic.com"] : [];
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", ...MP_DOMINIOS],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", ...MP_DOMINIOS],
      fontSrc: ["'self'", "https://fonts.gstatic.com", ...MP_DOMINIOS],
      imgSrc: ["'self'", "data:", "blob:", ...MP_DOMINIOS],
      connectSrc: ["'self'", ...MP_DOMINIOS],
      frameSrc: ["'self'", ...MP_DOMINIOS],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      upgradeInsecureRequests: COOKIE_SECURE ? [] : null,
    },
  },
}));
// Site institucional da 8ON (pasta site/): no domínio 8ondigital.com.br ele é a página inicial;
// em qualquer endereço do painel também abre em /site/ (para ver antes de apontar o domínio).
const SITE_DIR = path.join(__dirname, "site");
const SITE_HOSTS = (process.env.SITE_HOSTS || "8ondigital.com.br,www.8ondigital.com.br").split(",").map(h => h.trim().toLowerCase()).filter(Boolean);
const siteEstatico = express.static(SITE_DIR, { extensions: ["html"], setHeaders: (res, f) => res.setHeader("Cache-Control", /.html$/.test(f) ? "no-cache" : "public, max-age=604800") });
app.use((req, res, next) => {
  const host = String(req.hostname || "").toLowerCase();
  if (!SITE_HOSTS.includes(host) || req.path.startsWith("/api/")) return next();
  if (host.startsWith("www.")) return res.redirect(301, "https://" + host.slice(4) + req.originalUrl);
  siteEstatico(req, res, next);
});
app.use("/site", siteEstatico);
app.use(express.json({ limit: "300kb" }));
app.use(session({
  name: "p3d.sid",
  secret: segredoSessao(),
  store: new SqliteStore(),
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: { httpOnly: true, sameSite: "lax", secure: COOKIE_SECURE, maxAge: 7 * 24 * 60 * 60 * 1000 },
}));

// Bloqueia requisições de alteração vindas de outros sites
app.use("/api", (req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origem = req.get("origin");
  if (origem) {
    try { if (new URL(origem).host !== req.get("host")) return res.status(403).json({ erro: "Origem não permitida." }); }
    catch { return res.status(403).json({ erro: "Origem não permitida." }); }
  }
  next();
});

// ---------- utilidades ----------
const qUsuarioPorId = db.prepare("SELECT id, usuario, nome, papel FROM usuarios WHERE id = ?");
const totalUsuarios = () => db.prepare("SELECT COUNT(*) n FROM usuarios").get().n;
const totalAdmins = () => db.prepare("SELECT COUNT(*) n FROM usuarios WHERE papel = 'admin'").get().n;

function usuarioAtual(req) {
  if (!req.session.uid) return null;
  return qUsuarioPorId.get(req.session.uid) || null;
}
function exigeLogin(req, res, next) {
  const u = usuarioAtual(req);
  if (!u) return res.status(401).json({ erro: "Faça login para continuar." });
  req.usuario = u; next();
}
function exigeEdicao(req, res, next) {
  if (req.usuario.papel === "leitura") return res.status(403).json({ erro: "Seu acesso é só de leitura." });
  next();
}
function exigeAdmin(req, res, next) {
  if (req.usuario.papel !== "admin") return res.status(403).json({ erro: "Só administradores podem fazer isso." });
  next();
}
function validaUsuario(usuario) {
  return typeof usuario === "string" && /^[a-zA-Z0-9._-]{3,40}$/.test(usuario);
}
function validaSenha(senha) {
  return typeof senha === "string" && senha.length >= 8 && senha.length <= 200;
}
const PAPEIS = ["admin", "editor", "leitura"];
// lembrar = true: sessão de 30 dias; false: some ao fechar o navegador; sem valor: o padrão de 7 dias.
function entrar(req, id, cb, lembrar) {
  req.session.regenerate(err => {
    if (err) return cb(err);
    req.session.uid = id;
    if (lembrar === true) req.session.cookie.maxAge = 30 * 24 * 60 * 60 * 1000;
    else if (lembrar === false) req.session.cookie.expires = false;
    db.prepare("UPDATE usuarios SET ultimo_login = datetime('now') WHERE id = ?").run(id);
    req.session.save(cb);
  });
}

// ---------- autenticação ----------
const limiteLogin = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false,
  message: { erro: "Muitas tentativas. Espere 15 minutos e tente de novo." },
});

app.get("/api/estado", (req, res) => {
  res.json({ temUsuarios: totalUsuarios() > 0, usuario: usuarioAtual(req) });
});

app.post("/api/primeiro-acesso", limiteLogin, (req, res) => {
  if (totalUsuarios() > 0) return res.status(409).json({ erro: "O administrador já foi criado. Faça login." });
  const { nome, usuario, senha } = req.body || {};
  if (!nome || !String(nome).trim()) return res.status(400).json({ erro: "Informe seu nome." });
  if (!validaUsuario(usuario)) return res.status(400).json({ erro: "O usuário deve ter de 3 a 40 letras, números, ponto, hífen ou sublinhado." });
  if (!validaSenha(senha)) return res.status(400).json({ erro: "A senha deve ter pelo menos 8 caracteres." });
  const r = db.prepare("INSERT INTO usuarios (usuario, nome, senha_hash, papel) VALUES (?, ?, ?, 'admin')")
    .run(usuario.trim(), String(nome).trim().slice(0, 80), bcrypt.hashSync(senha, 12));
  entrar(req, r.lastInsertRowid, err => err ? res.status(500).json({ erro: "Erro ao iniciar a sessão." }) : res.json({ usuario: qUsuarioPorId.get(r.lastInsertRowid) }));
});

// hash fixo para comparar mesmo quando o usuário não existe (evita revelar quais usuários existem pelo tempo de resposta)
const HASH_FALSO = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 12);
app.post("/api/login", limiteLogin, (req, res) => {
  const { usuario, senha } = req.body || {};
  if (typeof usuario !== "string" || typeof senha !== "string") return res.status(400).json({ erro: "Informe usuário e senha." });
  const u = db.prepare("SELECT id, senha_hash FROM usuarios WHERE usuario = ?").get(usuario.trim());
  const ok = bcrypt.compareSync(senha, u ? u.senha_hash : HASH_FALSO);
  if (!u || !ok) return res.status(401).json({ erro: "Usuário ou senha incorretos." });
  entrar(req, u.id, err => err ? res.status(500).json({ erro: "Erro ao iniciar a sessão." }) : res.json({ usuario: qUsuarioPorId.get(u.id) }), req.body.lembrar === true);
});

app.post("/api/logout", (req, res) => {
  req.session.destroy(() => { res.clearCookie("p3d.sid"); res.json({ ok: true }); });
});

app.post("/api/minha-senha", exigeLogin, (req, res) => {
  const { atual, nova } = req.body || {};
  const u = db.prepare("SELECT senha_hash FROM usuarios WHERE id = ?").get(req.usuario.id);
  if (!bcrypt.compareSync(String(atual || ""), u.senha_hash)) return res.status(400).json({ erro: "A senha atual está incorreta." });
  if (!validaSenha(nova)) return res.status(400).json({ erro: "A nova senha deve ter pelo menos 8 caracteres." });
  db.prepare("UPDATE usuarios SET senha_hash = ? WHERE id = ?").run(bcrypt.hashSync(nova, 12), req.usuario.id);
  // encerra as outras sessões deste usuário
  const minhas = db.prepare("SELECT sid, sess FROM sessoes").all();
  for (const s of minhas) { try { if (JSON.parse(s.sess).uid === req.usuario.id && s.sid !== req.sessionID) db.prepare("DELETE FROM sessoes WHERE sid = ?").run(s.sid); } catch {} }
  res.json({ ok: true });
});

// ---------- usuários (admin) ----------
function encerraSessoes(uid, menos) {
  for (const s of db.prepare("SELECT sid, sess FROM sessoes").all()) { try { if (JSON.parse(s.sess).uid === uid && s.sid !== menos) db.prepare("DELETE FROM sessoes WHERE sid = ?").run(s.sid); } catch {} }
}
app.get("/api/usuarios", exigeLogin, exigeAdmin, (req, res) => {
  res.json(db.prepare("SELECT id, usuario, nome, papel, criado_em, ultimo_login FROM usuarios ORDER BY nome COLLATE NOCASE").all());
});
app.post("/api/usuarios", exigeLogin, exigeAdmin, (req, res) => {
  const { nome, usuario, senha, papel } = req.body || {};
  if (!nome || !String(nome).trim()) return res.status(400).json({ erro: "Informe o nome." });
  if (!validaUsuario(usuario)) return res.status(400).json({ erro: "O usuário deve ter de 3 a 40 letras, números, ponto, hífen ou sublinhado." });
  if (!validaSenha(senha)) return res.status(400).json({ erro: "A senha deve ter pelo menos 8 caracteres." });
  if (!PAPEIS.includes(papel)) return res.status(400).json({ erro: "Tipo de acesso inválido." });
  try {
    const r = db.prepare("INSERT INTO usuarios (usuario, nome, senha_hash, papel) VALUES (?, ?, ?, ?)")
      .run(usuario.trim(), String(nome).trim().slice(0, 80), bcrypt.hashSync(senha, 12), papel);
    res.json(qUsuarioPorId.get(r.lastInsertRowid));
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return res.status(409).json({ erro: "Já existe alguém com esse usuário." });
    throw e;
  }
});
app.patch("/api/usuarios/:id", exigeLogin, exigeAdmin, (req, res) => {
  const id = Number(req.params.id);
  const alvo = qUsuarioPorId.get(id);
  if (!alvo) return res.status(404).json({ erro: "Usuário não encontrado." });
  const { nome, papel, senha } = req.body || {};
  if (papel !== undefined) {
    if (!PAPEIS.includes(papel)) return res.status(400).json({ erro: "Tipo de acesso inválido." });
    if (alvo.papel === "admin" && papel !== "admin" && totalAdmins() <= 1) return res.status(400).json({ erro: "Precisa existir pelo menos um administrador." });
    db.prepare("UPDATE usuarios SET papel = ? WHERE id = ?").run(papel, id);
  }
  if (nome !== undefined && String(nome).trim()) db.prepare("UPDATE usuarios SET nome = ? WHERE id = ?").run(String(nome).trim().slice(0, 80), id);
  if (senha !== undefined) {
    if (!validaSenha(senha)) return res.status(400).json({ erro: "A senha deve ter pelo menos 8 caracteres." });
    db.prepare("UPDATE usuarios SET senha_hash = ? WHERE id = ?").run(bcrypt.hashSync(senha, 12), id);
    // senha trocada pelo administrador: derruba quem estava logado com a antiga (menos esta sessão) e os avisos nos aparelhos dele
    encerraSessoes(id, req.sessionID);
    if (id !== req.usuario.id) db.prepare("DELETE FROM push_subs WHERE CAST(usuario_id AS INTEGER) = ?").run(id);
  }
  res.json(qUsuarioPorId.get(id));
});
app.delete("/api/usuarios/:id", exigeLogin, exigeAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.usuario.id) return res.status(400).json({ erro: "Você não pode excluir o seu próprio usuário." });
  const alvo = qUsuarioPorId.get(id);
  if (!alvo) return res.status(404).json({ erro: "Usuário não encontrado." });
  db.prepare("DELETE FROM usuarios WHERE id = ?").run(id);
  encerraSessoes(id);
  db.prepare("DELETE FROM push_subs WHERE CAST(usuario_id AS INTEGER) = ?").run(id);
  res.json({ ok: true });
});

// ---------- configuração ----------
app.get("/api/config", exigeLogin, (req, res) => {
  const r = db.prepare("SELECT dados FROM config WHERE id = 1").get();
  res.json(r ? JSON.parse(r.dados) : null);
});
app.put("/api/config", exigeLogin, exigeEdicao, (req, res) => {
  const c = req.body;
  if (!c || typeof c !== "object" || !Array.isArray(c.filamentos) || !Array.isArray(c.canais)) return res.status(400).json({ erro: "Configuração inválida." });
  // a chave que recebe o dinheiro só muda pelas mãos do administrador; o resto que o editor salvou vale
  if (req.usuario.papel !== "admin") {
    const loja = lojaConfig();
    c.loja = c.loja && typeof c.loja === "object" ? c.loja : {};
    for (const k of ["pixChave", "pixNome", "pixCidade"]) if (loja[k] === undefined) delete c.loja[k]; else c.loja[k] = loja[k];
  }
  db.prepare("INSERT INTO config (id, dados) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET dados = excluded.dados, atualizado_em = datetime('now')").run(JSON.stringify(c));
  res.json({ ok: true });
});

// ---------- produtos ----------
const FOTO_RE = /^[a-f0-9]{32}\.(jpg|png|webp|gif)$/;
function limpaProduto(b) {
  if (!b || typeof b !== "object") return null;
  const p = { ...b };
  delete p.id; delete p.atualizadoEm; delete p.atualizadoPor;
  p.nome = String(p.nome || "").trim().slice(0, 150);
  if (!p.nome) return null;
  p.fotoId = p.fotoId && FOTO_RE.test(p.fotoId) ? p.fotoId : "";
  p.fotosExtra = [...new Set((Array.isArray(p.fotosExtra) ? p.fotosExtra : []).filter(f => typeof f === "string" && FOTO_RE.test(f) && f !== p.fotoId))].slice(0, FOTOS_EXTRA_MAX);
  // adicionais que o cliente marca no catálogo (ex.: cadeira, caixinha), até 10
  // peso com embalagem (g) e medidas da embalagem (cm): vazio fica vazio
  // medidas da peça lidas do arquivo do Bambu Studio (mm)
  p.medidasPeca = p.medidasPeca && typeof p.medidasPeca === "object" ? Object.fromEntries(["x", "y", "z"].map(k => [k, Math.max(0, Math.min(5000, n(p.medidasPeca[k])))])) : undefined;
  if (p.medidasPeca && !(p.medidasPeca.x > 0 || p.medidasPeca.y > 0 || p.medidasPeca.z > 0)) delete p.medidasPeca;
  for (const k of ["pesoEmb", "embC", "embL", "embA"]) p[k] = p[k] === "" || p[k] == null || !Number.isFinite(Number(p[k])) ? "" : Math.max(0, Math.min(100000, Math.round(Number(p[k]))));
  p.adicionais = (Array.isArray(p.adicionais) ? p.adicionais : []).map(a => ({ nome: txt(a?.nome, 60), preco: Math.max(0, n(a?.preco)) })).filter(a => a.nome).slice(0, 10);
  // cores que o cliente escolhe no catálogo (uma por produto no carrinho), até 24
  p.cores = (Array.isArray(p.cores) ? p.cores : []).map(c => ({ nome: txt(c?.nome, 40), hex: /^#[0-9a-f]{6}$/i.test(c?.hex || "") ? c.hex.toLowerCase() : "" })).filter(c => c.nome).slice(0, 24);
  if (p.linkModelo) { try { const u = new URL(p.linkModelo); p.linkModelo = /^https?:$/.test(u.protocol) ? u.href : ""; } catch { p.linkModelo = ""; } }
  return p;
}
const FOTOS_EXTRA_MAX = 7; // + a foto principal = 8 por produto
const fotosDoProduto = d => { try { const p = typeof d === "string" ? JSON.parse(d) : d; return [p.fotoId, ...(p.fotosExtra || [])].filter(Boolean); } catch (e) { return []; } };
// apaga só se a foto não é usada em mais nada (outro produto, proposta, arte, banner, página de links…)
function apagaFotoSolta(nome) {
  if (nome && FOTO_RE.test(nome) && !fotosUsadas().has(nome)) apagaFoto(nome);
}
function apagaFoto(nome) {
  if (nome && FOTO_RE.test(nome)) fs.promises.unlink(path.join(FOTOS_DIR, nome)).catch(() => {});
}
function linhaParaProduto(r) {
  return { ...JSON.parse(r.dados), id: r.id, atualizadoEm: r.atualizado_em, atualizadoPor: r.nome_usuario || null };
}
app.get("/api/produtos", exigeLogin, (req, res) => {
  const rows = db.prepare("SELECT p.*, u.nome AS nome_usuario FROM produtos p LEFT JOIN usuarios u ON u.id = p.atualizado_por ORDER BY p.criado_em").all();
  res.json(rows.map(linhaParaProduto));
});
app.post("/api/produtos", exigeLogin, exigeEdicao, (req, res) => {
  const p = limpaProduto(req.body);
  if (!p) return res.status(400).json({ erro: "Dê um nome ao produto." });
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO produtos (id, dados, foto, atualizado_por) VALUES (?, ?, ?, ?)").run(id, JSON.stringify(p), p.fotoId || null, req.usuario.id);
  res.json({ ...p, id });
});
app.put("/api/produtos/:id", exigeLogin, exigeEdicao, (req, res) => {
  const atual = db.prepare("SELECT foto, dados FROM produtos WHERE id = ?").get(req.params.id);
  if (!atual) return res.status(404).json({ erro: "Produto não encontrado." });
  const p = limpaProduto(req.body);
  if (!p) return res.status(400).json({ erro: "Dê um nome ao produto." });
  db.prepare("UPDATE produtos SET dados = ?, foto = ?, atualizado_em = datetime('now'), atualizado_por = ? WHERE id = ?")
    .run(JSON.stringify(p), p.fotoId || null, req.usuario.id, req.params.id);
  const ficam = new Set(fotosDoProduto(p));
  for (const f of new Set([atual.foto, ...fotosDoProduto(atual.dados)])) if (f && !ficam.has(f)) apagaFotoSolta(f);
  res.json({ ...p, id: req.params.id });
});
app.delete("/api/produtos/:id", exigeLogin, exigeEdicao, (req, res) => {
  const atual = db.prepare("SELECT foto, dados FROM produtos WHERE id = ?").get(req.params.id);
  if (!atual) return res.status(404).json({ erro: "Produto não encontrado." });
  db.prepare("DELETE FROM produtos WHERE id = ?").run(req.params.id);
  for (const f of new Set([atual.foto, ...fotosDoProduto(atual.dados)])) apagaFotoSolta(f);
  res.json({ ok: true });
});

// ---------- financeiro ----------
const DATA_RE = /^\d{4}-\d{2}-\d{2}$/;
const MES_RE = /^\d{4}-\d{2}$/;
const n = v => { const x = Number(v); return Number.isFinite(x) ? Math.round(x * 100) / 100 : 0; };
// texto que começa com = + - @ vira fórmula no Excel; o apóstrofo na frente faz ele ficar como texto (telefone passa como está)
const semFormula = v => { const s = String(v ?? ""); return /^[=+\-@\t\r]/.test(s) && !/^\+?[\d ()-]+$/.test(s) ? "'" + s : s; };
const txt = (v, max = 200) => String(v ?? "").trim().slice(0, max);
function intervaloMes(mes) {
  const [a, m] = mes.split("-").map(Number);
  const fim = new Date(Date.UTC(a, m, 0)).getUTCDate();
  return [`${mes}-01`, `${mes}-${String(fim).padStart(2, "0")}`];
}
function limpaVenda(b) {
  if (!b || !DATA_RE.test(b.data)) return { erro: "Informe a data da venda." };
  const descricao = txt(b.descricao, 150);
  if (!descricao) return { erro: "Informe o produto vendido." };
  const quantidade = n(b.quantidade);
  if (quantidade <= 0) return { erro: "A quantidade precisa ser maior que zero." };
  return { v: {
    data: b.data, produto_id: b.produto_id ? txt(b.produto_id, 60) : null, descricao, quantidade,
    preco_unit: n(b.preco_unit), canal: txt(b.canal, 80), taxas: n(b.taxas), frete: n(b.frete),
    custo_unit: n(b.custo_unit), cliente: txt(b.cliente, 120), status: b.status === "pendente" ? "pendente" : "pago", obs: txt(b.obs, 500),
  } };
}
function limpaLanc(b) {
  if (!b || !DATA_RE.test(b.data)) return { erro: "Informe a data." };
  const descricao = txt(b.descricao, 150);
  if (!descricao) return { erro: "Informe a descrição." };
  const valor = n(b.valor);
  if (valor <= 0) return { erro: "O valor precisa ser maior que zero." };
  if (!["entrada", "saida"].includes(b.tipo)) return { erro: "Tipo inválido." };
  return { v: { data: b.data, tipo: b.tipo, descricao, categoria: txt(b.categoria, 60) || "Outros", valor, status: b.status === "pendente" ? "pendente" : "pago", obs: txt(b.obs, 500) } };
}
const COLS_V = ["data", "produto_id", "descricao", "quantidade", "preco_unit", "canal", "taxas", "frete", "custo_unit", "cliente", "status", "obs"];
const COLS_L = ["data", "tipo", "descricao", "categoria", "valor", "status", "obs"];

app.get("/api/financeiro", exigeLogin, (req, res) => {
  const mes = MES_RE.test(req.query.mes || "") ? req.query.mes : new Date().toISOString().slice(0, 7);
  const [de, ate] = intervaloMes(mes);
  const vendas = db.prepare("SELECT * FROM vendas WHERE data BETWEEN ? AND ? ORDER BY data DESC, criado_em DESC").all(de, ate);
  const lancamentos = db.prepare("SELECT * FROM lancamentos WHERE data BETWEEN ? AND ? ORDER BY data DESC, criado_em DESC").all(de, ate);
  // série dos últimos 12 meses (somente valores pagos)
  const [a, m] = mes.split("-").map(Number);
  const ini = new Date(Date.UTC(a, m - 12, 1)).toISOString().slice(0, 10);
  const serieV = db.prepare(`SELECT substr(data,1,7) mes, SUM(quantidade*preco_unit - taxas - frete - adiantado) liquido, SUM(quantidade*preco_unit - taxas - frete - quantidade*custo_unit) lucro, SUM(quantidade) pecas
    FROM vendas WHERE status='pago' AND data BETWEEN ? AND ? GROUP BY 1`).all(ini, ate);
  const serieL = db.prepare(`SELECT substr(data,1,7) mes, tipo, SUM(valor) total FROM lancamentos WHERE status='pago' AND data BETWEEN ? AND ? GROUP BY 1,2`).all(ini, ate);
  const serie = [];
  for (let i = 11; i >= 0; i--) {
    const k = new Date(Date.UTC(a, m - 1 - i, 1)).toISOString().slice(0, 7);
    const sv = serieV.find(x => x.mes === k) || {};
    const ent = (sv.liquido || 0) + (serieL.find(x => x.mes === k && x.tipo === "entrada")?.total || 0);
    const sai = serieL.find(x => x.mes === k && x.tipo === "saida")?.total || 0;
    serie.push({ mes: k, entradas: n(ent), saidas: n(sai), lucroVendas: n(sv.lucro || 0), pecas: sv.pecas || 0 });
  }
  const saldoAnterior = (() => {
    const v = db.prepare("SELECT COALESCE(SUM(quantidade*preco_unit - taxas - frete - adiantado),0) t FROM vendas WHERE status='pago' AND data < ?").get(de).t;
    const e = db.prepare("SELECT COALESCE(SUM(valor),0) t FROM lancamentos WHERE status='pago' AND tipo='entrada' AND data < ?").get(de).t;
    const s = db.prepare("SELECT COALESCE(SUM(valor),0) t FROM lancamentos WHERE status='pago' AND tipo='saida' AND data < ?").get(de).t;
    return n(v + e - s);
  })();
  res.json({ mes, vendas, lancamentos, serie, saldoAnterior });
});

function crud(tabela, limpa, cols) {
  app.post(`/api/${tabela}`, exigeLogin, exigeEdicao, (req, res) => {
    const { v, erro } = limpa(req.body); if (erro) return res.status(400).json({ erro });
    const id = crypto.randomUUID();
    db.prepare(`INSERT INTO ${tabela} (id, ${cols.join(",")}, criado_por) VALUES (?, ${cols.map(() => "?").join(",")}, ?)`).run(id, ...cols.map(c => v[c]), req.usuario.id);
    if (tabela === "vendas" && req.body.baixarEstoque && v.produto_id) ajustaEstoque(v.produto_id, -v.quantidade);
    res.json({ id, ...v });
  });
  app.put(`/api/${tabela}/:id`, exigeLogin, exigeEdicao, (req, res) => {
    const { v, erro } = limpa(req.body); if (erro) return res.status(400).json({ erro });
    const r = db.prepare(`UPDATE ${tabela} SET ${cols.map(c => c + " = ?").join(",")} WHERE id = ?`).run(...cols.map(c => v[c]), req.params.id);
    if (!r.changes) return res.status(404).json({ erro: "Registro não encontrado." });
    res.json({ id: req.params.id, ...v });
  });
  app.delete(`/api/${tabela}/:id`, exigeLogin, exigeEdicao, (req, res) => {
    db.prepare(`DELETE FROM ${tabela} WHERE id = ?`).run(req.params.id);
    res.json({ ok: true });
  });
}
// Compra parcelada: gera uma conta por mês (mesmo dia; em meses mais curtos, o último dia).
// O valor total é dividido em centavos e a sobra do arredondamento vai na 1ª parcela.
function somaMeses(iso, k) {
  const [a, m, d] = iso.split("-").map(Number);
  const ult = new Date(Date.UTC(a, m - 1 + k + 1, 0)).getUTCDate();
  return new Date(Date.UTC(a, m - 1 + k, Math.min(d, ult))).toISOString().slice(0, 10);
}
// gera as parcelas (centavos inteiros; a sobra do arredondamento vai na 1ª) dentro de uma transação
function criaParcelas({ data, tipo, descricao, categoria, obs, total, parcelas, pagas = 0, uid }) {
  const base = Math.floor(total / parcelas), sobra = total - base * parcelas;
  pagas = Math.max(0, Math.min(parcelas, pagas));
  const grupo = crypto.randomUUID().slice(0, 8);
  const ins = db.prepare("INSERT INTO lancamentos (id, data, tipo, descricao, categoria, valor, status, obs, criado_por) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const criadas = [];
  db.transaction(() => {
    for (let k = 0; k < parcelas; k++) {
      const valor = (base + (k === 0 ? sobra : 0)) / 100, d = somaMeses(data, k);
      const o = [`Parcela ${k + 1} de ${parcelas} · total ${(total / 100).toFixed(2).replace(".", ",")} · grupo ${grupo}`, obs].filter(Boolean).join(" · ").slice(0, 500);
      ins.run(crypto.randomUUID(), d, tipo, `${descricao} (${k + 1}/${parcelas})`.slice(0, 150), categoria, valor, k < pagas ? "pago" : "pendente", o, uid);
      criadas.push({ data: d, valor });
    }
  })();
  return criadas;
}
app.post("/api/lancamentos/parcelado", exigeLogin, exigeEdicao, (req, res) => {
  const b = req.body || {};
  const parcelas = Math.round(n(b.parcelas));
  if (!(parcelas >= 2 && parcelas <= 60)) return res.status(400).json({ erro: "Informe de 2 a 60 parcelas." });
  const { v, erro } = limpaLanc({ ...b, valor: b.valor, status: "pendente" }); if (erro) return res.status(400).json({ erro });
  const centavos = Math.round(v.valor * 100);
  const total = b.modo === "total" ? centavos : centavos * parcelas;
  const criadas = criaParcelas({ ...v, total, parcelas, pagas: Math.round(n(b.pagas)), uid: req.usuario.id });
  res.json({ parcelas: criadas, total: total / 100 });
});

crud("vendas", limpaVenda, COLS_V);
crud("lancamentos", limpaLanc, COLS_L);

app.get("/api/financeiro/csv", exigeLogin, (req, res) => {
  const mes = MES_RE.test(req.query.mes || "") ? req.query.mes : new Date().toISOString().slice(0, 7);
  const [de, ate] = intervaloMes(mes);
  const linhas = [["Data", "Tipo", "Descrição", "Categoria/Canal", "Qtd", "Valor bruto", "Taxas", "Frete", "Valor líquido", "Já recebido no sinal", "Custo", "Lucro", "Situação"]];
  for (const v of db.prepare("SELECT * FROM vendas WHERE data BETWEEN ? AND ? ORDER BY data").all(de, ate)) {
    const bruto = v.quantidade * v.preco_unit, liq = bruto - v.taxas - v.frete, custo = v.quantidade * v.custo_unit;
    linhas.push([v.data, "Venda", v.descricao, v.canal, v.quantidade, bruto, v.taxas, v.frete, liq, v.adiantado || 0, custo, liq - custo, v.status]);
  }
  for (const l of db.prepare("SELECT * FROM lancamentos WHERE data BETWEEN ? AND ? ORDER BY data").all(de, ate)) {
    const val = l.tipo === "entrada" ? l.valor : -l.valor;
    linhas.push([l.data, l.tipo === "entrada" ? "Receita" : "Despesa", l.descricao, l.categoria, "", "", "", "", val, "", "", "", l.status]);
  }
  const fmt = x => typeof x === "number" ? String(Math.round(x * 100) / 100).replace(".", ",") : `"${semFormula(x).replace(/"/g, '""')}"`;
  res.set("Content-Type", "text/csv; charset=utf-8");
  res.set("Content-Disposition", `attachment; filename="financeiro-${mes}.csv"`);
  res.send("﻿" + linhas.map(l => l.map(fmt).join(";")).join("\r\n"));
});

// ---------- fotos ----------
const TIPOS = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
const upload = multer({
  storage: multer.diskStorage({
    destination: FOTOS_DIR,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString("hex") + "." + TIPOS[file.mimetype]),
  }),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => cb(null, Boolean(TIPOS[file.mimetype])),
});
app.post("/api/fotos", exigeLogin, exigeEdicao, (req, res) => {
  upload.single("foto")(req, res, err => {
    if (err) return res.status(400).json({ erro: err.code === "LIMIT_FILE_SIZE" ? "Imagem grande demais (máximo 8 MB)." : "Não deu para receber a imagem." });
    if (!req.file) return res.status(400).json({ erro: "Envie uma imagem JPG, PNG, WEBP ou GIF." });
    res.json({ id: req.file.filename });
  });
});
app.get("/fotos/:nome", exigeLogin, (req, res) => {
  if (!FOTO_RE.test(req.params.nome)) return res.status(404).end();
  res.set("Cache-Control", "private, max-age=86400");
  res.sendFile(path.join(FOTOS_DIR, req.params.nome), err => { if (err && !res.headersSent) res.status(404).end(); });
});
app.delete("/api/fotos/:nome", exigeLogin, exigeEdicao, (req, res) => {
  apagaFotoSolta(req.params.nome);
  res.json({ ok: true });
});

// ---------- dados do link do modelo (MakerWorld / Thingiverse) ----------
// O navegador não consegue ler essas páginas (CORS), então o servidor busca.
// Só fala com hosts fixos: o id do modelo vem da URL, nunca o endereço inteiro.
const UA_MODELO = "Precificador3D/1.0 (pre-visualizacao de link)";
const HOSTS_IMAGEM = /^(makerworld\.bblmw\.com|public\.bblmw\.cn|(resize|cdn)\.thingiverse\.com)$/;
const limiteModelo = rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: "draft-7", legacyHeaders: false });
// Usa https.get e não fetch: o Cloudflare do MakerWorld bloqueia o fetch do Node (403).
function httpsGet(url, { max = 5 * 1024 * 1024, timeout = 12000 } = {}) {
  return new Promise((ok, falha) => {
    const req = https.get(url, { headers: { "User-Agent": UA_MODELO, Accept: "*/*" } }, r => {
      const partes = []; let total = 0;
      r.on("data", d => { total += d.length; if (total > max) { req.destroy(Object.assign(new Error("grande"), { grande: true })); return; } partes.push(d); });
      r.on("end", () => ok({ status: r.statusCode, headers: r.headers, corpo: Buffer.concat(partes) }));
      r.on("error", falha);
    });
    req.setTimeout(timeout, () => req.destroy(new Error("tempo")));
    req.on("error", falha);
  });
}
async function buscaModelo(url, tipo) {
  let r;
  try { r = await httpsGet(url); if (r.status >= 500 || r.status === 403 || r.status === 429) throw new Error("site " + r.status); }
  catch (e) { console.warn("modelo-info: 1ª tentativa falhou:", url, e.message); await new Promise(ok => setTimeout(ok, 800)); r = await httpsGet(url); }
  if (r.status !== 200) throw Object.assign(new Error("site " + r.status), { site: r.status });
  const texto = r.corpo.toString("utf8");
  return tipo === "json" ? JSON.parse(texto) : texto;
}
const metaTag = (html, prop) => {
  const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*>`, "i"));
  const c = m && m[0].match(/content=["']([^"']*)["']/i);
  return c ? c[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'") : "";
};
const linkImagem = u => { try { const x = new URL(u); return x.protocol === "https:" && HOSTS_IMAGEM.test(x.hostname) ? "/api/modelo-imagem?u=" + encodeURIComponent(x.href) : null; } catch { return null; } };

app.get("/api/modelo-info", exigeLogin, exigeEdicao, limiteModelo, async (req, res) => {
  let u; try { u = new URL(String(req.query.url || "").trim()); } catch { return res.status(400).json({ erro: "Link inválido." }); }
  try {
    if (/(^|\.)makerworld\.com$/.test(u.hostname)) {
      const id = (u.pathname.match(/\/models\/(\d+)/) || [])[1];
      if (!id) return res.status(400).json({ erro: "Não achei o número do modelo nesse link." });
      const d = await buscaModelo(`https://makerworld.com/api/v1/design-service/design/${id}`, "json");
      const perfil = Number((u.hash.match(/profileId-(\d+)/) || [])[1]);
      const lista = Array.isArray(d.instances) ? d.instances : [];
      const ins = lista.find(i => perfil && i.profileId === perfil) || lista.find(i => i.id === d.defaultInstanceId) || lista[0] || {};
      return res.json({
        site: "MakerWorld",
        titulo: txt(d.titleTranslated || d.title, 120),
        perfil: txt(ins.title, 120),
        segundos: Math.max(0, Math.round(Number(ins.prediction) || 0)),
        filamentos: (Array.isArray(ins.instanceFilaments) ? ins.instanceFilaments : []).slice(0, 8)
          .map(f => ({ tipo: txt(f.type, 30), cor: /^#[0-9a-f]{3,8}$/i.test(f.color) ? f.color : "", g: n(f.usedG) }))
          .filter(f => f.g > 0),
        imagem: linkImagem(d.coverUrl || ins.cover),
      });
    }
    if (/(^|\.)thingiverse\.com$/.test(u.hostname)) {
      const id = (u.pathname.match(/thing:(\d+)/) || [])[1];
      if (!id) return res.status(400).json({ erro: "Não achei o número do modelo nesse link." });
      const html = await buscaModelo(`https://www.thingiverse.com/thing:${id}`, "text");
      return res.json({ site: "Thingiverse", titulo: txt(metaTag(html, "og:title").replace(/\s+by\s+.*$/i, ""), 120), segundos: 0, filamentos: [], imagem: linkImagem(metaTag(html, "og:image")) });
    }
    res.status(422).json({ erro: "Só dá para puxar os dados de links do MakerWorld e do Thingiverse. Nos outros sites, envie a foto manualmente." });
  } catch (e) {
    if (e.site !== 404) console.warn("modelo-info:", u.href, e.message);
    res.status(502).json({ erro: e.site === 404 ? "Modelo não encontrado. Confira o link." : "O site do modelo não respondeu. Tente de novo ou envie a foto manualmente." });
  }
});

app.get("/api/modelo-imagem", exigeLogin, exigeEdicao, limiteModelo, async (req, res) => {
  let url = String(req.query.u || "");
  try {
    for (let salto = 0; ; salto++) {
      const x = new URL(url);
      if (x.protocol !== "https:" || !HOSTS_IMAGEM.test(x.hostname) || salto > 3) return res.status(400).end();
      const r = await httpsGet(x.href, { max: 20 * 1024 * 1024, timeout: 20000 });
      if (r.status >= 300 && r.status < 400 && r.headers.location) { url = new URL(r.headers.location, x).href; continue; }
      if (r.status !== 200) return res.status(502).end();
      res.set("Content-Type", "application/octet-stream");
      res.set("Cache-Control", "private, no-store");
      return res.send(r.corpo);
    }
  } catch (e) { res.status(e.grande ? 413 : 502).end(); }
});

// Todas as fotos em uso no sistema
function fotosUsadas() {
  const usadas = new Set(db.prepare("SELECT foto FROM produtos WHERE foto IS NOT NULL").all().map(r => r.foto));
  for (const r of db.prepare("SELECT dados FROM produtos WHERE dados LIKE '%fotosExtra%'").all()) for (const f of fotosDoProduto(r.dados)) usadas.add(f);
  for (const r of db.prepare("SELECT dados FROM pedidos WHERE dados LIKE '%\"proposta\"%'").all())
    for (const f of JSON.parse(r.dados).proposta?.fotos || []) usadas.add(f.id);
  for (const r of db.prepare("SELECT dados FROM pedidos WHERE dados LIKE '%\"artes\"%'").all())
    for (const a of JSON.parse(r.dados).artes || []) usadas.add(a.foto);
  for (const r of db.prepare("SELECT dados FROM pedidos WHERE dados LIKE '%\"previa\"%'").all()) { const f = JSON.parse(r.dados).previa?.foto; if (f) usadas.add(f); }
  for (const r of db.prepare("SELECT dados FROM pedidos WHERE dados LIKE '%\"fotosOrc\"%'").all())
    for (const f of JSON.parse(r.dados).fotosOrc || []) usadas.add(f.id);
  try { for (const r of db.prepare("SELECT dados FROM lk_paginas UNION ALL SELECT dados FROM lk_qr").all()) for (const m of r.dados.matchAll(/[a-f0-9]{32}\.(?:jpg|png|webp|gif)/g)) usadas.add(m[0]); } catch (e) {} // fotos das páginas de links
  const L0 = lojaConfig(); if (L0.logo) usadas.add(L0.logo);
  for (const b of bannersLoja(L0)) { usadas.add(b.foto); if (b.cel) usadas.add(b.cel); }
  return usadas;
}
// Remove fotos enviadas que nunca foram usadas (mais de 1 dia)
function limpaFotosOrfas() {
  const usadas = fotosUsadas();
  for (const f of fs.readdirSync(FOTOS_DIR)) {
    if (!FOTO_RE.test(f) || usadas.has(f)) continue;
    const st = fs.statSync(path.join(FOTOS_DIR, f));
    if (Date.now() - st.mtimeMs > 86400000) apagaFoto(f);
  }
}
limpaFotosOrfas();
setInterval(limpaFotosOrfas, 6 * 60 * 60 * 1000).unref();


// ---------- estoque de peças prontas ----------
function ajustaEstoque(produtoId, delta) {
  const r = db.prepare("SELECT dados FROM produtos WHERE id = ?").get(produtoId);
  if (!r) return null;
  const p = JSON.parse(r.dados);
  p.estoque = Math.max(0, Math.round((Number(p.estoque) || 0) + delta));
  db.prepare("UPDATE produtos SET dados = ? WHERE id = ?").run(JSON.stringify(p), produtoId);
  return p.estoque;
}
app.post("/api/produtos/:id/estoque", exigeLogin, exigeEdicao, (req, res) => {
  const delta = Number(req.body?.delta);
  if (!Number.isFinite(delta)) return res.status(400).json({ erro: "Quantidade inválida." });
  const e = ajustaEstoque(req.params.id, delta);
  if (e === null) return res.status(404).json({ erro: "Produto não encontrado." });
  res.json({ estoque: e });
});

// ---------- rolos de filamento ----------
function limpaRolo(b) {
  if (!b || !txt(b.filamento_id, 60)) return { erro: "Escolha o tipo de filamento." };
  const cor = txt(b.cor, 60); if (!cor) return { erro: "Informe a cor do rolo." };
  const peso = n(b.peso) || 1000;
  const restante = b.restante === undefined || b.restante === "" ? peso : Math.max(0, n(b.restante));
  return { v: { filamento_id: txt(b.filamento_id, 60), cor, peso, restante, preco: n(b.preco), data_compra: DATA_RE.test(b.data_compra || "") ? b.data_compra : null, ativo: b.ativo === false || b.ativo === 0 ? 0 : 1 } };
}
const COLS_R = ["filamento_id", "cor", "peso", "restante", "preco", "data_compra", "ativo"];
// embalagem do produto: a cadastrada ou, se vazia, a peça + 2 cm por lado (mínimo Correios 16 × 11 × 2)
function embalagemProduto(p) {
  if (n(p.embC) > 0 && n(p.embL) > 0 && n(p.embA) > 0) return { c: n(p.embC), l: n(p.embL), a: n(p.embA) };
  const m = p.medidasPeca; if (!(m?.x > 0)) return { c: n(p.embC) || 0, l: n(p.embL) || 0, a: n(p.embA) || 0 };
  const d = [m.x, m.y, m.z].map(v => Math.ceil(n(v) / 10 + 2)).sort((a, b) => b - a);
  return { c: Math.max(16, d[0]), l: Math.max(11, d[1]), a: Math.max(2, d[2]) };
}
// ---------- exportar para Shopee / Mercado Livre: preenche o modelo que o vendedor baixou no marketplace ----------
const uploadPlanilha = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }).single("arquivo");
const recebePlanilha = (req, res, fn) => uploadPlanilha(req, res, err => {
  if (err) return res.status(400).json({ erro: err.code === "LIMIT_FILE_SIZE" ? "Planilha grande demais (máximo 10 MB)." : "Não deu para receber a planilha." });
  if (!req.file) return res.status(400).json({ erro: "Escolha a planilha .xlsx baixada no marketplace." });
  try { fn(); } catch (e) { res.status(400).json({ erro: e.message || "Não deu para ler a planilha." }); }
});
app.post("/api/exportar/inspeciona", exigeLogin, (req, res) => recebePlanilha(req, res, () => res.json(planilhas.inspeciona(req.file.buffer))));
app.post("/api/exportar/gera", exigeLogin, (req, res) => recebePlanilha(req, res, () => {
  let op = {}; try { op = JSON.parse(req.body.opcoes || "{}"); } catch (e) {}
  const pct = Math.max(-50, Math.min(300, Number(op.pct) || 0)), L = lojaConfig(), prazo = Number(L.prazoDias) || 5, origem = origemUrl(req);
  const pub = new Map(produtosPublicos().map(x => [x.id, x])), lista = [];
  for (const it of Array.isArray(op.itens) ? op.itens.slice(0, 500) : []) {
    const x = pub.get(String(it.id || "")); if (!x) continue;
    const p = x.p, gramas = (p.filamentos || []).reduce((s, f) => s + n(f.gramas), 0) / Math.max(1, Number(p.unidades) || 1);
    const pesoG = n(p.pesoEmb) > 0 ? n(p.pesoEmb) : gramas > 0 ? Math.round(gramas + 40) : 0;
    const ads = (p.adicionais || []).length ? "Adicionais disponíveis: " + p.adicionais.map(a => a.nome + (n(a.preco) > 0 ? " (+" + brlS(a.preco) + ")" : "")).join(", ") + ".\n\n" : "";
    lista.push({ aba: txt(it.aba, 100), titulo: txt(p.nome, 120), sku: "8ON-" + x.id.slice(0, 8),
      descricao: `${p.nome}.\n\n${p.descricaoCatalogo ? txt(p.descricaoCatalogo, 2000) + "\n\n" : ""}${ads}Peça feita em impressão 3D, sob encomenda. Produção em até ${prazo} dias úteis.\nCores e medidas: consulte nas fotos ou pergunte antes de comprar.`,
      preco: n(n(p.precoCatalogo) * (1 + pct / 100)), estoque: Math.max(1, Number(p.estoque) || 10),
      fotos: [x.foto, ...(p.fotosExtra || [])].filter(f => f && FOTO_RE.test(f)).slice(0, 9).map(f => origem + "/fotos-publicas/" + f),
      pesoKg: pesoG ? Math.round(pesoG) / 1000 : 0,
      peca: p.medidasPeca?.x > 0 ? ["x", "y", "z"].map(k => Math.round(n(p.medidasPeca[k])) / 10) : null, ...embalagemProduto(p), marca: txt(L.nome, 60) || "8ON", prazo });
  }
  if (!lista.length) return res.status(400).json({ erro: "Escolha pelo menos um produto do catálogo." });
  const nome = String(req.file.originalname || "planilha.xlsx").replace(/\.xlsx$/i, "").replace(/[^\w.-]+/g, "_").slice(0, 80) + "-preenchido.xlsx";
  res.set({ "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${nome}"`, "X-Produtos": String(lista.length) });
  res.send(planilhas.preenche(req.file.buffer, lista));
}));
// ---------- aviso de filamento acabando ----------
// Depois de mexer em pedidos ou rolos, confere o estoque de cada filamento: avisa no celular quando os rolos ativos
// ficam abaixo de 150 g, ou quando os pedidos aprovados ainda não impressos precisam de mais do que tem.
// Só avisa quando a situação muda (o estado fica em data/avisos-filamento.json).
const FIL_LIMITE = 150, FIL_ARQ = path.join(DATA_DIR, "avisos-filamento.json");
function situacaoFilamentos() {
  const nomes = new Map((configCompleta().filamentos || []).map(f => [f.id, f.nome]));
  const tem = new Map(), precisa = new Map();
  for (const r of db.prepare("SELECT filamento_id, restante FROM rolos WHERE ativo = 1").all()) tem.set(r.filamento_id, (tem.get(r.filamento_id) || 0) + r.restante);
  for (const r of db.prepare("SELECT dados FROM pedidos WHERE status IN ('aprovado','imprimindo') AND COALESCE(filamento_baixado, 0) = 0").all()) {
    const p = JSON.parse(r.dados);
    for (const it of p.itens || []) { if (it.doEstoque) continue; for (const f of it.fil || []) precisa.set(f.filId, (precisa.get(f.filId) || 0) + n(f.g) * n(it.quantidade)); }
  }
  return [...new Set([...tem.keys(), ...precisa.keys()])].filter(id => nomes.has(id))
    .map(id => ({ id, nome: nomes.get(id), tem: Math.round(tem.get(id) || 0), precisa: Math.round(precisa.get(id) || 0) }));
}
function checaFilamentos() {
  try {
    let ja = {}; try { ja = JSON.parse(fs.readFileSync(FIL_ARQ, "utf8")); } catch (e) {}
    const agora = {};
    for (const s of situacaoFilamentos()) {
      const estado = s.precisa > s.tem ? "falta" : s.tem < FIL_LIMITE && tem_rolo(s.id) ? "baixo" : "";
      if (!estado) continue;
      agora[s.id] = estado;
      if (ja[s.id] !== estado) notifica(estado === "falta"
        ? { titulo: `🧵 Falta ${s.nome} para os pedidos`, corpo: `Os pedidos aprovados precisam de ${s.precisa} g e os rolos ativos têm ${s.tem} g.`, url: "/admin", tag: "fil-" + s.id }
        : { titulo: `🧵 ${s.nome} acabando`, corpo: `Restam ${s.tem} g nos rolos ativos. Hora de comprar mais.`, url: "/admin", tag: "fil-" + s.id });
    }
    if (JSON.stringify(agora) !== JSON.stringify(ja)) fs.writeFileSync(FIL_ARQ, JSON.stringify(agora));
  } catch (e) { console.error("[filamento]", e.message); }
}
const tem_rolo = id => !!db.prepare("SELECT 1 FROM rolos WHERE ativo = 1 AND filamento_id = ?").get(id);
app.use(["/api/rolos", "/api/pedidos", "/api/publico/pedido"], (req, res, next) => {
  if (req.method !== "GET") res.on("finish", () => { if (res.statusCode < 400) setTimeout(checaFilamentos, 100); });
  next();
});
app.get("/api/filamentos/situacao", exigeLogin, (req, res) => res.json(situacaoFilamentos()));
app.get("/api/rolos", exigeLogin, (req, res) => {
  res.json(db.prepare("SELECT * FROM rolos ORDER BY ativo DESC, data_compra, criado_em").all());
});
app.post("/api/rolos", exigeLogin, exigeEdicao, (req, res) => {
  const { v, erro } = limpaRolo(req.body); if (erro) return res.status(400).json({ erro });
  const id = crypto.randomUUID();
  db.transaction(() => {
    db.prepare(`INSERT INTO rolos (id, ${COLS_R.join(",")}) VALUES (?, ${COLS_R.map(() => "?").join(",")})`).run(id, ...COLS_R.map(c => v[c]));
    if (req.body.lancarDespesa && v.preco > 0) {
      db.prepare("INSERT INTO lancamentos (id, data, tipo, descricao, categoria, valor, status, criado_por) VALUES (?, ?, 'saida', ?, 'Filamento', ?, 'pago', ?)")
        .run(crypto.randomUUID(), v.data_compra || new Date().toISOString().slice(0, 10), `Rolo ${txt(req.body.nomeFilamento, 60)} ${v.cor}`.trim(), v.preco, req.usuario.id);
    }
  })();
  res.json({ id, ...v });
});
app.put("/api/rolos/:id", exigeLogin, exigeEdicao, (req, res) => {
  const { v, erro } = limpaRolo(req.body); if (erro) return res.status(400).json({ erro });
  const r = db.prepare(`UPDATE rolos SET ${COLS_R.map(c => c + " = ?").join(",")} WHERE id = ?`).run(...COLS_R.map(c => v[c]), req.params.id);
  if (!r.changes) return res.status(404).json({ erro: "Rolo não encontrado." });
  res.json({ id: req.params.id, ...v });
});
app.post("/api/rolos/:id/uso", exigeLogin, exigeEdicao, (req, res) => {
  const g = n(req.body?.gramas);
  const r = db.prepare("SELECT restante FROM rolos WHERE id = ?").get(req.params.id);
  if (!r) return res.status(404).json({ erro: "Rolo não encontrado." });
  const restante = Math.max(0, n(r.restante - g));
  db.prepare("UPDATE rolos SET restante = ? WHERE id = ?").run(restante, req.params.id);
  res.json({ restante });
});
app.delete("/api/rolos/:id", exigeLogin, exigeEdicao, (req, res) => {
  db.prepare("DELETE FROM rolos WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});
// desconta gramas dos rolos ativos daquele tipo, do mais antigo para o mais novo
function baixaFilamento(filamentoId, gramas) {
  let falta = gramas;
  const rolos = db.prepare("SELECT id, restante FROM rolos WHERE ativo = 1 AND filamento_id = ? AND restante > 0 ORDER BY data_compra, criado_em").all(filamentoId);
  for (const r of rolos) {
    if (falta <= 0) break;
    const usa = Math.min(r.restante, falta);
    db.prepare("UPDATE rolos SET restante = ? WHERE id = ?").run(n(r.restante - usa), r.id);
    falta -= usa;
  }
  return falta; // gramas que não havia em estoque
}

// ---------- pedidos ----------
const STATUS_PEDIDO = ["orcamento", "aprovado", "imprimindo", "pronto", "entregue", "cancelado"];
function limpaPedido(b) {
  if (!b) return { erro: "Pedido inválido." };
  const cliente = txt(b.cliente, 120); if (!cliente) return { erro: "Informe o nome do cliente." };
  const itens = (Array.isArray(b.itens) ? b.itens : []).slice(0, 50).map(i => ({
    produto_id: i.produto_id ? txt(i.produto_id, 60) : null,
    descricao: txt(i.descricao, 150),
    quantidade: Math.max(0, n(i.quantidade)),
    preco_unit: n(i.preco_unit),
    custo_unit: n(i.custo_unit),
    horas_unit: n(i.horas_unit),
    personalizacao: txt(i.personalizacao, 300),
    doEstoque: !!i.doEstoque,
    fil: (Array.isArray(i.fil) ? i.fil : []).slice(0, 8).map(f => ({ filId: txt(f.filId, 60), g: n(f.g) })),
    ...(i.recalc ? { recalc: true } : {}),
    ...(Array.isArray(i.ads) && i.ads.length ? { ads: i.ads.slice(0, 10).map(a => ({ nome: txt(a?.nome, 60), preco: n(a?.preco) })).filter(a => a.nome) } : {}),
    ...(i.kit_id ? { kit_id: txt(i.kit_id, 60) } : {}),
    ...(Array.isArray(i.componentes) && i.componentes.length ? { componentes: i.componentes.slice(0, 20).map(c => ({ produto_id: txt(c.produto_id, 60), q: Math.max(0, n(c.q)) })) } : {}),
  })).filter(i => i.descricao && i.quantidade > 0);
  if (!itens.length) return { erro: "Adicione pelo menos um item com quantidade." };
  const data = DATA_RE.test(b.data || "") ? b.data : new Date().toISOString().slice(0, 10);
  return { v: {
    cliente, whatsapp: txt(b.whatsapp, 30).replace(/[^\d+]/g, ""), canal: txt(b.canal, 80), data,
    prazo: DATA_RE.test(b.prazo || "") ? b.prazo : null, itens,
    desconto: n(b.desconto), freteCliente: n(b.freteCliente), freteVoce: n(b.freteVoce), taxas: n(b.taxas), sinal: n(b.sinal),
    obs: txt(b.obs, 1000), ...(b.origem === "catalogo" ? { origem: "catalogo" } : {}), ...(b.cupom ? { cupom: txt(b.cupom, 30).toUpperCase() } : {}),
    ...(b.rastreio ? { rastreio: txt(b.rastreio, 40).toUpperCase().replace(/[^A-Z0-9-]/g, "") } : {}),
    ...(b.impressora ? { impressora: txt(b.impressora, 60) } : {}),
    ...(b.entrada !== "" && b.entrada != null && Number.isFinite(Number(b.entrada)) ? { entrada: Math.max(0, n(b.entrada)) } : {}),
    ...(b.semArte ? { semArte: true } : {}), ...(b.comArte ? { comArte: true } : {}),
    ...(Array.isArray(b.fotosOrc) && b.fotosOrc.length ? { fotosOrc: b.fotosOrc.slice(0, 8).filter(f => FOTO_RE.test(f?.id || "")).map(f => ({ id: f.id })) } : {}), // fotos do orçamento (até 8)
  } };
}
// ---------- etapas do pedido ----------
// 1 orçamento → 2 pagamento da entrada → 3 arte aprovada → 4 produção → 5 pronto → entregue.
// Não dá para pular: sem entrada confirmada e arte aprovada o pedido não vai para a produção.
// Pronta entrega (só itens do estoque) e pedidos marcados "sem arte" pulam a etapa da arte.
function totalPedido(p) { return n(p.itens.reduce((s, i) => s + i.quantidade * i.preco_unit, 0) - (p.desconto || 0) + (p.freteCliente || 0)); }
// Arte: automática quando há item personalizado; o pedido pode ligar (comArte) ou desligar (semArte).
function precisaArte(p) {
  if (p.semArte) return false;
  if (p.comArte) return true;
  return p.itens.some(i => !i.doEstoque && String(i.personalizacao || "").trim());
}
function etapaDe(status, p) {
  if (status === "cancelado") return p.resposta?.acao === "recusado" ? "recusado" : "cancelado";
  if (["orcamento", "pronto", "entregue"].includes(status)) return status;
  // pronta entrega e pedidos de antes do passo a passo (sem p.fluxo) não exigem entrada nem arte
  const estoque = !p.fluxo || (p.itens.length > 0 && p.itens.every(i => i.doEstoque));
  if (!estoque && n(p.sinal) + 0.004 < entradaDe(p, totalPedido(p), lojaConfig())) return "pagamento";
  if (!estoque && precisaArte(p) && (p.artes || []).at(-1)?.status !== "aprovada") return "arte";
  return "producao";
}
const FALTA_ETAPA = { pagamento: "Falta confirmar o pagamento da entrada.", arte: "Falta o cliente aprovar a arte.", orcamento: "O cliente ainda não aprovou o orçamento." };

// ---------- sinal do pedido entra no caixa no dia em que foi recebido ----------
// Cada aumento do sinal vira uma receita "Sinal do pedido #N" com a data de hoje; se o sinal diminuir,
// tira das receitas mais novas. Na entrega, a venda guarda esse valor em "adiantado".
const hojeBR = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const sinalLancado = pedidoId => db.prepare("SELECT COALESCE(SUM(valor),0) t FROM lancamentos WHERE pedido_id = ? AND tipo = 'entrada'").get(pedidoId).t;
function sincronizaSinal(pedidoId, uid) {
  const r = db.prepare("SELECT numero, dados, status FROM pedidos WHERE id = ?").get(pedidoId); if (!r || r.status === "entregue") return;
  const p = JSON.parse(r.dados), alvo = n(p.sinal), atual = n(sinalLancado(pedidoId));
  if (alvo > atual + 0.004) {
    db.prepare("INSERT INTO lancamentos (id, data, tipo, descricao, categoria, valor, status, obs, criado_por, pedido_id) VALUES (?, ?, 'entrada', ?, 'Sinal de pedido', ?, 'pago', ?, ?, ?)")
      .run(crypto.randomUUID(), hojeBR(), `Sinal do pedido #${r.numero} · ${p.cliente}`.slice(0, 150), n(alvo - atual), "Lançado pelo pedido; o restante entra na entrega", uid, pedidoId);
  } else if (alvo < atual - 0.004) {
    let tirar = n(atual - alvo);
    for (const l of db.prepare("SELECT id, valor FROM lancamentos WHERE pedido_id = ? AND tipo = 'entrada' ORDER BY data DESC, criado_em DESC").all(pedidoId)) {
      if (tirar <= 0.004) break;
      if (l.valor <= tirar + 0.004) { db.prepare("DELETE FROM lancamentos WHERE id = ?").run(l.id); tirar = n(tirar - l.valor); }
      else { db.prepare("UPDATE lancamentos SET valor = ? WHERE id = ?").run(n(l.valor - tirar), l.id); tirar = 0; }
    }
  }
}
// quanto falta receber de um pedido já entregue (vendas dele ainda pendentes)
const emAbertoDe = r => r.status !== "entregue" ? 0 : n(Math.max(0, db.prepare("SELECT COALESCE(SUM(quantidade*preco_unit - adiantado),0) t FROM vendas WHERE pedido_id = ? AND status = 'pendente'").get(r.id).t));
function linhaPedido(r) { const d = JSON.parse(r.dados); return { ...d, emAberto: emAbertoDe(r), etapa: etapaDe(r.status, d), precisaArte: precisaArte(d), id: r.id, numero: r.numero, status: r.status, prazo: r.prazo, token: r.token || null, curto: r.token ? codigoCurto(r.token) : null, criadoEm: r.criado_em, atualizadoEm: r.atualizado_em }; }
app.get("/api/pedidos", exigeLogin, (req, res) => {
  res.json(db.prepare("SELECT * FROM pedidos ORDER BY numero DESC LIMIT 1000").all().map(linhaPedido));
});
app.post("/api/pedidos", exigeLogin, exigeEdicao, (req, res) => {
  const { v, erro } = limpaPedido(req.body); if (erro) return res.status(400).json({ erro });
  v.fluxo = 2; // passo a passo: orçamento → entrada → arte → produção
  const status = STATUS_PEDIDO.includes(req.body.status) && !["entregue", "pronto"].includes(req.body.status) ? req.body.status : "orcamento";
  const id = crypto.randomUUID();
  const numero = (db.prepare("SELECT COALESCE(MAX(numero),0) m FROM pedidos").get().m) + 1;
  db.transaction(() => {
    db.prepare("INSERT INTO pedidos (id, numero, dados, status, prazo, criado_por) VALUES (?, ?, ?, ?, ?, ?)").run(id, numero, JSON.stringify(v), status, v.prazo, req.usuario.id);
    sincronizaSinal(id, req.usuario.id);
  })();
  res.json(linhaPedido(db.prepare("SELECT * FROM pedidos WHERE id = ?").get(id)));
});
app.put("/api/pedidos/:id", exigeLogin, exigeEdicao, (req, res) => {
  const atual = db.prepare("SELECT status, dados FROM pedidos WHERE id = ?").get(req.params.id);
  if (!atual) return res.status(404).json({ erro: "Pedido não encontrado." });
  if (atual.status === "entregue") return res.status(400).json({ erro: "Pedido entregue não pode ser alterado. Volte o status antes." });
  const { v, erro } = limpaPedido(req.body); if (erro) return res.status(400).json({ erro });
  const ant = JSON.parse(atual.dados); if (ant.proposta) v.proposta = ant.proposta; // a proposta tem rota própria
  if (ant.resposta) v.resposta = ant.resposta; // aprovação/recusa feita pelo cliente no link
  if (ant.artes) v.artes = ant.artes; // versões da arte enviadas para aprovação
  if (ant.pagInformado) v.pagInformado = ant.pagInformado; // cliente avisou que pagou a entrada
  if (ant.pagarTudo) v.pagarTudo = true; // cliente escolheu pagar 100% ao aprovar
  for (const k of ["mp", "mpPagos", "mpPagamentos", "mpAbertos", "avisosPag", "entrega", "lembretesPix", "previa", "avaliacao", "cartaoAnalise"]) if (ant[k]) v[k] = ant[k]; // cobrança, pagamentos e avisos do Mercado Pago
  if (ant.fluxo) v.fluxo = ant.fluxo;
  // O painel manda o sinal e as taxas de quando o pedido foi aberto: só a diferença digitada é aplicada sobre o valor
  // de agora. Assim um pagamento que caiu com o formulário aberto não é apagado ao salvar.
  for (const [k, base] of [["sinal", req.body.sinalBase], ["taxas", req.body.taxasBase]]) {
    if (base != null && base !== "" && Number.isFinite(Number(base))) v[k] = n(Math.max(0, n(ant[k]) + n(v[k]) - n(base)));
    else { // painel antigo ainda aberto: nunca fica abaixo do que o Mercado Pago confirmou
      const mp = (ant.mpPagamentos || []).filter(x => !x.estornado).reduce((s, x) => s + n(k === "sinal" ? x.somado ?? x.valor : x.taxa), 0);
      v[k] = n(Math.max(v[k], mp));
    }
  }
  db.transaction(() => {
    db.prepare("UPDATE pedidos SET dados = ?, prazo = ?, atualizado_em = datetime('now') WHERE id = ?").run(JSON.stringify(v), v.prazo, req.params.id);
    sincronizaSinal(req.params.id, req.usuario.id);
  })();
  res.json(linhaPedido(db.prepare("SELECT * FROM pedidos WHERE id = ?").get(req.params.id)));
});
app.post("/api/pedidos/:id/status", exigeLogin, exigeEdicao, (req, res) => {
  const novo = req.body?.status;
  if (!STATUS_PEDIDO.includes(novo)) return res.status(400).json({ erro: "Status inválido." });
  const r = db.prepare("SELECT * FROM pedidos WHERE id = ?").get(req.params.id);
  if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  const p = JSON.parse(r.dados);
  const et = etapaDe(r.status, p);
  if (["imprimindo", "pronto", "entregue"].includes(novo) && ["pagamento", "arte"].includes(et))
    return res.status(409).json({ erro: FALTA_ETAPA[et] + " Depois disso o pedido segue para a produção." });
  const avisos = []; let fechar = [];
  db.transaction(() => {
    const ordem = s => STATUS_PEDIDO.indexOf(s);
    // chegou em "pronto" (ou além): baixa filamento das peças impressas, uma vez só
    if (novo !== "cancelado" && ordem(novo) >= ordem("pronto") && !r.filamento_baixado) {
      for (const it of p.itens) {
        if (it.doEstoque) continue;
        for (const f of it.fil || []) {
          const falta = baixaFilamento(f.filId, f.g * it.quantidade);
          if (falta > 1) avisos.push(`Faltaram ${Math.round(falta)} g de filamento cadastrado para "${it.descricao}". Confira os rolos em Estoque.`);
        }
      }
      db.prepare("UPDATE pedidos SET filamento_baixado = 1 WHERE id = ?").run(r.id);
    }
    if (novo === "entregue" && r.status !== "entregue") {
      // gera as vendas no financeiro
      const hoje = new Date().toISOString().slice(0, 10);
      const bruto = p.itens.reduce((s, i) => s + i.quantidade * i.preco_unit, 0) || 1;
      const desconto = p.desconto || 0;
      // o que já entrou no caixa como sinal fica marcado na venda para não contar duas vezes
      // falta receber e a loja não disse que recebeu na entrega: a venda fica pendente e aparece em Pagamentos pendentes
      const falta = n(Math.max(0, totalPedido(p) - n(p.sinal))), emAberto = falta > 0.004 && req.body.recebido !== true;
      if (emAberto) avisos.push(`Faltam ${brlS(falta)}: a venda ficou em Pagamentos pendentes, na tela Hoje.`);
      const sinalPago = sinalLancado(r.id); let sinalResto = sinalPago;
      p.itens.forEach((it, idx) => {
        const adiant = idx === p.itens.length - 1 ? n(sinalResto) : n(sinalPago * (it.quantidade * it.preco_unit) / bruto); sinalResto -= adiant;
        const parte = (it.quantidade * it.preco_unit) / bruto;
        const precoLiq = it.quantidade > 0 ? (it.quantidade * it.preco_unit - desconto * parte) / it.quantidade : 0;
        const extraFrete = idx === 0 ? (p.freteCliente || 0) : 0; // frete cobrado do cliente entra na 1ª linha
        db.prepare(`INSERT INTO vendas (id, data, produto_id, descricao, quantidade, preco_unit, canal, taxas, frete, custo_unit, cliente, status, obs, criado_por, pedido_id, adiantado)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
          crypto.randomUUID(), hoje, it.produto_id, it.descricao, it.quantidade, n(precoLiq + extraFrete / it.quantidade), p.canal,
          n((p.taxas || 0) * parte), idx === 0 ? n(p.freteVoce || 0) : 0, it.custo_unit, p.cliente, emAberto ? "pendente" : "pago",
          `Pedido #${r.numero}${adiant > 0 ? ` · ${brlS(adiant)} recebido antes como sinal` : ""}`, req.usuario.id, r.id, adiant);
      });
      if (!r.estoque_baixado) {
        for (const it of p.itens) if (it.doEstoque && it.produto_id) ajustaEstoque(it.produto_id, -it.quantidade);
        db.prepare("UPDATE pedidos SET estoque_baixado = 1 WHERE id = ?").run(r.id);
      }
    }
    // chegou em "pronto": encerra a impressão em andamento ou registra as horas previstas na impressora
    if (["pronto", "entregue"].includes(novo) && ["aprovado", "imprimindo"].includes(r.status)) registraImpressaoDoPedido(r, p, req.usuario.id, txt(req.body.impressora, 60));
    if (r.status === "entregue" && novo !== "entregue") {
      db.prepare("DELETE FROM vendas WHERE pedido_id = ?").run(r.id);
      avisos.push("As vendas deste pedido foram retiradas do financeiro.");
    }
    db.prepare("UPDATE pedidos SET status = ?, atualizado_em = datetime('now') WHERE id = ?").run(novo, r.id);
    if (novo === "cancelado") { fechar = mpAbertasDe(p); if (p.mp?.status === "pending") p.mp.status = "cancelled"; p.mpAbertos = []; delete p.cartaoAnalise; salvaDados(r.id, p); }
  })();
  mpCancela(fechar); // o Pix que o cliente copiou deixa de valer
  res.json({ pedido: linhaPedido(db.prepare("SELECT * FROM pedidos WHERE id = ?").get(r.id)), avisos });
});
app.delete("/api/pedidos/:id", exigeLogin, exigeEdicao, (req, res) => {
  const r = db.prepare("SELECT status, dados FROM pedidos WHERE id = ?").get(req.params.id);
  if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  const fechar = mpAbertasDe(JSON.parse(r.dados));
  // pedido apagado (inclusive entregue): saem junto as vendas e o sinal dele no Financeiro
  db.transaction(() => {
    db.prepare("DELETE FROM pedidos WHERE id = ?").run(req.params.id);
    db.prepare("UPDATE impressoes SET pedido_id = NULL WHERE pedido_id = ?").run(req.params.id);
    db.prepare("DELETE FROM lancamentos WHERE pedido_id = ?").run(req.params.id);
    db.prepare("DELETE FROM vendas WHERE pedido_id = ?").run(req.params.id);
  })();
  mpCancela(fechar);
  res.json({ ok: true });
});
app.post("/api/pedidos/:id/confirmar-entrada", exigeLogin, exigeEdicao, (req, res) => {
  const r = db.prepare("SELECT * FROM pedidos WHERE id = ?").get(req.params.id);
  if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  if (!["aprovado", "imprimindo"].includes(r.status)) return res.status(400).json({ erro: "O pedido precisa estar aprovado." });
  const p = JSON.parse(r.dados), entrada = entradaDe(p, totalPedido(p), lojaConfig());
  const valor = req.body?.valor != null && n(req.body.valor) > 0 ? n(req.body.valor) : entrada;
  p.sinal = n(Math.max(n(p.sinal), valor)); delete p.pagInformado;
  db.transaction(() => { db.prepare("UPDATE pedidos SET dados = ?, atualizado_em = datetime('now') WHERE id = ?").run(JSON.stringify(p), r.id); sincronizaSinal(r.id, req.usuario.id); })();
  res.json(linhaPedido(db.prepare("SELECT * FROM pedidos WHERE id = ?").get(r.id)));
});
app.post("/api/pedidos/:id/impressora", exigeLogin, exigeEdicao, (req, res) => {
  const r = db.prepare("SELECT * FROM pedidos WHERE id = ?").get(req.params.id);
  if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  const imp = txt(req.body?.impressora, 60);
  if (imp && !impressoraExiste(imp)) return res.status(400).json({ erro: "Impressora não encontrada." });
  const p = JSON.parse(r.dados);
  if (imp) p.impressora = imp; else delete p.impressora;
  db.prepare("UPDATE pedidos SET dados = ?, atualizado_em = datetime('now') WHERE id = ?").run(JSON.stringify(p), r.id);
  res.json(linhaPedido(db.prepare("SELECT * FROM pedidos WHERE id = ?").get(r.id)));
});

// ---------- proposta comercial (PDF) ----------
// Os textos da proposta ficam em pedido.proposta; a página abaixo monta as folhas A4 para salvar em PDF.
function limpaProposta(b) {
  b = b || {};
  const lista = (x, max, f) => (Array.isArray(x) ? x : []).slice(0, max).map(f).filter(Boolean);
  return {
    titulo: txt(b.titulo, 120), produtoTitulo: txt(b.produtoTitulo, 80), texto: txt(b.texto, 1200),
    fotos: lista(b.fotos, 8, f => FOTO_RE.test(f?.id || "") ? { id: f.id, legenda: txt(f.legenda, 80) } : null),
    destaques: lista(b.destaques, 6, d => (txt(d?.t, 60) || txt(d?.d, 200)) ? { t: txt(d.t, 60), d: txt(d.d, 200) } : null),
    specs: lista(b.specs, 10, d => (txt(d?.k, 60) || txt(d?.v, 160)) ? { k: txt(d.k, 60), v: txt(d.v, 160) } : null),
    faixas: lista(b.faixas, 8, f => n(f?.preco) > 0 ? { rotulo: txt(f.rotulo, 80), q: Math.max(1, Math.round(n(f.q))), preco: n(f.preco), prazo: txt(f.prazo, 40) } : null),
    destaqueFaixa: Math.round(Number.isFinite(Number(b.destaqueFaixa)) ? Number(b.destaqueFaixa) : -1), somar: !!b.somar,
    notaPreco: txt(b.notaPreco, 300), arteValor: n(b.arteValor), arteNota: txt(b.arteNota, 200),
    condicoes: lista(b.condicoes, 8, d => txt(d?.v, 300) ? { k: txt(d.k, 40), v: txt(d.v, 300) } : null),
    validade: DATA_RE.test(b.validade || "") ? b.validade : null,
    passos: lista(b.passos, 6, x => txt(x, 160) || null),
  };
}
app.put("/api/pedidos/:id/proposta", exigeLogin, exigeEdicao, (req, res) => {
  const r = db.prepare("SELECT dados FROM pedidos WHERE id = ?").get(req.params.id);
  if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  const p = JSON.parse(r.dados); p.proposta = limpaProposta(req.body);
  db.prepare("UPDATE pedidos SET dados = ?, atualizado_em = datetime('now') WHERE id = ?").run(JSON.stringify(p), req.params.id);
  res.json(linhaPedido(db.prepare("SELECT * FROM pedidos WHERE id = ?").get(req.params.id)));
});
app.get("/imprimir/proposta/:id", exigeLogin, (req, res) => {
  const r = db.prepare("SELECT * FROM pedidos WHERE id = ?").get(req.params.id);
  if (!r) return res.status(404).send("Pedido não encontrado.");
  const p = JSON.parse(r.dados), L = lojaConfig(), pr = p.proposta;
  if (!pr) return res.status(404).send("Este pedido ainda não tem proposta. Abra o pedido e clique em Proposta em PDF.");
  const e = escH, loja = L.nome || "Sua loja";
  const dataLonga = iso => new Date(iso + "T12:00:00").toLocaleDateString("pt-BR", { day: "numeric", month: "long", year: "numeric" });
  const zap = txt(L.whatsapp, 30), site = txt(L.site, 80).replace(/^https?:\/\//, "").replace(/\/$/, "");
  const contato = [site, zap].filter(Boolean).map(e).join(" · ");
  const logo = L.logo && FOTO_RE.test(L.logo) ? `<img class="logo" src="/fotos/${L.logo}" alt="${e(loja)}">` : `<div class="logotxt">${e(loja)}</div>`;
  // título com a primeira palavra sublinhada, no estilo das propostas da loja
  const tit = (t, cls = "") => { const [a, ...b] = String(t || "").split(" "); return `<h1 class="${cls}"><u>${e(a)}</u> ${e(b.join(" "))}</h1>`; };
  const rodape = k => `<div class="pe"><span>${e(loja)} · Proposta comercial · ${e(p.cliente)}</span><span>${k}</span></div>`;
  const fotoTag = f => `<figure><div class="ph"><img src="/fotos/${f.id}" alt=""></div>${f.legenda ? `<figcaption>${e(f.legenda)}</figcaption>` : ""}</figure>`;
  let pag = 1; const pags = [];
  // capa
  pags.push(`<section class="pg dark capa">${logo}<div class="k">Proposta comercial</div>${tit(pr.titulo || "Proposta")}
    <p class="para">Para ${e(p.cliente)} · ${dataLonga(p.data || hojeBR())}</p>
    ${pr.fotos[0] ? `<div class="ph grande"><img src="/fotos/${pr.fotos[0].id}" alt=""></div>` : ""}
    <div class="pe">${contato}</div></section>`);
  // o produto; poucas especificações cabem na mesma página
  const fotosProd = pr.fotos.slice(1, 3);
  const specTab = `<table class="spec"><tr><th>Especificação</th><th>Valor</th></tr>${pr.specs.map(d => `<tr><td><b>${e(d.k)}</b></td><td>${e(d.v)}</td></tr>`).join("")}</table>`;
  const specJunto = pr.specs.length > 0 && !pr.fotos[3] && pr.specs.length + pr.destaques.length <= (fotosProd.length ? 9 : 14) && (pr.texto || pr.destaques.length || fotosProd.length);
  if (pr.texto || pr.destaques.length || fotosProd.length)
    pags.push(`<section class="pg"><div class="k">O produto</div>${tit(pr.produtoTitulo || "Sobre a peça", "h2")}
      ${pr.texto ? `<p class="lead">${e(pr.texto).replace(/\n/g, "<br>")}</p>` : ""}
      ${fotosProd.length ? `<div class="fotos n${fotosProd.length}">${fotosProd.map(fotoTag).join("")}</div>` : ""}
      ${pr.destaques.length ? `<table class="dest">${pr.destaques.map(d => `<tr><td><i></i><b>${e(d.t)}</b></td><td>${e(d.d)}</td></tr>`).join("")}</table>` : ""}
      ${specJunto ? `<div class="k" style="margin-top:9mm">Especificações</div>${specTab}` : ""}
      ${rodape(++pag)}</section>`);
  // especificações em página própria
  if (pr.specs.length && !specJunto)
    pags.push(`<section class="pg"><div class="k">Especificações</div>${tit("Detalhes da peça", "h2")}
      ${pr.fotos[3] ? `<div class="fotos n1">${fotoTag(pr.fotos[3])}</div>` : ""}
      ${specTab}
      ${rodape(++pag)}</section>`);
  // galeria: fotos que não entraram na capa, na página do produto nem nas especificações (até 5, da 4ª à 8ª)
  const usouQuarta = pr.specs.length && !specJunto && pr.fotos[3];
  const galeria = pr.fotos.slice(usouQuarta ? 4 : 3);
  if (galeria.length)
    pags.push(`<section class="pg"><div class="k">Galeria</div>${tit("Mais fotos", "h2")}
      <div class="fotos galeria g${galeria.length}">${galeria.map(fotoTag).join("")}</div>
      ${rodape(++pag)}</section>`);
  // investimento + condições
  const temPrazo = pr.faixas.some(f => f.prazo), vazio = temPrazo ? "<td></td>" : "";
  const totalItens = pr.faixas.reduce((s, f) => s + f.q * f.preco, 0);
  const desc = n(p.desconto), frete = n(p.freteCliente);
  const conds = [...pr.condicoes, ...(pr.validade ? [{ k: "Validade", v: `Esta proposta vale até ${dataLonga(pr.validade)}.` }] : [])];
  pags.push(`<section class="pg"><div class="k">Investimento</div>${tit(pr.somar ? "Valores do pedido" : "Preço por quantidade", "h2")}
    ${pr.notaPreco ? `<p class="lead sm">${e(pr.notaPreco)}</p>` : ""}
    <table class="inv"><tr><th>${pr.somar ? "Item" : "Quantidade"}</th>${pr.somar ? "<th>Qtd</th>" : ""}<th>Por unidade</th><th>Total</th>${temPrazo ? "<th>Prazo</th>" : ""}</tr>
    ${pr.faixas.map((f, i) => `<tr${i === pr.destaqueFaixa ? ' class="on"' : ""}><td><b>${e(f.rotulo || `${f.q} ${f.q === 1 ? "unidade" : "unidades"}`)}</b></td>${pr.somar ? `<td>${f.q}</td>` : ""}<td>${brlS(f.preco)}</td><td>${brlS(f.q * f.preco)}</td>${temPrazo ? `<td><b>${e(f.prazo)}</b></td>` : ""}</tr>`).join("")}
    ${pr.somar ? `${desc > 0 ? `<tr><td colspan="3">Desconto</td><td>− ${brlS(desc)}</td>${vazio}</tr>` : ""}${frete > 0 ? `<tr><td colspan="3">Frete</td><td>${brlS(frete)}</td>${vazio}</tr>` : ""}<tr class="tot"><td colspan="3">Total</td><td>${brlS(totalItens - desc + frete)}</td>${vazio}</tr>` : ""}</table>
    ${!pr.somar && pr.destaqueFaixa >= 0 && pr.destaqueFaixa < pr.faixas.length ? `<p class="mini">Linha em destaque: melhor custo por unidade.</p>` : ""}
    ${pr.arteValor > 0 ? `<div class="box"><b>Preparação da arte: ${brlS(pr.arteValor)} (uma única vez)</b>${pr.arteNota ? `<span>${e(pr.arteNota)}</span>` : ""}</div>` : ""}
    ${conds.length ? `<div class="k" style="margin-top:9mm">Condições</div>${tit("Como funciona", "h2")}<table class="cond">${conds.map(c => `<tr><td><b>${e(c.k)}</b></td><td>${e(c.v)}</td></tr>`).join("")}</table>` : ""}
    ${rodape(++pag)}</section>`);
  // próximos passos + contato
  pags.push(`<section class="pg dark fim">${pr.passos.length ? `<div class="k">Próximos passos</div>${tit("Do sim à entrega", "h2")}
    <ol class="passos">${pr.passos.map(x => `<li>${e(x)}</li>`).join("")}</ol>` : ""}
    <div class="k" style="margin-top:12mm">Fale com a gente</div>
    <table class="cont">${zap ? `<tr><td>WhatsApp</td><td><b>${e(zap)}</b></td></tr>` : ""}${site ? `<tr><td>Site</td><td><b>${e(site)}</b></td></tr>` : ""}${L.instagram ? `<tr><td>Instagram</td><td><b>${e(L.instagram)}</b></td></tr>` : ""}</table>
    <div class="fimlogo">${logo}</div></section>`);
  const cor = /^#[0-9a-f]{6}$/i.test(L.cor || "") ? L.cor : "#1FBE8C";
  res.set("Content-Type", "text/html; charset=utf-8");
  res.send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Proposta ${e(loja)} - ${e(pr.titulo)} - ${e(p.cliente)}</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo+Black&family=Inter:wght@400;600;700&display=swap">
<style>
@page{size:A4;margin:0}
*{box-sizing:border-box}
html,body{margin:0;background:#6b7078;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{font-family:Inter,Arial,sans-serif;color:#1b1d21;font-size:11pt}
.pg{width:210mm;height:297mm;margin:0 auto 8mm;padding:20mm 18mm 14mm;background:#f2f1ec;position:relative;overflow:hidden;break-after:page;display:flex;flex-direction:column}
.pg:last-child{break-after:auto}
.dark{background:#0e1114;color:#f3f4f6}
.k{font-size:8pt;letter-spacing:.32em;text-transform:uppercase;color:${cor};margin-bottom:3mm}
h1{font-family:"Archivo Black",Arial,sans-serif;font-weight:400;font-size:34pt;line-height:1.1;margin:0 0 6mm}
h1.h2{font-size:24pt}
h1 u{text-decoration:none;background:linear-gradient(${cor},${cor}) left bottom/100% 1.6mm no-repeat;padding-bottom:.6mm}
.logo{max-height:26mm;max-width:70mm;object-fit:contain;align-self:flex-start}
.logotxt{font-family:"Archivo Black",Arial,sans-serif;font-size:22pt}
.capa .logo,.capa .logotxt{margin-bottom:38mm}
.para{color:#b7bcc4;font-size:12pt;margin:0 0 14mm}
.ph{background:#fff;border-radius:3mm;display:flex;align-items:center;justify-content:center;overflow:hidden}
.ph img{width:100%;height:100%;object-fit:contain}
.ph.grande{height:118mm}
.capa .pe{border:0;color:#8a9099}
.lead{font-size:12pt;line-height:1.5;margin:0 0 8mm}.lead.sm{font-size:10.5pt;color:#4b5058}
.fotos{display:grid;gap:6mm;margin-bottom:9mm}.fotos.n2{grid-template-columns:1fr 1fr}.fotos.n1{grid-template-columns:1fr}
.fotos .ph{height:72mm}.fotos.n1 .ph{height:90mm}
.fotos.galeria{grid-template-columns:1fr 1fr;gap:6mm}.fotos.galeria .ph{height:68mm}.fotos.g1 .ph,.fotos.g2 .ph{height:100mm}.fotos.g1{grid-template-columns:1fr}.fotos.g3 figure:first-child,.fotos.g5 figure:first-child{grid-column:1/-1}.fotos.g3 figure:first-child .ph,.fotos.g5 figure:first-child .ph{height:84mm}.fotos.g5 .ph{height:52mm}
figure{margin:0}figcaption{font-size:8.5pt;color:#7a7f87;margin-top:2.5mm}
table{width:100%;border-collapse:collapse}
.dest td{padding:2.2mm 0;vertical-align:top;font-size:10.5pt}.dest td:first-child{width:62mm}.dest td:last-child{color:#4b5058}
.dest i{display:inline-block;width:3mm;height:3mm;background:${cor};margin-right:3mm}
.spec th,.inv th{text-align:left;font-weight:400;font-size:7.5pt;letter-spacing:.25em;text-transform:uppercase;color:#7a7f87;padding:0 0 3mm;border-bottom:.4mm solid #1b1d21}
.spec td,.inv td{padding:3mm 0;border-bottom:.2mm solid #d6d4cc;font-size:10.5pt;vertical-align:top}
.spec td:first-child{width:62mm}
.inv tr.on td{background:color-mix(in srgb,${cor} 18%,white)}
.inv tr.tot td{font-weight:700;border-bottom:.4mm solid #1b1d21}
.mini{font-size:8.5pt;color:#7a7f87;margin:2.5mm 0 0}
.box{margin-top:8mm;background:#fff;border-left:2mm solid ${cor};border-radius:0 3mm 3mm 0;padding:5mm 7mm;display:flex;flex-direction:column;gap:1.5mm;font-size:10.5pt}.box span{color:#4b5058}
.cond td{padding:1.6mm 0;font-size:10.5pt;vertical-align:top}.cond td:first-child{width:38mm}.cond td:last-child{color:#4b5058}
.pe{margin-top:auto;display:flex;justify-content:space-between;border-top:.2mm solid #d6d4cc;padding-top:3mm;font-size:8pt;color:#7a7f87}
.passos{list-style:none;counter-reset:n;padding:0;margin:4mm 0 0}
.passos li{counter-increment:n;display:flex;gap:10mm;align-items:baseline;margin-bottom:9mm;font-size:12pt}
.passos li::before{content:counter(n);font-family:"Archivo Black",Arial,sans-serif;font-size:22pt;color:${cor};width:8mm;flex:none}
.cont td{padding:2mm 0;font-size:13pt}.cont td:first-child{width:28mm;font-size:9pt;color:#8a9099}
.fimlogo{margin-top:auto}.fimlogo .logo{max-height:18mm}.fimlogo .logotxt{font-size:16pt}
.dica{max-width:210mm;margin:8mm auto;background:#fff;border-radius:2mm;padding:4mm 6mm;font:10pt Inter,Arial,sans-serif}
@media print{html,body{background:none}.pg{margin:0}.dica{display:none}}
</style></head><body>
<p class="dica">Na janela de impressão, escolha <b>Salvar como PDF</b>, papel <b>A4</b>, margens <b>Nenhuma</b> e marque <b>Gráficos de plano de fundo</b>. Se ela não abrir, use Ctrl+P.</p>
${pags.join("")}
<script src="/imprimir.js"></script></body></html>`);
});

// ---------- impressoras: impressões em andamento e horas de máquina ----------
// As impressoras ficam em config.impressoras; aqui ficam as impressões (com início, pausa e fim),
// que dão o tempo restante ao vivo e as horas de cada máquina para a manutenção.
const ST_ATIVA = ["imprimindo", "pausada"];
function impressorasCfg() {
  const r = db.prepare("SELECT dados FROM config WHERE id = 1").get();
  const c = r ? JSON.parse(r.dados) : null;
  return c && Array.isArray(c.impressoras) ? c.impressoras : null;
}
function impressoraExiste(id) { const l = impressorasCfg(); return !!l && l.some(i => i.id === id); }
function decorridoS(x, agora = Date.now()) {
  const ate = x.fim || x.pausado_em || agora;
  return Math.max(0, Math.round((ate - x.inicio) / 1000) - (x.pausa_s || 0));
}
function linhaImpressao(x) {
  const dec = decorridoS(x);
  return { id: x.id, impressora: x.impressora_id, pedido: x.pedido_id, descricao: x.descricao, status: x.status, origem: x.origem,
    inicio: x.inicio, fim: x.fim, duracao_s: x.duracao_s, decorrido_s: dec,
    restante_s: x.restante_s != null && ST_ATIVA.includes(x.status) ? x.restante_s : Math.max(0, x.duracao_s - dec),
    progresso: x.progresso, pausado_em: x.pausado_em, atualizado_em: x.atualizado_em };
}
function horasPedido(p) {
  return (p.itens || []).reduce((s, i) => s + (i.doEstoque ? 0 : n(i.quantidade) * n(i.horas_unit)), 0);
}
function registraImpressaoDoPedido(r, p, uid, sugerida) {
  const lista = impressorasCfg(); if (!lista || !lista.length) return;
  const agora = Date.now();
  const ativas = db.prepare(`SELECT * FROM impressoes WHERE pedido_id = ? AND status IN ('imprimindo','pausada')`).all(r.id);
  for (const x of ativas) {
    const pausa = x.pausado_em ? (x.pausa_s || 0) + Math.round((agora - x.pausado_em) / 1000) : x.pausa_s;
    db.prepare("UPDATE impressoes SET status = 'concluida', fim = ?, pausado_em = NULL, pausa_s = ?, atualizado_em = ? WHERE id = ?").run(agora, pausa, agora, x.id);
  }
  if (db.prepare("SELECT 1 FROM impressoes WHERE pedido_id = ?").get(r.id)) return; // já tem impressão registrada
  const horas = horasPedido(p); if (!(horas > 0)) return;
  const imp = [p.impressora, sugerida].find(id => id && lista.some(i => i.id === id)) || lista[0].id;
  const dur = Math.round(horas * 3600);
  db.prepare(`INSERT INTO impressoes (id, impressora_id, pedido_id, descricao, inicio, duracao_s, fim, status, origem, atualizado_em, criado_por)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'concluida', 'pedido', ?, ?)`).run(crypto.randomUUID(), imp, r.id, `Pedido #${r.numero}`, agora - dur * 1000, dur, agora, agora, uid);
}

app.get("/api/impressoes", exigeLogin, (req, res) => {
  const ativas = db.prepare("SELECT * FROM impressoes WHERE status IN ('imprimindo','pausada') ORDER BY inicio").all().map(linhaImpressao);
  const recentes = db.prepare("SELECT * FROM impressoes WHERE status NOT IN ('imprimindo','pausada') ORDER BY fim DESC LIMIT 30").all().map(linhaImpressao);
  const horas = {}, falhas = {};
  for (const x of db.prepare("SELECT * FROM impressoes").all()) {
    horas[x.impressora_id] = (horas[x.impressora_id] || 0) + decorridoS(x) / 3600;
    if (x.status === "falhou") falhas[x.impressora_id] = (falhas[x.impressora_id] || 0) + 1;
  }
  res.json({ agora: Date.now(), ativas, recentes, horas, falhas });
});
app.post("/api/impressoes", exigeLogin, exigeEdicao, (req, res) => {
  const b = req.body || {};
  const imp = txt(b.impressora, 60);
  if (!impressoraExiste(imp)) return res.status(400).json({ erro: "Escolha uma impressora." });
  const dur = Math.round(n(b.duracao_s));
  if (!(dur >= 60 && dur <= 14 * 86400)) return res.status(400).json({ erro: "Informe o tempo de impressão (de 1 minuto a 14 dias)." });
  if (db.prepare("SELECT 1 FROM impressoes WHERE impressora_id = ? AND status IN ('imprimindo','pausada')").get(imp))
    return res.status(409).json({ erro: "Essa impressora já está imprimindo. Conclua ou cancele a impressão atual antes." });
  let pedido = null;
  if (b.pedido) {
    pedido = db.prepare("SELECT * FROM pedidos WHERE id = ?").get(txt(b.pedido, 60));
    if (!pedido) return res.status(404).json({ erro: "Pedido não encontrado." });
    const et = etapaDe(pedido.status, JSON.parse(pedido.dados));
    if (et !== "producao") return res.status(409).json({ erro: (FALTA_ETAPA[et] || "Este pedido não está na etapa de produção.") + " Só dá para imprimir depois." });
  }
  const descricao = txt(b.descricao, 150) || (pedido ? `Pedido #${pedido.numero}` : "Impressão avulsa");
  const id = crypto.randomUUID(), agora = Date.now();
  db.transaction(() => {
    db.prepare(`INSERT INTO impressoes (id, impressora_id, pedido_id, descricao, inicio, duracao_s, status, origem, atualizado_em, criado_por)
      VALUES (?, ?, ?, ?, ?, ?, 'imprimindo', 'manual', ?, ?)`).run(id, imp, pedido ? pedido.id : null, descricao, agora, dur, agora, req.usuario.id);
    if (pedido && pedido.status === "aprovado") db.prepare("UPDATE pedidos SET status = 'imprimindo', atualizado_em = datetime('now') WHERE id = ?").run(pedido.id);
    if (pedido) { const p = JSON.parse(pedido.dados); if (p.impressora !== imp) { p.impressora = imp; db.prepare("UPDATE pedidos SET dados = ? WHERE id = ?").run(JSON.stringify(p), pedido.id); } }
  })();
  res.json({ impressao: linhaImpressao(db.prepare("SELECT * FROM impressoes WHERE id = ?").get(id)),
    pedido: pedido ? linhaPedido(db.prepare("SELECT * FROM pedidos WHERE id = ?").get(pedido.id)) : null });
});
app.post("/api/impressoes/:id/acao", exigeLogin, exigeEdicao, (req, res) => {
  const x = db.prepare("SELECT * FROM impressoes WHERE id = ?").get(req.params.id);
  if (!x) return res.status(404).json({ erro: "Impressão não encontrada." });
  const acao = req.body?.acao, agora = Date.now();
  if (!ST_ATIVA.includes(x.status)) return res.status(400).json({ erro: "Essa impressão já terminou." });
  const pausaTotal = () => x.pausado_em ? (x.pausa_s || 0) + Math.round((agora - x.pausado_em) / 1000) : (x.pausa_s || 0);
  if (acao === "pausar") {
    if (x.status !== "imprimindo") return res.status(400).json({ erro: "A impressão não está rodando." });
    db.prepare("UPDATE impressoes SET status = 'pausada', pausado_em = ?, atualizado_em = ? WHERE id = ?").run(agora, agora, x.id);
  } else if (acao === "retomar") {
    if (x.status !== "pausada") return res.status(400).json({ erro: "A impressão não está pausada." });
    db.prepare("UPDATE impressoes SET status = 'imprimindo', pausa_s = ?, pausado_em = NULL, atualizado_em = ? WHERE id = ?").run(pausaTotal(), agora, x.id);
  } else if (acao === "ajustar") {
    // "a impressora diz que faltam X": muda a duração para o restante bater
    const falta = Math.round(n(req.body.restante_s));
    if (!(falta >= 0 && falta <= 14 * 86400)) return res.status(400).json({ erro: "Tempo restante inválido." });
    db.prepare("UPDATE impressoes SET duracao_s = ?, atualizado_em = ? WHERE id = ?").run(decorridoS(x, agora) + falta, agora, x.id);
  } else if (["concluir", "falhou", "cancelar"].includes(acao)) {
    const st = { concluir: "concluida", falhou: "falhou", cancelar: "cancelada" }[acao];
    db.prepare("UPDATE impressoes SET status = ?, fim = ?, pausa_s = ?, pausado_em = NULL, restante_s = NULL, atualizado_em = ? WHERE id = ?").run(st, agora, pausaTotal(), agora, x.id);
  } else return res.status(400).json({ erro: "Ação inválida." });
  const y = db.prepare("SELECT * FROM impressoes WHERE id = ?").get(x.id);
  const outrasAtivas = y.pedido_id ? db.prepare("SELECT COUNT(*) c FROM impressoes WHERE pedido_id = ? AND status IN ('imprimindo','pausada')").get(y.pedido_id).c : 0;
  res.json({ impressao: linhaImpressao(y), pedidoSemImpressaoAtiva: !!y.pedido_id && !outrasAtivas });
});
app.delete("/api/impressoes/:id", exigeLogin, exigeEdicao, (req, res) => {
  // apagar do histórico (lançamento errado); a impressão em andamento se cancela, não se apaga
  const x = db.prepare("SELECT status FROM impressoes WHERE id = ?").get(req.params.id);
  if (!x) return res.status(404).json({ erro: "Impressão não encontrada." });
  if (ST_ATIVA.includes(x.status)) return res.status(400).json({ erro: "Cancele a impressão antes de apagar." });
  db.prepare("DELETE FROM impressoes WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});


// ---------- compras / orçamento de equipamentos ----------
const CAT_COMPRA = { Equipamento: "Equipamentos", Filamento: "Filamento", Embalagem: "Embalagem", Ferramenta: "Peças e manutenção", Outros: "Outros" };
function limpaCompra(b) {
  if (!b) return { erro: "Item inválido." };
  const nome = txt(b.nome, 150); if (!nome) return { erro: "Informe o nome do item." };
  const cotacoes = (Array.isArray(b.cotacoes) ? b.cotacoes : []).slice(0, 10).map(c => {
    let link = ""; try { const u = new URL(String(c.link || "").trim()); if (/^https?:$/.test(u.protocol)) link = u.href; } catch {}
    return { loja: txt(c.loja, 80), preco: n(c.preco), link };
  }).filter(c => c.loja || c.preco > 0 || c.link);
  return { v: {
    nome, categoria: Object.keys(CAT_COMPRA).includes(b.categoria) ? b.categoria : "Outros",
    quantidade: Math.max(1, n(b.quantidade) || 1), prioridade: ["essencial", "importante", "depois"].includes(b.prioridade) ? b.prioridade : "importante",
    cotacoes, obs: txt(b.obs, 500),
  } };
}
function linhaCompra(r) { return { ...JSON.parse(r.dados), id: r.id, status: r.status, valorPago: r.valor_pago, dataCompra: r.data_compra, criadoEm: r.criado_em }; }
app.get("/api/compras", exigeLogin, (req, res) => {
  res.json(db.prepare("SELECT * FROM compras ORDER BY criado_em").all().map(linhaCompra));
});
app.post("/api/compras", exigeLogin, exigeEdicao, (req, res) => {
  const lista = Array.isArray(req.body?.itens) ? req.body.itens : [req.body];
  const criados = [];
  for (const b of lista.slice(0, 50)) {
    const { v, erro } = limpaCompra(b); if (erro) return res.status(400).json({ erro });
    const id = crypto.randomUUID();
    db.prepare("INSERT INTO compras (id, dados, status) VALUES (?, ?, ?)").run(id, JSON.stringify(v), v.cotacoes.some(c => c.preco > 0) ? "cotado" : "planejado");
    criados.push(linhaCompra(db.prepare("SELECT * FROM compras WHERE id = ?").get(id)));
  }
  res.json(criados);
});
app.put("/api/compras/:id", exigeLogin, exigeEdicao, (req, res) => {
  const { v, erro } = limpaCompra(req.body); if (erro) return res.status(400).json({ erro });
  const status = ["planejado", "cotado"].includes(req.body.status) ? req.body.status : null;
  const r = db.prepare("UPDATE compras SET dados = ?" + (status ? ", status = ?" : "") + " WHERE id = ?").run(...(status ? [JSON.stringify(v), status, req.params.id] : [JSON.stringify(v), req.params.id]));
  if (!r.changes) return res.status(404).json({ erro: "Item não encontrado." });
  res.json(linhaCompra(db.prepare("SELECT * FROM compras WHERE id = ?").get(req.params.id)));
});
app.post("/api/compras/:id/comprar", exigeLogin, exigeEdicao, (req, res) => {
  const r = db.prepare("SELECT * FROM compras WHERE id = ?").get(req.params.id);
  if (!r) return res.status(404).json({ erro: "Item não encontrado." });
  const valor = n(req.body?.valor); const data = DATA_RE.test(req.body?.data || "") ? req.body.data : new Date().toISOString().slice(0, 10);
  if (valor <= 0) return res.status(400).json({ erro: "Informe quanto você pagou." });
  const c = JSON.parse(r.dados), parcelas = Math.round(n(req.body.parcelas));
  if (req.body.lancarDespesa && parcelas >= 2) {
    // compra parcelada: uma conta a pagar por mês a partir do 1º vencimento, em vez do valor total de uma vez
    if (parcelas > 60) return res.status(400).json({ erro: "Informe até 60 parcelas." });
    const venc = DATA_RE.test(req.body.vencimento || "") ? req.body.vencimento : data;
    db.prepare("UPDATE compras SET status = 'comprado', valor_pago = ?, data_compra = ? WHERE id = ?").run(valor, data, r.id);
    criaParcelas({ data: venc, tipo: "saida", descricao: `${c.quantidade > 1 ? c.quantidade + "× " : ""}${c.nome}`, categoria: CAT_COMPRA[c.categoria] || "Outros",
      obs: "Lista de compras", total: Math.round(valor * 100), parcelas, pagas: Math.round(n(req.body.pagas)), uid: req.usuario.id });
    return res.json(linhaCompra(db.prepare("SELECT * FROM compras WHERE id = ?").get(r.id)));
  }
  db.transaction(() => {
    db.prepare("UPDATE compras SET status = 'comprado', valor_pago = ?, data_compra = ? WHERE id = ?").run(valor, data, r.id);
    if (req.body.lancarDespesa) db.prepare("INSERT INTO lancamentos (id, data, tipo, descricao, categoria, valor, status, obs, criado_por) VALUES (?, ?, 'saida', ?, ?, ?, 'pago', ?, ?)")
      .run(crypto.randomUUID(), data, `${c.quantidade > 1 ? c.quantidade + "× " : ""}${c.nome}`, CAT_COMPRA[c.categoria] || "Outros", valor, "Lista de compras", req.usuario.id);
  })();
  res.json(linhaCompra(db.prepare("SELECT * FROM compras WHERE id = ?").get(r.id)));
});
app.post("/api/compras/:id/desfazer", exigeLogin, exigeEdicao, (req, res) => {
  const r = db.prepare("UPDATE compras SET status = 'cotado', valor_pago = NULL, data_compra = NULL WHERE id = ?").run(req.params.id);
  if (!r.changes) return res.status(404).json({ erro: "Item não encontrado." });
  res.json(linhaCompra(db.prepare("SELECT * FROM compras WHERE id = ?").get(req.params.id)));
});
app.delete("/api/compras/:id", exigeLogin, exigeEdicao, (req, res) => {
  db.prepare("DELETE FROM compras WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});


// ---------- backup automático ----------
const BACKUP_DIR = path.join(DATA_DIR, "backups");
fs.mkdirSync(BACKUP_DIR, { recursive: true });
const BACKUP_RE = /^precificador-\d{4}-\d{2}-\d{2}(-\d{6})?\.db$/;
async function fazBackup(manual) {
  const agora = new Date();
  const dia = agora.toISOString().slice(0, 10);
  const nome = manual ? `precificador-${dia}-${agora.toISOString().slice(11, 19).replace(/:/g, "")}.db` : `precificador-${dia}.db`;
  const destino = path.join(BACKUP_DIR, nome);
  if (!manual && fs.existsSync(destino)) return null;
  await db.backup(destino);
  // mantém os 14 backups mais recentes
  const lista = fs.readdirSync(BACKUP_DIR).filter(f => BACKUP_RE.test(f)).sort().reverse();
  for (const f of lista.slice(14)) fs.promises.unlink(path.join(BACKUP_DIR, f)).catch(() => {});
  return nome;
}
fazBackup(false).catch(e => console.error("backup", e));
setInterval(() => fazBackup(false).catch(e => console.error("backup", e)), 3 * 60 * 60 * 1000).unref();
app.get("/api/backups", exigeLogin, exigeAdmin, (req, res) => {
  const lista = fs.readdirSync(BACKUP_DIR).filter(f => BACKUP_RE.test(f)).sort().reverse()
    .map(f => { const st = fs.statSync(path.join(BACKUP_DIR, f)); return { nome: f, tamanho: st.size, data: st.mtime.toISOString() }; });
  const fotos = fs.readdirSync(FOTOS_DIR).filter(f => FOTO_RE.test(f)).length;
  res.json({ backups: lista, fotos });
});
app.post("/api/backups", exigeLogin, exigeAdmin, async (req, res) => {
  try { res.json({ nome: await fazBackup(true) }); } catch (e) { console.error(e); res.status(500).json({ erro: "Não deu para fazer o backup agora." }); }
});
app.get("/api/backups/:nome", exigeLogin, exigeAdmin, (req, res) => {
  if (!BACKUP_RE.test(req.params.nome)) return res.status(404).end();
  res.download(path.join(BACKUP_DIR, req.params.nome), req.params.nome, err => { if (err && !res.headersSent) res.status(404).end(); });
});

// ---------- Pix (BR Code copia e cola) ----------
const semAcento = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\x20-\x7E]/g, "");
function crc16(str) {
  let crc = 0xffff;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}
function pixPayload({ chave, nome, cidade, valor, txid }) {
  const f = (id, v) => id + String(v.length).padStart(2, "0") + v;
  const conta = f("00", "br.gov.bcb.pix") + f("01", chave);
  let p = f("00", "01") + f("26", conta) + f("52", "0000") + f("53", "986");
  if (valor > 0) p += f("54", valor.toFixed(2));
  p += f("58", "BR") + f("59", semAcento(nome).toUpperCase().slice(0, 25) || "LOJA") + f("60", semAcento(cidade).toUpperCase().slice(0, 15) || "BRASIL");
  p += f("62", f("05", (semAcento(txid).replace(/[^A-Za-z0-9]/g, "").slice(0, 25)) || "***"));
  p += "6304";
  return p + crc16(p);
}
// banners rotativos do catálogo: foto do computador (obrigatória), do celular (opcional), título e destino
function bannersLoja(L) {
  return (Array.isArray(L.banners) ? L.banners : []).filter(b => b && FOTO_RE.test(b.foto || "")).slice(0, 8)
    .map(b => ({ foto: b.foto, cel: FOTO_RE.test(b.cel || "") ? b.cel : "", titulo: txt(b.titulo, 80), alvo: txt(b.alvo, 120) }));
}
function pagamentosDe(p) {
  const mp = (p.mpPagamentos || []).filter(x => !x.estornado && n(x.valor) > 0).map(x => ({ valor: n(x.valor), forma: x.forma || "Mercado Pago", em: x.em || null, ref: String(x.pagId || x.id || "") }));
  const somaMp = mp.reduce((t, x) => t + x.valor, 0), outros = n(n(p.sinal) - somaMp);
  // o que a loja confirmou à mão (Pix direto, dinheiro…) aparece como um lançamento só
  if (outros > 0.004) mp.unshift({ valor: outros, forma: "Confirmado pela loja", em: null, ref: "" });
  return mp;
}
function lojaConfig() {
  const c = db.prepare("SELECT dados FROM config WHERE id = 1").get();
  return (c && JSON.parse(c.dados).loja) || {};
}
async function pixPara(valor, txid) {
  const L = lojaConfig();
  const chave = txt(L.pixChave, 77);
  if (!chave) return null;
  const payload = pixPayload({ chave, nome: L.pixNome || L.nome, cidade: L.pixCidade, valor: n(valor), txid });
  const svg = await QRCode.toString(payload, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  return { payload, svg };
}
app.get("/api/pix", exigeLogin, async (req, res) => {
  const r = await pixPara(Number(req.query.valor) || 0, req.query.txid || "");
  if (!r) return res.status(400).json({ erro: "Cadastre sua chave Pix em Custos e taxas → Sua loja." });
  res.json(r);
});

// ---------- impressão 10×15 do pedido ----------
const escH = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const brlS = v => (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
app.get("/imprimir/pedido/:id", exigeLogin, async (req, res) => {
  const r = db.prepare("SELECT * FROM pedidos WHERE id = ?").get(req.params.id);
  if (!r) return res.status(404).send("Pedido não encontrado.");
  const p = JSON.parse(r.dados), L = lojaConfig();
  const bruto = p.itens.reduce((s, i) => s + i.quantidade * i.preco_unit, 0);
  const total = bruto - (p.desconto || 0) + (p.freteCliente || 0);
  const receber = Math.max(0, total - (p.sinal || 0));
  const pix = receber > 0 && r.status !== "entregue" ? await pixPara(receber, "PED" + r.numero) : null;
  const dataBR = s => s ? s.split("-").reverse().join("/") : "";
  res.set("Content-Type", "text/html; charset=utf-8");
  res.send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Pedido #${r.numero}</title>
<style>
@page{size:100mm 150mm;margin:0}
*{box-sizing:border-box}
body{margin:0;font-family:Arial,Helvetica,sans-serif;color:#000;background:#fff}
.et{width:100mm;height:150mm;padding:5mm 5mm 4mm;display:flex;flex-direction:column;gap:2.5mm;overflow:hidden}
.top{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:.5mm solid #000;padding-bottom:2mm}
.loja{font-size:15pt;font-weight:800;line-height:1.05}
.num{font-size:20pt;font-weight:800}
.lb{font-size:7.5pt;text-transform:uppercase;letter-spacing:.06em}
.cli{font-size:13pt;font-weight:700}
table{width:100%;border-collapse:collapse;font-size:9.5pt}
td{padding:1mm 0;vertical-align:top;border-bottom:.2mm dashed #000}
td.q{width:9mm;font-weight:700}
td.v{text-align:right;white-space:nowrap}
.pers{font-size:8pt}
.tot{display:flex;justify-content:space-between;font-size:11pt;font-weight:800}
.pix{display:flex;gap:3mm;align-items:center;margin-top:auto}
.pix svg{width:30mm;height:30mm}
.pix .t{font-size:8pt;word-break:break-all}
.ok{margin-top:auto;font-size:10pt;text-align:center;font-weight:700}
.rod{font-size:7.5pt;text-align:center}
@media screen{body{background:#ddd;padding:10px}.et{background:#fff;margin:0 auto;box-shadow:0 0 8px rgba(0,0,0,.2)}.dica{font:13px Arial;text-align:center;margin:10px}}
@media print{.dica{display:none}}
</style></head><body>
<p class="dica">Escolha a impressora térmica e o papel 100 × 150 mm. Se a janela de impressão não abrir, use Ctrl+P.</p>
<div class="et">
  <div class="top"><div><div class="lb">Pedido</div><div class="loja">${escH(L.nome || "Impressões 3D")}</div></div><div class="num">#${r.numero}</div></div>
  <div><div class="lb">Cliente</div><div class="cli">${escH(p.cliente)}</div>${p.whatsapp ? `<div>${escH(p.whatsapp)}</div>` : ""}${p.entrega?.tipo === "entrega" ? `<div style="margin-top:1mm;font-size:9pt;line-height:1.25"><b>Entregar em:</b> ${escH(p.entrega.rua)}, ${escH(p.entrega.numero)}${p.entrega.complemento ? " (" + escH(p.entrega.complemento) + ")" : ""}<br>${escH(p.entrega.bairro ? p.entrega.bairro + " · " : "")}${escH(p.entrega.cidade)}/${escH(p.entrega.uf)} · CEP ${escH(String(p.entrega.cep).replace(/(\d{5})(\d{3})/, "$1-$2"))}</div>` : p.entrega?.tipo === "retirada" ? `<div style="margin-top:1mm;font-size:9pt"><b>Retirar pessoalmente</b></div>` : ""}<div class="lb" style="margin-top:1mm">Pedido em ${dataBR(p.data)}${p.prazo ? ` · entrega até ${dataBR(p.prazo)}` : ""}</div></div>
  <table>${p.itens.map(i => `<tr><td class="q">${i.quantidade}×</td><td>${escH(i.descricao)}${i.personalizacao ? `<div class="pers">${escH(i.personalizacao)}</div>` : ""}</td><td class="v">${brlS(i.quantidade * i.preco_unit)}</td></tr>`).join("")}</table>
  ${p.desconto ? `<div class="tot" style="font-size:9pt;font-weight:400"><span>Desconto</span><span>-${brlS(p.desconto)}</span></div>` : ""}
  ${p.freteCliente ? `<div class="tot" style="font-size:9pt;font-weight:400"><span>Frete</span><span>${brlS(p.freteCliente)}</span></div>` : ""}
  <div class="tot"><span>Total</span><span>${brlS(total)}</span></div>
  ${p.sinal ? `<div class="tot" style="font-size:9.5pt;font-weight:400"><span>Já pago</span><span>${brlS(p.sinal)}</span></div>` : ""}
  ${pix ? `<div class="pix">${pix.svg}<div><div class="lb">Falta pagar</div><div class="num" style="font-size:14pt">${brlS(receber)}</div><div class="t">Pague com o Pix pelo QR Code</div></div></div>`
        : `<div class="ok">${receber > 0 ? `Falta pagar: ${brlS(receber)}` : "Pago. Obrigado pela compra!"}</div>`}
  <div class="rod">${escH(L.instagram ? "Instagram " + L.instagram : "")}${L.whatsapp ? ` · WhatsApp ${escH(L.whatsapp)}` : ""}</div>
</div>
<script src="/imprimir.js"></script>
</body></html>`);
});

// ---------- clientes (a partir dos pedidos e vendas) ----------
function listaClientes() {
  const mapa = new Map();
  const chave = (nome, zap) => { const d = String(zap || "").replace(/\D/g, ""); return d.length >= 8 ? "z" + d.slice(-9) : "n" + semAcento(nome).toLowerCase().trim(); };
  const soma = (nome, zap, valor, data, origem) => {
    if (!String(nome || "").trim()) return;
    const k = chave(nome, zap);
    const c = mapa.get(k) || { nome: nome.trim(), whatsapp: "", total: 0, compras: 0, ultima: "", primeira: "", orcamentos: 0 };
    if (zap && !c.whatsapp) c.whatsapp = zap;
    if (origem === "orcamento") c.orcamentos++;
    else { c.total += valor; c.compras++; if (!c.ultima || data > c.ultima) c.ultima = data; if (!c.primeira || data < c.primeira) c.primeira = data; }
    mapa.set(k, c);
  };
  for (const r of db.prepare("SELECT dados, status FROM pedidos").all()) {
    if (r.status === "cancelado") continue;
    const p = JSON.parse(r.dados);
    const total = p.itens.reduce((s, i) => s + i.quantidade * i.preco_unit, 0) - (p.desconto || 0) + (p.freteCliente || 0);
    soma(p.cliente, p.whatsapp, total, p.data, r.status === "orcamento" ? "orcamento" : "pedido");
  }
  for (const v of db.prepare("SELECT cliente, data, quantidade*preco_unit AS total FROM vendas WHERE pedido_id IS NULL AND cliente IS NOT NULL AND cliente <> ''").all()) {
    soma(v.cliente, "", v.total, v.data, "venda");
  }
  return [...mapa.values()].map(c => ({ ...c, total: n(c.total) })).sort((a, b) => b.total - a.total);
}
app.get("/api/clientes", exigeLogin, (req, res) => res.json(listaClientes()));

// ---------- resumo para a tela Hoje (retorno do investimento) ----------
app.get("/api/resumo", exigeLogin, (req, res) => {
  const lucroTotal = db.prepare("SELECT COALESCE(SUM(quantidade*preco_unit - taxas - frete - quantidade*custo_unit),0) t FROM vendas WHERE status='pago'").get().t;
  const investimento = db.prepare("SELECT COALESCE(SUM(valor_pago),0) t FROM compras WHERE status='comprado'").get().t;
  const planejado = db.prepare("SELECT COUNT(*) n FROM compras WHERE status<>'comprado'").get().n;
  const porMes = db.prepare(`SELECT substr(data,1,7) mes, SUM(quantidade*preco_unit - taxas - frete - quantidade*custo_unit) lucro
    FROM vendas WHERE status='pago' GROUP BY 1 ORDER BY 1 DESC LIMIT 6`).all();
  const primeiraVenda = db.prepare("SELECT MIN(data) d FROM vendas WHERE status='pago'").get().d;
  res.json({ lucroTotal: n(lucroTotal), investimento: n(investimento), comprasPendentes: planejado, porMes, primeiraVenda });
});

// ---------- pedido vindo do catálogo público ----------
const limitePedidoPublico = rateLimit({ windowMs: 10 * 60 * 1000, limit: 6, standardHeaders: "draft-7", legacyHeaders: false,
  message: { erro: "Muitos pedidos seguidos. Tente de novo em alguns minutos." } });
app.post("/api/publico/pedido", limitePedidoPublico, async (req, res) => {
  const b = req.body || {};
  const nome = txt(b.nome, 80);
  if (nome.length < 2) return res.status(400).json({ erro: "Informe seu nome." });
  const prods = new Map(produtosPublicos().map(x => [x.id, x.p]));
  const kits = new Map(kitsPublicos(prods).map(k => [k.id, k]));
  let semCor = "";
  const itens = (Array.isArray(b.itens) ? b.itens : []).slice(0, 30).map(i => {
    if (!i || typeof i !== "object") return null;
    const q = Math.round(Number(i.q) || 0);
    if (q < 1 || q > 999) return null;
    if (i.kit) {
      const k = kits.get(String(i.kit)); if (!k) return null;
      return { produto_id: null, kit_id: k.id, descricao: "Kit " + k.nome, quantidade: q, preco_unit: k.preco, custo_unit: 0, horas_unit: 0,
        personalizacao: txt([k.itens.map(x => `${x.q}× ${x.nome}`).join(", "), i.pers].filter(Boolean).join(" · "), 300), doEstoque: false, fil: [],
        componentes: k.itens.map(x => ({ produto_id: x.produto_id, q: x.q })), recalc: true };
    }
    const p = prods.get(String(i.id || ""));
    if (!p) return null;
    const ads = [...new Set((Array.isArray(i.ad) ? i.ad : []).map(Number).filter(Number.isInteger))].map(k => (p.adicionais || [])[k]).filter(a => a && a.nome);
    const cor = (p.cores || []).length ? p.cores.find(c => c.nome === txt(i.cor, 40)) : null;
    if ((p.cores || []).length && !cor) { semCor = semCor || p.nome; return null; }
    return { produto_id: String(i.id), ...(cor ? { cor: cor.nome } : {}), descricao: p.nome + (cor ? " · cor " + cor.nome : "") + (ads.length ? " + " + ads.map(a => a.nome).join(" + ") : ""), quantidade: q,
      preco_unit: n(n(p.precoCatalogo) + ads.reduce((s, a) => s + n(a.preco), 0)), custo_unit: 0, horas_unit: 0,
      ...(ads.length ? { ads: ads.map(a => ({ nome: a.nome, preco: n(a.preco) })) } : {}),
      personalizacao: txt(i.pers, 200), doEstoque: false, fil: [], recalc: true };
  }).filter(Boolean);
  if (semCor) return res.status(400).json({ erro: `Escolha a cor de "${semCor}".` });
  if (!itens.length) return res.status(400).json({ erro: "O carrinho está vazio." });
  const L = lojaConfig();
  const cfg = configCompleta();
  const canal = cfg.canais?.[0]?.nome || "Venda direta";
  const hoje = new Date().toISOString().slice(0, 10);
  const prazoD = new Date(); prazoD.setDate(prazoD.getDate() + (Number(L.prazoDias) || 5));
  const bruto = itens.reduce((s, i) => s + i.quantidade * i.preco_unit, 0);
  const cup = b.cupom ? cupomValido(b.cupom, bruto, b.whatsapp) : null;
  if (cup && cup.bloqueia) return res.status(400).json({ erro: cup.erro + " Tire o cupom para continuar." });
  const dados = { cliente: nome, whatsapp: txt(b.whatsapp, 30).replace(/[^\d+]/g, ""), canal, data: hoje, prazo: prazoD.toISOString().slice(0, 10),
    itens, desconto: cup && !cup.erro ? cup.desconto : 0, freteCliente: 0, freteVoce: 0, taxas: 0, sinal: 0, fluxo: 2,
    obs: "Pedido feito pelo catálogo do site" + (cup && !cup.erro ? ` · cupom ${cup.codigo}` : ""), origem: "catalogo",
    ...(cup && !cup.erro ? { cupom: cup.codigo } : {}) };
  if (dados.whatsapp.replace(/\D/g, "").length < 10) return res.status(400).json({ erro: "Informe seu WhatsApp com DDD." });
  const fc = freteConfig(L), be = b.entrega || {};
  if (fc.entrega && be.tipo === "entrega") {
    const end = await buscaCep(be.cep); if (!end) return res.status(400).json({ erro: "Confira o CEP da entrega." });
    const numEnd = txt(be.numero, 20), rua = txt(be.rua, 120) || end.rua;
    if (!rua || !numEnd) return res.status(400).json({ erro: "Informe a rua e o número para a entrega." });
    const fr = valorFrete(fc, end.cidade, end.uf, n(bruto - dados.desconto), await kmAte(fc, end));
    dados.entrega = { tipo: "entrega", cep: end.cep, rua, numero: numEnd, complemento: txt(be.complemento, 80), bairro: txt(be.bairro, 80) || end.bairro,
      cidade: end.cidade, uf: end.uf, valor: fr.valor, ...(fr.km != null ? { km: fr.km } : {}), ...(fr.valor == null ? { combinar: true } : {}), ...(fr.gratis ? { gratis: true } : {}) };
    dados.freteCliente = n(fr.valor || 0);
    dados.obs += fr.valor == null ? " · frete a combinar" : fr.gratis ? " · frete grátis" : "";
  } else if (fc.entrega && fc.retirada) dados.entrega = { tipo: "retirada" }; // sem entrega ligada, fica como antes (sem escolha)
  else if (fc.entrega) return res.status(400).json({ erro: "Escolha a entrega e informe o CEP." });
  avisoPag(dados, { tipo: "novo", valor: n(bruto - dados.desconto + dados.freteCliente), forma: "Catálogo" }); // aparece no painel como "Novo pedido"
  // O cliente montou o carrinho com os preços do catálogo: o pedido já nasce aprovado e o link abre direto no
  // pagamento (100% marcado; ele pode trocar para a entrada ali). Com frete a combinar, a loja ainda fecha o valor.
  const direto = !dados.entrega?.combinar;
  if (direto) { dados.resposta = { acao: "aprovado", em: new Date().toISOString(), visto: true, catalogo: true }; dados.pagarTudo = true; }
  const id = crypto.randomUUID(), token = crypto.randomBytes(16).toString("hex");
  const numero = (db.prepare("SELECT COALESCE(MAX(numero),0) m FROM pedidos").get().m) + 1;
  db.prepare("INSERT INTO pedidos (id, numero, dados, status, prazo, token) VALUES (?, ?, ?, ?, ?, ?)").run(id, numero, JSON.stringify(dados), direto ? "aprovado" : "orcamento", dados.prazo, token);
  pushAviso(numero, id, { tipo: "novo", valor: n(bruto - dados.desconto + dados.freteCliente), cliente: nome + (dados.entrega?.tipo === "entrega" ? " · entregar em " + dados.entrega.cidade : dados.entrega ? " · retirar pessoalmente" : "") });
  res.json({ numero, link: "/pedido/" + token, direto }); // o cliente segue pelo link: paga e acompanha
});

// ---------- pedido de orçamento de um produto (quantidade grande, personalização): entra no painel como Orçamento ----------
// O preço começa no do catálogo; você ajusta no painel e manda o orçamento pelo WhatsApp (com o link para aprovar e pagar).
app.post("/api/publico/orcamento", limitePedidoPublico, (req, res) => {
  const b = req.body || {};
  const nome = txt(b.nome, 80), whatsapp = txt(b.whatsapp, 30).replace(/[^\d+]/g, "");
  if (nome.length < 2) return res.status(400).json({ erro: "Informe seu nome." });
  if (whatsapp.replace(/\D/g, "").length < 10) return res.status(400).json({ erro: "Informe seu WhatsApp com DDD." });
  const x = produtosPublicos().find(y => y.id === String(b.id || ""));
  if (!x) return res.status(400).json({ erro: "Esse produto não está mais no catálogo." });
  const q = Math.round(Number(b.q) || 0);
  if (q < 1 || q > 100000) return res.status(400).json({ erro: "Informe a quantidade." });
  const texto = txt(b.texto, 600);
  const cor = (x.p.cores || []).find(c => c.nome === txt(b.cor, 40));
  const L = lojaConfig(), cfg = configCompleta();
  const hoje = new Date().toISOString().slice(0, 10);
  const prazoD = new Date(); prazoD.setDate(prazoD.getDate() + (Number(L.prazoDias) || 5));
  const dados = { cliente: nome, whatsapp, canal: cfg.canais?.[0]?.nome || "Venda direta", data: hoje, prazo: prazoD.toISOString().slice(0, 10),
    itens: [{ produto_id: x.id, descricao: x.p.nome + (cor ? " · cor " + cor.nome : ""), ...(cor ? { cor: cor.nome } : {}), quantidade: q,
      preco_unit: n(x.p.precoCatalogo), custo_unit: 0, horas_unit: 0, personalizacao: texto.slice(0, 300), doEstoque: false, fil: [], recalc: true }],
    desconto: 0, freteCliente: 0, freteVoce: 0, taxas: 0, sinal: 0, fluxo: 2, origem: "catalogo", pediuOrcamento: true,
    obs: "Pedido de orçamento pelo catálogo" + (texto ? ": " + texto : "") };
  avisoPag(dados, { tipo: "novo", valor: n(q * n(x.p.precoCatalogo)), forma: "Pedido de orçamento" });
  const id = crypto.randomUUID(), token = crypto.randomBytes(16).toString("hex");
  const numero = (db.prepare("SELECT COALESCE(MAX(numero),0) m FROM pedidos").get().m) + 1;
  db.prepare("INSERT INTO pedidos (id, numero, dados, status, prazo, token) VALUES (?, ?, ?, 'orcamento', ?, ?)").run(id, numero, JSON.stringify(dados), dados.prazo, token);
  pushAviso(numero, id, { tipo: "novo", valor: n(q * n(x.p.precoCatalogo)), cliente: nome + ` · pediu orçamento de ${q}× ${x.p.nome}` });
  res.json({ numero });
});

// ---------- kits e cupons ----------
function configCompleta() { const c = db.prepare("SELECT dados FROM config WHERE id = 1").get(); return c ? JSON.parse(c.dados) : {}; }
function kitsPublicos(prods) {
  prods = prods || new Map(produtosPublicos().map(x => [x.id, x.p]));
  const fotos = new Map(produtosPublicos().map(x => [x.id, x.foto]));
  return (configCompleta().kits || []).filter(k => k && k.ativo && n(k.preco) > 0 && Array.isArray(k.itens) && k.itens.length)
    .map(k => {
      const itens = k.itens.map(i => ({ produto_id: String(i.produto_id || ""), q: Math.max(1, Math.round(Number(i.q) || 1)) }))
        .map(i => ({ ...i, p: prods.get(i.produto_id) }));
      if (itens.some(i => !i.p)) return null;
      const fotoId = itens.map(i => fotos.get(i.produto_id)).find(Boolean);
      return { id: txt(k.id, 60), nome: txt(k.nome, 100), descricao: txt(k.descricao, 300), preco: n(k.preco),
        avulso: n(itens.reduce((s, i) => s + i.q * n(i.p.precoCatalogo), 0)), foto: fotoId ? "/fotos-publicas/" + fotoId : null,
        itens: itens.map(i => ({ produto_id: i.produto_id, nome: i.p.nome, q: i.q })) };
    }).filter(Boolean);
}
// Pedido do catálogo que ninguém pagou só segura o cupom por um tempo: 2 h esperando o pagamento, 7 dias como orçamento.
function cupomAbandonado(r, p) {
  if (p.origem !== "catalogo" || n(p.sinal) > 0 || p.pagInformado) return false;
  const horas = (Date.now() - Date.parse(r.criado_em.replace(" ", "T") + "Z")) / 3600000, et = etapaDe(r.status, p);
  return et === "pagamento" ? horas > 2 : et === "orcamento" ? horas > 7 * 24 : false;
}
// quantas vezes o cupom já foi usado (pedidos não cancelados nem abandonados), no total e por este WhatsApp
function usosCupom(cod, whats) {
  const w = String(whats || "").replace(/\D/g, "").slice(-11); let total = 0, doCliente = 0;
  for (const r of db.prepare("SELECT status, dados, criado_em FROM pedidos WHERE dados LIKE ?").all('%"cupom":"' + cod + '"%')) {
    if (["cancelado", "recusado"].includes(r.status)) continue;
    const d = JSON.parse(r.dados); if (d.cupom !== cod || cupomAbandonado(r, d)) continue;
    total++; if (w.length >= 10 && String(d.whatsapp || "").replace(/\D/g, "").slice(-11) === w) doCliente++;
  }
  return { total, doCliente };
}
function cupomValido(codigo, total, whats) {
  const cod = txt(codigo, 30).toUpperCase().replace(/\s+/g, "");
  const c = (configCompleta().cupons || []).find(x => x && x.ativo && String(x.codigo || "").toUpperCase() === cod);
  if (!c) return { erro: "Cupom não encontrado ou encerrado." };
  const hoje = new Date().toISOString().slice(0, 10);
  if (c.validade && DATA_RE.test(c.validade) && c.validade < hoje) return { erro: "Este cupom já venceu." };
  if (n(c.minimo) > 0 && total != null && total < n(c.minimo)) return { erro: `Este cupom vale para pedidos a partir de ${brlS(c.minimo)}.` };
  const lim = Math.round(n(c.limite));
  if (lim > 0 || c.umPorCliente) {
    const u = usosCupom(cod, whats);
    if (lim > 0 && u.total >= lim) return { erro: "Este cupom já esgotou.", bloqueia: true };
    if (c.umPorCliente && u.doCliente > 0) return { erro: "Você já usou este cupom em outro pedido.", bloqueia: true };
  }
  const desconto = total == null ? null : n(Math.min(total, c.tipo === "valor" ? n(c.valor) : total * n(c.valor) / 100));
  return { codigo: cod, tipo: c.tipo === "valor" ? "valor" : "pct", valor: n(c.valor), minimo: n(c.minimo), desconto };
}
const limiteCupom = rateLimit({ windowMs: 10 * 60 * 1000, limit: 30, standardHeaders: "draft-7", legacyHeaders: false,
  message: { erro: "Muitas tentativas. Tente de novo em alguns minutos." } });
app.get("/api/publico/cupom", limiteCupom, (req, res) => {
  const r = cupomValido(req.query.codigo, null);
  if (r.erro) return res.status(404).json(r);
  res.json({ codigo: r.codigo, tipo: r.tipo, valor: r.valor, minimo: r.minimo });
});

// ---------- fechamento do mês (para salvar em PDF) ----------
const MESES_PT = ["janeiro","fevereiro","março","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"];
function resumoMes(mes) {
  const [de, ate] = intervaloMes(mes);
  const vs = db.prepare("SELECT * FROM vendas WHERE data BETWEEN ? AND ?").all(de, ate);
  const ls = db.prepare("SELECT * FROM lancamentos WHERE data BETWEEN ? AND ?").all(de, ate);
  const r = { bruto: 0, taxas: 0, frete: 0, custo: 0, lucro: 0, pecas: 0, nVendas: 0, receberVendas: 0, entradas: 0, saidas: 0, pagar: 0, receberLanc: 0, canais: {}, produtos: {}, categorias: {} };
  for (const v of vs) {
    const bruto = v.quantidade * v.preco_unit, liq = bruto - v.taxas - v.frete, custo = v.quantidade * v.custo_unit;
    if (v.status !== "pago") { r.receberVendas += liq - (v.adiantado || 0); continue; }
    r.adiantado = (r.adiantado || 0) + (v.adiantado || 0);
    r.bruto += bruto; r.taxas += v.taxas; r.frete += v.frete; r.custo += custo; r.lucro += liq - custo; r.pecas += v.quantidade; r.nVendas++;
    const c = r.canais[v.canal || "Sem canal"] ||= { bruto: 0, lucro: 0, n: 0 }; c.bruto += bruto; c.lucro += liq - custo; c.n++;
    const pr = r.produtos[v.descricao] ||= { q: 0, bruto: 0, lucro: 0 }; pr.q += v.quantidade; pr.bruto += bruto; pr.lucro += liq - custo;
  }
  for (const l of ls) {
    if (l.status !== "pago") { if (l.tipo === "entrada") r.receberLanc += l.valor; else r.pagar += l.valor; continue; }
    if (l.tipo === "entrada") r.entradas += l.valor;
    else { r.saidas += l.valor; r.categorias[l.categoria] = (r.categorias[l.categoria] || 0) + l.valor; }
  }
  r.liquido = r.bruto - r.taxas - r.frete;
  r.saldo = r.liquido - (r.adiantado || 0) + r.entradas - r.saidas; // sinal já entrou como receita
  r.pedidosNovos = db.prepare("SELECT dados, status FROM pedidos").all().map(x => ({ ...JSON.parse(x.dados), status: x.status }))
    .filter(p => p.data >= de && p.data <= ate && p.status !== "cancelado").length;
  r.clientesNovos = listaClientes().filter(c => c.primeira >= de && c.primeira <= ate);
  return r;
}
app.get("/imprimir/mes/:mes", exigeLogin, (req, res) => {
  const mes = MES_RE.test(req.params.mes) ? req.params.mes : new Date().toISOString().slice(0, 7);
  const [a, m] = mes.split("-").map(Number);
  const ant = new Date(Date.UTC(a, m - 2, 1)).toISOString().slice(0, 7);
  const r = resumoMes(mes), p = resumoMes(ant), L = lojaConfig();
  const nomeMes = k => { const [y, mm] = k.split("-").map(Number); return `${MESES_PT[mm - 1]} de ${y}`; };
  const varia = (x, y) => y ? `<span class="${x >= y ? "pos" : "neg"}">${x >= y ? "▲" : "▼"} ${Math.abs((x - y) / Math.abs(y) * 100).toFixed(0)}%</span>` : "";
  const linha = (rot, v, cls) => `<tr><td>${rot}</td><td class="v ${cls || ""}">${brlS(v)}</td></tr>`;
  const top = Object.entries(r.produtos).sort((x, y) => y[1].q - x[1].q).slice(0, 8);
  const cats = Object.entries(r.categorias).sort((x, y) => y[1] - x[1]);
  const canais = Object.entries(r.canais).sort((x, y) => y[1].bruto - x[1].bruto);
  const margem = r.bruto > 0 ? (r.lucro / r.bruto * 100).toFixed(1).replace(".", ",") + "%" : "—";
  res.set("Content-Type", "text/html; charset=utf-8");
  res.send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Fechamento ${nomeMes(mes)} · ${escH(L.nome || "")}</title>
<style>
@page{size:A4;margin:14mm}
*{box-sizing:border-box}
body{margin:0;font-family:Arial,Helvetica,sans-serif;color:#111;background:#fff;font-size:10.5pt}
.pg{max-width:182mm;margin:0 auto}
h1{font-size:20pt;margin:0}
h2{font-size:11pt;text-transform:uppercase;letter-spacing:.06em;margin:16px 0 6px;border-bottom:1.5px solid #15803d;padding-bottom:3px;color:#15803d}
.sub{color:#555;margin:2px 0 12px}
.kp{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
.k{border:1px solid #ccc;border-radius:6px;padding:8px 10px}
.k b{display:block;font-size:15pt;margin-top:2px}
.k span{font-size:8pt;color:#555;text-transform:uppercase;letter-spacing:.05em}
.k small{display:block;color:#555;font-size:8.5pt;margin-top:2px}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:18px}
table{width:100%;border-collapse:collapse}
td,th{padding:4px 2px;border-bottom:1px solid #e3e3e3;text-align:left;vertical-align:top}
th{font-size:8.5pt;color:#555;text-transform:uppercase;letter-spacing:.04em}
.v,th.v{text-align:right;white-space:nowrap}
tr.t td{font-weight:700;border-top:1.5px solid #111;border-bottom:0}
.pos{color:#15803d}.neg{color:#b42318}
.muted{color:#666}
.ft{margin-top:18px;font-size:8.5pt;color:#666}
.dica{margin:0 0 10px;padding:8px 10px;background:#f2f2f2;border-radius:6px;font-size:9.5pt}
@media print{.dica{display:none}}
</style></head><body><div class="pg">
<p class="dica">Na janela de impressão, escolha <b>Salvar como PDF</b>. Se ela não abrir, use Ctrl+P.</p>
<h1>Fechamento de ${nomeMes(mes)}</h1>
<p class="sub">${escH(L.nome || "Minha loja")} · gerado em ${new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}</p>
<div class="kp">
  <div class="k"><span>Vendido</span><b>${brlS(r.bruto)}</b><small>${varia(r.bruto, p.bruto)} vs ${MESES_PT[Number(ant.slice(5)) - 1]}</small></div>
  <div class="k"><span>Lucro das vendas</span><b class="${r.lucro < 0 ? "neg" : ""}">${brlS(r.lucro)}</b><small>margem ${margem} ${varia(r.lucro, p.lucro)}</small></div>
  <div class="k"><span>Saldo do mês</span><b class="${r.saldo < 0 ? "neg" : ""}">${brlS(r.saldo)}</b><small>entrou − saiu</small></div>
  <div class="k"><span>Peças vendidas</span><b>${r.pecas.toLocaleString("pt-BR")}</b><small>${r.nVendas} vendas · ${r.pedidosNovos} pedidos novos</small></div>
</div>
<div class="cols">
<div><h2>Resultado das vendas</h2><table>
${linha("Vendido (bruto)", r.bruto)}${linha("Taxas dos canais", -r.taxas)}${linha("Frete pago por você", -r.frete)}
<tr class="t"><td>Recebido das vendas</td><td class="v">${brlS(r.liquido)}</td></tr>
${linha("Custo de produção das peças", -r.custo)}
<tr class="t"><td>Lucro das vendas</td><td class="v ${r.lucro < 0 ? "neg" : "pos"}">${brlS(r.lucro)}</td></tr></table>
<h2>Caixa do mês</h2><table>
${r.adiantado ? linha("Recebido das vendas (sem os sinais)", r.liquido - r.adiantado) : linha("Recebido das vendas", r.liquido)}${linha("Outras entradas (inclui sinais de pedidos)", r.entradas)}${linha("Despesas pagas", -r.saidas)}
<tr class="t"><td>Saldo do mês</td><td class="v ${r.saldo < 0 ? "neg" : "pos"}">${brlS(r.saldo)}</td></tr>
${r.receberVendas + r.receberLanc > 0 ? linha('<span class="muted">Ainda a receber</span>', r.receberVendas + r.receberLanc, "muted") : ""}
${r.pagar > 0 ? linha('<span class="muted">Ainda a pagar</span>', r.pagar, "muted") : ""}</table></div>
<div><h2>Despesas por categoria</h2>${cats.length ? `<table>${cats.map(([c, v]) => linha(escH(c), v)).join("")}<tr class="t"><td>Total</td><td class="v">${brlS(r.saidas)}</td></tr></table>` : `<p class="muted">Nenhuma despesa paga no mês.</p>`}
<h2>Vendas por canal</h2>${canais.length ? `<table><tr><th>Canal</th><th class="v">Vendas</th><th class="v">Vendido</th><th class="v">Lucro</th></tr>${canais.map(([c, v]) => `<tr><td>${escH(c)}</td><td class="v">${v.n}</td><td class="v">${brlS(v.bruto)}</td><td class="v">${brlS(v.lucro)}</td></tr>`).join("")}</table>` : `<p class="muted">Nenhuma venda no mês.</p>`}</div>
</div>
<h2>Produtos mais vendidos</h2>${top.length ? `<table><tr><th>Produto</th><th class="v">Peças</th><th class="v">Vendido</th><th class="v">Lucro</th></tr>${top.map(([nm, v]) => `<tr><td>${escH(nm)}</td><td class="v">${v.q.toLocaleString("pt-BR")}</td><td class="v">${brlS(v.bruto)}</td><td class="v">${brlS(v.lucro)}</td></tr>`).join("")}</table>` : `<p class="muted">Nenhuma venda no mês.</p>`}
<h2>Clientes novos (${r.clientesNovos.length})</h2>${r.clientesNovos.length ? `<table><tr><th>Cliente</th><th>WhatsApp</th><th class="v">Comprou</th></tr>${r.clientesNovos.slice(0, 20).map(c => `<tr><td>${escH(c.nome)}</td><td>${escH(c.whatsapp || "—")}</td><td class="v">${brlS(c.total)}</td></tr>`).join("")}</table>` : `<p class="muted">Nenhum cliente novo no mês.</p>`}
<p class="ft">Lucro das vendas = vendido − taxas − frete − custo de produção (filamento, energia, desgaste, falhas, mão de obra e embalagem). Compras de filamento lançadas como despesa entram no caixa, não no lucro, para não contar duas vezes.</p>
</div><script src="/imprimir.js"></script></body></html>`);
});

// ---------- cobranças pendentes ----------
// contas a pagar: todas as vencidas e as que vencem nos próximos 40 dias
app.get("/api/a-pagar", exigeLogin, (req, res) => {
  const limite = new Date(Date.now() + 40 * 86400000).toISOString().slice(0, 10);
  res.json(db.prepare("SELECT id, data, tipo, descricao, categoria, valor, status, obs FROM lancamentos WHERE tipo = 'saida' AND status = 'pendente' AND data <= ? ORDER BY data, criado_em LIMIT 60").all(limite));
});
app.get("/api/cobrancas", exigeLogin, (req, res) => {
  const vs = db.prepare(`SELECT v.id, v.data, v.descricao, v.cliente, v.quantidade*v.preco_unit - v.taxas - v.frete AS valor, v.quantidade*v.preco_unit - v.adiantado AS bruto, p.dados AS pdados, p.numero
    FROM vendas v LEFT JOIN pedidos p ON p.id = v.pedido_id WHERE v.status = 'pendente' ORDER BY v.data`).all();
  res.json(vs.map(v => { const pd = v.pdados ? JSON.parse(v.pdados) : null;
    return { id: v.id, data: v.data, descricao: v.descricao, cliente: v.cliente || "", valor: n(v.bruto), numero: v.numero || null, whatsapp: pd ? pd.whatsapp || "" : "" }; }));
});

// ---------- notificações no celular (Web Push) ----------
db.exec("CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, dados TEXT NOT NULL, usuario_id TEXT, criado_em TEXT NOT NULL DEFAULT (datetime('now')))");
db.exec("DELETE FROM push_subs WHERE CAST(usuario_id AS INTEGER) NOT IN (SELECT id FROM usuarios)"); // aparelhos de quem já foi excluído
const PUSH_CONTATO = (process.env.PUBLIC_URL || "https://8ondigital.com.br").replace(/\/$/, "");
function notifica(msg, usuarioId) {
  const subs = usuarioId ? db.prepare("SELECT endpoint, dados FROM push_subs WHERE usuario_id = ?").all(usuarioId) : db.prepare("SELECT endpoint, dados FROM push_subs").all();
  return Promise.all(subs.map(x => push.envia(DATA_DIR, JSON.parse(x.dados), msg, PUSH_CONTATO)
    .then(st => { if (st === 404 || st === 410) db.prepare("DELETE FROM push_subs WHERE endpoint = ?").run(x.endpoint); else if (st >= 400) console.error("[push] status", st); return st; })
    .catch(e => { console.error("[push]", e.message); return 0; })));
}
// aviso de venda: pedido novo do catálogo, pagamento recebido, estornado ou contestado
function pushAviso(numero, pedidoId, a) {
  const extra = { aprovado: `✅ Pedido #${numero}: orçamento aprovado`, recusado: `❌ Pedido #${numero}: orçamento recusado`,
    "arte-ok": `🎨 Pedido #${numero}: arte aprovada`, "arte-ajuste": `✏️ Pedido #${numero}: cliente pediu ajuste na arte` }[a.tipo];
  if (extra) return notifica({ titulo: extra, corpo: [a.texto, a.cliente].filter(Boolean).join(" · "), url: "/admin?pedido=" + encodeURIComponent(pedidoId), tag: a.tipo + "-" + pedidoId });
  const titulo = a.tipo === "novo" ? `🛒 Novo pedido #${numero} pelo catálogo` : a.tipo === "pago" ? `💰 Pedido #${numero} pago`
    : a.tipo === "pago-cancelado" ? `⚠️ Pedido #${numero} está cancelado, mas foi pago`
    : a.tipo === "contestado" ? `⚠️ Pedido #${numero}: pagamento contestado` : `↩️ Pedido #${numero}: pagamento estornado`;
  const corpo = [brlS(a.valor) + (a.forma ? " via " + a.forma : ""), a.cliente].filter(Boolean).join(" · ");
  notifica({ titulo, corpo, url: "/admin?pedido=" + encodeURIComponent(pedidoId), tag: a.tipo + "-" + pedidoId });
}
// Atrasados, que vencem hoje e Pix aprovado há mais de 24 h sem pagar. Só manda se tiver algo.
function resumoPendencias() {
  const hoje = hojeBR(), r = { atrasados: [], hoje: [], pix: [] };
  for (const x of db.prepare("SELECT * FROM pedidos WHERE status NOT IN ('entregue','cancelado') ORDER BY numero").all()) {
    const p = JSON.parse(x.dados), et = etapaDe(x.status, p);
    if (et === "pagamento" && p.resposta?.acao === "aprovado" && !p.pagInformado && Date.now() - Date.parse(p.resposta.em) > 24 * 3600 * 1000) r.pix.push(x.numero);
    if (!x.prazo || ["orcamento", "pronto"].includes(et)) continue;
    if (x.prazo < hoje) r.atrasados.push(x.numero); else if (x.prazo === hoje) r.hoje.push(x.numero);
  }
  return r;
}
function enviaResumoManha(forcar) {
  const r = resumoPendencias(), lista = a => a.slice(0, 6).map(x => "#" + x).join(", ") + (a.length > 6 ? "…" : "");
  const partes = [r.atrasados.length ? `${r.atrasados.length} atrasado${r.atrasados.length > 1 ? "s" : ""} (${lista(r.atrasados)})` : "",
    r.hoje.length ? `${r.hoje.length} vence${r.hoje.length > 1 ? "m" : ""} hoje (${lista(r.hoje)})` : "",
    r.pix.length ? `${r.pix.length} Pix sem pagar há +24 h (${lista(r.pix)})` : ""].filter(Boolean);
  if (!partes.length && !forcar) return Promise.resolve([]);
  return notifica({ titulo: partes.length ? "☀️ Bom dia! Pedidos para hoje" : "☀️ Bom dia! Nada pendente", corpo: partes.join(" · ") || "Nenhum pedido atrasado ou vencendo hoje.", url: "/admin", tag: "resumo-manha" });
}
const RESUMO_ARQ = path.join(DATA_DIR, "resumo-manha.txt");
setInterval(() => {
  const agora = new Date(), h = Number(agora.toLocaleString("en-US", { timeZone: "America/Sao_Paulo", hour: "2-digit", hour12: false }));
  if (h !== 8) return;
  const dia = hojeBR(); let ult = ""; try { ult = fs.readFileSync(RESUMO_ARQ, "utf8").trim(); } catch (e) { /* primeira vez */ }
  if (ult === dia) return;
  fs.writeFileSync(RESUMO_ARQ, dia);
  enviaResumoManha().catch(e => console.error("[push] resumo", e.message));
}, 60 * 1000).unref();
app.post("/api/push/resumo-teste", exigeLogin, async (req, res) => { const st = await enviaResumoManha(true); res.json({ enviados: st.filter(x => x >= 200 && x < 300).length, ...resumoPendencias() }); });
app.get("/api/push/chave", exigeLogin, (req, res) => res.json({ chave: push.chaves(DATA_DIR).publica }));
app.post("/api/push/inscrever", exigeLogin, (req, res) => {
  const sub = req.body?.sub; if (!push.inscricaoValida(sub)) return res.status(400).json({ erro: "Inscrição inválida." });
  db.prepare("INSERT INTO push_subs (endpoint, dados, usuario_id) VALUES (?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET dados = excluded.dados, usuario_id = excluded.usuario_id")
    .run(sub.endpoint, JSON.stringify({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } }), req.usuario.id);
  res.json({ ok: true });
});
app.post("/api/push/sair", exigeLogin, (req, res) => {
  db.prepare("DELETE FROM push_subs WHERE endpoint = ? AND usuario_id = ?").run(txt(req.body?.endpoint, 1000), req.usuario.id);
  res.json({ ok: true });
});
app.post("/api/push/teste", exigeLogin, async (req, res) => {
  const st = await notifica({ titulo: "🔔 Notificações ligadas", corpo: "Você vai receber um aviso aqui a cada pedido novo e a cada pagamento.", url: "/admin", tag: "teste" }, req.usuario.id);
  res.json({ enviados: st.filter(x => x >= 200 && x < 300).length, total: st.length });
});

// ---------- entrega ou retirada (catálogo) ----------
// cfg.loja.frete = { retirada, retiradaTxt, entrega, regras: [{ onde: "Curitiba" | "PR" | "*", valor }], gratisAcima }
const chaveLugar = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
function freteConfig(L) {
  const f = L.frete || {};
  return { retirada: f.retirada !== false, retiradaTxt: txt(f.retiradaTxt, 200), entrega: !!f.entrega, gratisAcima: n(f.gratisAcima),
    regras: (Array.isArray(f.regras) ? f.regras : []).slice(0, 30).map(r => ({ onde: txt(r.onde, 60), valor: n(r.valor) })).filter(r => r.onde),
    km: (k => ({ ativo: !!k.ativo && Number.isFinite(+k.lat) && Number.isFinite(+k.lon), lat: +k.lat, lon: +k.lon, base: n(k.base), porKm: n(k.porKm), minimo: n(k.minimo), raio: n(k.raio) }))(f.km || {}) };
}
// valor do frete para a cidade/UF; null = sem regra, combina pelo WhatsApp
function valorFrete(fc, cidade, uf, subtotal, km) {
  if (fc.km.ativo && km != null && (!fc.km.raio || km <= fc.km.raio)) {
    if (fc.gratisAcima > 0 && subtotal >= fc.gratisAcima) return { valor: 0, gratis: true, km };
    return { valor: Math.max(fc.km.minimo, Math.ceil((fc.km.base + fc.km.porKm * km) * 2) / 2), gratis: false, km, porKm: true };
  }
  const c = chaveLugar(cidade), u = chaveLugar(uf), rs = fc.regras;
  const r = rs.find(x => chaveLugar(x.onde) === c) || rs.find(x => chaveLugar(x.onde) === u) || rs.find(x => ["*", "todas", "outras", "demais"].includes(chaveLugar(x.onde)));
  const k = km != null ? { km } : {};
  if (!r) return { valor: null, gratis: false, ...k };
  if (fc.gratisAcima > 0 && subtotal >= fc.gratisAcima) return { valor: 0, gratis: true, ...k };
  return { valor: n(r.valor), gratis: false, ...k };
}
// ---------- distância loja → cliente (OpenStreetMap: Nominatim para achar o ponto, OSRM para a rota de carro) ----------
const GEO_UA = { "User-Agent": "Precificador3D/1.0 (+" + (process.env.PUBLIC_URL || "https://8ondigital.com.br") + ")", "Accept-Language": "pt-BR" };
let geoFila = Promise.resolve(); // o Nominatim aceita 1 consulta por segundo
function geoBusca(params) {
  const vez = geoFila.then(async () => {
    try {
      const r = await fetch("https://nominatim.openstreetmap.org/search?" + new URLSearchParams({ format: "json", limit: "1", countrycodes: "br", ...params }), { headers: GEO_UA, signal: AbortSignal.timeout(8000) });
      const j = r.ok ? await r.json() : []; return j[0] ? { lat: +j[0].lat, lon: +j[0].lon } : null;
    } catch (e) { return null; }
  });
  geoFila = vez.then(() => new Promise(ok => setTimeout(ok, 1100)));
  return vez;
}
const geoCache = new Map();
async function pontoDoEndereco(end) { // tenta rua, depois bairro, depois só a cidade
  const ch = end.cep + "|" + (end.numero || ""); if (geoCache.has(ch)) return geoCache.get(ch);
  const base = { city: end.cidade, state: end.uf };
  let p = end.rua ? await geoBusca({ ...base, street: (end.numero ? end.numero + " " : "") + end.rua }) : null;
  if (!p && end.rua && end.numero) p = await geoBusca({ ...base, street: end.rua });
  if (!p && end.bairro) p = await geoBusca({ q: `${end.bairro}, ${end.cidade}, ${end.uf}` });
  if (!p) p = await geoBusca(base);
  if (p) { if (geoCache.size > 2000) geoCache.clear(); geoCache.set(ch, p); }
  return p;
}
function kmReta(a, b) {
  const R = 6371, r = x => x * Math.PI / 180, dLa = r(b.lat - a.lat), dLo = r(b.lon - a.lon);
  return 2 * R * Math.asin(Math.sqrt(Math.sin(dLa / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLo / 2) ** 2));
}
const kmCache = new Map();
async function kmAte(fc, end) { // km de carro da loja até o CEP; null se não achar o endereço
  if (!fc.km.ativo) return null;
  const ch = fc.km.lat.toFixed(5) + "," + fc.km.lon.toFixed(5) + "|" + end.cep; if (kmCache.has(ch)) return kmCache.get(ch);
  const p = await pontoDoEndereco(end); if (!p) return null;
  let km = null;
  try {
    const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${fc.km.lon},${fc.km.lat};${p.lon},${p.lat}?overview=false`, { headers: GEO_UA, signal: AbortSignal.timeout(8000) });
    const j = await r.json(); if (j.code === "Ok" && j.routes?.[0]) km = j.routes[0].distance / 1000;
  } catch (e) {}
  if (km == null) km = kmReta(fc.km, p) * 1.3; // sem rota: linha reta + 30%
  km = Math.round(km * 10) / 10;
  if (kmCache.size > 2000) kmCache.clear(); kmCache.set(ch, km); return km;
}
const cepCache = new Map();
async function buscaCep(cep) {
  cep = String(cep || "").replace(/\D/g, ""); if (cep.length !== 8) return null;
  if (cepCache.has(cep)) return cepCache.get(cep);
  try {
    const r = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal: AbortSignal.timeout(6000) });
    const j = await r.json(); if (!r.ok || j.erro) return null;
    const v = { cep, rua: txt(j.logradouro, 120), bairro: txt(j.bairro, 80), cidade: txt(j.localidade, 80), uf: txt(j.uf, 2).toUpperCase() };
    if (cepCache.size > 2000) cepCache.clear(); cepCache.set(cep, v); return v;
  } catch (e) { return null; }
}
const limiteCep = rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: "draft-7", legacyHeaders: false });
app.get("/api/publico/frete", limiteCep, async (req, res) => {
  const fc = freteConfig(lojaConfig()); if (!fc.entrega) return res.status(400).json({ erro: "A loja não faz entrega." });
  const end = await buscaCep(req.query.cep); if (!end) return res.status(404).json({ erro: "CEP não encontrado. Confira os números." });
  res.json({ ...end, ...valorFrete(fc, end.cidade, end.uf, n(req.query.subtotal), await kmAte(fc, end)) });
});
// painel: acha o ponto da loja pelo CEP e número (o painel salva lat/lon em cfg.loja.frete.km)
app.post("/api/frete/origem", exigeLogin, exigeEdicao, async (req, res) => {
  const end = await buscaCep(req.body?.cep); if (!end) return res.status(400).json({ erro: "CEP não encontrado." });
  const numero = txt(req.body?.numero, 20), p = await pontoDoEndereco({ ...end, numero });
  if (!p) return res.status(404).json({ erro: "Não achei esse endereço no mapa. Confira o CEP." });
  res.json({ ...p, cep: end.cep, endereco: `${end.rua ? end.rua + (numero ? ", " + numero : "") + " – " : ""}${end.bairro ? end.bairro + ", " : ""}${end.cidade}/${end.uf}` });
});
// painel: simula o frete de um CEP
app.get("/api/frete/simula", exigeLogin, async (req, res) => {
  const fc = freteConfig(lojaConfig()), end = await buscaCep(req.query.cep); if (!end) return res.status(404).json({ erro: "CEP não encontrado." });
  res.json({ ...end, ...valorFrete(fc, end.cidade, end.uf, 0, await kmAte(fc, end)) });
});

// ---------- catálogo público (sem login) ----------
const limitePublico = rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: "draft-7", legacyHeaders: false });
// unidades vendidas por produto: vendas lançadas (inclui pedidos entregues) + pedidos em andamento com a entrada paga
function vendidosPorProduto() {
  const m = new Map(), soma = (id, q) => { if (id) m.set(String(id), (m.get(String(id)) || 0) + (Number(q) || 0)); };
  for (const v of db.prepare("SELECT produto_id, SUM(quantidade) q FROM vendas WHERE produto_id IS NOT NULL GROUP BY produto_id").all()) soma(v.produto_id, v.q);
  for (const r of db.prepare("SELECT status, dados FROM pedidos WHERE status NOT IN ('orcamento','cancelado','recusado','entregue')").all()) {
    try { const p = JSON.parse(r.dados); if (etapaDe(r.status, p) === "pagamento") continue; for (const i of p.itens || []) { soma(i.produto_id, i.quantidade); for (const c of i.componentes || []) soma(c.produto_id, (Number(c.q) || 0) * (Number(i.quantidade) || 0)); } } catch (e) {}
  }
  return m;
}
// catálogo: categoria que mais vende primeiro, e dentro dela o produto que mais vende (empate: ordem de cadastro)
function ordenaPorVendas(lista) {
  const vend = vendidosPorProduto(), q = x => vend.get(String(x.id)) || 0, cat = new Map();
  for (const x of lista) { const c = x.p.categoria || ""; cat.set(c, (cat.get(c) || 0) + q(x)); }
  const ordem = new Map(lista.map((x, i) => [x.id, i]));
  const top = new Set(lista.filter(x => q(x) > 0).sort((a, b) => q(b) - q(a)).slice(0, 3).map(x => x.id));
  return lista.sort((a, b) => (cat.get(b.p.categoria || "") - cat.get(a.p.categoria || "")) || (q(b) - q(a)) || (ordem.get(a.id) - ordem.get(b.id)))
    .map(x => ({ ...x, maisVendido: top.has(x.id) }));
}
function produtosPublicos() {
  return db.prepare("SELECT id, dados, foto FROM produtos ORDER BY criado_em").all()
    .map(r => ({ id: r.id, p: JSON.parse(r.dados), foto: r.foto }))
    .filter(x => x.p.catalogo && Number(x.p.precoCatalogo) > 0);
}
app.get("/api/publico/catalogo", limitePublico, (req, res) => {
  const c = db.prepare("SELECT dados FROM config WHERE id = 1").get();
  const loja = (c && JSON.parse(c.dados).loja) || {};
  res.set("Cache-Control", "public, max-age=60");
  res.json({
    loja: { nome: txt(loja.nome, 80) || "Impressões 3D", whatsapp: txt(loja.whatsapp, 30).replace(/\D/g, ""), instagram: txt(loja.instagram, 60), pagamento: txt(loja.pagamento, 200), prazoDias: Number(loja.prazoDias) || 0, sobre: txt(loja.sobre, 400),
      site: txt(loja.site, 80), logo: loja.logo && FOTO_RE.test(loja.logo) ? "/loja/logo" : "/logo-8on.png", cartao: !!(MP_TOKEN && MP_PUBLIC) },
    produtos: ordenaPorVendas(produtosPublicos()).map(({ id, p, foto, maisVendido }) => ({ ...(maisVendido ? { maisVendido: true } : {}),
      ...(foto && p.fotosExtra?.length ? { fotos: [foto, ...p.fotosExtra].map(f => "/fotos-publicas/" + f) } : {}),
      id, nome: p.nome, categoria: p.categoria || "", descricao: txt(p.descricaoCatalogo, 400), preco: n(p.precoCatalogo),
      prontaEntrega: (Number(p.estoque) || 0) > 0, foto: foto ? "/fotos-publicas/" + foto : null, personalizavel: !!p.personalizavel,
      ...(Array.isArray(p.adicionais) && p.adicionais.length ? { adicionais: p.adicionais.slice(0, 10).map(a => ({ nome: txt(a.nome, 60), preco: n(a.preco) })) } : {}),
      ...(Array.isArray(p.cores) && p.cores.length ? { cores: p.cores.slice(0, 24).map(c => ({ nome: txt(c.nome, 40), hex: /^#[0-9a-f]{6}$/i.test(c.hex || "") ? c.hex : "" })) } : {}),
    })),
    kits: kitsPublicos().map(({ itens, ...k }) => ({ ...k, itens: itens.map(i => ({ nome: i.nome, q: i.q })) })),
    temCupom: (configCompleta().cupons || []).some(c => c && c.ativo),
    avaliacoes: avaliacoesPublicas(),
    entrega: (fc => ({ retirada: fc.retirada || !fc.entrega, retiradaTxt: fc.retiradaTxt, entrega: fc.entrega, gratisAcima: fc.gratisAcima }))(freteConfig(loja)),
    banners: bannersLoja(loja).map((b, i) => ({ img: "/loja/banner/" + i + "/d?v=" + b.foto.slice(0, 8), cel: b.cel ? "/loja/banner/" + i + "/c?v=" + b.cel.slice(0, 8) : "", titulo: b.titulo, alvo: b.alvo })),
  });
});
app.get("/fotos-publicas/:nome", limitePublico, (req, res) => {
  const nome = req.params.nome;
  if (!FOTO_RE.test(nome) || !produtosPublicos().some(x => x.foto === nome || (x.foto && (x.p.fotosExtra || []).includes(nome)))) return res.status(404).end();
  res.set("Cache-Control", "public, max-age=3600");
  res.sendFile(path.join(FOTOS_DIR, nome), err => { if (err && !res.headersSent) res.status(404).end(); });
});
// ---------- link do pedido para o cliente ----------
const TOKEN_RE = /^[a-f0-9]{32}$/;
const origemUrl = req => (req.secure ? "https" : "http") + "://" + req.get("host");
const htmlCache = {};
function paginaComMeta(arquivo, meta) {
  const html = htmlCache[arquivo] ||= fs.readFileSync(path.join(__dirname, "public", arquivo), "utf8");
  const tags = [
    `<meta property="og:type" content="website">`,
    `<meta property="og:title" content="${escH(meta.titulo)}">`,
    meta.descricao ? `<meta property="og:description" content="${escH(meta.descricao)}">` : "",
    meta.imagem ? `<meta property="og:image" content="${escH(meta.imagem)}">` : "",
    meta.imagemTam ? `<meta property="og:image:width" content="${meta.imagemTam}"><meta property="og:image:height" content="${meta.imagemTam}"><meta property="og:image:type" content="image/jpeg">` : "",
    meta.descricao ? `<meta name="description" content="${escH(meta.descricao)}">` : "",
    meta.preco != null ? `<meta property="product:price:amount" content="${Number(meta.preco).toFixed(2)}"><meta property="product:price:currency" content="BRL">` : "",
    // ficha do produto que Google, Mercado Livre e outros sites leem (dados, não roda nada)
    meta.canonico ? `<link rel="canonical" href="${escH(meta.canonico)}">` : "",
    meta.ficha ? `<script type="application/ld+json">${JSON.stringify(meta.ficha).replace(/</g, "\\u003c")}</script>` : "",
  ].join("\n");
  let out = html.replace("</head>", tags + "\n</head>");
  if (meta.tituloPagina) out = out.replace(/<title>[^<]*<\/title>/, `<title>${escH(meta.tituloPagina)}</title>`);
  return out;
}
app.post("/api/pedidos/:id/link", exigeLogin, exigeEdicao, (req, res) => {
  const r = db.prepare("SELECT id, token FROM pedidos WHERE id = ?").get(req.params.id);
  if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  let token = r.token;
  if (!token) { token = crypto.randomBytes(16).toString("hex"); db.prepare("UPDATE pedidos SET token = ? WHERE id = ?").run(token, r.id); }
  res.json({ token, curto: codigoCurto(token), url: origemUrl(req) + "/p/" + codigoCurto(token) });
});
function pedidoPorToken(token) {
  if (!TOKEN_RE.test(token || "")) return null;
  const r = db.prepare("SELECT * FROM pedidos WHERE token = ?").get(token);
  if (!r) return null;
  if (r.status === "cancelado" && JSON.parse(r.dados).resposta?.acao !== "recusado") return null;
  return r;
}
// foto de um item do pedido: do produto ligado; kit → a 1ª peça com foto; item digitado → produto com o mesmo nome
function fotoDoItem(i) {
  const doId = id => { if (!id) return null; const pr = db.prepare("SELECT foto FROM produtos WHERE id = ?").get(String(id)); return pr && pr.foto && FOTO_RE.test(pr.foto) ? pr.foto : null; };
  const f = doId(i.produto_id) || (i.componentes || []).map(c => doId(c.produto_id)).find(Boolean);
  if (f) return f;
  const nome = chaveLugar(String(i.descricao || "").replace(/^kit\s+/i, "")); if (!nome) return null;
  const pr = db.prepare("SELECT foto, dados FROM produtos WHERE foto IS NOT NULL").all().find(r => chaveLugar(JSON.parse(r.dados).nome) === nome);
  return pr && FOTO_RE.test(pr.foto) ? pr.foto : null;
}
// ---------- Mercado Pago (Pix com confirmação automática, API de Orders) ----------
// Com MP_ACCESS_TOKEN no .env, o Pix do link do cliente vira uma order do Mercado Pago. Quando ela é paga
// (aviso do webhook ou consulta enquanto o cliente está na página), o valor entra no sinal do pedido sozinho.
// Sem o token, continua o Pix pela chave com o "Já paguei" e a confirmação manual.
const MP_TOKEN = process.env.MP_ACCESS_TOKEN || "";
const MP_API = (process.env.MP_API_URL || "https://api.mercadopago.com").replace(/\/$/, "");
const MP_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
async function mpApi(metodo, caminho, corpo) {
  const r = await fetch(MP_API + caminho, {
    method: metodo, signal: AbortSignal.timeout(15000),
    headers: { Authorization: "Bearer " + MP_TOKEN, "Content-Type": "application/json", ...(metodo === "POST" ? { "X-Idempotency-Key": crypto.randomUUID() } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`Mercado Pago ${r.status}: ${j.message || j.errors?.[0]?.message || j.error || "erro"}`), { recusado: r.status >= 400 && r.status < 500 });
  return j;
}
// Forma de pagamento da order, para mostrar no pedido ("Pix", "Cartão 3x").
function mpForma(o) {
  const pm = o?.transactions?.payments?.[0]?.payment_method || {};
  if (pm.type === "bank_transfer" || pm.id === "pix") return "Pix";
  if (/card/.test(pm.type || "")) { const x = Math.max(1, Number(pm.installments) || 1); return x > 1 ? `Cartão ${x}x` : "Cartão à vista"; }
  return "Mercado Pago";
}
// Aviso para o painel (pagamento recebido ou estornado); guarda só os últimos 5 por pedido.
function avisoPag(p, a) { p.avisosPag = [...(p.avisosPag || []), { ...a, em: new Date().toISOString(), visto: false }].slice(-5); }
// Cobranças que ainda podem ser pagas: o Pix atual, os códigos renovados e o cartão em análise.
const mpAbertasDe = p => [...new Set([p.mp?.status === "pending" ? String(p.mp.id) : null, ...(p.mpAbertos || []).map(String), p.cartaoAnalise ? String(p.cartaoAnalise) : null].filter(Boolean))];
// Cancela no Mercado Pago. Se não der (o cliente pode ter acabado de pagar), confere a order e lança o que aconteceu.
async function mpCancela(ids) {
  if (!MP_TOKEN) return;
  for (const id of ids) {
    try { await mpApi("POST", `/v1/orders/${encodeURIComponent(id)}/cancel`); }
    catch (e) {
      console.error("[mp] cancelar", e.message);
      try { mpEvento(await mpApi("GET", `/v1/orders/${encodeURIComponent(id)}`)); } catch (x) { console.error("[mp] conferir", x.message); }
    }
  }
}
// Pagamento de um pedido que foi excluído: não há onde lançar, então avisa no celular (uma vez por cobrança).
const mpOrfaos = new Set();
function mpOrfao(o) {
  const id = String(o.id); if (mpOrfaos.has(id)) return; mpOrfaos.add(id);
  const valor = brlS(o.total_amount);
  console.error("[mp] pagamento de pedido excluído", id, valor);
  notifica({ titulo: "⚠️ Pagamento de um pedido excluído", corpo: `${valor} via ${mpForma(o)}. Veja no Mercado Pago (cobrança ${id}) e devolva, se for o caso.`, url: "/admin", tag: "orfao-" + id });
}
// Order paga ("processed") soma no sinal uma vez só (p.mpPagos guarda os ids já lançados).
// A taxa do Mercado Pago entra depois, em mpTaxa, porque vem de outra consulta.
function mpAplica(o) {
  if (o?.status !== "processed") return false;
  const r = db.prepare("SELECT * FROM pedidos WHERE id = ?").get(String(o.external_reference || ""));
  if (!r) { mpOrfao(o); return false; }
  const p = JSON.parse(r.dados), id = String(o.id);
  p.mpPagos = p.mpPagos || [];
  if (p.mpPagos.includes(id)) return false;
  p.mpPagos.push(id);
  const pago = n(o.total_amount ?? o.transactions?.payments?.[0]?.amount); // sem os juros do parcelamento, que são do cliente
  // a cobrança atual parte do sinal de quando foi criada; assim a confirmação manual antes do aviso não conta duas vezes
  const base = p.mp && String(p.mp.id) === id ? n(p.mp.base) : n(p.sinal);
  const antes = n(p.sinal);
  p.sinal = n(Math.max(n(p.sinal), base + pago));
  // pago um dos códigos: os outros (o atual e os renovados) são cancelados para o cliente não pagar duas vezes
  const outros = mpAbertasDe(p).filter(x => x !== id);
  mpCancela(outros);
  p.mpAbertos = []; delete p.cartaoAnalise;
  if (p.mp) p.mp.status = String(p.mp.id) === id ? "processed" : outros.includes(String(p.mp.id)) ? "cancelled" : p.mp.status;
  const forma = mpForma(o);
  p.mpPagamentos = [...(p.mpPagamentos || []), { id, valor: pago, somado: n(p.sinal - antes), forma, taxa: 0, em: new Date().toISOString() }];
  const tipo = r.status === "cancelado" ? "pago-cancelado" : "pago"; // pedido cancelado: o dinheiro entra no caixa e o painel pede para devolver ou reabrir
  avisoPag(p, { tipo, valor: pago, forma });
  delete p.pagInformado;
  db.transaction(() => {
    salvaDados(r.id, p); sincronizaSinal(r.id, null);
    // o resto de um pedido entregue caiu agora: as vendas pendentes dele ficam pagas
    if (r.status === "entregue" && n(p.sinal) + 0.004 >= totalPedido(p)) db.prepare("UPDATE vendas SET status = 'pago' WHERE pedido_id = ? AND status = 'pendente'").run(r.id);
  })();
  mpTaxa(r.id, id, pago).catch(e => console.error("[mp] taxa", e.message));
  pushAviso(r.numero, r.id, { tipo, valor: pago, forma, cliente: txt(p.cliente, 60) });
  return true;
}
// Taxa descontada pelo Mercado Pago (valor cobrado − valor líquido): entra nas taxas do pedido, para o lucro sair certo.
// A order não traz a taxa; ela está no pagamento, achado pela referência do pedido e pelo valor.
async function mpTaxa(pedidoId, orderId, valor) {
  const j = await mpApi("GET", `/v1/payments/search?external_reference=${encodeURIComponent(pedidoId)}&sort=date_created&criteria=desc&limit=20`);
  const r = db.prepare("SELECT dados FROM pedidos WHERE id = ?").get(pedidoId); if (!r) return;
  const p = JSON.parse(r.dados), reg = (p.mpPagamentos || []).find(x => x.id === orderId);
  if (!reg || reg.pagId) return;
  const usados = new Set((p.mpPagamentos || []).map(x => x.pagId).filter(Boolean));
  const pg = (j.results || []).find(x => x.status === "approved" && Math.abs(n(x.transaction_amount) - valor) < 0.005 && !usados.has(String(x.id)));
  if (!pg) return;
  const taxa = n(Math.max(0, n(pg.transaction_amount) - n(pg.transaction_details?.net_received_amount ?? pg.transaction_amount)));
  reg.pagId = String(pg.id); reg.taxa = taxa;
  p.taxas = n(n(p.taxas) + taxa);
  salvaDados(pedidoId, p);
}
// Estorno ou contestação de uma order já lançada: tira do sinal e das taxas e o pedido volta a pedir pagamento.
function mpEstorno(o) {
  if (!["refunded", "charged_back"].includes(o?.status)) return false;
  const r = db.prepare("SELECT * FROM pedidos WHERE id = ?").get(String(o.external_reference || ""));
  if (!r) return false;
  const p = JSON.parse(r.dados), id = String(o.id);
  const reg = (p.mpPagamentos || []).find(x => x.id === id);
  if (!(p.mpPagos || []).includes(id) || reg?.estornado) return false;
  const valor = reg ? n(reg.valor) : n(o.total_amount);
  if (reg) reg.estornado = o.status;
  avisoPag(p, { tipo: o.status === "charged_back" ? "contestado" : "estornado", valor, forma: reg?.forma || mpForma(o) });
  pushAviso(r.numero, r.id, { tipo: o.status === "charged_back" ? "contestado" : "estornado", valor, forma: reg?.forma || mpForma(o), cliente: txt(p.cliente, 60) });
  if (r.status === "entregue") { salvaDados(r.id, p); return true; } // venda já fechada: só avisa; o ajuste no Financeiro é manual
  p.sinal = n(Math.max(0, n(p.sinal) - (reg ? n(reg.somado ?? reg.valor) : valor)));
  if (reg) p.taxas = n(Math.max(0, n(p.taxas) - n(reg.taxa)));
  p.mpPagos = p.mpPagos.filter(x => x !== id);
  if (p.mp && String(p.mp.id) === id) delete p.mp; // a próxima visita ao link gera um Pix novo
  db.transaction(() => { salvaDados(r.id, p); sincronizaSinal(r.id, null); })();
  return true;
}
// Aplica o que a order mostra agora: pagamento novo ou estorno.
function mpEvento(o) { return o?.status === "processed" ? mpAplica(o) : mpEstorno(o); }
// Order que não vai mais ser paga; as outras (created, action_required, processing) seguem esperando.
const MP_FIM = ["canceled", "cancelled", "expired", "failed", "refunded", "charged_back"];
// Consulta a cobrança pendente no máximo a cada 8 s por pedido (a página do cliente pergunta de tempos em tempos).
const mpConsultas = new Map();
async function mpConfere(r) {
  const p = JSON.parse(r.dados);
  // a cobrança atual e os códigos renovados que ainda valem (o cliente pode ter copiado um código anterior)
  const ids = [p.mp?.status === "pending" ? p.mp.id : null, ...(p.mpAbertos || [])].filter(Boolean);
  if (!MP_TOKEN || !ids.length || Date.now() - (mpConsultas.get(r.id) || 0) < 8000) return r;
  mpConsultas.set(r.id, Date.now());
  try {
    for (const id of ids) {
      const o = await mpApi("GET", `/v1/orders/${encodeURIComponent(id)}`);
      if (o.status === "processed") { mpAplica(o); break; }
      if (MP_FIM.includes(o.status)) {
        const q = JSON.parse(db.prepare("SELECT dados FROM pedidos WHERE id = ?").get(r.id).dados);
        if (q.mp && q.mp.id === id) q.mp.status = o.status;
        q.mpAbertos = (q.mpAbertos || []).filter(x => x !== id);
        salvaDados(r.id, q);
      }
    }
  } catch (e) { console.error("[mp] consulta", e.message); }
  return db.prepare("SELECT * FROM pedidos WHERE id = ?").get(r.id);
}
// E-mail do pagador exigido pelo Mercado Pago: gerado pelo número do pedido, para o cliente não precisar digitar.
const mpEmail = (r, base) => { const host = new URL(base).hostname; return `pedido${r.numero}@${/\.[a-z]{2,}$/i.test(host) ? host : "precificador3d.com.br"}`; };
const baseUrl = req => (process.env.PUBLIC_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
// Reaproveita a cobrança pendente do mesmo valor por 5 minutos; depois mostra um código novo (o anterior continua
// valendo e fica em mpAbertos). Se o valor mudou, cancela a antiga. Cada código vale 24 h no Mercado Pago.
const MP_RENOVA = 5 * 60000;
const mpCriando = new Map();
async function mpCobranca(r, tipo, valor, base) {
  const p = JSON.parse(r.dados), c = p.mp;
  const mesmo = c && c.status === "pending" && c.tipo === tipo && Math.abs(c.valor - valor) < 0.005 && Date.parse(c.expira) > Date.now() + 10 * 60000;
  if (mesmo && Date.now() - Date.parse(c.criado || 0) < MP_RENOVA) return c;
  if (mpCriando.has(r.id)) return mpCriando.get(r.id);
  const tarefa = (async () => {
    if (c && c.status === "pending" && !mesmo) await mpApi("POST", `/v1/orders/${encodeURIComponent(c.id)}/cancel`).catch(e => console.error("[mp] cancelar", e.message));
    const v = n(valor).toFixed(2);
    const o = await mpApi("POST", "/v1/orders", {
      type: "online", processing_mode: "automatic", external_reference: r.id, total_amount: v,
      description: `Pedido #${r.numero} · ${tipo === "entrada" ? "entrada" : "restante"}`,
      payer: { email: mpEmail(r, base), first_name: txt(p.cliente, 60).split(" ")[0] || "Cliente" },
      transactions: { payments: [{ amount: v, payment_method: { id: "pix", type: "bank_transfer" }, expiration_time: "P1D" }] },
    });
    const pg = o.transactions?.payments?.[0] || {}, qr = pg.payment_method?.qr_code;
    if (!o.id || !qr) throw new Error("Mercado Pago não devolveu o código Pix.");
    const agora = db.prepare("SELECT dados, status FROM pedidos WHERE id = ?").get(r.id);
    if (!agora || agora.status === "cancelado") { mpCancela([String(o.id)]); throw new Error("o pedido foi cancelado enquanto o Pix era criado"); }
    const atual = JSON.parse(agora.dados);
    if (mesmo) atual.mpAbertos = [...(atual.mpAbertos || []), String(c.id)].slice(-6); // código renovado: o anterior ainda pode ser pago
    atual.mp = { id: String(o.id), tipo, valor: n(valor), base: n(atual.sinal), status: "pending", qr, criado: new Date().toISOString(), expira: pg.date_of_expiration || new Date(Date.now() + 24 * 3600000).toISOString() };
    salvaDados(r.id, atual);
    return atual.mp;
  })();
  mpCriando.set(r.id, tarefa);
  try { return await tarefa; } finally { mpCriando.delete(r.id); }
}
// Assinatura do aviso (x-signature "ts=…,v1=…"): HMAC-SHA256 com a "assinatura secreta" do painel de webhooks,
// sobre "id:<data.id>;request-id:<x-request-id>;ts:<ts>;" (id alfanumérico em minúsculas, partes ausentes ficam de fora).
const MP_WEBHOOK_SECRET = process.env.MP_WEBHOOK_SECRET || "";
function mpAssinaturaOk(req, id) {
  if (!MP_WEBHOOK_SECRET) return true; // sem segredo configurado: só a releitura na API protege
  const partes = Object.fromEntries(String(req.get("x-signature") || "").split(",").map(x => x.trim().split("=")).filter(x => x.length === 2));
  if (!partes.ts || !/^[a-f0-9]{64}$/i.test(partes.v1 || "")) return false;
  const rid = req.get("x-request-id");
  const manifesto = `${id ? `id:${id.toLowerCase()};` : ""}${rid ? `request-id:${rid};` : ""}ts:${partes.ts};`;
  const esperado = crypto.createHmac("sha256", MP_WEBHOOK_SECRET).update(manifesto).digest();
  return crypto.timingSafeEqual(esperado, Buffer.from(partes.v1, "hex"));
}
// O Mercado Pago avisa aqui; a order é sempre lida de novo na API, então um aviso falso não marca nada como pago.
app.post("/api/mp/webhook", limitePublico, async (req, res) => {
  const id = String(req.query["data.id"] || req.body?.data?.id || req.query.id || "");
  const tipo = req.body?.type || req.query.type || req.query.topic;
  if (!mpAssinaturaOk(req, id)) { console.error("[mp] webhook com assinatura inválida"); return res.sendStatus(401); }
  if (!MP_TOKEN || !MP_ID_RE.test(id)) return res.sendStatus(200);
  if (tipo === "payment") { // boletos dos sistemas (Urna CIPA e Canal): sistemas-cobranca.js
    try { await sisVendas?.pagamento(id); res.sendStatus(200); } catch (e) { console.error("[mp] webhook pagamento", e.message); res.sendStatus(500); }
    return;
  }
  if (tipo && tipo !== "order") return res.sendStatus(200);
  try { mpEvento(await mpApi("GET", `/v1/orders/${id}`)); res.sendStatus(200); }
  catch (e) { console.error("[mp] webhook", e.message); res.sendStatus(500); }
});
// Valor que o cliente pode pagar agora pelo link: a entrada (etapa pagamento) ou o restante (pronto).
function cobrancaAtual(r) {
  const p = JSON.parse(r.dados), total = totalPedido(p), et = etapaDe(r.status, p);
  const receber = n(Math.max(0, total - (p.sinal || 0)));
  if (receber <= 0) return null;
  if (et === "pagamento") return { tipo: "entrada", valor: n(Math.max(0, entradaDe(p, total, lojaConfig()) - (p.sinal || 0))) };
  if (et === "pronto") return { tipo: "restante", valor: receber };
  return null;
}
// Cartão: o formulário do Mercado Pago (Card Payment Brick) na página do cliente gera o token do cartão;
// aqui vira uma order com até 12 parcelas. Os juros do parcelamento ficam com o cliente (padrão do Mercado Pago),
// e o sinal do pedido recebe só o valor da cobrança.
const MP_PUBLIC = process.env.MP_PUBLIC_KEY || "";
const limiteCartao = rateLimit({ windowMs: 10 * 60 * 1000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false,
  message: { erro: "Muitas tentativas com cartão. Espere alguns minutos ou pague com Pix." } });
// Um pagamento com cartão por vez em cada pedido: clique duplo ou duas abas não cobram duas vezes.
const cartaoAndando = new Set();
const CARTAO_ESPERA = "Já existe um pagamento com cartão em andamento neste pedido. Aguarde alguns minutos antes de tentar de novo.";
app.post("/api/publico/pedido/:token/cartao", limiteCartao, async (req, res) => {
  const r0 = pedidoPorToken(req.params.token); if (!r0) return res.status(404).json({ erro: "Pedido não encontrado." });
  if (!MP_TOKEN || !MP_PUBLIC) return res.status(400).json({ erro: "Pagamento com cartão indisponível. Use o Pix." });
  if (cartaoAndando.has(r0.id)) return res.status(409).json({ erro: CARTAO_ESPERA });
  cartaoAndando.add(r0.id);
  let segura = 0;
  try { segura = await pagaCartao(req, res) || 0; }
  finally { if (segura) setTimeout(() => cartaoAndando.delete(r0.id), segura).unref(); else cartaoAndando.delete(r0.id); }
});
// devolve por quantos ms o pedido fica sem aceitar outro cartão (só quando não se sabe se a cobrança passou)
async function pagaCartao(req, res) {
  let r = pedidoPorToken(req.params.token);
  // cartão anterior em análise: só libera outro depois que o Mercado Pago disser que aquele não passou
  const emAnalise = JSON.parse(r.dados).cartaoAnalise;
  if (emAnalise) {
    let o; try { o = await mpApi("GET", `/v1/orders/${encodeURIComponent(emAnalise)}`); } catch (e) { console.error("[mp] cartão em análise", e.message); }
    if (o?.status === "processed") { mpAplica(o); res.json({ ok: true }); return; }
    if (!o || !MP_FIM.includes(o.status)) { res.status(409).json({ erro: CARTAO_ESPERA }); return; }
    const a = db.prepare("SELECT dados FROM pedidos WHERE id = ?").get(r.id), q = a && JSON.parse(a.dados);
    if (q) { delete q.cartaoAnalise; q.mpAbertos = (q.mpAbertos || []).filter(x => x !== emAnalise); salvaDados(r.id, q); }
    r = pedidoPorToken(req.params.token); if (!r) { res.status(404).json({ erro: "Pedido não encontrado." }); return; }
  }
  const c = cobrancaAtual(r);
  if (!c || c.valor <= 0) { res.status(409).json({ erro: "Este pedido não está aguardando pagamento." }); return; }
  const f = req.body || {}, parcelas = Math.round(Number(f.installments) || 1);
  if (!/^[\w-]{8,200}$/.test(f.token || "") || !/^[a-z_]{2,30}$/.test(f.payment_method_id || "") || parcelas < 1 || parcelas > 12)
    { res.status(400).json({ erro: "Dados do cartão incompletos. Confira e tente de novo." }); return; }
  const informado = txt(f.payer?.email, 120);
  const email = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(informado) ? informado : mpEmail(r, baseUrl(req));
  const doc = f.payer?.identification, v = c.valor.toFixed(2);
  try {
    const o = await mpApi("POST", "/v1/orders", {
      type: "online", processing_mode: "automatic", external_reference: r.id, total_amount: v,
      description: `Pedido #${r.numero} · ${c.tipo === "entrada" ? "entrada" : "restante"} (cartão)`,
      payer: { email, ...(doc?.number ? { identification: { type: txt(doc.type, 10), number: String(doc.number).replace(/\D/g, "").slice(0, 20) } } : {}) },
      transactions: { payments: [{ amount: v, payment_method: { id: f.payment_method_id, type: f.payment_type_id === "debit_card" ? "debit_card" : "credit_card", token: f.token, installments: parcelas } }] },
    });
    if (o.status === "processed") { mpAplica(o); res.json({ ok: true }); return; }
    if (MP_FIM.includes(o.status)) { res.status(402).json({ erro: "O cartão não aprovou o pagamento. Confira os dados, tente outro cartão ou pague com Pix." }); return; }
    const a = db.prepare("SELECT dados FROM pedidos WHERE id = ?").get(r.id);
    if (a) { const q = JSON.parse(a.dados); q.cartaoAnalise = String(o.id); q.mpAbertos = [...(q.mpAbertos || []), String(o.id)].slice(-6); salvaDados(r.id, q); }
    res.json({ ok: true, analise: true }); // em análise: o webhook avisa quando terminar
  } catch (e) {
    console.error("[mp] cartão", e.message);
    if (e.recusado) { res.status(402).json({ erro: "O cartão não aprovou o pagamento. Confira os dados, tente outro cartão ou pague com Pix." }); return; }
    // sem resposta clara do Mercado Pago: a cobrança pode ter passado; segura novas tentativas até o aviso deles chegar
    res.status(502).json({ erro: "Não deu para confirmar se o cartão passou. Espere 5 minutos e confira esta página antes de tentar de novo." });
    return 5 * 60000;
  }
}
// Avisos de pagamento para o painel: recebidos, estornados e contestados que ainda não foram vistos.
app.get("/api/avisos", exigeLogin, (req, res) => {
  const lista = [];
  for (const r of db.prepare("SELECT id, numero, dados FROM pedidos WHERE dados LIKE '%\"avisosPag\"%'").all()) {
    const p = JSON.parse(r.dados);
    (p.avisosPag || []).forEach((a, i) => { if (!a.visto) lista.push({ pedido: r.id, numero: r.numero, cliente: p.cliente, i, tipo: a.tipo, valor: a.valor, forma: a.forma, em: a.em }); });
  }
  res.set("Cache-Control", "no-store");
  res.json(lista.sort((x, y) => String(y.em).localeCompare(String(x.em))));
});
app.post("/api/avisos/visto", exigeLogin, (req, res) => {
  const r = db.prepare("SELECT dados FROM pedidos WHERE id = ?").get(String(req.body?.pedido || ""));
  if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  const p = JSON.parse(r.dados);
  for (const a of p.avisosPag || []) a.visto = true;
  db.prepare("UPDATE pedidos SET dados = ? WHERE id = ?").run(JSON.stringify(p), req.body.pedido);
  res.json({ ok: true });
});
app.get("/api/mp/status", exigeLogin, (req, res) => res.json({ ligado: !!MP_TOKEN, teste: MP_TOKEN.startsWith("TEST-") }));

// Entrada pedida ao aprovar: valor do pedido ou o % padrão da loja (Sua loja → Entrada).
function entradaDe(p, total, L) {
  if (p.pagarTudo) return n(total); // o cliente escolheu pagar 100% ao aprovar
  if (p.entrada != null && Number.isFinite(Number(p.entrada))) return n(Math.min(Number(p.entrada), total));
  const pct = L.entradaPct === "" || L.entradaPct == null ? 50 : Math.max(0, Math.min(100, Number(L.entradaPct) || 0));
  return n(total * pct / 100);
}
const limiteResposta = rateLimit({ windowMs: 10 * 60 * 1000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false,
  message: { erro: "Muitas tentativas. Espere alguns minutos ou fale com a loja pelo WhatsApp." } });
// O cliente aprova ou recusa o orçamento pelo link do pedido.
app.post("/api/publico/pedido/:token/resposta", limiteResposta, (req, res) => {
  const r = pedidoPorToken(req.params.token); if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  if (r.status !== "orcamento") return res.status(409).json({ erro: "Este orçamento já foi respondido. Fale com a loja pelo WhatsApp." });
  const acao = req.body?.acao;
  if (!["aprovar", "recusar"].includes(acao)) return res.status(400).json({ erro: "Resposta inválida." });
  const p = JSON.parse(r.dados);
  p.resposta = { acao: acao === "aprovar" ? "aprovado" : "recusado", em: new Date().toISOString(), visto: false, ...(acao === "recusar" && txt(req.body.motivo, 300) ? { motivo: txt(req.body.motivo, 300) } : {}) };
  if (acao === "aprovar" && req.body.pagar === "total") p.pagarTudo = true; else delete p.pagarTudo;
  db.prepare("UPDATE pedidos SET dados = ?, status = ?, atualizado_em = datetime('now') WHERE id = ?")
    .run(JSON.stringify(p), acao === "aprovar" ? "aprovado" : "cancelado", r.id);
  pushAviso(r.numero, r.id, { tipo: acao === "aprovar" ? "aprovado" : "recusado", cliente: txt(p.cliente, 60),
    texto: acao === "aprovar" ? brlS(totalPedido(p)) + (p.pagarTudo ? " · vai pagar 100%" : " · vai pagar a entrada") : p.resposta.motivo ? "“" + p.resposta.motivo + "”" : "" });
  res.json({ ok: true });
});
// Na tela de pagamento, o cliente troca entre pagar 100% e só a entrada (enquanto não pagou nada).
app.post("/api/publico/pedido/:token/forma", limiteResposta, (req, res) => {
  const r = pedidoPorToken(req.params.token); if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  const p = JSON.parse(r.dados);
  if (r.status !== "aprovado" || etapaDe(r.status, p) !== "pagamento" || n(p.sinal) > 0) return res.status(409).json({ erro: "Não dá mais para trocar a forma de pagamento deste pedido." });
  const tudo = req.body?.pagar === "total";
  if (!!p.pagarTudo === tudo) return res.json({ ok: true });
  if (tudo) p.pagarTudo = true; else delete p.pagarTudo;
  delete p.pagInformado;
  salvaDados(r.id, p);
  res.json({ ok: true });
});
app.post("/api/publico/pedido/:token/paguei", limiteResposta, (req, res) => {
  const r = pedidoPorToken(req.params.token); if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  const p = JSON.parse(r.dados);
  if (etapaDe(r.status, p) !== "pagamento") return res.status(409).json({ erro: "Este pedido não está aguardando pagamento." });
  p.pagInformado = new Date().toISOString();
  db.prepare("UPDATE pedidos SET dados = ? WHERE id = ?").run(JSON.stringify(p), r.id);
  res.json({ ok: true });
});
// marca que você lembrou o cliente do Pix (o aviso some da tela Hoje por 2 dias)
app.post("/api/pedidos/:id/lembrete-pix", exigeLogin, exigeEdicao, (req, res) => {
  const r = db.prepare("SELECT dados FROM pedidos WHERE id = ?").get(req.params.id);
  if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  const p = JSON.parse(r.dados); p.lembretesPix = [...(p.lembretesPix || []), new Date().toISOString()].slice(-10);
  db.prepare("UPDATE pedidos SET dados = ? WHERE id = ?").run(JSON.stringify(p), req.params.id);
  res.json(linhaPedido(db.prepare("SELECT * FROM pedidos WHERE id = ?").get(req.params.id)));
});
app.post("/api/pedidos/:id/resposta-vista", exigeLogin, (req, res) => {
  const r = db.prepare("SELECT dados FROM pedidos WHERE id = ?").get(req.params.id);
  if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  const p = JSON.parse(r.dados); if (p.resposta) p.resposta.visto = true;
  db.prepare("UPDATE pedidos SET dados = ? WHERE id = ?").run(JSON.stringify(p), req.params.id);
  res.json(linhaPedido(db.prepare("SELECT * FROM pedidos WHERE id = ?").get(req.params.id)));
});
app.get("/api/publico/pedido/:token", limitePublico, async (req, res) => {
  let r = pedidoPorToken(req.params.token); if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  r = await mpConfere(r);
  const p = JSON.parse(r.dados), L = lojaConfig();
  const bruto = p.itens.reduce((s, i) => s + i.quantidade * i.preco_unit, 0);
  const total = bruto - (p.desconto || 0) + (p.freteCliente || 0);
  const receber = n(Math.max(0, total - (p.sinal || 0)));
  const entrada = entradaDe(p, total, L), faltaEntrada = n(Math.max(0, entrada - (p.sinal || 0)));
  // Pix: nada antes de aprovar; depois, primeiro a entrada e, paga a entrada, o restante.
  const etP = etapaDe(r.status, p);
  const pixTipo = receber <= 0 ? null : etP === "pagamento" ? "entrada" : etP === "pronto" ? "restante" : null;
  const pixValor = pixTipo === "entrada" ? faltaEntrada : receber;
  let pix = null, pixAuto = false;
  if (pixTipo && MP_TOKEN) {
    try {
      const c = await mpCobranca(r, pixTipo, pixValor, baseUrl(req));
      pix = { payload: c.qr, svg: await QRCode.toString(c.qr, { type: "svg", margin: 1, errorCorrectionLevel: "M" }) }; pixAuto = true;
      pix.renova = Math.max(0, Date.parse(c.criado || 0) + MP_RENOVA - Date.now()); // ms até mostrar um código novo
    } catch (e) { console.error("[mp] cobrança", e.message); }
  }
  if (pixTipo && !pix) pix = await pixPara(pixValor, (pixTipo === "entrada" ? "ENT" : "PED") + r.numero);
  res.set("Cache-Control", "no-store");
  res.json({
    loja: { nome: txt(L.nome, 80) || "Impressões 3D", whatsapp: txt(L.whatsapp, 30).replace(/\D/g, ""), whatsappTxt: txt(L.whatsapp, 30), instagram: txt(L.instagram, 60), pagamento: txt(L.pagamento, 200),
      site: txt(L.site, 80), sobre: txt(L.sobre, 160), cor: /^#[0-9a-f]{6}$/i.test(L.cor || "") ? L.cor : "", logo: L.logo && FOTO_RE.test(L.logo) ? "/loja/logo" : "/logo-8on.png" },
    canal: txt(p.canal, 80),
    numero: r.numero, status: r.status, prazo: r.prazo, data: p.data, cliente: txt(p.cliente, 120),
    itens: p.itens.map((i, k) => ({ descricao: i.descricao, quantidade: i.quantidade, preco: i.preco_unit, personalizacao: i.personalizacao || "",
      foto: !(p.fotosOrc || []).length && fotoDoItem(i) ? `/pedido/${r.token}/foto/${k}` : null })), // com fotos suas no orçamento, a do cadastro do produto não aparece
    fotos: (p.fotosOrc || []).map((f, k) => `/pedido/${r.token}/foto-orc/${k}`),
    desconto: n(p.desconto), frete: n(p.freteCliente), total, sinal: n(p.sinal), receber,
    entrega: p.entrega ? { ...p.entrega, ...(p.entrega.tipo === "retirada" ? { retiradaTxt: freteConfig(L).retiradaTxt } : {}) } : null,
    entrada, faltaEntrada, resposta: p.resposta ? { acao: p.resposta.acao, em: p.resposta.em, ...(p.resposta.catalogo ? { catalogo: true } : {}) } : null,
    opcoesPag: (() => { // escolha 100% ou entrada na própria tela de pagamento (antes de pagar qualquer valor)
      if (r.status !== "aprovado" || etP !== "pagamento" || n(p.sinal) > 0) return null;
      const parcial = entradaDe({ ...p, pagarTudo: false }, total, L);
      return parcial > 0 && parcial < total - 0.004 ? { tudo: !!p.pagarTudo, total: n(total), parcial, pct: Math.round(parcial / total * 100) } : null;
    })(),
    emAberto: emAbertoDe(r), rastreio: p.rastreio || null, avaliacao: p.avaliacao ? { nota: p.avaliacao.nota, texto: p.avaliacao.texto } : null,
    etapa: etapaDe(r.status, p), pagInformado: p.pagInformado || null, precisaArte: precisaArte(p),
    pagamentos: pagamentosDe(p).map(({ ref, ...x }) => x), comprovante: n(p.sinal) > 0 ? `/pedido/${r.token}/comprovante` : null,
    arte: p.artes && p.artes.length ? (a => ({ v: a.v, status: a.status, nota: a.nota || "", comentario: a.comentario || "", respondidoEm: a.respondidoEm || null, imagem: `/aprovacao/${r.token}/arte/${a.v}` }))(p.artes.at(-1)) : null,
    cartao: pixTipo && MP_TOKEN && MP_PUBLIC ? { publicKey: MP_PUBLIC, valor: pixValor, parcelas: 12, email: mpEmail(r, baseUrl(req)) } : null,
    pix: pix ? { payload: pix.payload, svg: pix.svg, tipo: pixTipo, valor: pixValor, auto: pixAuto, renova: pix.renova ?? null, chave: pixAuto ? "" : txt(L.pixChave, 77), nome: txt(L.pixNome || L.nome, 60) } : null,
  });
});
// ---------- pedir de novo: monta o carrinho do catálogo com os itens deste pedido que ainda estão à venda ----------
app.get("/api/publico/pedido/:token/refazer", limitePublico, (req, res) => {
  const r = pedidoPorToken(req.params.token); if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  const p = JSON.parse(r.dados), prods = new Map(produtosPublicos().map(x => [x.id, x.p])), kits = new Set(kitsPublicos().map(k => k.id));
  const itens = []; let faltaram = 0;
  for (const i of p.itens || []) {
    const q = Math.max(1, Math.min(999, Math.round(Number(i.quantidade) || 1)));
    if (i.kit_id && kits.has(i.kit_id)) { itens.push({ kit: i.kit_id, q }); continue; }
    const pr = i.produto_id && prods.get(i.produto_id);
    if (!pr) { faltaram++; continue; }
    const nomes = (i.ads || []).map(a => a.nome);
    const ad = (pr.adicionais || []).map((a, k) => nomes.includes(a.nome) ? k : -1).filter(k => k >= 0);
    const cor = i.cor && (pr.cores || []).some(c => c.nome === i.cor) ? i.cor : "";
    itens.push({ id: i.produto_id, q, pers: txt(i.personalizacao, 200), ad, ...(cor ? { cor } : {}) });
  }
  res.json({ numero: r.numero, itens, faltaram });
});
// ---------- avaliação depois da entrega (uma por pedido; a loja escolhe quais aparecem no catálogo) ----------
app.post("/api/publico/pedido/:token/avaliacao", limiteResposta, (req, res) => {
  const r = pedidoPorToken(req.params.token); if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  if (r.status !== "entregue") return res.status(400).json({ erro: "A avaliação abre depois da entrega." });
  const p = JSON.parse(r.dados); if (p.avaliacao) return res.status(409).json({ erro: "Este pedido já foi avaliado. Obrigado!" });
  const nota = Math.round(Number(req.body?.nota)); if (!(nota >= 1 && nota <= 5)) return res.status(400).json({ erro: "Escolha de 1 a 5 estrelas." });
  p.avaliacao = { nota, texto: txt(req.body?.texto, 400), em: new Date().toISOString(), mostrar: false };
  db.prepare("UPDATE pedidos SET dados = ? WHERE id = ?").run(JSON.stringify(p), r.id);
  avisoPag(p, { tipo: "avaliacao", valor: 0, forma: "★".repeat(nota) }); db.prepare("UPDATE pedidos SET dados = ? WHERE id = ?").run(JSON.stringify(p), r.id);
  res.json({ ok: true });
});
app.post("/api/pedidos/:id/avaliacao", exigeLogin, exigeEdicao, (req, res) => {
  const r = db.prepare("SELECT dados FROM pedidos WHERE id = ?").get(req.params.id); if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  const p = JSON.parse(r.dados); if (!p.avaliacao) return res.status(404).json({ erro: "Sem avaliação." });
  p.avaliacao.mostrar = !!req.body?.mostrar;
  db.prepare("UPDATE pedidos SET dados = ? WHERE id = ?").run(JSON.stringify(p), req.params.id);
  res.json({ ok: true, mostrar: p.avaliacao.mostrar });
});
function avaliacoesPublicas() {
  return db.prepare("SELECT dados FROM pedidos WHERE dados LIKE '%\"avaliacao\"%'").all().map(r => JSON.parse(r.dados))
    .filter(p => p.avaliacao?.mostrar).sort((a, b) => String(b.avaliacao.em).localeCompare(String(a.avaliacao.em))).slice(0, 12)
    .map(p => { const nm = String(p.cliente || "").trim().split(/\s+/); return { nota: p.avaliacao.nota, texto: p.avaliacao.texto,
      nome: nm[0] ? nm[0] + (nm.length > 1 ? " " + nm[nm.length - 1][0] + "." : "") : "Cliente", item: String(p.itens?.[0]?.descricao || "").split(" + ")[0].slice(0, 60) }; });
}
// ---------- aprovação da arte ----------
// Cada imagem enviada vira uma versão (V01, V02…). O cliente aprova ou pede ajuste da versão mais nova
// pela página /aprovacao/<token do pedido>.
function salvaDados(id, p) { db.prepare("UPDATE pedidos SET dados = ?, atualizado_em = datetime('now') WHERE id = ?").run(JSON.stringify(p), id); }
function garanteToken(r) {
  if (r.token) return r.token;
  const t = crypto.randomBytes(16).toString("hex");
  db.prepare("UPDATE pedidos SET token = ? WHERE id = ?").run(t, r.id); return t;
}
app.post("/api/pedidos/:id/arte", exigeLogin, exigeEdicao, (req, res) => {
  const r = db.prepare("SELECT * FROM pedidos WHERE id = ?").get(req.params.id);
  if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  const foto = txt(req.body?.foto, 60);
  if (!FOTO_RE.test(foto)) return res.status(400).json({ erro: "Envie a imagem da arte." });
  const etA = etapaDe(r.status, JSON.parse(r.dados));
  if (["orcamento", "pagamento"].includes(etA)) return res.status(409).json({ erro: FALTA_ETAPA[etA] + " A arte vai para o cliente depois do pagamento da entrada." });
  const p = JSON.parse(r.dados); p.artes = Array.isArray(p.artes) ? p.artes : [];
  if (p.artes.length >= 30) return res.status(400).json({ erro: "Limite de 30 versões por pedido." });
  // versão anterior ainda sem resposta fica marcada como substituída
  for (const a of p.artes) if (a.status === "pendente") a.status = "substituida";
  p.artes.push({ v: p.artes.length + 1, foto, nota: txt(req.body.nota, 300), produto: txt(req.body.produto, 150), em: new Date().toISOString(), status: "pendente" });
  salvaDados(r.id, p); garanteToken(r);
  res.json(linhaPedido(db.prepare("SELECT * FROM pedidos WHERE id = ?").get(r.id)));
});
app.delete("/api/pedidos/:id/arte/:v", exigeLogin, exigeEdicao, (req, res) => {
  const r = db.prepare("SELECT * FROM pedidos WHERE id = ?").get(req.params.id);
  if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  const p = JSON.parse(r.dados), ult = (p.artes || []).at(-1);
  if (!ult || String(ult.v) !== req.params.v) return res.status(400).json({ erro: "Só dá para apagar a versão mais nova." });
  if (ult.status === "aprovada") return res.status(400).json({ erro: "Arte aprovada pelo cliente não pode ser apagada." });
  p.artes.pop(); const ant = p.artes.at(-1); if (ant && ant.status === "substituida") ant.status = "pendente";
  salvaDados(r.id, p);
  res.json(linhaPedido(db.prepare("SELECT * FROM pedidos WHERE id = ?").get(r.id)));
});
app.post("/api/pedidos/:id/arte-vista", exigeLogin, (req, res) => {
  const r = db.prepare("SELECT * FROM pedidos WHERE id = ?").get(req.params.id);
  if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  const p = JSON.parse(r.dados); for (const a of p.artes || []) a.visto = true;
  salvaDados(r.id, p);
  res.json(linhaPedido(db.prepare("SELECT * FROM pedidos WHERE id = ?").get(r.id)));
});
app.get("/api/publico/arte/:token", limitePublico, (req, res) => {
  const r = pedidoPorToken(req.params.token); if (!r) return res.status(404).json({ erro: "Não encontrado." });
  const p = JSON.parse(r.dados), L = lojaConfig(), artes = p.artes || [];
  if (!artes.length) return res.status(404).json({ erro: "Ainda não há arte para aprovar." });
  const a = artes.at(-1), i0 = p.itens[0] || {};
  res.set("Cache-Control", "no-store");
  res.json({
    loja: { nome: txt(L.nome, 80) || "Impressões 3D", whatsapp: txt(L.whatsapp, 30).replace(/\D/g, ""), cor: /^#[0-9a-f]{6}$/i.test(L.cor || "") ? L.cor : "", logo: L.logo && FOTO_RE.test(L.logo) ? "/loja/logo" : null },
    numero: r.numero, cliente: txt(p.cliente, 120),
    produto: a.produto || (p.itens.length > 1 ? `${p.itens.length} itens` : `${i0.descricao || "Peça"} · Quantidade: ${Number(i0.quantidade || 1).toLocaleString("pt-BR")}`),
    atual: { v: a.v, status: a.status, nota: a.nota || "", em: a.em, respondidoEm: a.respondidoEm || null, comentario: a.comentario || "", imagem: `/aprovacao/${r.token}/arte/${a.v}` },
    versoes: artes.map(x => ({ v: x.v, status: x.status, em: x.em })),
  });
});
app.get("/aprovacao/:token/arte/:v", limitePublico, (req, res) => {
  const r = pedidoPorToken(req.params.token); if (!r) return res.status(404).end();
  const a = (JSON.parse(r.dados).artes || []).find(x => String(x.v) === req.params.v);
  if (!a || !FOTO_RE.test(a.foto)) return res.status(404).end();
  res.set("Cache-Control", "private, max-age=86400");
  res.sendFile(path.join(FOTOS_DIR, a.foto), err => { if (err && !res.headersSent) res.status(404).end(); });
});
app.post("/api/publico/arte/:token/resposta", limiteResposta, (req, res) => {
  const r = pedidoPorToken(req.params.token); if (!r) return res.status(404).json({ erro: "Não encontrado." });
  const p = JSON.parse(r.dados), a = (p.artes || []).at(-1);
  if (!a) return res.status(404).json({ erro: "Ainda não há arte para aprovar." });
  if (a.status !== "pendente") return res.status(409).json({ erro: "Esta versão já foi respondida. Fale com a loja pelo WhatsApp." });
  const acao = req.body?.acao, comentario = txt(req.body?.comentario, 600);
  if (!["aprovar", "ajuste"].includes(acao)) return res.status(400).json({ erro: "Resposta inválida." });
  if (acao === "ajuste" && !comentario) return res.status(400).json({ erro: "Conte o que precisa mudar na arte." });
  a.status = acao === "aprovar" ? "aprovada" : "ajuste"; a.respondidoEm = new Date().toISOString(); a.visto = false;
  if (comentario) a.comentario = comentario;
  salvaDados(r.id, p);
  pushAviso(r.numero, r.id, { tipo: acao === "aprovar" ? "arte-ok" : "arte-ajuste", cliente: txt(p.cliente, 60),
    texto: acao === "aprovar" ? `versão ${a.v} · já pode produzir` : "“" + comentario.slice(0, 120) + "”" });
  res.json({ ok: true });
});
app.get("/aprovacao/:token", limitePublico, (req, res) => {
  if (!TOKEN_RE.test(req.params.token)) return res.status(404).end();
  res.redirect(302, "/pedido/" + req.params.token); // a arte agora é a etapa 3 do link do pedido
});

// logo da loja para as páginas públicas (pedido e catálogo)
app.get("/loja/logo", limitePublico, (req, res) => {
  const logo = lojaConfig().logo; if (!logo || !FOTO_RE.test(logo)) return res.status(404).end();
  res.set("Cache-Control", "public, max-age=3600");
  res.sendFile(path.join(FOTOS_DIR, logo), err => { if (err && !res.headersSent) res.status(404).end(); });
});
app.get("/pedido/:token/comprovante", limitePublico, (req, res) => {
  const r = pedidoPorToken(req.params.token); if (!r) return res.status(404).send("Pedido não encontrado.");
  const p = JSON.parse(r.dados), L = lojaConfig(), e = escH, loja = txt(L.nome, 80) || "Impressões 3D";
  if (!(n(p.sinal) > 0)) return res.status(404).send("Este pedido ainda não tem pagamento confirmado.");
  const bruto = p.itens.reduce((t, i) => t + i.quantidade * i.preco_unit, 0), total = n(bruto - (p.desconto || 0) + (p.freteCliente || 0));
  const pago = n(Math.min(total, p.sinal)), falta = n(Math.max(0, total - pago)), quitado = falta <= 0.004;
  const pags = pagamentosDe(p);
  const dh = iso => iso ? new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).replace(",", " às") : "—";
  const ultimo = pags.filter(x => x.em).map(x => x.em).sort().at(-1);
  const codigo = crypto.createHash("sha256").update(r.id + ":" + pago + ":" + (ultimo || "")).digest("hex").slice(0, 12).toUpperCase().replace(/(.{4})(?=.)/g, "$1-");
  const site = txt(L.site, 80).replace(/^https?:\/\//, "").replace(/\/$/, "");
  const contato = [txt(L.whatsapp, 30) ? "WhatsApp " + txt(L.whatsapp, 30) : "", site].filter(Boolean).map(e).join(" · ");
  const logo = L.logo && FOTO_RE.test(L.logo) ? "/loja/logo" : "/logo-8on.png";
  res.set("Cache-Control", "no-store");
  res.send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Comprovante · Pedido #${r.numero} · ${e(loja)}</title><link rel="icon" href="/favicon.ico">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap">
<style>
*{box-sizing:border-box}body{margin:0;background:#e9edf1;font:14px/1.5 Inter,system-ui,sans-serif;color:#16202b;-webkit-font-smoothing:antialiased}
.barra{max-width:640px;margin:0 auto;padding:16px 16px 0;display:flex;gap:10px}
.barra button,.barra a{flex:1;border:0;border-radius:999px;padding:13px 16px;font:800 15px Inter,sans-serif;cursor:pointer;text-align:center;text-decoration:none}
.barra button{background:#12977A;color:#fff}.barra a{background:#fff;color:#16202b;border:1px solid #d5dce3}
.folha{max-width:640px;margin:16px auto 32px;background:#fff;border-radius:18px;overflow:hidden;box-shadow:0 18px 40px rgba(16,24,40,.12)}
.cab{background:linear-gradient(135deg,#0E1114 55%,#12443a);color:#fff;padding:22px 26px;display:flex;justify-content:space-between;align-items:center;gap:16px}
.cab img{height:44px;width:auto;display:block}.cab .t{text-align:right}.cab small{display:block;color:#1FBE8C;font-weight:800;letter-spacing:.14em;font-size:11px}
.cab b{font-size:15px}
.selo{display:flex;align-items:center;gap:14px;padding:22px 26px 6px}
.ok{width:52px;height:52px;flex:none;border-radius:50%;background:#1FBE8C;display:grid;place-items:center}
.ok svg{width:28px;height:28px;stroke:#06231b;stroke-width:3;fill:none}
.selo h1{margin:0;font-size:21px;letter-spacing:-.01em}.selo p{margin:2px 0 0;color:#5a6878}
.valor{margin:14px 26px 4px;padding:18px 20px;border-radius:14px;background:#ecfaf4;border:1px solid #bfe9d7;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
.valor span{color:#0f6b56;font-weight:700}.valor b{font-size:30px;letter-spacing:-.02em;color:#0b3d31}
.tag{display:inline-block;font-size:11.5px;font-weight:800;border-radius:999px;padding:4px 10px;background:#1FBE8C;color:#06231b;letter-spacing:.04em}
.tag.parcial{background:#fde7b0;color:#6b4a00}
.sec{padding:14px 26px 4px}.sec h2{margin:0 0 8px;font-size:11.5px;letter-spacing:.12em;text-transform:uppercase;color:#5a6878}
.dados{display:grid;grid-template-columns:1fr 1fr;gap:10px 18px}.dados div span{display:block;color:#5a6878;font-size:12px}.dados div b{font-size:14.5px}
table{width:100%;border-collapse:collapse}td{padding:9px 0;border-bottom:1px solid #eef1f4;vertical-align:top}td.v{text-align:right;white-space:nowrap;font-weight:700;padding-left:12px}
td small{display:block;color:#5a6878}
.tot td{border:0;padding:5px 0;color:#5a6878}.tot td.v{color:#16202b}.tot tr.g td{font-size:16px;color:#16202b;font-weight:800;padding-top:9px;border-top:2px solid #16202b}
.pe{margin-top:16px;padding:16px 26px 22px;border-top:1px dashed #d5dce3;color:#5a6878;font-size:12px;display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap}
.pe b{color:#16202b;font-family:ui-monospace,Consolas,monospace;letter-spacing:.04em}
@media (max-width:520px){.cab,.selo,.sec,.pe{padding-left:18px;padding-right:18px}.valor{margin-left:18px;margin-right:18px}.valor b{font-size:26px}.dados{gap:10px 12px}}
@media print{@page{size:A4;margin:12mm}body{background:#fff}.barra{display:none}.folha{box-shadow:none;margin:0 auto;border:1px solid #d5dce3}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
</style></head><body>
<div class="barra"><button type="button" id="baixar">Baixar PDF</button><a href="/pedido/${e(r.token)}">Voltar ao pedido</a></div>
<main class="folha">
  <header class="cab"><img src="${logo}" alt="${e(loja)}"><div class="t"><small>COMPROVANTE DE PAGAMENTO</small><b>Pedido #${r.numero}</b></div></header>
  <div class="selo"><div class="ok"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></div>
    <div><h1>${quitado ? "Pagamento confirmado" : "Pagamento parcial confirmado"}</h1><p>${ultimo ? "Recebido em " + dh(ultimo) : "Confirmado pela loja"}</p></div></div>
  <div class="valor"><div><span>Valor pago</span><br><b>${brlS(pago)}</b></div><span class="tag${quitado ? "" : " parcial"}">${quitado ? "PEDIDO QUITADO" : "FALTA " + brlS(falta)}</span></div>
  <section class="sec"><h2>Dados</h2><div class="dados">
    <div><span>Cliente</span><b>${e(txt(p.cliente, 120))}</b></div>
    <div><span>Recebedor</span><b>${e(loja)}</b></div>
    <div><span>Data do pedido</span><b>${p.data ? e(new Date(p.data + "T12:00:00").toLocaleDateString("pt-BR")) : "—"}</b></div>
    <div><span>Previsão de entrega</span><b>${r.prazo ? e(new Date(r.prazo + "T12:00:00").toLocaleDateString("pt-BR")) : "A combinar"}</b></div>
  </div></section>
  <section class="sec"><h2>Pagamentos</h2><table>${pags.map(x => `<tr><td><b>${e(x.forma)}</b><small>${x.em ? dh(x.em) : "Registrado pela loja"}${x.ref ? " · Transação " + e(x.ref) : ""}</small></td><td class="v">${brlS(x.valor)}</td></tr>`).join("")}</table></section>
  <section class="sec"><h2>Itens</h2><table>${p.itens.map(i => `<tr><td>${e(i.descricao)}${i.personalizacao ? `<small>${e(i.personalizacao)}</small>` : ""}<small>${Number(i.quantidade).toLocaleString("pt-BR")} × ${brlS(i.preco_unit)}</small></td><td class="v">${brlS(i.quantidade * i.preco_unit)}</td></tr>`).join("")}</table>
    <table class="tot">${n(p.desconto) > 0 ? `<tr><td>Desconto</td><td class="v">− ${brlS(p.desconto)}</td></tr>` : ""}${n(p.freteCliente) > 0 ? `<tr><td>Frete</td><td class="v">${brlS(p.freteCliente)}</td></tr>` : ""}
      <tr class="g"><td>Total do pedido</td><td class="v">${brlS(total)}</td></tr><tr><td>Pago</td><td class="v">${brlS(pago)}</td></tr><tr><td>Falta pagar</td><td class="v">${brlS(falta)}</td></tr></table></section>
  <footer class="pe"><div>${e(loja)}${contato ? "<br>" + contato : ""}</div><div style="text-align:right">Autenticação <b>${codigo}</b><br>Emitido em ${dh(new Date().toISOString())} · sem valor fiscal</div></footer>
</main>
<script src="/comprovante.js"></script></body></html>`);
});
app.get("/loja/banner/:i/:t", limitePublico, (req, res) => {
  const b = bannersLoja(lojaConfig())[Number(req.params.i)], f = b && (req.params.t === "c" ? b.cel : b.foto);
  if (!f) return res.status(404).end();
  res.set("Cache-Control", "public, max-age=86400");
  res.sendFile(path.join(FOTOS_DIR, f), err => { if (err && !res.headersSent) res.status(404).end(); });
});
app.get("/pedido/:token/foto/:i", limitePublico, (req, res) => {
  const r = pedidoPorToken(req.params.token); if (!r) return res.status(404).end();
  const item = JSON.parse(r.dados).itens[Number(req.params.i)];
  const foto = item && fotoDoItem(item); if (!foto) return res.status(404).end();
  res.set("Cache-Control", "private, max-age=3600");
  res.sendFile(path.join(FOTOS_DIR, foto), err => { if (err && !res.headersSent) res.status(404).end(); });
});
// fotos anexadas ao orçamento, vistas só por quem tem o link do pedido
app.get("/pedido/:token/foto-orc/:i", limitePublico, (req, res) => {
  const r = pedidoPorToken(req.params.token); if (!r) return res.status(404).end();
  const f = (JSON.parse(r.dados).fotosOrc || [])[Number(req.params.i)];
  if (!f || !FOTO_RE.test(f.id || "")) return res.status(404).end();
  res.set("Cache-Control", "private, max-age=3600");
  res.sendFile(path.join(FOTOS_DIR, f.id), err => { if (err && !res.headersSent) res.status(404).end(); });
});
// ---------- link curto do pedido: /p/Ab3xK9Q (7 letras tiradas do token, sem guardar nada a mais) ----------
const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
function codigoCurto(token) {
  let x = BigInt("0x" + crypto.createHash("sha256").update("curto:" + token).digest("hex").slice(0, 16)), s = "";
  for (let i = 0; i < 7; i++) { s += B62[Number(x % 62n)]; x /= 62n; }
  return s;
}
const curtoCache = new Map();
app.get("/p/:c", limitePublico, (req, res) => {
  const c = String(req.params.c); if (!/^[0-9A-Za-z]{7}$/.test(c)) return res.status(404).send("Link não encontrado.");
  let token = curtoCache.get(c);
  if (!token) {
    for (const r of db.prepare("SELECT token FROM pedidos WHERE token IS NOT NULL").all()) { const k = codigoCurto(r.token); curtoCache.set(k, r.token); if (k === c) token = r.token; }
    if (curtoCache.size > 20000) curtoCache.clear();
  }
  if (!token || !pedidoPorToken(token)) return res.status(404).send("Pedido não encontrado. Peça um novo link para a loja.");
  res.redirect(302, "/pedido/" + token);
});
// ---------- foto da prévia no WhatsApp (o painel desenha: foto + número + valor; o servidor só guarda) ----------
function fotoBaseDoPedido(p) { // mesma ordem da prévia: foto do orçamento → foto do produto → última arte
  const orc = (p.fotosOrc || []).find(f => FOTO_RE.test(f.id || "")); if (orc) return orc.id;
  for (const i of p.itens || []) { const f = fotoDoItem(i); if (f) return f; }
  const a = (p.artes || []).slice(-1)[0]; return a && FOTO_RE.test(a.foto || "") ? a.foto : null;
}
function totalDoPedido(p) { return n(p.itens.reduce((s, i) => s + i.quantidade * i.preco_unit, 0) - (p.desconto || 0) + (p.freteCliente || 0)); }
const chavePrevia = (numero, p) => { const f = fotoBaseDoPedido(p); return f ? `v1|${numero}|${totalDoPedido(p).toFixed(2)}|${f}` : null; };
app.get("/api/pedidos/:id/previa", exigeLogin, (req, res) => {
  const r = db.prepare("SELECT numero, dados FROM pedidos WHERE id = ?").get(req.params.id); if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  const p = JSON.parse(r.dados), chave = chavePrevia(r.numero, p);
  res.json({ chave, pronta: !!chave && p.previa?.chave === chave, foto: chave ? fotoBaseDoPedido(p) : null, numero: r.numero, total: totalDoPedido(p), loja: txt(lojaConfig().nome, 80) || "Impressões 3D" });
});
app.post("/api/pedidos/:id/previa", exigeLogin, exigeEdicao, (req, res) => {
  const r = db.prepare("SELECT numero, dados FROM pedidos WHERE id = ?").get(req.params.id); if (!r) return res.status(404).json({ erro: "Pedido não encontrado." });
  const p = JSON.parse(r.dados), { foto, chave } = req.body || {};
  if (!FOTO_RE.test(foto || "") || chave !== chavePrevia(r.numero, p)) return res.status(409).json({ erro: "O pedido mudou. Tente de novo." });
  const velha = p.previa?.foto; p.previa = { foto, chave };
  db.prepare("UPDATE pedidos SET dados = ? WHERE id = ?").run(JSON.stringify(p), req.params.id);
  if (velha && velha !== foto) apagaFoto(velha);
  res.json({ ok: true });
});
app.get("/pedido/:token/previa.jpg", limitePublico, (req, res) => {
  const r = pedidoPorToken(req.params.token); if (!r) return res.status(404).end();
  const f = JSON.parse(r.dados).previa?.foto; if (!FOTO_RE.test(f || "")) return res.status(404).end();
  res.set("Cache-Control", "public, max-age=300");
  res.sendFile(path.join(FOTOS_DIR, f), err => { if (err && !res.headersSent) res.status(404).end(); });
});
app.get("/pedido/:token", limitePublico, (req, res) => {
  const r = pedidoPorToken(req.params.token);
  if (!r) return res.status(404).send("Pedido não encontrado. Peça um novo link para a loja.");
  const p = JSON.parse(r.dados), L = lojaConfig();
  const total = p.itens.reduce((s, i) => s + i.quantidade * i.preco_unit, 0) - (p.desconto || 0) + (p.freteCliente || 0);
  const k = p.itens.findIndex(i => fotoDoItem(i));
  const previaOk = !!p.previa?.chave && p.previa.chave === chavePrevia(r.numero, p);
  res.set("Cache-Control", "no-store");
  res.type("html").send(paginaComMeta("pedido.html", {
    ...(previaOk ? { imagemTam: 1080 } : {}),
    titulo: `Pedido #${r.numero} · ${brlS(total)}`, // o valor no título aparece em negrito na prévia do WhatsApp
    descricao: p.itens.map(i => `${i.quantidade}× ${i.descricao}`).join(", ").slice(0, 150) + ` · ${txt(L.nome, 80) || "Impressões 3D"}`,
    imagem: previaOk ? `${origemUrl(req)}/pedido/${r.token}/previa.jpg?v=${p.previa.foto.slice(0, 8)}`
      : (p.fotosOrc || []).length ? `${origemUrl(req)}/pedido/${r.token}/foto-orc/0` : k >= 0 ? `${origemUrl(req)}/pedido/${r.token}/foto/${k}`
      : (p.artes || []).length ? `${origemUrl(req)}/aprovacao/${r.token}/arte/${p.artes[p.artes.length - 1].v}` : null,
  }));
});

// ---------- páginas de links e QR codes dinâmicos (módulo separado: paginas.js) ----------
require("./paginas")({ app, db, exigeLogin, exigeEdicao, rateLimit, QRCode, FOTOS_DIR, FOTO_RE, pixPayload, semFormula, origemUrl, path, lojaConfig,
  produtosPublicos, linkProduto: (...a) => linkProduto(...a) });

// ---------- sistemas vendidos pela 8ON (Urna CIPA e Canal de Denúncia): liberar clientes (módulo separado: sistemas.js) ----------
const sisVendas = require("./sistemas")({ app, db, exigeLogin, exigeAdmin, mpApi, mpLigado: () => !!MP_TOKEN });

// catálogo na raiz do site; o endereço antigo /catalogo continua funcionando (redireciona com o ?p= / ?cupom=)
app.get("/catalogo", (req, res) => { const q = req.originalUrl.indexOf("?"); res.redirect(301, "/" + (q >= 0 ? req.originalUrl.slice(q) : "")); });
// painel (login) em /admin
app.get(["/admin", "/admin/"], (req, res) => res.sendFile(path.join(__dirname, "public", "index.html"), { headers: { "Cache-Control": "no-cache" } }));

// página de links do Instagram (bio): sites, impressão 3D, vídeo e WhatsApp
app.get(["/links", "/links/"], (req, res) => {
  res.type("html").send(paginaComMeta("links.html", { titulo: "8ON · Sites, impressão 3D e vídeo",
    descricao: "Sites e landing pages, catálogo de impressão 3D, vídeo e marketing. Peças personalizadas sob encomenda para empresas.",
    imagem: origemUrl(req) + "/img-links/8on-og.jpg" }));
});
// link do produto com cara de página (o Mercado Livre não aceita ?p=): /produto/<id>/<nome-do-produto>
const slugNome = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 70) || "produto";
const linkProduto = (o, id, nome) => `${o}/produto/${encodeURIComponent(id)}/${slugNome(nome)}`;
// link curto do produto para compartilhar: /c/<começo do id> (o menor começo que não repete entre os produtos do catálogo, mín. 5)
// O catálogo gera o código no navegador (codCurto em catalogo.js); aqui vale o começo que achar um produto só.
app.get(["/", "/produto/:id", "/produto/:id/:slug", "/c/:cod"], (req, res) => {
  const pubs = req.params.cod ? produtosPublicos() : null;
  const cod = String(req.params.cod || "").toLowerCase();
  const id = cod ? (pubs.filter(y => y.id.toLowerCase().startsWith(cod)).length === 1 ? pubs.find(y => y.id.toLowerCase().startsWith(cod)).id : "") : String(req.params.id || req.query.p || "");
  const x = id ? (pubs || produtosPublicos()).find(y => y.id === id) : null;
  if ((req.params.id || req.params.cod) && !x) return res.redirect(302, "/"); // produto saiu do catálogo: mostra a vitrine
  const L = lojaConfig(), loja = txt(L.nome, 80) || "Impressões 3D";
  const o = origemUrl(req), fotos = x && x.foto ? [x.foto, ...(x.p.fotosExtra || [])].map(f => `${o}/fotos-publicas/${f}`) : [];
  const desc = x ? txt(x.p.descricaoCatalogo, 400) || `Peça impressa em 3D da ${loja}` : "";
  res.type("html").send(paginaComMeta("catalogo.html", x
    ? { titulo: `${x.p.nome} · ${brlS(x.p.precoCatalogo)}`, descricao: desc.slice(0, 180), imagem: fotos[0] || null,
        tituloPagina: `${x.p.nome} · ${loja}`, preco: n(x.p.precoCatalogo), canonico: linkProduto(o, x.id, x.p.nome),
        ficha: { "@context": "https://schema.org", "@type": "Product", name: x.p.nome, description: desc, sku: x.id,
          ...(fotos.length ? { image: fotos } : {}), ...(x.p.categoria ? { category: txt(x.p.categoria, 80) } : {}),
          brand: { "@type": "Brand", name: loja }, material: "Impressão 3D",
          url: linkProduto(o, x.id, x.p.nome),
          offers: { "@type": "Offer", url: linkProduto(o, x.id, x.p.nome), price: n(x.p.precoCatalogo).toFixed(2), priceCurrency: "BRL",
            availability: "https://schema.org/InStock", itemCondition: "https://schema.org/NewCondition" } } }
    : { titulo: `${loja} · Catálogo`, descricao: txt(L.sobre, 180) || "Peças impressas em 3D sob encomenda e à pronta entrega." }));
});

// ---------- páginas ----------
// sem cache longo: depois de um deploy o navegador sempre pega a versão nova (usa ETag para não baixar à toa)
app.use(express.static(path.join(__dirname, "public"), { index: false, setHeaders: res => res.setHeader("Cache-Control", "no-cache") }));
app.use("/api", (req, res) => res.status(404).json({ erro: "Rota não encontrada." }));
app.use((err, req, res, next) => {
  if (err.status >= 400 && err.status < 500 && !res.headersSent) return res.status(err.status).json({ erro: "Pedido inválido." }); // JSON quebrado ou grande demais
  console.error(err);
  if (res.headersSent) return next(err);
  if (req.path.startsWith("/api")) return res.status(500).json({ erro: "Erro no servidor." });
  res.status(500).send("Erro no servidor.");
});

app.listen(PORT, HOST, () => console.log(`Precificador 3D rodando em http://${HOST}:${PORT}`));
