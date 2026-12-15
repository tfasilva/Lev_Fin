import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");
const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");

/* Regressão relatada em 15/12/2026: a tela parou de separar os
   lançamentos do dia por situação + método/remessa. Causa: o ajuste
   de máscara/alinhamento (PR #20) trocou a linha de subtotal ao fim
   de cada grupo por uma faixa única de subtotais no fim do dia.
   Dados sintéticos, sem nenhum dado real. */

// Extrai a chave de grupo real do app e roda com dependências mínimas.
const keyFnSource = app.match(/function paymentGroupKey\(payment\) \{[\s\S]*?\n      \}/)[0];
const paymentGroupKey = new Function(
  "paymentShowsRemittance",
  "paymentRemittanceType",
  "methodRequiresDate",
  "paymentRemittanceDate",
  "manualTypeSuffix",
  `${keyFnSource}; return paymentGroupKey;`,
)(
  // Situação que exige método OU método já registrado (remessa
  // sincronizada aparece no relatório mesmo Autorizado/Pago).
  (payment) => payment.status === "pending" || payment.status === "confirmation" ||
    (payment.remittanceType && payment.remittanceType !== "pending"),
  (payment) => payment.remittanceType || "pending",
  (type) => type === "standard" || type === "pix",
  (payment) => payment.remittanceDate || "",
  (payment) => (payment.remittanceType === "manual" && payment.manualType ? ` - Por ${payment.manualType}` : ""),
);

test("grupo separa por situação, método/remessa, data da remessa e Pix/Boleto", () => {
  const base = { dueDate: "2026-01-05" };
  const keys = [
    paymentGroupKey({ ...base, status: "paid" }),
    paymentGroupKey({ ...base, status: "authorized" }),
    paymentGroupKey({ ...base, status: "pending", remittanceType: "pending" }),
    paymentGroupKey({ ...base, status: "pending", remittanceType: "standard", remittanceDate: "2026-01-05" }),
    paymentGroupKey({ ...base, status: "pending", remittanceType: "standard", remittanceDate: "2026-01-06" }),
    paymentGroupKey({ ...base, status: "pending", remittanceType: "manual", manualType: "PIX" }),
    paymentGroupKey({ ...base, status: "pending", remittanceType: "manual", manualType: "Boleto" }),
  ];
  assert.equal(new Set(keys).size, keys.length);
  // Mesmo grupo = mesma chave; dia diferente = grupo diferente.
  assert.equal(
    paymentGroupKey({ ...base, status: "pending", remittanceType: "standard", remittanceDate: "2026-01-05" }),
    keys[3],
  );
  assert.notEqual(paymentGroupKey({ dueDate: "2026-01-06", status: "paid" }), keys[0]);
});

test("subtotal fecha cada grupo do dia, sem faixa única no fim do dia", () => {
  // Dia sintético já na ordem da tela (situação, método, remessa).
  const day = [
    { dueDate: "2026-01-05", status: "paid", amount: 100 },
    { dueDate: "2026-01-05", status: "paid", amount: 50 },
    { dueDate: "2026-01-05", status: "authorized", amount: 30 },
    { dueDate: "2026-01-05", status: "pending", remittanceType: "standard", remittanceDate: "2026-01-05", amount: 20 },
    { dueDate: "2026-01-05", status: "pending", remittanceType: "standard", remittanceDate: "2026-01-05", amount: 10 },
    { dueDate: "2026-01-05", status: "pending", remittanceType: "pending", amount: 5 },
  ];
  const boundaries = day
    .map((payment, index) => {
      const next = day[index + 1];
      return !next || paymentGroupKey(next) !== paymentGroupKey(payment) ? index : -1;
    })
    .filter((index) => index >= 0);
  // Subtotal após Pago (2 linhas), Autorizado, Remessa (2) e Pendente.
  assert.deepEqual(boundaries, [1, 2, 4, 5]);
  const totals = new Map();
  for (const payment of day) {
    const key = paymentGroupKey(payment);
    totals.set(key, (totals.get(key) || 0) + payment.amount);
  }
  assert.deepEqual([...totals.values()], [150, 30, 30, 5]);

  // A renderização usa o fim do grupo, não o fim do dia.
  assert.match(app, /const isLastOfGroup = !nextPayment \|\| paymentGroupKey\(nextPayment\) !== currentGroupKey;/);
  assert.match(app, /const subtotalRowHtml = isLastOfGroup \?/);
  assert.doesNotMatch(app, /dateSubtotalGroups/);
  // Ordenação mantém os grupos contíguos, inclusive por data da remessa.
  assert.match(app, /const remDateOrder = paymentRemittanceDate\(a\)\.localeCompare\(paymentRemittanceDate\(b\)\);/);
  // Atualização ao vivo usa a mesma chave (máscara/Pendente intactos).
  assert.match(app, /const key = paymentGroupKey\(payment\);/);
  assert.match(sw, /levfin-v44-20261215-remessa-retorno-situacao-amarela/);
});

test("alinhamento: célula do método não vira flex e caixas têm a mesma régua", () => {
  // Causa do desalinhamento: flex direto no <td>, max-width menor
  // que a coluna em vencimento/valor e ações de 40px x controles 36px.
  assert.match(app, /<div class="remittance-fields">/);
  assert.match(css, /#paymentRows td\.remittance-cell \{[^}]*display: table-cell;/s);
  assert.match(css, /#paymentRows \.remittance-fields \{[^}]*display: flex;[^}]*height: var\(--control-height\);/s);
  assert.match(css, /#paymentRows tr\[data-payment\] input,[^}]*max-width: none;/s);
  assert.match(css, /#paymentRows \.action-btn-sm,[^}]*height: var\(--control-height\);/s);
  assert.match(css, /#paymentRows tr\[data-payment\] > td,[^}]*padding: 6px 4px;[^}]*vertical-align: middle;/s);
});
