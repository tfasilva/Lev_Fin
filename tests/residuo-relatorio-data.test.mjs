import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");
const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");

/* Regressões de 22/12/2026 (fixtures sintéticas, sem dado real):
   1) relatório lá embaixo/histórico, 2) resíduo de outro cadastro,
   3) data editada não reagrupava ao sair da caixa. */

const kind = (p) => p.status === "paid" ? "paid" : p.status === "authorized" ? "authorized" : "open";
const pay = (dueDate, amountCents, description, status = "open", extra = {}) =>
  ({ dueDate, amount: amountCents / 100, amountCents, description, status, remittanceType: "pending", remittanceDate: "", ...extra });
const comp = (o = {}) => ({ name: "Empresa A", balanceCents: 100000, payments: [], receipts: [], ...o });
const rep = (o = {}) => ({ referenceTime: "08:00", savedAt: "2026-12-21T12:00:00.000Z", version: 1, ...o });
const visible = (reports) => reports.filter((r) =>
  r.supersededBySplit !== true && r.supersededByConsolidation !== true);

/* ---------- Erro 2: resíduo de outro cadastro ---------- */

test("Erro 2.1: Adicionar limpa Fornecedor E Histórico em linhas separadas", () => {
  assert.doesNotMatch(app, /\$\("newPaymentSupplierInput", "newPaymentHistoryInput"\)/);
  assert.match(app, /const supplierInput = \$\("newPaymentSupplierInput"\);\s*\n\s*if \(supplierInput\) supplierInput\.value = "";/);
  assert.match(app, /const historyInput = \$\("newPaymentHistoryInput"\);\s*\n\s*if \(historyInput\) historyInput\.value = "";/);
});

