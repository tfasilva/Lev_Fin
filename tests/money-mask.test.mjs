import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");

const digitar = (seq) => {
  let v = "";
  for (const ch of seq) v = Core.formatMoneyTyping(v + ch, { prefix: true });
  return v;
};
const apagar = (v) => {
  const digits = v.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  const rest = digits.slice(0, -1);
  return rest ? Core.formatMoneyTyping(rest, { prefix: true }) : "";
};

test("máscara centavos primeiro: dígito a dígito empurra para a esquerda", () => {
  assert.equal(digitar("1"), "R$ 0,01");
  assert.equal(digitar("12"), "R$ 0,12");
  assert.equal(digitar("123"), "R$ 1,23");
  assert.equal(digitar("1234"), "R$ 12,34");
  assert.equal(digitar("12345"), "R$ 123,45");
  assert.equal(digitar("123456"), "R$ 1.234,56");
  assert.equal(digitar("1234567"), "R$ 12.345,67");
  assert.equal(digitar("123456789"), "R$ 1.234.567,89");
  assert.equal(digitar("123456789012"), "R$ 1.234.567.890,12");
  assert.equal(digitar("123456789012345"), "R$ 1.234.567.890.123,45");
  assert.equal(Core.formatMoneyTyping("123456"), "1.234,56");
  assert.equal(Core.formatMoneyTyping("1"), "0,01");
});

test("apagar recua um dígito por vez, sem prender no separador nem no zero", () => {
  let v = digitar("123456");
  assert.equal(v, "R$ 1.234,56");
  v = apagar(v); assert.equal(v, "R$ 123,45");
  v = apagar(v); assert.equal(v, "R$ 12,34");
  v = apagar(v); assert.equal(v, "R$ 1,23");
  v = apagar(v); assert.equal(v, "R$ 0,12");
  v = apagar(v); assert.equal(v, "R$ 0,01");
  v = apagar(v); assert.equal(v, "");
  assert.equal(digitar("0"), "R$ 0,00");
  assert.equal(apagar("R$ 0,00"), "");
  assert.equal(digitar("00123"), "R$ 1,23");
});

test("colar formatado ou só dígitos entra normalizado; vazio continua vazio", () => {
  assert.equal(Core.formatMoneyTyping("1.234,56", { prefix: true }), "R$ 1.234,56");
  assert.equal(Core.formatMoneyTyping("R$ 1.234,56", { prefix: true }), "R$ 1.234,56");
  assert.equal(Core.formatMoneyTyping("1234,56", { prefix: true }), "R$ 1.234,56");
  assert.equal(Core.formatMoneyTyping("123456", { prefix: true }), "R$ 1.234,56");
  assert.equal(Core.formatMoneyTyping("", { prefix: true }), "");
  assert.equal(Core.formatMoneyTyping("abc", { prefix: true }), "");
  assert.equal(Core.formatMoneyTyping("-123456", { prefix: true }), "R$ -1.234,56");
  assert.equal(Core.formatMoneyTyping("R$ -1.234,567", { prefix: true }), "R$ -12.345,67");
});

test("valor digitado assim grava o número certo e bate nos totais/saldos", () => {
  const v = digitar("123456");
  assert.equal(Core.parseMoneyToCents(v), 123456);
  assert.equal(Core.formatCentsBR(Core.parseMoneyToCents(v)), "R$ 1.234,56");
  const salvo = JSON.parse(JSON.stringify({ amountCents: Core.parseMoneyToCents(v) }));
  assert.equal(Core.amountCentsOf(salvo), 123456);
  assert.equal(Core.formatCentsBR(Core.amountCentsOf(salvo)), "R$ 1.234,56");
  const company = {
    balanceCents: Core.parseMoneyToCents(digitar("1000000")),
    balanceUpdatedAtISO: "2026-12-23T08:00:00.000Z",
    payments: [{ amountCents: Core.parseMoneyToCents(v), dueDate: "2026-12-23", status: "A Autorizar" }],
    receipts: [{ amountCents: Core.parseMoneyToCents(digitar("50000")), date: "2026-12-23" }]
  };
  const summary = Core.companySummary(company, () => "open", null);
  assert.equal(summary.balanceCents, 1000000);
  assert.equal(summary.afterOpenCents, 1000000 - 123456);
  assert.equal(summary.projectedCents, 1000000 - 123456 + 50000);
});

test("máscara única em toda caixa de valor, nunca em busca/código/data", async () => {
  const { readFileSync } = await import("node:fs");
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  assert.ok(app.includes(
    "'#newPaymentAmountInput, #balanceInput, [data-field=\"amount\"], [data-import-field=\"amount\"]'"));
  assert.ok(app.includes("formatMoneyTyping(input.value, { prefix: true })"));
  assert.ok(app.includes('e.inputType !== "deleteContentBackward"'));
  assert.ok(app.includes("input.setSelectionRange(input.value.length, input.value.length)"));
  assert.ok(html.includes('id="newPaymentAmountInput" type="text" inputmode="numeric"'));
  assert.ok(html.includes('id="balanceInput" type="text" inputmode="numeric"'));
  assert.ok(!html.includes('id="searchPaymentsInput" type="text" inputmode="numeric"'));
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(sw, /levfin-v58-20261223-saldo-anterior-layout/);
});
