import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");

const kind = (payment) =>
  payment.status === "paid" ? "paid" : payment.status === "authorized" ? "authorized" : "open";

function closedReport(id, endDate, paidCents, receiptsCents) {
  return {
    id,
    startDate: endDate,
    endDate,
    savedAt: `${endDate}T20:00:00.000Z`,
    companies: [{
      name: "Empresa A",
      balanceCents: 100000,
      payments: [{ dueDate: endDate, amountCents: paidCents, status: "paid" }],
      receipts: [{ date: endDate, amountCents: receiptsCents, confirmed: true }]
    }],
    frozenTotals: {
      balanceCents: 100000,
      payableCents: paidCents,
      paidCents,
      openForBalanceCents: 0,
      receiptsCents,
      afterOpenCents: 100000,
      projectedCents: 100000 + receiptsCents,
      companies: []
    }
  };
}

test("semana do histórico vai de segunda a domingo", () => {
  assert.deepEqual(Core.weekRangeForISODate("2026-12-12"), {
    startDate: "2026-12-07",
    endDate: "2026-12-13",
    key: "2026-12-07",
    label: "Semana de 07/12 a 13/12/2026"
  });
  assert.equal(Core.weekRangeForISODate("2026-12-13").startDate, "2026-12-07");
  assert.equal(Core.weekRangeForISODate("2026-12-14").startDate, "2026-12-14");
  assert.deepEqual(
    (({ startDate, endDate, label }) => ({ startDate, endDate, label }))(Core.weekRangeForISODate("2026-12-31")),
    { startDate: "2026-12-28", endDate: "2027-01-03", label: "Semana de 28/12 a 03/01/2027" }
  );
  assert.equal(Core.weekRangeForISODate("31/12/2026"), null);
});

test("dias fechados são agrupados por semana com sintético somado", () => {
  const groups = Core.groupClosedReportsByWeek([
    closedReport(1, "2026-12-11", 40000, 10000), // sexta
    closedReport(2, "2026-12-12", 30000, 5000),  // sábado, mesma semana
    closedReport(3, "2026-12-14", 20000, 7000)   // segunda, semana seguinte
  ], kind, null);

  assert.equal(groups.length, 2);
  assert.equal(groups[0].label, "Semana de 14/12 a 20/12/2026");
  assert.deepEqual(groups[0].reports.map((report) => report.id), [3]);
  assert.equal(groups[1].label, "Semana de 07/12 a 13/12/2026");
  assert.deepEqual(groups[1].reports.map((report) => report.id), [2, 1]);
  assert.equal(groups[1].totals.paidCents, 70000);
  assert.equal(groups[1].totals.receiptsCents, 15000);
  assert.equal(groups[1].totals.openForBalanceCents, 0);
  assert.equal(groups[1].totals.projectedCents, 215000);
});

test("virada do dia: anterior sem pendência arquiva fechado e abre o dia atual", () => {
  const draft = {
    startDate: "2026-12-11",
    endDate: "2026-12-11",
    _workDateISO: "2026-12-11",
    companies: [{
      name: "Empresa A",
      balanceCents: 100000,
      payments: [{ dueDate: "2026-12-11", amountCents: 40000, status: "paid" }],
      receipts: [{ date: "2026-12-11", amountCents: 10000, confirmed: true }]
    }]
  };
  const plan = Core.previousDayRolloverPlan(draft, "2026-12-12", kind);
  assert.equal(plan.action, "archive-and-start-new");
  assert.equal(plan.archive, true);
  assert.equal(plan.startNew, true);
  assert.equal(plan.closed, true);
  assert.equal(plan.syntheticOnly, true);
  assert.equal(plan.pendencies.total, 0);
});

