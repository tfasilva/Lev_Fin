import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");

function report(overrides = {}) {
  return {
    id: 1,
    rootId: 1,
    version: 1,
    startDate: "2026-12-21",
    endDate: "2026-12-25",
    weekKey: "2026-12-21",
    referenceTime: "08:00",
    savedAt: "2026-12-21T18:57:00.000Z",
    companies: [{
      name: "Empresa A",
      balanceCents: 100000,
      startDate: "2026-12-21",
      endDate: "2026-12-25",
      payments: [
        { dueDate: "2026-12-22", amountCents: 10000, status: "open", description: "Fornecedor Um | Item" },
        { dueDate: "2026-12-23", amountCents: 20000, status: "open", description: "Fornecedor Dois | Item" }
      ],
      receipts: [
        { date: "2026-12-24", amountCents: 5000, confirmed: false, description: "Cliente Um | Item" }
      ]
    }],
    ...overrides
  };
}

function visibleLatest(reports) {
  const byRoot = new Map();
  reports
    .filter((r) => r.supersededBySplit !== true && r.supersededByConsolidation !== true)
    .forEach((r) => {
      const root = r.rootId || r.id;
      const current = byRoot.get(root);
      if (!current || (r.version || 1) > (current.version || 1)) byRoot.set(root, r);
    });
  return [...byRoot.values()];
}

test("reprodução: preservado com dados + vazio novo do mesmo período viram um card só", () => {
  const preserved = report({ id: 14, rootId: 10, version: 4, preservedBeforeTopDeletion: true });
  const emptyNew = report({
    id: 20, rootId: 20, version: 1,
    savedAt: "2026-12-21T19:09:00.000Z",
    companies: [{ name: "Empresa A", balanceCents: 90000, startDate: "2026-12-21", endDate: "2026-12-25", payments: [], receipts: [] }]
  });
  const nextWeek = report({
    id: 30, rootId: 30, version: 2,
    startDate: "2026-12-28", endDate: "2026-12-30", weekKey: "2026-12-28",
    savedAt: "2026-12-21T19:11:00.000Z",
    companies: [{ name: "Empresa A", balanceCents: 100000, startDate: "2026-12-28", endDate: "2026-12-30",
      payments: [{ dueDate: "2026-12-29", amountCents: 30000, status: "open", description: "Fornecedor Três | Item" }],
      receipts: [] }]
  });

  const { reports, changed } = Core.consolidateDuplicateWeekReports([emptyNew, preserved, nextWeek]);
  assert.equal(changed, true);
  const visible = visibleLatest(reports);
  // Um card por semana útil: semana de 21/12 e semana de 28/12.
  assert.equal(visible.length, 2);
  const week = visible.find((r) => r.weekKey === "2026-12-21");
  // União: itens do preservado entram e o saldo é o da versão
  // mais nova (o vazio novo), nenhum lançamento/pendência se perde.
  assert.equal(week.companies[0].payments.length, 2);
  assert.equal(week.companies[0].receipts.length, 1);
  assert.equal(week.companies[0].balanceCents, 90000);
  assert.equal(week.preservedBeforeTopDeletion, true);
  // O vazio continua no backup como versão anterior do card unido.
  const empty = reports.find((r) => r.id === 20);
  assert.equal(empty.rootId, week.rootId);
  assert.ok(empty.version < week.version);
  // Idempotente: abrir o histórico de novo não muda mais nada.
  assert.equal(Core.consolidateDuplicateWeekReports(reports).changed, false);
});

test("dois cards da mesma semana com dados distintos unem sem duplicar idêntico", () => {
  const a = report({ id: 11, rootId: 10, version: 2 });
  const b = report({
    id: 21, rootId: 20, version: 1,
    savedAt: "2026-12-21T19:09:00.000Z",
    companies: [{ name: "Empresa A", balanceCents: 100000, startDate: "2026-12-21", endDate: "2026-12-25",
      payments: [
        { dueDate: "2026-12-22", amountCents: 10000, status: "open", description: "Fornecedor Um | Item" },
        { dueDate: "2026-12-24", amountCents: 40000, status: "open", description: "Fornecedor Quatro | Item" }
      ],
      receipts: [] }]
  });
  const { reports, changed } = Core.consolidateDuplicateWeekReports([b, a]);
  assert.equal(changed, true);
  const visible = visibleLatest(reports);
  assert.equal(visible.length, 1);
  const descriptions = visible[0].companies[0].payments.map((p) => p.description).sort();
  assert.deepEqual(descriptions, [
    "Fornecedor Dois | Item",
    "Fornecedor Quatro | Item",
    "Fornecedor Um | Item"
  ]);
  assert.equal(visible[0].companies[0].receipts.length, 1);
  assert.equal(Core.consolidateDuplicateWeekReports(reports).changed, false);
});

test("mesma cadeia: versão vazia mais nova não esconde a preservada com dados", () => {
  const preserved = report({ id: 14, rootId: 10, version: 4, preservedBeforeTopDeletion: true });
  const emptyVersion = report({
    id: 15, rootId: 10, version: 5,
    savedAt: "2026-12-21T19:09:00.000Z",
    companies: [{ name: "Empresa A", balanceCents: 90000, startDate: "2026-12-21", endDate: "2026-12-25", payments: [], receipts: [] }]
  });
  const { reports, changed } = Core.consolidateDuplicateWeekReports([emptyVersion, preserved]);
  assert.equal(changed, true);
  const visible = visibleLatest(reports);
  assert.equal(visible.length, 1);
  assert.equal(visible[0].id, 14);
  assert.equal(visible[0].companies[0].payments.length, 2);
});

test("sem duplicação, nada muda", () => {
  const reports = [report({ id: 11, rootId: 10, version: 2 }), report({ id: 10, rootId: 10, version: 1 })];
  const result = Core.consolidateDuplicateWeekReports(reports);
  assert.equal(result.changed, false);
  assert.equal(result.reports.length, 2);
});

test("salvar de novo a mesma semana sem identidade reaproveita o relatório da semana", () => {
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  // Causa raiz corrigida no salvamento: sem rootId/splitGroupId, o
  // existente é achado pela semana útil, não nasce outro card.
  assert.match(app, /Core\.findWeekReportToReuse\(history, segment\)/);
  // Salvamento vazio não cria card nem versão por cima do preservado.
  assert.match(app, /Core\.reportItemCount\(segment\) === 0/);
  // Histórico consolida duplicados já gravados ao abrir.
  assert.match(app, /consolidateDuplicateWeekReports/);
  // Preservado antigo não vira segundo card da mesma semana.
  assert.doesNotMatch(app, /\[\.\.\.latestByRoot, \.\.\.preservedOlder\]/);
});
