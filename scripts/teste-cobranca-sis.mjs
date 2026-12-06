// Teste de ponta a ponta da cobrança dos sistemas: canal real + painel 3d + Mercado Pago falso + SMTP falso.
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const DOC = "C:/Users/User/OneDrive/Documentos";
const TMP = "C:/Users/User/AppData/Local/Temp/claude/s/087272762904/scratchpad/cob-teste";
fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP + "/canal", { recursive: true }); fs.mkdirSync(TMP + "/prec", { recursive: true });
const CHAVE = "chave-teste-cobranca-0123456789abcdef";
let ok = 0, falhas = 0;
const t = (nome, cond, extra = "") => { if (cond) { ok++; console.log("ok   " + nome); } else { falhas++; console.log("FALHA " + nome + " " + extra); } };

// --- Mercado Pago falso
const pagamentos = {}; let ultimoCorpo = null, n = 1000;
const mp = http.createServer((req, res) => {
  let b = ""; req.on("data", c => b += c); req.on("end", () => {
    res.setHeader("Content-Type", "application/json");
    if (req.method === "POST" && req.url === "/v1/payments") {
      ultimoCorpo = JSON.parse(b); const id = ++n;
      pagamentos[id] = { id, status: "pending", external_reference: ultimoCorpo.external_reference,
        transaction_details: { external_resource_url: "https://mp.example/boleto/" + id, digitable_line: "23790.00000 00000.000000 00000.000000 1 00000000059900" } };
      return res.end(JSON.stringify(pagamentos[id]));
    }
    const m = /^\/v1\/payments\/(\d+)$/.exec(req.url);
    if (req.method === "GET" && m && pagamentos[m[1]]) return res.end(JSON.stringify(pagamentos[m[1]]));
    res.statusCode = 404; res.end("{}");
  });
}).listen(3991);

// --- SMTP falso (só guarda as mensagens)
const emails = [];
net.createServer(s => {
  let dados = false, buf = "", msg = "";
  s.on("error", () => {}); s.write("220 teste\r\n");
  s.on("data", d => {
    buf += d.toString("latin1");
    let i;
    while ((i = buf.indexOf("\r\n")) >= 0 || (dados && buf.length)) {
      if (dados) {
        const fim = buf.indexOf("\r\n.\r\n");
        if (fim < 0) break;
        msg = buf.slice(0, fim); buf = buf.slice(fim + 5); dados = false; emails.push(msg); msg = ""; s.write("250 ok\r\n"); continue;
      }
      const linha = buf.slice(0, i); buf = buf.slice(i + 2);
      const cmd = linha.slice(0, 4).toUpperCase();
      if (cmd === "EHLO" || cmd === "HELO") s.write("250-teste\r\n250 AUTH PLAIN\r\n");
      else if (cmd === "AUTH") s.write("235 ok\r\n");
      else if (cmd === "DATA") { dados = true; s.write("354 vai\r\n"); }
      else if (cmd === "QUIT") { s.write("221 tchau\r\n"); s.end(); }
      else s.write("250 ok\r\n");
    }
  });
}).listen(2526);

// --- usuário admin no banco do painel
const req3d = createRequire(DOC + "/3d/package.json");
const bcrypt = req3d("bcryptjs");

