import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");

test("separador de detalhes entra sozinho entre trechos", () => {
  assert.equal(Core.normalizeDetailSeparators("Papelaria Central  NF 123  material"), "Papelaria Central | NF 123 | material");
  assert.equal(Core.normalizeDetailSeparators("Papelaria Central\tNF 123"), "Papelaria Central | NF 123");
});

test("não duplica separador digitado na mão nem quebra detalhe antigo", () => {
  assert.equal(Core.normalizeDetailSeparators("Papelaria Central | NF 123"), "Papelaria Central | NF 123");
  assert.equal(Core.normalizeDetailSeparators("Papelaria Central|NF 123"), "Papelaria Central | NF 123");
  assert.equal(Core.normalizeDetailSeparators("Papelaria Central |  | NF 123 |"), "Papelaria Central | NF 123");
  assert.equal(Core.normalizeDetailSeparators("Energia Elétrica"), "Energia Elétrica");
  assert.equal(Core.normalizeDetailSeparators(""), "");
});

test("dois campos: monta Fornecedor | Histórico e abre registro antigo dividido", () => {
  assert.equal(Core.composeDetail("Papelaria Central", "NF 123"), "Papelaria Central | NF 123");
  assert.equal(Core.composeDetail("Papelaria Central", ""), "Papelaria Central");
  assert.equal(Core.composeDetail("", "NF 123"), "NF 123");
  assert.equal(Core.composeDetail("", ""), "");
  assert.deepEqual(Core.splitDetailParts("Papelaria Central | NF 123 | material"),
    { supplier: "Papelaria Central", history: "NF 123 | material" });
  assert.deepEqual(Core.splitDetailParts("Papelaria Central"),
    { supplier: "Papelaria Central", history: "" });
  assert.equal(Core.composeDetail("Papelaria | Central", "NF 123"), "Papelaria | Central | NF 123");
});
