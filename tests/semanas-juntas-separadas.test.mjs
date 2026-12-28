import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");
const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");
const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const bootstrap = readFileSync(new URL("../host/pages/pages-bootstrap.js", import.meta.url), "utf8");

const kind = (payment) =>
  payment.status === "paid" ? "paid" : payment.status === "authorized" ? "authorized" : "open";

/* Fixtures sintéticas: semana de 21/12/2026 (seg) a 25/12 (sex) e
   semana de 28/12/2026 a 01/01/2027. Nenhum dado real. */
function weekA() {
  return {
    id: 1, rootId: 1, version: 1,
    startDate: "2026-12-21", endDate: "2026-12-25", weekKey: "2026-12-21",
    referenceTime: "08:00", savedAt: "2026-12-21T14:00:00.000Z",
    companies: [
      {
        name: "Empresa A", bankName: "Banco Exemplo",
        balanceCents: 100000, balance: 1000,
        balanceUpdatedAtISO: "2026-12-21T11:00:00.000Z",
        balanceUpdatedAt: "21/12/2026 às 08:00",
        startDate: "2026-12-21", endDate: "2026-12-25",
        payments: [
          { dueDate: "2026-12-21", amountCents: 5000, status: "paid", paidAt: "2026-12-21T10:00:00.000Z", description: "Fornecedor Pago | Item" },
          { dueDate: "2026-12-22", amountCents: 10000, status: "open", description: "Fornecedor Um | Item" },
          { dueDate: "2026-12-23", amountCents: 20000, status: "authorized", description: "Fornecedor Dois | Item" }
        ],
        receipts: [
          { date: "2026-12-24", amountCents: 7000, confirmed: false, description: "Cliente Um | Item" }
        ]
      },
      {
        name: "Empresa B", bankName: "Banco Exemplo",
        balanceCents: 50000, balance: 500,
        balanceUpdatedAtISO: "2026-12-21T11:00:00.000Z",
        startDate: "2026-12-21", endDate: "2026-12-25",
        payments: [
          { dueDate: "2026-12-22", amountCents: 80000, status: "open", description: "Fornecedor B | Item" }
        ],
        receipts: []
      }
    ]
  };
}

function weekB() {
  return {
    id: 2, rootId: 2, version: 1,
    startDate: "2026-12-28", endDate: "2027-01-01", weekKey: "2026-12-28",
    referenceTime: "08:00", savedAt: "2026-12-21T14:05:00.000Z",
    companies: [
      {
        name: "Empresa A", bankName: "Banco Exemplo",
        balanceCents: 0, balance: 0,
        startDate: "2026-12-28", endDate: "2027-01-01",
        payments: [
          { dueDate: "2026-12-29", amountCents: 30000, status: "open", description: "Fornecedor Três | Item" }
        ],
        receipts: [
          { date: "2026-12-30", amountCents: 9000, confirmed: false, description: "Cliente Dois | Item" }
        ]
      },
      {
        name: "Empresa B", bankName: "Banco Exemplo",
        balanceCents: 12300, balance: 123,
        balanceUpdatedAtISO: "2026-12-28T11:00:00.000Z",
        balanceUpdatedAt: "28/12/2026 às 08:00",
        startDate: "2026-12-28", endDate: "2027-01-01",
        payments: [
          { dueDate: "2026-12-29", amountCents: 4000, status: "open", description: "Fornecedor B2 | Item" }
        ],
        receipts: []
      }
    ]
  };
}