function sobe(cmd, args, env, porta) {
  const p = spawn(cmd, args, { cwd: DOC, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  p.stderr.on("data", d => { const s = d.toString(); process.stderr.write("[" + porta + "] " + s); });
  p.stdout.on("data", d => process.stderr.write("[" + porta + " out] " + d));
  p.on("exit", (c, sig) => console.log("[" + porta + "] saiu", c, sig));
  return p;
}
async function espera(url) { for (let i = 0; i < 60; i++) { try { await fetch(url); return; } catch {} await new Promise(r => setTimeout(r, 250)); } throw new Error("não subiu " + url); }

const canal = sobe("node", ["canal-denuncia/server/index.js"], { PORT: "3598", DATA_DIR: TMP + "/canal", CANAL_CENTRAL_CHAVE: CHAVE, SUPER_SENHA: "x-super-teste" }, 3598);
const prec = sobe("node", ["3d/server.js"], { PORT: "3013", DATA_DIR: TMP + "/prec", COOKIE_SECURE: "false", MP_ACCESS_TOKEN: "TEST-falso", MP_API_URL: "http://127.0.0.1:3991",
  SMTP_HOST: "127.0.0.1", SMTP_PORT: "2526", SMTP_USER: "u", SMTP_PASS: "p", SMTP_FROM: "cobranca@8on.example", PUBLIC_URL: "", SIS_SEM_CONFERENCIA: "1" }, 3013);
const fim = async code => { await new Promise(r => setTimeout(r, 800)); canal.kill(); prec.kill(); mp.close(); console.log(`\n${ok} ok, ${falhas} falha(s)`); process.exit(code ?? (falhas ? 1 : 0)); };
try {
  await espera("http://127.0.0.1:3598/"); await espera("http://127.0.0.1:3013/");
  const Db = req3d("better-sqlite3"); const db = new Db(TMP + "/prec/" + fs.readdirSync(TMP + "/prec").find(f => f.endsWith(".db") || f.endsWith(".sqlite")));
  db.prepare("INSERT INTO usuarios (usuario, nome, senha_hash, papel) VALUES (?, ?, ?, 'admin')").run("adm", "Adm", bcrypt.hashSync("senha-teste-123", 4));
  let cookie = "";
  const api = async (metodo, url, corpo) => {
    const t0 = Date.now(); console.log("->", metodo, url);
    const r = await fetch("http://127.0.0.1:3013" + url, { method: metodo, headers: { "Content-Type": "application/json", Cookie: cookie }, body: corpo ? JSON.stringify(corpo) : undefined });
    const sc = r.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
    const tipo = r.headers.get("content-type") || ""; console.log("<-", r.status, Date.now() - t0, "ms");
    return { status: r.status, tipo, corpo: tipo.includes("json") ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  t("login", (await api("POST", "/api/login", { usuario: "adm", senha: "senha-teste-123" })).status === 200);
  t("conexão canal", (await api("PUT", "/api/sis/canal/conexao", { url: "http://127.0.0.1:3598", chave: CHAVE })).status === 200);

  const cfg = await api("GET", "/api/siscob/config");
  t("config: mp e email ligados", cfg.corpo.mp === true && cfg.corpo.email === true, JSON.stringify(cfg.corpo));
  t("config: CNPJ inválido recusado", (await api("PUT", "/api/siscob/config", { razao: "8ON", cnpj: "11111111111111" })).status === 422);
  t("config: salva", (await api("PUT", "/api/siscob/config", { razao: "8ON Digital Ltda", cnpj: "11.444.777/0001-61", endereco: "Rua Teste, Centro, Curitiba/PR", cidade: "Curitiba/PR", email: "contato@8on.example", telefone: "(41) 0000-0000" })).corpo.contratada?.cnpj === "11444777000161");

  // cadastro sem dados de cobrança + gerar: cliente salvo, aviso do que falta
  const incompleto = await api("POST", "/api/sis/canal/clientes", { slug: "semdados", nome: "Sem Dados", admin: { nome: "A", email: "a@x.example" }, valor: "100", gerarCobranca: true });
  t("cadastro incompleto salva e avisa", incompleto.status === 200 && /falta: razão social/.test(incompleto.corpo.aviso), JSON.stringify(incompleto.corpo.aviso));

  // cadastro completo com cobrança automática
  const novo = await api("POST", "/api/sis/canal/clientes", { slug: "transvale", nome: "Transvale", admin: { nome: "Maria", email: "maria@transvale.example" }, contato: "Maria Souza",
    valor: "599,90", ciclo: "mensal", razao: "Transvale Transportes Ltda", doc: "11.222.333/0001-81", emailCob: "Financeiro@Transvale.example", cep: "80010-000", rua: "Rua XV de Novembro",
    numero: "100", bairro: "Centro", cidade: "Curitiba", uf: "pr", gerarCobranca: true, validade: "2026-12-10" });
  t("cadastro com cobrança: 200", novo.status === 200, JSON.stringify(novo.corpo).slice(0, 300));
  t("cadastro: acesso do admin veio", !!novo.corpo.acesso?.senha);
  t("cadastro: boleto criado", novo.corpo.cobranca?.status === "pendente" && /mp\.example\/boleto/.test(novo.corpo.cobranca.link), JSON.stringify(novo.corpo.aviso));
  t("MP: boleto bradesco com CNPJ e endereço", ultimoCorpo?.payment_method_id === "bolbradesco" && ultimoCorpo.payer.identification.type === "CNPJ" && ultimoCorpo.payer.identification.number === "11222333000181" && ultimoCorpo.payer.address.federal_unit === "PR" && ultimoCorpo.payer.address.zip_code === "80010000");
  t("MP: valor e referência", ultimoCorpo?.transaction_amount === 599.9 && /^sis:canal:transvale:[0-9a-f-]{36}$/.test(ultimoCorpo.external_reference));
  t("MP: vencimento com fuso de Brasília", /T23:59:59\.000-03:00$/.test(ultimoCorpo?.date_of_expiration || ""));
  await new Promise(r => setTimeout(r, 300));
  const mail = emails.at(-1) || "";
  t("e-mail enviado ao financeiro", /To: financeiro@transvale\.example/i.test(mail), mail.slice(0, 200));
  t("e-mail com contrato PDF anexo", /Contrato-Canal-de-Denuncia-transvale\.pdf/.test(mail) && /application\/pdf/.test(mail));
  t("e-mail com link do boleto", /mp\.example\/boleto/.test(mail.replace(/=\r\n/g, "")));
  t("dados comerciais guardados", (await api("GET", "/api/sis/canal")).corpo.clientes.find(c => c.slug === "transvale")?.comercial?.uf === "PR");

  // segundo boleto com um em aberto: recusado
  t("não gera dois boletos em aberto", (await api("POST", "/api/sis/canal/clientes/transvale/cobranca", {})).status === 409);

  // contrato PDF pela rota
  const pdf = await api("GET", "/api/sis/canal/clientes/transvale/contrato.pdf");
  t("contrato PDF pela rota", pdf.status === 200 && pdf.tipo === "application/pdf" && pdf.corpo.slice(0, 4).toString() === "%PDF");

  // reenviar
  const lista = await api("GET", "/api/sis/canal/clientes/transvale/cobrancas");
  const cob = lista.corpo.cobrancas[0];
  const antes = emails.length;
  t("reenviar", (await api("POST", `/api/sis/canal/cobrancas/${cob.id}/reenviar`, { contrato: false })).status === 200 && emails.length === antes + 1);

  // webhook: pagamento ainda pendente não renova
  await api("POST", `/api/mp/webhook?data.id=${cob.mp_id}&type=payment`, { type: "payment", data: { id: cob.mp_id } });
  t("pendente continua pendente", (await api("GET", "/api/sis/canal/clientes/transvale/cobrancas")).corpo.cobrancas[0].status === "pendente");

  // aprovado: renova 1 mês a partir da validade (10/12/2026 -> 10/01/2027)
  pagamentos[cob.mp_id].status = "approved";
  const wh = await api("POST", `/api/mp/webhook?data.id=${cob.mp_id}&type=payment`, { type: "payment", data: { id: cob.mp_id } });
  t("webhook 200", wh.status === 200);
  const depois = (await api("GET", "/api/sis/canal/clientes/transvale/cobrancas")).corpo.cobrancas[0];
  t("cobrança paga", depois.status === "pago" && depois.validade_nova === "2027-01-10", JSON.stringify(depois));
  const cli = (await api("GET", "/api/sis/canal")).corpo.clientes.find(c => c.slug === "transvale");
  t("licença renovada no canal", cli.validade === "2027-01-10" && cli.status === "ativo", JSON.stringify({ v: cli.validade, s: cli.status }));
  await new Promise(r => setTimeout(r, 300));
  t("e-mail de pagamento confirmado", /Pagamento confirmado/.test(emails.at(-1) || "") || emails.some(e => /Subject: =\?UTF-8\?Q\?Pagamento_confirmado|Pagamento confirmado/i.test(e)));

  // aviso repetido não renova de novo
  await api("POST", `/api/mp/webhook?data.id=${cob.mp_id}&type=payment`, { type: "payment", data: { id: cob.mp_id } });
  t("aviso repetido não renova duas vezes", (await api("GET", "/api/sis/canal")).corpo.clientes.find(c => c.slug === "transvale").validade === "2027-01-10");

  // depois de pago, pode gerar o próximo
  const prox = await api("POST", "/api/sis/canal/clientes/transvale/cobranca", { contrato: false });
  t("próximo boleto depois do pago", prox.status === 200 && prox.corpo.cobranca.status === "pendente");

  // referência de pedido comum continua indo para orders (não quebra o fluxo antigo)
  t("webhook de order inexistente não derruba", [200, 500].includes((await api("POST", "/api/mp/webhook?data.id=ORD123&type=order", { type: "order", data: { id: "ORD123" } })).status));
  // sem login
  cookie = "";
  t("rotas exigem login", (await api("GET", "/api/siscob/config")).status === 401 && (await api("GET", "/api/sis/canal/clientes/transvale/contrato.pdf")).status === 401);
  fs.writeFileSync(TMP + "/contrato-rota.pdf", pdf.corpo);
} catch (e) { console.error(e); falhas++; try { const D = req3d("better-sqlite3"); const d = new D(TMP + "/prec/" + fs.readdirSync(TMP + "/prec").find(f => /.(db|sqlite)$/.test(f))); console.log(d.prepare("SELECT status, mp_id, link, erro, enviado_em FROM sis_cobrancas").all()); console.log("emails", emails.length, "mp", JSON.stringify(ultimoCorpo)?.slice(0,120)); } catch (x) { console.log(x.message); } }
await fim();
