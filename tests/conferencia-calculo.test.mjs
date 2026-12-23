import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");
const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");

/* Conferência de cálculo pedida pelo Thiago (23/12/2026): o que é
   lançado no dia a dia tem que fechar com o saldo final, sem
   arredondamento em nenhuma etapa e centavo sempre em 2 casas.
   Cada cenário abaixo foi fechado à mão, fora do sistema, com
   valores sintéticos redondos/quebrados conferíveis. */

const kind = (p) => p.status === "paid" ? "paid" : p.status === "authorized" ? "authorized" : "open";
const semana = { startDate: "2026-12-21", endDate: "2026-12-25" };

function cenarioPrincipal() {
  return {
    name: "EMPRESA TESTE",
    balanceCents: 1000001, // R$ 10.000,01 atualizado seg 08:00 (-04 = 11:00Z)
    balanceUpdatedAtISO: "2026-12-21T11:00:00.000Z",
    startDate: semana.startDate, endDate: semana.endDate,
    payments: [
      { dueDate: "2026-12-21", amountCents: 100099, status: "paid", paidAt: "2026-12-21T10:00:00.000Z", description: "Fornecedor A | pago antes" },
      { dueDate: "2026-12-21", amountCents: 200033, status: "pending", description: "Fornecedor B | remessa" },
      { dueDate: "2026-12-21", amountCents: 50001, status: "authorized", description: "Fornecedor C | autorizado" },
      { dueDate: "2026-12-22", amountCents: 150099, status: "confirmation", description: "Fornecedor D | confirmação" },
      { dueDate: "2026-12-22", amountCents: 33333, status: "pending", description: "Fornecedor E | pix" },
      { dueDate: "2026-12-24", amountCents: 70001, status: "paid", paidAt: "2026-12-21T13:00:00.000Z", description: "Fornecedor F | pago depois" },
      { dueDate: "2026-12-24", amountCents: 200000, status: "pending", description: "Fornecedor G | quinta" },
      { dueDate: "2026-12-25", amountCents: 123456, status: "pending", description: "Fornecedor H | sexta" }
    ],
    receipts: [
      { date: "2026-12-22", amountCents: 80001, description: "Cliente A | terça" },
      { date: "2026-12-25", amountCents: 200099, description: "Cliente B | sexta" }
    ]
  };
}

test("conferência: dia a dia fecha com o saldo final (conta à mão)", () => {
  const company = cenarioPrincipal();
  const s = Core.companySummary(company, kind, semana);
  // À mão: geral 1.000,99+2.000,33+500,01+1.500,99+333,33+700,01+2.000,00+1.234,56
  assert.equal(s.payableCents, 927022);
  assert.equal(s.paidCents, 170100);            // 1.000,99 + 700,01
  assert.equal(s.authorizedCents, 50001);
  assert.equal(s.pendingCents, 706921);         // a autorizar + confirmação
  assert.equal(s.paidAlreadyDebitedCents, 100099); // pago antes: não subtrai de novo
  assert.equal(s.paidAfterBalanceUpdateCents, 70001); // pago depois: conta contra o saldo
  // Em aberto contra o saldo: 500,01+7.069,21+700,01
  assert.equal(s.openForBalanceCents, 826923);
  assert.equal(s.afterOpenCents, 173078);       // 10.000,01 − 8.269,23
  assert.equal(s.receiptsCents, 280100);        // 800,01 + 2.000,99
  assert.equal(s.projectedCents, 453178);       // 1.730,78 + 2.801,00
  assert.equal(s.inconsistent, false);

  // Saldo corrido por data (observação): recebimento entra no dia dele.
  const days = Core.companyDayBalances(company, kind, semana);
  assert.deepEqual(days.map((d) => [d.date, d.openCents, d.receiptCents, d.balanceAfterCents]), [
    ["2026-12-21", 250034, 0, 749967],     // 10.000,01 − 2.500,34
    ["2026-12-22", 183432, 80001, 646536], // +800,01 −1.834,32
    ["2026-12-23", 0, 0, 646536],          // sem lançamento: permanece
    ["2026-12-24", 270001, 0, 376535],     // −2.700,01 (inclui pago depois)
    ["2026-12-25", 123456, 200099, 453178] // +2.000,99 −1.234,56 = projetado
  ]);
  const obs = Core.whatsappBalanceObservationLines(days.map((d) => ({
    date: d.date, hasMovement: Boolean(d.payments.length || d.receipts.length),
    balanceAfterCents: d.balanceAfterCents
  })));
  assert.match(obs[2], /Sem lançamento para o dia — saldo permanece.*R\$ 6\.465,36/);
  assert.match(obs[4], /Saldo Suficiente - Sobram \*R\$ 4\.531,78\*/);
});

