import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");
const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const bootstrap = readFileSync(new URL("../host/pages/pages-bootstrap.js", import.meta.url), "utf8");

const kind = (payment) =>
  payment.status === "paid" ? "paid" : payment.status === "authorized" ? "authorized" : "open";

/* Fixtures 100% sintéticas: semana de 21/12/2026 (seg) a 25/12 (sex)
   e semana de 28/12/2026 a 01/01/2027. Nenhum dado real.
   Retorno do Thiago (22/12/2026 15:13): "quando for salvar, lá
   embaixo tem que ficar separado por semana; no saldo inicial da
   segunda semana pré seleciona o saldo que ficou para aquela
   semana." Em cima Juntos compartilha o saldo; embaixo, separado. */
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
          { dueDate: "2026-12-23", amountCents: 20000, status: "authorized", description: "Fornecedor Dois | Item" },
          { dueDate: "2026-12-26", amountCents: 1000, status: "open", description: "Fornecedor Sábado | Item" }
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

const itemDescriptions = (report) => report.companies.flatMap((company) => [
  ...company.payments.map((item) => `${company.name}|P|${item.dueDate}|${item.amountCents}|${item.description}`),
  ...company.receipts.map((item) => `${company.name}|R|${item.date}|${item.amountCents}|${item.description}`)
]).sort();

test("salvar junto grava separado por semana embaixo, sem card junto", () => {
  const joined = Core.joinWeekReports(weekA(), weekB());
  // Em cima continua junto, um saldo compartilhado.
  assert.equal(Core.isJoinedWeeksReport(joined), true);
  assert.equal(Core.reportOutputSegments(joined).length, 1);

  const segments = Core.splitReportByWorkWeek(joined, kind);
  assert.equal(segments.length, 2);
  assert.deepEqual(segments.map((segment) => segment.weekKey),
    ["2026-12-21", "2026-12-28"]);
  segments.forEach((segment) => {
    assert.equal(Core.isJoinedWeeksReport(segment), false);
    assert.equal(segment.weeksMode, undefined);
    assert.equal(segment.joinedWeekKeys, undefined);
  });
  // Cada lançamento/recebimento na sua semana; sábado na semana dele.
  assert.deepEqual(
    segments[0].companies[0].payments.map((item) => item.description),
    ["Fornecedor Pago | Item", "Fornecedor Um | Item",
     "Fornecedor Dois | Item", "Fornecedor Sábado | Item"]);
  assert.deepEqual(
    segments[1].companies[0].payments.map((item) => item.description),
    ["Fornecedor Três | Item"]);
  assert.equal(segments[0].companies[0].receipts.length, 1);
  assert.equal(segments[1].companies[0].receipts.length, 1);
  // Nenhum perdido nem duplicado: união dos segmentos = conjunto.
  assert.deepEqual(
    segments.flatMap(itemDescriptions).sort(), itemDescriptions(joined));
  // App salva pelo mesmo caminho e não esconde card separado.
  assert.match(app, /const segments = Core\.splitReportByWorkWeek\(base, reportStatusKind\);/);
  assert.match(app, /Salvar o conjunto junto NÃO esconde card separado/);
  assert.doesNotMatch(app, /record\.supersededByJoin = true;/);
  assert.match(app, /salvas embaixo separadas por semana/);
});

