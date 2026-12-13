import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");

test("máscara de reais com digitação livre (Nova Parcela e demais campos de valor)", () => {
  // Digitar "1000" mostra o milhar na hora, sem travar a digitação.
  assert.equal(Core.formatMoneyTyping("1"), "1");
  assert.equal(Core.formatMoneyTyping("100"), "100");
  assert.equal(Core.formatMoneyTyping("1000"), "1.000");
  assert.equal(Core.formatMoneyTyping("1234567"), "1.234.567");
  // Vírgula decimal preservada enquanto digita; blur fecha 2 casas.
  assert.equal(Core.formatMoneyTyping("1000,"), "1.000,");
  assert.equal(Core.formatMoneyTyping("1000,5"), "1.000,5");
  assert.equal(Core.formatMoneyTyping("1000,50"), "1.000,50");
  assert.equal(Core.formatMoneyTyping("1000,509"), "1.000,50");
  // Ponto digitado como decimal vira vírgula; ponto de milhar é refeito.
  assert.equal(Core.formatMoneyTyping("1000.50"), "1.000,50");
  assert.equal(Core.formatMoneyTyping("1.000"), "1.000");
  // Prefixo R$ e espaços não quebram; vazio continua vazio.
  assert.equal(Core.formatMoneyTyping("R$ 1000"), "1.000");
  assert.equal(Core.formatMoneyTyping(""), "");
  assert.equal(Core.formatMoneyTyping(","), "0,");
  // O valor mascarado continua lendo o mesmo número no parser único.
  assert.equal(Core.parseMoneyToCents(Core.formatMoneyTyping("1000")), 100000);
  assert.equal(Core.parseMoneyToCents(Core.formatMoneyTyping("1000,5")), 100050);
});
