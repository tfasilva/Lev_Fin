import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");
const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");

/* Reproduz o resumo da prévia: soma por data lendo amountCentsOf,
   igual ao renderOcrSummary. */
function summaryOf(rows, balanceCents) {
  const groups = new Map();
  let totalCents = 0;
  for (const row of rows) {
    const cents = Core.amountCentsOf(row);
    if (!Number.isFinite(cents) || cents < 0 || row.amount === "") continue;
    groups.set(row.dueDate, (groups.get(row.dueDate) || 0) + cents);
    totalCents += cents;
  }
  return { groups, totalCents, remainingCents: balanceCents - totalCents };
}

/* Aplica a mesma regra do setImportRowAmount da prévia. */
function editAmount(row, text) {
  const cents = String(text).trim() === "" ? null : Core.parseMoneyToCents(text);
  row.amountCents = cents;
  row.amount = cents === null ? "" : cents / 100;
}

test("editar valor na prévia recalcula resumo, total e saldo", () => {
  const rows = [
    { dueDate: "2026-12-28", amount: 100.0, amountCents: 10000, description: "Fornecedor Alfa | NF 1", status: "pending" },
    { dueDate: "2026-12-29", amount: 200.0, amountCents: 20000, description: "Fornecedor Beta | NF 2", status: "pending" }
  ];
  editAmount(rows[1], "R$ 1.234,56");
  const summary = summaryOf(rows, 200000);
  assert.equal(rows[1].amount, 1234.56);
  assert.equal(rows[1].amountCents, 123456);
  assert.equal(summary.groups.get("2026-12-29"), 123456);
  assert.equal(summary.totalCents, 133456);
  assert.equal(summary.remainingCents, 200000 - 133456);
});

test("apagar o valor tira a linha do resumo sem deixar centavos velhos", () => {
  const row = { dueDate: "2026-12-28", amount: 100.0, amountCents: 10000, description: "Fornecedor Alfa | NF 1", status: "pending" };
  editAmount(row, "");
  assert.equal(row.amount, "");
  assert.equal(row.amountCents, null);
  assert.equal(summaryOf([row], 50000).totalCents, 0);
});

test("prévia sincroniza amountCents ao editar e ao sair da caixa", () => {
  assert.match(app, /function setImportRowAmount\(row, text\)/);
  assert.match(app, /row\.amountCents = cents;/);
  assert.match(app, /setImportRowAmount\(state\.importRows\[index\], input\.value\)/);
  assert.match(app, /const parsedAmount = setImportRowAmount\(state\.importRows\[index\], input\.value\);[\s\S]*?renderOcrSummary\(\);/);
  /* Nenhum caminho da prévia grava só amount sem amountCents. */
  assert.doesNotMatch(app, /state\.importRows\[index\]\.amount =/);
  assert.doesNotMatch(app, /state\.importRows\[Number\(input\.closest/);
});

test("vencimento, situação e remoção da prévia recalculam o resumo", () => {
  assert.match(app, /input\.addEventListener\("input", update\)/);
  assert.match(app, /if \(field === "status"\) \{\s*renderOcrPreview\(\);/);
  assert.match(app, /state\.importRows\.splice\(index, 1\);\s*renderOcrPreview\(\);/);
  assert.match(app, /renderOcrSummary\(\);\n        if \(!visibleRows\.length\)/);
});