test("saldo inicial da segunda semana pré-seleciona a sobra que ficou para ela", () => {
  const joined = Core.joinWeekReports(weekA(), weekB());
  const [segmentA, segmentB] = Core.splitReportByWorkWeek(joined, kind);
  // Primeira semana: saldo compartilhado de cima, com carimbo.
  assert.equal(segmentA.companies[0].balanceCents, 100000);
  assert.equal(segmentA.companies[0].balanceUpdatedAtISO, "2026-12-21T11:00:00.000Z");
  assert.equal(Core.isPreAppliedBalance(segmentA.companies[0]), false);
  // Segunda: sobra da primeira = 1.000,00 - 310,00 em aberto
  // (pago já debitado não subtrai; sábado entra; recebimento
  // previsto não entra) = 690,00 pré-aplicado e rotulado.
  assert.equal(segmentB.companies[0].balanceCents, 69000);
  assert.equal(segmentB.companies[0].balancePreAppliedFromWeekKey, "2026-12-21");
  assert.equal(segmentB.companies[0].balanceUpdatedAtISO, undefined);
  assert.equal(Core.isPreAppliedBalance(segmentB.companies[0]), true);
  assert.equal(Core.balanceOriginLabel(segmentB.companies[0]),
    "Pré-aplicado da semana anterior — confira/atualize");
  // Empresa B: sobra negativa também pré-seleciona (500 - 800).
  assert.equal(segmentB.companies[1].balanceCents, -30000);
  assert.equal(Core.isPreAppliedBalance(segmentB.companies[1]), true);
  // Totais de cada semana batem com o detalhe dela.
  const summaryA = Core.companySummary(segmentA.companies[0], kind,
    { startDate: segmentA.startDate, endDate: segmentA.endDate });
  assert.equal(summaryA.afterOpenCents, 69000);
  const summaryB = Core.companySummary(segmentB.companies[0], kind,
    { startDate: segmentB.startDate, endDate: segmentB.endDate });
  assert.equal(summaryB.balanceCents, 69000);
  assert.equal(summaryB.afterOpenCents, 39000);
  assert.equal(summaryB.projectedCents, 48000);
  // Sintético do card de baixo = detalhe da semana.
  const frozenB = Core.frozenTotalsFor(segmentB, kind,
    (company) => Core.historyCompanyPeriod(company, segmentB));
  assert.equal(frozenB.companies[0].balanceCents, 69000);
  assert.equal(frozenB.companies[0].payableCents, 30000);
  assert.equal(frozenB.companies[0].afterOpenCents, 39000);
});

test("três semanas juntas: sobra acumulada pré-seleciona em cada seguinte", () => {
  const weekC = weekB();
  weekC.id = 3; weekC.rootId = 3;
  weekC.startDate = "2027-01-04"; weekC.endDate = "2027-01-08";
  weekC.weekKey = "2027-01-04";
  weekC.companies = [{
    name: "Empresa A", bankName: "Banco Exemplo",
    balanceCents: 0, balance: 0,
    startDate: "2027-01-04", endDate: "2027-01-08",
    payments: [{ dueDate: "2027-01-05", amountCents: 9000, status: "open", description: "Fornecedor Quatro | Item" }],
    receipts: []
  }];
  const joined = Core.joinWeekReports(Core.joinWeekReports(weekA(), weekB()), weekC);
  const segments = Core.splitReportByWorkWeek(joined, kind);
  assert.deepEqual(segments.map((segment) => segment.weekKey),
    ["2026-12-21", "2026-12-28", "2027-01-04"]);
  assert.equal(segments[1].companies[0].balanceCents, 69000);
  // Terceira: 1.000 - 310 (semana 1) - 300 (semana 2) = 390.
  assert.equal(segments[2].companies[0].balanceCents, 39000);
  assert.equal(segments[2].companies[0].balancePreAppliedFromWeekKey, "2026-12-28");
  assert.deepEqual(
    segments.flatMap(itemDescriptions).sort(), itemDescriptions(joined));
});

