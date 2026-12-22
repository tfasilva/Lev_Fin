import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");

const kind = (payment) =>
  payment.status === "paid" ? "paid" : payment.status === "authorized" ? "authorized" : "open";

function twoWeekReport() {
  return {
    id: 10,
    rootId: 10,
    version: 2,
    startDate: "2026-12-21",
    endDate: "2027-01-01",
    referenceTime: "08:46",
    savedAt: "2026-12-21T13:13:49.000Z",
    companies: [{
      name: "Empresa A",
      bankName: "Banco Exemplo",
      balanceCents: 100000,
      startDate: "2026-12-21",
      endDate: "2027-01-01",
      referenceTime: "08:46",
      periodManual: true,
      payments: [
        { dueDate: "2026-12-22", amountCents: 10000, status: "paid", description: "Fornecedor Um | Item" },
        { dueDate: "2026-12-26", amountCents: 5000, status: "open", description: "Fornecedor Dois | Sábado" },
        { dueDate: "2026-12-29", amountCents: 30000, status: "open", description: "Fornecedor Três | Item" }
      ],
      receipts: [
        { date: "2026-12-23", amountCents: 7000, confirmed: true, description: "Cliente Um | Item" },
        { date: "2026-12-30", amountCents: 9000, confirmed: false, description: "Cliente Dois | Item" }
      ]
    }]
  };
}

test("período de 2 semanas gera 2 relatórios, cada um na sua semana", () => {
  const segments = Core.splitReportByWorkWeek(twoWeekReport());
  assert.equal(segments.length, 2);
  // Sábado com movimento entra no segmento (e no sintético) da
  // semana dele: segmento vai até sábado, nunca invertido.
  assert.deepEqual(
    segments.map((s) => [s.startDate, s.endDate, s.weekKey]),
    [["2026-12-21", "2026-12-26", "2026-12-21"], ["2026-12-28", "2027-01-01", "2026-12-28"]]
  );
  // Sábado pertence à semana útil que fechou; nada duplica nem some.
  assert.deepEqual(segments[0].companies[0].payments.map((p) => p.dueDate),
    ["2026-12-22", "2026-12-26"]);
  assert.deepEqual(segments[1].companies[0].payments.map((p) => p.dueDate), ["2026-12-29"]);
  assert.deepEqual(segments[0].companies[0].receipts.map((r) => r.date), ["2026-12-23"]);
  assert.deepEqual(segments[1].companies[0].receipts.map((r) => r.date), ["2026-12-30"]);
  const all = segments.flatMap((s) => s.companies[0].payments);
  assert.equal(all.length, 3);
  // Período da empresa recortado e manual, para abrir na semana dele.
  assert.equal(segments[1].companies[0].startDate, "2026-12-28");
  assert.equal(segments[1].companies[0].endDate, "2027-01-01");
  assert.equal(segments[1].companies[0].periodManual, true);
  // Pendências e totais por semana.
  assert.deepEqual(Core.reportPendencies(segments[0], kind), { payments: 1, receipts: 0, total: 1 });
  assert.deepEqual(Core.reportPendencies(segments[1], kind), { payments: 1, receipts: 1, total: 2 });
  const frozen = Core.frozenTotalsFor(segments[1], kind,
    (company) => ({ startDate: company.startDate, endDate: company.endDate }));
  assert.equal(frozen.payableCents, 30000);
  assert.equal(frozen.receiptsCents, 9000);
});

test("período de 1 semana continua 1 relatório inteiro", () => {
  const report = twoWeekReport();
  report.endDate = "2026-12-25";
  report.companies[0].endDate = "2026-12-25";
  report.companies[0].payments = report.companies[0].payments.slice(0, 1);
  report.companies[0].receipts = report.companies[0].receipts.slice(0, 1);
  const segments = Core.splitReportByWorkWeek(report);
  assert.equal(segments.length, 1);
  assert.equal(segments[0].startDate, "2026-12-21");
  assert.equal(segments[0].endDate, "2026-12-25");
  assert.equal(segments[0].weekKey, "2026-12-21");
  assert.equal(segments[0].companies[0].payments.length, 1);
});

test("relatório antigo atravessando semanas divide sem perder lançamento", () => {
  const legacy = twoWeekReport();
  delete legacy.weekKey;
  const segments = Core.splitReportByWorkWeek(legacy);
  const totalPayments = segments.reduce((sum, s) => sum + s.companies[0].payments.length, 0);
  const totalReceipts = segments.reduce((sum, s) => sum + s.companies[0].receipts.length, 0);
  assert.equal(totalPayments, legacy.companies[0].payments.length);
  assert.equal(totalReceipts, legacy.companies[0].receipts.length);
  // Original não é mutado pela divisão.
  assert.equal(legacy.companies[0].payments.length, 3);
  assert.equal(legacy.startDate, "2026-12-21");
});

test("semana passada com pendência desce; atual/futura fica ativa; sem pendência fecha", () => {
  const [week1, week2] = Core.splitReportByWorkWeek(twoWeekReport());
  // Na segunda da semana 1, as duas estão ativas.
  assert.equal(Core.reportWeekState(week1, "2026-12-21", kind), "active");
  assert.equal(Core.reportWeekState(week2, "2026-12-21", kind), "active");
  // Sexta da semana 1 ainda não passou.
  assert.equal(Core.reportWeekState(week1, "2026-12-25", kind), "active");
  // Sábado seguinte: semana 1 encerrou com pendência e desce.
  assert.equal(Core.reportWeekState(week1, "2026-12-26", kind), "past-pending");
  assert.equal(Core.reportWeekState(week2, "2026-12-26", kind), "active");
  // Sem pendência e já passado: histórico fechado de sempre.
  const settled = Core.splitReportByWorkWeek(twoWeekReport())[0];
  settled.companies[0].payments.forEach((p) => { p.status = "paid"; });
  assert.equal(Core.reportWeekState(settled, "2026-12-28", kind), "closed");
});

test("tela: ativos acima de dias anteriores, divisão no salvar e nas saídas", () => {
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(app, /activeHtml \+ pastPendingHtml \+ closedHtml/);
  assert.match(app, /Core\.splitReportByWorkWeek\(base, reportStatusKind\)/);
  assert.match(app, /splitLegacyMultiWeekReports\(readHistoryReports\(\)\)/);
  assert.match(app, /supersededBySplit/);
  assert.match(app, /um relatório por semana/);
  // WhatsApp, PDF e Excel também por semana.
  assert.match(app, /outputSegments\(state\.draft\)\.forEach\(\(segment\) => \{\n\s+segment\.companies\.forEach/);
  assert.match(app, /pdfSegmentRendering/);
  assert.match(app, /SEMANA \$\{dateBR\(segment\.startDate\)\}/);
  assert.match(sw, /levfin-v55-20261222-salvar-separado-semana/);
});
