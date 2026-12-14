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

test("ponto decimal depois do milhar formatado não desconfigura (44.806,71)", () => {
  // Sequência real de digitação no modal Nova Parcela: a máscara
  // põe o milhar e ele digita o ponto decimal — antes o ponto
  // sumia e 44.806,71 virava R$ 4.480.671,00.
  const digitar = (seq) => {
    let v = "";
    for (const ch of seq) v = Core.formatMoneyTyping(v + ch, { prefix: true });
    return v;
  };
  assert.equal(digitar("44806.71"), "R$ 44.806,71");
  assert.equal(digitar("44806,71"), "R$ 44.806,71");
  assert.equal(digitar("44.806,71"), "R$ 44.806,71");
  // Sem milhar, o ponto fica visível enquanto digita e o
  // fechamento (blur) lê como decimal: 100.50 fecha 100,50.
  assert.equal(digitar("100.50"), "R$ 100.50");
  assert.equal(Core.parseMoneyToCents(digitar("100.50")), 10050);
  assert.equal(digitar("1234567.89"), "R$ 1.234.567,89");
  assert.equal(digitar("1234567,89"), "R$ 1.234.567,89");
  assert.equal(Core.parseMoneyToCents(digitar("0.10")), 10);
  // O ponto decimal recém-digitado fica visível esperando centavos.
  assert.equal(Core.formatMoneyTyping("44.806.", { prefix: true }), "R$ 44.806.");
  // Colar já formatado com ponto decimal também lê certo.
  assert.equal(Core.formatMoneyTyping("44.806.71", { prefix: true }), "R$ 44.806,71");
  assert.equal(Core.parseMoneyToCents("44.806.71"), 4480671);
  assert.equal(Core.parseMoneyToCents("44.806."), 4480600);
  assert.equal(Core.parseMoneyToCents(digitar("44806.71")), 4480671);
  // Milhar sem decimal continua milhar, sem dividir por 100.
  assert.equal(Core.parseMoneyToCents("44.806"), 4480600);
  assert.equal(Core.formatMoneyTyping("44.806", { prefix: true }), "R$ 44.806");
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
