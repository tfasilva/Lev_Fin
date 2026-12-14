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

test("máscara com R$ na prévia e nos demais campos de valor", async () => {
  const { readFileSync } = await import("node:fs");
  // Digitar mostra R$ junto, sem travar; blur fecha duas casas.
  assert.equal(Core.formatMoneyTyping("1000", { prefix: true }), "R$ 1.000");
  assert.equal(Core.formatMoneyTyping("1000,5", { prefix: true }), "R$ 1.000,5");
  assert.equal(Core.formatMoneyTyping("", { prefix: true }), "");
  assert.equal(Core.formatCentsBR(Core.parseMoneyToCents("R$ 1.000")), "R$ 1.000,00");
  // A prévia da leitura e todos os campos de valor usam a mesma
  // máscara: Nova Parcela, saldo, linhas e prévia do print.
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  assert.ok(app.includes(
    "'#newPaymentAmountInput, #balanceInput, [data-field=\"amount\"], [data-import-field=\"amount\"]'"));
  assert.ok(app.includes("formatMoneyTyping(input.value, { prefix: true })"));
  assert.ok(app.includes('placeholder="R$ 0,00" class="${row.amount === ""'));
  assert.ok(app.includes("return Core.formatMoneyBR(Number(value));"));
});
