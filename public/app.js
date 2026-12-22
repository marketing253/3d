(function(){
"use strict";
const $=s=>document.querySelector(s);
const brl=v=>v==null||!isFinite(v)?"—":v.toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
const pct=v=>v==null||!isFinite(v)?"—":(v*100).toLocaleString("pt-BR",{maximumFractionDigits:1})+"%";
const num=v=>{const n=parseFloat(v);return isFinite(n)?n:0};
const uid=()=>Math.random().toString(36).slice(2,10);
const safeUrl=u=>{try{const x=new URL(String(u||"").trim());return /^https?:$/.test(x.protocol)?x.href:null}catch(e){return null}};
const fotoSrc=p=>p&&p.fotoId?"/fotos/"+encodeURIComponent(p.fotoId):null;
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

const DEFAULTS={
  tarifaKwh:0.90, consumoW:100, valorImpressora:4500, vidaUtilH:5000, manutencaoH:0.30,
  falhaPct:10, maoObraH:20, impostoPct:0, margemPct:40,
  loja:{nome:"",whatsapp:"",instagram:"",pagamento:"Pix, cartão ou dinheiro",prazoDias:5,horasDia:16,sobre:"",metaLucro:0,pixChave:"",pixNome:"",pixCidade:""},
  kits:[], cupons:[], manutencao:null, impressoras:null,
  filamentos:[
    {id:"pla-nac",nome:"PLA Básico nacional",precoKg:95},
    {id:"pla-matte",nome:"PLA Matte",precoKg:115},
    {id:"pla-bambu",nome:"PLA Basic Bambu Lab",precoKg:150},
    {id:"petg",nome:"PETG",precoKg:105},
    {id:"tpu",nome:"TPU 95A",precoKg:160}
  ],
  canais:[
    {id:"direta",nome:"Venda direta (Insta/WhatsApp)",comissaoPct:0,tarifaFixa:0,fixaAbaixoDe:0},
    {id:"ml",nome:"Mercado Livre Clássico",comissaoPct:14,tarifaFixa:6.5,fixaAbaixoDe:79},
    {id:"shopee",nome:"Shopee",comissaoPct:20,tarifaFixa:4,fixaAbaixoDe:0}
  ]
};
const clone=o=>JSON.parse(JSON.stringify(o));
let cfg=clone(DEFAULTS);
let produtos=[];
let me=null, carregado=false;
const podeEditar=()=>me&&me.papel!=="leitura";
async function api(method,url,body){
  const opt={method,headers:{},credentials:"same-origin"};
  if(body instanceof FormData) opt.body=body;
  else if(body!==undefined){opt.headers["Content-Type"]="application/json";opt.body=JSON.stringify(body)}
  let r; try{ r=await fetch(url,opt) }catch(e){ const err=new Error("Sem conexão com o servidor. Confira a internet e tente de novo.");err.status=0;throw err }
  let data=null; try{ data=await r.json() }catch(e){}
  if(r.status===401&&!url.startsWith("/api/login")&&!url.startsWith("/api/primeiro")&&!url.startsWith("/api/minha-senha")){ showAuth(); }
  if(!r.ok){ const err=new Error((data&&data.erro)||"Algo deu errado. Tente de novo.");err.status=r.status;throw err }
  return data;
}
let fotoOriginal=null;
let editingId=null;
let draft=null;

/* ---------- cálculo ---------- */
function precoCanal(custo,c,margemPct,impPct){
  const k=1-(num(c.comissaoPct)+num(impPct)+num(margemPct))/100;
  if(k<=0.02) return null;
  const fixa=num(c.tarifaFixa), lim=num(c.fixaAbaixoDe);
  let p=(custo+fixa)/k;
  if(lim>0 && p>=lim){ const semFixa=custo/k; p=Math.max(semFixa,lim); }
  return Math.ceil(p-0.9+1e-9)+0.9; // arredonda para R$ x,90
}
function lucroCanal(preco,custo,c,impPct){
  const lim=num(c.fixaAbaixoDe);
  const fixa=(lim>0 && preco>=lim)?0:num(c.tarifaFixa);
  const taxas=preco*num(c.comissaoPct)/100+fixa;
  const imposto=preco*num(impPct)/100;
  const lucro=preco-taxas-imposto-custo;
  return {taxas,imposto,lucro,margem:preco>0?lucro/preco:null};
}
function calc(p,C){
  C=C||cfg;
  const uni=Math.max(1,Math.round(num(p.unidades)||1));
  const horas=num(p.horas)+num(p.minutos)/60;
  let gramas=0,material=0,faltando=false;
  for(const l of (p.filamentos||[])){
    const f=C.filamentos.find(x=>x.id===l.filId); const g=num(l.gramas);
    gramas+=g; if(!f&&g>0) faltando=true;
    material+=g/1000*(f?num(f.precoKg):0);
  }
  const energia=horas*num(C.consumoW)/1000*num(C.tarifaKwh);
  const vida=Math.max(1,num(C.vidaUtilH));
  const desgaste=horas*(num(C.valorImpressora)/vida+num(C.manutencaoH));
  const falha=(material+energia+desgaste)*num(C.falhaPct)/100;
  const maoObra=num(p.manualMin)/60*num(C.maoObraH);
  const u={
    material:material/uni, maquina:(energia+desgaste)/uni, energia:energia/uni, desgaste:desgaste/uni,
    falha:falha/uni, maoObra:maoObra/uni, extras:num(p.embalagem)+num(p.outros)
  };
  const custo=u.material+u.maquina+u.falha+u.maoObra+u.extras;
  const margem=(p.margemPct===""||p.margemPct==null)?num(C.margemPct):num(p.margemPct);
  const precoReal=num(p.precoVenda)>0?num(p.precoVenda):null;
  const canais=C.canais.map(c=>{
    const sug=precoCanal(custo,c,margem,C.impostoPct);
    const usado=precoReal??sug;
    const r=usado!=null?lucroCanal(usado,custo,c,C.impostoPct):null;
    return {id:c.id,nome:c.nome,sugerido:sug,usado,real:precoReal!=null,...(r||{}),
      lucroH:(r&&horas>0)?r.lucro/(horas/uni):null};
  });
  return {uni,horas,horasUnid:horas/uni,gramas,gramasUnid:gramas/uni,u,custo,margem,canais,faltando};
}


/* ---------- abas ---------- */
/* Menu enxuto: 6 grupos. As outras telas viram abas no topo da página do grupo. */
const GRUPOS={hoje:["Hoje",[["hoje","Hoje"]]],
  pedidos:["Pedidos",[["pedidos","Pedidos"],["orcamento","Novo orçamento",1],["clientes","Clientes"],["proposta",""]]],
  produtos:["Produtos",[["produtos","Produtos"],["novo","Cadastrar",1],["estoque","Estoque"],["kits","Kits e cupons"],["tendencias","Em alta"]]],
  fila:["Impressoras",[["fila","Fila e painel"],["manutencao","Manutenção"]]],
  financeiro:["Financeiro",[["financeiro","Financeiro"],["compras","Compras"]]],
  paginas:["Links",[["paginas","Páginas"],["qrcodes","QR codes"]]],
  "sis-cipa":["Urna CIPA",[["sis-cipa","Urna CIPA"]]],
  "sis-canal":["Canal de Denúncia",[["sis-canal","Canal de Denúncia"]]],
  "sis-sgi":["SGI",[["sis-sgi","SGI"]]],
  config:["Ajustes",[["config","Custos e loja"],["usuarios","Usuários"],["conta","Minha conta"]]]};
const grupoDe=t=>Object.keys(GRUPOS).find(g=>GRUPOS[g][1].some(x=>x[0]===t))||"hoje";
function renderSubnav(t){
  const g=grupoDe(t), itens=GRUPOS[g][1].filter(([k,n,ed])=>n&&(!ed||podeEditar())&&!($("#tab-"+k)?.hidden));
  const box=$("#subnav"); box.hidden=itens.length<2;
  box.innerHTML=itens.map(([k,n])=>`<button class="chip${k===t?" on":""}" type="button" data-sub="${k}">${n}</button>`).join("");
}
let tab="hoje";
function setTab(t){
  tab=t;
  const g=grupoDe(t);
  document.querySelectorAll("nav.tabs button").forEach(b=>b.setAttribute("aria-selected",String(b.dataset.tab===g)));
  renderSubnav(t);
  ["hoje","produtos","pedidos","orcamento","clientes","fila","estoque","manutencao","compras","financeiro","novo","tendencias","kits","config","usuarios","conta","proposta","paginas","qrcodes","sis-cipa","sis-canal","sis-sgi"].forEach(x=>{$("#p-"+x).hidden=x!==t});
  try{localStorage.setItem("prec3d.tab",t)}catch(e){}
  $("#pageTitle").textContent=t==="proposta"?"Proposta comercial":GRUPOS[g][0];
  document.body.classList.remove("navopen"); $("#menuBtn").setAttribute("aria-expanded","false");
  document.querySelectorAll("#tabbar [data-go]").forEach(b=>{const go=b.dataset.go, on=go==="mais"?!["hoje","pedidos","produtos","fila"].includes(g):go===g; if(on) b.setAttribute("aria-current","page"); else b.removeAttribute("aria-current")});
  if(t==="config") renderConfig();
  if(t==="usuarios") carregaUsuarios();
  if(t==="financeiro") carregaFin();
  if(t==="pedidos"||t==="fila") carregaPedidos();
  if(t==="fila"){ impForm=null; renderImpressoras(); carregaImpressoes() }
  if(t==="estoque") carregaRolos();
  if(t==="compras") carregaCompras();
  if(t==="novo") renderFicha();
  if(t==="hoje"){ renderHoje(); carregaHoje(); carregaImpressoes() }
  if(t==="clientes"){ renderClientes(); carregaClientes(); if(pedCarregado) renderAvals(); else carregaPedidos().then(renderAvals).catch(()=>{}) }
  if(t==="conta") carregaBackups();
  if(t==="orcamento") renderQo();
  if(t==="manutencao"){ renderManutencao(); carregaPedidos(); carregaImpressoes() }
  if(t==="kits"){ renderKits(); if(!pedCarregado) carregaPedidos() }
  if(t==="paginas"||t==="qrcodes") window.lkPainel?.abrir(t); // área Links (links-painel.js)
  if(t==="sis-cipa"||t==="sis-canal"||t==="sis-sgi") window.sisPainel?.abrir(t); // área Sistemas (sistemas-painel.js)
  window.scrollTo({top:0});
}
$("#subnav").addEventListener("click",e=>{const b=e.target.closest("[data-sub]"); if(b) $("#tab-"+b.dataset.sub)?.click()});
document.querySelectorAll("nav.tabs button").forEach(b=>b.addEventListener("click",()=>{
  if(b.dataset.tab==="novo"&&!editingId&&!draft) startForm(null);
  setTab(b.dataset.tab);
}));

function toast(msg,ms){const t=$("#toast");t.textContent=msg;t.hidden=false;clearTimeout(toast._t);toast._t=setTimeout(()=>t.hidden=true,ms||2600)}
const PAPEL_NOME={admin:"Administrador",editor:"Editor",leitura:"Só leitura"};
function renderUserChip(){
  $("#userchip").innerHTML=me?`<span><b>${esc(me.nome)}</b> · ${PAPEL_NOME[me.papel]||""}</span><button class="btn" id="btnSair" type="button">Sair</button>`:"";
}
$("#userchip").addEventListener("click",async e=>{
  if(!e.target.closest("#btnSair")) return;
  try{await api("POST","/api/logout")}catch(err){}
  me=null;produtos=[];draft=null;editingId=null;showAuth();
});

$("#menuBtn").addEventListener("click",()=>{const o=document.body.classList.toggle("navopen");$("#menuBtn").setAttribute("aria-expanded",String(o))});
$("#tabbar").addEventListener("click",e=>{const b=e.target.closest("[data-go]"); if(!b) return;
  if(b.dataset.go==="mais"){const o=document.body.classList.toggle("navopen");$("#menuBtn").setAttribute("aria-expanded",String(o));return}
  $("#tab-"+b.dataset.go)?.click()});
$("#scrim").addEventListener("click",()=>{document.body.classList.remove("navopen");$("#menuBtn").setAttribute("aria-expanded","false")});
/* ---------- lista / ranking ---------- */
function renderRankCanal(){
  const sel=$("#rankCanal"), cur=sel.value;
  sel.innerHTML=cfg.canais.map(c=>`<option value="${esc(c.id)}">${esc(c.nome)}</option>`).join("");
  if(cfg.canais.some(c=>c.id===cur)) sel.value=cur;
}
/* filtro da lista de produtos: busca + categoria (lembra a última escolha) */
let prodCat=""; try{ prodCat=localStorage.getItem("prec3d.prodCat")||"" }catch(e){}
const SEM_CAT="__sem", NO_CAT="__catalogo";
function renderProdCats(){
  const conta=new Map(); let sem=0, noCat=0;
  for(const p of produtos){ const c=(p.categoria||"").trim(); if(c) conta.set(c,(conta.get(c)||0)+1); else sem++; if(p.catalogo) noCat++ }
  const cats=[...conta.keys()].sort((a,b)=>a.localeCompare(b,"pt-BR"));
  if(prodCat&&prodCat!==SEM_CAT&&prodCat!==NO_CAT&&!conta.has(prodCat)) prodCat="";
  if(prodCat===SEM_CAT&&!sem) prodCat="";
  const chip=(v,t,n)=>`<button type="button" class="chip${prodCat===v?" on":""}" data-pc="${esc(v)}" aria-pressed="${prodCat===v}">${esc(t)}<b>${n}</b></button>`;
  $("#prodCats").innerHTML=chip("","Todos",produtos.length)+(noCat?chip(NO_CAT,"No catálogo",noCat):"")+cats.map(c=>chip(c,c,conta.get(c))).join("")+(sem?chip(SEM_CAT,"Sem categoria",sem):"");
  $("#prodCats").closest(".prodfiltro").hidden=!produtos.length;
}
$("#prodCats").addEventListener("click",e=>{ const b=e.target.closest("[data-pc]"); if(!b) return; prodCat=b.dataset.pc; try{localStorage.setItem("prec3d.prodCat",prodCat)}catch(x){} renderLista(); b.scrollIntoView?.({block:"nearest",inline:"nearest"}) });
$("#prodBusca").addEventListener("input",()=>renderLista());
function renderLista(){
  renderRankCanal(); renderProdCats();
  const box=$("#lista");
  if(!produtos.length){
    box.innerHTML=`<div class="card empty"><h2>${!carregado?"Carregando seus produtos…":"Nenhum produto cadastrado ainda"}</h2>
      <p>Cadastre um item com os gramas e o tempo que o Bambu Studio mostra depois de fatiar. O sistema calcula o custo e o preço de venda em cada canal.</p>
      <button class="btn primary edit-only" data-act="novo">Cadastrar o primeiro produto</button></div>`;
    return;
  }
  const canalId=$("#rankCanal").value||cfg.canais[0]?.id;
  const sort=$("#sortBy").value;
  const busca=semAc($("#prodBusca").value.trim());
  const visiveis=produtos.filter(p=>(prodCat===""||(prodCat===NO_CAT?p.catalogo:prodCat===SEM_CAT?!(p.categoria||"").trim():(p.categoria||"").trim()===prodCat))
    &&(!busca||semAc(p.nome+" "+(p.categoria||"")+" "+(p.descricaoCatalogo||"")).includes(busca)));
  const catReal=prodCat&&prodCat!==NO_CAT&&prodCat!==SEM_CAT;
  const topo=`<div class="prodinfo"><span>${visiveis.length===produtos.length?`${produtos.length} produtos`:`${visiveis.length} de ${produtos.length} produtos`}</span>${catReal&&podeEditar()?`<button type="button" class="linkbtn" data-act="rencat">Renomear categoria</button>`:""}${prodCat||busca?`<button type="button" class="linkbtn" data-act="limpafiltro">Limpar filtro</button>`:""}</div>`;
  if(!visiveis.length){ box.innerHTML=topo+`<div class="card empty"><h2>Nenhum produto ${busca?"nessa busca":"nessa categoria"}</h2><p>Tente outra palavra ou escolha outra categoria.</p></div>`; return }
  const rows=visiveis.map(p=>{const r=calc(p);const ch=r.canais.find(c=>c.id===canalId)||r.canais[0];return {p,r,ch}});
  const key={lucroH:x=>-(x.ch?.lucroH??-1e9),lucro:x=>-(x.ch?.lucro??-1e9),margem:x=>-(x.ch?.margem??-1e9),custo:x=>x.r.custo,nome:x=>x.p.nome.toLowerCase()}[sort];
  rows.sort((a,b)=>{const A=key(a),B=key(b);return A<B?-1:A>B?1:0});
  const maxLH=Math.max(...rows.map(x=>x.ch?.lucroH||0),1);
  box.innerHTML=topo+`<div class="tablewrap"><table class="ajusta prods"><thead><tr>
    <th>Produto</th><th class="n">Custo</th><th class="n">Preço</th><th class="n">Lucro</th><th class="n">Lucro/h</th><th></th></tr></thead><tbody>
    ${rows.map((x,i)=>{const {p,r,ch}=x;const lh=ch?.lucroH;
      const mCls=ch?.margem==null?"":ch.margem<0.15?"bad":ch.margem>=0.3?"good":"";
      return `<tr>
      <td><div class="pcell">${fotoSrc(p)?`<img class="thumb" src="${esc(fotoSrc(p))}" alt="" loading="lazy">`:`<span class="thumb ph">3D</span>`}
        <div style="min-width:0"><div class="pname">${esc(p.nome)}</div><div class="pcat">${esc(p.categoria||"Sem categoria")}${r.uni>1?` · ${r.uni} por mesa`:""}${num(p.estoque)>0?` · <span class="pill good">${num(p.estoque)} pronto${num(p.estoque)>1?"s":""}</span>`:""}${p.catalogo?` <span class="pill acc">catálogo</span>`:""}${safeUrl(p.linkModelo)?`<br><a href="${esc(safeUrl(p.linkModelo))}" target="_blank" rel="noopener">abrir modelo ↗</a>`:""}</div></div></div></td>
      <td class="n">${brl(r.custo)}<div class="pcat">${fmtH(r.horasUnid)} · ${r.gramasUnid.toLocaleString("pt-BR",{maximumFractionDigits:0})} g</div></td>
      <td class="n">${brl(ch?.usado)}${ch&&!ch.real?`<div class="pcat">sugerido</div>`:""}</td>
      <td class="n">${brl(ch?.lucro)}<div><span class="pill ${mCls}">${pct(ch?.margem)}</span></div></td>
      <td class="n"><div class="meter"><b style="width:${lh>0?Math.max(2,lh/maxLH*50):2}px"></b>${brl(lh)}</div></td>
      <td style="white-space:nowrap;text-align:right" data-id="${esc(p.id)}" class="edit-only"><div class="row" style="gap:4px;justify-content:flex-end;flex-wrap:nowrap">
        <button class="btn sm" data-act="edit">Editar</button>
        <details class="mais"><summary class="btn sm ghost" aria-label="Mais opções">⋯</summary><div class="menu">
          <button data-act="vender">Vendi (registrar venda)</button>
          ${p.catalogo&&num(p.precoCatalogo)>0?'<button data-act="link">Copiar link do catálogo</button>':""}
          <button data-act="dup">Duplicar</button>
          <button data-act="del">Excluir</button>
        </div></details></div></td></tr>`}).join("")}
  </tbody></table></div>`;
}
function fmtH(h){if(!h)return "—";const t=Math.round(h*60);const H=Math.floor(t/60),M=t%60;return H?`${H}h${String(M).padStart(2,"0")}`:`${M} min`}
$("#lista").addEventListener("click",async e=>{
  const b=e.target.closest("button[data-act]"); if(!b) return;
  const act=b.dataset.act; b.closest("details.mais")?.removeAttribute("open");
  if(act==="novo"){startForm(null);setTab("novo");return}
  if(act==="limpafiltro"){ prodCat=""; $("#prodBusca").value=""; try{localStorage.setItem("prec3d.prodCat","")}catch(x){} renderLista(); return }
  if(act==="rencat"){
    const velho=prodCat, novo=(prompt(`Novo nome para a categoria "${velho}":`,velho)||"").trim();
    if(!novo||novo===velho) return;
    const lista=produtos.filter(p=>(p.categoria||"").trim()===velho); b.disabled=true; let ok=0;
    for(const p of lista){ try{ const body=clone(p); delete body.id; delete body.atualizadoPor; body.categoria=novo; const r=await api("PUT","/api/produtos/"+encodeURIComponent(p.id),body); const i=produtos.findIndex(x=>x.id===p.id); if(i>=0) produtos[i]={...produtos[i],...r}; ok++ }catch(err){ toast(err.message); break } }
    prodCat=novo; try{localStorage.setItem("prec3d.prodCat",novo)}catch(x){} renderLista(); toast(`${ok} ${ok===1?"produto movido":"produtos movidos"} para "${novo}"`); return
  }
  const id=b.closest("[data-id]")?.dataset.id; const p=produtos.find(x=>x.id===id); if(!p) return;
  if(act==="edit"){startForm(p);setTab("novo")}
  if(act==="vender"){setTab("financeiro");abreForm("venda",{produto_id:p.id});return}
  if(act==="link"){const u=linkProdutoCat(p);try{await navigator.clipboard.writeText(u);toast("Link do produto copiado. Cole no WhatsApp do cliente.")}catch(err){toast(u)}return}
  if(act==="dup"){const c=clone(p);delete c.id;c.nome=p.nome+" (cópia)";startForm(c);setTab("novo")}
  if(act==="del"){
    const td=b.closest("td");
    td.innerHTML=`<span class="confirm">Excluir "${esc(p.nome)}"? <button class="btn danger" data-act="delok">Excluir</button><button class="btn ghost" data-act="delno">Manter</button></span>`;
  }
  if(act==="delno") renderLista();
  if(act==="delok"){
    try{await api("DELETE","/api/produtos/"+encodeURIComponent(id));produtos=produtos.filter(x=>x.id!==id);renderLista();toast("Produto excluído")}
    catch(err){toast(err.message);renderLista()}
  }
});
$("#sortBy").addEventListener("change",()=>{try{localStorage.setItem("prec3d.sort",$("#sortBy").value)}catch(e){};renderLista()});
$("#rankCanal").addEventListener("change",renderLista);
// link do produto no catálogo com cara de página (/produto/<id>/<nome>), igual ao do servidor
function linkProdutoCat(p){ // link curto /c/<começo do id>, igual ao do catálogo
  const ids=produtos.filter(x=>x.catalogo&&num(x.precoCatalogo)>0).map(x=>x.id);
  for(let k=5;k<p.id.length;k++){ const c=p.id.slice(0,k); if(!ids.some(o=>o!==p.id&&o.startsWith(c))) return location.origin+"/c/"+encodeURIComponent(c) }
  return linkProdutoLongo(p);
}
function linkProdutoLongo(p){ const s=String(p.nome||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"").slice(0,70)||"produto"; return location.origin+"/produto/"+encodeURIComponent(p.id)+"/"+s }
/* ---------- exportar para Shopee / Mercado Livre ---------- */
let exp=null;
const expProds=()=>produtos.filter(p=>p.catalogo&&num(p.precoCatalogo)>0).sort((a,b)=>(a.categoria||"~").localeCompare(b.categoria||"~")||a.nome.localeCompare(b.nome));
// aba do Mercado Livre que mais combina com o produto (palavras em comum entre o nome da aba e nome/categoria)
function abaPara(p){ const abas=exp.info?.abas||[]; if(abas.length<2) return abas[0]||"";
  const pal=new Set(semAc(p.nome+" "+(p.categoria||"")).split(/[^a-z0-9]+/).filter(w=>w.length>3).map(w=>w.slice(0,5)));
  let melhor=abas[0],nota=0; for(const a of abas){ const n=semAc(a).split(/[^a-z0-9]+/).filter(w=>w.length>3).filter(w=>pal.has(w.slice(0,5))).length; if(n>nota){nota=n;melhor=a} } return melhor }
function desenhaExp(){
  const ps=expProds(), cats=[...new Set(ps.map(p=>p.categoria||"Sem categoria"))], ml=exp.info?.tipo==="ml", pct=num(exp.pct);
  $("#expDlg").innerHTML=`<div class="pres-cab"><div><small>Anunciar em massa</small><b>Exportar para Shopee / Mercado Livre</b></div><button type="button" class="pres-x" data-ex="fechar" aria-label="Fechar">✕</button></div>
  <div class="pres-corpo pf-corpo">
    <p class="note" style="margin:0"><b>1.</b> Baixe o modelo no marketplace. <b>Shopee:</b> Meus Produtos › Adicionar em massa › Baixar modelo. <b>Mercado Livre:</b> Anunciar em massa › Busque por categorias (escolha as categorias dos produtos).</p>
    <label class="f"><span><b>2.</b> Envie o modelo baixado, sem mudar nada nele</span><input type="file" id="exArq" accept=".xlsx"><span class="hint" id="exInfo">${exp.info?(exp.info.tipo==="ml"?`Mercado Livre · ${exp.info.abas.length} categoria${exp.info.abas.length>1?"s":""}: ${esc(exp.info.abas.join(", "))}`:"Shopee · modelo básico"):""}</span></label>
    <label class="f"><span><b>3.</b> Preço no marketplace</span><div class="unit"><input id="exPct" type="number" step="1" value="${esc(exp.pct)}"><span>% acima do catálogo</span></div></label>
    <div class="stack" style="gap:8px"><div class="row spread"><b>4. Produtos do catálogo</b><span class="note">${exp.sel.size} escolhido${exp.sel.size===1?"":"s"}</span></div>
      <div class="row" style="gap:6px;flex-wrap:wrap">${cats.map(c=>`<button type="button" class="btn sm ghost" data-excat="${esc(c)}">${esc(c)}</button>`).join("")}<button type="button" class="btn sm ghost" data-ex="limpar">Limpar</button></div>
      <div class="exlista">${ps.map(p=>{ const on=exp.sel.has(p.id), novo=num(p.precoCatalogo)*(1+pct/100), peso=num(p.pesoEmb)>0?`${num(p.pesoEmb)} g`:pesoSugerido(p)?`~${pesoSugerido(p)} g estimado`:"sem peso";
        return `<label class="exi${on?" on":""}"><input type="checkbox" data-exp="${esc(p.id)}"${on?" checked":""}><span class="exn"><b>${esc(p.nome)}</b><small>${esc(p.categoria||"Sem categoria")} · ${brl(num(p.precoCatalogo))} → <b>${brl(novo)}</b> · ${peso}${p.embC&&p.embL&&p.embA?` · ${p.embC}×${p.embL}×${p.embA} cm`:""}</small></span>
          ${ml&&on?`<select data-exaba="${esc(p.id)}" aria-label="Categoria do Mercado Livre">${exp.info.abas.map(a=>`<option${(exp.aba[p.id]||abaPara(p))===a?" selected":""}>${esc(a)}</option>`).join("")}</select>`:""}</label>`}).join("")||'<p class="note">Nenhum produto no catálogo com preço.</p>'}</div>
    </div>
  </div>
  <div class="pres-acoes"><button class="btn primary" type="button" data-ex="gerar"${exp.info&&exp.sel.size?"":" disabled"}>Gerar planilha (${exp.sel.size})</button><span class="note" id="exMsg">${exp.info?"":"Envie o modelo para liberar."}</span></div>`;
}
$("#btnExport").addEventListener("click",()=>{ exp={arquivo:null,info:null,sel:new Set(),aba:{},pct:10}; desenhaExp(); $("#expDlg").showModal() });
$("#expDlg").addEventListener("change",async e=>{
  const t=e.target;
  if(t.id==="exArq"){ const f=t.files[0]; if(!f) return; $("#exInfo").textContent="Lendo a planilha…";
    const fd=new FormData(); fd.append("arquivo",f);
    try{ const r=await fetch("/api/exportar/inspeciona",{method:"POST",body:fd,credentials:"same-origin"}); const j=await r.json(); if(!r.ok) throw new Error(j.erro);
      exp.arquivo=f; exp.info=j; desenhaExp() }catch(err){ exp.arquivo=null; exp.info=null; $("#exInfo").textContent=err.message||"Não deu para ler a planilha." } return }
  if(t.matches("[data-exp]")){ t.checked?exp.sel.add(t.dataset.exp):exp.sel.delete(t.dataset.exp); desenhaExp(); return }
  if(t.matches("[data-exaba]")){ exp.aba[t.dataset.exaba]=t.value; return }
});
$("#expDlg").addEventListener("input",e=>{ if(e.target.id!=="exPct") return; exp.pct=e.target.value; const pos=e.target.selectionStart; desenhaExp(); const i=$("#exPct"); i.focus(); try{ i.setSelectionRange(pos,pos) }catch(x){} });
$("#expDlg").addEventListener("click",async e=>{
  const b=e.target.closest("[data-ex],[data-excat]"); if(!b) return;
  if(b.dataset.ex==="fechar"){ $("#expDlg").close(); return }
  if(b.dataset.ex==="limpar"){ exp.sel.clear(); desenhaExp(); return }
  if(b.dataset.excat!=null){ const ids=expProds().filter(p=>(p.categoria||"Sem categoria")===b.dataset.excat).map(p=>p.id); const todos=ids.every(id=>exp.sel.has(id)); ids.forEach(id=>todos?exp.sel.delete(id):exp.sel.add(id)); desenhaExp(); return }
  if(b.dataset.ex==="gerar"){
    if(!exp.arquivo||!exp.sel.size) return; b.disabled=true; $("#exMsg").textContent="Gerando…";
    const itens=[...exp.sel].map(id=>{ const p=produtos.find(x=>x.id===id); return {id, aba:exp.info.tipo==="ml"?(exp.aba[id]||abaPara(p)):exp.info.abas[0]} });
    const fd=new FormData(); fd.append("arquivo",exp.arquivo); fd.append("opcoes",JSON.stringify({pct:num(exp.pct),itens}));
    try{ const r=await fetch("/api/exportar/gera",{method:"POST",body:fd,credentials:"same-origin"});
      if(!r.ok){ const j=await r.json().catch(()=>({})); throw new Error(j.erro||"Não deu para gerar.") }
      const blob=await r.blob(), nome=(r.headers.get("Content-Disposition")||"").match(/filename="([^"]+)"/)?.[1]||"planilha-preenchida.xlsx";
      const a=document.createElement("a"); a.href=URL.createObjectURL(blob); a.download=nome; document.body.appendChild(a); a.click(); setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},2000);
      $("#exMsg").textContent=`Pronto: ${r.headers.get("X-Produtos")} produtos em "${nome}". Confira e envie no marketplace.` }
    catch(err){ $("#exMsg").textContent=err.message } finally{ b.disabled=false }
  }
});
// todos os links do catálogo, um por linha (ex.: Mercado Livre → Anunciar em massa → links de produtos)
$("#btnLinksCat").addEventListener("click",async()=>{
  const ps=produtos.filter(p=>p.catalogo&&num(p.precoCatalogo)>0);
  if(!ps.length){ toast("Nenhum produto no catálogo com preço ainda."); return }
  const txt=ps.map(linkProdutoCat).join("\n");
  try{ await navigator.clipboard.writeText(txt); toast(`${ps.length} ${ps.length===1?"link copiado":"links copiados"}, um por linha.`) }
  catch(e){ const w=window.open("","_blank"); if(w){ w.document.body.innerText=txt } else toast("Não deu para copiar.") }
});
$("#btnNovo").addEventListener("click",()=>{startForm(null);setTab("novo")});

/* ---------- formulário ---------- */
function blank(){return {nome:"",categoria:"",unidades:1,filamentos:[{filId:cfg.filamentos[0]?.id||"",gramas:""}],horas:0,minutos:0,manualMin:5,embalagem:0,outros:0,margemPct:"",precoVenda:"",linkModelo:"",fotoId:"",catalogo:false,personalizavel:false,descricaoCatalogo:"",precoCatalogo:"",estoque:0}}
function startForm(p){
  editingId=p&&p.id?p.id:null;
  draft=p?clone(p):blank();
  if(!draft.filamentos||!draft.filamentos.length) draft.filamentos=[{filId:cfg.filamentos[0]?.id||"",gramas:""}];
  $("#formTitle").textContent=editingId?"Editar produto":"Novo produto";
  $("#btnSalvar").textContent=editingId?"Salvar alterações":"Salvar produto";
  $("#f-nome").value=draft.nome||"";
  $("#f-cat").value=draft.categoria||"";
  $("#f-unid").value=draft.unidades||1;
  $("#f-h").value=draft.horas||0; $("#f-m").value=draft.minutos||0;
  $("#f-manual").value=draft.manualMin??0;
  $("#f-emb").value=draft.embalagem??0; $("#f-out").value=draft.outros??0;
  $("#f-margem").value=draft.margemPct??""; $("#f-margem").placeholder=String(cfg.margemPct);
  $("#f-preco").value=draft.precoVenda??"";
  $("#f-link").value=draft.linkModelo||"";
  $("#f-catshow").checked=!!draft.catalogo; $("#form").classList.toggle("cat-on",!!draft.catalogo); $("#f-pers").checked=!!draft.personalizavel;
  $("#f-catdesc").value=draft.descricaoCatalogo||""; $("#f-catpreco").value=draft.precoCatalogo??""; $("#f-estoque").value=draft.estoque||0;
  { const m=draft.medidasPeca||{}, cm=v=>num(v)>0?+(num(v)/10).toFixed(1):""; $("#f-pecaC").value=cm(m.x); $("#f-pecaL").value=cm(m.y); $("#f-pecaA").value=cm(m.z) }
  $("#f-peso").value=draft.pesoEmb??""; $("#f-embC").value=draft.embC??""; $("#f-embL").value=draft.embL??""; $("#f-embA").value=draft.embA??"";
  draft.adicionais=(draft.adicionais||[]).map(a=>({...a})); renderAdic();
  draft.cores=(draft.cores||[]).map(c=>({...c})); renderCores();
  fotoOriginal=editingId?(draft.fotoId||null):null;
  if(!editingId&&draft.fotoId){draft.fotoId="";} /* cópia não compartilha a foto */
  if(!editingId) draft.fotosExtra=[]; else draft.fotosExtra=[...(draft.fotosExtra||[])];
  renderFoto();
  $("#saveMsg").textContent="";
  renderFilLines(); renderFicha();
  $("#cats").innerHTML=[...new Set(produtos.map(p=>p.categoria).filter(Boolean))].map(c=>`<option value="${esc(c)}">`).join("");
}
/* adicionais do produto (o cliente marca no catálogo) */
function renderAdic(){
  const l=draft?.adicionais||[];
  $("#adLista").innerHTML=l.map((a,i)=>`<div class="fil-line" data-ai="${i}"><input data-ak="nome" maxlength="60" placeholder="Ex.: Cadeira" aria-label="Nome do adicional" value="${esc(a.nome)}">
    <div class="unit pre"><span>+ R$</span><input data-ak="preco" type="number" min="0" step="0.01" placeholder="0,00" aria-label="Preço do adicional" value="${esc(a.preco)}"></div>
    <button type="button" class="btn ghost" data-arm aria-label="Remover adicional">✕</button></div>`).join("");
  $("#adMais").hidden=l.length>=10;
}
/* cores que o cliente escolhe no catálogo (uma por produto) */
const CORES_COMUNS=[["Preto","#1a1a1a"],["Branco","#f4f4f2"],["Cinza","#8a8f94"],["Vermelho","#c62828"],["Rosa","#e8318c"],["Roxo","#6a3fa0"],["Azul","#1e5bb8"],["Verde","#2e8b57"],["Amarelo","#f2c200"],["Laranja","#f07a1a"]];
function renderCores(){
  const l=draft?.cores||[];
  $("#corLista").innerHTML=l.map((c,i)=>`<div class="corline" data-ci="${i}"><input type="color" data-ck="hex" aria-label="Amostra da cor" value="${esc(c.hex||"#cccccc")}"><input data-ck="nome" maxlength="40" placeholder="Ex.: Rosa" aria-label="Nome da cor" value="${esc(c.nome)}"><button type="button" class="btn ghost" data-crm aria-label="Remover cor">✕</button></div>`).join("");
  $("#corMais").hidden=l.length>=24; $("#corPadrao").hidden=l.length>0;
}
$("#corMais").addEventListener("click",()=>{ if(!draft) return; readForm(); draft.cores.push({nome:"",hex:"#cccccc"}); renderCores(); $("#corLista").lastElementChild?.querySelector('[data-ck="nome"]')?.focus() });
$("#corPadrao").addEventListener("click",()=>{ if(!draft) return; readForm(); draft.cores=CORES_COMUNS.map(([nome,hex])=>({nome,hex})); renderCores() });
$("#corLista").addEventListener("click",e=>{ const b=e.target.closest("[data-crm]"); if(!b||!draft) return; readForm(); draft.cores.splice(+b.closest("[data-ci]").dataset.ci,1); renderCores() });
$("#adMais").addEventListener("click",()=>{ if(!draft) return; readForm(); draft.adicionais.push({nome:"",preco:""}); renderAdic(); $("#adLista").lastElementChild?.querySelector("input")?.focus() });
$("#adLista").addEventListener("click",e=>{ const b=e.target.closest("[data-arm]"); if(!b||!draft) return; readForm(); draft.adicionais.splice(+b.closest("[data-ai]").dataset.ai,1); renderAdic(); renderFicha() });
function readForm(){
  draft.nome=$("#f-nome").value.trim();
  draft.categoria=$("#f-cat").value.trim();
  draft.unidades=Math.max(1,Math.round(num($("#f-unid").value)||1));
  draft.horas=num($("#f-h").value); draft.minutos=num($("#f-m").value);
  draft.manualMin=num($("#f-manual").value);
  draft.embalagem=num($("#f-emb").value); draft.outros=num($("#f-out").value);
  draft.margemPct=$("#f-margem").value===""?"":num($("#f-margem").value);
  draft.precoVenda=$("#f-preco").value===""?"":num($("#f-preco").value);
  draft.catalogo=$("#f-catshow").checked; draft.personalizavel=$("#f-pers").checked;
  draft.descricaoCatalogo=$("#f-catdesc").value.trim(); draft.precoCatalogo=$("#f-catpreco").value===""?"":num($("#f-catpreco").value);
  draft.estoque=Math.max(0,Math.round(num($("#f-estoque").value)));
  { const mm=id=>Math.max(0,Math.round(num($(id).value)*10)); const x=mm("#f-pecaC"),y=mm("#f-pecaL"),z=mm("#f-pecaA"); if(x>0||y>0||z>0) draft.medidasPeca={x,y,z}; else delete draft.medidasPeca }
  for(const [k,id] of [["pesoEmb","#f-peso"],["embC","#f-embC"],["embL","#f-embL"],["embA","#f-embA"]]){ const v=$(id).value; draft[k]=v===""?"":Math.max(0,Math.round(num(v))) }
  draft.adicionais=[...document.querySelectorAll("#adLista [data-ai]")].map(el=>{ const pr=el.querySelector('[data-ak="preco"]').value; return {nome:el.querySelector('[data-ak="nome"]').value.trim(),preco:pr===""?"":num(pr)} });
  draft.cores=[...document.querySelectorAll("#corLista [data-ci]")].map(el=>({nome:el.querySelector('[data-ck="nome"]').value.trim(),hex:el.querySelector('[data-ck="hex"]').value})).filter(c=>c.nome);
  draft.linkModelo=$("#f-link").value.trim();
  document.querySelectorAll("#filLines .fil-line").forEach((el,i)=>{
    draft.filamentos[i]={filId:el.querySelector("select").value,gramas:el.querySelector("input").value===""?"":num(el.querySelector("input").value)};
  });
}
function renderFilLines(){
  const opts=id=>cfg.filamentos.map(f=>`<option value="${esc(f.id)}"${f.id===id?" selected":""}>${esc(f.nome)} · ${brl(num(f.precoKg))}/kg</option>`).join("")
    +(id&&!cfg.filamentos.some(f=>f.id===id)?`<option value="${esc(id)}" selected>Filamento removido</option>`:"");
  $("#filLines").innerHTML=draft.filamentos.map((l,i)=>`<div class="fil-line">
    <select id="fil-sel-${i}" aria-label="Filamento ${i+1}">${opts(l.filId)}</select>
    <div class="unit"><input id="fil-g-${i}" type="number" min="0" step="0.1" value="${esc(l.gramas)}" placeholder="0" aria-label="Gramas"><span>g</span></div>
    <button type="button" class="btn ghost" data-rm="${i}" aria-label="Remover" ${draft.filamentos.length<2?"disabled":""}>✕</button></div>`).join("");
}
$("#filLines").addEventListener("click",e=>{const b=e.target.closest("[data-rm]");if(!b)return;readForm();draft.filamentos.splice(+b.dataset.rm,1);renderFilLines();renderFicha()});
$("#btnAddFil").addEventListener("click",()=>{readForm();if(draft.filamentos.length>=8)return;draft.filamentos.push({filId:cfg.filamentos[Math.min(draft.filamentos.length,cfg.filamentos.length-1)]?.id||"",gramas:""});renderFilLines();renderFicha()});
$("#form").addEventListener("input",()=>{readForm();renderFicha()});
$("#f-catshow").addEventListener("change",e=>$("#form").classList.toggle("cat-on",e.target.checked)); // campos do catálogo só quando ele está marcado
$("#form").addEventListener("change",()=>{readForm();renderFicha()});
$("#btnLimpar").addEventListener("click",()=>{discardUnsavedFoto();startForm(null)});
$("#btnCancelar").addEventListener("click",()=>{discardUnsavedFoto();draft=null;editingId=null;setTab("produtos")});
$("#form").addEventListener("submit",async e=>{
  e.preventDefault(); readForm();
  if(!draft.nome){$("#saveMsg").textContent="Dê um nome ao produto para salvar.";$("#f-nome").focus();return}
  const body=clone(draft); delete body.id;
  if(body.catalogo&&!(num(body.precoCatalogo)>0)){const r0=calc(body);body.precoCatalogo=num(body.precoVenda)>0?num(body.precoVenda):(r0.canais[0]?.sugerido||"")}
  body.filamentos=body.filamentos.filter(l=>num(l.gramas)>0||body.filamentos.length===1);
  body.atualizadoEm=new Date().toISOString();
  const btn=$("#btnSalvar"); btn.disabled=true;
  try{
    if(editingId){const r=await api("PUT","/api/produtos/"+encodeURIComponent(editingId),body);const i=produtos.findIndex(x=>x.id===editingId);produtos[i]={...r,atualizadoPor:me.nome}}
    else{const r=await api("POST","/api/produtos",body);produtos.push({...r,atualizadoPor:me.nome})}
    fotoOriginal=null;
    toast(editingId?"Alterações salvas":"Produto salvo");
    draft=null;editingId=null;renderLista();setTab("produtos");
  }catch(err){
    $("#saveMsg").textContent=err.message;
  }finally{btn.disabled=false}
});

// sugestão de peso: filamento de uma peça + ~40 g de embalagem
function pesoSugerido(p){ const r=calc(p); return r.gramasUnid>0?Math.round(r.gramasUnid+40):0 }
function renderFicha(){
  if(draft&&$("#f-embHint")){ const emb=draft.medidasPeca?.x>0?embalagemDe(draft.medidasPeca):null;
    $("#f-embC").placeholder=emb?String(emb.c):"C"; $("#f-embL").placeholder=emb?String(emb.l):"L"; $("#f-embA").placeholder=emb?String(emb.a):"A";
    $("#f-embHint").textContent=emb?`Em cm. Vazio usa ${emb.c} × ${emb.l} × ${emb.a} (peça + 2 cm por lado). Mínimo Correios 16 × 11 × 2`:"Em cm. Correios aceita no mínimo 16 × 11 × 2" }
  if(draft&&$("#f-peso")){ const s=pesoSugerido(draft); $("#f-peso").placeholder=s?String(s):"—"; $("#f-pesoHint").textContent=s?`Vazio usa ${s} g (peça + embalagem)`:"Para o frete e os marketplaces" }
  if(!draft) return;
  const r=calc(draft);
  {const ph=num(draft.precoVenda)>0?num(draft.precoVenda):r.canais[0]?.sugerido;$("#f-catpreco").placeholder=ph?ph.toFixed(2):"—";}
  const u=r.u, total=r.custo||0;
  const parts=[["Filamento",u.material,"--c1",`${r.gramasUnid.toLocaleString("pt-BR",{maximumFractionDigits:1})} g por unidade`],
    ["Impressora (luz + desgaste)",u.maquina,"--c2",`luz ${brl(u.energia)} · desgaste ${brl(u.desgaste)}`],
    [`Reserva para falhas (${num(cfg.falhaPct)}%)`,u.falha,"--c3",""],
    ["Mão de obra",u.maoObra,"--c4",`${num(draft.manualMin)} min a ${brl(num(cfg.maoObraH))}/h${r.uni>1?` ÷ ${r.uni} peças`:""}`],
    ["Embalagem e extras",u.extras,"--c5",""]];
  const hasInput=r.gramas>0||r.horas>0;
  const fs=fotoSrc(draft), lk=safeUrl(draft.linkModelo);
  $("#ficha").innerHTML=`
    ${fs?`<img class="fichafoto" src="${esc(fs)}" alt="Foto do produto">`:""}
    ${lk?`<a href="${esc(lk)}" target="_blank" rel="noopener" style="font-size:13.5px">Abrir página do modelo ↗</a>`:""}
    <div class="stack" style="gap:6px"><h3>Custo por unidade</h3>
      <div class="big num">${brl(total)}</div>
      <div class="note">${r.horas>0?`${fmtH(r.horas)} de impressão`:"Informe o tempo de impressão"}${r.uni>1?` para ${r.uni} peças (${fmtH(r.horasUnid)} cada)`:""}</div></div>
    ${r.faltando?`<div class="warnbox">Um filamento deste produto foi removido em Custos e taxas. Escolha outro filamento para o custo ficar certo.</div>`:""}
    <div class="bar" role="img" aria-label="Composição do custo">${parts.map(p=>`<i style="width:${total>0?p[1]/total*100:0}%;background:var(${p[2]})"></i>`).join("")}</div>
    <div class="kv">${parts.map(p=>`<span class="sw" style="background:var(${p[2]})"></span><span>${p[0]}</span><span class="v">${brl(p[1])}</span>${p[3]?`<span class="sub">${esc(p[3])}</span>`:""}`).join("")}</div>
    <div class="stack" style="gap:0">
      <div class="row spread" style="margin-bottom:10px"><h3>Preço sugerido por canal</h3><span class="pill acc">margem ${num(r.margem)}%</span></div>
      ${r.canais.map(c=>{
        if(c.sugerido==null) return `<div class="chan"><span class="name">${esc(c.nome)}</span><span class="pill bad">margem alta demais</span>
          <span class="det">Comissão + imposto + margem passam de 98%. Reduza a margem.</span></div>`;
        const lucroTxt=c.real?`com o seu preço de ${brl(c.usado)}: lucro ${brl(c.lucro)} (${pct(c.margem)})`
          :`taxas ${brl(c.taxas)} · lucro ${brl(c.lucro)} por unidade`;
        return `<div class="chan"><span class="name">${esc(c.nome)}</span><span class="price num">${brl(c.sugerido)}</span>
          <span class="det">${lucroTxt}${c.lucroH!=null?` · ${brl(c.lucroH)}/h de impressora`:""}</span>
          ${c.real&&c.lucro<0?`<span class="det" style="color:var(--bad)">Seu preço dá prejuízo neste canal.</span>`:""}</div>`}).join("")}
    </div>
    ${hasInput?"":`<p class="note" style="margin:0">Preencha os gramas e o tempo para ver o custo real.</p>`}`;
}

/* ---------- foto ---------- */
function renderFoto(){
  if(!draft) return;
  const src=fotoSrc(draft);
  $("#fotoPrev").innerHTML=src?`<img src="${esc(src)}" alt="Foto do produto">`:"<span>Sem foto</span>";
  $("#fotoRm").hidden=!src;
  $("#fotoPrev").classList.toggle("domodelo",fotoDoModelo());
  renderMaisFotos();

}
function discardUnsavedFoto(){
  if(draft&&draft.fotoId&&draft.fotoId!==fotoOriginal){api("DELETE","/api/fotos/"+encodeURIComponent(draft.fotoId)).catch(()=>{})}
}
function shrink(file){
  return new Promise((res,rej)=>{
    const img=new Image(), u=URL.createObjectURL(file);
    img.onload=()=>{
      const max=1000, k=Math.min(1,max/Math.max(img.width,img.height));
      const c=document.createElement("canvas"); c.width=Math.round(img.width*k); c.height=Math.round(img.height*k);
      const g=c.getContext("2d"); g.fillStyle="#fff"; g.fillRect(0,0,c.width,c.height); g.drawImage(img,0,0,c.width,c.height);
      URL.revokeObjectURL(u);
      c.toBlob(b=>b?res(b):rej(new Error("conv")),"image/jpeg",0.85);
    };
    img.onerror=()=>{URL.revokeObjectURL(u);rej(new Error("img"))};
    img.src=u;
  });
}
async function setFoto(file){
  if(!draft||!file||!/^image\//.test(file.type)) return;
  const msg=$("#fotoMsg"); msg.textContent="Enviando foto…";
  try{
    const blob=await shrink(file);
    const fd=new FormData(); fd.append("foto",blob,"foto.jpg");
    const r=await api("POST","/api/fotos",fd);
    if(draft.fotoId&&draft.fotoId!==fotoOriginal) api("DELETE","/api/fotos/"+encodeURIComponent(draft.fotoId)).catch(()=>{});
    draft.fotoId=r.id; draft.fotoModelo=null;
    msg.textContent="Foto adicionada. Clique em Salvar para guardar.";
  }catch(e){
    msg.textContent=e&&e.status!==undefined?e.message:"Não deu para ler essa imagem. Tente outra (JPG ou PNG).";
  }
  renderFoto(); renderFicha();
}
/* mais fotos do produto (galeria do catálogo) */
const MF_MAX=7;
function renderMaisFotos(){
  const g=$("#mfGrade"); if(!g||!draft) return; const fs_=draft.fotosExtra||[], ed=podeEditar();
  g.innerHTML=fs_.length?fs_.map((f,i)=>`<div class="mf" data-mi="${i}"><img src="/fotos/${esc(f)}" alt="Foto ${i+2}">
    <div class="mfacoes edit-only">${i>0?'<button type="button" data-ma="esq" title="Mover para a esquerda" aria-label="Mover para a esquerda">◀</button>':""}<button type="button" data-ma="capa" title="Usar como foto principal">★</button><button type="button" data-ma="rm" title="Remover" aria-label="Remover">✕</button></div></div>`).join("")
    :`<span class="note" style="margin:0">${draft.fotoId?"Coloque fotos de outros ângulos, cores ou a peça em uso.":"Primeiro escolha a foto principal acima, ou adicione aqui: a primeira vira a principal."}</span>`;
  $("#fotosBtn").hidden=!ed||fs_.length>=MF_MAX;
}
// a foto principal veio do MakerWorld/Thingiverse? (produtos antigos sem a marca: vale se tem link de modelo)
function fotoDoModelo(){ return !!(draft&&draft.fotoId&&(draft.fotoModelo===draft.fotoId||(draft.fotoModelo===undefined&&LINK_PUXA.test(draft.linkModelo||$("#f-link")?.value||"")))) }
let fotoModeloTirada=null;
async function addFotos(files){
  if(!draft) return; draft.fotosExtra=draft.fotosExtra||[];
  const lista=[...files].filter(f=>/^image\//.test(f.type)); if(!lista.length) return;
  const msg=$("#fotoMsg"); let ok=0, sobra=0;
  const tirar=fotoDoModelo()?draft.fotoId:null; // sua foto entra no lugar da do site do modelo
  if(tirar){ fotoModeloTirada=tirar; draft.fotoId=""; draft.fotoModelo=null }
  for(const [i,file] of lista.entries()){
    if(draft.fotoId&&draft.fotosExtra.length>=MF_MAX){ sobra=lista.length-i; break }
    msg.textContent=`Enviando foto ${i+1} de ${lista.length}…`;
    try{ const blob=await shrink(file); const fd=new FormData(); fd.append("foto",blob,"foto.jpg"); const r=await api("POST","/api/fotos",fd);
      if(!draft.fotoId) draft.fotoId=r.id; else draft.fotosExtra.push(r.id); ok++; renderFoto() }
    catch(e){ msg.textContent=e&&e.status!==undefined?e.message:"Uma das imagens não abriu. Use JPG ou PNG." }
  }
  if(tirar&&!draft.fotoId){ draft.fotoId=tirar; draft.fotoModelo=tirar; fotoModeloTirada=null } // nada subiu: volta como estava
  if(ok) msg.innerHTML=`${ok===1?"Foto adicionada":ok+" fotos adicionadas"}${tirar&&fotoModeloTirada?" no lugar da foto do "+(/thingiverse/i.test(draft.linkModelo||"")?"Thingiverse":"MakerWorld"):""}. Clique em Salvar para guardar.`+(sobra?` ${sobra} ficaram de fora (máximo de 8 por produto).`:"")
    +(tirar&&fotoModeloTirada?' <button type="button" class="linkbtn" id="fotoVolta">Manter a do site também</button>':"");
  renderFoto(); renderFicha();
}
$("#fotoMsg").addEventListener("click",e=>{ if(e.target.id!=="fotoVolta"||!draft||!fotoModeloTirada) return;
  draft.fotosExtra=draft.fotosExtra||[]; if(draft.fotosExtra.length<MF_MAX&&!draft.fotosExtra.includes(fotoModeloTirada)) draft.fotosExtra.push(fotoModeloTirada);
  fotoModeloTirada=null; $("#fotoMsg").textContent="A foto do site ficou por último. Clique em Salvar para guardar."; renderFoto(); renderFicha() });
$("#f-fotos").addEventListener("change",e=>{const f=[...(e.target.files||[])];e.target.value="";addFotos(f)});
$("#fotosBtn").addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();$("#f-fotos").click()}});
$("#mfGrade").addEventListener("click",e=>{
  const b=e.target.closest("[data-ma]"); if(!b||!draft) return; const i=Number(b.closest("[data-mi]").dataset.mi), l=draft.fotosExtra;
  if(b.dataset.ma==="esq"&&i>0) [l[i-1],l[i]]=[l[i],l[i-1]];
  else if(b.dataset.ma==="capa"){ const antiga=draft.fotoId; draft.fotoId=l[i]; if(antiga) l[i]=antiga; else l.splice(i,1); $("#fotoMsg").textContent="Foto principal trocada. Clique em Salvar para guardar." }
  else if(b.dataset.ma==="rm"){ l.splice(i,1); $("#fotoMsg").textContent="Foto removida. Clique em Salvar para confirmar." }
  renderFoto(); renderFicha();
});
$("#f-foto").addEventListener("change",e=>{const f=e.target.files&&e.target.files[0];e.target.value="";setFoto(f)});
$("#fotoBtn").addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();$("#f-foto").click()}});
$("#fotoRm").addEventListener("click",()=>{discardUnsavedFoto();draft.fotoId=(draft.fotosExtra||[]).shift()||"";$("#fotoMsg").textContent="Foto removida. Clique em Salvar para confirmar.";renderFoto();renderFicha()});
document.addEventListener("paste",e=>{
  if(tab!=="novo"||!draft) return;
  const it=[...(e.clipboardData?.items||[])].find(i=>i.type.startsWith("image/"));
  if(it){e.preventDefault();setFoto(it.getAsFile())}
});

/* ---------- puxar foto, nome, tempo e peso do link do modelo ---------- */
const LINK_PUXA=/^https?:\/\/([a-z0-9-]+\.)*(makerworld\.com\/.*models\/\d+|thingiverse\.com\/thing:\d+)/i;
let linkPuxado="";
async function puxaDoLink(forcar,manual){
  if(!draft) return;
  const url=$("#f-link").value.trim(), m=$("#linkMsg");
  if(!LINK_PUXA.test(url)){ if(forcar||manual) m.textContent=url?"Esse site não deixa puxar os dados automaticamente. Abra a página do modelo, clique com o botão direito na foto, escolha \"Copiar imagem\" e cole aqui com Ctrl+V.":"Cole o link do modelo no campo acima."; return }
  if(url===linkPuxado&&!forcar) return;
  linkPuxado=url; m.textContent="Buscando dados do modelo…";
  try{
    const x=await api("GET","/api/modelo-info?url="+encodeURIComponent(url));
    if(!draft||$("#f-link").value.trim()!==url) return;
    readForm();
    const feito=[], mantido=[];
    if(x.titulo){ if(!draft.nome||forcar){draft.nome=x.titulo;$("#f-nome").value=x.titulo;feito.push("nome")} else mantido.push("nome") }
    const semPeso=!draft.filamentos.some(l=>num(l.gramas)>0);
    if(x.filamentos.length){ if(semPeso||forcar){draft.filamentos=x.filamentos.map(f=>({filId:filPorTipo(f.tipo),gramas:f.g}));feito.push(`${x.filamentos.length>1?x.filamentos.length+" cores":"filamento"} (${x.filamentos.map(f=>f.g.toLocaleString("pt-BR")+" g "+esc(f.tipo)).join(" + ")})`)} else mantido.push("gramas") }
    if(x.segundos>0){ if(!(draft.horas||draft.minutos)||forcar){draft.horas=Math.floor(x.segundos/3600);draft.minutos=Math.round((x.segundos%3600)/60);$("#f-h").value=draft.horas;$("#f-m").value=draft.minutos;feito.push(fmtH(x.segundos/3600)+" de impressão")} else mantido.push("tempo") }
    renderFilLines(); renderFicha();
    if(x.imagem&&(!draft.fotoId||forcar)){
      $("#fotoMsg").textContent="Baixando a foto do modelo…";
      try{
        const r=await fetch(x.imagem,{credentials:"same-origin"}); if(!r.ok) throw new Error();
        const blob=await r.blob();
        if(draft&&$("#f-link").value.trim()===url){ await setFoto(new File([blob],"modelo.jpg",{type:"image/jpeg"})); draft.fotoModelo=draft.fotoId||null; renderFoto(); feito.unshift("foto") }
      }catch(e){ $("#fotoMsg").textContent="Não deu para baixar a foto do modelo. Envie uma manualmente." }
    } else if(x.imagem) mantido.push("foto");
    m.innerHTML=(feito.length?`<b>Puxado do ${esc(x.site)}:</b> ${feito.join(", ")}.`:`Nada novo para puxar do ${esc(x.site)}.`)
      +(x.perfil?` Perfil: ${esc(x.perfil)}.`:"")
      +(mantido.length?` Mantive o que você já tinha preenchido (${mantido.join(", ")}). <button type="button" class="linkbtn" id="linkForca">Trocar pelos dados do link</button>`:"")
      +(x.filamentos.length?" Confira o filamento de cada linha e quantas peças saem por impressão.":"");
  }catch(err){ linkPuxado=""; m.textContent=err.message }
}
$("#f-link").addEventListener("change",()=>puxaDoLink(false));
$("#f-link").addEventListener("paste",()=>setTimeout(()=>puxaDoLink(false),0));
$("#btnPuxaFoto").addEventListener("click",()=>{linkPuxado="";puxaDoLink(false,true)});
$("#linkMsg").addEventListener("click",e=>{ if(e.target.id==="linkForca") puxaDoLink(true) });

/* ---------- configuração ---------- */
const MAQ=[["tarifaKwh","Tarifa de energia","R$/kWh",0.01,"Na sua conta de luz, com impostos"],
  ["consumoW","Consumo médio da A1","W",1,"Em média uns 100 W imprimindo PLA"],
  ["valorImpressora","Valor pago na impressora","R$",1,""],
  ["vidaUtilH","Vida útil estimada","h",100,"Para dividir o custo da máquina"],
  ["manutencaoH","Manutenção por hora","R$/h",0.05,"Bicos, placas e peças de troca"]];
const NEG=[["falhaPct","Reserva para falhas","%",1,"Impressões perdidas e testes"],
  ["maoObraH","Valor da sua hora","R$/h",1,"Pós-processamento e embalagem"],
  ["impostoPct","Imposto sobre a venda","%",0.5,"MEI paga valor fixo: deixe 0"],
  ["margemPct","Margem de lucro padrão","%",1,"Sobre o preço de venda"]];
function fieldHTML([k,label,un,step,hint]){
  const pre=un==="R$";
  return `<label class="f">${label}${hint?`<span class="hint">${hint}</span>`:""}<div class="unit${pre?" pre":""}">${pre?"<span>R$</span>":""}<input type="number" step="${step}" min="0" id="cfg-${k}" data-k="${k}" value="${esc(cfg[k])}">${pre?"":`<span>${un}</span>`}</div></label>`;
}
function renderConfig(){
  $("#cfgMaquina").innerHTML=MAQ.map(fieldHTML).join("");
  $("#cfgNegocio").innerHTML=NEG.map(fieldHTML).join("");
  $("#cfgFil").innerHTML=cfg.filamentos.map((f,i)=>`<div class="fil-line" data-i="${i}">
    <input id="cf-n-${i}" data-f="nome" value="${esc(f.nome)}" aria-label="Nome do filamento">
    <div class="unit pre"><span>R$</span><input id="cf-p-${i}" data-f="precoKg" type="number" step="1" min="0" value="${esc(f.precoKg)}" aria-label="Preço por kg"></div>
    <button class="btn ghost edit-only" data-rmfil="${i}" aria-label="Remover filamento" ${cfg.filamentos.length<2?"disabled":""}>✕</button></div>`).join("");
  $("#cfgCanais").innerHTML=cfg.canais.map((c,i)=>`<tr data-i="${i}">
    <td><input id="cc-n-${i}" data-c="nome" value="${esc(c.nome)}" aria-label="Nome do canal"></td>
    <td class="n"><input id="cc-c-${i}" data-c="comissaoPct" type="number" step="0.5" min="0" value="${esc(c.comissaoPct)}" aria-label="Comissão"></td>
    <td class="n"><input id="cc-f-${i}" data-c="tarifaFixa" type="number" step="0.25" min="0" value="${esc(c.tarifaFixa)}" aria-label="Tarifa fixa"></td>
    <td class="n"><input id="cc-l-${i}" data-c="fixaAbaixoDe" type="number" step="1" min="0" value="${esc(c.fixaAbaixoDe)}" aria-label="Fixa abaixo de"></td>
    <td><button class="btn ghost edit-only" data-rmcanal="${i}" aria-label="Remover canal" ${cfg.canais.length<2?"disabled":""}>✕</button></td></tr>`).join("");
  renderLoja();
  if(!podeEditar()) $("#p-config").querySelectorAll("input").forEach(i=>i.disabled=true);
}
let saveT=null;
function saveCfg(){
  clearTimeout(saveT);
  saveT=setTimeout(async()=>{
    if(!podeEditar()) return;
    try{await api("PUT","/api/config",clone(cfg))}catch(e){toast(e.message)}
  },700);
  renderLista();
}
$("#p-config").addEventListener("input",e=>{
  const t=e.target;
  if(t.dataset.k){cfg[t.dataset.k]=num(t.value)}
  else if(t.dataset.f){const i=+t.closest("[data-i]").dataset.i;cfg.filamentos[i][t.dataset.f]=t.dataset.f==="nome"?t.value:num(t.value)}
  else if(t.dataset.c){const i=+t.closest("[data-i]").dataset.i;cfg.canais[i][t.dataset.c]=t.dataset.c==="nome"?t.value:num(t.value)}
  else return;
  saveCfg();
});
$("#p-config").addEventListener("click",e=>{
  const rf=e.target.closest("[data-rmfil]"), rc=e.target.closest("[data-rmcanal]");
  if(rf){cfg.filamentos.splice(+rf.dataset.rmfil,1);renderConfig();saveCfg()}
  if(rc){cfg.canais.splice(+rc.dataset.rmcanal,1);renderConfig();saveCfg()}
});
$("#btnAddFilCfg").addEventListener("click",()=>{cfg.filamentos.push({id:"f-"+uid(),nome:"Novo filamento",precoKg:100});renderConfig();saveCfg()});
$("#btnAddCanal").addEventListener("click",()=>{cfg.canais.push({id:"c-"+uid(),nome:"Novo canal",comissaoPct:0,tarifaFixa:0,fixaAbaixoDe:0});renderConfig();saveCfg()});

/* ---------- tendências ---------- */
const TRENDS=[
  {q:"name keychain",t:"Chaveiros personalizados com nome ou logo",cat:"Personalizados",faixa:"R$ 8 – 25",fil:"PLA 2–4 cores",dif:"Fácil",p:"Vendem muito em lote para festas, empresas e escolas. Use o AMS lite para letras em outra cor e imprima 10 a 20 por mesa.",g:"6–12 g",tempo:"15–30 min/un. em lote"},
  {q:"QR code sign",t:"Placas de Pix, Wi‑Fi e QR code",cat:"Personalizados",faixa:"R$ 25 – 60",fil:"PLA 2 cores",dif:"Fácil",p:"Muito procuradas por comércios, salões e restaurantes. O QR code em duas cores fica nítido e tem custo baixo.",g:"25–50 g",tempo:"1–2 h"},
  {q:"gridfinity",t:"Organizadores de mesa e gaveta (Gridfinity)",cat:"Casa e escritório",faixa:"R$ 25 – 90",fil:"PLA / PETG",dif:"Fácil",p:"Separadores de gaveta, porta-canetas e bandejas modulares. Dá para vender em kits e por medida.",g:"40–150 g",tempo:"2–5 h"},
  {q:"headset stand",t:"Suportes de headset, controle e celular",cat:"Setup gamer",faixa:"R$ 30 – 80",fil:"PLA Matte / PETG",dif:"Fácil",p:"O público gamer paga bem por acabamento fosco e cores combinando com o setup. Suportes para Alexa/Echo também vendem.",g:"60–150 g",tempo:"3–6 h"},
  {q:"vase",t:"Vasos e cachepôs decorativos",cat:"Decoração",faixa:"R$ 30 – 90",fil:"PLA Matte",dif:"Fácil",p:"Modelos ondulados, low-poly e em modo vaso imprimem rápido e com pouco material. Funcionam muito bem no Instagram.",g:"50–150 g",tempo:"2–5 h"},
  {q:"lithophane lamp",t:"Luminárias e litofanias com foto",cat:"Decoração",faixa:"R$ 60 – 150",fil:"PLA branco",dif:"Média",p:"Litofania com foto do cliente vende como presente (Dia das Mães, Natal, casamento). Fica mais lucrativa com base de LED.",g:"60–120 g",tempo:"4–8 h"},
  {q:"articulated dragon",t:"Brinquedos articulados e fidgets",cat:"Brinquedos",faixa:"R$ 20 – 90",fil:"PLA silk / multicor",dif:"Fácil",p:"Dragões, polvos e bichos articulados vendem bem para crianças e colecionadores. Só use modelos com licença comercial.",g:"30–200 g",tempo:"2–10 h"},
  {q:"cake topper",t:"Topos de bolo e lembrancinhas de festa",cat:"Festas",faixa:"R$ 20 – 60",fil:"PLA / PLA glitter",dif:"Fácil",p:"Topo de bolo com nome e idade, além de lembrancinhas personalizadas em quantidade. A demanda é constante.",g:"15–40 g",tempo:"1–2 h"},
  {q:"cookie cutter",t:"Cortadores de biscoito e carimbos de confeitaria",cat:"Cozinha",faixa:"R$ 10 – 35",fil:"PLA / PETG",dif:"Fácil",p:"Muito procurados por confeiteiras. Informe que é para contato rápido com a massa: o PLA comum não tem certificação alimentar.",g:"8–25 g",tempo:"30–60 min"},
  {q:"pet tag",t:"Acessórios para pets",cat:"Pets",faixa:"R$ 20 – 60",fil:"PETG",dif:"Fácil",p:"Porta-saquinho, plaquinhas com nome e telefone, e suportes de comedouro. As plaquinhas personalizadas têm ótima margem.",g:"10–80 g",tempo:"30 min–3 h"},
  {q:"replacement part",t:"Peças de reposição e adaptadores",cat:"Utilidades",faixa:"R$ 15 – 60",fil:"PETG",dif:"Média",p:"Botões, clipes, suportes de prateleira e tampas. Exige medir bem, mas tem pouca concorrência e o cliente aceita pagar mais.",g:"5–50 g",tempo:"30 min–2 h"},
  {q:"coaster",t:"Porta-copos e itens de cozinha temáticos",cat:"Casa e escritório",faixa:"R$ 30 – 70 (kit)",fil:"PLA multicor / TPU",dif:"Fácil",p:"Kits de porta-copos com suporte, temáticos ou com logo. Funcionam bem como presente corporativo.",g:"40–100 g",tempo:"2–4 h"}
];
let trendCat="Todas";
function renderTrends(){
  const cats=["Todas",...new Set(TRENDS.map(x=>x.cat))];
  $("#trendFilter").innerHTML=cats.map(c=>`<button class="btn ${c===trendCat?"primary":""}" data-cat="${esc(c)}" style="padding:6px 12px">${esc(c)}</button>`).join("");
  $("#trends").innerHTML=TRENDS.filter(x=>trendCat==="Todas"||x.cat===trendCat).map((x,i)=>`<article class="trend">
    <div class="meta"><span class="pill acc">${esc(x.cat)}</span><span class="pill">${esc(x.fil)}</span><span class="pill ${x.dif==="Fácil"?"good":""}">${esc(x.dif)}</span></div>
    <div class="t">${esc(x.t)}</div><p>${esc(x.p)}</p>
    <p class="num" style="font-size:12px">Típico: ${esc(x.g)} · ${esc(x.tempo)}</p>
    <div class="src"><a href="https://makerworld.com/pt/search/models?keyword=${encodeURIComponent(x.q)}" target="_blank" rel="noopener">Modelos no MakerWorld ↗</a><a href="https://www.printables.com/search/models?q=${encodeURIComponent(x.q)}" target="_blank" rel="noopener">Printables ↗</a></div>
    <div class="foot"><span class="faixa">${esc(x.faixa)}</span><button class="btn edit-only" data-trend="${TRENDS.indexOf(x)}">Cadastrar</button></div></article>`).join("");
}
$("#trendFilter").addEventListener("click",e=>{const b=e.target.closest("[data-cat]");if(!b)return;trendCat=b.dataset.cat;renderTrends()});
$("#trends").addEventListener("click",e=>{const b=e.target.closest("[data-trend]");if(!b)return;const x=TRENDS[+b.dataset.trend];
  const p=blank();p.nome=x.t;p.categoria=x.cat;startForm(p);setTab("novo");$("#f-nome").select()});

/* ---------- dados ---------- */
function mergeCfg(d){
  const c=clone(DEFAULTS);
  for(const k of Object.keys(c)) if(d&&d[k]!==undefined) c[k]=d[k];
  if(!Array.isArray(c.filamentos)||!c.filamentos.length) c.filamentos=clone(DEFAULTS.filamentos);
  if(!Array.isArray(c.canais)||!c.canais.length) c.canais=clone(DEFAULTS.canais);
  c.loja={...clone(DEFAULTS.loja),...(d&&d.loja||{})};
  return c;
}
function refreshAll(){
  renderLista();
  if(tab==="config"&&!$("#p-config").contains(document.activeElement)) renderConfig();
  if(tab==="novo"&&draft){ if(!$("#form").contains(document.activeElement)) renderFilLines(); renderFicha(); }
}


/* ---------- utilidades de pedido ---------- */
const ST={orcamento:"Orçamento",aprovado:"Aprovado",imprimindo:"Imprimindo",pronto:"Pronto",entregue:"Entregue",cancelado:"Cancelado"};
const ST_NEXT={orcamento:["aprovado","Aprovar"],aprovado:["imprimindo","Começar a imprimir"],imprimindo:["pronto","Marcar pronto"],pronto:["entregue","Entregar"]};
const ST_CLS={orcamento:"",aprovado:"acc",imprimindo:"warn",pronto:"good",entregue:"good",cancelado:"bad"};
const addDias=(iso,d)=>{const x=new Date(iso+"T12:00:00");x.setDate(x.getDate()+d);return x.toISOString().slice(0,10)};
const diasAte=iso=>Math.round((new Date(iso+"T12:00:00")-new Date(hojeISO()+"T12:00:00"))/86400000);
const ddmm=iso=>iso?iso.slice(8,10)+"/"+iso.slice(5,7):"—";
const soDig=s=>String(s||"").replace(/\D/g,"");
function waNum(s){let d=soDig(s);if(!d)return "";if(d.length<=11)d="55"+d;return d}
function waLink(num,texto){const n=waNum(num);return "https://wa.me/"+(n||"")+"?text="+encodeURIComponent(texto)}
function totPed(p){
  let bruto=0,custo=0,horas=0,gramas=0;
  for(const i of p.itens||[]){const q=num(i.quantidade);bruto+=q*num(i.preco_unit);custo+=q*num(i.custo_unit);if(!i.doEstoque){horas+=q*num(i.horas_unit);for(const f of i.fil||[])gramas+=q*num(f.g)}}
  const total=bruto-num(p.desconto)+num(p.freteCliente);
  const lucro=total-num(p.taxas)-num(p.freteVoce)-custo-num(p.freteCliente)*0;
  return {bruto,total,custo,horas,gramas,lucro,receber:Math.max(0,total-num(p.sinal))};
}
/* etapas do pedido: 1 orçamento → 2 entrada (50%) → 3 arte → 4 produção → 5 pronto → entregue.
   O servidor manda a etapa em p.etapa e não deixa pular (sem entrada e arte não vai para a produção). */
const ETAPA={orcamento:["1 · Orçamento",""],pagamento:["2 · Aguardando entrada","warn"],arte:["3 · Arte","acc"],producao:["4 · Produção","acc"],pronto:["5 · Pronto","good"],entregue:["Entregue","good"],recusado:["Recusado","bad"],cancelado:["Cancelado","bad"]};
const etapaPed=p=>p.etapa||(p.status==="aprovado"||p.status==="imprimindo"?"producao":p.status);
/* o próximo passo de cada etapa: [texto do botão, ação, destaque] */
function proximoPasso(p){
  const e=etapaPed(p), a=(p.artes||[]).at(-1);
  if(e==="orcamento") return ["Mandar orçamento","msg",true];
  if(e==="pagamento") return ["Confirmar entrada","entrada",!!p.pagInformado];
  if(e==="arte") return !a||a.status==="ajuste"?[a?"Enviar nova versão da arte":"Enviar arte","arte",true]:["Arte com o cliente","arte",false];
  if(e==="producao") return p.status==="imprimindo"?["Marcar pronto","pronto",true]:["Começar a imprimir","imprimindo",true];
  if(e==="pronto") return ["Entregar","entregue",true];
  return null;
}
/* entrada pedida ao cliente: valor do pedido ou % padrão da loja */
const entradaPct=()=>cfg.loja.entradaPct===""||cfg.loja.entradaPct==null?50:Math.max(0,Math.min(100,num(cfg.loja.entradaPct)));
const entradaPed=p=>{const t=totPed(p).total; if(p.pagarTudo) return t; return p.entrada!=null&&p.entrada!==""?Math.min(num(p.entrada),t):+(t*entradaPct()/100).toFixed(2)};
const resumoItens=p=>(p.itens||[]).map(i=>`${num(i.quantidade).toLocaleString("pt-BR")}× ${i.descricao}`).join(", ");

/* ---------- pedidos ---------- */
let pedidos=[], pedFiltro="ativos", pedBusca="", pedForm=null, pedCarregado=false;
async function carregaPedidos(){
  try{ pedidos=await api("GET","/api/pedidos"); pedCarregado=true; renderPedidos(); renderFila(); if(tab==="fila") renderImpressoras(); atualizaBadge(); atualizaBadgeMan(); recalcCatalogo();
    if(tab==="manutencao") renderManutencao(); if(tab==="kits") renderKits() }catch(e){ if(e.status!==401) toast(e.message) }
}
function filtraPed(){
  const b=pedBusca.trim().toLowerCase();
  return pedidos.filter(p=>{
    const e=etapaPed(p);
    if(pedFiltro==="ativos"&&["entregue","cancelado","recusado"].includes(e)) return false;
    if(pedFiltro==="fim"&&!["cancelado","recusado"].includes(e)) return false;
    if(!["ativos","todos","fim"].includes(pedFiltro)&&e!==pedFiltro) return false;
    if(b&&!(`#${p.numero} ${p.cliente} ${resumoItens(p)} ${p.whatsapp||""}`.toLowerCase().includes(b))) return false;
    return true;
  });
}
function prazoPill(p){
  if(!p.prazo) return `<span class="pcat">sem prazo</span>`;
  if(["entregue","cancelado"].includes(p.status)) return `<span class="num">${ddmm(p.prazo)}</span>`;
  const d=diasAte(p.prazo);
  const cls=d<0?"bad":d<=1?"warn":"";
  const t=d<0?`atrasado ${-d}d`:d===0?"hoje":d===1?"amanhã":`em ${d} dias`;
  return `<span class="num">${ddmm(p.prazo)}</span> <span class="pill ${cls}">${t}</span>`;
}
// Atalhos que aparecem na linha de cada pedido; a lista escolhida fica na configuração (vale em todos os aparelhos).
const ATALHOS=[["link","Link do cliente"],["ver","Ver como o cliente"],["msg","WhatsApp"],["arte","Arte"],["prop","Proposta"],["etiq","Etiqueta"],["edit","Editar"]];
const ATALHO_PADRAO=[]; // linha limpa: só o próximo passo e o ⋯; quem quiser marca atalhos em "Personalizar atalhos"
let atalhosAberto=false;
const atalhosPed=()=>Array.isArray(cfg.atalhosPedido)?cfg.atalhosPedido.filter(k=>ATALHOS.some(a=>a[0]===k)):ATALHO_PADRAO;
function atalhoBtn(k,p,e){
  const fim=["cancelado","recusado"].includes(e);
  if(fim&&["link","ver","arte","prop"].includes(k)) return "";
  if(k==="edit"&&p.status==="entregue") return "";
  if(k==="ver") return p.token?`<a class="btn sm" href="/pedido/${esc(p.token)}" target="_blank" rel="noopener" title="Ver como o cliente vê">Ver</a>`:`<button class="btn sm" data-pa="ver" title="Ver como o cliente vê">Ver</button>`;
  if(k==="etiq") return `<a class="btn sm" href="/imprimir/pedido/${encodeURIComponent(p.id)}" target="_blank" rel="noopener">Etiqueta</a>`;
  const nome={link:"Link",msg:"WhatsApp",arte:"Arte",prop:"Proposta",edit:"Editar"}[k];
  return `<button class="btn sm${["arte","prop","edit"].includes(k)?" edit-only":""}" data-pa="${k}"${k==="link"?' title="Copiar o link do pedido para mandar ao cliente"':""}>${nome}</button>`;
}
function renderPedidos(){
  const cont={ativos:0,todos:pedidos.length,fim:0};
  for(const p of pedidos){const e=etapaPed(p); cont[e]=(cont[e]||0)+1; if(["cancelado","recusado"].includes(e)) cont.fim++; else if(e!=="entregue") cont.ativos++}
  const chips=[["ativos","Em andamento"],["orcamento","1 Orçamento"],["pagamento","2 Entrada"],["arte","3 Arte"],["producao","4 Produção"],["pronto","5 Pronto"],["entregue","Entregues"],["fim","Recusados"],["todos","Todos"]];
  $("#pedChips").innerHTML=chips.map(([k,n])=>`<button class="chip${pedFiltro===k?" on":""}" data-pf="${k}">${n} <b>${cont[k]||0}</b></button>`).join("");
  const lst=filtraPed();
  if(!pedCarregado){ $("#pedLista").innerHTML=`<div class="card empty"><h2>Carregando pedidos…</h2></div>`; return }
  if(!lst.length){ $("#pedLista").innerHTML=`<div class="card empty"><h2>${pedidos.length?"Nenhum pedido neste filtro":"Nenhum pedido ainda"}</h2><p>Crie um orçamento com os produtos, gere a mensagem para o WhatsApp e acompanhe até a entrega. Quando o pedido é entregue, a venda entra sozinha no Financeiro.</p><button class="btn primary edit-only" data-pa="novo">+ Novo pedido</button></div>`; return }
  const at=atalhosPed();
  $("#pedLista").innerHTML=`${atalhosAberto?`<div class="card atalhos"><div><b>Atalhos na linha do pedido</b><span class="pcat">Marque o que você mais usa. O resto continua no menu ⋯.</span></div>
    <div class="row" style="gap:8px">${ATALHOS.map(([k,n])=>`<label class="chk"><input type="checkbox" data-at="${k}"${at.includes(k)?" checked":""}${podeEditar()?"":" disabled"}> ${n}</label>`).join("")}</div>
    <button class="btn sm" data-pa="atalhosOk">Pronto</button></div>`:""}<div class="tablewrap"><table class="ajusta"><thead><tr><th>Nº</th><th>Cliente e itens</th><th class="n">Total</th><th>Etapa e próximo passo</th><th></th></tr></thead><tbody>
  ${lst.map(p=>{const t=totPed(p), e=etapaPed(p), et=ETAPA[e]||["",""], px=proximoPasso(p), a=(p.artes||[]).at(-1);
    const det=e==="pagamento"?(p.pagInformado?"cliente avisou que pagou":`falta ${brl(Math.max(0,entradaPed(p)-num(p.sinal)))}`)
      :e==="arte"?(!a?"enviar a arte":a.status==="ajuste"?"cliente pediu ajuste":`${VV(a.v)} com o cliente`)
      :e==="producao"?(p.status==="imprimindo"?"imprimindo":"na fila"):e==="pronto"&&t.receber>0?`falta ${brl(t.receber)}`:e==="recusado"&&p.resposta?.motivo?`“${p.resposta.motivo}”`:"";
    return `<tr data-pid="${esc(p.id)}"><td class="num">#${p.numero}</td>
      <td style="max-width:320px"><div class="pname">${esc(p.cliente)}${p.origem==="catalogo"?' <span class="pill acc">catálogo</span>':""}</div><div class="pcat clip">${esc(resumoItens(p))}${p.prazo&&!["entregue","recusado","cancelado"].includes(e)?` · até ${ddmm(p.prazo)}`:""}</div></td>
      <td class="n">${brl(t.total)}</td>
      <td><div class="etl"><span class="pill ${et[1]}">${et[0]}</span>${det?`<span class="pcat">${esc(det)}</span>`:""}</div>${num(p.sinal)>0&&!["cancelado","recusado"].includes(e)?`<div class="pagotx">✓ ${t.receber<=0.004?"Pagamento confirmado":`Entrada de ${brl(num(p.sinal))} confirmada`}${formaPag(p)?` · ${formaPag(p)}`:""}</div>`:""}</td>
      <td class="pact"><div class="row atl">
        ${px?`<button class="btn sm ${px[2]?"primary":""} edit-only" data-pa="passo">${px[0]}</button>`:""}
        ${at.map(k=>atalhoBtn(k,p,e)).join("")}
        <details class="mais"><summary class="btn sm ghost" aria-label="Mais opções">⋯</summary><div class="menu">
          ${["cancelado","recusado"].includes(e)?"":'<button data-pa="link">Copiar link do cliente</button>'}
          ${["cancelado","recusado"].includes(e)?"":p.token?`<a href="/pedido/${esc(p.token)}" target="_blank" rel="noopener">Ver como o cliente vê</a>`:'<button data-pa="ver">Ver como o cliente vê</button>'}
          <button data-pa="msg">Abrir no WhatsApp</button>
          <button data-pa="msgEdit">Editar mensagem do WhatsApp</button>
          ${p.status!=="entregue"?'<button class="edit-only" data-pa="edit">Editar pedido</button>':""}
          <button class="edit-only" data-pa="arte">Arte</button>
          <button class="edit-only" data-pa="prop">Proposta em PDF</button>
          <button data-pa="etiq">Etiqueta 10×15</button>
          <button data-pa="atalhos">Personalizar atalhos…</button>
          <button class="edit-only" data-pa="del">Excluir pedido</button>
          <label class="edit-only">Mudar status <select data-pa="st">${Object.entries(ST).map(([k,n])=>`<option value="${k}"${k===p.status?" selected":""}>${n}</option>`).join("")}</select></label>
        </div></details>
      </div></td></tr>`}).join("")}
  </tbody></table></div>`;
}
$("#pedLista").addEventListener("change",e=>{
  const c=e.target.closest("[data-at]"); if(!c) return;
  const marcados=[...$("#pedLista").querySelectorAll("[data-at]:checked")].map(x=>x.dataset.at);
  cfg.atalhosPedido=ATALHOS.map(a=>a[0]).filter(k=>marcados.includes(k)); saveCfg(); renderPedidos();
});
$("#pedChips").addEventListener("click",e=>{const b=e.target.closest("[data-pf]");if(!b)return;pedFiltro=b.dataset.pf;renderPedidos()});
$("#pedBusca").addEventListener("input",e=>{pedBusca=e.target.value;renderPedidos()});
$("#btnNovoPed").addEventListener("click",()=>abrePedido(null));
async function executaPasso(p,b){
  const px=proximoPasso(p); if(!px) return;
  b?.closest("details")?.removeAttribute("open");
  if(px[1]==="msg") return zapDireto(p,"orcamento");
  if(px[1]==="arte") return abreArte(p);
  if(px[1]==="entrada"){
    const v=Math.max(0,entradaPed(p)-num(p.sinal));
    if(b&&b.dataset.ok!=="1"){ b.dataset.ok="1"; b.textContent=`Confirmar ${brl(v)} recebidos?`; b.classList.add("primary"); setTimeout(()=>{ if(b.isConnected&&b.dataset.ok==="1"){ b.dataset.ok=""; b.textContent=px[0] } },6000); return }
    try{ const r=await api("POST","/api/pedidos/"+encodeURIComponent(p.id)+"/confirmar-entrada"); const i=pedidos.findIndex(x=>x.id===p.id); if(i>=0) pedidos[i]=r;
      toast(`Entrada confirmada e lançada no caixa.${r.etapa==="arte"?" Agora envie a arte.":""}`); renderPedidos(); renderFila(); if(r.etapa==="arte") abreArte(r) }catch(err){ toast(err.message) }
    return;
  }
  return mudaStatus(p,px[1]);
}
// Entregar com valor em aberto: pergunta se o restante foi recebido. Devolve true (recebi), false (fica pendente) ou null (desistiu).
function perguntaRestante(p,v){
  return new Promise(ok=>{
    const dlg=document.createElement("dialog"); dlg.className="pres"; dlg.style.maxWidth="420px"; let resp=null;
    dlg.innerHTML=`<div class="pres-cab"><div><small>Pedido</small><b>#${p.numero}</b></div><div class="pres-cli"><b>${esc(p.cliente)}</b></div></div>
      <div class="pres-corpo stack"><h3 style="margin:0">Faltam ${brl(v)}. O cliente já pagou?</h3><p class="note" style="margin:0">Se ainda não pagou, a venda fica em Pagamentos pendentes, na tela Hoje, até você marcar como paga.</p>
      <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn primary" type="button" data-rr="sim">Recebi ${brl(v)}</button><button class="btn" type="button" data-rr="nao">Ainda não pagou</button><button class="btn ghost" type="button" data-rr="">Cancelar</button></div></div>`;
    dlg.addEventListener("click",e=>{ const b=e.target.closest("[data-rr]"); if(!b) return; resp=b.dataset.rr==="sim"?true:b.dataset.rr==="nao"?false:null; dlg.close() });
    dlg.addEventListener("close",()=>{ dlg.remove(); ok(resp) });
    document.body.appendChild(dlg); dlg.showModal();
  });
}
async function mudaStatus(p,novo){
  let recebido;
  if(novo==="entregue"&&p.status!=="entregue"&&!["pagamento","arte"].includes(etapaPed(p))){ const falta=totPed(p).receber;
    if(falta>0.004){ recebido=await perguntaRestante(p,falta); if(recebido===null){ renderPedidos(); return } } }
  try{
    const g=["aprovado","imprimindo"].includes(p.status)&&["pronto","entregue"].includes(novo)?agenda().res.get(p.id):null; // horas vão para a impressora da fila
    const r=await api("POST","/api/pedidos/"+encodeURIComponent(p.id)+"/status",{status:novo,impressora:g?.imp||"",...(recebido!==undefined?{recebido}:{})});
    const i=pedidos.findIndex(x=>x.id===p.id); if(i>=0) pedidos[i]=r.pedido;
    toast(novo==="entregue"?(r.pedido.emAberto>0?"Pedido entregue. Falta receber":"Pedido entregue. Venda lançada no Financeiro"):`Pedido #${p.numero}: ${ST[novo]}`);
    for(const a of r.avisos||[]) setTimeout(()=>toast(a),2700);
    renderPedidos(); renderFila(); if(novo==="pronto"&&tab==="fila") carregaImpressoes();
    if(novo==="entregue"||novo==="pronto"){ if(r.pedido.itens.some(i=>i.doEstoque)) carregaDados(); if(tab==="estoque") carregaRolos() }
    if((novo==="pronto"||novo==="entregue")&&tab==="pedidos") abreMsg(r.pedido,novo==="pronto"?"pronto":"obrigado");
  }catch(err){ toast(err.message) }
}
$("#pedLista").addEventListener("click",async e=>{
  if(!e.target.closest("[data-pa],a,button,select,details,label,input")){ // clique no pedido abre o resumo
    const tr=e.target.closest("tr[data-pid]"), p=tr&&pedidos.find(x=>x.id===tr.dataset.pid);
    if(p) return abreResumo(p);
  }
  e.target.closest("details.mais .menu a")?.closest("details")?.removeAttribute("open");
  const b=e.target.closest("[data-pa]"); if(!b||b.tagName==="SELECT") return;
  if(b.tagName==="BUTTON") b.closest("details.mais")?.removeAttribute("open");
  if(b.dataset.pa==="novo") return abrePedido(null);
  if(b.dataset.pa==="atalhos"){ atalhosAberto=true; renderPedidos(); $("#pedLista .atalhos")?.scrollIntoView({behavior:"smooth",block:"nearest"}); return }
  if(b.dataset.pa==="atalhosOk"){ atalhosAberto=false; renderPedidos(); return }
  const p=pedidos.find(x=>x.id===b.closest("[data-pid]")?.dataset.pid); if(!p) return;
  const a=b.dataset.pa;
  if(a==="next") mudaStatus(p,ST_NEXT[p.status][0]);
  if(a==="edit") abrePedido(p);
  if(a==="msg") zapDireto(p);
  if(a==="msgEdit") abreMsg(p);
  if(a==="del"){ const td=b.closest("tr").querySelector("td.pact"); const ent=p.status==="entregue"||(etapaPed(p)==="entregue");
    td.innerHTML=`<span class="confirm" style="white-space:normal;display:inline-flex;flex-direction:column;gap:6px;align-items:flex-end">Excluir o pedido #${p.numero}?${ent?'<small class="pcat">A venda dele também sai do Financeiro.</small>':""}<span class="row" style="gap:6px;flex-wrap:nowrap"><button class="btn sm danger" data-pa="delok">Excluir</button><button class="btn sm ghost" data-pa="delno">Manter</button></span></span>`; return }
  if(a==="delno"){ renderPedidos(); return }
  if(a==="delok"){ try{ await api("DELETE","/api/pedidos/"+encodeURIComponent(p.id)); pedidos=pedidos.filter(x=>x.id!==p.id); renderPedidos(); renderFila(); toast(`Pedido #${p.numero} excluído`) }catch(err){ toast(err.message) } return }
  if(a==="link") linkDe(p).then(async l=>{ if(!l) return toast("Não deu para gerar o link."); try{await navigator.clipboard.writeText(l);toast("Link do cliente copiado")}catch(e){toast(l)} });
  if(a==="etiq") return window.open("/imprimir/pedido/"+encodeURIComponent(p.id),"_blank","noopener");
  if(a==="ver"){ const w=window.open("","_blank"); linkDe(p).then(l=>{ if(l&&w){ w.location=l; renderPedidos() } else { w?.close(); toast("Não deu para gerar o link.") } }); return } // abre a aba antes do await para o navegador não bloquear
  if(a==="passo") executaPasso(p,b);
  if(a==="prop") abreProposta(p);
  if(a==="arte") abreArte(p);
});
$("#pedLista").addEventListener("change",e=>{
  const s=e.target.closest('select[data-pa="st"]'); if(!s) return;
  const p=pedidos.find(x=>x.id===s.closest("[data-pid]").dataset.pid); if(p&&s.value!==p.status) mudaStatus(p,s.value);
});

/* formulário do pedido */
function itemDeProduto(p,canalNome,qtd){
  const r=calc(p), ch=r.canais.find(c=>c.nome===canalNome)||r.canais[0];
  const preco=num(p.precoCatalogo)>0?num(p.precoCatalogo):num(p.precoVenda)>0?num(p.precoVenda):(ch?.sugerido||0);
  const uni=r.uni;
  return {produto_id:p.id,descricao:p.nome,quantidade:qtd||1,preco_unit:+preco.toFixed(2),custo_unit:+r.custo.toFixed(2),horas_unit:+r.horasUnid.toFixed(4),
    personalizacao:"",doEstoque:false,fil:(p.filamentos||[]).filter(l=>num(l.gramas)>0).map(l=>({filId:l.filId,g:+(num(l.gramas)/uni).toFixed(2)}))};
}
// Pagamentos do Mercado Pago no pedido: forma do último e taxas somadas (estornados ficam de fora).
const pagosMP=p=>(p.mpPagamentos||[]).filter(x=>!x.estornado);
const formaPag=p=>pagosMP(p).at(-1)?.forma||((p.mpPagos||[]).length?"Mercado Pago":"");
const taxaMP=p=>pagosMP(p).reduce((s,x)=>s+num(x.taxa),0);

// Avisos de pagamento: o painel pergunta a cada 30 s e mostra um cartão no canto (e notificação do navegador, se liberada).
let avisosVistos=new Set();
async function checaAvisos(forcar){
  if(!me) return;
  let lista; try{ lista=await api("GET","/api/avisos") }catch(e){ return }
  const novos=lista.filter(a=>!avisosVistos.has(a.pedido+":"+a.i+":"+a.em));
  if(!novos.length){ renderAvisos(lista); if(forcar){ await carregaPedidos(); if(tab==="hoje") renderHoje() } return }
  for(const a of novos){ avisosVistos.add(a.pedido+":"+a.i+":"+a.em);
    try{ if("Notification" in window&&Notification.permission==="granted") new Notification(tituloAviso(a),{body:`${a.cliente} · ${brl(a.valor)} · ${a.forma}`}) }catch(e){} }
  if(novos.some(a=>["pago","novo"].includes(a.tipo))) somPagamento();
  renderAvisos(lista); await carregaPedidos(); if(tab==="hoje") renderHoje();
}
const tituloAviso=a=>a.tipo==="avaliacao"?`Pedido #${a.numero} avaliado: ${a.forma}`:a.tipo==="novo"?`Novo pedido #${a.numero} pelo catálogo`:a.tipo==="pago"?`Pedido #${a.numero} pago`:a.tipo==="pago-cancelado"?`Pedido #${a.numero} está cancelado, mas foi pago`:a.tipo==="contestado"?`Pedido #${a.numero}: pagamento contestado`:`Pedido #${a.numero}: pagamento estornado`;
function renderAvisos(lista){
  const nPag=new Set(lista.filter(a=>a.tipo==="pago").map(a=>a.pedido)).size, bp=$("#badgePag");
  if(bp){ bp.hidden=!nPag; bp.textContent=nPag; bp.title=nPag+" pedido(s) pago(s) que você ainda não viu" }
  let box=$("#avisosPag"); if(!box){ box=document.createElement("div"); box.id="avisosPag"; document.body.appendChild(box) }
  const pode="Notification" in window&&Notification.permission==="default";
  box.innerHTML=lista.slice(0,4).map(a=>`<div class="avp ${["pago","novo"].includes(a.tipo)?"ok":"bad"}" data-ap="${esc(a.pedido)}">
      <span class="avp-ic" aria-hidden="true">${a.tipo==="avaliacao"?"☆":a.tipo==="novo"?"★":a.tipo==="pago"?"✓":a.tipo==="pago-cancelado"?"!":"↩"}</span>
      <div><b>${esc(tituloAviso(a))}</b><small>${esc(a.cliente)}${a.tipo==="avaliacao"?" · veja em Pedidos › Clientes":` · ${brl(a.valor)} · ${esc(a.forma||"")}`}</small>${["estornado","contestado"].includes(a.tipo)?`<small>O pedido voltou a esperar o pagamento.</small>`:a.tipo==="pago-cancelado"?`<small>Devolva pelo Mercado Pago ou reabra o pedido.</small>`:""}</div>
      <button class="btn sm" data-av="ver">Ver</button><button class="avp-x" data-av="ok" aria-label="Dispensar">✕</button>
    </div>`).join("")+(lista.length&&pode?`<button class="avp-notif" data-av="notif">Avisar também no navegador</button>`:"");
}
document.addEventListener("click",async e=>{
  const b=e.target.closest("[data-av]"); if(!b) return;
  if(b.dataset.av==="notif"){ try{ await Notification.requestPermission() }catch(err){} return checaAvisos() }
  const id=b.closest("[data-ap]")?.dataset.ap; if(!id) return;
  try{ await api("POST","/api/avisos/visto",{pedido:id}) }catch(err){}
  document.querySelectorAll("#avisosPag [data-ap]").forEach(el=>{ if(el.dataset.ap===id) el.remove() }); // todos os avisos do pedido foram marcados como vistos
  if(b.dataset.av==="ver"){ setTab("pedidos"); await carregaPedidos(); const p=pedidos.find(x=>x.id===id); if(p) abreResumo(p) }
  checaAvisos(true);
});
setInterval(checaAvisos,30000); setTimeout(checaAvisos,3000);

document.addEventListener("click",async e=>{
  const li=e.target.closest("[data-pg]"); if(!li) return;
  const p=pedidos.find(x=>x.id===li.dataset.pg); if(!p) return;
  abreResumo(p);
  if((p.avisosPag||[]).some(a=>!a.visto)){ try{ await api("POST","/api/avisos/visto",{pedido:p.id}) }catch(err){} checaAvisos(true) }
});
// Som curto de "caixa" quando chega pagamento (só toca depois de algum clique na página, regra do navegador).
function somPagamento(){
  try{ const ac=somPagamento.ac||=new AudioContext();
    [[880,0],[1320,.12]].forEach(([f,t])=>{ const o=ac.createOscillator(), g=ac.createGain(); o.frequency.value=f; o.type="sine";
      g.gain.setValueAtTime(.0001,ac.currentTime+t); g.gain.exponentialRampToValueAtTime(.25,ac.currentTime+t+.02); g.gain.exponentialRampToValueAtTime(.0001,ac.currentTime+t+.35);
      o.connect(g).connect(ac.destination); o.start(ac.currentTime+t); o.stop(ac.currentTime+t+.4) }) }catch(e){}
}

// Caixa "Pedido #N": resumo com o que importa (cliente, itens, valores, prazo) e os botões principais.
// "Retirada" ou "Entrega: Rua X, 12 – Bairro, Cidade/UF · CEP" (pedidos do catálogo)
function entregaTxt(p){ const e=p.entrega; if(!e) return "";
  if(e.tipo==="retirada") return "Retirar pessoalmente";
  return `Entrega: ${e.rua}, ${e.numero}${e.complemento?" ("+e.complemento+")":""} – ${e.bairro?e.bairro+", ":""}${e.cidade}/${e.uf} · CEP ${String(e.cep).replace(/(\d{5})(\d{3})/,"$1-$2")}` }
const freteTxt=p=>{ const e=p.entrega; if(!e||e.tipo!=="entrega") return ""; return (e.km!=null?String(e.km).replace(".",",")+" km · ":"")+(e.combinar?"frete a combinar":e.gratis?"frete grátis":"frete "+brl(num(e.valor))) };
// Cartão "Dados para os Correios": o app dos Correios não tem API sem contrato, então o painel junta
// o que a pré-postagem e a declaração de conteúdo pedem, na ordem do app, com botão de copiar.
function correiosDados(p){
  const itens=(p.itens||[]).filter(i=>String(i.descricao||"").trim()&&num(i.quantidade)>0);
  let peso=0, semPeso=0, caixa=null, unid=0;
  for(const i of itens){ const q=num(i.quantidade), pr=produtos.find(x=>x.id===i.produto_id); unid+=q;
    const g=pr?(num(pr.pesoEmb)||pesoSugerido(pr)):0; if(g>0) peso+=g*q; else semPeso++;
    if(pr&&num(pr.embC)&&num(pr.embL)&&num(pr.embA)){ const v=num(pr.embC)*num(pr.embL)*num(pr.embA); if(!caixa||v>caixa.v) caixa={c:num(pr.embC),l:num(pr.embL),a:num(pr.embA),v} } }
  const decl=itens.map(i=>({desc:String(i.descricao).trim().slice(0,60),q:num(i.quantidade),v:Math.round(num(i.quantidade)*num(i.preco_unit)*100)/100}));
  return {peso:Math.round(peso),semPeso,caixa,varias:unid>1,decl,total:decl.reduce((s,d)=>s+d.v,0)};
}
function correiosBox(p){
  const c=correiosDados(p), e=p.entrega?.tipo==="entrega"?p.entrega:null, v2=x=>Number(x).toFixed(2).replace(".",",");
  const cp=(rot,val)=>val===""||val==null?"":`<div class="cor-l"><span>${rot}</span><b>${esc(val)}</b><button type="button" class="btn sm ghost" data-ra="copia" data-v="${esc(val)}">Copiar</button></div>`;
  const cep=e?String(e.cep||"").replace(/\D/g,""):"";
  return `<details class="pres-cor"><summary>📦 Dados para os Correios</summary><div class="cor-corpo">
    <div class="cor-g"><h4>1 · Destinatário</h4>${e?cp("Nome",p.cliente)+cp("CEP",cep)+cp("Número",e.numero)+cp("Complemento",e.complemento||"")+cp("Rua",e.rua)+cp("Bairro",e.bairro||"")+cp("Cidade/UF",`${e.cidade}/${e.uf}`):cp("Nome",p.cliente)+`<p class="pcat">Este pedido não tem endereço salvo: digite o endereço do cliente direto no app.</p>`}
      ${String(p.whatsapp||"").replace(/\D/g,"")?cp("Celular",String(p.whatsapp).replace(/\D/g,"").replace(/^55(?=\d{10,11}$)/,"")):""}</div>
    <div class="cor-g"><h4>2 · Pacote</h4>${c.peso?cp("Peso (g)",String(c.peso)):`<p class="pcat">Sem peso nos produtos: pese a caixa.</p>`}
      ${c.caixa?cp("Comprimento (cm)",String(c.caixa.c))+cp("Largura (cm)",String(c.caixa.l))+cp("Altura (cm)",String(c.caixa.a)):`<p class="pcat">Sem medidas de embalagem nos produtos: meça a caixa.</p>`}
      ${c.semPeso||c.varias?`<p class="pcat">${c.semPeso?"Algum item está sem peso no cadastro. ":""}${c.varias?"Mais de uma peça: o peso soma todas e a caixa é a maior delas. ":""}Confira na balança antes de postar.</p>`:""}</div>
    <div class="cor-g"><h4>3 · Declaração de conteúdo</h4>${c.decl.map((d,n)=>`<div class="cor-it"><small>Item ${n+1}</small>${cp("Conteúdo",d.desc)}${cp("Quantidade",String(d.q))}${cp("Valor (R$)",v2(d.v))}</div>`).join("")}
      <div class="cor-tot">Valor total declarado: <b>${brl(c.total)}</b></div></div>
    <div class="cor-g edit-only"><h4>4 · Depois de postar</h4><div class="cor-ras"><input id="cor-ras" maxlength="40" placeholder="Código de rastreio (ex.: AB123456789BR)" value="${esc(p.rastreio||"")}"><button type="button" class="btn sm primary" data-ra="rastreio">Salvar rastreio</button></div><p class="pcat">O cliente vê o rastreio no link do pedido.</p></div>
  </div></details>`;
}
function abreResumo(p,criado){
  let dlg=$("#pedResumo");
  if(!dlg){
    dlg=document.createElement("dialog"); dlg.id="pedResumo"; dlg.className="pres"; document.body.appendChild(dlg);
    dlg.addEventListener("click",async ev=>{
      if(ev.target===dlg) return dlg.close(); // clique fora da caixa
      const b=ev.target.closest("[data-ra]"); if(!b) return;
      const q=pedidos.find(x=>x.id===dlg.dataset.pid); if(!q) return dlg.close();
      const a=b.dataset.ra;
      if(a==="fechar") return dlg.close();
      if(a==="copia"){ try{ await navigator.clipboard.writeText(b.dataset.v); b.textContent="Copiado ✓"; setTimeout(()=>b.textContent="Copiar",1500) }catch(e){ toast(b.dataset.v) } return }
      if(a==="rastreio"){ const r=$("#cor-ras").value.toUpperCase().replace(/[^A-Z0-9-]/g,"");
        try{ const s=await api("PUT","/api/pedidos/"+encodeURIComponent(q.id),{...comBase(q),rastreio:r}); const i=pedidos.findIndex(x=>x.id===s.id); if(i>=0) pedidos[i]=s; renderPedidos(); toast(r?"Rastreio salvo":"Rastreio apagado") }catch(err){ toast(err.message) } return }
      if(a==="passo"&&proximoPasso(q)?.[1]==="entrada"&&b.dataset.ok!=="1"){ // dinheiro: pede o segundo clique
        b.dataset.ok="1"; b.classList.add("primary"); b.textContent=`Confirmar ${brl(Math.max(0,entradaPed(q)-num(q.sinal)))} recebidos?`; return }
      if(a==="link") return linkDe(q).then(async l=>{ if(!l) return toast("Não deu para gerar o link."); try{await navigator.clipboard.writeText(l);toast("Link do cliente copiado")}catch(e){toast(l)} });
      if(a==="ver"){ const w=window.open("","_blank"); linkDe(q).then(l=>{ if(l&&w) w.location=l; else w?.close() }); return }
      dlg.close();
      if(a==="msg") return zapDireto(q);
      if(a==="edit") return abrePedido(q);
      if(a==="passo") return executaPasso(q,null);
    });
  }
  const t=totPed(p), e=etapaPed(p), et=ETAPA[e]||["",""], px=proximoPasso(p), pago=num(p.sinal), fim=["cancelado","recusado"].includes(e);
  const zap=String(p.whatsapp||"").replace(/\D/g,""), a=(p.artes||[]).at(-1);
  const prazo=p.prazo&&!["entregue","cancelado","recusado"].includes(e)?prazoPill(p):"";
  dlg.dataset.pid=p.id;
  dlg.innerHTML=`${criado?`<div class="pres-novo">✓ Pedido #${p.numero} criado. Agora é só mandar para o cliente.</div>`:""}<div class="pres-cab">
      <div><small>Pedido</small><b>#${p.numero}</b></div>
      <div class="pres-cli"><b>${esc(p.cliente)}</b>${zap?`<a href="https://wa.me/${zap.length<=11?"55"+zap:zap}" target="_blank" rel="noopener">WhatsApp ${esc(p.whatsapp)}</a>`:""}</div>
      <button class="pres-x" data-ra="fechar" aria-label="Fechar">✕</button>
    </div>
    <div class="pres-corpo" tabindex="-1" autofocus>
      <div class="pres-et"><span class="pill ${et[1]}">${et[0]}</span>${prazo?`<span class="pcat">Prazo</span> ${prazo}`:""}</div>
      <ul class="pres-itens">${(p.itens||[]).map(i=>`<li><span><b>${num(i.quantidade).toLocaleString("pt-BR")}×</b> ${esc(i.descricao)}${i.personalizacao?`<small>${esc(i.personalizacao)}</small>`:""}</span><span class="num">${brl(num(i.quantidade)*num(i.preco_unit))}</span></li>`).join("")}</ul>
      <div class="pres-val">
        <div><span>Total</span><b class="num">${brl(t.total)}</b></div>
        <div class="${pago>0?"ok":""}"><span>Pago</span><b class="num">${brl(Math.min(pago,t.total))}</b></div>
        <div class="${(e==="entregue"?num(p.emAberto):t.receber)>0.004&&!fim?"falta":""}"><span>Falta</span><b class="num">${brl(e==="entregue"?num(p.emAberto):t.receber)}</b></div>
      </div>
      ${pago>0&&!fim?`<div class="pagotx">✓ ${t.receber<=0.004?"Pagamento confirmado":`Entrada de ${brl(pago)} confirmada`}${formaPag(p)?` · ${formaPag(p)}`:""}</div>`:""}
      ${taxaMP(p)>0?`<div class="pcat">Taxa do Mercado Pago: ${brl(taxaMP(p))} (já descontada no lucro)</div>`:""}
      ${a&&!fim?`<div class="pcat">Arte ${VV(a.v)}: ${a.status==="aprovada"?"aprovada pelo cliente":a.status==="ajuste"?"cliente pediu ajuste":"com o cliente"}</div>`:""}
      ${p.entrega?`<div class="pres-ent ${p.entrega.combinar?"warn":""}"><b>${p.entrega.tipo==="retirada"?"🏬":"🚚"} ${esc(entregaTxt(p))}</b>${freteTxt(p)?`<span>${esc(freteTxt(p))}${p.entrega.combinar?" · combine com o cliente e coloque o valor em Editar pedido":""}</span>`:""}</div>`:""}
      ${p.obs?`<div class="pres-obs">${esc(p.obs)}</div>`:""}
      ${!fim&&p.entrega?.tipo!=="retirada"?correiosBox(p):""}
    </div>
    <div class="pres-acoes">
      ${px&&!fim?`<button class="btn ${px[2]?"primary":""} edit-only" data-ra="passo">${px[0]}</button>`:""}
      ${fim?"":`<button class="btn" data-ra="link">🔗 Link do cliente</button><button class="btn" data-ra="ver">↗ Ver</button>`}
      ${criado&&px?.[1]==="msg"?"":`<button class="btn" data-ra="msg">WhatsApp</button>`}
      ${p.status!=="entregue"?`<button class="btn ghost edit-only" data-ra="edit">Editar</button>`:""}
    </div>`;
  if(!dlg.open) dlg.showModal();
}
// Novo pedido / editar: caixa simples com cliente, itens, prazo e total; o resto fica em "Mais opções".
// Para salvar um pedido: vai junto o sinal e as taxas de quando ele foi lido, para o servidor não apagar um pagamento que caiu depois.
const comBase=p=>({...clone(p),sinalBase:num(p.sinal),taxasBase:num(p.taxas)});
function abrePedido(p){
  const novo=!p;
  pedForm={id:p?.id||null,taxaManual:!!p,d:p?comBase(p):{cliente:"",whatsapp:"",canal:cfg.canais[0]?.nome||"",data:hojeISO(),prazo:addDias(hojeISO(),num(cfg.loja.prazoDias)||5),itens:[],desconto:0,freteCliente:0,freteVoce:0,taxas:0,sinal:0,obs:"",status:"orcamento"}};
  if(!pedForm.d.itens.length) pedForm.d.itens.push({produto_id:null,descricao:"",quantidade:1,preco_unit:0,custo_unit:0,horas_unit:0,personalizacao:"",doEstoque:false,fil:[]});
  const d=pedForm.d, box=$("#pedForm");
  const arteOn=d.semArte?false:d.comArte?true:(d.itens||[]).some(i=>!i.doEstoque&&String(i.personalizacao||"").trim());
  box.innerHTML=`<form id="pf" autocomplete="off">
    <div class="pres-cab"><div><small>${novo?"Novo":"Editar"}</small><b>${novo?"Pedido":"#"+p.numero}</b></div><div class="pres-cli"><b>${novo?"Só o essencial":esc(d.cliente)}</b></div><button type="button" class="pres-x" data-pfa="fechar" aria-label="Fechar">✕</button></div>
    <div class="pres-corpo pf-corpo">
      <div class="pf-2">
        <label class="f">Cliente<input id="pf-cliente" required maxlength="120" placeholder="Nome do cliente" value="${esc(d.cliente)}"></label>
        <label class="f">WhatsApp<input id="pf-whats" inputmode="tel" maxlength="30" placeholder="(41) 91234-5678" value="${esc(d.whatsapp)}"></label>
      </div>
      <div class="pf-itens"><div class="row spread"><b>Itens</b><button type="button" class="btn sm ghost" data-pfa="addItem">+ Adicionar item</button></div><div id="pfItens"></div></div>
      <div class="pf-itens"><div class="row spread"><b>Fotos do orçamento <span class="pcat">aparecem para o cliente no link</span></b></div><div id="pfFotos" class="pf-fotos"></div><span class="note" id="pfFotoMsg"></span></div>
      <div class="pf-2">
        <div class="stack" style="gap:10px"><label class="f">Prazo de entrega<input type="date" id="pf-prazo" value="${esc(d.prazo||"")}"><span class="hint" id="pf-sugPrazo"></span></label>
          ${cuponsParaPedido(d.cupom).length?`<label class="f">Cupom de desconto<select id="pf-cupom"><option value="">Sem cupom</option>${cuponsParaPedido(d.cupom).map(c=>`<option value="${esc(c.codigo)}"${c.codigo===d.cupom?" selected":""}>${esc(c.codigo)} · ${c.tipo==="valor"?brl(num(c.valor)):num(c.valor)+"%"}${c.fora?" (encerrado)":""}</option>`).join("")}</select><span class="hint" id="pf-cupHint"></span></label>`:""}</div>
        <div class="pf-total" id="pfResumo"></div>
      </div>
      <details class="maisdet"><summary>Mais opções</summary><div class="fields">
        <label class="f">Canal<select id="pf-canal">${opcoesCanal(d.canal)}</select></label>
        <label class="f">Data do pedido<input type="date" id="pf-data" value="${esc(d.data)}"></label>
        ${novo?`<label class="f">Começa como<select id="pf-status"><option value="orcamento">Orçamento</option><option value="aprovado">Aprovado</option></select></label>`:""}
        <label class="f">Desconto<div class="unit pre"><span>R$</span><input id="pf-desc" type="number" min="0" step="0.01" value="${esc(d.desconto)}"></div></label>
        <label class="f">Frete cobrado do cliente<div class="unit pre"><span>R$</span><input id="pf-fc" type="number" min="0" step="0.01" value="${esc(d.freteCliente)}"></div></label>
        <label class="f">Código de rastreio<span class="hint">Aparece para o cliente no link</span><input id="pf-rastreio" maxlength="40" placeholder="Ex.: AB123456789BR" value="${esc(d.rastreio||"")}"></label>
        <label class="f">Frete pago por você<div class="unit pre"><span>R$</span><input id="pf-fv" type="number" min="0" step="0.01" value="${esc(d.freteVoce)}"></div></label>
        <label class="f">Taxas do canal<span class="hint">Calculada; pode ajustar</span><div class="unit pre"><span>R$</span><input id="pf-taxas" type="number" min="0" step="0.01" value="${esc(d.taxas)}"></div></label>
        <label class="f">Entrada pedida<span class="hint">Vazio = ${entradaPct()}% do total</span><div class="unit pre"><span>R$</span><input id="pf-entrada" type="number" min="0" step="0.01" placeholder="${entradaPct()}%" value="${esc(d.entrada??"")}"></div></label>
        <label class="f">Sinal já recebido<span class="hint">Entra no caixa hoje</span><div class="unit pre"><span>R$</span><input id="pf-sinal" type="number" min="0" step="0.01" value="${esc(d.sinal)}"></div></label>
        <label class="f wide">Observação<input id="pf-obs" maxlength="1000" value="${esc(d.obs)}"></label>
        <label class="chk wide"><input type="checkbox" id="pf-arte" ${arteOn?"checked":""}> O cliente aprova a arte antes da produção</label>
      </div></details>
    </div>
    <div class="pres-acoes"><button class="btn primary" type="submit">${novo?"Criar pedido":"Salvar"}</button><button class="btn" type="submit" data-msg="1">${novo?"Criar e mandar no WhatsApp":"Salvar e mandar mensagem"}</button><span class="note" id="pfMsg"></span>
      ${!novo&&p.status!=="entregue"?'<span style="flex:1"></span><button type="button" class="btn ghost" data-pfa="del">Excluir</button>':""}</div>
  </form>`;
  renderPfItens(); renderPfFotos(); atualizaPf();
  if(!box.open) box.showModal();
  $("#pf-cliente").focus();
}
function renderPfFotos(){
  const fs=pedForm.d.fotosOrc||[];
  $("#pfFotos").innerHTML=fs.map((f,i)=>`<div class="pf-foto"><img src="/fotos/${esc(f.id)}" alt="Foto ${i+1}"><button type="button" data-pfa="rmFoto" data-i="${i}" aria-label="Tirar foto">✕</button></div>`).join("")
    +(fs.length<8?`<label class="pf-foto add" for="pf-fotos">+ Fotos<small>${fs.length}/8</small><input id="pf-fotos" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden></label>`:"");
}
function fechaPf(){ pedForm=null; const b=$("#pedForm"); if(b.open) b.close(); b.innerHTML="" }
function renderPfItens(){
  const ps=produtos.slice().sort((a,b)=>a.nome.localeCompare(b.nome)), varios=pedForm.d.itens.length>1;
  $("#pfItens").innerHTML=pedForm.d.itens.map((it,i)=>{const pr=produtos.find(x=>x.id===it.produto_id);const est=pr?num(pr.estoque):0;const outro=!it.produto_id&&!it.kit_id;
    return `<div class="pfi2" data-ii="${i}">
      <div class="pfi2-l1">
        <select data-if="produto_id" aria-label="Produto"><option value="">Outro (digitar)</option>${ps.map(p=>`<option value="${esc(p.id)}"${p.id===it.produto_id?" selected":""}>${esc(p.nome)}${num(p.estoque)>0?` (${num(p.estoque)} prontos)`:""}</option>`).join("")}${kitsCfg().length?`<optgroup label="Kits">${kitsCfg().map(k=>`<option value="kit:${esc(k.id)}"${it.kit_id===k.id?" selected":""}>Kit ${esc(k.nome)}</option>`).join("")}</optgroup>`:""}</select>
        ${varios?`<button type="button" class="btn sm ghost" data-pfa="rmItem" aria-label="Remover item">✕</button>`:""}
      </div>
      ${outro?`<input data-if="descricao" maxlength="150" placeholder="O que é? Ex.: Chaveiro com nome" value="${esc(it.descricao)}">`:""}
      <div class="pfi2-l2">
        <label>Qtd<input data-if="quantidade" type="number" min="1" step="1" value="${esc(it.quantidade)}"></label>
        <label>Preço un.<div class="unit pre"><span>R$</span><input data-if="preco_unit" type="number" min="0" step="0.01" value="${esc(it.preco_unit)}"></div></label>
        ${outro?`<label>Tempo un.<div class="unit"><input data-if="horas_unit" type="number" min="0" step="0.05" value="${esc(it.horas_unit?+(+it.horas_unit).toFixed(2):"")}" placeholder="0"><span>h</span></div></label>`:""}
        <span class="pfi2-sub num">${brl(num(it.quantidade)*num(it.preco_unit))}</span>
      </div>
      ${pr&&(pr.adicionais||[]).length?`<div class="pfi2-ads"><span class="pcat">Adicionais:</span>${pr.adicionais.map((a,k)=>`<label class="chk"><input type="checkbox" data-if="ad" data-k="${k}"${(it.ads||[]).some(x=>x.nome===a.nome)?" checked":""}> ${esc(a.nome)} <span class="pcat">${num(a.preco)>0?"+"+brl(num(a.preco)):"grátis"}</span></label>`).join("")}</div>`:""}
      <input data-if="personalizacao" maxlength="300" placeholder="Personalização (opcional): nomes, cores, texto…" value="${esc(it.personalizacao)}">
      ${est>0||it.doEstoque?`<label class="chk"><input type="checkbox" data-if="doEstoque"${it.doEstoque?" checked":""}> Da pronta entrega</label>`:""}
    </div>`}).join("");
}
// cupons que dá para escolher no pedido: os ativos e no prazo, mais o que o pedido já usa (mesmo encerrado)
function cuponsParaPedido(atual){
  const l=cupsCfg().filter(c=>c.ativo&&!(c.validade&&c.validade<hojeISO()));
  if(atual&&!l.some(c=>c.codigo===atual)) l.push({...(cupsCfg().find(c=>c.codigo===atual)||{codigo:atual,tipo:"valor",valor:0}),fora:true});
  return l;
}
function lePf(){
  const d=pedForm.d;
  d.cliente=$("#pf-cliente").value.trim(); d.whatsapp=$("#pf-whats").value.trim(); d.canal=$("#pf-canal").value;
  d.data=$("#pf-data").value; d.prazo=$("#pf-prazo").value; d.desconto=num($("#pf-desc").value); d.freteCliente=num($("#pf-fc").value);
  d.freteVoce=num($("#pf-fv").value); d.taxas=num($("#pf-taxas").value); d.sinal=num($("#pf-sinal").value); d.entrada=$("#pf-entrada").value===""?"":num($("#pf-entrada").value); d.semArte=!$("#pf-arte").checked; d.comArte=$("#pf-arte").checked; d.obs=$("#pf-obs").value.trim(); d.rastreio=$("#pf-rastreio").value.toUpperCase().replace(/[^A-Z0-9-]/g,"");
  if($("#pf-status")) d.status=$("#pf-status").value;
  if($("#pf-cupom")) d.cupom=$("#pf-cupom").value;
}
// com cupom escolhido, o desconto sai dele (refeito quando os itens mudam)
function aplicaCupomPf(d){
  const sel=$("#pf-cupom"), hint=$("#pf-cupHint"), cx=$("#pf-desc"); if(!sel) return;
  const c=d.cupom&&cupsCfg().find(x=>x.codigo===d.cupom&&x.ativo);
  if(!d.cupom){ if(cx.disabled){ d.desconto=0; cx.value="0" } cx.disabled=false; hint.textContent=""; return } // tirou o cupom: o desconto dele sai junto
  cx.disabled=true;
  if(!c){ hint.textContent="Cupom encerrado: o desconto do pedido ficou como estava."; return }
  const bruto=d.itens.reduce((s,i)=>s+num(i.quantidade)*num(i.preco_unit),0), min=num(c.minimo);
  const v=min>0&&bruto<min?0:Math.min(bruto,c.tipo==="valor"?num(c.valor):bruto*num(c.valor)/100);
  d.desconto=+v.toFixed(2); cx.value=d.desconto.toFixed(2);
  const usos=pedidos.filter(p=>p.cupom===c.codigo&&p.id!==pedForm.id&&!["cancelado","recusado"].includes(p.status)).length;
  hint.textContent=(min>0&&bruto<min?`Vale a partir de ${brl(min)}: ainda sem desconto.`:`Desconto de ${brl(d.desconto)}`)+(num(c.limite)>0?` · ${usos} de ${Math.round(num(c.limite))} usos`:"");
}
function atualizaPf(){
  if(!pedForm) return; lePf(); const d=pedForm.d; aplicaCupomPf(d);
  if(!pedForm.taxaManual){const c=cfg.canais.find(x=>x.nome===d.canal);let t=0;
    if(c) for(const i of d.itens){const pu=num(i.preco_unit),q=num(i.quantidade),lim=num(c.fixaAbaixoDe);t+=q*(pu*num(c.comissaoPct)/100+((lim>0&&pu>=lim)?0:num(c.tarifaFixa)))}
    t+=totPed({...d,taxas:0}).total*num(cfg.impostoPct)/100; d.taxas=+t.toFixed(2); $("#pf-taxas").value=d.taxas.toFixed(2)}
  const t=totPed(d);
  const fim=previsaoNovo(t.horas, pedForm.id);
  $("#pf-sugPrazo").textContent=t.horas>0?`Pela fila, fica pronto ~${ddmm(fim)}`:"";
  $("#pfResumo").innerHTML=`<span>Total</span><b class="num">${brl(t.total)}</b><small>Lucro <b class="num ${t.lucro<0?"neg":"pos"}">${brl(t.lucro)}</b>${t.horas>0?` · ${fmtH(t.horas)} de máquina`:""}</small>`;
  $("#pfItens").querySelectorAll("[data-ii]").forEach(el=>{ const it=d.itens[+el.dataset.ii]; const sub=el.querySelector(".pfi2-sub"); if(it&&sub) sub.textContent=brl(num(it.quantidade)*num(it.preco_unit)) });
}
$("#pedForm").addEventListener("input",e=>{
  if(!pedForm) return; const el=e.target;
  if(el.id==="pf-taxas") pedForm.taxaManual=true;
  const row=el.closest("[data-ii]");
  if(row&&el.dataset.if){const it=pedForm.d.itens[+row.dataset.ii];const k=el.dataset.if;
    if(k==="produto_id"&&el.value.startsWith("kit:")){ const kt=kitsCfg().find(x=>"kit:"+x.id===el.value); if(kt){ pedForm.d.itens[+row.dataset.ii]=itemDeKit(kt,pedForm.d.canal,num(it.quantidade)||1); renderPfItens() } }
    else if(k==="produto_id"){ const p=produtos.find(x=>x.id===el.value); pedForm.d.itens[+row.dataset.ii]=p?{...itemDeProduto(p,pedForm.d.canal,num(it.quantidade)||1),personalizacao:it.personalizacao}:{...it,produto_id:null,fil:[],custo_unit:0,horas_unit:0}; renderPfItens() }
    else if(k==="doEstoque") it.doEstoque=el.checked;
    else if(k==="ad"){ // marca/desmarca um adicional: soma ou tira o preço dele e escreve na descrição
      const pr=produtos.find(x=>x.id===it.produto_id), ad=pr?.adicionais?.[+el.dataset.k];
      if(ad){ it.ads=it.ads||[]; const j=it.ads.findIndex(x=>x.nome===ad.nome);
        if(el.checked&&j<0){ it.ads.push({nome:ad.nome,preco:num(ad.preco)}); it.preco_unit=+(num(it.preco_unit)+num(ad.preco)).toFixed(2) }
        else if(!el.checked&&j>=0){ it.preco_unit=+Math.max(0,num(it.preco_unit)-num(it.ads[j].preco)).toFixed(2); it.ads.splice(j,1) }
        it.descricao=pr.nome+(it.ads.length?" + "+it.ads.map(x=>x.nome).join(" + "):""); if(!it.ads.length) delete it.ads;
        renderPfItens() } }
    else it[k]=["quantidade","preco_unit","horas_unit"].includes(k)?num(el.value):el.value;
  }
  if(el.id==="pf-canal") pedForm.taxaManual=false;
  atualizaPf();
});
$("#pedForm").addEventListener("change",async e=>{
  if(e.target.id==="pf-fotos"&&pedForm){ // várias de uma vez, até 8
    const d=pedForm.d; d.fotosOrc=d.fotosOrc||[]; const todas=[...e.target.files], fs=todas.slice(0,Math.max(0,8-d.fotosOrc.length)); e.target.value="";
    try{ for(let i=0;i<fs.length;i++){ $("#pfFotoMsg").textContent=`Enviando foto ${i+1} de ${fs.length}…`; d.fotosOrc.push({id:await enviaImagem(fs[i])}); renderPfFotos() }
      $("#pfFotoMsg").textContent=todas.length>fs.length?"Cabem até 8 fotos; as demais ficaram de fora.":"" }
    catch(err){ $("#pfFotoMsg").textContent=err.message }
    return } if(e.target.matches('select[data-if="produto_id"],#pf-canal,#pf-cupom,input[data-if="doEstoque"]')) $("#pedForm").dispatchEvent(new Event("input")) });
$("#pedForm").addEventListener("click",async e=>{
  const b=e.target.closest("[data-pfa]"); if(!b||!pedForm) return; const a=b.dataset.pfa;
  if(a==="fechar") return fechaPf();
  if(a==="addItem"){lePf();pedForm.d.itens.push({produto_id:null,descricao:"",quantidade:1,preco_unit:0,custo_unit:0,horas_unit:0,personalizacao:"",doEstoque:false,fil:[]});renderPfItens();atualizaPf()}
  if(a==="rmItem"){lePf();pedForm.d.itens.splice(+b.closest("[data-ii]").dataset.ii,1);renderPfItens();atualizaPf()}
  if(a==="rmFoto"){pedForm.d.fotosOrc.splice(+b.dataset.i,1);renderPfFotos()}
  if(a==="del"){b.outerHTML=`<span class="confirm">Excluir este pedido? <button type="button" class="btn danger" data-pfa="delok">Excluir</button></span>`}
  if(a==="delok"){try{await api("DELETE","/api/pedidos/"+encodeURIComponent(pedForm.id));pedidos=pedidos.filter(x=>x.id!==pedForm.id);fechaPf();renderPedidos();renderFila();toast("Pedido excluído")}catch(err){toast(err.message)}}
});
$("#pedForm").addEventListener("submit",async e=>{
  e.preventDefault(); lePf(); const comMsg=e.submitter?.dataset.msg; const m=$("#pfMsg"), novo=!pedForm.id;
  const aba=comMsg?window.open("","_blank"):null; // abre já, no clique, para o navegador não bloquear
  try{
    const d=pedForm.d; let r;
    if(pedForm.id){r=await api("PUT","/api/pedidos/"+encodeURIComponent(pedForm.id),d);const i=pedidos.findIndex(x=>x.id===r.id);pedidos[i]=r}
    else{r=await api("POST","/api/pedidos",d);pedidos.unshift(r)}
    toast(pedForm.id?"Pedido atualizado":`Pedido #${r.numero} criado`);
    fechaPf();renderPedidos();renderFila();
    if(comMsg) zapDireto(r,null,aba); else if(novo) abreResumo(r,true);
  }catch(err){ aba?.close(); m.textContent=err.message }
});

/* mensagem para o WhatsApp */
let msgPed=null;
function textoMsg(p,tipo){
  const t=totPed(p), loja=cfg.loja.nome||"nossa loja", nome=(p.cliente||"").split(" ")[0];
  const linhas=(p.itens||[]).map(i=>`• ${num(i.quantidade).toLocaleString("pt-BR")}× ${i.descricao} — ${brl(num(i.preco_unit))} cada = ${brl(num(i.quantidade)*num(i.preco_unit))}${i.personalizacao?`\n   Personalização: ${i.personalizacao}`:""}`).join("\n");
  const extras=[num(p.desconto)>0?`Desconto: -${brl(num(p.desconto))}`:"",num(p.freteCliente)>0?`Frete: ${brl(num(p.freteCliente))}`:""].filter(Boolean).join("\n");
  const pag=cfg.loja.pagamento?`\nPagamento: ${cfg.loja.pagamento}`:"";
  if(tipo==="orcamento") return `Olá, ${nome}! Segue o seu orçamento da ${loja}:\n\n${linhas}${extras?"\n"+extras:""}\n\n*Total: ${brl(t.total)}*${p.prazo?`\nPronto até ${dataBRc(p.prazo)}`:""}\n\nComo funciona:\n1. Você aprova o orçamento pelo link\n2. Paga ${entradaPed(p)>0?`${brl(entradaPed(p))} (entrada)`:"o pedido"} por Pix ali mesmo\n${p.precisaArte?"3. Aprova a arte\n4. Produzimos":"3. Produzimos"} e avisamos quando ficar pronto`;
  if(tipo==="confirmado") return `Olá, ${nome}! Pedido #${p.numero} confirmado na ${loja}.\n\n${linhas}\n\n*Total: ${brl(t.total)}*${num(p.sinal)>0?`\nSinal recebido: ${brl(num(p.sinal))}\nRestante na entrega: ${brl(t.receber)}`:""}\n${p.prazo?`Previsão: ${dataBRc(p.prazo)}`:""}\n\nAviso assim que estiver pronto!`;
  const rast=p.rastreio?`\n\n📦 Código de rastreio: *${p.rastreio}*\nAcompanhe em rastreamento.correios.com.br`:"";
  if(tipo==="pronto") return `Olá, ${nome}! Seu pedido #${p.numero} da ${loja} está pronto.\n\n${resumoItens(p)}\n${t.receber>0?`\nValor a pagar: *${brl(t.receber)}*${pag}`:"\nJá está todo pago."}${rast||"\n\nComo prefere receber: retirada ou entrega?"}`;
  if(tipo==="lembrete"&&p.resposta?.catalogo) return `Oi, ${nome}! Tudo bem? Vi que você fez o pedido #${p.numero} no catálogo da ${loja}:

${linhas}

Ficou alguma dúvida? Ele está reservado para você, só falta o pagamento. Dá para pagar tudo (*${brl(t.total)}*)${entradaPed({...p,pagarTudo:false})>0&&entradaPed({...p,pagarTudo:false})<t.total?` ou só a entrada de *${brl(entradaPed({...p,pagarTudo:false}))}*`:""}, no Pix ou no cartão.`;
  if(tipo==="lembrete") return `Oi, ${nome}! Tudo bem? Seu pedido #${p.numero} da ${loja} está reservado, só falta o pagamento de *${brl(Math.max(0,entradaPed(p)-num(p.sinal)))}* para começarmos a produzir.\n\nÉ rapidinho pelo link, no Pix ou no cartão.`;
  if(tipo==="cobranca") return `Olá, ${nome}! Passando para lembrar do pedido #${p.numero} da ${loja}.\nValor em aberto: *${brl(t.receber)}*${pag}\n\nQualquer dúvida, estou à disposição.`;
  return `Olá, ${nome}! Obrigado pela compra na ${loja}. Espero que goste das peças!${rast}\n\nSe puder, deixe a sua avaliação no link do pedido. Lá também tem o botão para pedir de novo.${cfg.loja.instagram?`\nSe puder, marque a gente no Instagram: ${cfg.loja.instagram}`:""}\n\nPrecisando de mais alguma coisa, é só chamar.`;
}
let msgPix=null, msgLink=null;
async function linkDe(p){
  const curto=c=>location.origin+"/p/"+c;
  if(p.token&&p.curto){ await previaDoPedido(p); return curto(p.curto) }
  if(p.token) return location.origin+"/pedido/"+p.token;
  if(!podeEditar()) return null;
  try{ const r=await api("POST","/api/pedidos/"+encodeURIComponent(p.id)+"/link"); p.token=r.token; p.curto=r.curto;
    const x=pedidos.find(y=>y.id===p.id); if(x){ x.token=r.token; x.curto=r.curto } await previaDoPedido(p); return curto(r.curto) }catch(e){ return null }
}
/* foto da prévia do link no WhatsApp: a foto do pedido com o número e o valor desenhados (1080×1080) */
async function previaDoPedido(p){
  if(!podeEditar()) return;
  try{
    const info=await api("GET","/api/pedidos/"+encodeURIComponent(p.id)+"/previa"); if(!info.chave||info.pronta) return;
    const img=await new Promise((ok,erro)=>{ const i=new Image(); i.onload=()=>ok(i); i.onerror=erro; i.src="/fotos/"+encodeURIComponent(info.foto) });
    try{ await Promise.all(['64px "Archivo Black"','700 40px Inter','600 30px Inter'].map(f=>document.fonts.load(f))) }catch(e){}
    const T=1080, c=document.createElement("canvas"); c.width=c.height=T; const g=c.getContext("2d");
    const k=Math.max(T/img.width,T/img.height), w=img.width*k, h=img.height*k; g.drawImage(img,(T-w)/2,(T-h)/2,w,h); // foto preenchendo o quadrado
    const gr=g.createLinearGradient(0,T*0.52,0,T); gr.addColorStop(0,"rgba(14,17,20,0)"); gr.addColorStop(0.45,"rgba(14,17,20,.78)"); gr.addColorStop(1,"rgba(14,17,20,.96)");
    g.fillStyle=gr; g.fillRect(0,T*0.52,T,T*0.48);
    const M=64;
    g.fillStyle="#1FBE8C"; g.font='700 38px Inter'; g.textBaseline="alphabetic"; g.fillText(("PEDIDO #"+info.numero).toUpperCase(),M,T-214);
    // valor: o maior que couber na largura
    const valor=brl(info.total); let tam=150; g.font=`${tam}px "Archivo Black"`; while(g.measureText(valor).width>T-2*M&&tam>60){ tam-=6; g.font=`${tam}px "Archivo Black"` }
    g.fillStyle="#fff"; g.fillText(valor,M,T-74);
    // selo da loja no canto de cima
    g.font='800 30px Inter'; const loja=String(info.loja||"").slice(0,32), lw=g.measureText(loja).width+48;
    g.fillStyle="rgba(14,17,20,.82)"; g.beginPath(); g.roundRect?g.roundRect(M-8,48,lw,64,32):g.rect(M-8,48,lw,64); g.fill();
    g.fillStyle="#fff"; g.fillText(loja,M+16,92);
    const blob=await new Promise(ok=>c.toBlob(ok,"image/jpeg",0.86));
    const fd=new FormData(); fd.append("foto",blob,"previa.jpg"); const up=await api("POST","/api/fotos",fd);
    await api("POST","/api/pedidos/"+encodeURIComponent(p.id)+"/previa",{foto:up.id,chave:info.chave});
  }catch(e){ /* sem a prévia desenhada, o link continua com a foto simples */ }
}
const tipoMsg=p=>({orcamento:"orcamento",aprovado:"confirmado",imprimindo:"confirmado",pronto:"pronto",entregue:"obrigado"}[p.status]||"orcamento");
// Texto da mensagem da etapa com o link do pedido (e o Pix, no pronto e na cobrança).
async function montaMsg(p,tipo){
  const usaPix=["pronto","cobranca"].includes(tipo); // no orçamento, o Pix da entrada aparece no link depois da aprovação
  const [pix,link]=await Promise.all([usaPix?pixDe(p):null,linkDe(p)]);
  const ok=pix&&pix.payload?pix:null;
  let txt=textoMsg(p,tipo);
  if(link&&tipo!=="obrigado") txt+=`\n\n${tipo==="orcamento"?"Aprove aqui":tipo==="lembrete"?"Pague aqui":"Acompanhe seu pedido"}: ${link}`;
  if(ok) txt+=`\n\nPix copia e cola (${brl(totPed(p).receber)}):\n${ok.payload}`;
  return {txt,pix,link};
}
// Abre o WhatsApp do cliente já com a mensagem pronta. A aba abre antes do await para o navegador não bloquear.
// o pedido tem alguma foto para a prévia do link no WhatsApp?
function pedidoTemFoto(p){
  if((p.fotosOrc||[]).length||(p.artes||[]).length) return true;
  const chave=s=>String(s||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").trim().toLowerCase();
  const temId=id=>id&&produtos.some(x=>x.id===id&&x.fotoId);
  return (p.itens||[]).some(i=>temId(i.produto_id)||(i.componentes||[]).some(c=>temId(c.produto_id))||produtos.some(x=>x.fotoId&&chave(x.nome)===chave(String(i.descricao||"").replace(/^kit\s+/i,""))));
}
async function zapDireto(p,tipo,aba){
  if(!pedidoTemFoto(p)) toast("Esse pedido não tem foto, então o link no WhatsApp mostra só o logo. Para aparecer a peça, abra Editar pedido e coloque em Fotos do orçamento.",9000);
  const w=aba||window.open("","_blank");
  try{ const {txt}=await montaMsg(p,tipo||tipoMsg(p)); const url=waLink(p.whatsapp,txt); if(w) w.location=url; else location.href=url }
  catch(e){ w?.close(); toast("Não deu para abrir o WhatsApp.") }
}
async function abreMsg(p,tipo){
  msgPed=p; tipo=tipo||tipoMsg(p);
  const box=$("#pedMsgBox"); box.hidden=false;
  const usaPix=["pronto","cobranca"].includes(tipo);
  const {txt,pix,link}=await montaMsg(p,tipo); if(msgPed!==p) return;
  msgPix=pix&&pix.payload?pix:null; msgLink=link;
  box.innerHTML=`<div class="row spread"><h2>Mensagem para ${esc(p.cliente)} · pedido #${p.numero}</h2><button class="btn ghost" data-ma="fechar">Fechar</button></div>
    ${link&&!pedidoTemFoto(p)?`<div class="warnbox"><b>Esse pedido não tem foto.</b> No WhatsApp, o link mostra só o logo. Para aparecer a peça, abra <b>Editar pedido</b> e coloque em <b>Fotos do orçamento</b>.</div>`:""}
    ${cfg.loja.pixChave?"":`<div class="warnbox"><b>Sua chave Pix não está cadastrada.</b> Sem ela, o cliente não vê o Pix para pagar a entrada. Cadastre em <b>Ajustes → Custos e loja → Chave Pix</b> (com Nome e Cidade do Pix).</div>`}
    <div class="row">${[["orcamento","Orçamento"],["confirmado","Confirmação"],["pronto","Pedido pronto"],["cobranca","Cobrança"],["obrigado","Agradecimento"]].map(([k,n])=>`<button class="chip${k===tipo?" on":""}" data-mt="${k}">${n}</button>`).join("")}</div>
    <div class="msgwrap"><textarea id="msgTxt" rows="12">${esc(txt)}</textarea>
    ${msgPix?`<div class="pixbox"><div class="qr">${msgPix.svg}</div><span class="pcat">Pix de ${brl(totPed(p).receber)}</span><button class="btn sm" data-ma="pix">Copiar Pix</button></div>`:""}</div>
    ${usaPix&&pix&&pix.erro?`<p class="note" style="margin:0">${esc(pix.erro)}</p>`:""}
    <div class="row"><button class="btn primary" data-ma="copiar">Copiar texto</button><a class="btn" id="msgWa" target="_blank" rel="noopener" href="#">Abrir no WhatsApp ↗</a>${link?`<button class="btn" data-ma="link">Copiar link do pedido</button><a class="btn ghost" href="${esc(link)}" target="_blank" rel="noopener">Ver como o cliente vê ↗</a>`:""}<a class="btn ghost" href="/imprimir/pedido/${encodeURIComponent(p.id)}" target="_blank" rel="noopener">Imprimir etiqueta 10×15</a><span class="note">${p.whatsapp?"":"Sem número cadastrado: o WhatsApp vai pedir para escolher o contato."}</span></div>`;
  const upd=()=>{$("#msgWa").href=waLink(p.whatsapp,$("#msgTxt").value)}; upd();
  $("#msgTxt").addEventListener("input",upd);
  box.scrollIntoView({behavior:"smooth",block:"start"});
}
$("#pedMsgBox").addEventListener("click",async e=>{
  const c=e.target.closest("[data-mt]"); if(c&&msgPed) return abreMsg(msgPed,c.dataset.mt);
  const b=e.target.closest("[data-ma]"); if(!b) return;
  if(b.dataset.ma==="fechar"){$("#pedMsgBox").hidden=true;msgPed=null}
  if(b.dataset.ma==="link"&&msgLink){try{await navigator.clipboard.writeText(msgLink);toast("Link do pedido copiado")}catch(err){toast(msgLink)}}
  if(b.dataset.ma==="pix"&&msgPix){try{await navigator.clipboard.writeText(msgPix.payload);toast("Código Pix copiado")}catch(err){toast("Não deu para copiar. Copie do texto da mensagem.")}}
  if(b.dataset.ma==="copiar"){const t=$("#msgTxt");try{await navigator.clipboard.writeText(t.value);toast("Mensagem copiada")}catch(err){t.select();toast("Selecionei o texto: use Ctrl+C")}}
});

/* ---------- impressoras: cadastro, impressões ao vivo e fila ---------- */
const soProntaEntrega=p=>(p.itens||[]).length>0&&(p.itens||[]).every(i=>i.doEstoque);
/* Cada impressora fica em cfg.impressoras com a sua manutenção. Na primeira vez, a A1 que já existia
   vira a impressora 1 e herda as horas contadas até aqui (pedidos prontos + horas avulsas). */
function horasAntigas(){ return pedidos.filter(p=>["pronto","entregue"].includes(p.status)).reduce((s,p)=>s+totPed(p).horas,0)+num(manCfg().extraH) }
function impLista(){
  if(Array.isArray(cfg.impressoras)&&cfg.impressoras.length) return cfg.impressoras;
  const base={id:"imp1",nome:"A1 Combo",modelo:"Bambu Lab A1 Combo",horasDia:num(cfg.loja.horasDia)||16,extraH:0,tarefas:clone(manCfg().tarefas)};
  if(!carregado||!pedCarregado) return [base];
  base.extraH=+horasAntigas().toFixed(2);
  cfg.impressoras=[base]; saveCfg();
  return cfg.impressoras;
}
const impPorId=id=>impLista().find(i=>i.id===id);
const impNome=id=>impPorId(id)?.nome||"Impressora removida";
const impHorasDia=imp=>Math.max(1,Math.min(24,num(imp.horasDia)||num(cfg.loja.horasDia)||16));
function horasDia(){return Math.max(1,Math.min(24,num(cfg.loja.horasDia)||16))}

/* impressões vindas do servidor; o contador anda no navegador entre uma busca e outra */
let imps={ativas:[],recentes:[],horas:{},falhas:{},carregado:false,em:0};
const impAtiva=id=>imps.ativas.find(x=>x.impressora===id);
function restanteS(x){ return Math.max(0,x.restante_s-(x.status==="imprimindo"?(Date.now()-imps.em)/1000:0)) }
function progressoPct(x){ if(x.progresso!=null) return x.progresso; const tot=x.decorrido_s+x.restante_s; return tot>0?Math.min(100,(tot-restanteS(x))/tot*100):0 }
async function carregaImpressoes(){
  try{ const r=await api("GET","/api/impressoes"); imps={...r,carregado:true,em:Date.now()};
    if(tab==="fila"){ renderImpressoras(); renderFila() } if(tab==="manutencao") renderManutencao(); if(tab==="hoje") renderHoje();
    atualizaBadgeMan();
  }catch(e){ if(e.status!==401) toast(e.message) }
}
function fimTxt(seg){
  const d=new Date(Date.now()+seg*1000), dias=Math.round((new Date(d.toDateString())-new Date(new Date().toDateString()))/86400000);
  const hh=d.toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit"});
  return dias<=0?`hoje às ${hh}`:dias===1?`amanhã às ${hh}`:`${d.toLocaleDateString("pt-BR",{weekday:"short",day:"2-digit"})} às ${hh}`;
}
const fmtSeg=s=>{s=Math.max(0,Math.round(s));const h=Math.floor(s/3600),m=Math.floor(s%3600/60);return h?`${h}h${String(m).padStart(2,"0")}`:m?`${m} min`:`${s%60} s`};

/* fila: distribui os pedidos entre as impressoras pela ordem de prazo.
   Pedido com impressora escolhida vai para ela; os outros vão para a que fica livre primeiro. */
function filaOrdenada(excluiId){
  return pedidos.filter(p=>["aprovado","imprimindo"].includes(p.status)&&etapaPed(p)==="producao"&&p.id!==excluiId)
    .sort((a,b)=>(a.status==="imprimindo"?0:1)-(b.status==="imprimindo"?0:1)||(a.prazo||"9999").localeCompare(b.prazo||"9999")||a.numero-b.numero);
}
function agenda(excluiId){
  const lista=impLista(), f=filaOrdenada(excluiId), naFila=new Set(f.map(p=>p.id));
  const carga={}; for(const i of lista){ const a=impAtiva(i.id); carga[i.id]=a&&!(a.pedido&&naFila.has(a.pedido))?restanteS(a)/3600:0 }
  const dia=(id,h)=>Math.max(0,Math.ceil(h/impHorasDia(impPorId(id)))-1);
  const res=new Map();
  for(const p of f){
    const ativa=imps.ativas.find(x=>x.pedido===p.id);
    const horas=soProntaEntrega(p)?0:ativa?restanteS(ativa)/3600:totPed(p).horas;
    let id=ativa?ativa.impressora:lista.some(i=>i.id===p.impressora)?p.impressora:null;
    if(!id) id=lista.map(i=>i.id).sort((a,b)=>(carga[a]+horas)/impHorasDia(impPorId(a))-(carga[b]+horas)/impHorasDia(impPorId(b)))[0];
    const ini=carga[id]; carga[id]+=horas;
    res.set(p.id,{imp:id,ini,fimH:carga[id],fim:addDias(hojeISO(),dia(id,carga[id])),horas,fixa:!!p.impressora&&!ativa,ativa});
  }
  return {res,carga,dia};
}
function previsaoNovo(horas,excluiId){
  const {carga,dia}=agenda(excluiId);
  const melhor=Object.keys(carga).map(id=>dia(id,carga[id]+horas)).sort((a,b)=>a-b)[0]||0;
  return addDias(hojeISO(),melhor);
}

/* painel ao vivo: um cartão por impressora */
let impForm=null; // {imp, modo:"iniciar"|"ajustar"}
const impAviso={}; // impressora -> pedido que terminou de imprimir
function cartaoImp(i){
  const a=impAtiva(i.id), venc=manEstado(i).filter(t=>t.venc).length, ed=podeEditar();
  const ped=a&&a.pedido?pedidos.find(p=>p.id===a.pedido):null;
  const st=!a?["Livre","good"]:a.status==="pausada"?["Pausada","warn"]:restanteS(a)<=0?["Deve ter terminado","warn"]:["Imprimindo","acc"];
  const proxima=!a?[...agenda().res.entries()].find(([,v])=>v.imp===i.id):null;
  const proxPed=proxima?pedidos.find(p=>p.id===proxima[0]):null;
  let corpo="";
  if(a){
    const pc=progressoPct(a);
    corpo=`<div class="pname">${esc(a.descricao)}${ped?` <span class="pcat">· ${esc(ped.cliente)}</span>`:""}</div>
      <div class="pcat clip">${ped?esc(resumoItens(ped)):"Impressão fora dos pedidos"}</div>
      <div class="impnum"><span class="tv num" data-cd="${esc(a.id)}">${a.status==="pausada"?"pausada":restanteS(a)>0?"faltam "+fmtSeg(restanteS(a)):"0 min"}</span>
        <span class="ts" data-cdfim="${esc(a.id)}">${a.status==="pausada"?`parada desde ${new Date(a.pausado_em).toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit"})}`:restanteS(a)>0?"termina "+fimTxt(restanteS(a)):"confira na impressora e clique em Concluiu"}</span></div>
      <div class="rbar big"><i data-cdbar="${esc(a.id)}" style="width:${pc}%"></i></div>
      <div class="pcat">Começou ${new Date(a.inicio).toLocaleString("pt-BR",{weekday:"short",hour:"2-digit",minute:"2-digit"})} · previsto ${fmtSeg(a.decorrido_s+a.restante_s)} · <span data-cdpc="${esc(a.id)}">${Math.round(pc)}%</span></div>
      ${ed?`<div class="row" style="gap:6px">
        ${a.status==="pausada"?'<button class="btn sm primary" data-ia="retomar">Retomar</button>':'<button class="btn sm" data-ia="pausar">Pausar</button>'}
        <button class="btn sm" data-ia="ajustar">Ajustar tempo</button>
        <button class="btn sm ${restanteS(a)<=0?"primary":""}" data-ia="concluir">Concluiu</button>
        <button class="btn sm ghost" data-ia="falhou">Falhou</button>
        <button class="btn sm ghost" data-ia="cancelar">Cancelar</button></div>`:""}`;
  } else {
    const av=impAviso[i.id]&&pedidos.find(p=>p.id===impAviso[i.id]&&p.status==="imprimindo");
    corpo=`${av?`<div class="warnbox">O pedido <b>#${av.numero}</b> terminou de imprimir? <button class="btn sm primary" data-ia="pronto" data-ped="${esc(av.id)}">Marcar pedido pronto</button> <button class="btn sm ghost" data-ia="nao-pronto">Ainda falta</button></div>`:""}
      <div class="impnum"><span class="tv">Livre</span><span class="ts">${proxPed?`Próximo da fila: #${proxPed.numero} · ${esc(proxPed.cliente)} (${fmtH(totPed(proxPed).horas)||"sem tempo"})`:"Nada na fila para esta impressora"}</span></div>
      ${ed?`<div class="row" style="gap:6px"><button class="btn sm primary" data-ia="iniciar">Iniciar impressão</button></div>`:""}`;
  }
  return `<div class="card stack impcard${a?" ativa":""}" data-imp="${esc(i.id)}" style="gap:10px">
    <div class="row spread" style="gap:8px"><div style="min-width:0"><h3 style="margin:0">${esc(i.nome)}</h3><div class="pcat">${esc(i.modelo||"")}</div></div>
      <div class="row" style="gap:6px">${venc?`<button class="pill bad" data-ia="man" title="Ver manutenção">${venc} manutenç${venc>1?"ões":"ão"}</button>`:""}<span class="pill ${st[1]}">${st[0]}</span></div></div>
    ${corpo}
    ${impForm&&impForm.imp===i.id?formImp(i,a):""}
    <div class="pcat">${horasImpressas(i)>0?fmtH(horasImpressas(i)):"0 h"} impressas no total${imps.falhas[i.id]?` · ${imps.falhas[i.id]} ${imps.falhas[i.id]>1?"falhas":"falha"}`:""}</div>
  </div>`;
}
function formImp(i,a){
  if(impForm.modo==="ajustar"){
    const s=Math.round(restanteS(a)/60);
    return `<div class="importbox stack" style="gap:8px" data-if="ajustar"><span class="note" style="margin:0">Quanto tempo a tela da impressora (ou o Bambu Handy) diz que falta?</span>
      <div class="row" style="gap:8px"><div class="unit" style="max-width:110px"><input data-if="h" type="number" min="0" step="1" value="${Math.floor(s/60)}" aria-label="Horas"><span>h</span></div>
      <div class="unit" style="max-width:110px"><input data-if="m" type="number" min="0" max="59" step="1" value="${s%60}" aria-label="Minutos"><span>min</span></div>
      <button class="btn sm primary" data-ia="ajustar-ok">Salvar</button><button class="btn sm ghost" data-ia="fechar">Voltar</button></div></div>`;
  }
  const {res}=agenda();
  const fila=filaOrdenada().filter(p=>!soProntaEntrega(p)&&!imps.ativas.some(x=>x.pedido===p.id));
  const sug=fila.find(p=>res.get(p.id)?.imp===i.id)||fila[0];
  const sel=impForm.ped!==undefined?impForm.ped:(sug?sug.id:"");
  const p=pedidos.find(x=>x.id===sel), h=impForm.h!==undefined?impForm.h:p?totPed(p).horas:0;
  return `<div class="importbox stack" style="gap:8px" data-if="iniciar">
    <label class="f">O que vai imprimir<select data-if="ped"><option value="">Impressão avulsa (estoque, teste, brinde…)</option>
      ${fila.map(x=>`<option value="${esc(x.id)}"${x.id===sel?" selected":""}>#${x.numero} · ${esc(x.cliente)} · ${esc(resumoItens(x)).slice(0,60)}</option>`).join("")}</select></label>
    ${sel?"":`<label class="f">Descrição<input data-if="desc" maxlength="150" placeholder="Ex.: 10 chaveiros para estoque" value="${esc(impForm.desc||"")}"></label>`}
    <div class="row" style="gap:8px;align-items:flex-end"><label class="f">Tempo da impressão<div class="row" style="gap:6px;flex-wrap:nowrap">
      <div class="unit" style="max-width:100px"><input data-if="h" type="number" min="0" step="1" value="${Math.floor(h)}" aria-label="Horas"><span>h</span></div>
      <div class="unit" style="max-width:100px"><input data-if="m" type="number" min="0" max="59" step="1" value="${Math.round((h%1)*60)}" aria-label="Minutos"><span>min</span></div></div></label>
      <label class="btn sm ghost" for="if-arq-${esc(i.id)}">Ler tempo do arquivo fatiado</label><input id="if-arq-${esc(i.id)}" data-if="arq" type="file" accept=".3mf,.gcode" hidden></div>
    ${p?`<span class="note" style="margin:0">Tempo somado dos itens do pedido. Se for imprimir só uma parte agora, troque pelo tempo desta placa.</span>`:""}
    <div class="row" style="gap:6px"><button class="btn sm primary" data-ia="iniciar-ok">Começar agora</button><button class="btn sm ghost" data-ia="fechar">Voltar</button></div></div>`;
}
function renderImpressoras(){
  const box=$("#impCards"); if(!box) return;
  box.innerHTML=impLista().map(cartaoImp).join("");
  renderImpGerencia();
}
function leFormImp(card){
  const v=k=>card.querySelector(`[data-if="${k}"]`);
  if(v("ped")) impForm.ped=v("ped").value;
  if(v("desc")) impForm.desc=v("desc").value;
  if(v("h")) impForm.h=num(v("h").value)+num(v("m").value)/60;
}
$("#impCards").addEventListener("change",async e=>{
  const card=e.target.closest("[data-imp]"); if(!card||!impForm) return;
  const k=e.target.dataset.if;
  if(k==="ped"){ impForm.ped=e.target.value; delete impForm.h; renderImpressoras() }
  if(k==="arq"){ const f=e.target.files[0]; e.target.value=""; if(!f) return;
    try{ leFormImp(card); const x=await importaFatiado(f); impForm.h=x.horas+x.minutos/60; if(!impForm.ped&&!impForm.desc) impForm.desc=x.nome; renderImpressoras(); toast("Tempo lido do arquivo") }catch(err){ toast(err.message) } }
});
$("#impCards").addEventListener("click",async e=>{
  const b=e.target.closest("[data-ia]"); if(!b) return;
  const card=b.closest("[data-imp]"), id=card.dataset.imp, a=impAtiva(id), acao=b.dataset.ia;
  if(acao==="man"){ manSel=id; setTab("manutencao"); return }
  if(acao==="iniciar"){ impForm={imp:id,modo:"iniciar"}; renderImpressoras(); return }
  if(acao==="ajustar"){ impForm={imp:id,modo:"ajustar"}; renderImpressoras(); return }
  if(acao==="fechar"){ impForm=null; renderImpressoras(); return }
  if(acao==="nao-pronto"){ delete impAviso[id]; renderImpressoras(); return }
  if(acao==="pronto"){ const p=pedidos.find(x=>x.id===b.dataset.ped); delete impAviso[id]; if(p) await mudaStatus(p,"pronto"); renderImpressoras(); return }
  b.disabled=true;
  try{
    if(acao==="iniciar-ok"){
      leFormImp(card);
      const dur=Math.round(num(impForm.h)*3600);
      if(dur<60){ toast("Informe o tempo da impressão."); b.disabled=false; return }
      const r=await api("POST","/api/impressoes",{impressora:id,pedido:impForm.ped||null,descricao:impForm.ped?"":impForm.desc,duracao_s:dur});
      if(r.pedido){ const i=pedidos.findIndex(x=>x.id===r.pedido.id); if(i>=0) pedidos[i]=r.pedido }
      impForm=null; toast(`${impNome(id)}: impressão iniciada, termina ${fimTxt(dur)}`);
    } else if(acao==="ajustar-ok"){
      const s=Math.round(num(card.querySelector('[data-if="h"]').value)*3600+num(card.querySelector('[data-if="m"]').value)*60);
      await api("POST","/api/impressoes/"+encodeURIComponent(a.id)+"/acao",{acao:"ajustar",restante_s:s}); impForm=null; toast("Tempo ajustado");
    } else if(a&&["pausar","retomar","concluir","falhou","cancelar"].includes(acao)){
      const r=await api("POST","/api/impressoes/"+encodeURIComponent(a.id)+"/acao",{acao});
      const p=a.pedido&&pedidos.find(x=>x.id===a.pedido);
      if(acao==="concluir"&&r.pedidoSemImpressaoAtiva&&p&&p.status==="imprimindo") impAviso[id]=p.id;
      toast({pausar:"Impressão pausada",retomar:"Impressão retomada",concluir:"Impressão concluída",falhou:"Falha registrada. As horas contam para a manutenção.",cancelar:"Impressão cancelada"}[acao]);
      impForm=null;
    }
    await carregaImpressoes(); renderImpressoras(); renderFila();
  }catch(err){ toast(err.message); b.disabled=false }
});

/* cadastro das impressoras */
function renderImpGerencia(){
  const box=$("#impGerencia"); if(!box) return;
  if(!podeEditar()){ box.innerHTML=""; return }
  const lista=impLista();
  box.innerHTML=`<div class="card stack"><div class="row spread"><h3>Suas impressoras</h3><button class="btn sm" type="button" data-ig="add">+ Impressora</button></div>
    <p class="note" style="margin:0">Comprou outra? Adicione aqui: ela ganha fila, contador e manutenção próprios. Em <b>Horas que já tinha</b>, coloque as horas de uso de uma impressora usada (aparece em Configurações → Dispositivo, na tela dela).</p>
    <div class="tablewrap"><table style="min-width:640px"><thead><tr><th>Nome</th><th>Modelo</th><th class="n">Horas por dia</th><th class="n">Horas que já tinha</th><th></th></tr></thead><tbody>
    ${lista.map(i=>`<tr data-ii="${esc(i.id)}"><td><input data-ig="nome" maxlength="40" value="${esc(i.nome)}" aria-label="Nome"></td>
      <td><input data-ig="modelo" maxlength="60" value="${esc(i.modelo||"")}" aria-label="Modelo"></td>
      <td class="n"><div class="unit" style="width:100px;margin-left:auto"><input data-ig="horasDia" type="number" min="1" max="24" step="1" value="${esc(impHorasDia(i))}" aria-label="Horas por dia"><span>h</span></div></td>
      <td class="n"><div class="unit" style="width:120px;margin-left:auto"><input data-ig="extraH" type="number" min="0" step="1" value="${esc(+num(i.extraH).toFixed(1))}" aria-label="Horas que já tinha"><span>h</span></div></td>
      <td class="pact"><button class="btn sm ghost" type="button" data-ig="rm" ${lista.length<2||impAtiva(i.id)?"disabled":""} title="${impAtiva(i.id)?"Está imprimindo":lista.length<2?"Precisa ter pelo menos uma":"Remover"}">Remover</button></td></tr>`).join("")}
    </tbody></table></div></div>`;
}
$("#impGerencia").addEventListener("change",e=>{
  const el=e.target.closest("[data-ig]"), tr=e.target.closest("[data-ii]"); if(!el||!tr) return;
  const i=impPorId(tr.dataset.ii); if(!i) return; const k=el.dataset.ig;
  if(k==="nome") i.nome=el.value.trim()||i.nome;
  if(k==="modelo") i.modelo=el.value.trim();
  if(k==="horasDia") i.horasDia=Math.max(1,Math.min(24,Math.round(num(el.value))||16));
  if(k==="extraH") i.extraH=Math.max(0,num(el.value));
  saveCfg(); renderImpressoras(); renderFila();
});
$("#impGerencia").addEventListener("click",e=>{
  const b=e.target.closest("[data-ig]"); if(!b||b.tagName==="INPUT") return;
  const lista=impLista();
  if(b.dataset.ig==="add"){ lista.push({id:uid(),nome:`A1 Combo ${lista.length+1}`,modelo:"Bambu Lab A1 Combo",horasDia:horasDia(),extraH:0,tarefas:clone(MAN_PADRAO)}); toast("Impressora adicionada") }
  if(b.dataset.ig==="rm"){ const id=b.closest("[data-ii]").dataset.ii;
    if(b.dataset.ok!=="1"){ b.dataset.ok="1"; b.textContent="Confirmar"; b.classList.add("danger"); return }
    cfg.impressoras=lista.filter(i=>i.id!==id); if(manSel===id) manSel=null; toast("Impressora removida") }
  saveCfg(); renderImpressoras(); renderFila();
});

/* contador: atualiza só o texto a cada segundo; busca o servidor a cada 30 s */
let ultZero=new Set();
setInterval(()=>{
  if(document.hidden||!imps.ativas.length||!["fila","hoje"].includes(tab)) return;
  for(const a of imps.ativas){
    const s=restanteS(a), pc=progressoPct(a);
    document.querySelectorAll(`[data-cd="${CSS.escape(a.id)}"]`).forEach(el=>el.textContent=a.status==="pausada"?"pausada":s>0?"faltam "+fmtSeg(s):"0 min");
    document.querySelectorAll(`[data-cdbar="${CSS.escape(a.id)}"]`).forEach(el=>el.style.width=pc+"%");
    document.querySelectorAll(`[data-cdpc="${CSS.escape(a.id)}"]`).forEach(el=>el.textContent=Math.round(pc)+"%");
    document.querySelectorAll(`[data-cd2="${CSS.escape(a.id)}"]`).forEach(el=>el.textContent=fmtSeg(s));
    if(a.status==="imprimindo"&&s<=0&&!ultZero.has(a.id)){ ultZero.add(a.id); toast(`${impNome(a.impressora)}: o tempo de "${a.descricao}" acabou. Confira e marque Concluiu.`); if(tab==="fila") renderImpressoras() }
  }
},1000);
setInterval(()=>{ if(!document.hidden&&me&&["fila","hoje","manutencao"].includes(tab)&&!impForm) carregaImpressoes() },30000);
document.addEventListener("visibilitychange",()=>{ if(!document.hidden&&me&&["fila","hoje"].includes(tab)) carregaImpressoes() });

function renderFila(){
  if(!$("#filaLista")) return;
  const f=filaOrdenada(), {res,carga,dia}=agenda(), lista=impLista(), varias=lista.length>1; let atrasos=0, tot=0;
  const linhas=f.map((p,i)=>{const t=totPed(p), g=res.get(p.id); tot+=g.horas;
    const late=p.prazo&&g.fim>p.prazo;if(late)atrasos++;
    const selImp=podeEditar()&&varias&&!g.ativa?`<select data-fimp aria-label="Impressora"><option value="">Automática${!g.fixa?` (${esc(impNome(g.imp))})`:""}</option>${lista.map(x=>`<option value="${esc(x.id)}"${g.fixa&&x.id===g.imp?" selected":""}>${esc(x.nome)}</option>`).join("")}</select>`:esc(impNome(g.imp));
    return `<tr data-pid="${esc(p.id)}" class="${g.ini===0?"agora":""}"><td class="num">${i+1}</td>
      <td><div class="pname">#${p.numero} · ${esc(p.cliente)}</div><div class="pcat clip">${esc(resumoItens(p))}</div></td>
      <td>${selImp}${g.ativa?`<div class="pcat">imprimindo · faltam <span data-cd2="${esc(g.ativa.id)}">${fmtSeg(restanteS(g.ativa))}</span></div>`:""}</td>
      <td class="n">${soProntaEntrega(p)?'<span class="pill good">pronta entrega</span>':t.horas>0?fmtH(t.horas):'<span class="pill warn" title="Edite o pedido e informe o tempo de impressão dos itens">sem tempo</span>'}</td><td class="n num">${Math.round(t.gramas)} g</td>
      <td>${prazoPill(p)}</td>
      <td><span class="num">${ddmm(g.fim)}</span> ${late?'<span class="pill bad">depois do prazo</span>':'<span class="pill good">no prazo</span>'}</td>
      <td><span class="pill ${ST_CLS[p.status]}">${ST[p.status]}</span></td>
      <td class="pact"><button class="btn sm ghost edit-only" data-fa2="editar">Editar</button> ${g.ativa?'<button class="btn sm primary edit-only" data-fa2="pronto">Pronto</button>':soProntaEntrega(p)?'<button class="btn sm primary edit-only" data-fa2="pronto">Pronto</button>':'<button class="btn sm primary edit-only" data-fa2="comecar">Começar</button>'}</td></tr>`});
  const fimGeral=Object.keys(carga).reduce((m,id)=>Math.max(m,dia(id,carga[id])),0);
  const livres=lista.filter(i=>!impAtiva(i.id)).length;
  $("#filaTiles").innerHTML=`
    <div class="tile"><span class="tl">Impressoras</span><span class="tv num">${lista.length-livres}/${lista.length}</span><span class="ts">${livres?`${livres} livre${livres>1?"s":""} agora`:"todas imprimindo"}</span></div>
    <div class="tile"><span class="tl">Na fila</span><span class="tv num">${f.length}</span><span class="ts">${fmtH(tot)||"0 min"} de impressão</span></div>
    <div class="tile main"><span class="tl">Fila livre em</span><span class="tv num">${f.length&&fimGeral>0?ddmm(addDias(hojeISO(),fimGeral)):"hoje"}</span><span class="ts">prazo para prometer a um pedido novo: ${ddmm(previsaoNovo(0))}</span></div>
    <div class="tile"><span class="tl">Risco de atraso</span><span class="tv num ${atrasos?"neg":""}">${atrasos}</span><span class="ts">${atrasos?"pedidos ficam prontos depois do prazo":"tudo dentro do prazo"}</span></div>`;
  $("#filaLista").innerHTML=f.length?`<div class="tablewrap"><table style="min-width:900px"><thead><tr><th>#</th><th>Pedido</th><th>Impressora</th><th class="n">Máquina</th><th class="n">Filamento</th><th>Prazo</th><th>Previsão</th><th>Status</th><th></th></tr></thead><tbody>${linhas.join("")}</tbody></table></div>`
    :`<div class="card empty"><h2>Nenhum pedido na fila</h2><p>Os pedidos aprovados aparecem aqui em ordem de prazo, divididos entre as impressoras, com a previsão de quando cada um fica pronto.</p></div>`;
  const semTempo=f.filter(p=>!soProntaEntrega(p)&&totPed(p).horas===0);
  $("#filaExtra").innerHTML=semTempo.length?`<p class="note"><strong>${semTempo.length===1?"1 pedido está":semTempo.length+" pedidos estão"} sem tempo de impressão</strong> (${semTempo.map(p=>"#"+p.numero).join(", ")}). Clique em Editar no pedido e preencha "Tempo un." de cada item para a previsão ficar certa.</p>`:"";
}
$("#filaLista").addEventListener("click",e=>{const b=e.target.closest("[data-fa2]");if(!b)return;const p=pedidos.find(x=>x.id===b.closest("[data-pid]").dataset.pid);if(!p)return;
  if(b.dataset.fa2==="editar"){setTab("pedidos");abrePedido(p);return}
  if(b.dataset.fa2==="comecar"){
    const g=agenda().res.get(p.id), livre=impLista().find(i=>i.id===g?.imp&&!impAtiva(i.id))||(!p.impressora&&impLista().find(i=>!impAtiva(i.id)));
    if(!livre){ toast(`${impNome(g?.imp)} está ocupada. Conclua a impressão atual ou escolha outra impressora.`); return }
    impForm={imp:livre.id,modo:"iniciar",ped:p.id}; renderImpressoras();
    $(`#impCards [data-imp="${CSS.escape(livre.id)}"]`)?.scrollIntoView({behavior:"smooth",block:"center"}); return }
  mudaStatus(p,b.dataset.fa2)});
$("#filaLista").addEventListener("change",async e=>{const s=e.target.closest("[data-fimp]");if(!s)return;const p=pedidos.find(x=>x.id===s.closest("[data-pid]").dataset.pid);if(!p)return;
  try{ const r=await api("POST","/api/pedidos/"+encodeURIComponent(p.id)+"/impressora",{impressora:s.value}); const i=pedidos.findIndex(x=>x.id===p.id); if(i>=0) pedidos[i]=r; renderFila() }catch(err){ toast(err.message) }});

/* ---------- estoque ---------- */
let rolos=[], roloForm=false;
async function carregaRolos(){ try{ rolos=await api("GET","/api/rolos"); renderEstoque() }catch(e){ if(e.status!==401) toast(e.message) } }
const nomeFil=id=>cfg.filamentos.find(f=>f.id===id)?.nome||"Filamento removido";
/* ---------- custos de filamento: o que foi comprado, usado e está em estoque, e o preço real por kg ---------- */
function renderCustosFil(){
  const box=$("#custoFil"); if(!box) return;
  if(!rolos.length){ box.innerHTML=""; return }
  const kg=v=>(v).toLocaleString("pt-BR",{maximumFractionDigits:2})+" kg";
  const tipos={}, porMes={};
  for(const r of rolos){
    const t=tipos[r.filamento_id]||(tipos[r.filamento_id]={rolos:0,kg:0,pago:0,kgPago:0,usadoKg:0,usadoR:0,estoqueKg:0,estoqueR:0});
    const peso=Math.max(0,num(r.peso))/1000, rest=Math.min(peso,Math.max(0,num(r.restante))/1000), pr=num(r.preco), rkg=pr>0&&peso>0?pr/peso:null;
    t.rolos++; t.kg+=peso; t.usadoKg+=peso-rest; if(r.ativo) t.estoqueKg+=rest;
    if(rkg!=null){ t.pago+=pr; t.kgPago+=peso; t.usadoR+=(peso-rest)*rkg; if(r.ativo) t.estoqueR+=rest*rkg }
    if(pr>0&&r.data_compra){ const m=r.data_compra.slice(0,7); porMes[m]=(porMes[m]||0)+pr }
  }
  const lin=Object.entries(tipos).sort((a,b)=>b[1].pago-a[1].pago);
  const tot=lin.reduce((s,[,t])=>({pago:s.pago+t.pago,usadoR:s.usadoR+t.usadoR,estoqueR:s.estoqueR+t.estoqueR,usadoKg:s.usadoKg+t.usadoKg,kg:s.kg+t.kg}),{pago:0,usadoR:0,estoqueR:0,usadoKg:0,kg:0});
  // preço real x preço do cálculo
  const difs=lin.map(([id,t])=>{ const f=cfg.filamentos.find(x=>x.id===id); const real=t.kgPago>0?t.pago/t.kgPago:null; const calc_=f?num(f.precoKg):null;
    return {id,nome:nomeFil(id),real,calc:calc_,dif:real&&calc_?real/calc_-1:null} }).filter(x=>x.dif!=null&&Math.abs(x.dif)>=0.05);
  // gasto por mês (últimos 6 meses com compra)
  const meses=Object.keys(porMes).sort().slice(-6), maxMes=Math.max(1,...meses.map(m=>porMes[m]));
  const nomeMes=m=>new Date(m+"-15T12:00:00").toLocaleDateString("pt-BR",{month:"short",year:"2-digit"}).replace(".","");
  // produtos que mais gastam filamento por peça
  const prods=produtos.map(p=>({p,r:calc(p)})).filter(x=>x.r.gramasUnid>0).sort((a,b)=>b.r.u.material-a.r.u.material).slice(0,8);
  box.innerHTML=`<details class="card stack custofil" open><summary><h3 style="display:inline">Custos de filamento</h3> <span class="pcat">pelo que você cadastrou nos rolos</span></summary>
    <div class="tiles" style="margin-top:10px">
      <div class="tile"><span class="tl">Gasto com rolos</span><span class="tv num sm">${brl(tot.pago)}</span><span class="pcat">${kg(tot.kg)} comprados</span></div>
      <div class="tile"><span class="tl">Filamento já usado</span><span class="tv num sm">${brl(tot.usadoR)}</span><span class="pcat">${kg(tot.usadoKg)}</span></div>
      <div class="tile"><span class="tl">Valor em estoque</span><span class="tv num sm">${brl(tot.estoqueR)}</span><span class="pcat">nos rolos ativos</span></div>
    </div>
    ${difs.length?`<div class="warnbox">${difs.map(d=>`<div class="row spread" style="gap:8px"><span><b>${esc(d.nome)}</b>: você paga em média <b>${brl(d.real)}/kg</b>, mas o cálculo dos produtos usa <b>${brl(d.calc)}/kg</b> (${d.dif>0?"+":""}${Math.round(d.dif*100)}%).${d.dif>0?" Seus preços estão saindo mais baratos que o custo real.":""}</span><button class="btn sm edit-only" type="button" data-cfp="${esc(d.id)}" data-v="${d.real.toFixed(2)}">Usar ${brl(d.real)}/kg</button></div>`).join("")}</div>`:""}
    <div class="tablewrap"><table class="mini" style="min-width:640px"><thead><tr><th>Filamento</th><th class="n">Rolos</th><th class="n">Comprado</th><th class="n">Pago</th><th class="n">R$/kg real</th><th class="n">R$/kg no cálculo</th><th class="n">Usado</th><th class="n">Em estoque</th></tr></thead><tbody>
      ${lin.map(([id,t])=>{ const f=cfg.filamentos.find(x=>x.id===id); const real=t.kgPago>0?t.pago/t.kgPago:null;
        return `<tr><td>${esc(nomeFil(id))}</td><td class="n num">${t.rolos}</td><td class="n num">${kg(t.kg)}</td><td class="n num">${t.pago?brl(t.pago):"—"}</td><td class="n num">${real?brl(real):"—"}</td><td class="n num">${f?brl(num(f.precoKg)):"—"}</td><td class="n num">${kg(t.usadoKg)}${t.usadoR?`<div class="pcat">${brl(t.usadoR)}</div>`:""}</td><td class="n num">${kg(t.estoqueKg)}${t.estoqueR?`<div class="pcat">${brl(t.estoqueR)}</div>`:""}</td></tr>` }).join("")}
    </tbody></table></div>
    ${meses.length?`<div><b>Gasto com filamento por mês</b><div class="cfmeses">${meses.map(m=>`<div class="cfm"><span class="num">${brl(porMes[m])}</span><i style="height:${Math.max(4,Math.round(porMes[m]/maxMes*90))}px"></i><small>${nomeMes(m)}</small></div>`).join("")}</div></div>`:""}
    ${prods.length?`<div><b>Produtos que mais gastam filamento por peça</b><div class="tablewrap"><table class="mini" style="min-width:480px"><thead><tr><th>Produto</th><th class="n">Filamento</th><th class="n">Custo do filamento</th><th class="n">% do custo</th></tr></thead><tbody>
      ${prods.map(({p,r})=>`<tr><td>${esc(p.nome)}</td><td class="n num">${Math.round(r.gramasUnid)} g</td><td class="n num">${brl(r.u.material)}</td><td class="n num">${r.custo>0?Math.round(r.u.material/r.custo*100)+"%":"—"}</td></tr>`).join("")}
    </tbody></table></div><p class="note" style="margin:4px 0 0">O custo do filamento usa o R$/kg do cálculo (Ajustes). Rolos sem preço não entram no gasto nem no R$/kg real.</p></div>`:""}
  </details>`;
}
$("#custoFil")?.addEventListener("click",e=>{ const b=e.target.closest("[data-cfp]"); if(!b) return;
  const f=cfg.filamentos.find(x=>x.id===b.dataset.cfp); if(!f) return; f.precoKg=num(b.dataset.v); saveCfg(); renderCustosFil(); toast(`${f.nome}: cálculo agora usa ${brl(f.precoKg)}/kg. Os preços sugeridos foram atualizados.`) });
function renderEstoque(){
  renderCustosFil();
  const ativos=rolos.filter(r=>r.ativo), acabados=rolos.filter(r=>!r.ativo);
  const porTipo={}; for(const r of ativos){porTipo[r.filamento_id]=(porTipo[r.filamento_id]||0)+r.restante}
  const baixo=ativos.filter(r=>r.restante<150);
  $("#rolTiles").innerHTML=Object.keys(porTipo).length?Object.entries(porTipo).map(([k,g])=>`<div class="tile"><span class="tl">${esc(nomeFil(k))}</span><span class="tv num sm">${(g/1000).toLocaleString("pt-BR",{maximumFractionDigits:2})} kg</span><span class="ts">${pl(ativos.filter(r=>r.filamento_id===k).length,"rolo","rolos")}</span></div>`).join(""):"";
  $("#rolAviso").innerHTML=baixo.length?`<div class="warnbox">Acabando: ${baixo.map(r=>`${esc(nomeFil(r.filamento_id))} ${esc(r.cor)} (${Math.round(r.restante)} g)`).join(", ")}. Hora de comprar mais.</div>`:"";
  const card=r=>{const pc=Math.max(0,Math.min(100,r.restante/r.peso*100));
    return `<div class="rolo${r.ativo?"":" off"}" data-rid="${esc(r.id)}"><div class="row spread"><b>${esc(r.cor)}</b><span class="pill">${esc(nomeFil(r.filamento_id))}</span></div>
      <div class="rbar"><i style="width:${pc}%" class="${r.restante<150?"low":""}"></i></div>
      <div class="row spread"><span class="num">${Math.round(r.restante)} g <span class="pcat">de ${Math.round(r.peso)} g</span></span>${r.restante<150&&r.ativo?'<span class="pill bad">acabando</span>':""}</div>
      <div class="pcat">${r.data_compra?"Comprado em "+dataBRc(r.data_compra):""}${r.preco?` · ${brl(r.preco)}`:""}</div>
      <div class="row edit-only rbtns" style="gap:4px">${r.ativo?`<button class="btn sm" data-ra="usar">Usar</button><button class="btn sm ghost" data-ra="acabou">Acabou</button>`:`<button class="btn sm ghost" data-ra="reativar">Reativar</button><button class="btn sm ghost" data-ra="del">Excluir</button>`}</div></div>`};
  $("#rolLista").innerHTML=ativos.length?`<div class="rolos">${ativos.map(card).join("")}</div>`:`<div class="card empty"><h2>Nenhum rolo cadastrado</h2><p>Cadastre seus rolos. Quando um pedido fica pronto, o sistema desconta os gramas do rolo mais antigo daquele tipo.</p></div>`;
  $("#rolAcabados").innerHTML=acabados.length?`<details><summary>Rolos acabados (${acabados.length})</summary><div class="rolos" style="margin-top:10px">${acabados.map(card).join("")}</div></details>`:"";
  // peças prontas
  const ps=produtos.slice().sort((a,b)=>num(b.estoque)-num(a.estoque)||a.nome.localeCompare(b.nome));
  $("#pecasLista").innerHTML=ps.length?`<div class="tablewrap"><table class="mini" style="min-width:420px"><thead><tr><th>Produto</th><th class="n">Prontas</th><th class="edit-only"></th></tr></thead><tbody>${ps.map(p=>`<tr data-prid="${esc(p.id)}"><td>${esc(p.nome)}</td><td class="n num"><b>${num(p.estoque)}</b></td>
    <td class="edit-only" style="text-align:right;white-space:nowrap"><button class="btn sm" data-pe="-1" aria-label="Tirar uma">−</button> <button class="btn sm" data-pe="1" aria-label="Somar uma">+</button> <button class="btn sm ghost" data-pe="lote">+ Lote</button></td></tr>`).join("")}</tbody></table></div>`:`<p class="note">Cadastre produtos para controlar as peças prontas.</p>`;
}
$("#btnNovoRolo").addEventListener("click",()=>{
  const box=$("#rolForm"); box.hidden=false;
  box.innerHTML=`<form class="stack" id="rf"><div class="row spread"><h2>Novo rolo</h2><button type="button" class="btn ghost" data-rfa="fechar">Fechar</button></div>
    <div class="fields">
      <label class="f">Tipo<select id="rf-fil">${cfg.filamentos.map(f=>`<option value="${esc(f.id)}">${esc(f.nome)}</option>`).join("")}</select></label>
      <label class="f">Cor<input id="rf-cor" required maxlength="60" placeholder="Ex.: Preto"></label>
      <label class="f">Peso do rolo<div class="unit"><input id="rf-peso" type="number" min="1" step="1" value="1000"><span>g</span></div></label>
      <label class="f">Quanto ainda tem<span class="hint">Vazio = rolo cheio</span><div class="unit"><input id="rf-rest" type="number" min="0" step="1" placeholder="cheio"><span>g</span></div></label>
      <label class="f">Preço pago<div class="unit pre"><span>R$</span><input id="rf-preco" type="number" min="0" step="0.01"></div></label>
      <label class="f">Data da compra<input type="date" id="rf-data" value="${hojeISO()}"></label>
    </div>
    <label class="chk"><input type="checkbox" id="rf-desp" checked> Lançar a compra como despesa no Financeiro</label>
    <div class="row"><button class="btn primary" type="submit">Salvar rolo</button><span class="note" id="rfMsg"></span></div></form>`;
  $("#rf-cor").focus();
});
$("#rolForm").addEventListener("click",e=>{if(e.target.closest('[data-rfa="fechar"]')){$("#rolForm").hidden=true}});
$("#rolForm").addEventListener("submit",async e=>{
  e.preventDefault();
  try{
    const fil=$("#rf-fil").value;
    await api("POST","/api/rolos",{filamento_id:fil,nomeFilamento:nomeFil(fil),cor:$("#rf-cor").value,peso:num($("#rf-peso").value),restante:$("#rf-rest").value,preco:num($("#rf-preco").value),data_compra:$("#rf-data").value,lancarDespesa:$("#rf-desp").checked});
    $("#rolForm").hidden=true; toast("Rolo cadastrado"); carregaRolos();
  }catch(err){ $("#rfMsg").textContent=err.message }
});
$("#rolLista").parentElement.addEventListener("click",async e=>{
  const b=e.target.closest("[data-ra]"); if(!b) return;
  const card=b.closest("[data-rid]"), r=rolos.find(x=>x.id===card.dataset.rid); if(!r) return;
  const a=b.dataset.ra;
  if(a==="usar"){ b.closest(".rbtns").innerHTML=`<div class="unit" style="width:110px"><input type="number" min="1" step="1" id="uso-${esc(r.id)}" placeholder="0"><span>g</span></div><button class="btn sm primary" data-ra="usarok">Descontar</button>`; card.querySelector("input").focus(); return }
  try{
    if(a==="usarok"){ await api("POST","/api/rolos/"+encodeURIComponent(r.id)+"/uso",{gramas:num(card.querySelector("input").value)}) }
    if(a==="acabou") await api("PUT","/api/rolos/"+encodeURIComponent(r.id),{...r,ativo:false,restante:0});
    if(a==="reativar") await api("PUT","/api/rolos/"+encodeURIComponent(r.id),{...r,ativo:true});
    if(a==="del") await api("DELETE","/api/rolos/"+encodeURIComponent(r.id));
    carregaRolos();
  }catch(err){ toast(err.message) }
});
$("#pecasLista").addEventListener("click",async e=>{
  const b=e.target.closest("[data-pe]"); if(!b) return;
  const tr=b.closest("[data-prid]"), p=produtos.find(x=>x.id===tr.dataset.prid); if(!p) return;
  if(b.dataset.pe==="lote"){ tr.lastElementChild.innerHTML=`<div class="unit" style="width:90px;display:inline-block"><input type="number" min="1" step="1" placeholder="qtd" id="lote-${esc(p.id)}"></div> <button class="btn sm primary" data-pe="loteok">Somar</button>`; tr.querySelector("input").focus(); return }
  const delta=b.dataset.pe==="loteok"?num(tr.querySelector("input").value):num(b.dataset.pe);
  if(!delta) return;
  try{ const r=await api("POST","/api/produtos/"+encodeURIComponent(p.id)+"/estoque",{delta}); p.estoque=r.estoque; renderEstoque(); renderLista() }catch(err){ toast(err.message) }
});

/* ---------- app no celular + notificações de venda ---------- */
let instalarEv=null;
const ehIOS=/iphone|ipad|ipod/i.test(navigator.userAgent), instalado=()=>matchMedia("(display-mode: standalone)").matches||navigator.standalone===true;
window.addEventListener("beforeinstallprompt",e=>{ e.preventDefault(); instalarEv=e; renderApp() });
window.addEventListener("appinstalled",()=>{ instalarEv=null; renderApp(); toast("App instalado. Agora ative as notificações.") });
const b64uBytes=s=>{ const b=atob(s.replace(/-/g,"+").replace(/_/g,"/")+"===".slice((s.length+3)%4)); return Uint8Array.from(b,c=>c.charCodeAt(0)) };
async function inscricaoAtual(){ if(!("serviceWorker" in navigator)||!("PushManager" in window)) return null; const r=await navigator.serviceWorker.ready; return r.pushManager.getSubscription() }
async function renderApp(){
  if(!$("#appCard")) return;
  const it=$("#appInstTxt"), bi=$("#appInstalar");
  if(instalado()){ it.textContent="Pronto: você está usando o app."; bi.hidden=true }
  else if(instalarEv){ it.textContent="Coloca o ícone da 8ON na tela inicial, como um app."; bi.hidden=false }
  else if(ehIOS){ it.innerHTML="No iPhone, abra no <b>Safari</b>, toque em <b>Compartilhar</b> (o quadrado com a seta) e em <b>Adicionar à Tela de Início</b>. Depois abra pelo ícone novo."; bi.hidden=true }
  else { it.innerHTML="No celular Android, abra no <b>Chrome</b> e toque em <b>⋮ → Instalar app</b> (ou <b>Adicionar à tela inicial</b>)."; bi.hidden=true }
  const pt=$("#pushTxt"), lig=$("#pushLigar"), tes=$("#pushTeste"), des=$("#pushDesligar"); lig.hidden=tes.hidden=des.hidden=true;
  if(!("Notification" in window)||!("PushManager" in window)){ pt.textContent=ehIOS&&!instalado()?"No iPhone, as notificações só funcionam depois de instalar o app (passo 1), no iOS 16.4 ou mais novo.":"Este navegador não aceita notificações. Use o Chrome no Android."; return }
  if(Notification.permission==="denied"){ pt.innerHTML="As notificações estão <b>bloqueadas</b> para este site. Libere em: cadeado ao lado do endereço → Permissões → Notificações. No app: segure o ícone → Informações do app → Notificações."; return }
  let s=null; try{ s=await inscricaoAtual() }catch(e){}
  if(s&&Notification.permission==="granted"){ pt.innerHTML='<b style="color:var(--good,#1a9b6c)">Ligadas neste aparelho.</b> Você recebe aviso de pedido novo e de pagamento.'; tes.hidden=des.hidden=false }
  else { pt.textContent="Toque para o celular avisar quando tiver uma venda."; lig.hidden=false }
}
$("#appInstalar")?.addEventListener("click",async()=>{ if(!instalarEv) return; instalarEv.prompt(); try{ await instalarEv.userChoice }catch(e){} instalarEv=null; renderApp() });
$("#pushLigar")?.addEventListener("click",async e=>{
  const b=e.currentTarget; b.disabled=true;
  try{
    const perm=await Notification.requestPermission(); if(perm!=="granted"){ toast("Sem permissão, o celular não pode avisar."); return }
    const {chave}=await api("GET","/api/push/chave"), reg=await navigator.serviceWorker.ready;
    let s=await reg.pushManager.getSubscription();
    if(!s) s=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:b64uBytes(chave)});
    await api("POST","/api/push/inscrever",{sub:s.toJSON()});
    await api("POST","/api/push/teste"); toast("Notificações ligadas. Mandei um aviso de teste.");
  }catch(err){ toast("Não deu para ligar: "+err.message) }
  finally{ b.disabled=false; renderApp() }
});
$("#pushTeste")?.addEventListener("click",async()=>{ try{ const r=await api("POST","/api/push/teste"); toast(r.enviados?"Aviso de teste enviado.":"Nenhum aparelho recebeu. Desligue e ligue de novo.") }catch(err){ toast(err.message) } });
$("#pushDesligar")?.addEventListener("click",async()=>{ try{ const s=await inscricaoAtual(); if(s){ await api("POST","/api/push/sair",{endpoint:s.endpoint}); await s.unsubscribe() } toast("Notificações desligadas neste aparelho.") }catch(err){ toast(err.message) } renderApp() });
// a notificação abre o painel com ?pedido=<id>: mostra o resumo desse pedido
async function abrePedidoDaUrl(){
  const id=new URLSearchParams(location.search).get("pedido"); if(!id) return;
  try{ history.replaceState(null,"","/admin") }catch(e){}
  setTab("pedidos"); await carregaPedidos(); const p=pedidos.find(x=>x.id===id); if(p) abreResumo(p);
}

/* ---------- entrega e retirada (catálogo) ---------- */
function freteCfg(){ cfg.loja.frete=cfg.loja.frete||{retirada:true,retiradaTxt:"",entrega:false,regras:[],gratisAcima:0}; cfg.loja.frete.km=cfg.loja.frete.km||{ativo:false,base:5,porKm:1.5,minimo:8,raio:30}; return cfg.loja.frete }
const saveCfgJa=()=>{ clearTimeout(saveT); return podeEditar()?api("PUT","/api/config",clone(cfg)).catch(e=>toast(e.message)):Promise.resolve() };
const kmN=v=>String(v).replace(".",",");
function renderFrete(){
  const el=$("#freteBox"); if(!el) return; const f=freteCfg(), ed=podeEditar();
  const k=f.km, temPonto=Number.isFinite(+k.lat)&&k.lat!==null&&k.lat!=="";
  el.innerHTML=`<label class="chk"><input type="checkbox" data-fr="retirada"${f.retirada!==false?" checked":""}> <b>Retirar pessoalmente</b>: o cliente busca com você (sem frete)</label>
    <label class="f" style="max-width:640px">Onde e como retirar<input data-fr="retiradaTxt" maxlength="200" value="${esc(f.retiradaTxt||"")}" placeholder="Ex.: Bairro Xaxim, Curitiba. Combinamos o horário pelo WhatsApp"></label>
    <label class="chk"><input type="checkbox" data-fr="entrega"${f.entrega?" checked":""}> <b>Entregar</b>: o cliente informa o CEP e paga o frete</label>
    <div class="stack" style="gap:8px${f.entrega?"":";opacity:.5"}">
      <div class="frkm">
        <label class="chk"><input type="checkbox" data-fk="ativo"${k.ativo?" checked":""}${temPonto?"":" disabled"}> <b>Cobrar por distância</b>: km de carro da sua loja até o cliente</label>
        <div class="row" style="gap:8px;flex-wrap:wrap;align-items:flex-end">
          <label class="f" style="max-width:150px">CEP da loja<input id="frOCep" inputmode="numeric" maxlength="9" value="${esc(k.cep?String(k.cep).replace(/(\d{5})(\d{3})/,"$1-$2"):"")}" placeholder="00000-000"></label>
          <label class="f" style="max-width:110px">Número<input id="frONum" maxlength="20" value="${esc(k.numero||"")}"></label>
          <button type="button" class="btn sm edit-only" data-frorig>${temPonto?"Trocar endereço":"Achar no mapa"}</button>
        </div>
        <p class="note" id="frOMsg" style="margin:0">${temPonto?"📍 "+esc(k.endereco||"Endereço da loja marcado"):"Coloque o CEP e o número de onde sai a entrega para ligar o cálculo por km."}</p>
        <div class="frkmv">
          <label class="f">Valor fixo<div class="unit"><span>R$</span><input data-fk="base" type="number" min="0" step="0.5" value="${k.base??""}"></div></label>
          <label class="f">Por km<div class="unit"><span>R$</span><input data-fk="porKm" type="number" min="0" step="0.1" value="${k.porKm??""}"></div></label>
          <label class="f">Frete mínimo<div class="unit"><span>R$</span><input data-fk="minimo" type="number" min="0" step="0.5" value="${k.minimo??""}"></div></label>
          <label class="f">Até<div class="unit"><input data-fk="raio" type="number" min="0" step="1" value="${k.raio||""}" placeholder="sem limite"><span>km</span></div></label>
        </div>
        <p class="note" style="margin:0">Frete = valor fixo + km × valor por km, nunca abaixo do mínimo. Ex.: 10 km → ${brl(Math.max(num(k.minimo),num(k.base)+num(k.porKm)*10))}. Mais longe que o limite, valem as regras abaixo.</p>
        <div class="row" style="gap:8px;flex-wrap:wrap;align-items:flex-end">
          <label class="f" style="max-width:150px">Testar um CEP<input id="frSCep" inputmode="numeric" maxlength="9" placeholder="00000-000"></label>
          <button type="button" class="btn sm ghost" data-frsim>Calcular frete</button><span class="note" id="frSMsg" style="margin:0"></span>
        </div>
      </div>
      <b style="margin-top:6px">${k.ativo?"Fora do limite de km":"Frete por cidade ou estado"}</b>
      <div class="frregras">${(f.regras||[]).map((r,i)=>`<div class="frr" data-fi="${i}"><input data-frr="onde" maxlength="60" value="${esc(r.onde)}" placeholder="Cidade, UF ou *"><div class="unit"><span>R$</span><input data-frr="valor" type="number" min="0" step="0.5" value="${r.valor??""}"></div><button type="button" class="btn sm ghost edit-only" data-frx aria-label="Remover">✕</button></div>`).join("")}</div>
      <div class="row" style="gap:8px;flex-wrap:wrap"><button type="button" class="btn sm edit-only" data-fradd>+ Regra de frete</button>
        ${(f.regras||[]).length?"":'<button type="button" class="btn sm ghost edit-only" data-frex>Usar exemplo (Curitiba, PR, resto do Brasil)</button>'}</div>
      <p class="note" style="margin:0">Vale a primeira que bater: <b>cidade</b> (ex.: Curitiba), depois o <b>estado</b> (ex.: PR) e por último <b>*</b> para o resto do Brasil. Sem regra para o CEP, o pedido entra com <b>frete a combinar</b>.</p>
      <label class="f" style="max-width:260px">Frete grátis a partir de<div class="unit"><span>R$</span><input data-fr="gratisAcima" type="number" min="0" step="1" value="${num(f.gratisAcima)||""}" placeholder="0 = nunca"></div></label>
    </div>`;
  if(!ed) el.querySelectorAll("input,button").forEach(i=>i.disabled=true);
}
$("#freteBox")?.addEventListener("input",e=>{
  const f=freteCfg(), k=e.target.dataset.fr, rr=e.target.dataset.frr;
  const fk=e.target.dataset.fk;
  if(fk){ f.km[fk]=e.target.type==="checkbox"?e.target.checked:(e.target.value===""?"":num(e.target.value)); saveCfg(); if(e.target.type==="checkbox") renderFrete(); return }
  if(e.target.id==="frOCep"||e.target.id==="frSCep"){ const d=e.target.value.replace(/\D/g,"").slice(0,8); e.target.value=d.length>5?d.slice(0,5)+"-"+d.slice(5):d; return }
  if(k) f[k]=e.target.type==="checkbox"?e.target.checked:k==="gratisAcima"?num(e.target.value):e.target.value;
  else if(rr){ const r=f.regras[Number(e.target.closest("[data-fi]").dataset.fi)]; r[rr]=rr==="valor"?(e.target.value===""?"":num(e.target.value)):e.target.value }
  else return;
  saveCfg(); if(e.target.type==="checkbox") renderFrete();
});
$("#freteBox")?.addEventListener("click",async e=>{
  const f=freteCfg();
  if(e.target.closest("[data-frorig]")){ const b=e.target.closest("button"), m=$("#frOMsg"), cep=$("#frOCep").value.replace(/\D/g,""), numero=$("#frONum").value.trim();
    if(cep.length!==8){ m.textContent="Digite o CEP da loja com 8 números."; return }
    b.disabled=true; m.textContent="Procurando no mapa…";
    try{ const r=await fetch("/api/frete/origem",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({cep,numero})}); const j=await r.json(); if(!r.ok) throw new Error(j.erro||"Não achei.");
      Object.assign(f.km,{lat:j.lat,lon:j.lon,cep:j.cep,numero,endereco:j.endereco,ativo:true}); await saveCfgJa(); renderFrete(); toast("Endereço da loja marcado. O frete agora é por km.") }
    catch(err){ m.textContent=err.message; b.disabled=false } return }
  if(e.target.closest("[data-frsim]")){ const m=$("#frSMsg"), cep=$("#frSCep").value.replace(/\D/g,""); if(cep.length!==8){ m.textContent="CEP com 8 números."; return }
    m.textContent="Calculando…"; await saveCfgJa();
    try{ const r=await fetch("/api/frete/simula?cep="+cep); const j=await r.json(); if(!r.ok) throw new Error(j.erro||"Erro.");
      m.innerHTML=`<b>${esc(j.cidade)}/${esc(j.uf)}${j.km!=null?" · "+kmN(j.km)+" km":""}</b> → ${j.valor==null?"a combinar":"<b>"+brl(j.valor)+"</b>"}${j.km!=null&&!j.porKm?" (fora do limite, regra por cidade/estado)":""}` }
    catch(err){ m.textContent=err.message } return }
  if(e.target.closest("[data-fradd]")){ f.regras.push({onde:"",valor:""}); renderFrete(); $("#freteBox .frr:last-child input")?.focus(); return }
  if(e.target.closest("[data-frex]")){ f.regras=[{onde:"Curitiba",valor:12},{onde:"PR",valor:25},{onde:"*",valor:40}]; f.entrega=true; saveCfg(); renderFrete(); toast("Exemplo colocado. Troque os valores pelos seus."); return }
  const x=e.target.closest("[data-frx]"); if(x){ f.regras.splice(Number(x.closest("[data-fi]").dataset.fi),1); saveCfg(); renderFrete() }
});

/* ---------- banners rotativos do catálogo ---------- */
function bnAlvos(){
  const cats=[...new Set(produtos.filter(p=>p.catalogo).map(p=>p.categoria).filter(Boolean))].sort();
  const ps=produtos.filter(p=>p.catalogo&&num(p.precoCatalogo)>0).sort((a,b)=>a.nome.localeCompare(b.nome));
  return [["","Não abre nada"],...cats.map(c=>["cat:"+c,"Categoria: "+c]),...ps.map(p=>["p:"+p.id,"Produto: "+p.nome])];
}
function renderBanners(){
  const el=$("#bnLista"); if(!el) return; const bs=cfg.loja.banners||[], ed=podeEditar(), alvos=bnAlvos();
  el.innerHTML=bs.length?bs.map((b,i)=>{ const opc=alvos.some(([v])=>v===(b.alvo||""))?alvos:[...alvos,[b.alvo,"Link: "+b.alvo]];
    return `<div class="bnitem" data-bi="${i}">
      <div class="bnfotos"><img class="bnd" src="/fotos/${esc(b.foto)}" alt="Banner ${i+1} no computador">
        ${b.cel?`<img class="bnc" src="/fotos/${esc(b.cel)}" alt="Banner ${i+1} no celular">`:`<span class="bnc vazio">sem foto<br>do celular</span>`}</div>
      <div class="bncampos">
        <label class="f">Nome do banner<input data-bk="titulo" maxlength="80" value="${esc(b.titulo||"")}" placeholder="Ex.: Promoção de Natal"></label>
        <label class="f">Ao tocar, abre<select data-bk="alvo">${opc.map(([v,t])=>`<option value="${esc(v)}"${v===(b.alvo||"")?" selected":""}>${esc(t)}</option>`).join("")}</select></label>
        <div class="row edit-only" style="gap:6px;flex-wrap:wrap">
          <label class="btn sm" for="bnc-${i}">${b.cel?"Trocar foto do celular":"+ Foto do celular"}</label><input id="bnc-${i}" data-bcel type="file" accept="image/jpeg,image/png,image/webp" hidden>
          ${b.cel?'<button type="button" class="btn sm ghost" data-bact="semcel">Tirar foto do celular</button>':""}
          <label class="btn sm ghost" for="bnd-${i}">Trocar foto</label><input id="bnd-${i}" data-bdesk type="file" accept="image/jpeg,image/png,image/webp" hidden>
          <button type="button" class="btn sm ghost" data-bact="sobe"${i?"":" disabled"} aria-label="Subir">↑</button><button type="button" class="btn sm ghost" data-bact="desce"${i<bs.length-1?"":" disabled"} aria-label="Descer">↓</button>
          <button type="button" class="btn sm ghost" data-bact="tira" style="color:var(--bad,#c0392b)">Remover</button>
        </div>
      </div></div>` }).join(""):`<p class="note" style="margin:0">Nenhum banner ainda. O catálogo abre direto na apresentação da loja.</p>`;
  if(!ed) el.querySelectorAll("input,select,button").forEach(i=>i.disabled=true);
  // avisa quando a proporção da foto foge do tamanho pedido
  el.querySelectorAll("img").forEach(img=>img.addEventListener("load",()=>{ const r=img.naturalWidth/img.naturalHeight, alvo=img.classList.contains("bnd")?3:1.5;
    if(Math.abs(r-alvo)/alvo>.08) { img.title=`Esta foto tem ${img.naturalWidth}×${img.naturalHeight}: fora do formato, ela será cortada.`; img.classList.add("torta");
      img.closest(".bnitem").querySelector(".bncampos").insertAdjacentHTML("afterbegin",`<p class="note" style="margin:0;color:#b7791f">A foto do ${img.classList.contains("bnd")?"computador":"celular"} tem ${img.naturalWidth}×${img.naturalHeight} px. O ideal é ${img.classList.contains("bnd")?"1920×640":"1080×720"}: fora desse formato, as bordas são cortadas.</p>`) } },{once:true}));
}
async function enviaFoto(f){ const fd=new FormData(); fd.append("foto",f,f.name); return (await api("POST","/api/fotos",fd)).id }
$("#bnNovo")?.addEventListener("change",async e=>{
  const fs=[...e.target.files]; e.target.value=""; cfg.loja.banners=cfg.loja.banners||[];
  const vagas=8-cfg.loja.banners.length; if(vagas<=0) return toast("O máximo é 8 banners.");
  try{ for(const f of fs.slice(0,vagas)) cfg.loja.banners.push({foto:await enviaFoto(f),cel:"",titulo:"",alvo:""});
    saveCfg(); renderBanners(); toast(fs.length>vagas?`Entraram ${vagas}: o máximo é 8 banners.`:"Banner adicionado") }catch(err){ toast(err.message) }
});
$("#bnLista")?.addEventListener("change",async e=>{
  const it=e.target.closest("[data-bi]"); if(!it) return; const b=cfg.loja.banners[Number(it.dataset.bi)]; if(!b) return;
  if(e.target.dataset.bk){ b[e.target.dataset.bk]=e.target.value; return saveCfg() }
  const f=e.target.files?.[0]; e.target.value=""; if(!f) return;
  try{ const id=await enviaFoto(f); if(e.target.hasAttribute("data-bcel")) b.cel=id; else b.foto=id; saveCfg(); renderBanners(); toast("Foto salva") }catch(err){ toast(err.message) }
});
$("#bnLista")?.addEventListener("input",e=>{ const it=e.target.closest("[data-bi]"); if(!it||e.target.dataset.bk!=="titulo") return; cfg.loja.banners[Number(it.dataset.bi)].titulo=e.target.value; saveCfg() });
$("#bnLista")?.addEventListener("click",e=>{
  const a=e.target.closest("[data-bact]"); if(!a) return; const i=Number(a.closest("[data-bi]").dataset.bi), bs=cfg.loja.banners;
  if(a.dataset.bact==="tira"){ if(!confirm("Remover este banner do catálogo?")) return; bs.splice(i,1) }
  else if(a.dataset.bact==="semcel") bs[i].cel="";
  else { const j=a.dataset.bact==="sobe"?i-1:i+1; [bs[i],bs[j]]=[bs[j],bs[i]] }
  saveCfg(); renderBanners();
});

/* ---------- sua loja (config) ---------- */
const LOJA=[["nome","Nome da loja","text","Ex.: Freire 3D"],["whatsapp","WhatsApp da loja","tel","Recebe os pedidos do catálogo"],["instagram","Instagram","text","@sualoja"],["pagamento","Formas de pagamento","text","Pix, cartão ou dinheiro"],["prazoDias","Prazo padrão (dias)","number","Usado em pedidos novos"],["horasDia","Horas por dia (padrão)","number","Para impressoras novas; cada uma tem o seu em Impressoras e fila"],["sobre","Texto do catálogo","text","Uma frase sobre a loja"],["metaLucro","Meta de lucro por mês (R$)","number","Aparece na tela Hoje"],["pixChave","Chave Pix","text","CPF, CNPJ, e-mail, celular (+55…) ou aleatória"],["pixNome","Nome no Pix","text","Como aparece no banco (vazio = nome da loja)"],["pixCidade","Cidade no Pix","text","Ex.: São Paulo"],["entradaPct","Entrada ao aprovar (%)","number","Pedida pelo link do pedido; 0 = sem entrada"],["site","Site","text","Aparece na proposta em PDF"],["cor","Cor da proposta","color","Destaques e sublinhados do PDF"]];
function renderLoja(){
  $("#cfgLoja").innerHTML=LOJA.map(([k,l,t,h])=>`<label class="f${k==="sobre"?" wide":""}">${l}<span class="hint">${h}</span><input id="lj-${k}" data-l="${k}" type="${t==="number"?"number":t}" ${t==="number"?'min="0" step="1"':""} value="${esc(k==="cor"?(cfg.loja.cor||"#1FBE8C"):k==="entradaPct"?(cfg.loja.entradaPct??50):cfg.loja[k]??"")}"></label>`).join("")
    +`<div class="f wide"><span>Logo (proposta em PDF)</span><div class="row" style="gap:10px">${cfg.loja.logo?`<img src="/fotos/${esc(cfg.loja.logo)}" alt="Logo" style="max-height:48px;max-width:160px;background:#0e1114;padding:6px;border-radius:6px">`:'<span class="note">Sem logo: a capa mostra o nome da loja.</span>'}<label class="btn sm" for="lj-logo">${cfg.loja.logo?"Trocar logo":"Enviar logo"}</label><input id="lj-logo" type="file" accept="image/png,image/jpeg,image/webp" hidden>${cfg.loja.logo?'<button type="button" class="btn sm ghost" id="lj-logo-rm">Remover</button>':""}</div><span class="hint">PNG com fundo transparente fica melhor; a capa é escura.</span></div>`;
  const url=location.origin+"/";
  $("#catLink").innerHTML=`<span class="num clip">${esc(url)}</span><button class="btn sm" id="copCat">Copiar link</button><a class="btn sm" href="/" target="_blank" rel="noopener">Abrir catálogo ↗</a>`;
  $("#copCat").addEventListener("click",async()=>{try{await navigator.clipboard.writeText(url);toast("Link copiado")}catch(e){toast(url)}});
  if(!podeEditar()) $("#cfgLoja").querySelectorAll("input").forEach(i=>i.disabled=true);
  else if(me.papel!=="admin") ["pixChave","pixNome","pixCidade"].forEach(k=>{const i=$("#lj-"+k); i.disabled=true; i.title="Só o administrador muda os dados do Pix"; i.closest("label").querySelector(".hint").textContent="Só o administrador pode mudar"});
  renderBanners(); renderApp(); renderFrete();
}
$("#cfgLoja").addEventListener("change",async e=>{ if(e.target.id!=="lj-logo") return; const f=e.target.files[0]; e.target.value=""; if(!f) return;
  try{ const fd=new FormData(); fd.append("foto",f,f.name); cfg.loja.logo=(await api("POST","/api/fotos",fd)).id; saveCfg(); renderConfig(); toast("Logo salvo") }catch(err){ toast(err.message) } });
$("#cfgLoja").addEventListener("click",e=>{ if(e.target.id!=="lj-logo-rm") return; delete cfg.loja.logo; saveCfg(); renderConfig() });
$("#cfgLoja").addEventListener("input",e=>{const k=e.target.dataset.l;if(!k)return;cfg.loja[k]=["prazoDias","horasDia","metaLucro"].includes(k)?num(e.target.value):k==="entradaPct"?(e.target.value===""?"":Math.max(0,Math.min(100,num(e.target.value)))):e.target.value;for(const x in pixCache)delete pixCache[x];saveCfg()});


/* ---------- compras e orçamento ---------- */
const CMP_CATS=["Equipamento","Filamento","Embalagem","Ferramenta","Outros"];
const CMP_CAT_NOME={Equipamento:"Equipamentos",Filamento:"Filamentos",Embalagem:"Caixas e embalagens",Ferramenta:"Ferramentas e peças",Outros:"Outros"};
const CMP_PRI={essencial:["Essencial","bad"],importante:["Importante","warn"],depois:["Pode esperar",""]};
const CMP_ST={planejado:["Sem cotação",""],cotado:["Cotado","acc"],comprado:["Comprado","good"]};
// Primeira compra: preços pesquisados no Buscapé em 13/10/2026 (referência; confira antes de comprar)
const SUGESTAO=[
  ["Impressora Bambu Lab A1 Combo", "Equipamento", 1, "essencial", "Com AMS lite (4 cores). Confira se é Bivolt e se tem garantia no Brasil.", "Amazon", 4406.0, "https://www.buscape.com.br/search?q=bambu%20lab%20a1%20combo"],
  ["Impressora térmica de etiquetas 100×150", "Equipamento", 1, "essencial", "USB/Bluetooth, para etiquetas de envio do Mercado Livre e Shopee", "Magazine Luiza", 407.03, "https://www.buscape.com.br/search?q=impressora%20termica%20etiqueta%20100x150"],
  ["Etiquetas térmicas 10×15 (rolo com 500)", "Embalagem", 1, "essencial", "Confira o tamanho de rolo aceito pela impressora", "Buscapé", 53.24, "https://www.buscape.com.br/search?q=etiqueta%20adesiva%20termica%2010x15%20500"],
  ["PLA preto 1 kg (Voolt)", "Filamento", 2, "essencial", "Cor que mais vende", "Buscapé", 139.32, "https://www.buscape.com.br/search?q=filamento%20pla%20preto%201kg%20voolt"],
  ["PLA Lite branco 1 kg (Bambu Lab)", "Filamento", 1, "essencial", "", "Buscapé", 167.35, "https://www.buscape.com.br/search?q=filamento%20bambu%20lab%20pla%20lite%201kg"],
  ["PLA Matte 1 kg (Flashforge) – cores da moda", "Filamento", 2, "importante", "Bege, verde-sálvia, lavanda…", "Buscapé", 132.91, "https://www.buscape.com.br/search?q=filamento%20pla%20matte%201kg"],
  ["PETG 1 kg (MasterPrint)", "Filamento", 1, "depois", "Para peças que pegam calor/umidade", "Buscapé", 67.85, "https://www.buscape.com.br/search?q=filamento%20petg%201kg"],
  ["Hotend / bico 0.4 mm de reserva (compatível A1)", "Equipamento", 1, "importante", "Para não parar se entupir", "Buscapé", 85.99, "https://www.buscape.com.br/search?q=hotend%20bambu%20lab%20a1%200.4"],
  ["Placa PEI texturizada extra (256×256)", "Equipamento", 1, "depois", "Procure 'placa PEI Bambu Lab A1' (não a da A1 Mini)", "", 0, "https://www.buscape.com.br/search?q=placa%20pei%20bambu%20lab%20a1%20256"],
  ["Secador de filamento SUNLU S1 Plus", "Equipamento", 1, "depois", "Necessário quando começar com PETG/TPU", "Buscapé", 373.07, "https://www.buscape.com.br/search?q=sunlu%20filadryer"],
  ["Alicate de corte rente 5\"", "Ferramenta", 1, "essencial", "Tirar suportes e rebarbas", "Amazon", 23.41, "https://www.buscape.com.br/search?q=alicate%20de%20corte%20rente%205"],
  ["Álcool isopropílico 1 L", "Ferramenta", 1, "essencial", "Limpar a mesa antes de imprimir", "Buscapé", 39.94, "https://www.buscape.com.br/search?q=alcool%20isopropilico%201%20litro"],
  ["Caixas de papelão 17×14×5 cm", "Embalagem", 25, "essencial", "Kit com 25. Em lojas de embalagem da sua cidade costuma sair mais barato", "Buscapé", 5.42, "https://www.buscape.com.br/search?q=caixa%20papelao%20envio%2017x14x5"],
  ["Saquinhos plásticos 10×15 (pacote 100)", "Embalagem", 1, "essencial", "", "Buscapé", 15.2, "https://www.buscape.com.br/search?q=saco%20plastico%2010x15%20100%20unidades"],
  ["Plástico bolha 50 cm × 20 m", "Embalagem", 1, "importante", "", "Buscapé", 28.41, "https://www.buscape.com.br/search?q=plastico%20bolha%20rolo%2050cm"],
  ["Fita adesiva transparente 48 mm × 100 m", "Embalagem", 2, "essencial", "", "Buscapé", 14.25, "https://www.buscape.com.br/search?q=fita%20adesiva%20transparente%2048mm%20100m"],
  ["Adesivos com logo / cartão de agradecimento", "Embalagem", 100, "depois", "Ajuda nas avaliações e na recompra", "", 0, ""]
];
const SUGESTAO_ANTIGA=["Impressora Bambu Lab A1 Combo", "Placa PEI texturizada extra", "Bico 0.4 mm de reserva (hotend)", "Secador de filamento", "Impressora térmica de etiquetas", "Rolo de etiquetas térmicas 100×150 mm", "PLA Básico preto 1 kg", "PLA Básico branco 1 kg", "PLA Matte (cor da moda) 1 kg", "PLA colorido (vermelho/azul/amarelo) 1 kg", "PETG 1 kg", "Caixas de papelão pequenas", "Caixas de papelão médias", "Saquinhos plásticos / zip", "Plástico bolha ou papel de seda", "Fita adesiva para caixas", "Adesivos com logo / cartão de agradecimento", "Kit de ferramentas (espátula, alicate de corte, estilete, lixas)", "Álcool isopropílico (limpar a mesa)", "Sílica gel e potes herméticos"];
let compras=[], cmpFiltro="todos", cmpForm=null;
async function carregaCompras(){ try{ compras=await api("GET","/api/compras"); renderCompras() }catch(e){ if(e.status!==401) toast(e.message) } }
const melhorCot=c=>{const v=(c.cotacoes||[]).filter(x=>num(x.preco)>0);return v.length?v.reduce((a,b)=>num(b.preco)<num(a.preco)?b:a):null};
const totalItem=c=>c.status==="comprado"?num(c.valorPago):(melhorCot(c)?num(melhorCot(c).preco)*num(c.quantidade):0);
function renderCompras(){
  let previsto=0,comprado=0,falta=0,semCot=0,essPend=0;
  for(const c of compras){const t=totalItem(c);previsto+=t;if(c.status==="comprado")comprado+=t;else{falta+=t;if(!melhorCot(c))semCot++;if(c.prioridade==="essencial")essPend++}}
  const pend=compras.filter(c=>c.status!=="comprado").length;
  $("#cmpTiles").innerHTML=`
    <div class="tile main"><span class="tl">Investimento total</span><span class="tv num">${brl(previsto)}</span><span class="ts">${pl(compras.length,"item","itens")} na lista</span></div>
    <div class="tile"><span class="tl">Já comprado</span><span class="tv num">${brl(comprado)}</span><span class="ts">${pl(compras.length-pend,"item comprado","itens comprados")}</span></div>
    <div class="tile"><span class="tl">Falta comprar</span><span class="tv num">${brl(falta)}</span><span class="ts">${pl(pend,"item","itens")}${semCot?` · ${semCot} sem preço`:""}</span></div>
    <div class="tile"><span class="tl">Essenciais pendentes</span><span class="tv num ${essPend?"neg":""}">${essPend}</span><span class="ts">${essPend?"compre estes primeiro":"tudo essencial comprado"}</span></div>`;
  const chips=[["todos","Todos"],["pendentes","Falta comprar"],["comprado","Comprados"],...CMP_CATS.map(k=>[k,CMP_CAT_NOME[k]])];
  $("#cmpChips").innerHTML=chips.map(([k,n])=>`<button class="chip${cmpFiltro===k?" on":""}" data-cf="${k}">${n}</button>`).join("");
  const lst=compras.filter(c=>cmpFiltro==="todos"||(cmpFiltro==="pendentes"&&c.status!=="comprado")||c.status===cmpFiltro||c.categoria===cmpFiltro);
  if(!compras.length){ $("#cmpLista").innerHTML=`<div class="card empty"><h2>Sua lista de compras está vazia</h2><p>Comece com a lista da primeira compra: impressora A1 Combo, impressora térmica, filamentos, caixas, embalagens e ferramentas, já com preço de referência.</p><button class="btn primary edit-only" data-cmpa="sugestao">Ver lista da primeira compra</button></div>`; return }
  if(!lst.length){ $("#cmpLista").innerHTML=`<div class="card empty"><h2>Nada neste filtro</h2></div>`; return }
  const ordemPri={essencial:0,importante:1,depois:2};
  $("#cmpLista").innerHTML=`<div class="stack" style="gap:26px">`+CMP_CATS.map(cat=>{
    const its=lst.filter(c=>c.categoria===cat).sort((a,b)=>(a.status==="comprado")-(b.status==="comprado")||ordemPri[a.prioridade]-ordemPri[b.prioridade]); if(!its.length) return "";
    const sub=its.reduce((s,c)=>s+totalItem(c),0);
    return `<div class="stack" style="gap:8px"><div class="row spread"><h3>${CMP_CAT_NOME[cat]}</h3><span class="num">${brl(sub)}</span></div>
    <div class="tablewrap"><table class="cmpt"><colgroup><col><col style="width:50px"><col style="width:190px"><col style="width:120px"><col style="width:112px"><col style="width:104px"><col style="width:180px"></colgroup><thead><tr><th>Item</th><th class="n">Qtd</th><th>Melhor preço</th><th class="n">Total</th><th>Prioridade</th><th>Situação</th><th></th></tr></thead><tbody>
    ${its.map(c=>{const m=melhorCot(c);const pr=CMP_PRI[c.prioridade]||CMP_PRI.importante;const st=CMP_ST[c.status]||CMP_ST.planejado;const nc=(c.cotacoes||[]).filter(x=>num(x.preco)>0).length;
      return `<tr data-cid="${esc(c.id)}" class="${c.status==="comprado"?"feito":""}"><td><div class="pname">${esc(c.nome)}</div>${c.obs?`<div class="pcat">${esc(c.obs)}</div>`:""}</td>
      <td class="n num">${num(c.quantidade).toLocaleString("pt-BR")}</td>
      <td>${c.status==="comprado"?`<span class="pcat">pago em ${dataBRc(c.dataCompra)}</span>`:m?`<span class="num">${brl(num(m.preco))}</span> <span class="pcat">${m.link?`<a href="${esc(m.link)}" target="_blank" rel="noopener">${esc(m.loja||"ver loja")} ↗</a>`:esc(m.loja||"")}${nc>1?` · ${nc} cotações`:""}</span>`:`<span class="pcat">sem cotação</span>`}</td>
      <td class="n num">${totalItem(c)?brl(totalItem(c)):"—"}</td>
      <td><span class="pill ${pr[1]}">${pr[0]}</span></td><td><span class="pill ${st[1]}">${st[0]}</span></td>
      <td class="pact edit-only">${c.status==="comprado"?'<button class="btn sm ghost" data-cmpa="desfazer">Desfazer</button>':'<button class="btn sm primary" data-cmpa="comprar">Comprei</button>'} <button class="btn sm ghost" data-cmpa="editar">${c.status==="comprado"?"Ver":"Cotar / editar"}</button></td></tr>`}).join("")}
    </tbody></table></div></div>`}).join("")+`</div>`;
}
$("#cmpChips").addEventListener("click",e=>{const b=e.target.closest("[data-cf]");if(!b)return;cmpFiltro=b.dataset.cf;renderCompras()});
function planoSugestao(){
  const trocar=compras.filter(c=>SUGESTAO_ANTIGA.includes(c.nome)&&c.status!=="comprado"&&!melhorCot(c));
  const nomes=new Set(compras.filter(c=>!trocar.includes(c)).map(c=>c.nome.toLowerCase()));
  const novos=SUGESTAO.filter(s=>!nomes.has(s[0].toLowerCase()));
  return {novos,trocar};
}
async function usarSugestao(){
  const {novos,trocar}=planoSugestao();
  if(!novos.length){toast("A lista da primeira compra já está toda aqui.");return}
  try{
    for(const c of trocar) await api("DELETE","/api/compras/"+encodeURIComponent(c.id));
    const r=await api("POST","/api/compras",{itens:novos.map(([nome,categoria,quantidade,prioridade,obs,loja,preco,link])=>({nome,categoria,quantidade,prioridade,obs,cotacoes:preco>0?[{loja,preco,link}]:(link?[{loja:"",preco:"",link}]:[])}))});
    compras=compras.filter(c=>!trocar.includes(c)).concat(r);
    await carregaCompras(); $("#cmpSugBox").hidden=true;
    toast(`Lista da primeira compra adicionada (${r.length} itens com preço de referência).`);
  }catch(e){ toast(e.message) }
}
$("#cmpSugestao").addEventListener("click",()=>{
  const {novos,trocar}=planoSugestao(), box=$("#cmpSugBox");
  const tot=novos.reduce((s,x)=>s+x[2]*x[6],0), ess=novos.filter(x=>x[3]==="essencial").reduce((s,x)=>s+x[2]*x[6],0);
  box.hidden=false;
  box.innerHTML=novos.length?`<div class="row spread"><h2>Lista da primeira compra</h2><button class="btn ghost" data-sg="fechar">Fechar</button></div>
    <p class="note" style="margin:0">Vou adicionar <strong>${pl(novos.length,"item","itens")}</strong> com preço de referência pesquisado no Buscapé em 13/10/2026: total <strong>${brl(tot)}</strong>, sendo <strong>${brl(ess)}</strong> só com o essencial.${trocar.length?` Também vou tirar ${pl(trocar.length,"item antigo","itens antigos")} da lista sugerida anterior que ainda estavam sem preço.`:""} Os preços mudam todo dia: use como ponto de partida e atualize as cotações.</p>
    <div class="row"><button class="btn primary" data-sg="ok">Adicionar à lista</button></div>`:`<div class="row spread"><span class="note">A lista da primeira compra já está toda aqui.</span><button class="btn ghost" data-sg="fechar">Fechar</button></div>`;
});
$("#cmpSugBox").addEventListener("click",e=>{const b=e.target.closest("[data-sg]");if(!b)return;if(b.dataset.sg==="ok")usarSugestao();else $("#cmpSugBox").hidden=true});
$("#cmpNovo").addEventListener("click",()=>abreCompra(null));
function abreCompra(c){
  cmpForm={id:c?.id||null,d:c?clone(c):{nome:"",categoria:"Equipamento",quantidade:1,prioridade:"importante",cotacoes:[],obs:""}};
  if(!cmpForm.d.cotacoes.length) cmpForm.d.cotacoes.push({loja:"",preco:"",link:""});
  const d=cmpForm.d, box=$("#cmpForm"); box.hidden=false;
  box.innerHTML=`<form class="stack" id="cf" autocomplete="off">
    <div class="row spread"><h2>${c?"Editar item":"Novo item da lista"}</h2><button type="button" class="btn ghost" data-cfa="fechar">Fechar</button></div>
    <div class="fields">
      <label class="f wide2">Item<input id="cf-nome" required maxlength="150" value="${esc(d.nome)}" placeholder="Ex.: Impressora térmica de etiquetas"></label>
      <label class="f">Categoria<select id="cf-cat">${CMP_CATS.map(k=>`<option value="${k}"${k===d.categoria?" selected":""}>${CMP_CAT_NOME[k]}</option>`).join("")}</select></label>
      <label class="f">Quantidade<input id="cf-qtd" type="number" min="1" step="1" value="${esc(d.quantidade)}"></label>
      <label class="f">Prioridade<select id="cf-pri">${Object.entries(CMP_PRI).map(([k,v])=>`<option value="${k}"${k===d.prioridade?" selected":""}>${v[0]}</option>`).join("")}</select></label>
      <label class="f wide">Observação<input id="cf-obs" maxlength="500" value="${esc(d.obs)}" placeholder="Modelo, tamanho, cor…"></label>
    </div>
    <div class="stack" style="gap:8px"><div class="row spread"><h3>Cotações (preço por unidade)</h3><button type="button" class="btn ghost" data-cfa="addCot">+ Cotação</button></div>
      <div id="cfCots" class="stack" style="gap:8px"></div></div>
    <div class="vresumo" id="cfResumo"></div>
    <div class="row"><button class="btn primary" type="submit">Salvar</button><span class="note" id="cfMsg"></span>${c?'<span style="flex:1"></span><button type="button" class="btn ghost" data-cfa="del">Excluir item</button>':""}</div>
  </form>`;
  renderCots(); resumoCompra();
  box.scrollIntoView({behavior:"smooth",block:"start"}); $("#cf-nome").focus();
}
function renderCots(){
  $("#cfCots").innerHTML=cmpForm.d.cotacoes.map((q,i)=>`<div class="cot" data-qi="${i}">
    <label class="f">Loja<input data-q="loja" maxlength="80" value="${esc(q.loja)}" placeholder="Ex.: Mercado Livre"></label>
    <label class="f">Preço un.<div class="unit pre"><span>R$</span><input data-q="preco" type="number" min="0" step="0.01" value="${esc(q.preco)}"></div></label>
    <label class="f">Link<input data-q="link" type="url" inputmode="url" value="${esc(q.link)}" placeholder="https://…"></label>
    <button type="button" class="btn ghost" data-cfa="rmCot" aria-label="Remover cotação" ${cmpForm.d.cotacoes.length<2?"disabled":""}>✕</button></div>`).join("");
}
function leCompra(){
  const d=cmpForm.d; d.nome=$("#cf-nome").value.trim(); d.categoria=$("#cf-cat").value; d.quantidade=Math.max(1,num($("#cf-qtd").value)||1);
  d.prioridade=$("#cf-pri").value; d.obs=$("#cf-obs").value.trim();
  document.querySelectorAll("#cfCots .cot").forEach((el,i)=>{d.cotacoes[i]={loja:el.querySelector('[data-q="loja"]').value.trim(),preco:el.querySelector('[data-q="preco"]').value===""?"":num(el.querySelector('[data-q="preco"]').value),link:el.querySelector('[data-q="link"]').value.trim()}});
}
function resumoCompra(){
  leCompra(); const d=cmpForm.d, m=melhorCot(d), v=(d.cotacoes||[]).filter(x=>num(x.preco)>0), pior=v.length?Math.max(...v.map(x=>num(x.preco))):0;
  $("#cfResumo").innerHTML=m?`<span>Melhor preço <b class="num">${brl(num(m.preco))}</b>${m.loja?` na ${esc(m.loja)}`:""}</span><span>Total <b class="num">${brl(num(m.preco)*d.quantidade)}</b></span>${v.length>1?`<span>Economia vs. mais cara <b class="num pos">${brl((pior-num(m.preco))*d.quantidade)}</b></span>`:""}`:`<span class="pcat">Coloque o preço de pelo menos uma loja para somar no orçamento.</span>`;
}
$("#cmpForm").addEventListener("input",()=>{ if(cmpForm) resumoCompra() });
$("#cmpForm").addEventListener("click",async e=>{
  const b=e.target.closest("[data-cfa]"); if(!b||!cmpForm) return; const a=b.dataset.cfa;
  if(a==="fechar"){cmpForm=null;$("#cmpForm").hidden=true;return}
  if(a==="addCot"){leCompra();if(cmpForm.d.cotacoes.length>=10)return;cmpForm.d.cotacoes.push({loja:"",preco:"",link:""});renderCots();resumoCompra()}
  if(a==="rmCot"){leCompra();cmpForm.d.cotacoes.splice(+b.closest("[data-qi]").dataset.qi,1);renderCots();resumoCompra()}
  if(a==="del"){b.outerHTML=`<span class="confirm">Excluir este item? <button type="button" class="btn danger" data-cfa="delok">Excluir</button></span>`}
  if(a==="delok"){try{await api("DELETE","/api/compras/"+encodeURIComponent(cmpForm.id));compras=compras.filter(x=>x.id!==cmpForm.id);cmpForm=null;$("#cmpForm").hidden=true;renderCompras();toast("Item excluído")}catch(err){toast(err.message)}}
});
$("#cmpForm").addEventListener("submit",async e=>{
  e.preventDefault(); leCompra(); const d=cmpForm.d;
  const body={...d,status:melhorCot(d)?"cotado":"planejado"};
  try{
    if(cmpForm.id){const r=await api("PUT","/api/compras/"+encodeURIComponent(cmpForm.id),body);compras[compras.findIndex(x=>x.id===r.id)]=r}
    else{const r=await api("POST","/api/compras",body);compras=compras.concat(r)}
    toast("Item salvo"); cmpForm=null; $("#cmpForm").hidden=true; renderCompras();
  }catch(err){ $("#cfMsg").textContent=err.message }
});
$("#cmpLista").addEventListener("click",async e=>{
  const b=e.target.closest("[data-cmpa]"); if(!b) return;
  if(b.dataset.cmpa==="sugestao") return $("#cmpSugestao").click();
  const tr=b.closest("[data-cid]"), c=compras.find(x=>x.id===tr?.dataset.cid); if(!c) return;
  const a=b.dataset.cmpa;
  if(a==="editar") return abreCompra(c);
  if(a==="comprar"){const m=melhorCot(c);const cell=b.closest("td");
    cell.innerHTML=`<div class="buyrow"><div class="unit pre"><span>R$</span><input type="number" min="0" step="0.01" class="bv" value="${m?(num(m.preco)*num(c.quantidade)).toFixed(2):""}" placeholder="total pago" aria-label="Valor pago"></div>
      <input type="date" class="bd" value="${hojeISO()}" aria-label="Data da compra"><label class="chk"><input type="checkbox" class="bl" checked> Lançar no Financeiro</label>
      <select class="bp" aria-label="Forma de pagamento"><option value="1">À vista</option><option value="n">Parcelado</option></select>
      <span class="bparc" hidden><input type="number" class="bn" min="2" max="60" step="1" value="10" style="width:70px" aria-label="Número de parcelas"> parcelas · 1º vencimento <input type="date" class="bvenc" value="${addDias(hojeISO(),30)}" aria-label="Primeiro vencimento"></span>
      <button class="btn sm primary" data-cmpa="comprarok">Confirmar</button><button class="btn sm ghost" data-cmpa="cancel">Cancelar</button></div>`;
    cell.querySelector(".bv").focus();
    cell.querySelector(".bp").addEventListener("change",e=>{cell.querySelector(".bparc").hidden=e.target.value!=="n"});
    return}
  if(a==="cancel") return renderCompras();
  try{
    let r;
    if(a==="comprarok"){const cell=b.closest("td");const parc=cell.querySelector(".bp").value==="n"?Math.round(num(cell.querySelector(".bn").value)):1;
      r=await api("POST","/api/compras/"+encodeURIComponent(c.id)+"/comprar",{valor:num(cell.querySelector(".bv").value),data:cell.querySelector(".bd").value,lancarDespesa:cell.querySelector(".bl").checked,parcelas:parc,vencimento:cell.querySelector(".bvenc").value});
      toast(!cell.querySelector(".bl").checked?"Marcado como comprado":parc>1?`Comprado: ${parc} parcelas lançadas em Contas a pagar`:"Comprado e lançado no Financeiro")}
    if(a==="desfazer"){r=await api("POST","/api/compras/"+encodeURIComponent(c.id)+"/desfazer");toast("Voltou para a lista. Se lançou no Financeiro, exclua a despesa por lá.")}
    if(r){compras[compras.findIndex(x=>x.id===r.id)]=r;renderCompras()}
  }catch(err){ toast(err.message) }
});
$("#cmpCopiar").addEventListener("click",async()=>{
  const pend=compras.filter(c=>c.status!=="comprado");
  const txt="Lista de compras"+(cfg.loja.nome?" – "+cfg.loja.nome:"")+"\n\n"+CMP_CATS.map(cat=>{const its=pend.filter(c=>c.categoria===cat);if(!its.length)return "";
    return `*${CMP_CAT_NOME[cat]}*\n`+its.map(c=>{const m=melhorCot(c);return `• ${num(c.quantidade)}× ${c.nome}${m?` — ${brl(num(m.preco)*num(c.quantidade))}${m.loja?" ("+m.loja+")":""}`:""}`}).join("\n")}).filter(Boolean).join("\n\n")
    +`\n\nTotal previsto: ${brl(pend.reduce((s,c)=>s+totalItem(c),0))}`;
  try{await navigator.clipboard.writeText(txt);toast("Lista copiada. Cole no WhatsApp ou nas notas.")}catch(e){toast("Não deu para copiar neste navegador.")}
});

/* ---------- financeiro ---------- */
const hojeISO=()=>{const d=new Date();return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10)};
let finMes=hojeISO().slice(0,7), fin=null, finForm=null;
const MESES=["janeiro","fevereiro","março","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"];
const nomeMes=(k,curto)=>{const [a,m]=k.split("-").map(Number);return curto?MESES[m-1].slice(0,3):`${MESES[m-1]} de ${a}`};
const cap=s=>s.charAt(0).toUpperCase()+s.slice(1);
const pl=(n,s,p)=>`${n.toLocaleString("pt-BR")} ${n===1?s:p}`;
const addMes=(k,d)=>{const [a,m]=k.split("-").map(Number);const x=new Date(Date.UTC(a,m-1+d,1));return x.toISOString().slice(0,7)};
const dataBRc=s=>s?s.split("-").reverse().join("/"):"";
/* texto e cor do vencimento de uma conta pendente */
function vence(iso){ const d=diasAte(iso);
  return d<0?{t:`vencida há ${-d} ${d===-1?"dia":"dias"}`,c:"bad"}:d===0?{t:"vence hoje",c:"warn"}:d===1?{t:"vence amanhã",c:"warn"}:d<=7?{t:`vence em ${d} dias`,c:"warn"}:{t:`vence ${ddmm(iso)}`,c:""} }
const CAT_SAIDA=["Filamento","Energia","Embalagem","Peças e manutenção","Frete e correios","Marketing e anúncios","Taxas e impostos","Equipamentos","Outros"];
const CAT_ENTRADA=["Venda avulsa","Sinal de pedido","Aporte","Reembolso","Outros"];
/* caixa = o que entra agora; a parte paga antes como sinal já entrou como receita "Sinal de pedido" */
const vendaTot=v=>{const bruto=v.quantidade*v.preco_unit, liq=bruto-v.taxas-v.frete, custo=v.quantidade*v.custo_unit;return {bruto,liq,custo,lucro:liq-custo,caixa:liq-num(v.adiantado)}};

async function carregaFin(){
  try{ fin=await api("GET","/api/financeiro?mes="+finMes); renderFin() }catch(e){ if(e.status!==401) toast(e.message) }
}
function renderFin(){
  $("#finMes").textContent=cap(nomeMes(finMes));
  $("#finCsv").href="/api/financeiro/csv?mes="+finMes;
  $("#finPdf").href="/imprimir/mes/"+finMes;
  if(!fin) return;
  const vs=fin.vendas, ls=fin.lancamentos;
  let entradas=0,saidas=0,lucro=0,pecas=0,receber=0,pagar=0,bruto=0;
  for(const v of vs){const t=vendaTot(v); if(v.status==="pago"){entradas+=t.caixa;lucro+=t.lucro;pecas+=v.quantidade;bruto+=t.bruto} else receber+=t.caixa}
  for(const l of ls){ if(l.status==="pago"){ if(l.tipo==="entrada") entradas+=l.valor; else saidas+=l.valor } else { if(l.tipo==="entrada") receber+=l.valor; else pagar+=l.valor } }
  const saldo=entradas-saidas, acumulado=fin.saldoAnterior+saldo;
  // cartão grande do saldo (com entradas × saídas) + três números menores; entram com uma leve subida e os valores contam até o total
  const tot=entradas+saidas, pIn=tot>0?entradas/tot*100:50;
  const v=(x,cls)=>`<span class="tv num ${cls||""}" data-v="${x}">${brl(x)}</span>`;
  $("#finTiles").innerHTML=`
    <div class="kpi kpi-saldo" style="--i:0"><span class="tl">Saldo do mês</span>${v(saldo,saldo<0?"neg":"")}<span class="ts">Acumulado até aqui: ${brl(acumulado)}</span>
      <div class="kpi-split" title="Entradas ${brl(entradas)} · Saídas ${brl(saidas)}"><i class="in" style="width:${pIn}%"></i><i class="out" style="width:${100-pIn}%"></i></div>
      <div class="kpi-io"><div><span class="tl"><i class="sw in"></i>Entradas</span><b class="num" data-v="${entradas}">${brl(entradas)}</b><small>${pl(vs.filter(x=>x.status==="pago").length,"venda","vendas")} · ${pl(pecas,"peça","peças")}</small></div>
        <div><span class="tl"><i class="sw out"></i>Saídas</span><b class="num" data-v="${saidas}">${brl(saidas)}</b><small>${pl(ls.filter(l=>l.tipo==="saida"&&l.status==="pago").length,"despesa paga","despesas pagas")}</small></div></div></div>
    <div class="kpi" style="--i:1"><span class="tl">Lucro das vendas</span>${v(lucro)}<span class="ts">${bruto>0?pct(lucro/bruto)+" do faturado":"sem vendas pagas"}</span></div>
    <div class="kpi" style="--i:2"><span class="tl">A receber</span>${v(receber)}<span class="ts">vendas e receitas pendentes</span></div>
    <div class="kpi" style="--i:3"><span class="tl">A pagar</span>${v(pagar,pagar>0?"warnv":"")}<span class="ts">despesas pendentes</span></div>`;
  const anima=renderFin._mes!==finMes; renderFin._mes=finMes;
  $("#finTiles").classList.toggle("anima",anima);
  if(anima) contaNumeros($("#finTiles"));
  renderFinChart();
  // categorias de despesa
  const cats={}; for(const l of ls) if(l.tipo==="saida") cats[l.categoria]=(cats[l.categoria]||0)+l.valor;
  const ce=Object.entries(cats).sort((a,b)=>b[1]-a[1]); const cmax=Math.max(1,...ce.map(x=>x[1]));
  $("#finCats").innerHTML=ce.length?ce.map(([c,v])=>`<div class="hb" title="${esc(c)}: ${brl(v)}"><span class="hbl">${esc(c)}</span><span class="hbt"><i style="width:${v/cmax*100}%"></i></span><span class="hbv num">${brl(v)}</span></div>`).join(""):`<p class="note">Nenhuma despesa neste mês.</p>`;
  // mais vendidos
  const top={}; for(const v of vs){const k=v.descricao;top[k]=top[k]||{q:0,l:0};top[k].q+=v.quantidade;top[k].l+=vendaTot(v).lucro}
  const te=Object.entries(top).sort((a,b)=>b[1].q-a[1].q).slice(0,6);
  $("#finTop").innerHTML=te.length?`<table class="mini"><thead><tr><th>Produto</th><th class="n">Qtd</th><th class="n">Lucro</th></tr></thead><tbody>${te.map(([k,x])=>`<tr><td>${esc(k)}</td><td class="n">${x.q.toLocaleString("pt-BR")}</td><td class="n">${brl(x.l)}</td></tr>`).join("")}</tbody></table>`:`<p class="note">Nenhuma venda neste mês.</p>`;
  // lista
  const itens=[...vs.map(v=>({k:"venda",d:v.data,o:v})),...ls.map(l=>({k:l.tipo,d:l.data,o:l}))].sort((a,b)=>a.d<b.d?1:a.d>b.d?-1:0);
  $("#finLista").innerHTML=itens.length?`<div class="tablewrap"><table style="min-width:720px"><thead><tr><th>Data / venc.</th><th>Descrição</th><th>Categoria / canal</th><th class="n">Valor</th><th>Situação</th><th class="edit-only"></th></tr></thead><tbody>
  ${itens.map(({k,o})=>{
    let desc,cat,val,sub="";
    if(k==="venda"){const t=vendaTot(o);desc=`${esc(o.descricao)}${o.quantidade!==1?` <span class="pcat">× ${o.quantidade.toLocaleString("pt-BR")}</span>`:""}`;cat=`<span class="pill">Venda</span> ${esc(o.canal||"")}`;val=t.caixa;sub=`<div class="pcat">lucro ${brl(t.lucro)}${o.cliente?" · "+esc(o.cliente):""}${num(o.adiantado)>0?` · venda de ${brl(t.liq)}, ${brl(num(o.adiantado))} já entrou como sinal`:""}</div>`}
    else{desc=esc(o.descricao);cat=esc(o.categoria);val=k==="entrada"?o.valor:-o.valor}
    const pend=o.status==="pendente";
    const stTxt=pend?(val>=0?"A receber":"A pagar"):(val>=0?"Recebido":"Pago");
    return `<tr data-fk="${k}" data-fid="${esc(o.id)}"><td class="num">${dataBRc(o.data)}</td><td><div class="pname">${desc}</div>${sub}</td><td>${cat}</td>
      <td class="n ${val<0?"neg":"pos"}">${val<0?"− ":"+ "}${brl(Math.abs(val))}</td>
      <td><span class="pill ${pend?(vence(o.data).c==="bad"?"bad":""):"good"}">${stTxt}</span>${pend?`<div class="pcat ${vence(o.data).c==="bad"?"neg":""}">${vence(o.data).t}</div>`:""}</td>
      <td class="edit-only fact" style="white-space:nowrap;text-align:right">${pend?'<button class="btn ghost" data-fa="quitar">Quitar</button>':""}<button class="btn ghost" data-fa="edit">Editar</button><button class="btn ghost" data-fa="del">Excluir</button></td></tr>`}).join("")}
  </tbody></table></div>`:`<div class="card empty"><h2>Nada lançado em ${nomeMes(finMes)}</h2><p>Registre uma venda, uma despesa (filamento, luz, embalagem) ou uma receita para acompanhar o mês.</p></div>`;
}
// valores que contam do zero até o total quando o mês abre (desligado para quem prefere menos movimento)
function contaNumeros(box){
  if(matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const els=[...box.querySelectorAll("[data-v]")], t0=performance.now(), dur=700, ease=t=>1-Math.pow(1-t,3);
  const passo=t=>{ const k=Math.min(1,(t-t0)/dur); for(const el of els) el.textContent=brl(Number(el.dataset.v)*ease(k)); if(k<1) requestAnimationFrame(passo) };
  requestAnimationFrame(passo);
}
/* gráfico espelhado: entradas sobem, saídas descem a partir da linha do zero; a linha mostra o saldo de cada mês */
function renderFinChart(){
  const s=fin.serie, W=Math.max(320,Math.round($("#finChartWrap").clientWidth||720)), H=W<560?240:300, pl=56, pr=8, pt=14, pb=28;
  const anima=renderFinChart._mes!==finMes; renderFinChart._mes=finMes;
  const maxV=Math.max(1,...s.flatMap(x=>[x.entradas,x.saidas]));
  const nice=v=>{const p=Math.pow(10,Math.floor(Math.log10(v)));const m=v/p;return (m<=1?1:m<=2?2:m<=5?5:10)*p};
  const topo=nice(maxV), gw=(W-pl-pr)/s.length, bw=Math.min(22,gw-14), meio=pt+(H-pt-pb)/2, esc2=(H-pt-pb)/2/topo;
  const y=val=>meio-val*esc2;
  const rot=val=>{const a=Math.abs(val);return (val<0?"−":"")+(a>=1000?(a/1000).toLocaleString("pt-BR")+" mil":a.toLocaleString("pt-BR"))};
  let g="";
  for(const val of [topo,topo/2,0,-topo/2,-topo]) g+=`<line x1="${pl}" x2="${W-pr}" y1="${y(val)}" y2="${y(val)}" class="grid"/><text x="${pl-6}" y="${y(val)+4}" class="ax" text-anchor="end">${rot(val)}</text>`;
  const r=Math.min(4,bw/2);
  const barra=(x,val,cls,i)=>{ const h=Math.abs(val)*esc2; if(h<0.5) return ""; const rr=Math.min(r,h); const d=val>0
      ?`M${x},${meio} V${meio-h+rr} Q${x},${meio-h} ${x+rr},${meio-h} H${x+bw-rr} Q${x+bw},${meio-h} ${x+bw},${meio-h+rr} V${meio} Z`
      :`M${x},${meio} V${meio+h-rr} Q${x},${meio+h} ${x+rr},${meio+h} H${x+bw-rr} Q${x+bw},${meio+h} ${x+bw},${meio+h-rr} V${meio} Z`;
    return `<path class="${cls}" d="${d}" style="--i:${i}"/>` };
  const pts=[];
  s.forEach((m,i)=>{const cx=pl+gw*i+gw/2;const cur=m.mes===finMes; const sal=Math.max(-topo,Math.min(topo,m.entradas-m.saidas)); pts.push([cx,y(sal)]);
    g+=`<g class="col${cur?" cur":""}" data-i="${i}"><rect x="${pl+gw*i}" y="${pt}" width="${gw}" height="${H-pt-pb}" class="hit"/>${barra(cx-bw/2,m.entradas,"b-in up",i)}${barra(cx-bw/2,-m.saidas,"b-out dn",i)}${(W>=560||i%2===1)?`<text x="${cx}" y="${H-8}" class="ax${cur?" axc":""}" text-anchor="middle">${nomeMes(m.mes,true)}</text>`:""}</g>`});
  g+=`<line x1="${pl}" x2="${W-pr}" y1="${meio}" y2="${meio}" class="base"/>`;
  g+=`<polyline class="saldo" points="${pts.map(p=>p.map(n=>n.toFixed(1)).join(",")).join(" ")}" pathLength="1"/>${pts.map(([px,py],i)=>`<circle class="saldo-p${s[i].mes===finMes?" cur":""}" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${s[i].mes===finMes?4:2.5}"/>`).join("")}`;
  $("#finChart").classList.toggle("anima",anima);
  $("#finChart").innerHTML=`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Entradas, saídas e saldo dos últimos 12 meses">${g}</svg>`;
  $("#finTable").innerHTML=`<table class="mini"><thead><tr><th>Mês</th><th class="n">Entradas</th><th class="n">Saídas</th><th class="n">Saldo</th><th class="n">Lucro vendas</th></tr></thead><tbody>${s.slice().reverse().map(m=>`<tr><td>${nomeMes(m.mes)}</td><td class="n">${brl(m.entradas)}</td><td class="n">${brl(m.saidas)}</td><td class="n">${brl(m.entradas-m.saidas)}</td><td class="n">${brl(m.lucroVendas)}</td></tr>`).join("")}</tbody></table>`;
}
const tip=$("#finTip");
$("#finChart").addEventListener("pointermove",e=>{
  const c=e.target.closest(".col"); if(!c||!fin){tip.hidden=true;return}
  const m=fin.serie[+c.dataset.i]; const box=$("#finChartWrap").getBoundingClientRect();
  tip.innerHTML=`<b>${cap(nomeMes(m.mes))}</b><span><i class="sw in"></i>Entradas <b class="num">${brl(m.entradas)}</b></span><span><i class="sw out"></i>Saídas <b class="num">${brl(m.saidas)}</b></span><span>Saldo <b class="num">${brl(m.entradas-m.saidas)}</b></span>`;
  tip.hidden=false; const x=Math.min(e.clientX-box.left+12, box.width-190); tip.style.left=Math.max(0,x)+"px"; tip.style.top=(e.clientY-box.top-10)+"px";
});
let rzT;window.addEventListener("resize",()=>{clearTimeout(rzT);rzT=setTimeout(()=>{if(fin&&tab==="financeiro")renderFinChart()},150)});
$("#finChart").addEventListener("pointerleave",()=>tip.hidden=true);
$("#finChart").addEventListener("click",e=>{const c=e.target.closest(".col");if(!c)return;finMes=fin.serie[+c.dataset.i].mes;carregaFin()});
$("#finPrev").addEventListener("click",()=>{finMes=addMes(finMes,-1);fin=null;renderFin();carregaFin()});
$("#finNext").addEventListener("click",()=>{finMes=addMes(finMes,1);fin=null;renderFin();carregaFin()});
$("#finHoje").addEventListener("click",()=>{finMes=hojeISO().slice(0,7);carregaFin()});
$("#finTabela").addEventListener("click",()=>{const t=$("#finTable");t.hidden=!t.hidden;$("#finTabela").textContent=t.hidden?"Ver como tabela":"Esconder tabela"});
document.querySelectorAll("[data-novo]").forEach(b=>b.addEventListener("click",()=>abreForm(b.dataset.novo)));

/* formulário de venda / lançamento */
function opcoesCanal(sel){return cfg.canais.map(c=>`<option value="${esc(c.nome)}"${c.nome===sel?" selected":""}>${esc(c.nome)}</option>`).join("")}
function abreForm(tipo,o){
  o=o||{}; finForm={tipo,id:o.id||null,taxaManual:!!o.id,custoManual:!!o.id,precoManual:!!o.id};
  const box=$("#finForm"); box.hidden=false;
  const data=o.data||(finMes===hojeISO().slice(0,7)?hojeISO():finMes+"-01");
  const st=o.status||"pago";
  if(tipo==="venda"){
    const prodOpts=`<option value="">Outro (digitar)</option>`+produtos.slice().sort((a,b)=>a.nome.localeCompare(b.nome)).map(p=>`<option value="${esc(p.id)}"${p.id===o.produto_id?" selected":""}>${esc(p.nome)}</option>`).join("");
    box.innerHTML=`<form class="stack" id="ffVenda" autocomplete="off">
      <div class="row spread"><h2>${o.id?"Editar venda":"Registrar venda"}</h2><button type="button" class="btn ghost" data-ff="fechar">Fechar</button></div>
      <div class="fields">
        <label class="f">Data<input type="date" id="fv-data" required value="${esc(data)}"></label>
        <label class="f">Produto<select id="fv-prod">${prodOpts}</select><span class="chk" id="fv-baixaBox" hidden><input type="checkbox" id="fv-baixa"> Saiu da pronta entrega</span></label>
        <label class="f">Descrição<input id="fv-desc" required maxlength="150" value="${esc(o.descricao||"")}"></label>
        <label class="f">Quantidade<input id="fv-qtd" type="number" min="1" step="1" value="${esc(o.quantidade||1)}"></label>
        <label class="f">Canal<select id="fv-canal">${opcoesCanal(o.canal||cfg.canais[0]?.nome)}</select></label>
        <label class="f">Preço por unidade<div class="unit pre"><span>R$</span><input id="fv-preco" type="number" min="0" step="0.01" value="${esc(o.preco_unit??"")}"></div></label>
        <label class="f">Taxas da plataforma<span class="hint">Calculada pelo canal; pode ajustar</span><div class="unit pre"><span>R$</span><input id="fv-taxas" type="number" min="0" step="0.01" value="${esc(o.taxas??0)}"></div></label>
        <label class="f">Frete pago por você<div class="unit pre"><span>R$</span><input id="fv-frete" type="number" min="0" step="0.01" value="${esc(o.frete??0)}"></div></label>
        <label class="f">Custo por unidade<span class="hint">Vem do cadastro do produto</span><div class="unit pre"><span>R$</span><input id="fv-custo" type="number" min="0" step="0.01" value="${esc(o.custo_unit??0)}"></div></label>
        <label class="f">Cliente<span class="hint">Opcional</span><input id="fv-cliente" maxlength="120" value="${esc(o.cliente||"")}"></label>
        <label class="f">Situação<select id="fv-status"><option value="pago"${st==="pago"?" selected":""}>Recebido</option><option value="pendente"${st==="pendente"?" selected":""}>A receber</option></select></label>
        <label class="f">Observação<input id="fv-obs" maxlength="500" value="${esc(o.obs||"")}"></label>
      </div>
      <div class="vresumo" id="fvResumo"></div>
      <div class="row"><button class="btn primary" type="submit">${o.id?"Salvar alterações":"Registrar venda"}</button><span class="note" id="ffMsg"></span></div>
    </form>`;
    if(!o.id&&o.produto_id) aplicaProduto();
    atualizaVenda();
  }else{
    const cats=tipo==="saida"?CAT_SAIDA:CAT_ENTRADA, ent=tipo==="entrada";
    box.innerHTML=`<form class="stack" id="ffLanc" autocomplete="off">
      <div class="row spread"><h2>${o.id?"Editar":"Nova"} ${ent?"receita":"despesa"}</h2><button type="button" class="btn ghost" data-ff="fechar">Fechar</button></div>
      <div class="fields">
        <label class="f"><span id="fl-dlab">Data</span><input type="date" id="fl-data" required value="${esc(data)}"></label>
        <label class="f">Descrição<input id="fl-desc" required maxlength="150" placeholder="${ent?"Ex.: venda na feira":"Ex.: 2 rolos PLA preto"}" value="${esc(o.descricao||"")}"></label>
        <label class="f">Categoria<select id="fl-cat">${cats.map(c=>`<option${c===o.categoria?" selected":""}>${c}</option>`).join("")}</select></label>
        <label class="f">Valor<div class="unit pre"><span>R$</span><input id="fl-valor" type="number" min="0.01" step="0.01" required value="${esc(o.valor??"")}"></div></label>
        <label class="f" id="fl-stbox">Situação<select id="fl-status"><option value="pago"${st==="pago"?" selected":""}>${ent?"Recebido":"Pago"}</option><option value="pendente"${st==="pendente"?" selected":""}>${ent?"A receber":"A pagar"}</option></select></label>
        ${o.id?"":`<label class="f">Forma<select id="fl-forma"><option value="1">${ent?"De uma vez":"À vista"}</option><option value="n">Parcelado</option></select></label>`}
        <label class="f">Observação<input id="fl-obs" maxlength="500" value="${esc(o.obs||"")}"></label>
      </div>
      ${o.id?"":`<div class="fields" id="fl-parc" hidden>
        <label class="f">Número de parcelas<input id="fl-np" type="number" min="2" max="60" step="1" value="10"></label>
        <label class="f">O valor informado é<select id="fl-modo"><option value="parcela">O de cada parcela</option><option value="total">O total da compra</option></select></label>
        <label class="f">Parcelas já pagas<span class="hint">Ex.: 1 se a primeira já saiu da conta</span><input id="fl-pagas" type="number" min="0" step="1" value="0"></label>
      </div><div class="vresumo" id="fl-prev" hidden></div>`}
      <div class="row"><button class="btn primary" type="submit">Salvar</button><span class="note" id="ffMsg"></span></div>
    </form>`;
  }
  if(tipo!=="venda") atualizaParc();
  box.scrollIntoView({behavior:"smooth",block:"start"});
  box.querySelector("input:not([type=date]),select")?.focus();
}
function canalSel(){return cfg.canais.find(c=>c.nome===$("#fv-canal").value)||cfg.canais[0]}
function aplicaProduto(){
  const p=produtos.find(x=>x.id===$("#fv-prod").value); if(!p) return;
  const r=calc(p); $("#fv-desc").value=p.nome;
  const tem=num(p.estoque)>0&&!finForm.id; $("#fv-baixaBox").hidden=!tem; $("#fv-baixa").checked=tem;
  if(!finForm.custoManual) $("#fv-custo").value=r.custo.toFixed(2);
  if(!finForm.precoManual){const ch=r.canais.find(c=>c.nome===canalSel()?.nome);const pr=num(p.precoVenda)>0?num(p.precoVenda):ch?.sugerido;if(pr)$("#fv-preco").value=pr.toFixed(2)}
}
function atualizaVenda(){
  if(!finForm||finForm.tipo!=="venda") return;
  const q=num($("#fv-qtd").value), pr=num($("#fv-preco").value), c=canalSel();
  if(!finForm.taxaManual&&c){const lim=num(c.fixaAbaixoDe);const fixa=(lim>0&&pr>=lim)?0:num(c.tarifaFixa);$("#fv-taxas").value=(q*(pr*num(c.comissaoPct)/100+fixa)+q*pr*num(cfg.impostoPct)/100).toFixed(2)}
  const t=vendaTot({quantidade:q,preco_unit:pr,taxas:num($("#fv-taxas").value),frete:num($("#fv-frete").value),custo_unit:num($("#fv-custo").value)});
  $("#fvResumo").innerHTML=`<span>Total <b class="num">${brl(t.bruto)}</b></span><span>Você recebe <b class="num">${brl(t.liq)}</b></span><span>Lucro <b class="num ${t.lucro<0?"neg":"pos"}">${brl(t.lucro)}</b></span>`;
}
$("#finForm").addEventListener("input",e=>{
  if(!finForm) return; const id=e.target.id;
  if(id==="fv-taxas") finForm.taxaManual=true;
  if(id==="fv-custo") finForm.custoManual=true;
  if(id==="fv-preco") finForm.precoManual=true;
  if(id==="fv-prod"){finForm.custoManual=false;finForm.precoManual=false;aplicaProduto()}
  if(id==="fv-canal"&&!finForm.precoManual) aplicaProduto();
  atualizaVenda();
});
$("#finForm").addEventListener("change",e=>{ if(e.target.id==="fv-prod"||e.target.id==="fv-canal"){ if(e.target.id==="fv-prod"){finForm.custoManual=false;finForm.precoManual=false} aplicaProduto(); atualizaVenda() } });
$("#finForm").addEventListener("click",e=>{ if(e.target.closest('[data-ff="fechar"]')) fechaForm() });
/* compra parcelada: uma conta por mês, no mesmo dia (último dia em meses mais curtos) */
function somaMeses(iso,k){const [a,m,d]=iso.split("-").map(Number);const ult=new Date(Date.UTC(a,m+k,0)).getUTCDate();return new Date(Date.UTC(a,m-1+k,Math.min(d,ult))).toISOString().slice(0,10)}
function parcelasPrev(){
  const n=Math.round(num($("#fl-np").value)), v=Math.round(num($("#fl-valor").value)*100), data=$("#fl-data").value;
  if(!(n>=2&&n<=60)||!(v>0)||!data) return null;
  const total=$("#fl-modo").value==="total"?v:v*n, base=Math.floor(total/n);
  return {n,total:total/100,primeira:(base+total-base*n)/100,demais:base/100,ini:data,fim:somaMeses(data,n-1)};
}
function atualizaParc(){
  const f=$("#fl-forma"), par=!!f&&f.value==="n";
  $("#fl-dlab").textContent=par?"1º vencimento":$("#fl-status").value==="pendente"?"Vencimento":"Data";
  if(!f) return;
  $("#fl-parc").hidden=!par; $("#fl-prev").hidden=!par; $("#fl-stbox").hidden=par;
  if(!par) return; const p=parcelasPrev();
  $("#fl-prev").innerHTML=p?`<span><b style="margin:0">${p.n}× de ${brl(p.demais)}</b>${p.primeira!==p.demais?` (1ª de ${brl(p.primeira)})`:""} · de ${dataBRc(p.ini)} a ${dataBRc(p.fim)} · total ${brl(p.total)}. Cada parcela entra como conta ${finForm.tipo==="entrada"?"a receber":"a pagar"} no mês do vencimento.</span>`
    :"Preencha o valor, o número de parcelas e o 1º vencimento.";
}
$("#finForm").addEventListener("input",e=>{ if(e.target.closest("#ffLanc")) atualizaParc() });
$("#finForm").addEventListener("change",e=>{ if(e.target.closest("#ffLanc")) atualizaParc() });
function fechaForm(){finForm=null;$("#finForm").hidden=true;$("#finForm").innerHTML=""}
$("#finForm").addEventListener("submit",async e=>{
  e.preventDefault(); const m=$("#ffMsg"); const btn=e.submitter; if(btn) btn.disabled=true;
  try{
    let body,url;
    if(finForm.tipo==="venda"){
      body={data:$("#fv-data").value,produto_id:$("#fv-prod").value||null,descricao:$("#fv-desc").value,quantidade:num($("#fv-qtd").value),preco_unit:num($("#fv-preco").value),canal:$("#fv-canal").value,taxas:num($("#fv-taxas").value),frete:num($("#fv-frete").value),custo_unit:num($("#fv-custo").value),cliente:$("#fv-cliente").value,status:$("#fv-status").value,obs:$("#fv-obs").value,baixarEstoque:!$("#fv-baixaBox").hidden&&$("#fv-baixa").checked};
      url="/api/vendas";
    }else{
      body={data:$("#fl-data").value,tipo:finForm.tipo,descricao:$("#fl-desc").value,categoria:$("#fl-cat").value,valor:num($("#fl-valor").value),status:$("#fl-status").value,obs:$("#fl-obs").value};
      url="/api/lancamentos";
    }
    if(!finForm.id&&$("#fl-forma")?.value==="n"){
      const r=await api("POST","/api/lancamentos/parcelado",{...body,parcelas:num($("#fl-np").value),modo:$("#fl-modo").value,pagas:num($("#fl-pagas").value)});
      toast(`${r.parcelas.length} parcelas lançadas · total ${brl(r.total)}`);
      const mesNovo=r.parcelas[Math.min(r.parcelas.length-1,Math.round(num($("#fl-pagas").value)))].data.slice(0,7); fechaForm(); finMes=mesNovo; carregaFin(); return;
    }
    if(finForm.id) await api("PUT",url+"/"+encodeURIComponent(finForm.id),body); else await api("POST",url,body);
    if(body.baixarEstoque&&!finForm.id){const pp=produtos.find(x=>x.id===body.produto_id);if(pp)pp.estoque=Math.max(0,num(pp.estoque)-body.quantidade)}
    toast(finForm.tipo==="venda"?"Venda registrada":"Lançamento salvo");
    const mesNovo=body.data.slice(0,7); fechaForm(); finMes=mesNovo; carregaFin();
  }catch(err){ m.textContent=err.message } finally{ if(btn) btn.disabled=false }
});
$("#finLista").addEventListener("click",async e=>{
  const b=e.target.closest("[data-fa]"); if(!b) return;
  const tr=b.closest("[data-fid]"), k=tr.dataset.fk, id=tr.dataset.fid;
  const o=(k==="venda"?fin.vendas:fin.lancamentos).find(x=>x.id===id); if(!o) return;
  const url=(k==="venda"?"/api/vendas/":"/api/lancamentos/")+encodeURIComponent(id);
  const a=b.dataset.fa;
  if(a==="edit") abreForm(k==="venda"?"venda":o.tipo,o);
  if(a==="quitar"){ try{ await api("PUT",url,{...o,status:"pago"}); toast("Marcado como quitado"); carregaFin() }catch(err){ toast(err.message) } }
  if(a==="del") tr.querySelector(".fact").innerHTML=`<span class="confirm">Excluir? <button class="btn danger" data-fa="delok">Excluir</button><button class="btn ghost" data-fa="no">Manter</button></span>`;
  if(a==="no") renderFin();
  if(a==="delok"){ try{ await api("DELETE",url); toast("Excluído"); carregaFin() }catch(err){ toast(err.message) } }
});

/* ---------- login ---------- */
/* ---------- pedidos do catálogo: completa custo e tempo ---------- */
let recalcAndando=false;
async function recalcCatalogo(){
  if(recalcAndando||!carregado||!podeEditar()) return;
  const lst=pedidos.filter(p=>(p.itens||[]).some(i=>i.recalc)); if(!lst.length) return;
  recalcAndando=true;
  try{
    for(const p of lst){
      const d=comBase(p);
      d.itens=d.itens.map(i=>{ if(!i.recalc) return i; const {recalc,...it}=i;
        if(Array.isArray(it.componentes)&&it.componentes.length){
          const b=itemDeKit({id:it.kit_id,nome:"",preco:it.preco_unit,itens:it.componentes},d.canal,it.quantidade);
          return {...it,custo_unit:b.custo_unit,horas_unit:b.horas_unit,fil:b.fil}; }
        const prod=produtos.find(x=>x.id===it.produto_id); if(!prod) return it;
        const b=itemDeProduto(prod,d.canal,it.quantidade);
        return {...it,custo_unit:b.custo_unit,horas_unit:b.horas_unit,fil:b.fil}; });
      try{ const r=await api("PUT","/api/pedidos/"+encodeURIComponent(p.id),d); const i=pedidos.findIndex(x=>x.id===p.id); if(i>=0) pedidos[i]=r }catch(e){}
    }
    renderPedidos(); renderFila(); if(tab==="hoje") renderHoje();
  }finally{ recalcAndando=false }
}
function atualizaBadge(){
  const n=pedidos.filter(p=>p.origem==="catalogo"&&p.status==="orcamento").length;
  const b=$("#badgeCat"); if(b){ b.hidden=!n; b.textContent=n; b.title=n+" pedido(s) novo(s) do catálogo" }
}

/* ---------- Pix ---------- */
const pixCache={};
async function pixDe(p){
  const v=+totPed(p).receber.toFixed(2); if(!(v>0)) return null;
  const k=p.id+"|"+v; if(pixCache[k]) return pixCache[k];
  try{ const r=await api("GET",`/api/pix?valor=${v}&txid=PED${p.numero}`); pixCache[k]=r; return r }
  catch(e){ return {erro:e.message} }
}

/* ---------- Hoje ---------- */
let resumo=null, finHoje=null, aPagar=[];
async function carregaHoje(){
  try{
    const [ps,rs,fh,rz,cb,cl,ap]=await Promise.all([api("GET","/api/pedidos"),api("GET","/api/rolos"),api("GET","/api/financeiro?mes="+hojeISO().slice(0,7)),api("GET","/api/resumo"),api("GET","/api/cobrancas"),api("GET","/api/clientes"),api("GET","/api/a-pagar")]);
    pedidos=ps; pedCarregado=true; rolos=rs; finHoje=fh; resumo=rz; cobrancas=cb; clientesHoje=cl; aPagar=ap;
    renderHoje(); atualizaBadge(); atualizaBadgeMan(); recalcCatalogo();
  }catch(e){ if(e.status!==401) toast(e.message) }
}
function canalDireto(){ return cfg.canais.find(c=>c.id==="direta")||cfg.canais[0] }
function topLucro(){
  const cd=canalDireto(); if(!cd) return [];
  return produtos.map(p=>{const r=calc(p);const ch=r.canais.find(c=>c.id===cd.id);
      const preco=num(p.precoCatalogo)>0?num(p.precoCatalogo):ch?.usado; const l=preco?lucroCanal(preco,r.custo,cd,cfg.impostoPct).lucro:null;
      return {p,lucro:l}}).filter(x=>x.lucro>0).sort((a,b)=>b.lucro-a.lucro).slice(0,3);
}
// aprovado há mais de 24 h, sem pagar e sem lembrete nos últimos 2 dias
function pixParado(p){ const H=3600e3, agora=Date.now(), ult=(p.lembretesPix||[]).at(-1);
  const espera=p.resposta?.catalogo?1:24; // quem fez o pedido no catálogo e saiu sem pagar: lembra já depois de 1 h
  return agora-Date.parse(p.resposta.em)>espera*H && (!ult||agora-Date.parse(ult)>48*H) }
const haQuanto=iso=>{ const h=Math.floor((Date.now()-Date.parse(iso))/3600e3); return h<1?"agora há pouco":h<24?`há ${h} h`:`há ${Math.floor(h/24)} dia${h>=48?"s":""}` };
function renderHoje(){
  const box=$("#hojeBox"); if(!box) return;
  if(!finHoje||!resumo){ box.innerHTML=`<p class="note">Carregando…</p>`; return }
  const hoje=hojeISO(), amanha=addDias(hoje,1);
  let bruto=0,lucro=0,pecas=0,receber=0,pagar=0; const contas=[];
  for(const v of finHoje.vendas){const t=vendaTot(v); if(v.status==="pago"){bruto+=t.bruto;lucro+=t.lucro;pecas+=v.quantidade} else {receber+=t.caixa;contas.push(["receber",v.descricao+(v.cliente?" · "+v.cliente:""),t.caixa,v.data])}}
  let gastoPago=0; const gastoCat={};
  for(const l of finHoje.lancamentos){
    if(l.tipo==="saida"){ gastoCat[l.categoria]=(gastoCat[l.categoria]||0)+l.valor; if(l.status==="pago") gastoPago+=l.valor; else pagar+=l.valor }
    else if(l.status!=="pago"){ receber+=l.valor; contas.push(["receber",l.descricao,l.valor,l.data]) } }
  const gastoTot=gastoPago+pagar;
  const ativos=pedidos.filter(p=>!["entregue","cancelado"].includes(p.status));
  const urgentes=ativos.filter(p=>p.status!=="orcamento"&&p.prazo&&p.prazo<=amanha).sort((a,b)=>a.prazo.localeCompare(b.prazo));
  const novosCat=pedidos.filter(p=>p.origem==="catalogo"&&p.status==="orcamento");
  const prontos=pedidos.filter(p=>p.status==="pronto");
  const f=filaOrdenada(), horasFila=f.reduce((s,p)=>s+totPed(p).horas,0);
  const acabando=rolos.filter(r=>r.ativo&&r.restante<150);
  const faltaFil=(renderHoje.fil||[]).filter(s=>s.precisa>s.tem);
  if(!renderHoje.pedindo){ renderHoje.pedindo=true; api("GET","/api/filamentos/situacao").then(l=>{ const mudou=JSON.stringify(l)!==JSON.stringify(renderHoje.fil); renderHoje.fil=l; if(mudou&&$("#p-hoje")&&!$("#p-hoje").hidden) renderHoje() }).catch(()=>{}).finally(()=>setTimeout(()=>renderHoje.pedindo=false,60000)) }
  const L=cfg.loja, meta=num(L.metaLucro);
  const dt=new Date(hoje+"T12:00:00"), diaMes=dt.getDate(), diasNoMes=new Date(dt.getFullYear(),dt.getMonth()+1,0).getDate();
  const nomeDia=cap(dt.toLocaleDateString("pt-BR",{weekday:"long",day:"numeric",month:"long"}));
  // pagamentos do Mercado Pago dos últimos 7 dias; os ainda não vistos ficam destacados
  const desde=addDias(hoje,-7), pagosLista=[];
  for(const p of pedidos) for(const x of pagosMP(p)) if(String(x.em||"").slice(0,10)>=desde) pagosLista.push({p,x});
  pagosLista.sort((a,b)=>String(b.x.em).localeCompare(String(a.x.em)));
  const naoVistos=new Set(pedidos.filter(p=>(p.avisosPag||[]).some(a=>!a.visto&&a.tipo==="pago")).map(p=>p.id));
  const quandoPag=iso=>{const d=new Date(iso); return (iso.slice(0,10)===hoje?"hoje":d.toLocaleDateString("pt-BR",{day:"2-digit",month:"2-digit"}))+" "+d.toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit"})};
  const pedeNotif="Notification" in window&&Notification.permission==="default";
  const pagosHtml=!pagosLista.length&&!pedeNotif?"":`<div class="card stack hojepag"><div class="row spread"><h3>Pagamentos recebidos <span class="pcat">· últimos 7 dias</span></h3>${"Notification" in window&&Notification.permission==="default"?'<button class="btn sm" data-av="notif">Avisar também no navegador</button>':""}</div>
    ${pagosLista.length?`<ul class="hp-lista">${pagosLista.slice(0,8).map(({p,x})=>`<li data-pg="${esc(p.id)}" class="${naoVistos.has(p.id)?"novo":""}"><span class="hp-ok" aria-hidden="true">✓</span><span class="hp-txt"><b>#${p.numero} ${esc(p.cliente)}</b><small>${esc(x.forma)} · ${quandoPag(x.em)}${naoVistos.has(p.id)?" · novo":""}</small></span><b class="num">${brl(x.valor)}</b></li>`).join("")}</ul>`:'<p class="note" style="margin:0">Quando um cliente pagar pelo link, o pagamento aparece aqui e no canto da tela.</p>'}</div>`;
  const linhaPed=(p,extra)=>`<li data-hp="${esc(p.id)}"><span><b class="num">#${p.numero}</b> ${esc(p.cliente)} <span class="pcat">· ${esc(resumoItens(p))}</span></span><span class="row" style="gap:6px;flex-wrap:nowrap">${extra||""}</span></li>`;

  // meta
  let metaHtml;
  if(meta>0){
    const pc=Math.max(0,Math.min(100,lucro/meta*100)), falta=Math.max(0,meta-lucro);
    const ritmo=diaMes>0?lucro/diaMes*diasNoMes:0, diasRest=diasNoMes-diaMes+1;
    const top=topLucro();
    metaHtml=`<div class="card stack"><div class="row spread"><h3>Meta do mês</h3><span class="num">${brl(lucro)} de ${brl(meta)}</span></div>
      <div class="rbar big"><i style="width:${pc}%"></i></div>
      ${falta>0?`<p style="margin:0">Faltam <b>${brl(falta)}</b> de lucro em ${diasRest} ${diasRest===1?"dia":"dias"} (${brl(falta/diasRest)} por dia). No ritmo atual, o mês fecha em <b>${brl(ritmo)}</b>.</p>
        ${top.length?`<p class="note" style="margin:0">Para bater a meta, venda mais uma destas opções (lucro na venda direta):</p><ul class="hlist">${top.map(x=>`<li><span>${esc(x.p.nome)} <span class="pcat">· ${brl(x.lucro)} de lucro cada</span></span><b class="num">${Math.ceil(falta/x.lucro)} peças</b></li>`).join("")}</ul>`:""}`
        :`<p style="margin:0" class="pos"><b>Meta batida.</b> Você já passou ${brl(lucro-meta)} da meta.</p>`}</div>`;
  } else metaHtml=`<div class="card stack"><h3>Meta do mês</h3><p class="note" style="margin:0">Defina quanto quer lucrar por mês e o sistema mostra quanto falta e quantas peças vender.</p><div><button class="btn edit-only" data-hg="config">Definir meta</button></div></div>`;

  // retorno do investimento
  const inv=resumo.investimento, rec=resumo.lucroTotal;
  let payHtml;
  if(inv>0){
    const pc=Math.max(0,Math.min(100,rec/inv*100)), falta=Math.max(0,inv-rec);
    const ult=(resumo.porMes||[]).slice(0,3).map(m=>num(m.lucro)); const media=ult.length?ult.reduce((a,b)=>a+b,0)/ult.length:0;
    const meses=falta>0&&media>0?Math.ceil(falta/media):null;
    payHtml=`<div class="card stack"><div class="row spread"><h3>Retorno do investimento</h3><span class="num">${pct(rec/inv)}</span></div>
      <div class="rbar big"><i style="width:${pc}%"></i></div>
      <p style="margin:0">Você investiu <b>${brl(inv)}</b> em equipamentos e materiais e já lucrou <b>${brl(Math.max(0,rec))}</b> com vendas.</p>
      ${falta<=0?`<p class="pos" style="margin:0"><b>Investimento pago.</b> Daqui para frente é lucro.</p>`
        :meses?`<p class="note" style="margin:0">Faltam ${brl(falta)}. Com o lucro médio de ${brl(media)} por mês, o investimento se paga em cerca de <b>${meses} ${meses===1?"mês":"meses"}</b>.</p>`
        :`<p class="note" style="margin:0">Faltam ${brl(falta)}. A previsão aparece depois das primeiras vendas.</p>`}</div>`;
  } else payHtml=`<div class="card stack"><h3>Retorno do investimento</h3><p class="note" style="margin:0">Quando marcar os itens de <b>Compras e orçamento</b> como comprados, o sistema mostra quanto já voltou do que você investiu e em quantos meses se paga.</p><div><button class="btn" data-hg="compras">Abrir compras</button></div></div>`;

  const avisos=[];
  /* um cartão só com o que depende de você, na ordem do passo a passo */
  const quando2=iso=>new Date(iso).toLocaleString("pt-BR",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"});
  const tarefas=[];
  for(const p of pedidos){ const e=etapaPed(p), a=(p.artes||[]).at(-1);
    if(e==="pagamento"&&p.pagInformado) tarefas.push([p,`avisou que pagou a entrada (${brl(Math.max(0,entradaPed(p)-num(p.sinal)))}) · ${quando2(p.pagInformado)}`,"entrada","Confirmar entrada"]);
    else if(e==="arte"&&(!a||a.status==="ajuste")) tarefas.push([p,a?`pediu ajuste na arte${a.comentario?`: “${a.comentario}”`:""}`:"entrada paga, falta mandar a arte","arte",a?"Enviar nova versão":"Enviar arte"]);
    else if(e==="recusado"&&p.resposta&&!p.resposta.visto) tarefas.push([p,`recusou o orçamento${p.resposta.motivo?`: “${p.resposta.motivo}”`:""}`,"ok","Ok, vi"]);
    else if(e==="pagamento"&&p.resposta?.acao==="aprovado"&&pixParado(p)) tarefas.push([p,`${p.resposta.catalogo?"fez o pedido no catálogo":"aprovou"} ${haQuanto(p.resposta.em)} e ainda não pagou ${brl(Math.max(0,entradaPed(p)-num(p.sinal)))}${(p.lembretesPix||[]).length?` · lembrado ${haQuanto(p.lembretesPix.at(-1))}`:""}`,"lembrar","Lembrar no WhatsApp"]);
    else if(e==="pagamento"&&p.resposta?.acao==="aprovado"&&!p.resposta.visto) tarefas.push([p,`aprovou o orçamento · aguardando o Pix da entrada`,"ok","Ok, vi"]);
    else if(e==="producao"&&a&&a.status==="aprovada"&&!a.visto) tarefas.push([p,`aprovou a arte ${VV(a.v)} · já está na fila`,"okarte","Ok, vi"]);
  }
  if(tarefas.length) avisos.push(`<div class="card stack"><div class="row spread"><h3>Precisa de você <span class="pill acc">${tarefas.length}</span></h3><button class="btn sm" data-hg="pedidos">Ver pedidos</button></div><ul class="hlist">${tarefas.map(([p,txt,acao,rot])=>`<li data-hp="${esc(p.id)}"><span><b class="num">#${p.numero}</b> ${esc(p.cliente)} <span class="pcat">· ${esc(txt)}</span></span><button class="btn sm ${["ok","okarte"].includes(acao)?"":"primary"} ${["ok","okarte"].includes(acao)?"":"edit-only"}" data-hr="${acao}">${rot}</button></li>`).join("")}</ul></div>`);
  if(imps.carregado) avisos.push(`<div class="card stack"><div class="row spread"><h3>Impressoras agora</h3><button class="btn sm" data-hg="fila">Abrir painel</button></div><ul class="hlist">${impLista().map(i=>{const a=impAtiva(i.id);
    return `<li class="${a?"impli":""}"><span><b>${esc(i.nome)}</b>${a?` · ${esc(a.descricao)}`:""}</span><span class="row" style="gap:6px;flex-wrap:nowrap">${!a?'<span class="pill good">livre</span>':a.status==="pausada"?'<span class="pill warn">pausada</span>':`<span class="num" data-cd="${esc(a.id)}">faltam ${fmtSeg(restanteS(a))}</span><span class="pcat">${restanteS(a)>0?fimTxt(restanteS(a)):""}</span>`}</span>${a?`<div class="rbar"><i data-cdbar="${esc(a.id)}" style="width:${progressoPct(a)}%"></i></div>`:""}</li>`}).join("")}</ul></div>`);
  if(novosCat.length) avisos.push(`<div class="card stack"><div class="row spread"><h3>Pedidos novos do catálogo <span class="pill acc">${novosCat.length}</span></h3><button class="btn sm" data-hg="pedidos">Ver pedidos</button></div><ul class="hlist">${novosCat.map(p=>linhaPed(p,`<span class="num">${brl(totPed(p).total)}</span><button class="btn sm primary" data-hm="orcamento">Responder</button>`)).join("")}</ul></div>`);
  if(urgentes.length) avisos.push(`<div class="card stack"><h3>Prazo vencendo</h3><ul class="hlist">${urgentes.map(p=>linhaPed(p,`${prazoPill(p)}<span class="pill ${ST_CLS[p.status]}">${ST[p.status]}</span>`)).join("")}</ul></div>`);
  if(prontos.length) avisos.push(`<div class="card stack"><h3>Prontos para entregar</h3><ul class="hlist">${prontos.map(p=>linhaPed(p,`${totPed(p).receber>0?`<span class="num">falta ${brl(totPed(p).receber)}</span>`:""}<button class="btn sm" data-hm="pronto">Avisar cliente</button>`)).join("")}</ul></div>`);
  if(faltaFil.length) avisos.push(`<div class="warnbox">Falta filamento para os pedidos aprovados: ${faltaFil.map(s=>`${esc(s.nome)} (precisa de ${s.precisa} g, tem ${s.tem} g)`).join(", ")}. Compre antes de imprimir.</div>`);
  if(acabando.length) avisos.push(`<div class="warnbox">Filamento acabando: ${acabando.map(r=>`${esc(nomeFil(r.filamento_id))} ${esc(r.cor)} (${Math.round(r.restante)} g)`).join(", ")}.</div>`);
  const lemb=lembretesHtml(); if(lemb) avisos.push(lemb);
  if(contas.length) avisos.push(`<div class="card stack"><div class="row spread"><h3>A receber no mês</h3><button class="btn sm" data-hg="financeiro">Financeiro</button></div><ul class="hlist">${contas.sort((a,b)=>String(a[3]).localeCompare(String(b[3]))).map(c=>`<li><span>${esc(c[1])} <span class="pcat">· ${ddmm(c[3])}</span></span><span class="num ${c[0]==="pagar"?"neg":"pos"}">${c[0]==="pagar"?"pagar ":"receber "}${brl(c[2])}</span></li>`).join("")}</ul></div>`);

  const resumoDia=[urgentes.length?`${urgentes.length} ${urgentes.length===1?"pedido com prazo vencendo":"pedidos com prazo vencendo"}`:"",novosCat.length?`${novosCat.length} ${novosCat.length===1?"pedido novo":"pedidos novos"} do catálogo`:"",prontos.length?`${prontos.length} para entregar`:""].filter(Boolean).join(" · ")||"Tudo tranquilo por aqui";
  box.innerHTML=`<div class="hojehero"><div class="hh-top"><div><h2>${esc(nomeDia)}</h2><p>${esc(resumoDia)}</p></div><div class="row" style="gap:8px"><button class="btn primary edit-only" data-hg="novoPed">+ Novo pedido</button><button class="btn edit-only" data-hg="venda">Registrar venda</button></div></div>
    <div class="ficha">
      <div class="tile main"><span class="tl">Lucro no mês</span><span class="tv num ${lucro<0?"neg":""}">${brl(lucro)}</span><span class="ts">${brl(bruto)} vendidos · ${pecas.toLocaleString("pt-BR")} ${pecas===1?"peça":"peças"}</span></div>
      <div class="tile"><span class="tl">Na fila</span><span class="tv num">${f.length}</span><span class="ts">${!f.length?"nenhum pedido esperando":horasFila>0?fmtH(horasFila)+" de impressão":"sem tempo informado"}</span></div>
      <div class="tile"><span class="tl">A receber</span><span class="tv num">${brl(receber)}</span><span class="ts">vendas e entradas pendentes</span></div>
      <div class="tile"><span class="tl">Gastos do mês</span><span class="tv num ${gastoTot>0?"neg":""}">${brl(gastoTot)}</span><span class="ts">${brl(gastoPago)} pagos · ${brl(pagar)} a pagar</span></div>
    </div></div>${pagosHtml}
    ${avisos.join("")||`<div class="card"><p style="margin:0">Nada urgente hoje. Nenhum pedido com prazo vencendo, nenhum filamento acabando.</p></div>`}
    ${gastosHtml(gastoTot,gastoPago,pagar,gastoCat)}
    <div class="grid2">${metaHtml}${payHtml}</div>`;
}
function gastosHtml(tot,pago,pend,cats){
  const ce=Object.entries(cats).sort((a,b)=>b[1]-a[1]), cmax=Math.max(1,...ce.map(x=>x[1]));
  const lista=aPagar.slice(0,12), atras=aPagar.filter(l=>diasAte(l.data)<0);
  return `<div class="card stack"><div class="row spread"><h3>Gastos do mês · ${brl(tot)}</h3><button class="btn sm" data-hg="financeiro">Financeiro</button></div>
    ${tot>0?`<div class="rbar big" title="${brl(pago)} pagos de ${brl(tot)}"><i style="width:${pago/tot*100}%"></i></div><span class="pcat">${brl(pago)} já pagos · ${brl(pend)} a pagar neste mês</span>`:""}
    <div class="grid2"><div class="stack" style="gap:8px"><h4 style="margin:0">Por categoria</h4>${ce.length?ce.map(([c,v])=>`<div class="hb" title="${esc(c)}: ${brl(v)}"><span class="hbl">${esc(c)}</span><span class="hbt"><i style="width:${v/cmax*100}%"></i></span><span class="hbv num">${brl(v)}</span></div>`).join(""):`<p class="note" style="margin:0">Nenhuma despesa lançada neste mês.</p>`}</div>
    <div class="stack" style="gap:8px"><h4 style="margin:0">Próximas contas a pagar${atras.length?` <span class="pill bad">${atras.length} vencida${atras.length>1?"s":""}</span>`:""}</h4>
      ${lista.length?`<ul class="hlist">${lista.map(l=>{const v=vence(l.data);return `<li data-ap="${esc(l.id)}"><span>${esc(l.descricao)} <span class="pcat">· ${dataBRc(l.data)}</span></span><span class="row" style="gap:6px;flex-wrap:nowrap"><span class="pill ${v.c}">${v.t}</span><b class="num">${brl(l.valor)}</b><button class="btn sm edit-only" data-apg="1" type="button">Paguei</button></span></li>`}).join("")}</ul>${aPagar.length>lista.length?`<p class="note" style="margin:0">E mais ${aPagar.length-lista.length} nos próximos 40 dias.</p>`:""}`
      :`<p class="note" style="margin:0">Nenhuma conta a pagar nos próximos 40 dias.</p>`}</div></div></div>`;
}
$("#hojeBox").addEventListener("click",async e=>{
  const v=e.target.closest("[data-hr]"); if(!v) return; const id=v.closest("[data-hp]").dataset.hp;
  if(v.dataset.hr==="arte"){ const p=pedidos.find(x=>x.id===id); setTab("pedidos"); if(p) setTimeout(()=>abreArte(p),50); return }
  if(v.dataset.hr==="lembrar"){ const p=pedidos.find(x=>x.id===id); if(!p) return; const w=window.open("","_blank"); zapDireto(p,"lembrete",w);
    try{ const r=await api("POST","/api/pedidos/"+encodeURIComponent(id)+"/lembrete-pix"); const i=pedidos.findIndex(x=>x.id===id); if(i>=0) pedidos[i]=r; renderHoje() }catch(err){ toast(err.message) } return }
  if(v.dataset.hr==="entrada"){ const p=pedidos.find(x=>x.id===id); if(!p) return; v.disabled=true;
    try{ const r=await api("POST","/api/pedidos/"+encodeURIComponent(id)+"/confirmar-entrada"); const i=pedidos.findIndex(x=>x.id===id); if(i>=0) pedidos[i]=r; toast("Entrada confirmada. Agora envie a arte."); renderHoje() }catch(err){ toast(err.message); v.disabled=false } return }
  v.disabled=true;
  try{ const r=await api("POST","/api/pedidos/"+encodeURIComponent(id)+(v.dataset.hr==="okarte"?"/arte-vista":"/resposta-vista")); const i=pedidos.findIndex(x=>x.id===id); if(i>=0) pedidos[i]=r; renderHoje() }catch(err){ toast(err.message); v.disabled=false }
});
$("#hojeBox").addEventListener("click",async e=>{
  const b=e.target.closest("[data-apg]"); if(!b) return;
  const l=aPagar.find(x=>x.id===b.closest("[data-ap]").dataset.ap); if(!l) return; b.disabled=true;
  try{ await api("PUT","/api/lancamentos/"+encodeURIComponent(l.id),{...l,status:"pago"}); toast(`Pago: ${l.descricao}`); carregaHoje() }catch(err){ toast(err.message); b.disabled=false }
});
$("#hojeBox").addEventListener("click",e=>{
  const g=e.target.closest("[data-hg]");
  if(g){ const a=g.dataset.hg;
    if(a==="novoPed"){ setTab("pedidos"); abrePedido(null); return }
    if(a==="venda"){ setTab("financeiro"); setTimeout(()=>abreForm("venda"),50); return }
    setTab(a); return }
  const m=e.target.closest("[data-hm]"); if(!m) return;
  const p=pedidos.find(x=>x.id===m.closest("[data-hp]")?.dataset.hp); if(!p) return;
  setTab("pedidos"); abreMsg(p,m.dataset.hm);
});

/* ---------- clientes ---------- */
let clientes=null, cliBusca="";
async function carregaClientes(){ try{ clientes=await api("GET","/api/clientes"); renderClientes() }catch(e){ if(e.status!==401) toast(e.message) } }
/* avaliações dos clientes: a loja escolhe quais aparecem no catálogo */
function renderAvals(){
  const box=$("#avalBox"); if(!box) return;
  const l=pedidos.filter(p=>p.avaliacao).sort((a,b)=>String(b.avaliacao.em).localeCompare(String(a.avaliacao.em)));
  box.hidden=!l.length; if(!l.length) return;
  const media=l.reduce((s,p)=>s+p.avaliacao.nota,0)/l.length;
  box.innerHTML=`<div class="row spread"><h3>Avaliações ${media.toFixed(1).replace(".",",")} ★ <span class="pcat">${l.length} no total</span></h3><span class="note">Marque as que aparecem no catálogo</span></div>
    ${l.map(p=>`<div class="avalp" data-av="${esc(p.id)}"><div><span><b style="color:#f5b301">${"★".repeat(p.avaliacao.nota)}</b><span class="pcat">${"★".repeat(5-p.avaliacao.nota)}</span> · <b>${esc(p.cliente)}</b> <span class="pcat">#${p.numero} · ${dataBRc(String(p.avaliacao.em).slice(0,10))}</span></span>
      ${p.avaliacao.texto?`<div>“${esc(p.avaliacao.texto)}”</div>`:""}</div>
      <label class="chk edit-only"><input type="checkbox" data-avm${p.avaliacao.mostrar?" checked":""}> No catálogo</label></div>`).join("")}`;
}
$("#avalBox")?.addEventListener("change",async e=>{ if(!e.target.matches("[data-avm]")) return; const id=e.target.closest("[data-av]").dataset.av, p=pedidos.find(x=>x.id===id);
  try{ const r=await api("POST","/api/pedidos/"+encodeURIComponent(id)+"/avaliacao",{mostrar:e.target.checked}); p.avaliacao.mostrar=r.mostrar; toast(r.mostrar?"Vai aparecer no catálogo":"Saiu do catálogo") }catch(err){ e.target.checked=!e.target.checked; toast(err.message) } });
function renderClientes(){
  if(!clientes){ $("#cliLista").innerHTML=`<div class="card empty"><h2>Carregando…</h2></div>`; return }
  const b=cliBusca.trim().toLowerCase(), bd=soDig(cliBusca);
  const lst=clientes.filter(c=>!b||c.nome.toLowerCase().includes(b)||(bd&&soDig(c.whatsapp).includes(bd)));
  const total=clientes.reduce((s,c)=>s+c.total,0), recorr=clientes.filter(c=>c.compras>1).length;
  $("#cliResumo").textContent=clientes.length?`${clientes.length} ${clientes.length===1?"cliente":"clientes"} · ${recorr} compraram mais de uma vez · ${brl(total)} no total`:"";
  if(!lst.length){ $("#cliLista").innerHTML=`<div class="card empty"><h2>${clientes.length?"Ninguém encontrado":"Nenhum cliente ainda"}</h2><p>Os clientes aparecem aqui sozinhos quando você cria pedidos ou registra vendas com o nome do cliente.</p></div>`; return }
  const loja=cfg.loja.nome||"nossa loja";
  $("#cliLista").innerHTML=`<div class="tablewrap"><table style="min-width:760px"><thead><tr><th>Cliente</th><th>WhatsApp</th><th class="n">Gastou</th><th class="n">Compras</th><th>Última compra</th><th></th></tr></thead><tbody>
  ${lst.map(c=>{const dias=c.ultima?-diasAte(c.ultima):null; const sumido=dias!=null&&dias>60;
    const msg=`Olá, ${c.nome.split(" ")[0]}! Aqui é da ${loja}. ${c.compras?"Obrigado de novo pela última compra!":"Tudo bem?"} Temos novidades impressas em 3D. Quer que eu mande algumas fotos?`;
    return `<tr><td><div class="pname">${esc(c.nome)}</div>${c.orcamentos?`<div class="pcat">${c.orcamentos} ${c.orcamentos===1?"orçamento em aberto":"orçamentos em aberto"}</div>`:""}</td>
    <td class="num">${esc(c.whatsapp||"—")}</td><td class="n">${brl(c.total)}</td><td class="n num">${c.compras}</td>
    <td>${c.ultima?`<span class="num">${dataBRc(c.ultima)}</span> <span class="pill ${sumido?"warn":""}">${dias<=0?"hoje":dias===1?"ontem":`há ${dias} dias`}</span>`:"—"}</td>
    <td class="pact">${c.whatsapp?`<a class="btn sm" target="_blank" rel="noopener" href="${esc(waLink(c.whatsapp,msg))}">Chamar no WhatsApp</a>`:""}</td></tr>`}).join("")}
  </tbody></table></div>`;
}
$("#cliBusca").addEventListener("input",e=>{cliBusca=e.target.value;renderClientes()});

/* ---------- backup ---------- */
const kb=b=>b>1048576?(b/1048576).toLocaleString("pt-BR",{maximumFractionDigits:1})+" MB":Math.max(1,Math.round(b/1024))+" KB";
async function carregaBackups(){
  if(!me||me.papel!=="admin") return;
  try{
    const r=await api("GET","/api/backups");
    $("#bkLista").innerHTML=r.backups.length?`<div class="tablewrap"><table><thead><tr><th>Cópia</th><th class="n">Tamanho</th><th></th></tr></thead><tbody>${r.backups.map(b=>`<tr><td class="num">${esc(new Date(b.data).toLocaleString("pt-BR",{dateStyle:"short",timeStyle:"short"}))}</td><td class="n num">${kb(b.tamanho)}</td><td class="pact"><a class="btn sm" href="/api/backups/${encodeURIComponent(b.nome)}" download>Baixar</a></td></tr>`).join("")}</tbody></table></div>`
      :`<p class="note">Nenhuma cópia ainda.</p>`;
    if(r.fotos) $("#bkLista").insertAdjacentHTML("beforeend",`<p class="note">Estes arquivos têm só o banco de dados. As fotos (${r.fotos} ${r.fotos===1?"arquivo":"arquivos"}) vão na cópia do Google Drive.</p>`);
    pintaDrive(await api("GET","/api/copia-externa"));
  }catch(e){ if(e.status!==401) toast(e.message) }
}
/* cópia no Google Drive: um script na conta Google do administrador busca o banco e as fotos todo dia */
function pintaDrive(c,script){
  const dt=iso=>esc(new Date(iso).toLocaleString("pt-BR",{dateStyle:"short",timeStyle:"short"}));
  const estado=!c.ligada?`<span class="pill">Desligada</span>`:c.atrasada?`<span class="pill bad">Parada</span>`:c.erro?`<span class="pill warn">Falhou</span>`:c.ultima?`<span class="pill good">Funcionando</span>`:`<span class="pill warn">Esperando a primeira cópia</span>`;
  const linha=!c.ligada?"Um script na sua conta Google guarda o banco e as fotos no seu Drive todo dia, de madrugada."
    :c.ultima?`Última cópia: <b>${dt(c.ultima)}</b>${c.novas?` · ${c.novas} ${c.novas===1?"foto nova":"fotos novas"}`:""}${c.faltam?` · faltam ${c.faltam} fotos, continua sozinha`:""}`
    :"Ainda não chegou nenhuma cópia. Falta colar o script no Google e autorizar.";
  $("#bkDrive").innerHTML=`<div class="stack" style="border:1px solid var(--line);border-radius:12px;padding:14px;margin-bottom:12px">
    <div class="row spread"><h3 style="margin:0">Google Drive</h3>${estado}</div>
    <p class="note" style="margin:0">${linha}</p>
    ${c.erro?`<p class="note" style="margin:0">Último erro (${dt(c.erroEm)}): ${esc(c.erro)}</p>`:""}
    ${script?`<ol class="note" style="margin:0;padding-left:20px;line-height:1.7">
        <li>Clique em <b>Copiar o script</b>. Ele só aparece agora.</li>
        <li>Abra <a href="https://script.google.com/home/projects/create" target="_blank" rel="noopener">script.google.com</a> na conta Google que vai guardar o backup.</li>
        <li>Apague o que estiver lá, cole o script e salve (Ctrl+S).</li>
        <li>No alto, escolha a função <b>instalar</b> e clique em <b>Executar</b>.</li>
        <li>Autorize com a sua conta. O Google avisa que o app não foi verificado, porque o script é seu: clique em <b>Avançado</b> e depois em <b>Acessar</b>.</li>
        <li>Quando terminar, volte aqui e clique em <b>Atualizar</b>.</li></ol>
      <textarea id="bkScript" readonly rows="6" style="font-family:monospace;font-size:12px;width:100%">${esc(script)}</textarea>
      <p class="note" style="margin:0">O script tem uma chave que baixa os dados da loja. Não mande para ninguém nem compartilhe a pasta do backup.</p>`:""}
    <div class="row" style="gap:8px;flex-wrap:wrap">${script?`<button class="btn primary" type="button" data-bd="copiar">Copiar o script</button>`:`<button class="btn${c.ligada?"":" primary"}" type="button" data-bd="gerar">${c.ligada?"Gerar outro script":"Ligar a cópia no Drive"}</button>`}
      ${c.ligada?`<button class="btn" type="button" data-bd="atualizar">Atualizar</button><button class="btn ghost" type="button" data-bd="desligar">Desligar</button>`:""}</div></div>`;
}
$("#bkDrive").addEventListener("click",async e=>{
  const b=e.target.closest("[data-bd]"); if(!b) return; const a=b.dataset.bd;
  const confirma=t=>{ if(b.dataset.ok) return true; b.dataset.ok="1"; b.dataset.t=b.textContent; b.textContent=t; setTimeout(()=>{ if(b.isConnected){ delete b.dataset.ok; b.textContent=b.dataset.t } },5000); return false };
  try{
    if(a==="copiar"){ const t=$("#bkScript"); t.select(); try{ await navigator.clipboard.writeText(t.value) }catch(err){ document.execCommand("copy") } return toast("Script copiado. Cole no Google.") }
    if(a==="atualizar") return pintaDrive(await api("GET","/api/copia-externa"));
    if(a==="desligar"){ if(!confirma("Desligar mesmo?")) return; await api("DELETE","/api/copia-externa"); toast("Cópia desligada. O que já está no Drive continua lá."); return pintaDrive({ligada:false}) }
    if(a==="gerar"){ if(b.textContent.startsWith("Gerar")&&!confirma("O script atual vai parar. Gerar?")) return;
      const r=await api("POST","/api/copia-externa"); return pintaDrive(await api("GET","/api/copia-externa"),r.script) }
  }catch(err){ toast(err.message) }
});
$("#btnBackup").addEventListener("click",async e=>{
  e.target.disabled=true;
  try{ await api("POST","/api/backups"); toast("Backup feito"); carregaBackups() }catch(err){ toast(err.message) }
  finally{ e.target.disabled=false }
});

/* ---------- importar arquivo fatiado (Bambu Studio) ---------- */
const semAc=s=>String(s||"").normalize("NFD").replace(/[̀-ͯ]/g,"").toLowerCase();
function filPorTipo(tipo){
  const t=semAc(tipo).trim(); if(!t) return cfg.filamentos[0]?.id||"";
  const base=t.split(/[-\s_]/)[0];
  const f=cfg.filamentos.find(x=>semAc(x.nome).includes(t))||cfg.filamentos.find(x=>semAc(x.nome).includes(base));
  return (f||cfg.filamentos[0])?.id||"";
}
const cmTxt=mm=>(Math.round(mm/1)/10).toLocaleString("pt-BR",{maximumFractionDigits:1});
const medTxt=m=>m?[m.x,m.y,m.z].filter(v=>v>0).map(cmTxt).join(" × ")+" cm":"";
// embalagem a partir da peça: +2 cm em cada lado, maior medida no comprimento, mínimo dos Correios 16 × 11 × 2
function embalagemDe(m){ if(!m) return null; const d=[m.x,m.y,m.z].map(v=>Math.ceil((num(v)/10)+2)).sort((a,b)=>b-a); return {c:Math.max(16,d[0]),l:Math.max(11,d[1]),a:Math.max(2,d[2])} }
function resumoFatiado(r){
  if(r.soMedidas) return `medidas da peça ${medTxt(r.medidas)} (o arquivo não tem tempo nem peso; para isso, envie o fatiado)`;
  const h=r.segundos/3600;
  return `${h>0?fmtH(h)+" de impressão":"sem tempo no arquivo"} · ${r.filamentos.map(f=>`${(+f.g).toLocaleString("pt-BR",{maximumFractionDigits:1})} g ${esc(f.tipo||"filamento")}${f.cor?` <span class="swatch" style="background:${/^#[0-9a-f]{3,8}$/i.test(f.cor)?f.cor:"transparent"}"></span>`:""}`).join(" + ")}${r.placas>1?` · ${r.placas} placas somadas`:""}`;
}
async function importaFatiado(file){
  if(!window.lerFatiado) throw new Error("Recarregue a página (Ctrl+F5) e tente de novo.");
  if(file.size>300*1024*1024) throw new Error("Arquivo muito grande. Use o arquivo fatiado de uma placa.");
  const r=await window.lerFatiado(file);
  const nome=file.name.replace(/\.gcode\.3mf$|\.3mf$|\.gcode$/i,"").replace(/[_]+/g," ").trim();
  const filamentos=r.filamentos.map(f=>({filId:filPorTipo(f.tipo),gramas:+(+f.g).toFixed(1)}));
  const seg=Math.max(0,r.segundos);
  return {r,nome,filamentos,horas:Math.floor(seg/3600),minutos:Math.round((seg%3600)/60),medidas:r.medidas&&r.medidas.x>0?r.medidas:null};
}
$("#f-fatiado").addEventListener("change",async e=>{
  const f=e.target.files[0]; e.target.value=""; if(!f||!draft) return;
  const m=$("#impMsg"); m.textContent="Lendo o arquivo…";
  try{
    const x=await importaFatiado(f); readForm();
    if(x.filamentos.length) draft.filamentos=x.filamentos;
    if(x.horas||x.minutos){draft.horas=x.horas;draft.minutos=x.minutos;$("#f-h").value=x.horas;$("#f-m").value=x.minutos}
    if(!draft.nome&&x.nome){draft.nome=x.nome;$("#f-nome").value=x.nome}
    let medMsg="";
    if(x.medidas){ draft.medidasPeca=x.medidas; $("#f-pecaC").value=+(x.medidas.x/10).toFixed(1); $("#f-pecaL").value=+(x.medidas.y/10).toFixed(1); $("#f-pecaA").value=+(x.medidas.z/10).toFixed(1); const emb=embalagemDe(x.medidas);
      if(emb&&!draft.embC&&!draft.embL&&!draft.embA){ draft.embC=emb.c; draft.embL=emb.l; draft.embA=emb.a; $("#f-embC").value=emb.c; $("#f-embL").value=emb.l; $("#f-embA").value=emb.a; medMsg=` Embalagem sugerida: ${emb.c} × ${emb.l} × ${emb.a} cm.` }
      else if(emb) medMsg=` Sugestão de embalagem: ${emb.c} × ${emb.l} × ${emb.a} cm (mantive a que você já tinha).` }
    renderFilLines(); renderFicha();
    m.innerHTML=x.r.soMedidas?`<b>Medidas da peça:</b> ${medTxt(x.medidas)}.${medMsg} Para o tempo e o peso, envie também o arquivo fatiado.`
      :`<b>Importado:</b> ${resumoFatiado(x.r)}${x.medidas?` · peça ${medTxt(x.medidas)}`:""}.${medMsg} Confira o filamento de cada linha e quantas peças saem por impressão.`;
  }catch(err){ m.textContent=err.message }
});

/* ---------- orçamento rápido ---------- */
let qo=null;
function qoNovo(){ return {link:"",foto:"",desc:"",cliente:"",whatsapp:"",qtd:1,unidades:1,filamentos:[{filId:cfg.filamentos[0]?.id||"",gramas:""}],horas:0,minutos:0,manualMin:5,embalagem:0,margemPct:"",canal:cfg.canais[0]?.nome||"",preco:""} }
function qoProd(){ return {nome:qo.desc,unidades:qo.unidades,filamentos:qo.filamentos,horas:qo.horas,minutos:qo.minutos,manualMin:qo.manualMin,embalagem:qo.embalagem,outros:0,margemPct:qo.margemPct,precoVenda:""} }
function renderQo(){
  if(!qo) qo=qoNovo();
  const opts=id=>cfg.filamentos.map(f=>`<option value="${esc(f.id)}"${f.id===id?" selected":""}>${esc(f.nome)}</option>`).join("");
  $("#qoForm").innerHTML=`
    <div class="card stack"><div class="row spread"><h2>Peça sob medida</h2><button type="button" class="btn ghost" data-qa="limpar">Limpar</button></div>
      <p class="note" style="margin:0">Para peças sob medida que ainda não estão cadastradas. Preencha, veja o preço e mande o orçamento sem cadastrar produto.</p>
      <div class="fields">
        <label class="f" style="grid-column:1/-1">Link do modelo<span class="hint">Cole o link do MakerWorld e o peso, o tempo e a foto entram sozinhos</span><div class="row" style="gap:6px;flex-wrap:nowrap"><input id="qo-link" type="url" inputmode="url" placeholder="https://makerworld.com/pt/models/…" value="${esc(qo.link)}" style="flex:1"><button type="button" class="btn" data-qa="link">Puxar</button></div><span class="note" id="qoLinkMsg">${qo.foto?`<img src="/fotos/${esc(qo.foto)}" alt="" style="height:56px;border-radius:6px;vertical-align:middle;margin-right:8px">Foto do modelo pronta para a proposta.`:""}</span></label>
        <label class="f" style="grid-column:1/-1">O que vai imprimir<input id="qo-desc" maxlength="150" placeholder="Ex.: Suporte de parede para controle" value="${esc(qo.desc)}"></label>
        <label class="f">Cliente<input id="qo-cliente" maxlength="120" value="${esc(qo.cliente)}"></label>
        <label class="f">WhatsApp<input id="qo-whats" inputmode="tel" maxlength="30" placeholder="(11) 91234-5678" value="${esc(qo.whatsapp)}"></label>
        <label class="f">Quantidade<input id="qo-qtd" type="number" min="1" step="1" value="${esc(qo.qtd)}"></label>
        <label class="f">Canal<select id="qo-canal">${cfg.canais.map(c=>`<option${c.nome===qo.canal?" selected":""}>${esc(c.nome)}</option>`).join("")}</select></label>
      </div></div>
    <div class="card stack"><div class="row spread"><h3>Filamento e tempo (por impressão)</h3><button type="button" class="btn ghost" data-qa="addFil">+ Cor / material</button></div>
      <div class="importbox"><label class="btn" for="qo-arq">Importar do Bambu Studio</label><input id="qo-arq" type="file" accept=".3mf,.gcode" hidden><span class="note" id="qoImp">Envie o arquivo fatiado e o peso e o tempo entram sozinhos.</span></div>
      <div class="stack" style="gap:8px" id="qoFil">${qo.filamentos.map((l,i)=>`<div class="fil-line" data-qf="${i}"><select aria-label="Filamento ${i+1}">${opts(l.filId)}</select>
        <div class="unit"><input type="number" min="0" step="0.1" value="${esc(l.gramas)}" placeholder="0" aria-label="Gramas"><span>g</span></div>
        <button type="button" class="btn ghost" data-qa="rmFil" aria-label="Remover" ${qo.filamentos.length<2?"disabled":""}>✕</button></div>`).join("")}</div>
      <div class="fields">
        <label class="f">Tempo de impressão<div class="unit"><input id="qo-h" type="number" min="0" step="1" value="${esc(qo.horas)}"><span>h</span></div></label>
        <label class="f">&nbsp;<div class="unit"><input id="qo-m" type="number" min="0" max="59" step="1" value="${esc(qo.minutos)}"><span>min</span></div></label>
        <label class="f">Peças por impressão<input id="qo-unid" type="number" min="1" step="1" value="${esc(qo.unidades)}"></label>
      </div>
      <details class="ajustes"><summary>Ajustes do cálculo (mão de obra, embalagem, margem)</summary><div class="fields" style="margin-top:10px">
        <label class="f">Trabalho manual por peça<div class="unit"><input id="qo-man" type="number" min="0" step="1" value="${esc(qo.manualMin)}"><span>min</span></div></label>
        <label class="f">Embalagem por peça<div class="unit pre"><span>R$</span><input id="qo-emb" type="number" min="0" step="0.01" value="${esc(qo.embalagem)}"></div></label>
        <label class="f">Margem %<input id="qo-marg" type="number" min="0" max="90" step="1" placeholder="${esc(cfg.margemPct)}" value="${esc(qo.margemPct)}"></label>
      </div></details></div>`;
  calcQo();
}
function leQo(){
  qo.link=$("#qo-link").value.trim(); qo.desc=$("#qo-desc").value.trim(); qo.cliente=$("#qo-cliente").value.trim(); qo.whatsapp=$("#qo-whats").value.trim();
  qo.qtd=Math.max(1,Math.round(num($("#qo-qtd").value)||1)); qo.canal=$("#qo-canal").value;
  qo.horas=num($("#qo-h").value); qo.minutos=num($("#qo-m").value); qo.unidades=Math.max(1,Math.round(num($("#qo-unid").value)||1));
  qo.manualMin=num($("#qo-man").value); qo.embalagem=num($("#qo-emb").value); qo.margemPct=$("#qo-marg").value===""?"":num($("#qo-marg").value);
  document.querySelectorAll("#qoFil [data-qf]").forEach((el,i)=>{qo.filamentos[i]={filId:el.querySelector("select").value,gramas:el.querySelector("input").value===""?"":num(el.querySelector("input").value)}});
  const pi=$("#qo-preco"); if(pi) qo.preco=pi.value===""?"":num(pi.value);
}
function calcQo(){
  const r=calc(qoProd()), cnl=cfg.canais.find(c=>c.nome===qo.canal)||cfg.canais[0];
  const ch=r.canais.find(c=>c.id===cnl?.id)||r.canais[0];
  const preco=qo.preco!==""&&num(qo.preco)>0?num(qo.preco):(ch?.sugerido||0);
  const l=cnl?lucroCanal(preco,r.custo,cnl,cfg.impostoPct):{lucro:0,taxas:0,margem:0};
  const horasTot=r.horasUnid*qo.qtd, fim=previsaoNovo(horasTot);
  const focoPreco=document.activeElement&&document.activeElement.id==="qo-preco";
  if(focoPreco){ $("#qoTot").innerHTML=qoTotHtml(); return }
  $("#qoRes").innerHTML=`<h3>Preço</h3>
    ${r.gramas<=0&&r.horas<=0?`<p class="note" style="margin:0">Preencha o filamento e o tempo, ou importe o arquivo do Bambu Studio.</p>`:""}
    <div class="row spread"><span>Custo por peça</span><b class="num">${brl(r.custo)}</b></div>
    <table class="mini"><thead><tr><th>Canal</th><th class="n">Sugerido</th></tr></thead><tbody>${r.canais.map(c=>`<tr${c.id===cnl?.id?' class="on"':""}><td>${esc(c.nome)}</td><td class="n">${brl(c.sugerido)}</td></tr>`).join("")}</tbody></table>
    <label class="f">Preço que vou cobrar por peça<span class="hint">Vazio = usa o sugerido do canal</span><div class="unit pre"><span>R$</span><input id="qo-preco" type="number" min="0" step="0.01" placeholder="${(ch?.sugerido||0).toFixed(2)}" value="${esc(qo.preco)}"></div></label>
    <div id="qoTot">${qoTotHtml()}</div>
    <div class="stack" style="gap:8px"><button type="button" class="btn primary" data-qa="criar">Criar orçamento e mandar ao cliente</button>
      <div class="row" style="gap:6px"><button type="button" class="btn sm ghost" data-qa="criarProp">Com proposta em PDF</button><button type="button" class="btn sm ghost" data-qa="produto">Salvar como produto</button></div>
      <span class="note" id="qoMsg"></span></div>`;
  function qoTotHtml(){
    const r2=calc(qoProd()), ch2=r2.canais.find(c=>c.id===cnl?.id)||r2.canais[0];
    const pr=qo.preco!==""&&num(qo.preco)>0?num(qo.preco):(ch2?.sugerido||0); const l2=cnl?lucroCanal(pr,r2.custo,cnl,cfg.impostoPct):{lucro:0,margem:0};
    const ht=r2.horasUnid*qo.qtd;
    return `<div class="stack" style="gap:6px;border-top:1px solid var(--line);padding-top:10px">
      <div class="row spread"><span>Total para o cliente (${qo.qtd} ${qo.qtd===1?"peça":"peças"})</span><b class="num" style="font-size:18px">${brl(pr*qo.qtd)}</b></div>
      <div class="row spread"><span>Seu lucro</span><b class="num ${l2.lucro<0?"neg":"pos"}">${brl(l2.lucro*qo.qtd)} <span class="pcat">(${pct(l2.margem)})</span></b></div>
      <div class="row spread"><span>Máquina</span><span class="num">${fmtH(ht)}</span></div>
      <div class="row spread"><span>Pela fila fica pronto</span><span class="num">${ht>0?ddmm(previsaoNovo(ht)):"—"}</span></div></div>`;
  }
}
$("#qoForm").addEventListener("input",()=>{leQo();calcQo()});
$("#qoForm").addEventListener("change",e=>{if(e.target.tagName==="SELECT"){leQo();calcQo()}});
$("#qoRes").addEventListener("input",e=>{if(e.target.id==="qo-preco"){qo.preco=e.target.value===""?"":num(e.target.value);calcQo()}});
$("#qoForm").addEventListener("click",e=>{
  const b=e.target.closest("[data-qa]"); if(!b) return; leQo();
  if(b.dataset.qa==="limpar"){qo=qoNovo();renderQo()}
  if(b.dataset.qa==="addFil"&&qo.filamentos.length<8){qo.filamentos.push({filId:cfg.filamentos[Math.min(qo.filamentos.length,cfg.filamentos.length-1)]?.id||"",gramas:""});renderQo()}
  if(b.dataset.qa==="rmFil"){qo.filamentos.splice(+b.closest("[data-qf]").dataset.qf,1);renderQo()}
  if(b.dataset.qa==="link") qoPuxaLink();
});
async function qoPuxaLink(){
  const url=qo.link, m=$("#qoLinkMsg");
  if(!LINK_PUXA.test(url)){ m.textContent="Cole o link de um modelo do MakerWorld (ou Thingiverse, que só traz foto e nome)."; return }
  m.textContent="Buscando dados do modelo…";
  try{
    const x=await api("GET","/api/modelo-info?url="+encodeURIComponent(url)); leQo();
    if(x.titulo&&!qo.desc) qo.desc=x.titulo;
    if(x.filamentos.length) qo.filamentos=x.filamentos.map(f=>({filId:filPorTipo(f.tipo),gramas:f.g}));
    if(x.segundos>0){ qo.horas=Math.floor(x.segundos/3600); qo.minutos=Math.round((x.segundos%3600)/60) }
    if(x.imagem){ try{ const r=await fetch(x.imagem,{credentials:"same-origin"}); if(r.ok) qo.foto=await enviaImagem(new File([await r.blob()],"modelo.jpg",{type:"image/jpeg"})) }catch(e){} }
    renderQo();
    $("#qoLinkMsg").innerHTML=`${qo.foto?`<img src="/fotos/${esc(qo.foto)}" alt="" style="height:56px;border-radius:6px;vertical-align:middle;margin-right:8px">`:""}<b>Puxado do ${esc(x.site)}:</b> ${x.filamentos.length?x.filamentos.map(f=>f.g.toLocaleString("pt-BR")+" g "+esc(f.tipo)).join(" + ")+" · ":""}${x.segundos>0?fmtH(x.segundos/3600)+" de impressão":"sem tempo (envie o arquivo fatiado)"}${x.perfil?` · perfil ${esc(x.perfil)}`:""}. Confira as peças por impressão.`;
  }catch(err){ m.textContent=err.message }
}
$("#qoForm").addEventListener("change",async e=>{
  if(e.target.id!=="qo-arq") return; const f=e.target.files[0]; if(!f) return; leQo();
  $("#qoImp").textContent="Lendo o arquivo…";
  try{ const x=await importaFatiado(f);
    if(x.filamentos.length) qo.filamentos=x.filamentos; if(x.horas||x.minutos){qo.horas=x.horas;qo.minutos=x.minutos}
    if(!qo.desc) qo.desc=x.nome; renderQo(); $("#qoImp").innerHTML=`<b>Importado:</b> ${resumoFatiado(x.r)}`;
  }catch(err){ $("#qoImp").textContent=err.message }
});
$("#qoRes").addEventListener("click",async e=>{
  const b=e.target.closest("[data-qa]"); if(!b) return; leQo();
  const r=calc(qoProd()), cnl=cfg.canais.find(c=>c.nome===qo.canal)||cfg.canais[0], ch=r.canais.find(c=>c.id===cnl?.id)||r.canais[0];
  const preco=+(qo.preco!==""&&num(qo.preco)>0?num(qo.preco):(ch?.sugerido||0)).toFixed(2);
  if(b.dataset.qa==="produto"){
    startForm({...blank(),nome:qo.desc,unidades:qo.unidades,filamentos:clone(qo.filamentos),horas:qo.horas,minutos:qo.minutos,manualMin:qo.manualMin,embalagem:qo.embalagem,margemPct:qo.margemPct,precoVenda:qo.preco!==""?preco:""});
    setTab("novo"); toast("Confira e salve o produto"); return;
  }
  if(b.dataset.qa==="criar"||b.dataset.qa==="criarProp"){
    if(!qo.cliente){ $("#qoMsg").textContent="Preencha o nome do cliente."; $("#qo-cliente").focus(); return }
    if(!(preco>0)){ $("#qoMsg").textContent="Preencha o filamento e o tempo, ou o preço."; return }
    const uni=Math.max(1,qo.unidades), ht=r.horasUnid*qo.qtd;
    const prazoFila=previsaoNovo(ht), prazoPad=addDias(hojeISO(),num(cfg.loja.prazoDias)||5);
    const item={produto_id:null,descricao:qo.desc||"Peça sob medida",quantidade:qo.qtd,preco_unit:preco,custo_unit:+r.custo.toFixed(2),horas_unit:+r.horasUnid.toFixed(4),
      personalizacao:"",doEstoque:false,fil:qo.filamentos.filter(l=>num(l.gramas)>0).map(l=>({filId:l.filId,g:+(num(l.gramas)/uni).toFixed(2)}))};
    try{
      const ped=await api("POST","/api/pedidos",{cliente:qo.cliente,whatsapp:qo.whatsapp,canal:cnl?.nome||"",data:hojeISO(),prazo:prazoFila>prazoPad?prazoFila:prazoPad,itens:[item],desconto:0,freteCliente:0,freteVoce:0,taxas:0,sinal:0,obs:"Orçamento rápido"+(qo.link?`\nModelo: ${qo.link}`:""),status:"orcamento"});
      const foto=qo.foto; pedidos.unshift(ped); qo=null; toast(`Orçamento #${ped.numero} criado`);
      if(b.dataset.qa==="criarProp"){ abreProposta(ped,foto?[{id:foto,legenda:""}]:[]); return }
      setTab("pedidos"); renderPedidos(); abreMsg(ped,"orcamento");
    }catch(err){ $("#qoMsg").textContent=err.message }
  }
});


/* ---------- aprovação da arte (versões V01, V02…) ---------- */
let artePed=null;
const VV=v=>"V"+String(v).padStart(2,"0");
const ARTE_ST={pendente:["aguardando o cliente","warn"],aprovada:["aprovada","good"],ajuste:["ajuste pedido","bad"],substituida:["substituída",""]};
async function abreArte(p){
  artePed=p.id; const box=$("#pedArteBox"); box.hidden=false; renderArte();
  box.scrollIntoView({behavior:"smooth",block:"start"});
}
function renderArte(){
  const box=$("#pedArteBox"), p=pedidos.find(x=>x.id===artePed); if(!p){ box.hidden=true; return }
  const artes=p.artes||[], ult=artes.at(-1), i0=(p.itens||[])[0]||{};
  const link=p.token?location.origin+"/aprovacao/"+p.token:"";
  const prodPad=(p.itens||[]).length>1?`${p.itens.length} itens`:`${i0.descricao||"Peça"} · Quantidade: ${num(i0.quantidade||1).toLocaleString("pt-BR")}`;
  const zap=link&&ult?waLink(p.whatsapp,`Olá, ${(p.cliente||"").split(" ")[0]}! Segue a arte ${VV(ult.v)} do seu pedido #${p.numero} para aprovação. É só abrir o link, conferir e clicar em Aprovar ou Pedir ajuste:\n${link}`):"";
  box.innerHTML=`<div class="row spread"><h2>Arte do pedido #${p.numero} · ${esc(p.cliente)}</h2><button class="btn ghost" data-aa="fechar">Fechar</button></div>
    ${ult?`<div class="row" style="gap:8px">${link?`<span class="num clip" style="max-width:100%">${esc(link)}</span><button class="btn sm" data-aa="copiar">Copiar link</button><a class="btn sm primary" target="_blank" rel="noopener" href="${esc(zap)}">Mandar no WhatsApp ↗</a><a class="btn sm ghost" target="_blank" rel="noopener" href="${esc(link)}">Ver como o cliente vê ↗</a>`:""}</div>`:""}
    ${["orcamento","pagamento"].includes(etapaPed(p))?`<div class="warnbox">${etapaPed(p)==="orcamento"?"O cliente ainda não aprovou o orçamento.":"A entrada ainda não foi confirmada."} A arte só vai para o cliente depois do pagamento da entrada.</div>`:""}
    <div class="importbox stack edit-only" style="gap:8px;align-items:stretch;text-align:left">
      <b>${ult?`Enviar nova versão (${VV(artes.length+1)})`:"Enviar a arte para o cliente aprovar"}</b>
      <div class="fields"><label class="f">Imagem da arte (mockup)<input id="ar-arq" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <label class="f">Produto no topo da página<input id="ar-prod" maxlength="150" value="${esc(ult?.produto||prodPad)}"></label></div>
      <label class="f">Recado para o cliente (opcional)<input id="ar-nota" maxlength="300" placeholder="${ult?"Ex.: aumentei o logo como pedido":"Ex.: confira o nome e as cores"}"></label>
      <div class="row"><button class="btn primary" type="button" data-aa="enviar">Enviar ${VV(artes.length+1)}</button><span class="note" id="arMsg"></span></div>
    </div>
    ${artes.length?`<div class="artes">${artes.slice().reverse().map(a=>{const s=ARTE_ST[a.status]||["",""];return `<div class="arte" data-v="${a.v}">
      <img src="/fotos/${esc(a.foto)}" alt="${VV(a.v)}" loading="lazy">
      <div class="stack" style="gap:4px;min-width:0"><div class="row" style="gap:6px"><b>${VV(a.v)}</b><span class="pill ${s[1]}">${s[0]}</span></div>
        <span class="pcat">Enviada ${new Date(a.em).toLocaleString("pt-BR",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"})}${a.respondidoEm?` · respondida ${new Date(a.respondidoEm).toLocaleString("pt-BR",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"})}`:""}</span>
        ${a.nota?`<span class="pcat">Seu recado: ${esc(a.nota)}</span>`:""}
        ${a.comentario?`<span><b>Cliente:</b> “${esc(a.comentario)}”</span>`:""}
        ${a===ult&&a.status!=="aprovada"?`<div><button class="btn sm ghost edit-only" data-aa="apagar">Apagar ${VV(a.v)}</button></div>`:""}</div></div>`}).join("")}</div>`
      :`<p class="note" style="margin:0">Envie a imagem do mockup. O cliente recebe um link para ver a arte grande e clicar em <b>Aprovar arte</b> ou <b>Pedir ajuste</b>. Cada nova imagem vira uma versão (V01, V02…).</p>`}`;
}
$("#pedArteBox").addEventListener("click",async e=>{
  const b=e.target.closest("[data-aa]"); if(!b) return; const p=pedidos.find(x=>x.id===artePed); if(!p) return; const a=b.dataset.aa;
  const troca=r=>{const i=pedidos.findIndex(x=>x.id===r.id); if(i>=0) pedidos[i]=r; renderArte(); renderPedidos()};
  if(a==="fechar"){ $("#pedArteBox").hidden=true; artePed=null; return }
  if(a==="copiar"){ const l=location.origin+"/aprovacao/"+p.token; try{await navigator.clipboard.writeText(l);toast("Link copiado")}catch(err){toast(l)} return }
  if(a==="apagar"){ const v=b.closest("[data-v]").dataset.v; if(b.dataset.ok!=="1"){ b.dataset.ok="1"; b.textContent="Confirmar"; b.classList.add("danger"); return }
    try{ troca(await api("DELETE","/api/pedidos/"+encodeURIComponent(p.id)+"/arte/"+v)); toast("Versão apagada") }catch(err){ toast(err.message) } return }
  if(a==="enviar"){
    const f=$("#ar-arq").files[0]; if(!f){ $("#arMsg").textContent="Escolha a imagem da arte."; return }
    b.disabled=true; $("#arMsg").textContent="Enviando…";
    try{ // arte vai sem reduzir demais: até 1600 px para o cliente ver detalhe
      const blob=await new Promise((ok,falha)=>{const img=new Image(),u=URL.createObjectURL(f);img.onload=()=>{const k=Math.min(1,1600/Math.max(img.width,img.height));const c=document.createElement("canvas");c.width=Math.round(img.width*k);c.height=Math.round(img.height*k);const g=c.getContext("2d");g.fillStyle="#fff";g.fillRect(0,0,c.width,c.height);g.drawImage(img,0,0,c.width,c.height);URL.revokeObjectURL(u);c.toBlob(x=>x?ok(x):falha(new Error("Não deu para ler a imagem.")),"image/jpeg",0.9)};img.onerror=()=>falha(new Error("Não deu para ler a imagem."));img.src=u});
      const fd=new FormData(); fd.append("foto",blob,"arte.jpg"); const foto=(await api("POST","/api/fotos",fd)).id;
      troca(await api("POST","/api/pedidos/"+encodeURIComponent(p.id)+"/arte",{foto,produto:$("#ar-prod")?.value||"",nota:$("#ar-nota")?.value||""}));
      toast("Arte enviada. Mande o link para o cliente.");
    }catch(err){ $("#arMsg").textContent=err.message; b.disabled=false }
  }
});

/* ---------- proposta comercial em PDF ---------- */
let prop=null; // {pedidoId, d}
/* envia sem converter para JPG (mantém a transparência de PNG) */
async function enviaBlob(blob,nome){ const fd=new FormData(); fd.append("foto",blob,nome||"imagem.png"); return (await api("POST","/api/fotos",fd)).id }
async function enviaImagem(file){ const blob=await shrink(file); const fd=new FormData(); fd.append("foto",blob,"foto.jpg"); return (await api("POST","/api/fotos",fd)).id }
function diasUteisTxt(horas){ const cap=impLista().reduce((s,i)=>s+impHorasDia(i),0)||16; const d=Math.max(1,Math.ceil(horas/cap))+1; return `${d} ${d===1?"dia útil":"dias úteis"}` }
/* preço terminado em ,90, nunca abaixo do piso (custo + 25%) */
const preco90=(v,piso=0)=>{let x=Math.max(0.9,Math.round(v)-0.1); if(x<piso) x=Math.ceil(piso+0.1)-0.1; return +x.toFixed(2)};
function propostaPadrao(p,extraFotos){
  const L=cfg.loja, it=p.itens||[], i0=it[0]||{}, prod=produtos.find(x=>x.id===i0.produto_id);
  const fotos=[...(extraFotos||[])];
  for(const i of it){ const pr=produtos.find(x=>x.id===i.produto_id); if(pr&&pr.fotoId&&!fotos.some(f=>f.id===pr.fotoId)) fotos.push({id:pr.fotoId,legenda:it.length>1?i.descricao:""}) }
  const fils=[...new Set(it.flatMap(i=>(i.fil||[]).map(f=>nomeFil(f.filId))).filter(Boolean))];
  const gramas=(i0.fil||[]).reduce((s,f)=>s+num(f.g),0);
  const varios=it.length>1, sinalPct=entradaPct();
  return {
    titulo:varios?"Peças impressas em 3D":(i0.descricao||"Peça impressa em 3D"), produtoTitulo:"Sobre a peça",
    texto:(prod&&prod.descricaoCatalogo)||"",
    fotos:fotos.slice(0,4),
    destaques:[{t:"Feito sob medida",d:`Produzido especialmente para ${p.cliente}.`},...(fils.length?[{t:"Material",d:fils.join(", ")}]:[]),{t:"Impressão 3D",d:"Peça produzida camada por camada, com acabamento conferido peça a peça."}],
    specs:[...(fils.length?[{k:"Material",v:fils.join(", ")}]:[]),...(gramas>0&&!varios?[{k:"Peso",v:`cerca de ${Math.round(gramas)} g por peça`}]:[])],
    faixas:it.map(i=>({rotulo:varios?i.descricao:"",q:num(i.quantidade),preco:num(i.preco_unit),prazo:num(i.horas_unit)>0?diasUteisTxt(num(i.horas_unit)*num(i.quantidade)):""})),
    destaqueFaixa:-1, somar:varios, notaPreco:"", arteValor:0, arteNota:"",
    condicoes:[{k:"Pagamento",v:sinalPct>0&&sinalPct<100?`${sinalPct}% na aprovação do pedido e ${100-sinalPct}% na entrega, por ${L.pagamento||"Pix"}.`:`${sinalPct>=100?"Total na aprovação do pedido":"Na entrega"}, por ${L.pagamento||"Pix"}.`},
      {k:"Prazo",v:"Conta a partir da aprovação e do pagamento da entrada."},
      {k:"Entrega",v:"Retirada sem custo ou envio com frete a combinar."},
      {k:"Garantia",v:"Peças com defeito de fabricação são substituídas sem custo."}],
    validade:addDias(hojeISO(),15),
    passos:["Escolha a quantidade na tabela de investimento.","Aprove a proposta pelo WhatsApp.","Pague a entrada e a produção começa.","Receba no prazo combinado."],
  };
}
function sugereFaixas(){
  const d=prop.d, p=pedidos.find(x=>x.id===prop.pedidoId), i0=p?.itens?.[0]; if(!i0) return;
  const base=num(i0.preco_unit)||num(d.faixas[0]?.preco), piso=num(i0.custo_unit)*1.25;
  const Q=[10,25,50,100,200], F=[1,.88,.76,.64,.56];
  d.faixas=Q.map((q,k)=>({rotulo:"",q,preco:preco90(base*F[k],piso),prazo:num(i0.horas_unit)>0?diasUteisTxt(num(i0.horas_unit)*q):""}));
  d.destaqueFaixa=3; d.somar=false;
}
function abreProposta(p,extraFotos){
  prop={pedidoId:p.id,d:clone(p.proposta||propostaPadrao(p,extraFotos))};
  prop.d.passos=(prop.d.passos||[]).map(x=>typeof x==="string"?{x}:x);
  setTab("proposta"); renderProposta();
}
function listaEd(key,campos,add){
  const L=prop.d[key]||[];
  return `${L.map((o,i)=>`<div class="propl" data-pl="${key}" data-i="${i}">${campos.map(([f,ph,tp,w])=>tp==="area"?`<textarea data-f="${f}" placeholder="${esc(ph)}" rows="2" style="flex:${w||1}">${esc(o[f]??"")}</textarea>`:`<input data-f="${f}" ${tp?`type="${tp}" step="0.01" min="0"`:""} placeholder="${esc(ph)}" value="${esc(o[f]??"")}" style="flex:${w||1}">`).join("")}<button type="button" class="btn ghost sm" data-pa2="rm" aria-label="Remover">✕</button></div>`).join("")}
    <div><button type="button" class="btn ghost sm" data-pa2="add" data-k="${key}">${add}</button></div>`;
}
function renderProposta(){
  const box=$("#propBox"); if(!prop){ box.innerHTML=`<div class="card empty"><h2>Nenhuma proposta aberta</h2><p>Abra um pedido em Pedidos e clique em <b>Proposta</b>.</p></div>`; return }
  const p=pedidos.find(x=>x.id===prop.pedidoId), d=prop.d;
  box.innerHTML=`
    <div class="card stack"><div class="row spread"><h2>Proposta · #${p?.numero||""} ${esc(p?.cliente||"")}</h2>
      <div class="row" style="gap:6px"><button type="button" class="btn ghost" data-pa2="voltar">Voltar aos pedidos</button><button type="button" class="btn" data-pa2="padrao">Refazer com os dados do pedido</button></div></div>
      <p class="note" style="margin:0">Confira os textos e clique em <b>Salvar e abrir o PDF</b>. Na janela de impressão, escolha <b>Salvar como PDF</b> e mande o arquivo para o cliente. O logo, o site e a cor vêm de <b>Custos e taxas → Sua loja</b>.</p>
      <div class="fields"><label class="f" style="grid-column:1/-1">Título da capa<input data-pf="titulo" maxlength="120" value="${esc(d.titulo)}"></label></div>
      <h3>Fotos</h3><p class="note" style="margin:0">A 1ª vai na capa, a 2ª e a 3ª na página do produto e a 4ª nas especificações.</p>
      <div class="propfotos">${d.fotos.map((f,i)=>`<div class="propfoto" data-i="${i}"><img src="/fotos/${esc(f.id)}" alt=""><input data-ff2="${i}" maxlength="80" placeholder="Legenda (opcional)" value="${esc(f.legenda)}"><button type="button" class="btn ghost sm" data-pa2="rmfoto">Remover</button></div>`).join("")}
        ${d.fotos.length<8?`<label class="propfoto add" for="prop-foto">+ Fotos<small>${d.fotos.length}/8 · pode escolher várias</small><input id="prop-foto" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden></label>`:""}</div>
    </div>
    <div class="card stack"><h3>O produto</h3>
      <label class="f">Título da página<input data-pf="produtoTitulo" maxlength="80" value="${esc(d.produtoTitulo)}"></label>
      <label class="f">Texto<textarea data-pf="texto" rows="3" maxlength="1200" placeholder="Ex.: Um suporte de celular dobrável que vira chaveiro…">${esc(d.texto)}</textarea></label>
      <h4 style="margin:0">Destaques</h4>${listaEd("destaques",[["t","Ex.: Chaveiro",0,1],["d","Ex.: Fechado, fica plano e acompanha argola.",0,2]],"+ Destaque")}
    </div>
    <div class="card stack"><h3>Especificações</h3>${listaEd("specs",[["k","Ex.: Comprimento",0,1],["v","Ex.: 7,3 cm",0,2]],"+ Linha")}</div>
    <div class="card stack"><div class="row spread"><h3>Investimento</h3><button type="button" class="btn sm" data-pa2="faixas">Sugerir faixas de quantidade</button></div>
      <label class="chk"><input type="checkbox" data-pf="somar" ${d.somar?"checked":""}> Mostrar como itens do pedido, com total (em vez de tabela de preço por quantidade)</label>
      ${listaEd("faixas",[["rotulo",d.somar?"Item":"Rótulo (vazio = \"10 unidades\")",0,2],["q","Qtd","number",.6],["preco","Preço/un.","number",.8],["prazo","Prazo",0,1]],"+ Linha")}
      ${d.somar?"":`<label class="f">Linha em destaque<select data-pf="destaqueFaixa"><option value="-1">Nenhuma</option>${d.faixas.map((f,i)=>`<option value="${i}"${i===d.destaqueFaixa?" selected":""}>${esc(f.rotulo||f.q+" unidades")}</option>`).join("")}</select></label>`}
      <label class="f">Texto acima da tabela<input data-pf="notaPreco" maxlength="300" placeholder="Ex.: Todos os valores incluem a argola e o saquinho individual." value="${esc(d.notaPreco)}"></label>
      <div class="fields"><label class="f">Preparação da arte (uma vez)<div class="unit pre"><span>R$</span><input data-pf="arteValor" type="number" min="0" step="0.01" value="${esc(d.arteValor||"")}" placeholder="0 = não mostra"></div></label>
        <label class="f">Observação da arte<input data-pf="arteNota" maxlength="200" placeholder="Ex.: Isenta a partir de 50 unidades." value="${esc(d.arteNota)}"></label></div>
    </div>
    <div class="card stack"><h3>Condições</h3>${listaEd("condicoes",[["k","Ex.: Pagamento",0,1],["v","Ex.: 50% na aprovação e 50% na entrega.","area",3]],"+ Condição")}
      <label class="f" style="max-width:220px">Validade da proposta<input data-pf="validade" type="date" value="${esc(d.validade||"")}"></label></div>
    <div class="card stack"><h3>Próximos passos</h3>${listaEd("passos",[["x","Ex.: Aprove a amostra física.",0,1]],"+ Passo")}</div>
    <div class="row"><button type="button" class="btn primary" data-pa2="pdf">Salvar e abrir o PDF</button><button type="button" class="btn" data-pa2="salvar">Só salvar</button><span class="note" id="propMsg"></span></div>`;
}
function leProposta(){
  const d=prop.d, box=$("#propBox");
  box.querySelectorAll("[data-pf]").forEach(el=>{const k=el.dataset.pf; d[k]=el.type==="checkbox"?el.checked:k==="arteValor"?num(el.value):k==="destaqueFaixa"?+el.value:el.value});
  box.querySelectorAll("[data-ff2]").forEach(el=>{const f=d.fotos[+el.dataset.ff2]; if(f) f.legenda=el.value});
  box.querySelectorAll("[data-pl]").forEach(row=>{const o=d[row.dataset.pl][+row.dataset.i]; row.querySelectorAll("[data-f]").forEach(el=>{o[el.dataset.f]=el.type==="number"?num(el.value):el.value})});
}
async function salvaProposta(){
  leProposta();
  const body={...prop.d,passos:prop.d.passos.map(o=>o.x).filter(Boolean)};
  const r=await api("PUT","/api/pedidos/"+encodeURIComponent(prop.pedidoId)+"/proposta",body);
  const i=pedidos.findIndex(x=>x.id===r.id); if(i>=0) pedidos[i]=r;
}
$("#propBox").addEventListener("click",async e=>{
  const b=e.target.closest("[data-pa2]"); if(!b||!prop) return; const a=b.dataset.pa2; leProposta(); const d=prop.d;
  if(a==="voltar"){ setTab("pedidos"); return }
  if(a==="padrao"){ const p=pedidos.find(x=>x.id===prop.pedidoId); if(p){ prop.d=propostaPadrao(p,d.fotos); prop.d.passos=prop.d.passos.map(x=>({x})); renderProposta(); toast("Textos refeitos com os dados do pedido") } return }
  if(a==="faixas"){ sugereFaixas(); renderProposta(); toast("Faixas sugeridas: confira os preços"); return }
  if(a==="add"){ const k=b.dataset.k; const novo={destaques:{t:"",d:""},specs:{k:"",v:""},faixas:{rotulo:"",q:1,preco:0,prazo:""},condicoes:{k:"",v:""},passos:{x:""}}[k]; if(d[k].length<10) d[k].push(novo); renderProposta(); return }
  if(a==="rm"){ const row=b.closest("[data-pl]"); d[row.dataset.pl].splice(+row.dataset.i,1); renderProposta(); return }
  if(a==="rmfoto"){ d.fotos.splice(+b.closest("[data-i]").dataset.i,1); renderProposta(); return }
  if(a==="salvar"||a==="pdf"){
    const w=a==="pdf"?window.open("about:blank","_blank"):null; b.disabled=true;
    try{ await salvaProposta(); if(w) w.location.href="/imprimir/proposta/"+encodeURIComponent(prop.pedidoId); toast("Proposta salva") }
    catch(err){ if(w) w.close(); $("#propMsg").textContent=err.message }
    finally{ b.disabled=false }
  }
});
$("#propBox").addEventListener("change",async e=>{
  if(!prop) return;
  if(e.target.id==="prop-foto"){ // várias de uma vez, até completar 8
    const todas=[...e.target.files], fs=todas.slice(0,Math.max(0,8-prop.d.fotos.length)); e.target.value=""; if(!fs.length) return; leProposta();
    try{ for(let i=0;i<fs.length;i++){ $("#propMsg").textContent=`Enviando foto ${i+1} de ${fs.length}…`; prop.d.fotos.push({id:await enviaImagem(fs[i]),legenda:""}) }
      $("#propMsg").textContent=todas.length>fs.length?"A proposta aceita até 8 fotos; as demais ficaram de fora.":"" }
    catch(err){ $("#propMsg").textContent=err.message }
    renderProposta(); return }
  if(e.target.dataset.pf==="somar"){ leProposta(); renderProposta() }
});

/* ---------- manutenção (uma lista por impressora) ---------- */
const MAN_PADRAO=[
  {id:"placa",nome:"Lavar a placa PEI com água e detergente",cada:30},
  {id:"bico",nome:"Limpar o bico e conferir se não está entupindo",cada:100},
  {id:"eixos",nome:"Limpar as hastes e trilhos dos eixos X e Y",cada:200},
  {id:"fuso",nome:"Lubrificar o fuso do eixo Z",cada:300},
  {id:"cooler",nome:"Limpar ventoinhas e dissipador do hotend",cada:300},
  {id:"correia",nome:"Conferir a tensão das correias",cada:500},
  {id:"hotend",nome:"Trocar o bico (hotend) por desgaste",cada:1500}
].map(t=>({...t,feitoH:0,feitoData:""}));
/* versão antiga: uma lista só em cfg.manutencao; serve de origem para a impressora 1 */
function manCfg(){ if(!cfg.manutencao||!Array.isArray(cfg.manutencao.tarefas)) cfg.manutencao={extraH:num(cfg.manutencao?.extraH),tarefas:clone(MAN_PADRAO)}; return cfg.manutencao }
let manSel=null;
const manImp=()=>impPorId(manSel)||impLista()[0];
function horasImpressas(imp){ imp=imp||manImp(); return num(imp.extraH)+num(imps.horas[imp.id]) }
function manTarefas(imp){ if(!Array.isArray(imp.tarefas)) imp.tarefas=clone(MAN_PADRAO); return imp.tarefas }
function manEstado(imp){ imp=imp||manImp(); const H=horasImpressas(imp); return manTarefas(imp).map(t=>{const desde=H-num(t.feitoH), cada=Math.max(1,num(t.cada)); return {...t,desde,cada,falta:cada-desde,venc:desde>=cada,perto:desde>=cada*0.85}}) }
const manPronto=()=>pedCarregado&&imps.carregado;
function atualizaBadgeMan(){ const n=manPronto()?impLista().reduce((s,i)=>s+manEstado(i).filter(t=>t.venc).length,0):0; const b=$("#badgeMan"); if(b){b.hidden=!n;b.textContent=n} }
function renderManutencao(){
  const lista=impLista(), imp=manImp(), H=horasImpressas(imp), ts=manEstado(imp), venc=ts.filter(t=>t.venc), prox=ts.filter(t=>!t.venc).sort((a,b)=>a.falta-b.falta)[0];
  $("#manImps").innerHTML=lista.length>1?lista.map(i=>{const v=manEstado(i).filter(t=>t.venc).length;return `<button class="chip${i.id===imp.id?" on":""}" data-msel="${esc(i.id)}">${esc(i.nome)}${v?` <b>${v}</b>`:""}</button>`}).join(""):"";
  $("#manTiles").innerHTML=`
    <div class="tile main"><span class="tl">Horas impressas${lista.length>1?` · ${esc(imp.nome)}`:""}</span><span class="tv num">${fmtH(H)||"0 min"}</span><span class="ts">impressões registradas${num(imp.extraH)>0?` + ${fmtH(num(imp.extraH))} anteriores`:""}</span></div>
    <div class="tile"><span class="tl">Tarefas vencidas</span><span class="tv num ${venc.length?"neg":""}">${venc.length}</span><span class="ts">${venc.length?"faça e marque como feito":"tudo em dia"}</span></div>
    <div class="tile"><span class="tl">Próxima</span><span class="tv sm">${prox?fmtH(prox.falta):"—"}</span><span class="ts clip">${prox?esc(prox.nome):""}</span></div>`;
  $("#manLista").innerHTML=`<div class="tablewrap"><table style="min-width:760px"><thead><tr><th>Tarefa</th><th class="n">A cada</th><th>Última vez</th><th style="width:200px">Situação</th><th></th></tr></thead><tbody>
    ${ts.map((t,i)=>{const pc=Math.max(0,Math.min(100,t.desde/t.cada*100));
      return `<tr data-mi="${i}"><td>${podeEditar()?`<input data-mf="nome" maxlength="120" value="${esc(t.nome)}" aria-label="Tarefa">`:esc(t.nome)}</td>
      <td class="n">${podeEditar()?`<div class="unit" style="width:110px;margin-left:auto"><input data-mf="cada" type="number" min="1" step="1" value="${esc(t.cada)}" aria-label="Intervalo"><span>h</span></div>`:t.cada+" h"}</td>
      <td>${t.feitoData?`<span class="num">${dataBRc(t.feitoData)}</span><div class="pcat">com ${fmtH(num(t.feitoH))||"0 h"} impressas</div>`:'<span class="pcat">ainda não registrada</span>'}</td>
      <td><div class="rbar"><i style="width:${pc}%" class="${t.venc?"low":""}"></i></div><span class="pill ${t.venc?"bad":t.perto?"warn":"good"}">${t.venc?`vencida há ${fmtH(-t.falta)||"0 min"}`:`faltam ${fmtH(t.falta)}`}</span></td>
      <td class="pact"><div class="row" style="gap:4px;justify-content:flex-end;flex-wrap:nowrap"><button class="btn sm ${t.venc?"primary":""} edit-only" data-ma2="feito">Fiz hoje</button><button class="btn sm ghost edit-only" data-ma2="rm" aria-label="Remover tarefa">✕</button></div></td></tr>`}).join("")}
    </tbody></table></div><div class="row" style="margin-top:10px"><button class="btn ghost edit-only" data-ma2="add" type="button">+ Tarefa</button><button class="btn ghost edit-only" data-ma2="padrao" type="button">Restaurar sugestões</button></div>`;
  $("#manExtraTot").textContent=num(imp.extraH)>0?`Já somadas: ${fmtH(num(imp.extraH))}`:"";
  atualizaBadgeMan();
}
$("#manImps").addEventListener("click",e=>{const b=e.target.closest("[data-msel]"); if(!b) return; manSel=b.dataset.msel; renderManutencao()});
$("#manLista").addEventListener("change",e=>{const el=e.target.closest("[data-mf]"); if(!el) return; const t=manTarefas(manImp())[+el.closest("[data-mi]").dataset.mi]; if(!t) return;
  if(el.dataset.mf==="cada") t.cada=Math.max(1,num(el.value)); else t.nome=el.value.trim()||t.nome; saveCfg(); renderManutencao()});
$("#manLista").addEventListener("click",e=>{const b=e.target.closest("[data-ma2]"); if(!b) return; const imp=manImp(), T=manTarefas(imp), H=+horasImpressas(imp).toFixed(2); const a=b.dataset.ma2;
  if(a==="add"){T.push({id:uid(),nome:"Nova tarefa",cada:100,feitoH:H,feitoData:hojeISO()})}
  else if(a==="padrao"){for(const p of MAN_PADRAO) if(!T.some(t=>t.id===p.id)) T.push({...p,feitoH:H,feitoData:hojeISO()})}
  else { const i=+b.closest("[data-mi]").dataset.mi;
    if(a==="feito"){T[i].feitoH=H;T[i].feitoData=hojeISO();toast("Manutenção registrada")}
    if(a==="rm") T.splice(i,1) }
  saveCfg(); renderManutencao()});
$("#btnManExtra").addEventListener("click",()=>{const v=num($("#manExtra").value); if(!(v>0)) return; const imp=manImp(); imp.extraH=+(num(imp.extraH)+v).toFixed(2); $("#manExtra").value=""; saveCfg(); renderManutencao(); toast(`${fmtH(v)} somadas em ${imp.nome}`)});

/* ---------- kits e cupons ---------- */
let kitForm=null, cupForm=null;
const kitsCfg=()=>Array.isArray(cfg.kits)?cfg.kits:(cfg.kits=[]);
const cupsCfg=()=>Array.isArray(cfg.cupons)?cfg.cupons:(cfg.cupons=[]);
const noCatalogo=p=>p&&p.catalogo&&num(p.precoCatalogo)>0;
function kitConta(k){
  const its=(k.itens||[]).map(i=>({...i,p:produtos.find(x=>x.id===i.produto_id)}));
  const avulso=its.reduce((s,i)=>s+num(i.q)*(i.p?num(i.p.precoCatalogo)||num(i.p.precoVenda):0),0);
  const custo=its.reduce((s,i)=>s+num(i.q)*(i.p?calc(i.p).custo:0),0);
  const cd=canalDireto(); const l=cd?lucroCanal(num(k.preco),custo,cd,cfg.impostoPct).lucro:num(k.preco)-custo;
  return {its,avulso,custo,lucro:l,fora:its.some(i=>!noCatalogo(i.p))};
}
function itemDeKit(k,canal,q){
  let custo=0,horas=0; const fil={};
  for(const c of k.itens||[]){const p=produtos.find(x=>x.id===c.produto_id); if(!p) continue; const b=itemDeProduto(p,canal,1);
    custo+=b.custo_unit*num(c.q); horas+=b.horas_unit*num(c.q); for(const f of b.fil) fil[f.filId]=(fil[f.filId]||0)+f.g*num(c.q)}
  return {produto_id:null,kit_id:k.id,descricao:"Kit "+k.nome,quantidade:q||1,preco_unit:num(k.preco),custo_unit:+custo.toFixed(2),horas_unit:+horas.toFixed(4),
    personalizacao:"Contém: "+(k.itens||[]).map(c=>`${c.q}× ${produtos.find(x=>x.id===c.produto_id)?.nome||"?"}`).join(", "),doEstoque:false,
    fil:Object.entries(fil).map(([filId,g])=>({filId,g:+g.toFixed(2)})),componentes:(k.itens||[]).map(c=>({produto_id:c.produto_id,q:num(c.q)}))};
}
function renderKits(){
  const ks=kitsCfg();
  $("#kitLista").innerHTML=ks.length?`<div class="tablewrap"><table style="min-width:760px"><thead><tr><th>Kit</th><th class="n">Preço</th><th class="n">Avulso</th><th class="n">Lucro</th><th>Status</th><th></th></tr></thead><tbody>
    ${ks.map((k,i)=>{const c=kitConta(k);const eco=c.avulso>0?1-num(k.preco)/c.avulso:0;
      return `<tr data-ki="${i}"><td><div class="pname">${esc(k.nome)}</div><div class="pcat">${c.its.map(x=>`${x.q}× ${esc(x.p?.nome||"produto removido")}`).join(", ")}</div></td>
      <td class="n">${brl(num(k.preco))}</td><td class="n">${brl(c.avulso)}${eco>0?`<div class="pcat">${pct(eco)} de desconto</div>`:""}</td>
      <td class="n ${c.lucro<0?"neg":""}">${brl(c.lucro)}</td>
      <td>${!k.ativo?'<span class="pill">pausado</span>':c.fora?'<span class="pill warn" title="Algum produto do kit não está no catálogo com preço">fora do catálogo</span>':'<span class="pill good">no catálogo</span>'}</td>
      <td class="pact"><button class="btn sm ghost edit-only" data-ka="edit">Editar</button> <button class="btn sm ghost edit-only" data-ka="del">Excluir</button></td></tr>`}).join("")}</tbody></table></div>`
    :`<div class="card empty"><h2>Nenhum kit ainda</h2><p>Exemplos que vendem bem: kit de 3 chaveiros, kit organizador de mesa, kit presente com vaso + porta-retrato.</p></div>`;
  const cs=cupsCfg(); const usos=cod=>pedidos.filter(p=>p.cupom===cod&&!["cancelado","recusado"].includes(p.status)).length;
  const esgotado=c=>num(c.limite)>0&&pedCarregado&&usos(c.codigo)>=num(c.limite);
  $("#cupLista").innerHTML=cs.length?`<div class="tablewrap"><table style="min-width:680px"><thead><tr><th>Código</th><th>Desconto</th><th>Regras</th><th class="n">Usos</th><th>Status</th><th></th></tr></thead><tbody>
    ${cs.map((c,i)=>{const venc=c.validade&&c.validade<hojeISO();
      return `<tr data-ci="${i}"><td class="num"><b>${esc(c.codigo)}</b></td><td>${c.tipo==="valor"?brl(num(c.valor)):num(c.valor)+"%"}</td>
      <td class="pcat">${[num(c.minimo)>0?`a partir de ${brl(num(c.minimo))}`:"",c.validade?`até ${dataBRc(c.validade)}`:"",num(c.limite)>0?`até ${Math.round(num(c.limite))} usos`:"",c.umPorCliente?"1 por cliente":""].filter(Boolean).join(" · ")||"sem limite"}</td>
      <td class="n num">${pedCarregado?usos(c.codigo)+(num(c.limite)>0?"/"+Math.round(num(c.limite)):""):"—"}</td>
      <td>${!c.ativo?'<span class="pill">pausado</span>':venc?'<span class="pill bad">vencido</span>':esgotado(c)?'<span class="pill bad">esgotado</span>':'<span class="pill good">ativo</span>'}</td>
      <td class="pact"><button class="btn sm ghost" data-ca="link" title="Link do catálogo com o cupom já preenchido">Link</button> <button class="btn sm ghost edit-only" data-ca="edit">Editar</button> <button class="btn sm ghost edit-only" data-ca="del">Excluir</button></td></tr>`}).join("")}</tbody></table></div>`
    :`<div class="card empty"><h2>Nenhum cupom ainda</h2><p>Ex.: <b>BEMVINDO10</b> com 10% para a primeira compra, ou <b>FRETEGRATIS</b> com R$ 15 de desconto acima de R$ 100.</p></div>`;
}
function abreKit(i){
  const k=i==null?{id:uid(),nome:"",descricao:"",preco:"",ativo:true,itens:[{produto_id:produtos.find(noCatalogo)?.id||"",q:1}]}:clone(kitsCfg()[i]);
  kitForm={i,k}; desenhaKit();
}
function desenhaKit(){
  const {k}=kitForm, box=$("#kitForm"); box.hidden=false;
  const ps=produtos.slice().sort((a,b)=>(noCatalogo(b)-noCatalogo(a))||a.nome.localeCompare(b.nome));
  const c=kitConta(k);
  box.innerHTML=`<div class="row spread"><h3>${kitForm.i==null?"Novo kit":"Editar kit"}</h3><button class="btn ghost" data-kf="fechar" type="button">Fechar</button></div>
    <div class="fields"><label class="f">Nome do kit<input id="kf-nome" maxlength="100" placeholder="Ex.: Trio de chaveiros" value="${esc(k.nome)}"></label>
      <label class="f">Preço do kit<div class="unit pre"><span>R$</span><input id="kf-preco" type="number" min="0" step="0.01" value="${esc(k.preco)}"></div></label>
      <label class="f wide">Descrição<input id="kf-desc" maxlength="300" placeholder="Ex.: Escolha as cores no WhatsApp" value="${esc(k.descricao)}"></label></div>
    <div class="stack" style="gap:8px" id="kfItens">${k.itens.map((it,j)=>`<div class="fil-line" data-kj="${j}"><select aria-label="Produto">${ps.map(p=>`<option value="${esc(p.id)}"${p.id===it.produto_id?" selected":""}>${esc(p.nome)}${noCatalogo(p)?` · ${brl(num(p.precoCatalogo))}`:" (fora do catálogo)"}</option>`).join("")}</select>
      <div class="unit"><input type="number" min="1" step="1" value="${esc(it.q)}" aria-label="Quantidade"><span>un.</span></div><button type="button" class="btn ghost" data-kf="rm" ${k.itens.length<2?"disabled":""} aria-label="Remover">✕</button></div>`).join("")}</div>
    <div class="row"><button type="button" class="btn ghost" data-kf="add">+ Produto</button><label class="chk"><input type="checkbox" id="kf-ativo"${k.ativo?" checked":""}> Mostrar no catálogo</label></div>
    <div class="row" id="kfResumo" style="gap:18px">${kitResumo(c,k)}</div>
    ${c.fora?`<p class="note" style="margin:0">Algum produto não está no catálogo com preço. O kit só aparece no catálogo quando todos os produtos estiverem lá.</p>`:""}
    <div class="row"><button class="btn primary" data-kf="salvar" type="button">Salvar kit</button><span class="note" id="kfMsg"></span></div>`;
}
const kitResumo=(c,k)=>`<span>Avulso <b class="num">${brl(c.avulso)}</b></span><span>Custo <b class="num">${brl(c.custo)}</b></span><span>Lucro na venda direta <b class="num ${c.lucro<0?"neg":"pos"}">${brl(c.lucro)}</b></span>${c.avulso>0&&num(k.preco)>0?`<span>Desconto para o cliente <b class="num">${pct(1-num(k.preco)/c.avulso)}</b></span>`:""}`;
function leKit(){ const k=kitForm.k; k.nome=$("#kf-nome").value.trim(); k.preco=$("#kf-preco").value===""?"":num($("#kf-preco").value); k.descricao=$("#kf-desc").value.trim(); k.ativo=$("#kf-ativo").checked;
  document.querySelectorAll("#kfItens [data-kj]").forEach((el,j)=>{k.itens[j]={produto_id:el.querySelector("select").value,q:Math.max(1,Math.round(num(el.querySelector("input").value)||1))}}) }
$("#kitForm").addEventListener("input",()=>{if(!kitForm)return;leKit();$("#kfResumo").innerHTML=kitResumo(kitConta(kitForm.k),kitForm.k)});
$("#kitForm").addEventListener("change",()=>{if(!kitForm)return;leKit();$("#kfResumo").innerHTML=kitResumo(kitConta(kitForm.k),kitForm.k)});
$("#kitForm").addEventListener("click",e=>{const b=e.target.closest("[data-kf]"); if(!b||!kitForm) return; const a=b.dataset.kf;
  if(a==="fechar"){kitForm=null;$("#kitForm").hidden=true;return}
  leKit();
  if(a==="add"){kitForm.k.itens.push({produto_id:produtos.find(noCatalogo)?.id||produtos[0]?.id||"",q:1});desenhaKit()}
  if(a==="rm"){kitForm.k.itens.splice(+b.closest("[data-kj]").dataset.kj,1);desenhaKit()}
  if(a==="salvar"){const k=kitForm.k;
    if(!k.nome){$("#kfMsg").textContent="Dê um nome ao kit.";return} if(!(num(k.preco)>0)){$("#kfMsg").textContent="Informe o preço do kit.";return}
    if(kitForm.i==null) kitsCfg().push(k); else kitsCfg()[kitForm.i]=k;
    kitForm=null;$("#kitForm").hidden=true;saveCfg();renderKits();toast("Kit salvo")}
});
$("#btnNovoKit").addEventListener("click",()=>{if(!produtos.length){toast("Cadastre produtos primeiro");return}abreKit(null)});
$("#kitLista").addEventListener("click",e=>{const b=e.target.closest("[data-ka]"); if(!b) return; const i=+b.closest("[data-ki]").dataset.ki;
  if(b.dataset.ka==="edit") abreKit(i);
  if(b.dataset.ka==="del") b.outerHTML=`<span class="confirm">Excluir? <button class="btn sm danger" data-ka="delok">Excluir</button></span>`;
  if(b.dataset.ka==="delok"){kitsCfg().splice(i,1);saveCfg();renderKits()}});
function abreCupom(i){
  const c=i==null?{id:uid(),codigo:"",tipo:"pct",valor:10,minimo:"",validade:"",ativo:true}:clone(cupsCfg()[i]);
  cupForm={i}; const box=$("#cupForm"); box.hidden=false;
  box.innerHTML=`<div class="row spread"><h3>${i==null?"Novo cupom":"Editar cupom"}</h3><button class="btn ghost" data-cf="fechar" type="button">Fechar</button></div>
    <div class="fields"><label class="f">Código<span class="hint">Sem espaços. Ex.: BEMVINDO10</span><input id="cf-cod" maxlength="30" autocapitalize="characters" value="${esc(c.codigo)}"></label>
      <label class="f">Tipo<select id="cf-tipo"><option value="pct"${c.tipo!=="valor"?" selected":""}>Porcentagem (%)</option><option value="valor"${c.tipo==="valor"?" selected":""}>Valor fixo (R$)</option></select></label>
      <label class="f">Desconto<input id="cf-valor" type="number" min="0" step="0.01" value="${esc(c.valor)}"></label>
      <label class="f">Pedido mínimo<span class="hint">Opcional</span><div class="unit pre"><span>R$</span><input id="cf-min" type="number" min="0" step="0.01" value="${esc(c.minimo)}"></div></label>
      <label class="f">Válido até<span class="hint">Opcional</span><input id="cf-val" type="date" value="${esc(c.validade)}"></label>
      <label class="f">Limite de usos<span class="hint">Opcional. Ex.: 20 primeiros pedidos</span><input id="cf-lim" type="number" min="0" step="1" value="${esc(c.limite||"")}"></label></div>
    <div class="row"><label class="chk"><input type="checkbox" id="cf-ativo"${c.ativo?" checked":""}> Ativo</label><label class="chk"><input type="checkbox" id="cf-um"${c.umPorCliente?" checked":""}> Só 1 vez por cliente (pelo WhatsApp)</label><button class="btn primary" data-cf="salvar" type="button">Salvar cupom</button><span class="note" id="cfMsg"></span></div>`;
  cupForm.c=c;
}
$("#cupForm").addEventListener("click",e=>{const b=e.target.closest("[data-cf]"); if(!b||!cupForm) return;
  if(b.dataset.cf==="fechar"){cupForm=null;$("#cupForm").hidden=true;return}
  const c=cupForm.c; c.codigo=$("#cf-cod").value.toUpperCase().replace(/\s+/g,""); c.tipo=$("#cf-tipo").value; c.valor=num($("#cf-valor").value);
  c.minimo=$("#cf-min").value===""?"":num($("#cf-min").value); c.validade=$("#cf-val").value; c.ativo=$("#cf-ativo").checked;
  c.limite=Math.max(0,Math.round(num($("#cf-lim").value)))||""; c.umPorCliente=$("#cf-um").checked;
  if(!/^[A-Z0-9_-]{3,30}$/.test(c.codigo)){$("#cfMsg").textContent="Use de 3 a 30 letras ou números, sem espaços.";return}
  if(cupsCfg().some((x,j)=>x.codigo===c.codigo&&j!==cupForm.i)){$("#cfMsg").textContent="Já existe um cupom com esse código.";return}
  if(!(c.valor>0)||(c.tipo==="pct"&&c.valor>90)){$("#cfMsg").textContent=c.tipo==="pct"?"Use um desconto entre 1% e 90%.":"Informe o valor do desconto.";return}
  if(cupForm.i==null) cupsCfg().push(c); else cupsCfg()[cupForm.i]=c;
  cupForm=null;$("#cupForm").hidden=true;saveCfg();renderKits();toast("Cupom salvo")});
$("#btnNovoCupom").addEventListener("click",()=>abreCupom(null));
$("#cupLista").addEventListener("click",e=>{const b=e.target.closest("[data-ca]"); if(!b) return; const i=+b.closest("[data-ci]").dataset.ci;
  if(b.dataset.ca==="edit") abreCupom(i);
  if(b.dataset.ca==="link"){const u=location.origin+"/?cupom="+encodeURIComponent(cupsCfg()[i].codigo);navigator.clipboard.writeText(u).then(()=>toast("Link com cupom copiado"),()=>toast(u))}
  if(b.dataset.ca==="del") b.outerHTML=`<span class="confirm">Excluir? <button class="btn sm danger" data-ca="delok">Excluir</button></span>`;
  if(b.dataset.ca==="delok"){cupsCfg().splice(i,1);saveCfg();renderKits()}});

/* ---------- lembretes (cobrança e retorno) ---------- */
let cobrancas=[], clientesHoje=[];
function lembretesHtml(){
  const out=[]; const loja=cfg.loja.nome||"nossa loja";
  if(cobrancas.length) out.push(`<div class="card stack"><div class="row spread"><h3>Pagamentos pendentes <span class="pill bad">${cobrancas.length}</span></h3><button class="btn sm" data-hg="financeiro">Financeiro</button></div><ul class="hlist">
    ${cobrancas.slice(0,8).map(c=>{const dias=-diasAte(c.data); const msg=`Olá, ${(c.cliente||"").split(" ")[0]}! Tudo bem? Passando para lembrar do pagamento de ${brl(c.valor)} referente a ${c.descricao}${c.numero?` (pedido #${c.numero})`:""} da ${loja}.${cfg.loja.pagamento?`\nPagamento: ${cfg.loja.pagamento}`:""}\n\nQualquer dúvida, estou à disposição.`;
      return `<li><span>${esc(c.cliente||"Sem nome")} <span class="pcat">· ${esc(c.descricao)} · ${dias<=0?"hoje":`há ${dias} ${dias===1?"dia":"dias"}`}</span></span><span class="row" style="gap:6px;flex-wrap:nowrap"><b class="num">${brl(c.valor)}</b>${c.whatsapp?`<a class="btn sm" target="_blank" rel="noopener" href="${esc(waLink(c.whatsapp,msg))}">Cobrar</a>`:""}</span></li>`}).join("")}</ul>
    ${cobrancas.some(c=>!c.whatsapp)?`<p class="note" style="margin:0">Vendas sem WhatsApp cadastrado não têm botão de cobrar.</p>`:""}</div>`);
  const dispensados=lerDispensa();
  const volta=clientesHoje.filter(c=>c.whatsapp&&c.compras>0&&c.ultima).map(c=>({...c,dias:-diasAte(c.ultima)}))
    .filter(c=>c.dias>=30&&c.dias<=240&&!(dispensados[c.whatsapp]&&diasAte(dispensados[c.whatsapp])>-30)).sort((a,b)=>b.total-a.total).slice(0,5);
  if(volta.length) out.push(`<div class="card stack"><div class="row spread"><h3>Clientes para chamar de volta</h3><button class="btn sm" data-hg="clientes">Todos os clientes</button></div>
    <p class="note" style="margin:0">Compraram há mais de um mês. Uma mensagem com uma novidade costuma trazer uma compra nova.</p><ul class="hlist">
    ${volta.map(c=>{const msg=`Olá, ${c.nome.split(" ")[0]}! Aqui é da ${loja}. Obrigado de novo pela última compra! Fizemos peças novas e lembrei de você. Quer que eu mande umas fotos?${location.origin?`\nCatálogo: ${location.origin}/`:""}`;
      return `<li data-vz="${esc(c.whatsapp)}"><span>${esc(c.nome)} <span class="pcat">· gastou ${brl(c.total)} · última compra há ${c.dias} dias</span></span><span class="row" style="gap:6px;flex-wrap:nowrap"><a class="btn sm" target="_blank" rel="noopener" data-hv="chamei" href="${esc(waLink(c.whatsapp,msg))}">Chamar</a><button class="btn sm ghost" data-hv="nao" type="button">Agora não</button></span></li>`}).join("")}</ul></div>`);
  const varias=impLista().length>1;
  const venc=manPronto()?impLista().flatMap(i=>manEstado(i).filter(t=>t.venc).map(t=>({...t,imp:i}))):[];
  if(venc.length) out.push(`<div class="card stack"><div class="row spread"><h3>Manutenção ${varias?"das impressoras":"da impressora"}</h3><button class="btn sm" data-hg="manutencao">Ver manutenção</button></div><ul class="hlist">${venc.map(t=>`<li><span>${varias?`<b>${esc(t.imp.nome)}</b> · `:""}${esc(t.nome)}</span><span class="pill bad">vencida há ${fmtH(-t.falta)||"0 min"}</span></li>`).join("")}</ul></div>`);
  return out.join("");
}
function lerDispensa(){ try{ return JSON.parse(localStorage.getItem("prec3d.chamados")||"{}")||{} }catch(e){ return {} } }
function dispensa(zap){ const d=lerDispensa(); d[zap]=hojeISO(); try{ localStorage.setItem("prec3d.chamados",JSON.stringify(d)) }catch(e){} }
$("#hojeBox").addEventListener("click",e=>{const b=e.target.closest("[data-hv]"); if(!b) return; const li=b.closest("[data-vz]"); if(!li) return;
  dispensa(li.dataset.vz); setTimeout(()=>{ if(tab==="hoje") renderHoje() },b.dataset.hv==="chamei"?600:0)});

/* ---------- tema claro / escuro ---------- */
function aplicaTema(t){ document.documentElement.dataset.theme=t; const b=$("#btnTema"); if(b) b.setAttribute("aria-checked",String(t==="dark")); }
(()=>{ let t="light"; try{ t=localStorage.getItem("prec3d.tema")||"light" }catch(e){} aplicaTema(t==="dark"?"dark":"light") })();
$("#btnTema").addEventListener("click",()=>{ const t=document.documentElement.dataset.theme==="dark"?"light":"dark"; aplicaTema(t); try{localStorage.setItem("prec3d.tema",t)}catch(e){} if(tab==="financeiro"&&fin) renderFinChart() });

/* ---------- instalar como app ---------- */
let pedidoInstalar=null;
window.addEventListener("beforeinstallprompt",e=>{e.preventDefault();pedidoInstalar=e;$("#btnInstalar").hidden=false});
window.addEventListener("appinstalled",()=>{pedidoInstalar=null;$("#btnInstalar").hidden=true;toast("App instalado")});
$("#btnInstalar").addEventListener("click",async()=>{ if(!pedidoInstalar) return; pedidoInstalar.prompt(); try{await pedidoInstalar.userChoice}catch(e){} pedidoInstalar=null; $("#btnInstalar").hidden=true });
if("serviceWorker" in navigator) window.addEventListener("load",()=>navigator.serviceWorker.register("/sw.js").catch(()=>{}));

function showAuth(){
  $("#appScreen").hidden=true; $("#authScreen").hidden=false;
  $("#authLoading").hidden=true;
  api("GET","/api/estado").then(e=>{
    $("#formSetup").hidden=e.temUsuarios; $("#formLogin").hidden=!e.temUsuarios;
    (e.temUsuarios?$("#lg-usuario"):$("#st-nome")).focus();
  }).catch(err=>{$("#authLoading").hidden=false;$("#authLoading").textContent=err.message});
}
async function showApp(){
  $("#authScreen").hidden=true; $("#appScreen").hidden=false;
  document.body.classList.toggle("ro",!podeEditar());
  $("#tab-usuarios").hidden=me.papel!=="admin";
  $("#tab-sis-cipa").hidden=$("#tab-sis-canal").hidden=$("#tab-sis-sgi").hidden=me.papel!=="admin"; // sistemas vendidos: só administrador
  renderUserChip();
  let t=null; try{t=localStorage.getItem("prec3d.tab")}catch(e){}
  $("#bkCard").hidden=me.papel!=="admin";
  if(!t||t==="novo"||(t==="usuarios"&&me.papel!=="admin")||!$("#p-"+t)) t="hoje";
  setTab(t);
  await carregaDados();
  abrePedidoDaUrl();
}
async function carregaDados(){
  try{
    const [c,ps]=await Promise.all([api("GET","/api/config"),api("GET","/api/produtos")]);
    cfg=mergeCfg(c); produtos=ps.filter(p=>p&&p.nome); carregado=true; refreshAll();
    if(cfg.loja.logo) $("#brandLogo").src="/fotos/"+encodeURIComponent(cfg.loja.logo);
    if(tab==="hoje") renderHoje();
    if(pedCarregado) recalcCatalogo(); else api("GET","/api/pedidos").then(ps=>{pedidos=ps;pedCarregado=true;atualizaBadge();recalcCatalogo()}).catch(()=>{});
  }catch(e){ if(e.status!==401) toast(e.message) }
}
$("#formLogin").addEventListener("submit",async e=>{
  e.preventDefault(); $("#lgErr").textContent="";
  const btn=e.submitter; if(btn) btn.disabled=true;
  const lembrar=$("#lg-lembrar").checked; try{ localStorage.setItem("p3d.lembrar",lembrar?"1":"0") }catch(e){}
  if(btn) btn.textContent="Entrando…";
  try{ const r=await api("POST","/api/login",{usuario:$("#lg-usuario").value.trim(),senha:$("#lg-senha").value,lembrar}); me=r.usuario;
    await showApp(); setTimeout(()=>{ $("#lg-senha").value="" },3000) } // a senha fica uns segundos para o navegador oferecer "salvar senha"
  catch(err){ $("#lgErr").textContent=err.message; $("#lg-senha").select() }
  finally{ if(btn){ btn.disabled=false; btn.textContent="Entrar" } }
});
// mostrar/esconder a senha e lembrar a escolha do "Lembrar de mim" neste aparelho
$("#lgVer").addEventListener("click",()=>{ const i=$("#lg-senha"), ver=i.type==="password"; i.type=ver?"text":"password"; $("#lgVer").setAttribute("aria-pressed",ver); $("#lgVer").setAttribute("aria-label",ver?"Esconder senha":"Mostrar senha"); i.focus() });
try{ if(localStorage.getItem("p3d.lembrar")==="0") $("#lg-lembrar").checked=false }catch(e){}
$("#formSetup").addEventListener("submit",async e=>{
  e.preventDefault(); $("#stErr").textContent="";
  if($("#st-senha").value!==$("#st-senha2").value){$("#stErr").textContent="As duas senhas não são iguais.";return}
  try{ const r=await api("POST","/api/primeiro-acesso",{nome:$("#st-nome").value.trim(),usuario:$("#st-usuario").value.trim(),senha:$("#st-senha").value}); me=r.usuario; await showApp() }
  catch(err){ $("#stErr").textContent=err.message }
});
$("#formSenha").addEventListener("submit",async e=>{
  e.preventDefault(); const m=$("#msMsg");
  if($("#ms-nova").value!==$("#ms-nova2").value){m.textContent="As duas senhas novas não são iguais.";return}
  try{ await api("POST","/api/minha-senha",{atual:$("#ms-atual").value,nova:$("#ms-nova").value}); e.target.reset(); m.textContent="Senha trocada. Outros aparelhos conectados foram desconectados." }
  catch(err){ m.textContent=err.message }
});

/* ---------- usuários ---------- */
let usuarios=[];
async function carregaUsuarios(){
  if(!me||me.papel!=="admin") return;
  try{ usuarios=await api("GET","/api/usuarios"); renderUsuarios() }catch(e){ toast(e.message) }
}
const dataBR=s=>s?new Date(s.replace(" ","T")+"Z").toLocaleString("pt-BR",{dateStyle:"short",timeStyle:"short"}):"nunca";
function renderUsuarios(){
  $("#listaUsuarios").innerHTML=`<div class="tablewrap"><table style="min-width:640px"><thead><tr><th>Nome</th><th>Usuário</th><th>Acesso</th><th>Último acesso</th><th></th></tr></thead><tbody>
  ${usuarios.map(u=>`<tr data-uid="${u.id}">
    <td class="pname">${esc(u.nome)}${u.id===me.id?' <span class="pill acc">você</span>':""}</td>
    <td class="num">${esc(u.usuario)}</td>
    <td><select id="pp-${u.id}" data-papel style="width:auto" ${u.id===me.id?"disabled":""}>${Object.entries(PAPEL_NOME).map(([k,v])=>`<option value="${k}"${k===u.papel?" selected":""}>${v}</option>`).join("")}</select></td>
    <td class="num" style="font-size:13px">${esc(dataBR(u.ultimo_login))}</td>
    <td style="white-space:nowrap;text-align:right" class="uact">
      <button class="btn ghost" data-uact="senha">Nova senha</button>
      ${u.id===me.id?"":'<button class="btn ghost" data-uact="del">Excluir</button>'}</td></tr>`).join("")}
  </tbody></table></div>`;
}
$("#listaUsuarios").addEventListener("change",async e=>{
  const s=e.target.closest("[data-papel]"); if(!s) return;
  const id=+s.closest("[data-uid]").dataset.uid;
  try{ await api("PATCH","/api/usuarios/"+id,{papel:s.value}); toast("Acesso alterado") }catch(err){ toast(err.message) }
  carregaUsuarios();
});
$("#listaUsuarios").addEventListener("click",async e=>{
  const b=e.target.closest("[data-uact]"); if(!b) return;
  const tr=b.closest("[data-uid]"), id=+tr.dataset.uid, u=usuarios.find(x=>x.id===id), cell=tr.querySelector(".uact");
  const a=b.dataset.uact;
  if(a==="senha"){
    cell.innerHTML=`<span class="confirm"><input type="password" id="np-${id}" placeholder="Nova senha (8+)" minlength="8" style="width:170px" autocomplete="new-password"><button class="btn primary" data-uact="senhaok">Salvar</button><button class="btn ghost" data-uact="cancel">Cancelar</button></span>`;
    cell.querySelector("input").focus();
  }
  if(a==="senhaok"){
    const v=cell.querySelector("input").value;
    try{ await api("PATCH","/api/usuarios/"+id,{senha:v}); toast("Senha de "+u.nome+" alterada"); renderUsuarios() }catch(err){ toast(err.message) }
  }
  if(a==="del") cell.innerHTML=`<span class="confirm">Excluir ${esc(u.nome)}? <button class="btn danger" data-uact="delok">Excluir</button><button class="btn ghost" data-uact="cancel">Manter</button></span>`;
  if(a==="delok"){ try{ await api("DELETE","/api/usuarios/"+id); toast("Usuário excluído") }catch(err){ toast(err.message) } carregaUsuarios() }
  if(a==="cancel") renderUsuarios();
});
$("#formUser").addEventListener("submit",async e=>{
  e.preventDefault(); const m=$("#nuMsg");
  try{
    await api("POST","/api/usuarios",{nome:$("#nu-nome").value.trim(),usuario:$("#nu-usuario").value.trim(),senha:$("#nu-senha").value,papel:$("#nu-papel").value});
    m.textContent="Pessoa adicionada. Passe o usuário e a senha inicial para ela."; e.target.reset(); carregaUsuarios();
  }catch(err){ m.textContent=err.message }
});

async function boot(){
  try{const s=localStorage.getItem("prec3d.sort");if(s)$("#sortBy").value=s}catch(e){}
  renderTrends();
  try{
    const e=await api("GET","/api/estado");
    if(e.usuario){ me=e.usuario; await showApp() } else showAuth();
  }catch(err){ $("#authScreen").hidden=false; $("#authLoading").textContent=err.message }
}
document.addEventListener("visibilitychange",()=>{ if(!document.hidden&&me&&!draft) carregaDados() });
/* menu ⋯ da lista: fica por cima da tabela (que tem rolagem) e fecha ao clicar fora */
document.addEventListener("toggle",e=>{
  const d=e.target; if(!d.matches||!d.matches("details.mais")||!d.open) return;
  document.querySelectorAll("details.mais[open]").forEach(x=>{ if(x!==d) x.removeAttribute("open") });
  const r=d.querySelector("summary").getBoundingClientRect(), m=d.querySelector(".menu");
  m.style.position="fixed"; m.style.right="auto"; m.style.top=Math.min(r.bottom+4,innerHeight-m.offsetHeight-8)+"px"; m.style.left=Math.max(8,r.right-m.offsetWidth)+"px";
},true);
document.addEventListener("click",e=>{ if(!e.target.closest("details.mais")) document.querySelectorAll("details.mais[open]").forEach(x=>x.removeAttribute("open")) });
window.addEventListener("scroll",()=>document.querySelectorAll("details.mais[open]").forEach(x=>x.removeAttribute("open")),true);

$("#pedForm").addEventListener("close",()=>{ pedForm=null; $("#pedForm").innerHTML="" }); // Esc também fecha a caixa do pedido
// ferramentas do painel usadas pela área Links (links-painel.js), que fica em arquivo separado
window.painel={api,toast,esc,brl,enviaImagem,enviaBlob,podeEditar,abreTab:t=>setTab(t)};
boot();
})();
