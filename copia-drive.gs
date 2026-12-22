/**
 * Backup do Precificador 8ON no Google Drive.
 * Todo dia, de madrugada, busca o banco de dados e as fotos novas e guarda na pasta "Backup Precificador 8ON".
 *
 * Para ligar: escolha a função "instalar" no alto da tela, clique em Executar e autorize.
 * A chave abaixo permite baixar os dados da loja: não compartilhe este script nem a pasta.
 */
var ENDERECO = "__ENDERECO__";
var CHAVE = "__CHAVE__";
var PASTA = "Backup Precificador 8ON";
var LIMITE_MS = 4 * 60 * 1000; // o Google encerra o script em 6 minutos; o que faltar continua sozinho depois

function instalar() {
  apagaAgendamentos_(["copiar", "continuar"]);
  ScriptApp.newTrigger("copiar").timeBased().everyDays(1).atHour(3).create();
  copiar();
}

function copiar() { executa_(true); }
function continuar() { executa_(false); }

function executa_(comBanco) {
  var trava = LockService.getScriptLock();
  if (!trava.tryLock(1000)) return; // já tem uma cópia em andamento
  var inicio = Date.now(), novas = 0, faltam = 0;
  try {
    apagaAgendamentos_(["continuar"]);
    var raiz = pastaRaiz_();
    if (comBanco) copiaBanco_(subpasta_(raiz, "banco"));

    var fotos = subpasta_(raiz, "fotos"), tem = {}, it = fotos.getFiles();
    while (it.hasNext()) tem[it.next().getName()] = true;
    var lista = JSON.parse(busca_("/api/copia/lista").getContentText()).fotos;
    var pend = lista.filter(function (n) { return !tem[n]; });
    while (pend.length && Date.now() - inicio < LIMITE_MS) {
      var lote = pend.splice(0, 8);
      var resp = UrlFetchApp.fetchAll(lote.map(function (n) { return pedido_("/api/copia/foto/" + n); }));
      for (var i = 0; i < lote.length; i++) {
        var st = resp[i].getResponseCode();
        if (st === 404) continue; // foto apagada no meio do caminho
        if (st !== 200) throw new Error("Foto " + lote[i] + ": resposta " + st);
        fotos.createFile(resp[i].getBlob().setName(lote[i]));
        novas++;
      }
    }
    faltam = pend.length;
    if (faltam) ScriptApp.newTrigger("continuar").timeBased().after(60 * 1000).create();
    avisa_({ ok: true, banco: comBanco, novas: novas, faltam: faltam });
    Logger.log("Cópia feita. Fotos novas: " + novas + (faltam ? ". Faltam " + faltam + ": continuo sozinho em instantes." : "."));
  } catch (e) {
    try { avisa_({ ok: false, erro: String(e.message || e) }); } catch (x) {}
    throw e; // o Google manda um e-mail quando a cópia agendada falha
  } finally {
    trava.releaseLock();
  }
}

function copiaBanco_(pasta) {
  var r = busca_("/api/copia/banco"), h = r.getHeaders(), blob = r.getBlob();
  var soma = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, blob.getBytes())
    .map(function (b) { return ("0" + (b & 255).toString(16)).slice(-2); }).join("");
  if (soma !== (h["X-Copia-Sha256"] || h["x-copia-sha256"])) throw new Error("O banco chegou incompleto. A próxima cópia tenta de novo.");
  var nome = "precificador-" + Utilities.formatDate(new Date(), "America/Sao_Paulo", "yyyy-MM-dd") + ".db.gz";
  var antigos = [], it = pasta.getFilesByName(nome);
  while (it.hasNext()) antigos.push(it.next());
  pasta.createFile(blob.setName(nome));
  antigos.forEach(function (f) { f.setTrashed(true); });

  // guarda os últimos 30 dias e a primeira cópia de cada um dos últimos 12 meses; o resto vai para a lixeira
  var todos = [], arqs = pasta.getFiles();
  while (arqs.hasNext()) { var f = arqs.next(); if (/^precificador-\d{4}-\d{2}-\d{2}\.db\.gz$/.test(f.getName())) todos.push(f); }
  todos.sort(function (a, b) { return a.getName() < b.getName() ? -1 : 1; });
  var meses = {}, primeiros = [];
  todos.forEach(function (f) { var m = f.getName().slice(13, 20); if (!meses[m]) { meses[m] = true; primeiros.push(f.getName()); } });
  primeiros = primeiros.slice(-12);
  todos.slice(0, -30).forEach(function (f) { if (primeiros.indexOf(f.getName()) < 0) f.setTrashed(true); });
}

function pastaRaiz_() {
  var p = PropertiesService.getScriptProperties(), id = p.getProperty("pasta");
  if (id) { try { var f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) {} }
  var nova = DriveApp.createFolder(PASTA);
  p.setProperty("pasta", nova.getId());
  return nova;
}
function subpasta_(pai, nome) { var it = pai.getFoldersByName(nome); return it.hasNext() ? it.next() : pai.createFolder(nome); }
function pedido_(caminho) { return { url: ENDERECO + caminho, headers: { Authorization: "Bearer " + CHAVE }, muteHttpExceptions: true }; }
function busca_(caminho) {
  var o = pedido_(caminho), r = UrlFetchApp.fetch(o.url, o), st = r.getResponseCode();
  if (st === 401) throw new Error("A chave não vale mais. Gere um script novo no painel (Minha conta > Backup) e cole no lugar deste.");
  if (st !== 200) throw new Error("O sistema respondeu " + st + " em " + caminho);
  return r;
}
function avisa_(dados) {
  var o = pedido_("/api/copia/feito");
  o.method = "post"; o.contentType = "application/json"; o.payload = JSON.stringify(dados);
  UrlFetchApp.fetch(o.url, o);
}
function apagaAgendamentos_(nomes) {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (nomes.indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t); });
}
