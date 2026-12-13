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