test("atualizar o saldo da segunda semana vence a pré-seleção e ela não volta ao reabrir", () => {
  const joined = Core.joinWeekReports(weekA(), weekB());
  const [segmentA, segmentB] = Core.splitReportByWorkWeek(joined, kind);
  // Abrir a segunda semana separada: pré-aplicado conferido.
  const opened = Core.applySeparateWeekBalance(segmentB, segmentA, kind);
  assert.equal(opened.report.companies[0].balanceCents, 69000);
  assert.equal(Core.isPreAppliedBalance(opened.report.companies[0]), true);
  // Ele atualiza com o saldo do banco: atualizado manda.
  const company = opened.report.companies[0];
  Core.markBalanceUpdated(company, 65000, "2026-12-28T12:00:00.000Z");
  assert.equal(Core.isPreAppliedBalance(company), false);
  const reopened = Core.applySeparateWeekBalance(opened.report, segmentA, kind);
  assert.equal(reopened.decisions[0].applied, false);
  assert.equal(reopened.report.companies[0].balanceCents, 65000);
  // Salvar o conjunto junto de novo não volta a pré-seleção por
  // cima do atualizado daquela semana (card que não foi o juntado).
  const merged = Core.mergeReportItems(
    Core.splitReportByWorkWeek(joined, kind)[1], opened.report).report;
  assert.equal(Core.isPreAppliedBalance(merged.companies[0]), true);
  Core.preserveUpdatedOwnBalances(merged, opened.report);
  assert.equal(merged.companies[0].balanceCents, 65000);
  assert.equal(Core.isPreAppliedBalance(merged.companies[0]), false);
  assert.match(app, /Core\.preserveUpdatedOwnBalances\(toSave, existing\)/);
  // Duplicado da mesma semana consolidando: atualizado manda mesmo
  // se o card pré-aplicado é mais novo.
  const preAppliedCard = Core.splitReportByWorkWeek(joined, kind)[1];
  preAppliedCard.id = 20; preAppliedCard.rootId = 20;
  preAppliedCard.savedAt = "2026-12-28T15:00:00.000Z";
  const updatedCard = JSON.parse(JSON.stringify(opened.report));
  updatedCard.id = 21; updatedCard.rootId = 21;
  updatedCard.savedAt = "2026-12-28T12:30:00.000Z";
  const consolidated = Core.consolidateDuplicateWeekReports(
    [preAppliedCard, updatedCard]);
  const visibleB = consolidated.reports.filter(
    (report) => !Core.isSupersededReport(report) &&
      report.weekKey === "2026-12-28");
  const latestB = visibleB.sort((a, b) =>
    String(b.savedAt).localeCompare(String(a.savedAt)))[0];
  assert.equal(latestB.companies[0].balanceCents, 65000);
  assert.equal(Core.isPreAppliedBalance(latestB.companies[0]), false);
});

test("abrir a segunda semana a partir do conjunto já traz a sobra pré-selecionada", () => {
  const joined = Core.joinWeekReports(weekA(), weekB());
  const onlyB = Core.extractWeekReport(joined, "2026-12-28", kind);
  assert.equal(onlyB.companies[0].payments.length, 1);
  assert.equal(onlyB.companies[0].balanceCents, 69000);
  assert.equal(Core.balanceOriginLabel(onlyB.companies[0]),
    "Pré-aplicado da semana anterior — confira/atualize");
  // App: semana anterior só dentro do conjunto de cima também vale.
  assert.match(app, /Core\.reportThroughWeek\(currentSnapshot, previousKey\)/);
  assert.match(app, /Core\.extractWeekReport\(card, weekKey, reportStatusKind\)/);
});

