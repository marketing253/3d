/* Página do cliente: /fatura/<token>. Passo 1 aceita o contrato, passo 2 paga por Pix ou boleto. */
(() => {
  "use strict";
  const token = location.pathname.split("/")[2] || "";
  const api = "/api/fatura/" + encodeURIComponent(token);
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const brl = v => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const dataBR = d => d ? d.slice(0, 10).split("-").reverse().join("/") : "";
  const dataHora = iso => new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
  let st = null, aba = "pix", espera = null;

  async function chama(metodo, url, corpo) {
    const r = await fetch(url, { method: metodo, headers: corpo ? { "Content-Type": "application/json" } : {}, body: corpo ? JSON.stringify(corpo) : undefined });
    let d = null; try { d = await r.json(); } catch {}
    if (!r.ok) throw new Error(d?.erro || "Algo deu errado. Tente de novo.");
    return d;
  }
  async function carrega() {
    try { st = await chama("GET", api); render(); }
    catch (e) { $("#app").innerHTML = `<p class="aviso">${esc(e.message)} Peça um novo link para a 8ON.</p>`; }
  }

  function render() {
    const s = st;
    document.title = `${s.sistema} · ${s.empresa}`;
    $("#topoVal").innerHTML = `<small>${esc(s.sistema)}</small><b>${brl(s.valor)}</b><span>${esc(s.ciclo)} · vence ${dataBR(s.vencimento)}</span>`;
    $("#rodape").textContent = `${s.contratada}${s.telefone ? " · dúvidas: " + s.telefone : ""}`;
    if (s.status === "pago") return pago();
    if (s.status !== "pendente") { $("#app").innerHTML = `<p class="aviso">Esta cobrança foi cancelada. Fale com a 8ON para receber uma nova.</p>`; return; }
    const r = s.resumo, ac = s.aceite;
    $("#app").innerHTML = `
      <div><h1>${esc(s.empresa)}</h1><p class="sub">Licença ${esc(s.artigo)} ${esc(s.sistema)}${s.vencido ? " · <b>vencida em " + dataBR(s.vencimento) + "</b>" : ""}</p></div>
      <section class="bloco ${ac ? "feito" : ""}">
        <div class="passo"><span class="n">${ac ? "✓" : "1"}</span><h2>Contrato</h2></div>
        ${ac ? `<p class="sub">Aceito por <b>${esc(ac.nome)}</b>${ac.cargo ? ", " + esc(ac.cargo) : ""} em ${dataHora(ac.em)}. <a href="/fatura/${encodeURIComponent(token)}/contrato.pdf" target="_blank" rel="noopener">Ver contrato</a></p>` : `
        <ul class="resumo">
          <li>Prazo mínimo de <b>${r.prazoMinimo} meses</b>, contados do primeiro pagamento.</li>
          <li>Depois, renova sozinho a cada ${r.renovacao > 1 ? r.renovacao + " meses" : "mês"} enquanto os pagamentos estiverem em dia.</li>
          ${r.multa != null ? `<li>Saída antes de ${r.prazoMinimo} meses: multa de <b>${r.multa}%</b> sobre as mensalidades que faltarem.</li>` : `<li>Saída antes de ${r.prazoMinimo} meses: o valor pago não é devolvido.</li>`}
          <li>Depois do prazo mínimo, qualquer parte encerra com ${r.avisoDias} dias de aviso, sem multa.</li>
        </ul>
        <p><a href="/fatura/${encodeURIComponent(token)}/contrato.pdf" target="_blank" rel="noopener">Ler o contrato completo (PDF)</a></p>
        <form id="fAceite" autocomplete="on">
          <div class="campos">
            <label class="f todo">Nome completo de quem aceita<input type="text" id="aNome" autocomplete="name" maxlength="120" required></label>
            <label class="f">CPF<input inputmode="numeric" id="aCpf" maxlength="14" placeholder="000.000.000-00" required></label>
            <label class="f">Cargo<input type="text" id="aCargo" maxlength="80" placeholder="Ex.: Gerente de RH"></label>
          </div>
          <label class="chk"><input type="checkbox" id="aOk"> <span>Li e aceito o contrato em nome de <b>${esc(s.empresa)}</b>.</span></label>
          <button class="largo" type="submit" id="aBtn" disabled>Aceitar contrato</button>
          <p class="sub" style="font-size:12.5px;margin-top:8px">Ficam registrados o nome, o CPF, a data, a hora e o endereço IP deste aceite.</p>
          <p class="erro" id="aErro" hidden></p>
        </form>`}
      </section>
      <section class="bloco" ${ac ? "" : 'aria-disabled="true" style="opacity:.55"'}>
        <div class="passo"><span class="n">2</span><h2>Pagamento</h2></div>
        ${ac ? pagamento() : `<p class="sub">Aceite o contrato para ver o Pix e o boleto.</p>`}
      </section>`;
    if (!ac) ligaAceite(); else ligaPagamento();
  }

  function pagamento() {
    const s = st, temPix = s.pixDisponivel || s.pix, temBol = !!s.boleto;
    if (!temPix && !temBol) return `<p class="sub">Forma de pagamento indisponível no momento. Fale com a 8ON.</p>`;
    if (!temPix) aba = "boleto"; else if (!temBol) aba = "pix";
    return `${temPix && temBol ? `<div class="abas" role="tablist"><button type="button" role="tab" data-aba="pix" aria-selected="${aba === "pix"}">Pix</button><button type="button" role="tab" data-aba="boleto" aria-selected="${aba === "boleto"}">Boleto</button></div>` : ""}
      <div id="pagCorpo">${aba === "pix" ? corpoPix() : corpoBoleto()}</div><p class="erro" id="pErro" hidden></p>`;
  }
  function corpoPix() {
    const p = st.pix;
    if (!p) return `<p class="sub" style="margin-bottom:10px">O Pix confirma na hora e a licença renova sozinha.</p><button class="largo" type="button" id="gerarPix">Gerar Pix de ${brl(st.valor)}</button>`;
    return `<div class="qr">${p.svg}</div>
      <p class="sub" style="margin-bottom:6px">Ou use o Pix copia e cola:</p>
      <div class="cod"><code id="pixCod">${esc(p.copia)}</code><button type="button" class="sec" data-copia="pixCod">Copiar</button></div>
      <div class="espera"><i></i> Aguardando o pagamento. Esta página atualiza sozinha.</div>`;
  }
  function corpoBoleto() {
    const b = st.boleto;
    return `<p class="sub" style="margin-bottom:10px">O boleto leva até 3 dias úteis para compensar. Depois disso a licença renova sozinha.</p>
      <a class="btn largo" href="${esc(b.link)}" target="_blank" rel="noopener">Abrir boleto</a>
      ${b.linha ? `<p class="sub" style="margin:12px 0 6px">Linha digitável:</p><div class="cod"><code id="linhaCod">${esc(b.linha)}</code><button type="button" class="sec" data-copia="linhaCod">Copiar</button></div>` : ""}`;
  }

  function ligaAceite() {
    const ok = $("#aOk"), btn = $("#aBtn"), cpf = $("#aCpf");
    ok.onchange = () => { btn.disabled = !ok.checked; };
    cpf.oninput = () => { const d = cpf.value.replace(/\D/g, "").slice(0, 11); cpf.value = d.replace(/(\d{3})(\d)/, "$1.$2").replace(/(\d{3})(\d)/, "$1.$2").replace(/(\d{3})(\d{1,2})$/, "$1-$2"); };
    $("#fAceite").onsubmit = async ev => {
      ev.preventDefault(); const er = $("#aErro"); er.hidden = true;
      btn.disabled = true; btn.textContent = "Registrando…";
      try { st = await chama("POST", api + "/aceite", { nome: $("#aNome").value, cpf: cpf.value, cargo: $("#aCargo").value, concordo: ok.checked }); render(); }
      catch (e) { er.textContent = e.message; er.hidden = false; btn.disabled = !ok.checked; btn.textContent = "Aceitar contrato"; }
    };
  }
  function ligaPagamento() {
    document.querySelectorAll("[data-aba]").forEach(b => b.onclick = () => { aba = b.dataset.aba; render(); });
    document.querySelectorAll("[data-copia]").forEach(b => b.onclick = () => {
      const t = $("#" + b.dataset.copia).textContent;
      navigator.clipboard.writeText(t).then(() => { b.textContent = "Copiado ✓"; setTimeout(() => { b.textContent = "Copiar"; }, 1800); },
        () => { const r = document.createRange(); r.selectNodeContents($("#" + b.dataset.copia)); getSelection().removeAllRanges(); getSelection().addRange(r); });
    });
    const g = $("#gerarPix");
    if (g) g.onclick = async () => {
      g.disabled = true; g.textContent = "Gerando…";
      try { st = await chama("POST", api + "/pix"); render(); }
      catch (e) { const er = $("#pErro"); er.textContent = e.message; er.hidden = false; g.disabled = false; g.textContent = `Gerar Pix de ${brl(st.valor)}`; }
    };
    clearInterval(espera);
    if (st.pix && aba === "pix") espera = setInterval(async () => {
      if (document.hidden) return;
      try { const n = await chama("GET", api); if (n.status !== st.status) { st = n; clearInterval(espera); render(); } } catch {}
    }, 6000);
  }

  function pago() {
    clearInterval(espera);
    $("#app").innerHTML = `<div class="pago"><div class="ok">✓</div><h1>Pagamento confirmado</h1>
      <p class="sub" style="margin-top:6px">${brl(st.valor)}${st.pagoVia ? " por " + (st.pagoVia === "pix" ? "Pix" : "boleto") : ""}. ${st.validadeNova ? `A licença ${esc(st.artigo)} ${esc(st.sistema)} está ativa até <b>${dataBR(st.validadeNova)}</b>.` : "A licença foi renovada."}</p>
      <p style="margin-top:14px"><a href="/fatura/${encodeURIComponent(token)}/contrato.pdf" target="_blank" rel="noopener">Ver contrato</a></p></div>`;
  }

  carrega();
})();
