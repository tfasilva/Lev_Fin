import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");

/* Fixtures 100% sintéticas no formato CNAB 240 mapeado dos arquivos
   de exemplo: nenhum dado real entra em teste. */
function line(edits) {
  const chars = Array(240).fill(" ");
  for (const [from, value] of edits) {
    const text = String(value);
    for (let i = 0; i < text.length; i += 1) chars[from - 1 + i] = text[i];
  }
  return chars.join("");
}
const num = (value, size) => String(value).padStart(size, "0");
function header(kind) {
  return line([[1, "237"], [4, "0000"], [8, "0"], [143, kind], [144, "15012027"], [164, "089"]]);
}
function lotHeader(number, form, service = "20") {
  return line([[1, "237"], [4, number], [8, "1"], [9, "C"], [10, service], [12, form], [14, "040"]]);
}
function lotTrailer(number, count, cents) {
  return line([[1, "237"], [4, number], [8, "5"], [18, num(count, 6)], [24, num(cents, 18)]]);
}
function fileTrailer(lots, records) {
  return line([[1, "237"], [4, "9999"], [8, "9"], [18, num(lots, 6)], [24, num(records, 6)]]);
}
function segmentJ(lot, seq, name, cents, occurrences = "") {
  return line([
    [1, "237"], [4, lot], [8, "3"], [9, num(seq, 5)], [14, "J"], [15, "0"], [16, "09"],
    [18, "237".padEnd(44, "0")], [62, name.padEnd(30, " ")],
    [92, "20012027"], [100, num(cents, 15)], [145, "20012027"], [153, num(cents, 15)],
    [183, "DOC-SINTETICO".padEnd(20, " ")], [231, occurrences.padEnd(10, " ")]
  ]);
}
function segmentJ52(lot, seq, payer, cedente) {
  return line([
    [1, "237"], [4, lot], [8, "3"], [9, num(seq, 5)], [14, "J"], [18, "52"],
    [20, "2"], [36, payer.padEnd(40, " ")], [76, "2"], [92, cedente.padEnd(40, " ")]
  ]);
}
function segmentO(lot, seq, name, cents, occurrences = "") {
  return line([
    [1, "237"], [4, lot], [8, "3"], [9, num(seq, 5)], [14, "O"], [15, "0"], [16, "09"],
    [18, "237".padEnd(44, "0")], [62, name.padEnd(30, " ")],
    [92, "20012027"], [100, "20012027"], [108, num(cents, 15)],
    [231, occurrences.padEnd(10, " ")]
  ]);
}
function segmentA(lot, seq, name, cents, occurrences = "") {
  return line([
    [1, "237"], [4, lot], [8, "3"], [9, num(seq, 5)], [14, "A"], [15, "0"], [16, "09"],
    [44, name.padEnd(30, " ")], [74, "PIX-SINTETICO".padEnd(20, " ")],
    [94, "20012027"], [102, "BRL"], [120, num(cents, 15)],
    [231, occurrences.padEnd(10, " ")]
  ]);
}
function segmentB(lot, seq) {
  return line([[1, "237"], [4, lot], [8, "3"], [9, num(seq, 5)], [14, "B"], [18, "2"]]);
}

test("retorno Bradesco: remessa avisa que ainda não há ocorrência do banco", () => {
  const text = [
    header("1"),
    lotHeader("0001", "31"),
    segmentJ("0001", 1, "FORNECEDOR SINTETICO", 123456),
    segmentJ52("0001", 2, "EMPRESA SINTETICA", "FORNECEDOR SINTETICO"),
    lotTrailer("0001", 4, 123456),
    lotHeader("0002", "11", "22"),
    segmentO("0002", 1, "CONCESSIONARIA SINTETICA", 7890),
    lotTrailer("0002", 3, 7890),
    lotHeader("0003", "45"),
    segmentA("0003", 1, "FAVORECIDO SINTETICO", 50000),
    segmentB("0003", 2),
    lotTrailer("0003", 4, 50000),
    fileTrailer(3, 13)
  ].join("\r\n");
  const reading = Core.parseBradescoReturnFile(text);
  assert.equal(reading.ok, true);
  assert.equal(reading.kind, "remessa");
  assert.equal(reading.totals.count, 3);
  assert.equal(reading.totals.totalCents, 181346);
  assert.equal(reading.totals.pendingCount, 3);
  assert.equal(reading.totals.errorCount, 0);
  assert.deepEqual(reading.items.map((item) => item.typeLabel), ["Boleto", "Conta/tributo", "Pix"]);
  assert.ok(reading.items.every((item) => item.status === "remessa"));
  assert.match(reading.warnings.join(" "), /remessa enviada ao banco/);
  assert.equal(reading.items[0].name, "FORNECEDOR SINTETICO");
  assert.equal(reading.items[0].dueDate, "2027-01-20");
  // Data de pagamento vem no arquivo: boleto (J), conta/tributo (O)
  // e transferencia/Pix (A) trazem a data.
  assert.deepEqual(reading.items.map((item) => item.paymentDate),
    ["2027-01-20", "2027-01-20", "2027-01-20"]);
});

test("retorno Bradesco: retorno separa sucesso, erro com motivo e sem ocorrência", () => {
  const text = [
    header("2"),
    lotHeader("0001", "30"),
    segmentJ("0001", 1, "BOLETO OK SINTETICO", 10000, "00"),
    segmentJ52("0001", 2, "EMPRESA SINTETICA", "BOLETO OK SINTETICO"),
    segmentJ("0001", 3, "BOLETO ERRO SINTETICO", 20000, "01"),
    segmentJ52("0001", 4, "EMPRESA SINTETICA", "BOLETO ERRO SINTETICO"),
    segmentJ("0001", 5, "BOLETO SEM OCORRENCIA", 30000),
    segmentJ52("0001", 6, "EMPRESA SINTETICA", "BOLETO SEM OCORRENCIA"),
    lotTrailer("0001", 8, 60000),
    fileTrailer(1, 10)
  ].join("\n");
  const reading = Core.parseBradescoReturnFile(text);
  assert.equal(reading.ok, true);
  assert.equal(reading.kind, "retorno");
  assert.equal(reading.totals.successCount, 1);
  assert.equal(reading.totals.successCents, 10000);
  assert.equal(reading.totals.errorCount, 1);
  assert.equal(reading.totals.errorCents, 20000);
  assert.equal(reading.totals.pendingCount, 1);
  const erro = reading.items.find((item) => item.status === "erro");
  assert.equal(erro.occurrences[0].code, "01");
  assert.match(erro.occurrences[0].label, /Insuficiência de fundos/);
  const ok = reading.items.find((item) => item.status === "sucesso");
  assert.match(ok.occurrences[0].label, /efetuado/);
});