test("card junto já salvo pelo PR #40 se separa embaixo ao carregar, sem perder lançamento", () => {
  const joined = Core.joinWeekReports(weekA(), weekB());
  joined.id = 10; joined.rootId = 10;
  joined.savedAt = "2026-12-22T14:00:00.000Z";
  const separateA = weekA();
  separateA.supersededByJoin = true;
  separateA.joinedIntoRootId = 10;
  const separateB = weekB();
  separateB.supersededByJoin = true;
  separateB.joinedIntoRootId = 10;

  const migrated = Core.separateJoinedReportsBelow([joined, separateA, separateB], kind);
  assert.equal(migrated.changed, true);
  const visible = migrated.reports.filter((report) => !Core.isSupersededReport(report));
  // Embaixo só cards separados, um por semana, reaproveitando os
  // originais; o junto continua no backup como substituído.
  assert.deepEqual(visible.map((report) => report.weekKey).sort(),
    ["2026-12-21", "2026-12-28"]);
  assert.equal(visible.some((report) => Core.isJoinedWeeksReport(report)), false);
  assert.deepEqual(visible.map((report) => report.id).sort(), [1, 2]);
  const joinedAfter = migrated.reports.find((report) => report.id === 10);
  assert.equal(joinedAfter.supersededBySplit, true);
  // Nenhum lançamento perdido nem duplicado nos visíveis.
  assert.deepEqual(visible.flatMap(itemDescriptions).sort(),
    itemDescriptions(joined));
  // Segunda semana com a sobra pré-selecionada.
  const cardB = visible.find((report) => report.weekKey === "2026-12-28");
  assert.equal(cardB.companies[0].balanceCents, 69000);
  assert.equal(Core.isPreAppliedBalance(cardB.companies[0]), true);
  // Idempotente: carregar de novo não muda nem duplica.
  const again = Core.separateJoinedReportsBelow(migrated.reports, kind);
  assert.equal(again.changed, false);
  assert.deepEqual(
    again.reports.filter((report) => !Core.isSupersededReport(report))
      .flatMap(itemDescriptions).sort(),
    itemDescriptions(joined));
  // App migra ao carregar o histórico e ao salvar.
  assert.match(app, /Core\.separateJoinedReportsBelow\(reports, reportStatusKind\)/);
  assert.match(app, /splitLegacyMultiWeekReports\(readHistoryReports\(\)\)/);
});

test("card junto sem card separado original cria um card por semana embaixo", () => {
  const joined = Core.joinWeekReports(weekA(), weekB());
  joined.id = 10; joined.rootId = 10;
  joined.savedAt = "2026-12-22T14:00:00.000Z";
  const migrated = Core.separateJoinedReportsBelow([joined], kind);
  const visible = migrated.reports.filter((report) => !Core.isSupersededReport(report));
  assert.equal(visible.length, 2);
  assert.deepEqual(visible.flatMap(itemDescriptions).sort(),
    itemDescriptions(joined));
  assert.equal(visible.find((r) => r.weekKey === "2026-12-28")
    .companies[0].balanceCents, 69000);
});

test("em cima apaga, embaixo não: cópia preservada do conjunto continua por semana", () => {
  const joined = Core.joinWeekReports(weekA(), weekB());
  joined.id = 10; joined.rootId = 10; joined.version = 2;
  joined.savedAt = "2026-12-22T15:00:00.000Z";
  // Versão preservada tinha um item a mais na segunda semana,
  // apagado em cima na versão atual.
  const preserved = Core.joinWeekReports(weekA(), weekB());
  preserved.id = 9; preserved.rootId = 10; preserved.version = 1;
  preserved.savedAt = "2026-12-22T14:00:00.000Z";
  preserved.preservedBeforeTopDeletion = true;
  preserved.companies[0].payments.push(
    { dueDate: "2026-12-30", amountCents: 1100, status: "open", description: "Fornecedor Apagado | Item" });
  const migrated = Core.separateJoinedReportsBelow([joined, preserved], kind);
  const visible = migrated.reports.filter((report) => !Core.isSupersededReport(report));
  const cardB = visible.find((report) => report.weekKey === "2026-12-28");
  assert.equal(cardB.companies[0].payments.some(
    (item) => item.description === "Fornecedor Apagado | Item"), true);
  assert.equal(cardB.preservedBeforeTopDeletion, true);
  // Preservação ao apagar em cima separa o conjunto por semana.
  assert.match(app, /Core\.splitReportByWorkWeek\(state\.draft, reportStatusKind\)/);
  assert.match(app, /preserveDraftBelowBeforeTopDeletion\(\)/);
});

test("reabrir pelo histórico continua oferecendo Juntos/Separados", () => {
  // Estando na semana A e abrindo o card separado da semana B.
  const decision = Core.openingWeekDecision({
    currentWeekKeys: ["2026-12-21"], targetWeekKeys: ["2026-12-28"],
    currentHasContent: true, currentJoined: false, targetAlreadyContained: false
  });
  assert.equal(decision.needsChoice, true);
  assert.match(app, /const choice = await askWeekJoinChoice\(currentWeekKeys, targetWeekKeys\);/);
  // Caixa avisa que salvar grava separado embaixo.
  assert.match(app, /Ao salvar, embaixo fica separado por semana e o saldo inicial da/);
});

