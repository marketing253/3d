// Contratos dos sistemas vendidos pela 8ON (Urna CIPA, Canal de Denúncia e SGI) em PDF.
// Texto-modelo de licença de uso (SaaS); os dados da 8ON vêm de Sistemas → Dados da 8ON no painel.
// Revise com o seu contador ou advogado antes de usar em escala.
const PDFDocument = require("pdfkit");
const crypto = require("crypto");

const brl = v => "R$ " + Number(v || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dataBR = d => (d || "").slice(0, 10).split("-").reverse().join("/");
const docFmt = d => {
  const x = String(d || "").replace(/\D/g, "");
  if (x.length === 14) return x.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
  if (x.length === 11) return x.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4");
  return x;
};
const LINHA = "____________________";
const CICLO = { mensal: ["mensal", "por mês", 1], anual: ["anual", "por ano", 12], evento: ["por eleição", "por eleição", 12] };

const PRAZO_MINIMO = 12;   // meses de fidelidade em todos os contratos (Urna CIPA, Canal de Denúncia e SGI)
const MULTA_PADRAO = 50;  // % sobre as mensalidades que faltam, se o cliente sair antes (muda em Sistemas → Dados da 8ON)
const multaPct = ctd => { const v = Number(ctd?.multaPct); return Number.isFinite(v) && v >= 0 && v <= 100 && ctd?.multaPct !== "" && ctd?.multaPct != null ? Math.round(v) : MULTA_PADRAO; };
const UNID = ["zero", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez", "onze", "doze", "treze", "catorze", "quinze", "dezesseis", "dezessete", "dezoito", "dezenove"];
const DEZ = ["", "", "vinte", "trinta", "quarenta", "cinquenta", "sessenta", "setenta", "oitenta", "noventa"];
const multaExtenso = n => n === 100 ? "cem" : n < 20 ? UNID[n] : DEZ[Math.floor(n / 10)] + (n % 10 ? " e " + UNID[n % 10] : "");

const OBJETO = {
  cipa: {
    titulo: "CONTRATO DE LICENÇA DE USO DA URNA ELETRÔNICA DA CIPA",
    nome: "Urna Eletrônica da CIPA", art: "da",
    descricao: "sistema on-line de votação para a eleição dos representantes dos empregados na Comissão Interna de Prevenção de Acidentes e de Assédio (CIPA), conforme a NR-5, com cadastro de eleitores e candidatos, cédula eletrônica, apuração e relatório do resultado",
    especificas: [
      "A condução do processo eleitoral (edital, prazos, inscrições, comissão eleitoral, posse e guarda da documentação exigida pela NR-5) é de responsabilidade da CONTRATANTE. A CONTRATADA fornece a ferramenta de votação e apuração.",
      "A CONTRATANTE é responsável pela exatidão da lista de eleitores e de candidatos cadastrada no sistema.",
      "O voto é registrado sem vínculo com a identidade do eleitor no resultado. A CONTRATADA não altera, consulta ou divulga votos.",
    ],
  },
  canal: {
    titulo: "CONTRATO DE LICENÇA DE USO DO CANAL DE DENÚNCIA",
    nome: "Canal de Denúncia", art: "do",
    descricao: "sistema on-line de recebimento e acompanhamento de denúncias e relatos, com opção de anonimato e protocolo de acompanhamento, que atende ao canal de denúncias previsto na Lei nº 14.457/2022 para a prevenção e o combate ao assédio sexual e a outras formas de violência no trabalho",
    especificas: [
      "A apuração das denúncias, as medidas adotadas e a comunicação com os denunciantes são de responsabilidade exclusiva da CONTRATANTE e dos usuários que ela cadastrar.",
      "A CONTRATADA não acessa o conteúdo das denúncias, salvo por pedido expresso da CONTRATANTE para suporte técnico ou por ordem judicial.",
      "O sistema preserva o anonimato de quem escolher não se identificar. A CONTRATANTE se compromete a não tentar identificar denunciantes anônimos e a não praticar retaliação.",
    ],
  },
  sgi: {
    titulo: "CONTRATO DE LICENÇA DE USO DO SISTEMA DE GESTÃO INTEGRADA (SGI)",
    nome: "Sistema de Gestão Integrada (SGI)", art: "do",
    descricao: "sistema on-line de apoio à gestão da qualidade, da saúde e segurança no trabalho e do meio ambiente, com controle de documentos (lista mestra, revisões, aprovação e ciência de leitura), registro e tratamento de não conformidades e reclamações, planos de ação, indicadores com metas, auditorias, agenda, riscos e oportunidades, fornecedores e mapa de processos",
    especificas: [
      "A gestão do sistema de gestão da CONTRATANTE (política, objetivos, processos, análise crítica, auditorias e tratamento das não conformidades) e a eventual certificação em normas como ISO 9001, ISO 14001, ISO 45001 ou ISO 39001 são de responsabilidade exclusiva da CONTRATANTE. A CONTRATADA fornece a ferramenta e não garante a obtenção nem a manutenção de certificação.",
      "O conteúdo cadastrado no sistema (documentos, registros, indicadores, evidências e anexos) é da CONTRATANTE, que responde pela sua exatidão, pela sua aprovação e pelo controle de quem tem acesso a cada informação.",
      "A CONTRATADA não acessa os documentos e registros da CONTRATANTE, salvo por pedido expresso da CONTRATANTE para suporte técnico ou por ordem judicial.",
      "O espaço para arquivos é de uso razoável para documentos do sistema de gestão. Volumes muito acima do comum (por exemplo, vídeos em grande quantidade) podem ser objeto de ajuste de valor, combinado previamente com a CONTRATANTE.",
    ],
  },
};

/**
 * @param {"cipa"|"canal"|"sgi"} s
 * @param {{nome:string, endereco:string, slug:string}} cliente  dados do sistema
 * @param {object} com  dados comerciais e de cobrança (razao, doc, emailCob, cep, rua, numero, bairro, cidade, uf, valor, ciclo)
 * @param {object} ctd  dados da 8ON (razao, cnpj, endereco, cidade, email, telefone)
 * @returns {Promise<Buffer>}
 */
// versão do contrato: muda quando muda algo que o cliente aceitou (valor, ciclo, multa, partes).
// Um aceite on-line só vale para a versão em que foi dado.
function versaoContrato(s, com, ctd) {
  const termos = { v: 2, s, valor: Number(com.valor) || 0, ciclo: com.ciclo || "mensal", multa: multaPct(ctd), razao: com.razao || "", doc: String(com.doc || "").replace(/\D/g, ""),
    ctd: ctd.razao || "", cnpj: String(ctd.cnpj || "").replace(/\D/g, "") };
  return crypto.createHash("sha256").update(JSON.stringify(termos)).digest("hex").slice(0, 12);
}

/** aceite (opcional): {nome, cpf, cargo, em, ip, versao} → quadro "Registro de aceite eletrônico" no fim */
function contratoPdf(s, cliente, com, ctd, hoje, aceite) {
  const O = OBJETO[s];
  const [cicloNome, cicloTxt, meses] = CICLO[com.ciclo] || CICLO.mensal;
  const data = hoje || new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
  const numero = `${s.toUpperCase()}-${cliente.slug}-${data.slice(0, 7).replace("-", "")}`;
  const endCli = [com.rua && `${com.rua}, ${com.numero || "s/n"}`, com.bairro, com.cidade && `${com.cidade}/${com.uf || ""}`, com.cep && `CEP ${String(com.cep).replace(/^(\d{5})(\d{3})$/, "$1-$2")}`].filter(Boolean).join(", ");

  const doc = new PDFDocument({ size: "A4", margins: { top: 56, bottom: 56, left: 62, right: 62 }, info: { Title: `${O.titulo} · ${cliente.nome}`, Author: ctd.razao || "8ON Digital" } });
  const partes = []; doc.on("data", b => partes.push(b));
  const fim = new Promise(ok => doc.on("end", () => ok(Buffer.concat(partes))));
  const W = doc.page.width - 124;

  const tit = t => { doc.moveDown(0.6).font("Helvetica-Bold").fontSize(10.5).fillColor("#111").text(t, { width: W }); doc.moveDown(0.25); };
  const par = t => doc.font("Helvetica").fontSize(10).fillColor("#222").text(t, { width: W, align: "justify", lineGap: 2 }).moveDown(0.35);
  let n = 0; const cl = (titulo, itens) => { n++; tit(`CLÁUSULA ${n}ª: ${titulo}`); itens.forEach((t, i) => par(itens.length > 1 ? `${n}.${i + 1}. ${t}` : t)); };

  doc.font("Helvetica-Bold").fontSize(13).fillColor("#111").text(O.titulo, { width: W, align: "center" });
  doc.font("Helvetica").fontSize(9).fillColor("#666").text(`Contrato nº ${numero}`, { width: W, align: "center" }).moveDown(1);

  tit("PARTES");
  par(`CONTRATADA: ${ctd.razao || "8ON Digital"}, inscrita no CNPJ sob o nº ${ctd.cnpj ? docFmt(ctd.cnpj) : LINHA}, com sede em ${ctd.endereco || LINHA}, e-mail ${ctd.email || LINHA}${ctd.telefone ? `, telefone ${ctd.telefone}` : ""}.`);
  par(`CONTRATANTE: ${com.razao || cliente.nome}, inscrita no ${String(com.doc || "").replace(/\D/g, "").length === 11 ? "CPF" : "CNPJ"} sob o nº ${com.doc ? docFmt(com.doc) : LINHA}, com endereço em ${endCli || LINHA}, e-mail para cobrança ${com.emailCob || LINHA}${com.contato ? `, neste ato representada por ${com.contato}` : ""}.`);
  par("As partes acima têm entre si justo e contratado o seguinte:");

  cl("OBJETO", [
    `Licença de uso, não exclusiva e intransferível, ${O.art} ${O.nome}: ${O.descricao}.`,
    `O sistema é fornecido pela internet (software como serviço), hospedado pela CONTRATADA, no endereço ${cliente.endereco}, personalizado com o nome, a logo e as cores da CONTRATANTE.`,
    "A licença não transfere à CONTRATANTE a propriedade do sistema, do código-fonte ou das marcas da CONTRATADA.",
  ]);
  const multa = multaPct(ctd);
  cl("VIGÊNCIA, PRAZO MÍNIMO E RENOVAÇÃO", [
    `Este contrato vale a partir da data do pagamento da primeira cobrança, com prazo mínimo de ${PRAZO_MINIMO} (doze) meses.`,
    `Terminado o prazo mínimo, o contrato renova automaticamente por períodos de ${meses} ${meses > 1 ? "meses" : "mês"} enquanto as cobranças forem pagas.`,
    meses < PRAZO_MINIMO
      ? (multa > 0
        ? `Se a CONTRATANTE encerrar o contrato antes de completar o prazo mínimo, paga multa de ${multa}% (${multaExtenso(multa)} por cento) sobre a soma das mensalidades que faltarem para completar os ${PRAZO_MINIMO} meses, além das mensalidades já vencidas.`
        : `Se a CONTRATANTE encerrar o contrato antes de completar o prazo mínimo, continua obrigada a pagar as mensalidades já vencidas, sem multa.`)
      : "Se a CONTRATANTE encerrar o contrato antes de completar o prazo mínimo, os valores já pagos não são devolvidos.",
    "Depois do prazo mínimo, qualquer parte pode encerrar o contrato com aviso por escrito (e-mail vale) de 30 dias, sem multa. Os valores do período já iniciado não são devolvidos.",
    "A suspensão do acesso por falta de pagamento não encerra o contrato nem o prazo mínimo.",
  ]);
  cl("PREÇO E PAGAMENTO", [
    `Pela licença a CONTRATANTE paga ${brl(com.valor)} ${cicloTxt} (cobrança ${cicloNome}).`,
    `O pagamento é feito por boleto bancário emitido pelo Mercado Pago e enviado ao e-mail de cobrança da CONTRATANTE, com vencimento informado no próprio boleto.`,
    "Com 10 dias de atraso o acesso ao sistema pode ser suspenso até o pagamento, sem perda dos dados. O pagamento confirmado reativa o acesso automaticamente.",
    "O valor pode ser reajustado uma vez a cada 12 meses pelo IPCA (IBGE) acumulado no período, com aviso prévio de 30 dias.",
  ]);
  cl("OBRIGAÇÕES DA CONTRATADA", [
    "Manter o sistema hospedado, com conexão segura (HTTPS), cópias de segurança dos dados e atualizações de segurança e de funcionamento sem custo adicional.",
    "Prestar suporte em dias úteis, em horário comercial, por WhatsApp ou e-mail.",
    "Avisar com antecedência, sempre que possível, as manutenções programadas que deixem o sistema fora do ar.",
  ]);
  cl("OBRIGAÇÕES DA CONTRATANTE", [
    "Usar o sistema de acordo com a lei e com este contrato, e manter em sigilo as senhas de administrador, respondendo pelo uso feito com elas.",
    "Manter atualizados os dados de cobrança e de contato, e pagar as cobranças no vencimento.",
    "Responder pelo conteúdo que ela e seus usuários cadastrarem no sistema.",
  ]);
  cl(`REGRAS ESPECÍFICAS ${O.art.toUpperCase()} ${O.nome.toUpperCase()}`, O.especificas);
  cl("PROTEÇÃO DE DADOS (LGPD)", [
    "Para os fins da Lei nº 13.709/2018 (LGPD), a CONTRATANTE é a controladora dos dados pessoais tratados no sistema e a CONTRATADA é a operadora, tratando os dados apenas para prestar o serviço e conforme as instruções da CONTRATANTE.",
    "A CONTRATADA adota medidas técnicas de segurança, mantém sigilo sobre os dados, não os vende nem compartilha com terceiros, salvo os fornecedores de hospedagem necessários ao serviço ou por ordem legal, e avisa a CONTRATANTE sobre incidente de segurança que possa causar risco relevante.",
    "Ao fim do contrato, a CONTRATANTE pode pedir a exportação dos seus dados em até 30 dias. Depois desse prazo os dados podem ser apagados.",
  ]);
  cl("RESPONSABILIDADE", [
    "A CONTRATADA não responde por falhas causadas por internet, equipamentos ou uso inadequado por parte da CONTRATANTE, nem por decisões tomadas pela CONTRATANTE com base nas informações do sistema.",
    "Em qualquer caso, a responsabilidade da CONTRATADA fica limitada ao valor pago pela CONTRATANTE nos últimos 12 meses.",
  ]);
  cl("DISPOSIÇÕES GERAIS", [
    "O aceite eletrônico na página de pagamento enviada pela CONTRATADA, com registro do nome e do CPF de quem aceita em nome da CONTRATANTE, da data, da hora e do endereço IP, ou o pagamento da primeira cobrança vale como aceite integral deste contrato, dispensando assinatura física.",
    "Comunicações entre as partes podem ser feitas pelos e-mails indicados neste contrato.",
    `Fica eleito o foro da comarca de ${ctd.cidade || "Curitiba/PR"} para resolver qualquer questão deste contrato.`,
  ]);

  doc.moveDown(1).font("Helvetica").fontSize(10).fillColor("#222").text(`${(ctd.cidade || "Curitiba/PR").split("/")[0]}, ${dataBR(data)}.`, { width: W });
  doc.moveDown(2.4);
  if (doc.y > doc.page.height - 150) doc.addPage();
  const y = doc.y, col = (W - 30) / 2;
  doc.moveTo(62, y).lineTo(62 + col, y).moveTo(92 + col, y).lineTo(62 + W, y).strokeColor("#888").lineWidth(0.6).stroke();
  doc.font("Helvetica-Bold").fontSize(9).fillColor("#111").text(ctd.razao || "8ON Digital", 62, y + 5, { width: col, align: "center" });
  doc.text(com.razao || cliente.nome, 92 + col, y + 5, { width: col, align: "center" });
  doc.font("Helvetica").fontSize(8.5).fillColor("#555").text("CONTRATADA", 62, y + 18, { width: col, align: "center" });
  doc.text("CONTRATANTE", 92 + col, y + 18, { width: col, align: "center" });
  if (aceite) {
    doc.x = 62; doc.y = y + 44;
    if (doc.y > doc.page.height - 170) { doc.addPage(); }
    const y0 = doc.y, linhas = [
      `Aceito por: ${aceite.nome}${aceite.cpf ? ` (CPF ${docFmt(aceite.cpf)})` : ""}${aceite.cargo ? `, ${aceite.cargo}` : ""}, em nome de ${com.razao || cliente.nome}.`,
      `Data e hora: ${new Date(aceite.em).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })} (horário de Brasília).`,
      `Endereço IP: ${aceite.ip || "não registrado"}. Versão do contrato: ${aceite.versao}.`,
    ];
    doc.font("Helvetica-Bold").fontSize(9.5).fillColor("#111").text("REGISTRO DE ACEITE ELETRÔNICO", 74, y0 + 10, { width: W - 24 });
    doc.font("Helvetica").fontSize(9).fillColor("#333");
    linhas.forEach(t => doc.text(t, 74, doc.y + 3, { width: W - 24 }));
    doc.rect(62, y0, W, doc.y - y0 + 10).strokeColor("#bbb").lineWidth(0.6).stroke();
  }
  doc.end();
  return fim;
}

module.exports = { contratoPdf, versaoContrato, docFmt, brl, CICLO, OBJETO, PRAZO_MINIMO, MULTA_PADRAO, multaPct };
