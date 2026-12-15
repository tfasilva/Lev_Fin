import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");

const existing = [
  { dueDate: "2026-12-15", amountCents: 12345, description: "Fornecedor Alfa | NF 10", status: "pending" },
  { dueDate: "2026-12-10", amountCents: 50000, description: "Fornecedor Beta | Mensalidade", status: "pending" }
];

test("duplicado exato de lançamento existente não entra ao confirmar", () => {
  const rows = [
    { dueDate: "2026-12-15", amountCents: 12345, description: "fornecedor alfa | nf 10", status: "pending" },
    { dueDate: "2026-12-16", amountCents: 9999, description: "Fornecedor Gama | NF 11", status: "pending" }
  ];
  const classified = Core.classifyImportRows(rows, existing, true);
  assert.equal(classified[0].kind, "exact");
  assert.equal(classified[0].source, "existing");
  assert.equal(classified[1].kind, "new");
  const { accepted, duplicates } = Core.dedupeImportRows(rows, existing, true);
  assert.equal(accepted.length, 1);
  assert.equal(duplicates.length, 1);
});

test("duplicado dentro do próprio print: só a primeira entra", () => {
  const row = { dueDate: "2026-12-20", amountCents: 7777, description: "Fornecedor Delta | NF 20", status: "pending" };
  const rows = [row, { ...row }];
  const classified = Core.classifyImportRows(rows, [], true);
  assert.equal(classified[0].kind, "new");
  assert.equal(classified[1].kind, "exact");
  assert.equal(classified[1].source, "print");
  assert.equal(Core.dedupeImportRows(rows, [], true).accepted.length, 1);
});

test("parecido avisa sem bloquear; mensal distante não é parecido", () => {
  const rows = [
    { dueDate: "2026-12-12", amountCents: 50000, description: "Fornecedor Beta | Outra nota", status: "pending" },
    { dueDate: "2027-01-10", amountCents: 50000, description: "Fornecedor Beta | Mensalidade", status: "pending" }
  ];
  const classified = Core.classifyImportRows(rows, existing, true);
  assert.equal(classified[0].kind, "similar");
  assert.equal(classified[1].kind, "new");
  const { accepted, duplicates, similar } = Core.dedupeImportRows(rows, existing, true);
  assert.equal(accepted.length, 2);
  assert.equal(duplicates.length, 0);
  assert.equal(similar.length, 1);
});

test("forçar consciente inclui legítimo repetido", () => {
  const rows = [{ dueDate: "2026-12-15", amountCents: 12345, description: "Fornecedor Alfa | NF 10", status: "pending", forceDuplicate: true }];
  const { accepted, duplicates } = Core.dedupeImportRows(rows, existing, true);
  assert.equal(accepted.length, 1);
  assert.equal(duplicates.length, 0);
});

test("prévia marca duplicado/parecido, oferece forçar e resumo não soma duplicado", () => {
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  assert.match(app, /Duplicado —/);
  assert.match(app, /Parecido com/);
  assert.match(app, /data-import-force/);
  assert.match(app, /Incluir mesmo assim \(lançamento legítimo repetido\)/);
  assert.match(app, /classifications\[index\]\.kind === "exact" && row\.forceDuplicate !== true\) return/);
});