test("virada do dia: anterior com pendência arquiva ativo, sem esconder a pendência", () => {
  const draft = {
    startDate: "2026-12-11",
    endDate: "2026-12-11",
    _workDateISO: "2026-12-11",
    companies: [{
      name: "Empresa A",
      balanceCents: 100000,
      payments: [{ dueDate: "2026-12-11", amountCents: 40000, status: "authorized" }],
      receipts: [{ date: "2026-12-11", amountCents: 10000, confirmed: false }]
    }]
  };
  const plan = Core.previousDayRolloverPlan(draft, "2026-12-12", kind);
  assert.equal(plan.action, "archive-and-start-new");
  assert.equal(plan.archive, true);
  assert.equal(plan.startNew, true);
  assert.equal(plan.closed, false);
  assert.equal(plan.syntheticOnly, false);
  assert.deepEqual(plan.pendencies, { payments: 1, receipts: 1, total: 2 });
});

test("virada do dia não fecha dia atual, futuro nem antigo aberto hoje", () => {
  const base = {
    startDate: "2026-12-11",
    endDate: "2026-12-11",
    companies: [{ name: "Empresa A", balanceCents: 1, payments: [], receipts: [] }]
  };
  assert.equal(Core.previousDayRolloverPlan({ ...base, endDate: "2026-12-12" }, "2026-12-12", kind).action, "keep");
  assert.equal(Core.previousDayRolloverPlan({ ...base, endDate: "2026-12-13" }, "2026-12-12", kind).action, "keep");
  assert.equal(
    Core.previousDayRolloverPlan({ ...base, _workDateISO: "2026-12-12" }, "2026-12-12", kind).reason,
    "opened-intentionally-today"
  );
  const empty = {
    startDate: "2026-12-11",
    endDate: "2026-12-11",
    _workDateISO: "2026-12-11",
    companies: [{ name: "Empresa A", balanceCents: 0, payments: [], receipts: [] }]
  };
  assert.deepEqual(
    (({ action, archive, startNew }) => ({ action, archive, startNew }))(Core.previousDayRolloverPlan(empty, "2026-12-12", kind)),
    { action: "start-new", archive: false, startNew: true }
  );
});


test("identidade LevvFinn no cabeçalho, trava, favicon e PWA", () => {
  const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const manifest = JSON.parse(readFileSync(new URL("../manifest.webmanifest", import.meta.url), "utf8"));
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(index, /class="brand-logo"><img src="assets\/logo-levvfinn\.svg\?v=20261212-layout-ocr"/);
  assert.match(index, /class="app-lock-logo"><img src="assets\/logo-levvfinn\.svg\?v=20261212-layout-ocr"/);
  assert.match(index, /rel="icon" type="image\/svg\+xml" href="icons\/favicon\.svg/);
  assert.match(index, /rel="apple-touch-icon" href="icons\/apple-touch-icon\.svg/);
  assert.deepEqual(manifest.icons.map((icon) => icon.sizes), ["192x192", "512x512", "512x512"]);
  assert.ok(manifest.icons.every((icon) => icon.type === "image/svg+xml" && icon.src.endsWith("20261212-layout-ocr")));
  assert.match(sw, /levfin-v54-20261222-semanas-juntas-separadas/);
  assert.match(sw, /assets\/logo-levvfinn\.svg/);
});

test("apagar em cima não apaga embaixo: preserva no histórico/semana antes", () => {
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  // Todos os caminhos de apagar/limpar em cima preservam antes;
  // se não preservar, não apaga.
  assert.match(app, /async function preserveDraftBelowBeforeTopDeletion\(\)/);
  assert.equal((app.match(/if \(!await preserveDraftBelowBeforeTopDeletion\(\)\) return;/g) || []).length, 5);
  assert.match(app, /archiveDraftToHistory\(\s*\{ \.\.\.segment, id: null, rootId: null/);
  assert.match(app, /matchesIdentity = \(report, segment\)/);
  assert.match(app, /preservedOlder = allReports\.filter/);
  assert.match(app, /preservado ao apagar em cima — continua salvo embaixo/);
  assert.match(app, /onlyPreservedCopy/);
  assert.match(html, /Apagar lançamento\/dia em cima não apaga embaixo/);
});
