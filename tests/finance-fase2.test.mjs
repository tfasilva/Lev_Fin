import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");

const kind = (payment) =>
  payment.status === "paid" ? "paid" : payment.status === "authorized" ? "authorized" : "open";

test("parser único de moeda devolve centavos inteiros", () => {
  assert.equal(Core.parseMoneyToCents("1.234,56"), 123456);
  assert.equal(Core.parseMoneyToCents("R$ 1.234,56"), 123456);
  assert.equal(Core.parseMoneyToCents("1234"), 123400); // inteiro NÃO divide por 100
  assert.equal(Core.parseMoneyToCents("1.234"), 123400); // milhar
  assert.equal(Core.parseMoneyToCents("1234.56"), 123456);
  assert.equal(Core.parseMoneyToCents("1,5"), 150);
  assert.equal(Core.parseMoneyToCents("1,234"), null); // 3 casas: sem arredondamento (23/12/2026)
  assert.equal(Core.parseMoneyToCents("0,10") + Core.parseMoneyToCents("0,20"), 30);
  assert.equal(Core.parseMoneyToCents("abc"), null);
  assert.equal(Core.parseMoneyToCents(""), null);
  assert.equal(Core.parseMoneyToCents("1.23O,45", { ocr: true }), 123045);
  assert.equal(Core.formatCentsBR(123456), "R$ 1.234,56");
  assert.equal(Core.formatCentsBR(-500), "R$ -5,00");
});

test("regra do saldo: pago antes da atualização não subtrai de novo", () => {
  const company = {
    balanceCents: 5000000,
    balanceUpdatedAtISO: "2026-12-12T11:00:00.000Z",
    payments: [
      { dueDate: "2026-12-12", amountCents: 100000, status: "paid", paidAt: "2026-12-12T10:00:00.000Z" },
      { dueDate: "2026-12-12", amountCents: 3000000, status: "authorized" }
    ],
    receipts: [{ date: "2026-12-12", amountCents: 1000000 }]
  };
  const summary = Core.companySummary(company, kind, null);
  assert.equal(summary.paidAlreadyDebitedCents, 100000);
  assert.equal(summary.openForBalanceCents, 3000000);
  assert.equal(summary.afterOpenCents, 2000000);
  assert.equal(summary.projectedCents, 3000000);
});

test("regra do saldo: virou pago depois da atualização continua considerado", () => {
  const company = {
    balanceCents: 5000000,
    balanceUpdatedAtISO: "2026-12-12T11:00:00.000Z",
    payments: [
      { dueDate: "2026-12-12", amountCents: 100000, status: "paid", paidAt: "2026-12-12T12:00:00.000Z" },
      { dueDate: "2026-12-12", amountCents: 50000, status: "paid" } // legado sem paidAt = já debitado
    ],
    receipts: []
  };
  const summary = Core.companySummary(company, kind, null);
  assert.equal(summary.paidAfterBalanceUpdateCents, 100000);
  assert.equal(summary.paidAlreadyDebitedCents, 50000);
  assert.equal(summary.openForBalanceCents, 100000);
  assert.equal(summary.afterOpenCents, 4900000);
});

test("segunda atualização do saldo já considera os pagos até ali", () => {
  const payment = { dueDate: "2026-12-12", amountCents: 100000, status: "paid", paidAt: "2026-12-12T12:00:00.000Z" };
  const before = Core.companySummary(
    { balanceCents: 5000000, balanceUpdatedAtISO: "2026-12-12T11:00:00.000Z", payments: [payment], receipts: [] }, kind, null);
  const after = Core.companySummary(
    { balanceCents: 4900000, balanceUpdatedAtISO: "2026-12-12T13:00:00.000Z", payments: [payment], receipts: [] }, kind, null);
  assert.equal(before.afterOpenCents, 4900000);
  assert.equal(after.afterOpenCents, 4900000); // mesmo resultado, sem dupla subtração
});

test("período filtra totais e detalhe inclui fim de semana com movimento", () => {
  // 2026-12-12 é sábado; 2026-12-13 domingo; 2026-12-14 segunda.
  const period = { startDate: "2026-12-11", endDate: "2026-12-14" };
  const company = {
    balanceCents: 100000,
    payments: [
      { dueDate: "2026-12-12", amountCents: 10000, status: "authorized" },
      { dueDate: "2026-12-20", amountCents: 99900, status: "authorized" }
    ],
    receipts: [{ date: "2026-12-13", amountCents: 5000 }]
  };
  const summary = Core.companySummary(company, kind, period);
  assert.equal(summary.payableCents, 10000);
  assert.equal(summary.outOfPeriodPayments, 1);
  assert.equal(summary.receiptsCents, 5000);
  const dates = Core.detailDates(period, ["2026-12-12", "2026-12-13"]);
  assert.ok(dates.includes("2026-12-12"), "sábado com movimento aparece no detalhe");
  assert.ok(dates.includes("2026-12-13"), "domingo com recebimento aparece no detalhe");
  assert.ok(dates.includes("2026-12-11") && dates.includes("2026-12-14"), "dias úteis do período aparecem");
});

test("datas sempre DD/MM/AAAA", () => {
  assert.equal(Core.dateBR("2026-12-12"), "12/12/2026");
  assert.equal(Core.dateBR("1999-03-04"), "04/03/1999");
});

test("histórico fechado: dia passado sem pendência fecha; com pendência fica ativo", () => {
  const closed = {
    endDate: "2026-12-11",
    companies: [{
      name: "Empresa A", balanceCents: 100000,
      payments: [{ dueDate: "2026-12-11", amountCents: 40000, status: "paid" }],
      receipts: [{ date: "2026-12-11", amountCents: 10000, confirmed: true }]
    }]
  };
  assert.equal(Core.isClosedReport(closed, "2026-12-12", kind), true);
  const frozen = Core.frozenTotalsFor(closed, kind, null);
  assert.equal(frozen.paidCents, 40000);
  assert.equal(frozen.afterOpenCents, 100000);
  assert.equal(frozen.projectedCents, 110000);

  const withPendingPayment = JSON.parse(JSON.stringify(closed));
  withPendingPayment.companies[0].payments[0].status = "authorized";
  assert.equal(Core.isClosedReport(withPendingPayment, "2026-12-12", kind), false);

  const withUnconfirmedReceipt = JSON.parse(JSON.stringify(closed));
  withUnconfirmedReceipt.companies[0].receipts[0].confirmed = false;
  assert.equal(Core.isClosedReport(withUnconfirmedReceipt, "2026-12-12", kind), false);

  // Semana em curso não fecha antes da sexta: na própria sexta,
  // mesmo tudo pago, continua ativa; fecha depois dela.
  const friday = JSON.parse(JSON.stringify(closed));
  assert.equal(Core.isClosedReport(friday, "2026-12-11", kind), false);
  assert.equal(Core.isClosedReport(friday, "2026-12-12", kind), true);
});

test("OCR: reimportar o mesmo print não duplica", () => {
  const existing = [{ dueDate: "2026-12-12", amountCents: 123456, description: "Fornecedor São José", status: "authorized" }];
  const rows = [
    { dueDate: "2026-12-12", amount: 1234.56, description: "fornecedor sao jose", status: "authorized" },
    { dueDate: "2026-12-12", amount: 100, description: "Outro", status: "pending" },
    { dueDate: "2026-12-12", amount: 100, description: "Outro", status: "pending" }
  ];
  const { accepted, duplicates } = Core.dedupeImportRows(rows, existing, true);
  assert.equal(accepted.length, 1);
  assert.equal(duplicates.length, 2);
});