test("caixa abre ao abrir outra semana; mesma semana e rascunho vazio não perguntam", () => {
  const other = Core.openingWeekDecision({
    currentWeekKeys: ["2026-12-21"], targetWeekKeys: ["2026-12-28"],
    currentHasContent: true, currentJoined: false, targetAlreadyContained: false
  });
  assert.equal(other.needsChoice, true);
  assert.deepEqual(other.newWeekKeys, ["2026-12-28"]);

  assert.equal(Core.openingWeekDecision({
    currentWeekKeys: ["2026-12-21"], targetWeekKeys: ["2026-12-21"],
    currentHasContent: true, currentJoined: false, targetAlreadyContained: false
  }).needsChoice, false);
  // Rascunho vazio não tem o que juntar: abrir é só abrir.
  assert.equal(Core.openingWeekDecision({
    currentWeekKeys: ["2026-12-21"], targetWeekKeys: ["2026-12-28"],
    currentHasContent: false, currentJoined: false, targetAlreadyContained: false
  }).needsChoice, false);
  // Conjunto já junto e já contido não pergunta; com item novo, pergunta.
  assert.equal(Core.openingWeekDecision({
    currentWeekKeys: ["2026-12-21", "2026-12-28"], targetWeekKeys: ["2026-12-28"],
    currentHasContent: true, currentJoined: true, targetAlreadyContained: true
  }).needsChoice, false);
  // Card separado de semana já junta pergunta: ele pode querer ela sozinha.
  assert.equal(Core.openingWeekDecision({
    currentWeekKeys: ["2026-12-21", "2026-12-28"], targetWeekKeys: ["2026-12-28"],
    currentHasContent: true, currentJoined: true, targetAlreadyContained: true,
    targetSeparateCard: true
  }).needsChoice, true);
  assert.equal(Core.openingWeekDecision({
    currentWeekKeys: ["2026-12-21", "2026-12-28"], targetWeekKeys: ["2026-12-28"],
    currentHasContent: true, currentJoined: true, targetAlreadyContained: false
  }).needsChoice, true);
});