test("retorno Bradesco: arquivo inválido ou de outro banco avisa sem quebrar", () => {
  assert.equal(Core.parseBradescoReturnFile("").ok, false);
  assert.match(Core.parseBradescoReturnFile("texto qualquer\nsem layout").error, /não parece CNAB 240/);
  const outroBanco = [header("2").replace(/^237/, "341")].join("\n");
  const reading = Core.parseBradescoReturnFile(outroBanco);
  assert.equal(reading.ok, false);
  assert.match(reading.error, /banco 341, não do Bradesco/);
  const semLancamento = [header("2"), fileTrailer(0, 2)].join("\n");
  assert.match(Core.parseBradescoReturnFile(semLancamento).error, /Nenhum lançamento/);
});

test("retorno Bradesco: janela lê e organiza com ícones/cores, sem gravar nada", () => {
  const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  assert.match(html, /id="returnFileResults"/);
  assert.match(html, /nada é gravado sozinho/);
  assert.match(app, /Core\.parseRemessaRetornoFile\(text, bank \? bank\.id : "auto"\)/);
  assert.match(app, /file\.arrayBuffer\(\)/);
  assert.match(app, /Aguardando retorno \/ sem ocorrência/);
  assert.match(app, /Com erro\/rejeição/);
  const returnBlock = app.slice(app.indexOf("Remessa | Retorno: o banco é detectado"), app.indexOf('$("newReportButton")'));
  // Baixa só pelo botão de sincronizar, com confirmação antes de salvar.
  assert.match(returnBlock, /data-return-sync/);
  assert.match(returnBlock, /window\.confirm\([\s\S]*Sincronizar esta parcela/);
  assert.ok(returnBlock.indexOf("window.confirm") < returnBlock.indexOf("scheduleAutoSave()"));
  assert.doesNotMatch(returnBlock, /localStorage|indexedDB/i);
  assert.match(css, /\.return-item\.is-erro \{[^}]*var\(--red\)/);
  assert.match(css, /\.return-item\.is-pago \{[^}]*var\(--green\)/);
  assert.match(css, /\.return-item\.is-agendado \{[^}]*var\(--amber\)/);
  assert.match(css, /\.return-summary-card\.is-pendente/);
});

function segmentG(lot, seq, name, cents, movement = "01") {
  return line([
    [1, "237"], [4, lot], [8, "3"], [9, num(seq, 5)], [14, "G"],
    [16, movement], [18, "237".padEnd(44, "0")],
    [78, name.padEnd(30, " ")], [108, "20012027"], [116, num(cents, 15)],
    [148, "DOC-DDA-SINTETICO".padEnd(15, " ")], [232, "20012027"], [240, "1"]
  ]);
}
function segmentY(lot, seq) {
  return line([[1, "237"], [4, lot], [8, "3"], [9, num(seq, 5)], [14, "Y"], [16, "01"], [18, "53"]]);
}
function segmentH(lot, seq) {
  return line([[1, "237"], [4, lot], [8, "3"], [9, num(seq, 5)], [14, "H"], [16, "01"],
    [34, "SACADOR SINTETICO".padEnd(40, " ")]]);
}
function segmentZ(lot, seq) {
  return line([[1, "237"], [4, lot], [8, "3"], [9, num(seq, 5)], [14, "Z"],
    [15, "AUTENTICACAO-SINTETICA".padEnd(64, " ")], [231, "00"]]);
}

test("retorno Bradesco: captura DDA (G+H+Y) não vira sucesso nem erro", () => {
  const text = [
    header("2"),
    line([[1, "237"], [4, "0001"], [8, "1"], [9, "I"], [10, "03"], [14, "022"]]),
    segmentG("0001", 1, "CEDENTE SINTETICO", 45678),
    segmentY("0001", 2),
    segmentG("0001", 3, "OUTRO CEDENTE SINTETICO", 10000, "31"),
    segmentH("0001", 4),
    segmentY("0001", 5),
    lotTrailer("0001", 7, 0),
    fileTrailer(1, 9)
  ].join("\n");
  const reading = Core.parseBradescoReturnFile(text);
  assert.equal(reading.ok, true);
  assert.equal(reading.totals.count, 2);
  assert.equal(reading.totals.ddaCount, 2);
  assert.equal(reading.totals.ddaCents, 55678);
  assert.equal(reading.totals.successCount, 0);
  assert.equal(reading.totals.errorCount, 0);
  assert.equal(reading.warnings.length, 0);
  assert.equal(reading.items[0].status, "dda");
  assert.equal(reading.items[0].statusLabel, "Entrada de título DDA");
  assert.equal(reading.items[0].dueDate, "2027-01-20");
  // Titulo DDA (G) nao tem data de pagamento: ainda nao foi pago.
  assert.equal(reading.items[0].paymentDate, "");
  assert.equal(reading.items[0].syncAction, "");
  assert.equal(reading.items[1].guarantorName, "SACADOR SINTETICO");
});

test("retorno Bradesco: Z é autenticação do pagamento, sem aviso de segmento", () => {
  const text = [
    header("2"), lotHeader("0001", "30"),
    segmentJ("0001", 1, "BOLETO OK SINTETICO", 10000, "00"),
    segmentJ52("0001", 2, "EMPRESA SINTETICA", "BOLETO OK SINTETICO"),
    segmentZ("0001", 3),
    lotTrailer("0001", 5, 10000), fileTrailer(1, 7)
  ].join("\n");
  const reading = Core.parseBradescoReturnFile(text);
  assert.equal(reading.totals.count, 1);
  assert.equal(reading.warnings.length, 0);
  assert.equal(reading.items[0].authentication, "AUTENTICACAO-SINTETICA");
  assert.equal(reading.items[0].syncAction, "baixa");
});

test("retorno x parcela: casa, já baixada, ambígua e sem correspondência", () => {
  const items = [
    { syncAction: "baixa", name: "FORNECEDOR SINTETICO", amountCents: 10000, dueDate: "2027-01-20", documentRef: "" },
    { syncAction: "autorizado", name: "OUTRO FORNECEDOR", amountCents: 20000, dueDate: "2027-01-20", documentRef: "" },
    { syncAction: "baixa", name: "REPETIDO SINTETICO", amountCents: 30000, dueDate: "2027-01-20", documentRef: "" },
    { syncAction: "baixa", name: "SEM PARCELA SINTETICA", amountCents: 40000, dueDate: "2027-01-20", documentRef: "" },
    { syncAction: "", name: "FORNECEDOR SINTETICO", amountCents: 10000, dueDate: "2027-01-20", documentRef: "" }
  ];
  const companies = [{ name: "Empresa Sintética", payments: [
    { supplier: "Fornecedor Sintetico", history: "NF 1", dueDate: "2027-01-20", amountCents: 10000, statusKind: "open" },
    { supplier: "Outro Fornecedor", history: "", dueDate: "2027-01-20", amountCents: 20000, statusKind: "paid" },
    { supplier: "Repetido Sintetico", history: "", dueDate: "2027-01-20", amountCents: 30000, statusKind: "open" },
    { supplier: "Repetido Sintetico", history: "", dueDate: "2027-01-20", amountCents: 30000, statusKind: "open" }
  ]}];
  const matches = Core.matchReturnItemsToPayments(items, companies);
  assert.equal(matches[0].state, "matched");
  assert.equal(matches[1].state, "already-paid");
  assert.equal(matches[2].state, "ambiguous");
  assert.equal(matches[3].state, "none");
  assert.equal(matches[4], undefined);
});

test("retorno: BD sincroniza como autorizado, nunca como baixa", () => {
  const text = [
    header("2"), lotHeader("0001", "31"),
    segmentJ("0001", 1, "BOLETO AGENDADO SINTETICO", 10000, "BD"),
    segmentJ52("0001", 2, "EMPRESA SINTETICA", "BOLETO AGENDADO SINTETICO"),
    lotTrailer("0001", 4, 10000), fileTrailer(1, 6)
  ].join("\n");
  const reading = Core.parseBradescoReturnFile(text);
  assert.equal(reading.items[0].status, "sucesso");
  assert.equal(reading.items[0].visualStatus, "agendado");
  assert.equal(reading.items[0].statusLabel,
    "Inclusão/agendamento aceito — ainda não pago");
  assert.deepEqual(reading.items[0].occurrences[0], {
    code: "BD", label: "Inclusão efetuada com sucesso",
    success: true, paid: false, scheduled: true, tone: "agendado"
  });
  assert.equal(reading.totals.successCount, 1);
  assert.equal(reading.totals.paidCount, 0);
  assert.equal(reading.totals.scheduledCount, 1);
  assert.equal(reading.items[0].syncAction, "autorizado");
});

test("retorno: verde só pago (00/03); BD/BE/BF amarelos, erro vermelho", () => {
  const codes = ["00", "03", "BD", "BE", "BF", "01"];
  const text = [
    header("2"), lotHeader("0001", "31"),
    ...codes.flatMap((code, index) => [
      segmentJ("0001", index * 2 + 1, `ITEM SINTETICO ${code}`, 10000 + index, code),
      segmentJ52("0001", index * 2 + 2, "EMPRESA SINTETICA", `ITEM SINTETICO ${code}`)
    ]),
    lotTrailer("0001", 14, 60015), fileTrailer(1, 16)
  ].join("\n");
  const reading = Core.parseBradescoReturnFile(text);
  assert.deepEqual(reading.items.map((item) => item.visualStatus),
    ["pago", "pago", "agendado", "agendado", "agendado", "erro"]);
  assert.deepEqual(reading.items.map((item) => item.occurrences[0].tone),
    ["pago", "pago", "agendado", "agendado", "agendado", "erro"]);
  assert.deepEqual(reading.items.map((item) => item.syncAction),
    ["baixa", "baixa", "autorizado", "autorizado", "", ""]);
  assert.equal(reading.totals.successCount, 5);
  assert.equal(reading.totals.paidCount, 2);
  assert.equal(reading.totals.paidCents, 20001);
  assert.equal(reading.totals.scheduledCount, 3);
  assert.equal(reading.totals.scheduledCents, 30009);
  assert.equal(reading.totals.errorCount, 1);
  // Lista e Cards usam o mesmo estado visual; resumo separa pago de
  // aceito/agendado, sem cartão verde genérico.
  const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  const returnBlock = app.slice(app.indexOf("Remessa | Retorno: o banco é detectado"), app.indexOf('$("newReportButton")'));
  assert.match(returnBlock, /agendado: \{ icon: "🟡", badge: "is-agendado" \}/);
  assert.match(returnBlock, /pago: \{ icon: "✅", badge: "is-pago" \}/);
  assert.match(returnBlock, /summaryCard\("is-pago", "✅"/);
  assert.match(returnBlock, /summaryCard\("is-agendado", "🟡"/);
  assert.match(returnBlock, /Aceito\/agendado — ainda não pago/);
  assert.doesNotMatch(returnBlock, /summaryCard\("is-sucesso"/);
  assert.equal((returnBlock.match(/returnOccurrenceIconFor\(occ\)/g) || []).length >= 3, true);
  assert.match(returnBlock, /<article class="return-item is-\$\{escapeHTML\(visualStatus\)\}">/);
  assert.match(returnBlock, /<tr class="is-\$\{escapeHTML\(visualStatus\)\}">/);
  assert.match(css, /\.return-list tr\.is-pago td:first-child \{[^}]*var\(--green\)/);
  assert.match(css, /\.return-list tr\.is-agendado td:first-child \{[^}]*var\(--amber\)/);
  assert.match(css, /\.return-list tbody tr\.is-agendado td \{ background: var\(--amber-pale\); \}/);
  assert.match(css, /\.return-badge\.is-pago \{[^}]*var\(--green-badge\)/);
  assert.match(css, /\.return-badge\.is-agendado \{[^}]*var\(--amber-badge\)/);
  assert.match(css, /\.return-occurrences li\.is-pago \{[^}]*var\(--green-badge\)/);
  assert.match(css, /\.return-occurrences li\.is-agendado \{[^}]*var\(--amber-badge\)/);
  assert.match(css, /\.return-occurrences li\.is-erro \{[^}]*var\(--red-badge\)/);
  assert.match(html, /Verde é só pagamento efetuado; inclusão\/alteração\/exclusão aceita \(BD\/BE\/BF\) fica amarelo/);
});

test("Remessa|Retorno: registro de bancos tem só Bradesco mapeado, pronto para cadastrar mais", () => {
  const banks = Core.listRemessaRetornoBanks();
  assert.deepEqual(banks, [{
    id: "bradesco", code: "237", name: "Bradesco", layout: "CNAB 240",
    mapped: true, label: "Bradesco (237) — CNAB 240"
  }]);
});

test("Remessa|Retorno: detecta o banco automaticamente pelo header e lê", () => {
  const text = [
    header("2"), lotHeader("0001", "30"),
    segmentJ("0001", 1, "BOLETO OK SINTETICO", 10000, "00"),
    segmentJ52("0001", 2, "EMPRESA SINTETICA", "BOLETO OK SINTETICO"),
    lotTrailer("0001", 4, 10000), fileTrailer(1, 6)
  ].join("\n");
  assert.deepEqual(Core.detectRemessaRetornoBank(text), {
    code: "237",
    bank: { id: "bradesco", code: "237", name: "Bradesco", layout: "CNAB 240" },
    mapped: true
  });
  for (const choice of ["auto", "", undefined]) {
    const reading = Core.parseRemessaRetornoFile(text, choice);
    assert.equal(reading.ok, true);
    assert.equal(reading.detection, "automatica");
    assert.equal(reading.detectedBankCode, "237");
    assert.equal(reading.bankName, "Bradesco");
    assert.equal(reading.selectedBank.id, "bradesco");
    assert.equal(reading.totals.successCount, 1);
    assert.equal(reading.items[0].syncAction, "baixa");
  }
});

test("Remessa|Retorno: banco detectado sem layout mapeado avisa sem fingir leitura", () => {
  const outroBanco = [header("2").replace(/^237/, "341")].join("\n");
  assert.deepEqual(Core.detectRemessaRetornoBank(outroBanco),
    { code: "341", bank: null, mapped: false });
  const reading = Core.parseRemessaRetornoFile(outroBanco, "auto");
  assert.equal(reading.ok, false);
  assert.equal(reading.detection, "automatica");
  assert.equal(reading.detectedBankCode, "341");
  assert.match(reading.error, /Banco 341 detectado no arquivo/);
  assert.match(reading.error, /ainda não tem leitura de remessa\/retorno mapeada/);
  assert.match(reading.error, /o arquivo não foi lido/);
  assert.equal(reading.items.length, 0);
  assert.equal(reading.totals.count, 0);
  const invalido = Core.parseRemessaRetornoFile("texto qualquer\nsem layout", "auto");
  assert.equal(invalido.ok, false);
  assert.match(invalido.error, /Não deu para detectar o banco/);
  assert.equal(invalido.items.length, 0);
});

test("Remessa|Retorno: seleção manual lê, confere divergência e não promete banco não mapeado", () => {
  const text = [
    header("1"), lotHeader("0001", "31"),
    segmentJ("0001", 1, "FORNECEDOR SINTETICO", 123456),
    segmentJ52("0001", 2, "EMPRESA SINTETICA", "FORNECEDOR SINTETICO"),
    lotTrailer("0001", 4, 123456), fileTrailer(1, 6)
  ].join("\n");
  const manual = Core.parseRemessaRetornoFile(text, "bradesco");
  assert.equal(manual.ok, true);
  assert.equal(manual.detection, "manual");
  assert.equal(manual.kind, "remessa");
  const divergente = Core.parseRemessaRetornoFile(
    text.replace(/^237/gm, "341"), "bradesco");
  assert.equal(divergente.ok, false);
  assert.match(divergente.error, /arquivo é do banco 341/);
  assert.match(divergente.error, /banco selecionado na janela é Bradesco \(237\)/);
  assert.match(divergente.error, /"Automático"/);
  const naoMapeado = Core.parseRemessaRetornoFile(text, "banco-futuro");
  assert.equal(naoMapeado.ok, false);
  assert.match(naoMapeado.error, /ainda não tem leitura de remessa\/retorno mapeada/);
  assert.equal(naoMapeado.items.length, 0);
});

test("Remessa | Retorno: janela com automático, botão do banco e troca limpando a leitura", () => {
  const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  assert.match(html, /class="button primary quick-tool-button" id="openReturnFileButton"[^>]*>📄 Rem\. \| Ret\.<\/button>/);
  assert.match(html, /aria-label="Remessa e retorno — o banco é detectado pelo arquivo"/);
  assert.match(html, /id="returnFileTitle">📄 Remessa \| Retorno<\/h3>/);
  assert.doesNotMatch(html, /Remessa\|Retorno/);
  // Frase curta só com o principal; o restante no pop-up do "?".
  assert.match(html, /class="return-file-intro">Selecione ou arraste um ou vários arquivos: o banco é detectado pelo arquivo e nada é gravado sem a sua confirmação\./);
  assert.match(html, /class="info-help-button" id="returnHelpButton"[^>]*aria-expanded="false"[^>]*aria-controls="returnHelpPopover">i<\/button>/);
  assert.match(html, /id="returnHelpPopover"[^>]*role="note"/);
  assert.match(html, /Remessa\/retorno e DDA ficam separados por aba/);
  assert.match(html, /só o Bradesco \(CNAB 240\) tem leitura mapeada/);
  assert.match(html, /parcela sai do Pendente/);
  assert.match(html, /sincronizar valida o Pago/);
  // "?" abre no mouse/foco, fecha ao tirar, toque alterna, Esc fecha.
  assert.match(app, /returnHelp\.addEventListener\("mouseenter"/);
  assert.match(app, /returnHelp\.addEventListener\("mouseleave"/);
  assert.match(app, /returnHelpButton\.addEventListener\("focus"/);
  assert.match(app, /returnHelpButton\.addEventListener\("click"/);
  assert.match(app, /event\.key === "Escape" && returnHelpOpen\(\)/);
  assert.match(css, /\.info-help-button \{[^}]*border-radius: 50%/);
  assert.doesNotMatch(css, /\.info-help-popover \{[^}]*position: absolute/);
  // Banco é botão que abre as opções, automático como padrão.
  assert.match(html, /id="returnBankMenuButton"[^>]*aria-haspopup="menu"[^>]*aria-expanded="false"/);
  assert.match(html, /id="returnBankMenuValue">Automático<\/span>/);
  assert.match(html, /data-return-bank="auto">✓ Automático — detectar pelo arquivo<\/button>/);
  assert.match(html, /data-return-bank="bradesco">Bradesco \(237\) — CNAB 240<\/button>/);
  assert.match(html, /disabled>Outros bancos — em breve, quando o layout for mapeado<\/button>/);
  assert.doesNotMatch(html, /Remessa\/Retorno<\/button>/);
  // Caixa montada do registro: banco novo mapeado aparece sozinho.
  assert.match(app, /Core\.listRemessaRetornoBanks\(\)/);
  assert.match(app, /let selectedReturnBankId = "auto";/);
  assert.match(app, /detectado automaticamente/);
  const returnBlock = app.slice(app.indexOf("Remessa | Retorno: o banco é detectado"), app.indexOf('$("newReportButton")'));
  assert.match(returnBlock, /returnBankMenu\.addEventListener\("click"[\s\S]*clearReturnReading\(\)/);
  // Quatro botões em linha, nesta ordem: Banco, Visualização,
  // Vencimento e Filtro (2 x 2 no celular).
  const order = ["returnBankMenuButton", "returnViewMenuButton",
    "returnDueMenuButton", "returnFilterMenuButton"].map((id) => html.indexOf(id));
  assert.ok(order.every((pos) => pos >= 0), "quatro botões presentes");
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "ordem Banco/Visualização/Vencimento/Filtro");
  assert.match(css, /\.return-controls \{[^}]*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.return-controls \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); gap: 8px; \}/);
  assert.match(css, /\.return-menu-option\[aria-checked="true"\]/);
  // Menus: clicar abre, fora/Esc fecha, setas navegam.
  assert.match(app, /closeReturnMenus\(\)/);
  assert.match(app, /event\.key === "ArrowDown"/);
  assert.match(app, /!event\.target\.closest\("\.return-menu"\)/);
  assert.match(css, /\.quick-tool-button \{[^}]*min-height: 36px/);
  assert.match(css, /\.quick-tool-button \{[^}]*font-size: 10\.5px/);
});

test("Remessa|Retorno: vários arquivos identificados, DDA separado por aba", () => {
  const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  // Selecionar/arrastar vários de uma vez.
  assert.match(html, /id="returnFileInput" type="file" multiple/);
  assert.match(html, /um ou vários arquivos de remessa\/retorno/);
  const returnBlock = app.slice(app.indexOf("Remessa | Retorno: o banco é detectado"), app.indexOf('$("newReportButton")'));
  assert.match(returnBlock, /const readReturnFiles = async \(files\)/);
  assert.match(returnBlock, /readReturnFiles\(event\.dataTransfer && event\.dataTransfer\.files\)/);
  assert.doesNotMatch(returnBlock, /files\[0\]/);
  // Sem blocos por arquivo: a origem vai na coluna Arquivo (e no
  // card). Remessa/retorno e DDA ficam em abas separadas.
  assert.doesNotMatch(returnBlock, /return-file-section/);
  assert.doesNotMatch(css, /return-file-section/);
  assert.doesNotMatch(returnBlock, /separados abaixo/);
  assert.match(returnBlock, /entry\.fileName/);
  assert.match(returnBlock, /detectado automaticamente/);
  assert.match(returnBlock, /📬 DDA/);
  assert.match(returnBlock, /📤 Remessa/);
  assert.match(returnBlock, /📥 Retorno/);
  assert.match(returnBlock, /separados por aba/);
  assert.match(returnBlock, /const allRows = \[\];/);
  assert.match(returnBlock, /const tabRows = allRows\.filter/);
  // Uma tabela por aba ativa, sem misturar DDA com remessa/retorno.
  assert.equal((returnBlock.match(/<table class="return-list"/g) || []).length, 1);
  // Janela larga e profissional, sem texto cortado nos botões.
  assert.match(css, /dialog\.pdf-dialog\.quick-tool-dialog\.return-file-dialog \{[^}]*width: min\(1440px, calc\(100vw - 32px\)\)/);
  assert.match(css, /\.return-menu-label \{[\s\S]*?white-space: normal/);
  assert.match(css, /\.return-menu-value \{[\s\S]*?white-space: normal/);
  assert.doesNotMatch(css.slice(css.indexOf(".return-menu-label"), css.indexOf(".return-menu-chevron")), /ellipsis/);
  assert.match(css, /\.return-menu-button \{[\s\S]*?min-height: 52px/);
  // Sincronizar continua por parcela, com confirmação, e a parcela
  // casa uma vez só entre todos os arquivos.
  assert.match(returnBlock, /data-return-sync="\$\{fileIndex\}:\$\{itemIndex\}"/);
  assert.match(returnBlock, /computeReturnMatches/);
  assert.match(returnBlock, /window\.confirm\([\s\S]*Arquivo: \$\{entry\.fileName\}/);
  // Leituras independentes por arquivo no núcleo (remessa + retorno +
  // outro banco não se misturam).
  const remessa = [header("1"), lotHeader("0001", "31"),
    segmentJ("0001", 1, "FORNECEDOR SINTETICO", 10000),
    segmentJ52("0001", 2, "EMPRESA SINTETICA", "FORNECEDOR SINTETICO"),
    lotTrailer("0001", 4, 10000), fileTrailer(1, 6)].join("\n");
  const retorno = [header("2"), lotHeader("0001", "30"),
    segmentJ("0001", 1, "BOLETO ERRO SINTETICO", 20000, "01"),
    segmentJ52("0001", 2, "EMPRESA SINTETICA", "BOLETO ERRO SINTETICO"),
    lotTrailer("0001", 4, 20000), fileTrailer(1, 6)].join("\n");
  const readings = [remessa, retorno, header("2").replace(/^237/, "341")]
    .map((text) => Core.parseRemessaRetornoFile(text, "auto"));
  assert.deepEqual(readings.map((r) => [r.ok, r.kind, r.totals.count]),
    [[true, "remessa", 1], [true, "retorno", 1], [false, "", 0]]);
  assert.equal(readings[0].totals.errorCount, 0);
  assert.equal(readings[1].totals.errorCount, 1);
});

test("Remessa | Retorno: abre em Lista analítica (padrão), Cards sintética é opção", () => {
  const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  assert.match(html, /id="returnViewMenuButton"[^>]*aria-haspopup="menu"/);
  assert.match(html, /id="returnViewMenuValue">☰ Lista<\/span>/);
  assert.match(html, /data-return-view="cards">🗂️ Cards \(sintética\)<\/button>/);
  assert.match(html, /data-return-view="list">✓ ☰ Lista \(analítica\)<\/button>/);
  const returnBlock = app.slice(app.indexOf("Remessa | Retorno: o banco é detectado"), app.indexOf('$("newReportButton")'));
  assert.match(returnBlock, /viewMode: "list", dueSort: "asc"/);
  // Leitura nova volta cada aba para a Lista analítica.
  assert.match(returnBlock, /resetReturnTabStates\(\);[\s\S]*?activeReturnTab = tabCounts/);
  assert.match(returnBlock, /setReturnViewMode\(option\.dataset\.returnView\)/);
  assert.match(returnBlock, /tabState\.viewMode === "list" \? listHtml/);
  // Colunas analíticas pedidas, nesta ordem, valendo p/ remessa,
  // retorno e DDA na tabela única: Banco, Arquivo, Tipo,
  // Vencimento, Nome, Valor, Processo, Situação, Observação, Ação.
  const cols = ["Banco", "Arquivo", "Tipo", "Vencimento", "Nome", "Valor",
    "Processo", "Situação", "Observação", "Ação"];
  const positions = cols.map((col) => returnBlock.indexOf(`"${col}"]`));
  assert.ok(positions.every((pos) => pos >= 0), "colunas definidas");
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b),
    "ordem padrão das colunas");
  assert.match(returnBlock, /returnListColumnOrder\.map\(\(key\) => cells\[key\]\)/);
  // Colunas arrastáveis pelo título (ponteiro: mouse e toque) e
  // Alt+setas, SEM sinais visíveis no título; ordem guardada no
  // navegador, fora do backup de lançamentos.
  assert.match(returnBlock, /<th tabindex="0" data-return-column=/);
  assert.doesNotMatch(returnBlock, /return-col-move|data-return-column-move/);
  assert.doesNotMatch(css, /return-col-move/);
  assert.doesNotMatch(returnBlock, />‹<|>›</);
  assert.match(returnBlock, /addEventListener\("pointerdown"/);
  assert.match(returnBlock, /addEventListener\("pointermove"/);
  assert.match(returnBlock, /addEventListener\("pointerup"/);
  assert.match(returnBlock, /event\.altKey/);
  assert.match(returnBlock, /levfin_return_list_columns_v1/);
  assert.match(returnBlock, /setSetting\(RETURN_LIST_COLUMNS_KEY/);
  assert.doesNotMatch(returnBlock, /localStorage|indexedDB/i);
  assert.match(css, /\.return-list th\[data-return-column\] \{[\s\S]*?cursor: grab/);
  assert.match(css, /\.return-list th\[data-return-column\] \{[\s\S]*?touch-action: none/);
  assert.match(returnBlock, /colspan="\$\{RETURN_LIST_COLUMNS\.length\}"/);
  // Informação abaixo de cada título.
  for (const cls of ["return-list-bank", "return-list-file", "return-list-kind",
    "return-list-date", "return-list-payment", "return-list-name", "return-list-amount",
    "return-list-process", "return-list-situation",
    "return-list-observation", "return-list-action"]) {
    assert.ok(returnBlock.includes(cls), cls);
  }
  // Tipo é remessa/retorno (DDA quando capturado); Processo diz se
  // foi com erro ou sem; Situação traz a ocorrência (ex.: BD).
  assert.match(returnBlock, /reading\.kind === "remessa" \? "📤 Remessa" : "📥 Retorno"/);
  assert.match(returnBlock, /item\.status === "erro" \? "⛔ Com erro"/);
  assert.match(returnBlock, /returnVisualStatusFor\(item\) === "pago" \? "✅ Sem erro — pago"/);
  assert.match(returnBlock, /returnVisualStatusFor\(item\) === "agendado" \? "🟡 Sem erro — ainda não pago"/);
  assert.match(returnBlock, /returnOccurrenceIconFor\(occ\)/);
  assert.match(returnBlock, /class="is-\$\{escapeHTML\(returnOccurrenceToneFor\(occ\)\)\}"/);
  // Observação diz onde foi lançado; Ação é só o botão sincronizar.
  assert.match(returnBlock, /Lançado em "/);
  assert.match(returnBlock, /return-list-observation">\$\{info\.observation \|\| "—"\}/);
  assert.match(returnBlock, /return-list-action">\$\{info\.action \|\| "—"\}/);
  assert.match(returnBlock, /data-return-sync="\$\{fileIndex\}:\$\{itemIndex\}"/);
  // Títulos centralizados e barra de rolagem horizontal sempre
  // visível na lista, sem corte inacessível na direita: o item do
  // grid não estica além da janela (minmax(0, 1fr) + min-width 0).
  assert.match(css, /\.return-list th \{[\s\S]*?text-align: center/);
  assert.match(css, /\.return-list-wrap \{[\s\S]*?overflow-x: scroll/);
  // Regressão (print 15/12): a barra nativa fica no fim da lista
  // longa, abaixo da área visível, e a coluna Ação fica
  // inalcançável. A barra visível é a espelhada, presa (sticky)
  // ao rodapé da janela, sincronizada nos dois sentidos.
  assert.match(css, /\.return-list-wrap \{[\s\S]*?scrollbar-width: none/);
  assert.match(css, /\.return-list-scrollbar \{[\s\S]*?position: sticky; bottom: 0/);
  assert.match(css, /\.return-list-scrollbar \{[\s\S]*?overflow-x: scroll/);
  assert.match(css, /\.return-list-scrollbar::-webkit-scrollbar \{ height: 14px; \}/);
  assert.match(returnBlock, /class="return-list-shell"/);
  assert.match(returnBlock, /class="return-list-scrollbar" aria-hidden="true"/);
  assert.match(returnBlock, /class="return-list-scrollbar-spacer" style="width:\$\{returnListTotalWidth\(\)\}px"/);
  assert.match(returnBlock, /syncReturnListScrollbar\(\);/);
  assert.match(returnBlock, /wrap\.addEventListener\("scroll", \(\) => mirror\(wrap, bar\)/);
  assert.match(returnBlock, /bar\.addEventListener\("scroll", \(\) => mirror\(bar, wrap\)/);
  // Redimensionar coluna e janela atualiza a barra espelhada.
  assert.match(returnBlock, /return-list-scrollbar-spacer"\);\s*\n\s*if \(spacer\) spacer\.style\.width/);
  assert.match(returnBlock, /window\.addEventListener\("resize"/);
  assert.match(css, /\.return-file-results \{[\s\S]*?grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(css, /\.return-file-results > \* \{ min-width: 0; max-width: 100%; \}/);
  assert.match(css, /dialog\.pdf-dialog\.quick-tool-dialog\.return-file-dialog \{[\s\S]*?overflow-x: hidden/);
  assert.match(css, /\.return-list \{[\s\S]*?min-width: 100%; table-layout: fixed/);
  assert.match(css, /\.return-list tbody tr\.is-erro td \{ background: var\(--red-pale\); \}/);
  assert.match(css, /\.return-menu-button\[aria-expanded="true"\] \{[^}]*var\(--green-pale\)/);
});

test("Remessa | Retorno: botões Vencimento e Filtro, separado por vencimento", () => {
  const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  assert.match(html, /id="returnDueMenuButton"[^>]*aria-haspopup="menu"/);
  assert.match(html, /id="returnDueMenuValue">↑ Menor → maior<\/span>/);
  assert.match(html, /data-return-due-sort="asc">✓ ↑ Menor → maior<\/button>/);
  assert.match(html, /data-return-due-sort="desc">↓ Maior → menor<\/button>/);
  assert.match(html, /id="returnFilterMenuButton"[^>]*aria-haspopup="menu"/);
  assert.match(html, /id="returnFilterMenuValue">Todos<\/span>/);
  assert.match(html, /data-return-due-filter="">✓ Todos os vencimentos<\/button>/);
  const returnBlock = app.slice(app.indexOf("Remessa | Retorno: o banco é detectado"), app.indexOf('$("newReportButton")'));
  assert.match(returnBlock, /viewMode: "list", dueSort: "asc", dueFilters: new Set\(\)/);
  // Leitura nova abre cada aba do menor para o maior, sem filtro.
  assert.match(returnBlock, /lastReturnEntries = entries;[\s\S]*?resetReturnTabStates\(\);/);
  assert.match(returnBlock, /setReturnDueSort\(option\.dataset\.returnDueSort\)/);
  assert.match(returnBlock, /returnFilterMenu\.addEventListener\("click"/);
  assert.match(returnBlock, /data-return-due-filter="\$\{escapeHTML\(due\)\}"/);
  // Filtro com seleção múltipla: marca/desmarca mais de um
  // vencimento, menu continua aberto, "Todos" limpa.
  assert.match(returnBlock, /dueFilters: new Set\(\)/);
  assert.match(returnBlock, /tabState\.dueFilters\.add\(due\)/);
  assert.match(returnBlock, /tabState\.dueFilters\.delete\(due\)/);
  assert.match(returnBlock, /role="menuitemcheckbox"/);
  assert.match(returnBlock, /\$\{tabState\.dueFilters\.size\} vencimentos/);
  assert.match(returnBlock, /tabState\.dueFilters\.has\(item\.dueDate \|\| \"\"\)/);
  // Agrupamento por vencimento nos cards e na lista, sem vencimento
  // por último, filtro antes de agrupar.
  assert.match(returnBlock, /const dueGroups/);
  assert.match(returnBlock, /tabState\.dueFilters\.has\(due\)/);
  assert.match(returnBlock, /return-due-group-head/);
  assert.match(returnBlock, /return-due-group-row/);
  assert.match(returnBlock, /Sem vencimento/);
  assert.match(returnBlock, /Nenhum lançamento com este filtro\/pesquisa nesta aba/);
  // Pesquisa por nome e por valor dentro do Filtro, combinando com
  // os vencimentos e valendo na Lista e nos Cards (mesmas linhas).
  assert.match(html, /id="returnFilterNameInput" type="search"/);
  assert.match(html, /Pesquisar por nome/);
  assert.match(html, /id="returnFilterValueInput" type="text" inputmode="decimal"/);
  assert.match(html, /Pesquisar por valor/);
  assert.match(html, /id="returnFilterClearSearch"/);
  assert.match(returnBlock, /normalizeReturnSearch\(item\.name\)\.includes\(nameQuery\)/);
  assert.match(returnBlock, /String\(item\.amountCents\)\.includes\(valueDigits\)/);
  assert.match(returnBlock, /returnFilterNameInput\.addEventListener\("input", onReturnSearchInput\)/);
  assert.match(returnBlock, /returnFilterValueInput\.addEventListener\("input", onReturnSearchInput\)/);
  assert.match(returnBlock, /clearReturnSearch\(\);/);
  // Remontar as opções de vencimento não apaga os campos de pesquisa.
  assert.match(returnBlock, /const optionsBox = returnFilterOptions \|\| returnFilterMenu;/);
  assert.match(css, /\.return-filter-search \{/);
  // Data de pagamento sempre junto do vencimento (mesmo no mesmo
  // dia); DDA avisa que ainda nao foi pago; remessa e prevista.
  assert.match(returnBlock, /const paymentDateLabelFor = \(row\)/);
  assert.match(returnBlock, /Pagamento — \(DDA, ainda não pago\)/);
  assert.match(returnBlock, /Pagamento previsto/);
  assert.match(returnBlock, /paymentDateLabelFor\(row\)/);
  assert.doesNotMatch(returnBlock, /item\.paymentDate !== item\.dueDate/);
  assert.match(returnBlock, /Data de pagamento no retorno:/);
  // Colunas reordenaveis pelo titulo, ordem guardada; Pagamento e
  // coluna propria ao lado do Vencimento, com — onde nao houver
  // data, e a ordem salva antiga ganha a coluna nova encaixada
  // depois do Vencimento sem perder a ordem escolhida.
  assert.match(returnBlock, /\["due", "Vencimento"\], \["payment", "Pagamento"\]/);
  assert.match(returnBlock, /payment: `<td class="return-list-date return-list-payment">\$\{item\.paymentDate && !item\.isDDA \? escapeHTML\(Core\.dateBR\(item\.paymentDate\)\) : "—"\}/);
  assert.match(returnBlock, /order\.splice\(at \+ 1, 0, key\)/);
  assert.equal((returnBlock.match(/\["(bank|file|kind|due|payment|name|amount|process|situation|observation|action)",/g) || []).length, 11);
  assert.match(css, /\.return-due-group-head \{/);
  assert.match(css, /\.return-list tr\.return-due-group-row td \{/);
});

test("Remessa | Retorno: DDA em aba separada, com lista/cards, totais e filtro próprios", () => {
  const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  const returnBlock = app.slice(app.indexOf("Remessa | Retorno: o banco é detectado"), app.indexOf('$("newReportButton")'));
  // Duas abas acessíveis, com contagem, acima dos resultados.
  assert.match(html, /role="tablist" aria-label="Separar remessa\/retorno e DDA"/);
  assert.match(html, /id="returnTabRemessaRetorno"[^>]*role="tab"[^>]*data-return-tab="remessa-retorno"/);
  assert.match(html, /id="returnTabDda"[^>]*role="tab"[^>]*data-return-tab="dda"/);
  assert.match(html, /id="returnTabRemessaRetornoCount"/);
  assert.match(html, /id="returnTabDdaCount"/);
  assert.match(html, /id="returnFileResults" role="tabpanel"/);
  assert.match(html, /Remessa\/retorno e DDA ficam separados por aba/);
  assert.match(css, /\.return-tabs \{/);
  assert.match(css, /\.return-tab\.is-active \{/);
  assert.match(css, /\.return-tab\[data-return-tab="dda"\]\.is-active \{/);
  // Estado próprio por aba: visualização, ordenação e filtro.
  assert.match(returnBlock, /const returnTabStates = \{[\s\S]*?"remessa-retorno": createReturnTabState\(\),[\s\S]*?dda: createReturnTabState\(\)/);
  assert.match(returnBlock, /const returnTabForItem = \(item\) =>[\s\S]*?item\.isDDA \? "dda" : "remessa-retorno"/);
  assert.match(returnBlock, /const tabRows = allRows\.filter\(\(\{ item \}\) =>[\s\S]*?returnTabForItem\(item\) === activeReturnTab\)/);
  assert.match(returnBlock, /const rows = tabRows/);
  assert.match(returnBlock, /tabState\.viewMode === "list" \? listHtml : cardsHtml/);
  // Totais e opções do filtro só da aba ativa, sem misturar.
  assert.match(returnBlock, /const overall = tabRows\.reduce/);
  assert.match(returnBlock, /Lançamentos nesta aba/);
  assert.match(returnBlock, /if \(returnTabForItem\(item\) !== activeReturnTab\) return;/);
  assert.match(returnBlock, /const tabFileCount = new Set\(tabRows\.map/);
  // Troca de aba por clique e teclado; leitura só de DDA abre em DDA.
  assert.match(returnBlock, /const setActiveReturnTab = \(tab, focus = false\)/);
  assert.match(returnBlock, /button\.addEventListener\("click", \(\) =>[\s\S]*?setActiveReturnTab\(button\.dataset\.returnTab\)/);
  assert.match(returnBlock, /"ArrowLeft", "ArrowRight", "Home", "End"/);
  assert.match(returnBlock, /activeReturnTab = tabCounts\["remessa-retorno"\] \|\| !tabCounts\.dda[\s\S]*?\? "remessa-retorno" : "dda"/);
  assert.match(returnBlock, /em Remessa\/Retorno e \$\{tabCounts\.dda\} em DDA, separados por aba/);
});

test("remessa seleciona Remessa + data = vencimento; retorno valida Pago, com confirmação", () => {
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  const returnBlock = app.slice(app.indexOf("Remessa | Retorno: o banco é detectado"), app.indexOf('$("newReportButton")'));
  // Prepara: sai do Pendente, método Remessa, data da remessa é o
  // vencimento, situação pela ocorrência.
  assert.match(returnBlock, /const remittanceDateISO = payment\.dueDate \|\| item\.dueDate/);
  assert.match(returnBlock, /payment\.remittanceType = "standard";/);
  assert.match(returnBlock, /payment\.remittanceDate = remittanceDateISO;/);
  assert.match(returnBlock, /statusIdForKind\(isBaixa \? "paid" : "authorized"/);
  // Mostra o que será alterado e só grava após confirmar; ambíguo não
  // tem botão (match.state matched é exigido no clique).
  assert.match(returnBlock, /O que será alterado:/);
  assert.match(returnBlock, /Método no banco: .* → Remessa \(sai do Pendente\)/);
  assert.match(returnBlock, /Data da remessa: .*\(= vencimento\)/);
  assert.match(returnBlock, /Situação: mantém .*remessa não autoriza nem paga/);
  assert.match(returnBlock, /Validar e colocar Pago/);
  assert.match(returnBlock, /Sincronizar Remessa no relatório/);
  assert.ok(returnBlock.indexOf("window.confirm") < returnBlock.indexOf('payment.remittanceType = "standard"'));
  assert.match(returnBlock, /match\.state !== "matched"/);
  assert.match(returnBlock, /sai do Pendente, método <strong>Remessa<\/strong>, data da remessa = vencimento \(situação não muda\)/);
  // Já Autorizada/Paga mas ainda Pendente: completa sem duplicar.
  assert.match(returnBlock, /already-authorized[\s\S]*isPendingMethod\(paymentRemittanceType\(payment\)\)/);
  // Método registrado aparece no relatório (tela/grupo/WhatsApp/PDF/
  // Excel) mesmo Autorizado/Pago; sem método continua não se aplica.
  assert.match(app, /function paymentShowsRemittance\(payment\)/);
  assert.ok((app.match(/paymentShowsRemittance\(payment\)/g) || []).length >= 6);
});

test("remessa: sincroniza seleção no relatório; retorno: valida Pago", () => {
  const remessa = [header("1"), lotHeader("0001", "31"),
    segmentJ("0001", 1, "FORNECEDOR SINTETICO", 10000),
    segmentJ52("0001", 2, "EMPRESA SINTETICA", "FORNECEDOR SINTETICO"),
    lotTrailer("0001", 4, 10000), fileTrailer(1, 6)].join("\n");
  const reading = Core.parseRemessaRetornoFile(remessa, "auto");
  assert.equal(reading.items[0].syncAction, "remessa");
  const companies = [{ name: "Empresa Sintética", payments: [
    { supplier: "Fornecedor Sintetico", history: "", dueDate: "2027-01-20",
      amountCents: 10000, statusKind: "open", remittanceType: "pending", remittanceDate: "" }
  ]}];
  assert.equal(Core.matchReturnItemsToPayments(reading.items, companies)[0].state, "matched");
  companies[0].payments[0].remittanceType = "standard";
  companies[0].payments[0].remittanceDate = "2027-01-20";
  assert.equal(Core.matchReturnItemsToPayments(reading.items, companies)[0].state, "already-remessa");
  // Retorno com débito efetuado continua sendo validação de Pago;
  // DDA e erro não sincronizam.
  const retorno = [header("2"), lotHeader("0001", "30"),
    segmentJ("0001", 1, "BOLETO OK SINTETICO", 10000, "00"),
    segmentJ52("0001", 2, "EMPRESA SINTETICA", "BOLETO OK SINTETICO"),
    segmentJ("0001", 3, "BOLETO ERRO SINTETICO", 20000, "01"),
    segmentJ52("0001", 4, "EMPRESA SINTETICA", "BOLETO ERRO SINTETICO"),
    lotTrailer("0001", 6, 30000), fileTrailer(1, 8)].join("\n");
  const ret = Core.parseRemessaRetornoFile(retorno, "auto");
  assert.equal(ret.items[0].syncAction, "baixa");
  assert.equal(ret.items[1].syncAction, "");
});

test("Remessa | Retorno: coluna redimensionável pela borda, largura guardada", () => {
  const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  const returnBlock = app.slice(app.indexOf("Remessa | Retorno: o banco é detectado"), app.indexOf('$("newReportButton")'));
  // Bordinha direita do título, com teclado (setas/Home) e duplo
  // clique voltando ao padrão; largura guardada como preferência
  // local, fora do backup de lançamentos.
  assert.match(returnBlock, /class="return-col-resize"[^>]*data-return-column-resize=/);
  assert.match(returnBlock, /role="separator" aria-orientation="vertical"/);
  assert.match(returnBlock, /RETURN_LIST_DEFAULT_WIDTHS/);
  assert.match(returnBlock, /levfin_return_list_column_widths_v1/);
  assert.match(returnBlock, /setSetting\(RETURN_LIST_WIDTHS_KEY/);
  assert.match(returnBlock, /getSetting\(RETURN_LIST_WIDTHS_KEY\)/);
  assert.match(returnBlock, /clampReturnListWidth/);
  assert.match(returnBlock, /addEventListener\("dblclick"/);
  assert.match(returnBlock, /event\.key === "Home"/);
  // Larguras aplicadas via colgroup e soma na tabela; reordenar
  // pelo título continua valendo junto (ordem + largura).
  assert.match(returnBlock, /<col data-return-col-width=/);
  assert.match(returnBlock, /returnListTotalWidth/);
  assert.match(returnBlock, /applyReturnListColumnWidth/);
  assert.match(css, /\.return-col-resize \{[\s\S]*?cursor: col-resize/);
  assert.match(css, /\.return-col-resize \{[\s\S]*?touch-action: none/);
  // Ajuda da janela explica reordenar, redimensionar e a barra.
  assert.match(html, /bordinha direita do título para mudar a largura/);
  assert.match(html, /barra de rolagem presa ao rodapé da janela/);
});