test("conferência: saldo insuficiente e negativo, centavo exato", () => {
  const company = {
    name: "EMPRESA TESTE", balanceCents: 100000,
    balanceUpdatedAtISO: "2026-12-21T11:00:00.000Z",
    startDate: semana.startDate, endDate: semana.endDate,
    payments: [
      { dueDate: "2026-12-21", amountCents: 60001, status: "pending", description: "A" },
      { dueDate: "2026-12-22", amountCents: 50099, status: "pending", description: "B" }
    ],
    receipts: [{ date: "2026-12-22", amountCents: 10000, description: "C" }]
  };
  const s = Core.companySummary(company, kind, semana);
  assert.equal(s.afterOpenCents, -10100);  // 1.000,00 − 1.101,00
  assert.equal(s.projectedCents, -100);    // −101,00 + 100,00
  const days = Core.companyDayBalances(company, kind, semana);
  assert.equal(days[0].balanceAfterCents, 39999);
  assert.equal(days[1].balanceAfterCents, -100);
  const obs = Core.whatsappBalanceObservationLines(days.slice(0, 2).map((d) => ({
    date: d.date, hasMovement: true, balanceAfterCents: d.balanceAfterCents
  })));
  assert.match(obs[1], /Saldo Insuficiente - Faltam \*R\$ 1,00\*/);
  assert.equal(Core.formatCentsBR(s.afterOpenCents), "R$ -101,00");
  assert.equal(Core.formatCentsBR(s.projectedCents), "R$ -1,00");
});

test("conferência: segunda atualização já com pagos subtraídos não muda o final", () => {
  const company = {
    name: "EMPRESA TESTE", balanceCents: 1000001,
    balanceUpdatedAtISO: "2026-12-21T11:00:00.000Z",
    payments: [
      { dueDate: "2026-12-21", amountCents: 70001, status: "paid", paidAt: "2026-12-21T13:00:00.000Z" },
      { dueDate: "2026-12-22", amountCents: 200033, status: "pending" }
    ],
    receipts: []
  };
  const antes = Core.companySummary(company, kind, semana);
  assert.equal(antes.afterOpenCents, 729967); // 10.000,01 − 700,01 − 2.000,33
  // Banco debita o pago e ele atualiza: 10.000,01 − 700,01 = 9.300,00.
  Core.markBalanceUpdated(company, 930000, "2026-12-22T11:00:00.000Z");
  const depois = Core.companySummary(company, kind, semana);
  assert.equal(depois.paidAlreadyDebitedCents, 70001);
  assert.equal(depois.openForBalanceCents, 200033);
  assert.equal(depois.afterOpenCents, 729967); // mesmo final, sem subtrair 2x
});

test("conferência: saldo anterior desticado não entra; ticado pré-seleciona", () => {
  const company = {
    name: "EMPRESA TESTE", balanceCents: 123456, // saldo real digitado
    previousBalanceCents: 799968, previousBalanceFromWeekKey: "2026-12-14",
    usePreviousBalance: false,
    payments: [{ dueDate: "2026-12-21", amountCents: 23456, status: "pending" }],
    receipts: []
  };
  let s = Core.companySummary(company, kind, semana);
  assert.equal(s.balanceCents, 123456);
  assert.equal(s.afterOpenCents, 100000); // 1.234,56 − 234,56
  Core.setUsePreviousBalance(company, true);
  s = Core.companySummary(company, kind, semana);
  assert.equal(s.balanceCents, 799968);
  assert.equal(s.afterOpenCents, 776512); // 7.999,68 − 234,56
  Core.setUsePreviousBalance(company, false);
  s = Core.companySummary(company, kind, semana);
  assert.equal(s.balanceCents, 123456); // desticar devolve o real digitado
  assert.equal(s.afterOpenCents, 100000);
});