test("saídas coerentes com o modo de cima: junto um bloco, separado por semana", () => {
  const joined = Core.joinWeekReports(weekA(), weekB());
  const joinedSegments = Core.reportOutputSegments(joined);
  assert.equal(joinedSegments.length, 1);
  assert.equal(Core.isJoinedWeeksReport(joinedSegments[0]), true);
  const joinedSummary = Core.companySummary(joinedSegments[0].companies[0], kind,
    { startDate: joinedSegments[0].startDate, endDate: joinedSegments[0].endDate });
  assert.equal(joinedSummary.balanceCents, 100000);
  assert.equal(joinedSummary.afterOpenCents, 39000);

  const [segmentA, segmentB] = Core.splitReportByWorkWeek(joined, kind);
  assert.equal(Core.reportOutputSegments(segmentA).length, 1);
  assert.equal(Core.reportOutputSegments(segmentB).length, 1);
  // WhatsApp da segunda semana separada: Saldo Inicial pré-aplicado.
  const summaryB = Core.companySummary(segmentB.companies[0], kind,
    { startDate: segmentB.startDate, endDate: segmentB.endDate });
  const lines = Core.whatsappCompanyReportLines({
    index: 0, name: "Empresa A", bank: "Banco Exemplo",
    balancePreApplied: true,
    balanceOriginLabel: Core.balanceOriginLabel(segmentB.companies[0]),
    balanceCents: summaryB.balanceCents,
    finalCents: summaryB.afterOpenCents,
    projectedCents: summaryB.projectedCents,
    receiptsCents: summaryB.receiptsCents,
    hasReceipts: true,
    totalGeneralCents: summaryB.payableCents,
    totalAuthorizedCents: summaryB.authorizedCents,
    totalPendingCents: summaryB.pendingCents,
    totalPaidCents: summaryB.paidCents,
    days: []
  }).join("\n");
  assert.match(lines, /💵 Saldo Inicial: \*R\$ 690,00\*/);
  assert.match(lines, /Pré-aplicado da semana anterior — confira\/atualize/);
  assert.doesNotMatch(lines, /Saldo Atual/);
  // PDF/Excel leem os mesmos segmentos do modo de cima.
  assert.match(app, /const segments = outputSegments\(state\.draft\);/);
  assert.match(app, /SEMANAS JUNTAS \$\{dateBR\(segment\.startDate\)\} A \$\{dateBR\(segment\.endDate\)\} — UM LEVANTAMENTO SÓ, SALDO COMPARTILHADO/);
  assert.match(app, /Saldo inicial pré-aplicado da semana anterior — confira\/atualize/);
});

test("itens idênticos legítimos não somem nem duplicam ao separar", () => {
  const a = weekA();
  a.companies[0].payments.push(
    { dueDate: "2026-12-22", amountCents: 10000, status: "open", description: "Fornecedor Um | Item" });
  const joined = Core.joinWeekReports(a, weekB());
  const segments = Core.splitReportByWorkWeek(joined, kind);
  assert.deepEqual(segments.flatMap(itemDescriptions).sort(),
    itemDescriptions(joined));
  assert.equal(segments[0].companies[0].payments.filter(
    (item) => item.description === "Fornecedor Um | Item").length, 2);
});

test("cache v55 salvar-separado-semana nas referências", () => {
  assert.match(sw, /levfin-v55-20261222-salvar-separado-semana/);
  assert.match(sw, /core\/levantamento-app\.js\?v=20261222-salvar-separado-semana/);
  assert.match(index, /core\/finance-core\.js\?v=20261222-salvar-separado-semana/);
  assert.match(bootstrap, /VERSION_QUERY = "20261222-salvar-separado-semana"/);
});