test("Erro 2.2: Importar Print reseta ao abrir, fechar, cancelar e colar global", () => {
  assert.match(app, /function resetImportState\(mode, statusText = ""\)/);
  assert.match(app, /state\.importRows = \[\];[\s\S]*?state\.ocrFilterText = "";[\s\S]*?state\.importCompanyIndex = state\.activeCompany;/);
  // Dois botões de abrir, cada um com seu tipo.
  assert.match(app, /\$\("openPrintDialogButton"\)\.addEventListener\("click", \(\) => \{\s*\n\s*resetImportState\("payments"\);/);
  assert.match(app, /function openReceiptPrintDialog\(\) \{\s*\n\s*resetImportState\("receipts"\);/);
  // Fechar/Esc (evento close) e Cancelar limpam a leitura.
  assert.match(app, /\$\("printDialog"\)\.addEventListener\("close", \(\) => \{[\s\S]*?resetImportState\("payments", state\.importCloseStatus \|\| ""\);/);
  assert.match(app, /\$\("cancelImportButton"\)\.addEventListener\("click", \(\) => \{[\s\S]*?resetImportState\("payments", state\.importCloseStatus\);/);
  // Ctrl+V global com a janela fechada define lançamentos do zero.
  assert.match(app, /if \(dialog && !dialog\.open\) \{[\s\S]*?resetImportState\("payments"\);/);
  // Confirmação bloqueia se a leitura foi de outra empresa.
  assert.match(app, /if \(state\.importCompanyIndex !== state\.activeCompany\) \{[\s\S]*?nada foi gravado/);
});

test("Erro 2.3: código de barras reabre limpo e sem Copiar habilitado", () => {
  const open = app.slice(app.indexOf('$("openBarcodeButton")'), app.indexOf("if (barcodeInput && barcodeOutput)"));
  assert.match(open, /barcodeInput\.value = ""/);
  assert.match(open, /barcodeOutput\.value = ""/);
  assert.match(open, /barcodeCount\.textContent = ""/);
  assert.match(open, /\$\("barcodeStatus"\)\.textContent = ""/);
  assert.match(open, /barcodeCopyButton\.disabled = true/);
});

test("Erro 2.4: recebimento novo usa o período da empresa ativa", () => {
  assert.match(app, /list\.push\(\{ date: getCompanyPeriod\(company\)\.endDate \|\| todayISO\(\)/);
  assert.doesNotMatch(app, /date: state\.draft\.endDate \|\| todayISO\(\)/);
});

test("Erro 2.5: busca/filtro zeram em empresa, Novo e histórico; ordenação fica", () => {
  assert.match(app, /function resetPaymentFilters\(\) \{[\s\S]*?state\.filterText = "";[\s\S]*?state\.paymentStatusFilter = "all";/);
  const resetFn = app.slice(app.indexOf("function resetPaymentFilters"), app.indexOf("function resetImportState"));
  assert.doesNotMatch(resetFn, /paymentSort/);
  assert.match(app, /if \(nextCompany !== state\.activeCompany\) resetPaymentFilters\(\);/);
  // Novo e abrir do histórico (duas chamadas além da troca de empresa).
  assert.ok((app.match(/resetPaymentFilters\(\);/g) || []).length >= 4);
  assert.match(app, /state\.draft = draft; state\.activeCompany = 0;\s*\n\s*resetPaymentFilters\(\);/);
});

/* ---------- Erro 3: data editada reagrupa ao sair da caixa ---------- */

test("Erro 3: picker (change sem blur) e Enter reagrupam nos 3 lugares", () => {
  // Pagamento vencimento/remessa, recebimento e prévia OCR.
  assert.match(app, /document\.activeElement !== input\) regroupPaymentDate\(\)/);
  assert.match(app, /document\.activeElement !== input\) regroupReceiptDate\(\)/);
  assert.match(app, /document\.activeElement !== input\) regroupOcrDate/);
  assert.ok((app.match(/setTimeout\(\(\) => \{\s*\n\s*if \(document\.activeElement !== input\) regroup/g) || []).length >= 3);
  // Enter sai da caixa nos três lugares.
  assert.ok((app.match(/event\.key === "Enter"\) \{ event\.preventDefault\(\); input\.blur\(\); \}/g) || []).length >= 3);
  // Guarda dateInitial e reversão de data incompleta continuam.
  assert.match(app, /if \(value === \(input\.dataset\.dateInitial \|\| ""\)\) return;/);
  assert.match(app, /input\.value = input\.dataset\.dateInitial \|\| "";/);
  // Reagrupamento uma única vez por valor (change agendado + blur).
  assert.match(app, /input\.dataset\.dateRegroupedFor === value/);
});

/* ---------- Erro 1: relatório lá embaixo/histórico ---------- */

test("Erro 1a: consolidação não duplica item evoluído aberto->pago; saldo é o novo", () => {
  const preserved = rep({ id: 14, rootId: 10, version: 4, preservedBeforeTopDeletion: true,
    startDate: "2026-12-21", endDate: "2026-12-25", weekKey: "2026-12-21",
    companies: [comp({ balanceCents: 100000, startDate: "2026-12-21", endDate: "2026-12-25",
      payments: [pay("2026-12-22", 10000, "Forn A"), pay("2026-12-23", 20000, "Forn B")] })] });
  const newer = rep({ id: 20, rootId: 20, savedAt: "2026-12-22T12:00:00.000Z",
    startDate: "2026-12-22", endDate: "2026-12-25", weekKey: "2026-12-21",
    companies: [comp({ balanceCents: 90000, startDate: "2026-12-22", endDate: "2026-12-25",
      payments: [pay("2026-12-22", 10000, "Forn A", "paid", { remittanceType: "", paidAt: "2026-12-22T11:00:00.000Z" })] })] });
  const { reports } = Core.consolidateDuplicateWeekReports([newer, preserved]);
  const cards = visible(reports).filter((r) =>
    !reports.some((other) => other !== r && (other.rootId || other.id) === (r.rootId || r.id) &&
      (other.version || 1) > (r.version || 1)));
  assert.equal(cards.length, 1);
  const card = cards[0];
  assert.deepEqual(card.companies[0].payments.map((p) => [p.description, p.status]).sort(),
    [["Forn A", "paid"], ["Forn B", "open"]]);
  assert.equal(card.companies[0].balanceCents, 90000);
  // Período da empresa expandido: sintético = detalhe.
  assert.deepEqual([card.companies[0].startDate, card.companies[0].endDate],
    ["2026-12-21", "2026-12-25"]);
  const syn = Core.frozenTotalsFor(card, kind, (c, r) => Core.historyCompanyPeriod(c, r));
  assert.equal(syn.payableCents, 30000);
  assert.equal(syn.openForBalanceCents, 20000);
});

test("Erro 1a: primário pela versão mais nova, não pela quantidade", () => {
  const older = rep({ id: 10, rootId: 10, weekKey: "2026-12-14",
    startDate: "2026-12-14", endDate: "2026-12-18", savedAt: "2026-12-18T12:00:00.000Z",
    companies: [comp({ balanceCents: 100000, startDate: "2026-12-14", endDate: "2026-12-18",
      payments: [pay("2026-12-16", 10000, "Item A", "paid"), pay("2026-12-17", 20000, "Item B", "paid")] })] });
  const subsetNewer = rep({ id: 20, rootId: 20, weekKey: "2026-12-14",
    startDate: "2026-12-14", endDate: "2026-12-18", savedAt: "2026-12-19T12:00:00.000Z",
    companies: [comp({ balanceCents: 130000, startDate: "2026-12-14", endDate: "2026-12-18",
      payments: [pay("2026-12-16", 10000, "Item A", "paid")] })] });
  const { reports } = Core.consolidateDuplicateWeekReports([subsetNewer, older]);
  const card = reports.find((r) => r.version === 2);
  assert.equal(card.companies[0].balanceCents, 130000);
  assert.equal(card.companies[0].payments.length, 2);
  assert.equal(card.frozenTotals, undefined);
});

test("Erro 1a: weekKey fora da segunda normaliza e casa na mesma semana", () => {
  const a = rep({ id: 10, rootId: 10, weekKey: "2026-12-21", startDate: "2026-12-21", endDate: "2026-12-25",
    companies: [comp({ startDate: "2026-12-21", endDate: "2026-12-25", payments: [pay("2026-12-22", 10000, "Item A")] })] });
  const b = rep({ id: 20, rootId: 20, weekKey: "2026-12-22", startDate: "2026-12-22", endDate: "2026-12-25",
    savedAt: "2026-12-22T12:00:00.000Z",
    companies: [comp({ startDate: "2026-12-22", endDate: "2026-12-25", payments: [pay("2026-12-23", 20000, "Item B")] })] });
  assert.equal(Core.reportWeekKeyOf(b), "2026-12-21");
  const { reports, changed } = Core.consolidateDuplicateWeekReports([a, b]);
  assert.equal(changed, true);
  const card = reports.find((r) => r.version === 2);
  assert.equal(card.weekKey, "2026-12-21");
  assert.equal(card.companies[0].payments.length, 2);
});

test("Erro 1a: empresa sem nome não casa por índice com outra", () => {
  const a = rep({ id: 10, rootId: 10, weekKey: "2026-12-21", startDate: "2026-12-21", endDate: "2026-12-25",
    companies: [
      comp({ name: "", startDate: "2026-12-21", endDate: "2026-12-25", payments: [pay("2026-12-22", 10000, "Item Empresa1")] }),
      comp({ name: "Empresa B", balanceCents: 50000, startDate: "2026-12-21", endDate: "2026-12-25", payments: [pay("2026-12-22", 20000, "Item EmpresaB")] })
    ] });
  const b = rep({ id: 20, rootId: 20, weekKey: "2026-12-21", startDate: "2026-12-21", endDate: "2026-12-25",
    savedAt: "2026-12-22T12:00:00.000Z",
    companies: [
      comp({ name: "Empresa B", balanceCents: 50000, startDate: "2026-12-21", endDate: "2026-12-25", payments: [pay("2026-12-23", 30000, "Item B Novo")] }),
      comp({ name: "", startDate: "2026-12-21", endDate: "2026-12-25", payments: [pay("2026-12-23", 40000, "Item Empresa1 Novo")] })
    ] });
  const { reports } = Core.consolidateDuplicateWeekReports([b, a]);
  const merged = reports.find((r) => r.version === 2);
  const empresaB = merged.companies.find((c) => c.name === "Empresa B");
  assert.deepEqual(empresaB.payments.map((p) => p.description).sort(), ["Item B Novo", "Item EmpresaB"]);
  // Sem nome fica separada, sem misturar nem perder.
  const unnamed = merged.companies.filter((c) => !c.name);
  assert.deepEqual(unnamed.flatMap((c) => c.payments.map((p) => p.description)).sort(),
    ["Item Empresa1", "Item Empresa1 Novo"]);
});

test("Erro 1b: reaproveitar a semana une segunda; só saldo novo mantém itens", () => {
  const monday = rep({ id: 10, rootId: 10, weekKey: "2026-12-21", startDate: "2026-12-21", endDate: "2026-12-21",
    companies: [comp({ startDate: "2026-12-21", endDate: "2026-12-21", payments: [pay("2026-12-21", 10000, "Item Segunda")] })] });
  const tueSegment = Core.splitReportByWorkWeek({
    startDate: "2026-12-22", endDate: "2026-12-25",
    companies: [comp({ balanceCents: 80000, startDate: "2026-12-22", endDate: "2026-12-25",
      payments: [pay("2026-12-22", 20000, "Item Terca")] })]
  })[0];
  const merged = Core.mergeReportItems(tueSegment, monday).report;
  assert.deepEqual(merged.companies[0].payments.map((p) => p.description).sort(),
    ["Item Segunda", "Item Terca"]);
  assert.equal(merged.companies[0].balanceCents, 80000);
  assert.deepEqual([merged.startDate, merged.companies[0].startDate], ["2026-12-21", "2026-12-21"]);

  const balanceOnly = Core.splitReportByWorkWeek({
    startDate: "2026-12-22", endDate: "2026-12-25",
    companies: [comp({ balanceCents: 55500, startDate: "2026-12-22", endDate: "2026-12-25" })]
  })[0];
  const withBalance = Core.mergeReportItems(balanceOnly, monday).report;
  assert.equal(withBalance.companies[0].balanceCents, 55500);
  assert.deepEqual(withBalance.companies[0].payments.map((p) => p.description), ["Item Segunda"]);

  // No app, o salvamento une ao reaproveitar pela semana / vazio.
  assert.match(app, /const foundByWeekReuse = Boolean\(existing && !byIdentity\);/);
  assert.match(app, /if \(existing && \(foundByWeekReuse \|\| segmentEmpty\)\) \{\s*\n\s*toSave = Core\.mergeReportItems\(segment, existing\)\.report;/);
});

test("Erro 1c: preservação só casa mesma semana; split só substitui com segmento completo", () => {
  assert.match(app, /const matchesIdentity = \(report, segment\) =>\s*\n\s*Core\.reportWeekKeyOf\(report\) === segment\.weekKey &&\s*\n\s*\(!rootId \|\|/);
  assert.doesNotMatch(app, /const sameRoot = \(report\) => !rootId \|\|/);
  // Target multi-semana contaminado não recebe união nova.
  assert.match(app, /Target preservado já contaminado com item de outra/);
  // Divisão legada: segmento existente desatualizado recebe união;
  // original só sai se todos os segmentos representarem os itens.
  assert.match(app, /if \(!Core\.reportContainsReportItems\(existing, segment\)\) \{\s*\n\s*const merged = Core\.mergeReportItems\(existing, segment\)\.report;/);
  assert.match(app, /if \(allRepresented\) \{\s*\n\s*report\.supersededBySplit = true;/);
});

test("Erro 1d: segmentos sem inversão; sábado/domingo na semana anterior", () => {
  const sat = Core.splitReportByWorkWeek({ startDate: "2026-12-26", endDate: "2027-01-01",
    companies: [comp({ startDate: "2026-12-26", endDate: "2027-01-01",
      payments: [pay("2026-12-26", 5000, "Item Sabado"), pay("2026-12-29", 20000, "Item Terca")] })] });
  assert.deepEqual(sat.map((s) => [s.weekKey, s.startDate, s.endDate, s.startDate <= s.endDate]),
    [["2026-12-21", "2026-12-26", "2026-12-26", true],
     ["2026-12-28", "2026-12-28", "2027-01-01", true]]);

  const sunEmpty = Core.splitReportByWorkWeek({ startDate: "2026-12-20", endDate: "2026-12-25",
    companies: [comp({ startDate: "2026-12-20", endDate: "2026-12-25",
      payments: [pay("2026-12-22", 20000, "Item Terca")] })] });
  assert.ok(sunEmpty.every((s) => s.startDate <= s.endDate));
  assert.equal(Core.reportItemCount(sunEmpty[0]), 0);

  // Segunda + sábado no card semanal: sintético = detalhe = pendências.
  const seg = Core.splitReportByWorkWeek({ startDate: "2026-12-22", endDate: "2026-12-25",
    companies: [comp({ startDate: "2026-12-22", endDate: "2026-12-25", payments: [
      pay("2026-12-21", 10000, "Item Segunda"), pay("2026-12-22", 20000, "Item Terca"),
      pay("2026-12-26", 5000, "Item Sabado")] })] })[0];
  assert.deepEqual([seg.startDate, seg.endDate], ["2026-12-21", "2026-12-26"]);
  const syn = Core.frozenTotalsFor(seg, kind, (c, r) => Core.historyCompanyPeriod(c, r));
  assert.equal(syn.payableCents, 35000);
  assert.equal(Core.reportPendencies(seg, kind).total, 3);
  // Janela de cima continua regra dela (terça a sexta na semana atual).
  assert.deepEqual(Core.autoPeriodForReportWeek("2026-12-21", "2026-12-22"),
    { startDate: "2026-12-22", endDate: "2026-12-25" });
});

test("Erro 1d: semana vazia intermediária não cria card nem bloco de saída", () => {
  // Salvamento pula segmento vazio sem relatório existente.
  assert.match(app, /Semana vazia intermediária[\s\S]*?if \(segmentEmpty && !existing &&/);
  // PDF/Excel só semanas com movimento.
  assert.match(app, /function outputSegments\(draft\) \{[\s\S]*?reportItemCount\(segment\) > 0/);
  assert.match(app, /const segments = outputSegments\(state\.draft\);/);
  assert.match(app, /outputSegments\(state\.draft\)\.forEach\(\(segment\) => \{/);
  // Card vazio legado de divisão sai da lista na consolidação.
  const itemSeg = rep({ id: 101, rootId: 101, splitGroupId: 100, weekKey: "2026-12-21",
    startDate: "2026-12-22", endDate: "2026-12-25",
    companies: [comp({ startDate: "2026-12-22", endDate: "2026-12-25", payments: [pay("2026-12-22", 10000, "Item Terca")] })] });
  const emptySeg = rep({ id: 102, rootId: 102, splitGroupId: 100, weekKey: "2026-12-28",
    startDate: "2026-12-28", endDate: "2027-01-01",
    companies: [comp({ startDate: "2026-12-28", endDate: "2027-01-01" })] });
  const distantSeg = rep({ id: 103, rootId: 103, splitGroupId: 100, weekKey: "2027-01-11",
    startDate: "2027-01-11", endDate: "2027-01-12",
    companies: [comp({ startDate: "2027-01-11", endDate: "2027-01-12", payments: [pay("2027-01-12", 30000, "Item Distante")] })] });
  const { reports } = Core.consolidateDuplicateWeekReports([itemSeg, emptySeg, distantSeg]);
  assert.equal(reports.find((r) => r.id === 102).supersededByConsolidation, true);
  assert.equal(visible(reports).length, 2);
});

test("Erro 1e: semana em curso não fecha antes da sexta", () => {
  const mondayPaid = rep({ id: 10, rootId: 10, startDate: "2026-12-21", endDate: "2026-12-21",
    companies: [comp({ startDate: "2026-12-21", endDate: "2026-12-21",
      payments: [pay("2026-12-21", 10000, "Pago Segunda", "paid")] })] });
  assert.equal(Core.reportWeekState(mondayPaid, "2026-12-22", kind), "active");
  assert.equal(Core.isClosedReport(mondayPaid, "2026-12-25", kind), false);
  assert.equal(Core.isClosedReport(mondayPaid, "2026-12-26", kind), true);
  const pending = rep({ startDate: "2026-12-21", endDate: "2026-12-25", weekKey: "2026-12-21",
    companies: [comp({ payments: [pay("2026-12-25", 100, "X")] })] });
  assert.equal(Core.reportWeekState(pending, "2026-12-25", kind), "active");
  assert.equal(Core.reportWeekState(pending, "2026-12-26", kind), "past-pending");
});

test("Erro 1e: vazia mais nova só ressuscita preservada; vazia legítima prevalece", () => {
  const old = rep({ id: 14, rootId: 10, version: 4, weekKey: "2026-12-21",
    startDate: "2026-12-21", endDate: "2026-12-25",
    companies: [comp({ startDate: "2026-12-21", endDate: "2026-12-25", payments: [pay("2026-12-22", 10000, "Forn A")] })] });
  const emptyNew = rep({ id: 15, rootId: 10, version: 5, weekKey: "2026-12-21",
    startDate: "2026-12-22", endDate: "2026-12-25", savedAt: "2026-12-22T12:00:00.000Z",
    companies: [comp({ balanceCents: 77700, startDate: "2026-12-22", endDate: "2026-12-25" })] });
  const legit = Core.consolidateDuplicateWeekReports([emptyNew, old]);
  assert.equal(legit.reports.find((r) => r.id === 15).supersededByConsolidation, undefined);

  const preservedOld = { ...old, preservedBeforeTopDeletion: true };
  const rescued = Core.consolidateDuplicateWeekReports([emptyNew, preservedOld]);
  assert.equal(rescued.reports.find((r) => r.id === 15).supersededByConsolidation, true);
});

test("saídas leem o estado corrigido e cache sobe para 20261222", () => {
  assert.match(sw, /levfin-v54-20261222-semanas-juntas-separadas/);
  assert.match(index, /core\/levantamento-app\.js\?v=20261222-semanas-juntas-separadas/);
  assert.match(index, /core\/finance-core\.js\?v=20261222-semanas-juntas-separadas/);
});