test("caixa profissional: Juntos/Separados/Cancelar/×, Esc não fecha, cancelar não muda nada", () => {
  assert.match(html, /id="weekJoinDialog"/);
  assert.match(html, /id="weekJoinTogetherButton"[^>]*>\s*<strong>🗓️ Juntos<\/strong>/);
  assert.match(html, /id="weekJoinSeparateButton"[^>]*>\s*<strong>📂 Separados<\/strong>/);
  assert.match(html, /id="weekJoinCancelButton"[^>]*>Cancelar<\/button>/);
  assert.match(html, /id="weekJoinCloseButton"[^>]*aria-label="Fechar sem alterar nada">×<\/button>/);
  assert.match(css, /\.week-join-dialog \{/);
  assert.match(css, /\.week-join-option:hover/);
  // Fecha só pelo ×/Cancelar ou escolhendo.
  assert.match(app, /const onDialogCancel = \(event\) => event\.preventDefault\(\);/);
  assert.match(app, /dialog\.addEventListener\("cancel", onDialogCancel\)/);
  // Os dois caminhos de abertura perguntam antes de aplicar.
  assert.match(app, /const choice = await askWeekJoinChoice\(currentWeekKeys, targetWeekKeys\);/);
  assert.match(app, /if \(!choice\) \{\s*\n\s+notify\("Abertura cancelada — nada foi alterado\."\);/);
  assert.match(app, /notify\("Troca de semana cancelada — nada foi alterado\."\)/);
  assert.match(app, /event\.target\.value = beforeValue;/);
});

test("Juntos: um levantamento só, período cobre as duas, sem duplicar lançamento nem saldo", () => {
  const a = weekA();
  const b = weekB();
  const joined = Core.joinWeekReports(a, b);
  assert.equal(Core.isJoinedWeeksReport(joined), true);
  assert.deepEqual(joined.joinedWeekKeys, ["2026-12-21", "2026-12-28"]);
  assert.equal(joined.startDate, "2026-12-21");
  assert.equal(joined.endDate, "2027-01-01");
  assert.equal(joined.companies[0].startDate, "2026-12-21");
  assert.equal(joined.companies[0].endDate, "2027-01-01");
  assert.equal(joined.companies[0].periodManual, true);
  // Lançamentos e recebimentos das duas, uma vez cada.
  assert.equal(joined.companies[0].payments.length, 4);
  assert.equal(joined.companies[0].receipts.length, 2);
  assert.equal(joined.companies[1].payments.length, 2);
  // Saldo compartilhado é o de cima, um só: não soma o da outra semana.
  assert.equal(joined.companies[0].balanceCents, 100000);
  assert.equal(joined.companies[1].balanceCents, 50000);
  const summary = Core.companySummary(joined.companies[0], kind,
    { startDate: joined.startDate, endDate: joined.endDate });
  // Pago antes da atualização não subtrai de novo; abertos das duas subtraem.
  assert.equal(summary.paidAlreadyDebitedCents, 5000);
  assert.equal(summary.openForBalanceCents, 60000);
  assert.equal(summary.afterOpenCents, 40000);
  // Projeção com recebimentos separada, das duas semanas.
  assert.equal(summary.receiptsCents, 16000);
  assert.equal(summary.projectedCents, 56000);
  // Em cima e nas saídas é um só; ao salvar, embaixo separa por
  // semana (retorno do Thiago, 22/12/2026). Originais intactos.
  assert.equal(Core.splitReportByWorkWeek(joined, kind).length, 2);
  assert.equal(Core.reportOutputSegments(joined).length, 1);
  assert.equal(a.companies[0].payments.length, 3);
  assert.equal(b.companies[0].payments.length, 1);
  // Item idêntico nos dois cards não duplica ao juntar.
  const bDup = weekB();
  bDup.companies[0].payments.push({ ...weekA().companies[0].payments[1] });
  assert.equal(Core.joinWeekReports(weekA(), bDup).companies[0].payments.length, 4);
});

test("Juntos com saldo de cima vazio aproveita o atualizado da outra, sem inventar", () => {
  const a = weekA();
  a.companies[0].balanceCents = 0;
  a.companies[0].balance = 0;
  delete a.companies[0].balanceUpdatedAtISO;
  delete a.companies[0].balanceUpdatedAt;
  const b = weekB();
  b.companies[0].balanceCents = 77700;
  b.companies[0].balanceUpdatedAtISO = "2026-12-28T11:00:00.000Z";
  const joined = Core.joinWeekReports(a, b);
  assert.equal(joined.companies[0].balanceCents, 77700);
  assert.equal(Core.isPreAppliedBalance(joined.companies[0]), false);
});

test("Separado nasce desticado: sobra disponível sem entrar; ticar pré-seleciona", () => {
  const { report, decisions } = Core.applySeparateWeekBalance(weekB(), weekA(), kind);
  assert.equal(decisions[0].applied, false);
  assert.equal(decisions[0].reason, "previous-balance-not-used");
  assert.equal(decisions[0].availableCents, 70000);
  assert.equal(report.companies[0].balanceCents, 0);
  assert.equal(report.companies[0].previousBalanceCents, 70000);
  assert.equal(report.companies[0].previousBalanceFromWeekKey, "2026-12-21");
  assert.equal(Core.isPreAppliedBalance(report.companies[0]), false);
  assert.equal(Core.previousBalanceChoiceLabel(report.companies[0]),
    "Saldo anterior não utilizado");
  assert.equal(decisions[1].applied, false);
  assert.equal(decisions[1].reason, "updated-own-balance");
  assert.equal(report.companies[1].balanceCents, 12300);
  let summary = Core.companySummary(report.companies[0], kind,
    { startDate: report.startDate, endDate: report.endDate });
  assert.equal(summary.afterOpenCents, -30000);
  assert.equal(summary.projectedCents, -21000);
  Core.setUsePreviousBalance(report.companies[0], true);
  assert.equal(report.companies[0].balanceCents, 70000);
  assert.equal(Core.balanceOriginLabel(report.companies[0]),
    "Saldo anterior utilizado — confira/atualize");
  summary = Core.companySummary(report.companies[0], kind,
    { startDate: report.startDate, endDate: report.endDate });
  assert.equal(summary.afterOpenCents, 40000);
  assert.equal(summary.projectedCents, 49000);
  assert.equal(Core.reportOutputSegments(report).length, 1);
});

test("Separado com saldo real próprio não é sobrescrito pelo anterior", () => {
  const b = weekB();
  b.companies[0].balanceCents = 65000;
  b.companies[0].balanceUpdatedAtISO = "2026-12-28T11:00:00.000Z";
  const updated = Core.applySeparateWeekBalance(b, weekA(), kind);
  assert.equal(updated.decisions[0].applied, false);
  assert.equal(updated.decisions[0].availableCents, 70000);
  assert.equal(updated.report.companies[0].balanceCents, 65000);
  const legacy = weekB();
  legacy.companies[0].balanceCents = 43210;
  const kept = Core.applySeparateWeekBalance(legacy, weekA(), kind);
  assert.equal(kept.decisions[0].reason, "balance-already-informed");
  assert.equal(kept.report.companies[0].balanceCents, 43210);
  const none = Core.applySeparateWeekBalance(weekB(), null, kind);
  assert.equal(none.decisions[0].applied, false);
  assert.equal(none.report.companies[0].balanceCents, 0);
});

test("editar depois do tique mantém tique; desticar mantém saldo real", () => {
  const { report } = Core.applySeparateWeekBalance(weekB(), weekA(), kind);
  const company = report.companies[0];
  Core.setUsePreviousBalance(company, true);
  Core.markBalanceUpdated(company, 65000, "2026-12-28T12:00:00.000Z",
    { preservePreviousChoice: true });
  assert.equal(Core.usesPreviousBalance(company), true);
  assert.equal(Core.balanceOriginLabel(company),
    "Saldo anterior utilizado e ajustado — confira/atualize");
  const a2 = weekA();
  a2.companies[0].balanceCents = 200000;
  const reopened = Core.applySeparateWeekBalance(report, a2, kind);
  assert.equal(reopened.report.companies[0].balanceCents, 65000);
  assert.equal(reopened.decisions[0].availableCents, 170000);
  Core.setUsePreviousBalance(company, false);
  assert.equal(company.balanceCents, 65000);
  assert.equal(Core.usesPreviousBalance(company), false);
  assert.match(app, /preservePreviousChoice: Core\.usesPreviousBalance\(company\)/);
  assert.match(app, /Saldo inicial \(saldo anterior utilizado\) \(R\$\):/);
});

test("regra do saldo: pago depois da atualização conta contra aquele saldo", () => {
  const a = weekA();
  a.companies[0].payments[1].status = "paid";
  a.companies[0].payments[1].paidAt = "2026-12-21T13:00:00.000Z"; // depois das 11:00Z
  const leftover = Core.previousWeekLeftover(a, weekB().companies[0], kind, 2);
  // 1.000,00 - 100,00 (pago depois) - 200,00 (autorizado) = 700,00
  assert.equal(leftover.cents, 70000);
  assert.equal(leftover.summary.paidAfterBalanceUpdateCents, 10000);
});

test("WhatsApp coerente nos dois modos: junto um bloco, separado desticado não usa anterior", () => {
  const joined = Core.joinWeekReports(weekA(), weekB());
  const joinedSummary = Core.companySummary(joined.companies[0], kind,
    { startDate: joined.startDate, endDate: joined.endDate });
  const joinedLines = Core.whatsappCompanyReportLines({
    index: 0, name: "Empresa A", bank: "Banco Exemplo",
    weeksJoinedLabel: "Semanas juntas: 21/12/2026 a 01/01/2027 — um levantamento só, saldo compartilhado",
    balanceCents: joinedSummary.balanceCents,
    finalCents: joinedSummary.afterOpenCents,
    projectedCents: joinedSummary.projectedCents,
    receiptsCents: joinedSummary.receiptsCents,
    hasReceipts: true,
    totalGeneralCents: joinedSummary.payableCents,
    totalAuthorizedCents: joinedSummary.authorizedCents,
    totalPendingCents: joinedSummary.pendingCents,
    totalPaidCents: joinedSummary.paidCents,
    days: []
  }).join("\n");
  assert.match(joinedLines, /Semanas juntas: 21\/12\/2026 a 01\/01\/2027/);
  assert.match(joinedLines, /💵 Saldo Atual: \*R\$ 1\.000,00\*/);
  assert.match(joinedLines, /Saldo Final: \*R\$ 400,00\*/);
  assert.match(joinedLines, /Saldo projetado com recebimentos: \*R\$ 560,00\*/);

  const { report } = Core.applySeparateWeekBalance(weekB(), weekA(), kind);
  const separateSummary = Core.companySummary(report.companies[0], kind,
    { startDate: report.startDate, endDate: report.endDate });
  const separateLines = Core.whatsappCompanyReportLines({
    index: 0, name: "Empresa A", bank: "Banco Exemplo",
    balancePreApplied: Core.isPreAppliedBalance(report.companies[0]),
    balanceOriginLabel: Core.balanceOriginLabel(report.companies[0]),
    previousBalanceNotUsedLabel: Core.PREVIOUS_BALANCE_NOT_USED_LABEL,
    balanceCents: separateSummary.balanceCents,
    finalCents: separateSummary.afterOpenCents,
    projectedCents: separateSummary.projectedCents,
    receiptsCents: separateSummary.receiptsCents,
    hasReceipts: true,
    totalGeneralCents: separateSummary.payableCents,
    totalAuthorizedCents: separateSummary.authorizedCents,
    totalPendingCents: separateSummary.pendingCents,
    totalPaidCents: separateSummary.paidCents,
    days: []
  }).join("\n");
  assert.match(separateLines, /💵 Saldo Atual: \*R\$ 0,00\*/);
  assert.doesNotMatch(separateLines, /Saldo anterior não utilizado/);
  assert.doesNotMatch(separateLines, /Saldo Inicial/);
  // App alimenta o formatador e as saídas pelo mesmo conjunto.
  assert.match(app, /balancePreApplied: Core\.isPreAppliedBalance\(company\)/);
  assert.match(app, /weeksJoinedLabel: joinedDraft/);
  assert.match(app, /outputSegments\(state\.draft\)\.forEach\(\(segment\) => \{/);
  assert.match(app, /const segments = Core\.reportOutputSegments\(\{/);
});

test("PDF e Excel coerentes: mesmo conjunto, sem anterior não utilizado e semanas juntas", () => {
  assert.match(app, /const segments = outputSegments\(state\.draft\);/);
  assert.doesNotMatch(app, /· anterior não utilizado/);
  assert.doesNotMatch(app, /previousBalanceChoiceLabel/);
  assert.match(app, /Semanas juntas — um levantamento só, saldo compartilhado/);
  assert.match(app, /SEMANAS JUNTAS \$\{dateBR\(segment\.startDate\)\} A \$\{dateBR\(segment\.endDate\)\} — UM LEVANTAMENTO SÓ, SALDO COMPARTILHADO/);
  assert.match(app, /`SEMANA \$\{dateBR\(segment\.startDate\)\} A \$\{dateBR\(segment\.endDate\)\}`/);
  assert.match(app, /"Origem do saldo"/);
  assert.match(app, /ponto de partida editável/);
  // Separado atravessando semanas continua um bloco por semana.
  const twoWeeks = weekA();
  twoWeeks.endDate = "2027-01-01";
  twoWeeks.companies[0].payments.push(
    { dueDate: "2026-12-29", amountCents: 30000, status: "open", description: "Fornecedor Três | Item" });
  assert.equal(Core.reportOutputSegments(twoWeeks).length, 2);
});

test("histórico: card junto antigo se separa embaixo; salvar separado reaproveita o card da semana", () => {
  const joined = Core.joinWeekReports(weekA(), weekB());
  joined.id = 10; joined.rootId = 10; joined.savedAt = "2026-12-22T14:00:00.000Z";
  const separateA = weekA();
  const { reports, changed } = Core.consolidateDuplicateWeekReports([joined, separateA]);
  assert.equal(changed, false);
  assert.equal(reports.length, 2);
  // Salvar separado da semana A não reaproveita o card junto.
  const segmentA = Core.splitReportByWorkWeek(weekA())[0];
  assert.equal(Core.findWeekReportToReuse([joined], segmentA), null);
  assert.equal(Core.findWeekReportToReuse([joined, separateA], segmentA).id, 1);
  // Card junto já salvo se separa por semana embaixo ao carregar,
  // reaproveitando o card separado da semana sem duplicar item.
  const separated = Core.separateJoinedReportsBelow([joined, separateA], kind);
  assert.equal(separated.changed, true);
  const visible = separated.reports.filter((r) => !Core.isSupersededReport(r));
  assert.equal(visible.length, 2);
  assert.equal(visible.some((r) => Core.isJoinedWeeksReport(r)), false);
  assert.equal(visible.find((r) => r.weekKey === "2026-12-21").id, 1);
  // Estado da semana: junto só fecha depois da sexta da última.
  assert.equal(Core.reportWeekState(joined, "2026-12-28", kind), "active");
  assert.equal(Core.reportWeekState(joined, "2027-01-02", kind), "past-pending");
  const settled = Core.joinWeekReports(weekA(), weekB());
  settled.companies.forEach((company) => {
    company.payments.forEach((payment) => { payment.status = "paid"; });
    company.receipts.forEach((receipt) => { receipt.confirmed = true; });
  });
  assert.equal(Core.reportWeekState(settled, "2027-01-02", kind), "closed");
  // App: salvar junto grava separado por semana embaixo, sem
  // esconder card separado; campos sobrevivem ao backup.
  assert.match(app, /Core\.separateJoinedReportsBelow\(reports, reportStatusKind\)/);
  assert.match(app, /Salvar o conjunto junto NÃO esconde card separado/);
  assert.doesNotMatch(app, /record\.supersededByJoin = true;/);
  assert.match(app, /delete record\.supersededByJoin;/);
  assert.match(app, /normalized\.weeksMode = "juntas";/);
  assert.match(app, /normalized\.balancePreAppliedFromWeekKey =/);
  assert.match(app, /Semanas juntas \(\$\{Core\.reportWeekKeysOf\(report\)\.length\} semanas/);
});

test("nenhuma opção perde lançamento: separado preserva em cima embaixo antes de trocar", () => {
  assert.match(app, /async function preserveCurrentDraftBelow\(\)/);
  assert.match(app, /if \(decision\.needsChoice && !await preserveCurrentDraftBelow\(\)\) return;/);
  assert.match(app, /if \(!await preserveCurrentDraftBelow\(\)\) return false;/);
  // Em cima apaga, embaixo não: preservação continua a de sempre.
  assert.match(app, /preserveDraftBelowBeforeTopDeletion\(\)/);
  // Automático não desfaz semanas juntas em silêncio.
  assert.match(app, /o automático de uma semana só não desfaz o conjunto/);
});

test("cache v55 nas referências", () => {
  assert.match(sw, /levfin-v66-20261228-saldo-dados-empresa/);
  assert.match(sw, /core\/levantamento-app\.js\?v=20261228-saldo-dados-empresa/);
  assert.match(index, /core\/finance-core\.js\?v=20261228-saldo-dados-empresa/);
  assert.match(index, /core\/levantamento\.css\?v=20261228-saldo-dados-empresa/);
  assert.match(bootstrap, /VERSION_QUERY = "20261228-saldo-dados-empresa"/);
});

test("semana separada do conjunto traz só os itens dela e nasce desticada", () => {
  const joined = Core.joinWeekReports(weekA(), weekB());
  const onlyB = Core.extractWeekReport(joined, "2026-12-28");
  assert.equal(Core.isJoinedWeeksReport(onlyB), false);
  assert.equal(onlyB.companies[0].payments.length, 1);
  assert.equal(onlyB.companies[0].receipts.length, 1);
  assert.equal(onlyB.companies[0].balanceCents, 0);
  const throughA = Core.reportThroughWeek(joined, "2026-12-21");
  const { report, decisions } = Core.applySeparateWeekBalance(onlyB, throughA, kind);
  assert.equal(decisions[0].applied, false);
  assert.equal(decisions[0].availableCents, 70000);
  assert.equal(report.companies[0].balanceCents, 0);
  assert.equal(Core.previousBalanceChoiceLabel(report.companies[0]),
    "Saldo anterior não utilizado");
  assert.match(app, /Core\.extractWeekReport\(card, weekKey, reportStatusKind\)/);
  assert.match(app, /Core\.reportThroughWeek\(joinedContaining, previousKey\)/);
});