test("conferência: semanas juntas × separadas fecham no mesmo final", () => {
  const joined = {
    startDate: "2026-12-21", endDate: "2027-01-01", weeksMode: "juntas",
    joinedWeekKeys: ["2026-12-21", "2026-12-28"],
    companies: [{
      name: "EMPRESA TESTE", balanceCents: 1000001,
      balanceUpdatedAtISO: "2026-12-21T11:00:00.000Z",
      payments: [
        { dueDate: "2026-12-21", amountCents: 200033, status: "pending" },
        { dueDate: "2026-12-28", amountCents: 123456, status: "pending" }
      ],
      receipts: [{ date: "2026-12-22", amountCents: 80001 }]
    }]
  };
  const juntos = Core.companySummary(joined.companies[0], kind,
    { startDate: "2026-12-21", endDate: "2027-01-01" });
  assert.equal(juntos.afterOpenCents, 676512);  // 10.000,01 − 3.234,89
  assert.equal(juntos.projectedCents, 756513);  // + 800,01
  const [sem1, sem2] = Core.splitReportByWorkWeek(joined, kind);
  // Semana 2 nasce desticada: sobra disponível = 10.000,01 − 2.000,33.
  assert.equal(sem2.companies[0].balanceCents, 0);
  assert.equal(sem2.companies[0].previousBalanceCents, 799968);
  assert.equal(sem2.companies[0].usePreviousBalance, false);
  Core.setUsePreviousBalance(sem2.companies[0], true);
  const s2 = Core.companySummary(sem2.companies[0], kind,
    { startDate: sem2.startDate, endDate: sem2.endDate });
  assert.equal(s2.afterOpenCents, 676512); // ticando, fecha igual ao junto
  const s1 = Core.companySummary(sem1.companies[0], kind,
    { startDate: sem1.startDate, endDate: sem1.endDate });
  assert.equal(s1.afterOpenCents, 799968);
  assert.equal(s1.projectedCents, 879969); // recebimento fica na semana dele
});

test("sem arredondamento: centavos quebrados somam fechando no centavo", () => {
  const valores = ["0,01", "0,99", "0,33", "0,33", "0,34", "1.234,56", "2.000,99", "10,10", "20,20"];
  const cents = valores.map((v) => Core.parseMoneyToCents(v));
  assert.deepEqual(cents, [1, 99, 33, 33, 34, 123456, 200099, 1010, 2020]);
  assert.equal(cents.reduce((a, b) => a + b, 0), 326785);
  assert.equal(Core.formatCentsBR(326785), "R$ 3.267,85");
  // Valor com mais de 2 casas não é centavo exato: não arredonda.
  assert.equal(Core.parseMoneyToCents("1,234"), null);
  assert.equal(Core.parseMoneyToCents("1,235"), null);
  assert.equal(Core.parseMoneyToCents("0,005"), null);
  assert.equal(Core.parseMoneyToCents("1,230"), 123); // zero à direita é exato
  assert.equal(Core.parseMoneyToCents(1.234), null);
  assert.equal(Core.parseMoneyToCents(1234.56), 123456);
  assert.equal(Core.parseMoneyToCents(0.29), 29);
});

test("centavo em 2 casas em toda exibição", () => {
  assert.equal(Core.formatCentsBR(123450), "R$ 1.234,50");
  assert.equal(Core.formatCentsBR(123400), "R$ 1.234,00");
  assert.equal(Core.formatCentsBR(5), "R$ 0,05");
  assert.equal(Core.formatCentsBR(-1), "R$ -0,01");
  assert.equal(Core.formatCentsBR(0), "R$ 0,00");
  assert.equal(Core.formatMoneyTyping("123450", { prefix: true }), "R$ 1.234,50");
  // Excel: centavos inteiros -> 2 casas, sem float intermediário.
  assert.match(app, /const money = \(cents\) => \(cents \/ 100\)\.toFixed\(2\)/);
});

test("saídas leem o mesmo resumo em centavos (tela, WhatsApp, PDF, Excel, cartão)", () => {
  // Nenhum subtotal de tela/PDF somando em reais (float) — só centavos.
  assert.doesNotMatch(app, /amountCentsOf\(payment\) \/ 100/);
  assert.doesNotMatch(app, /totalsBy = \(list\) => list\.reduce\(\(sum, payment\) => sum \+ Core\.amountCentsOf\(payment\), 0\) \/ 100/);
  assert.doesNotMatch(app, /receiptTotals\(company\)/);
  // Excel: observação com o número real da empresa, não sempre 1.
  assert.match(app, /calculateCompanyObservation\(company, index\)/);
  // Cartão: pendências contadas no mesmo recorte do valor exibido.
  assert.match(app, /const pendingPayments = \(company\.payments \|\| \[\]\)\.filter\(\(payment\) =>\s*statusCountAs\(payment\.status\) === "open" && dates\.includes\(payment\.dueDate\)\)/);
});
