import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");
const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");

/* Modelo do Thiago (13/12/2026): relatório por empresa que o analista
   manda para o Master aprovar, com método/remessa visível. */
function reportData(overrides = {}) {
  return {
    index: 0,
    name: "ATHENAS",
    bank: "Bradesco | Ag: 02202 | CC: 0393725-9",
    balanceCents: 500000,
    finalCents: 120000,
    projectedCents: 170000,
    receiptsCents: 50000,
    hasReceipts: true,
    paidAfterBalanceUpdateCents: 0,
    outOfPeriodCount: 0,
    totalGeneralCents: 430000,
    totalAuthorizedCents: 80000,
    totalPendingCents: 300000,
    totalPaidCents: 50000,
    days: [
      {
        date: "2026-12-14",
        hasMovement: true,
        receipts: [{ cents: 50000, description: "Cliente X | mensalidade", confirmed: false }],
        groups: [
          {
            kind: "open",
            label: "✴️ A Autorizar · ✉️ Remessa 14/12/2026",
            cents: 300000,
            items: [{ cents: 300000, description: "Fornecedor A | boleto" }]
          },
          {
            kind: "authorized",
            label: "✳️ Autorizado",
            cents: 80000,
            items: [{ cents: 80000, description: "Fornecedor B | serviço" }]
          }
        ],
        totalCents: 380000,
        paidCents: 0,
        authorizedCents: 80000,
        pendingCents: 300000,
        balanceAfterCents: 170000
      },
      {
        date: "2026-12-15",
        hasMovement: false,
        receipts: [],
        groups: [],
        totalCents: 0,
        paidCents: 0,
        authorizedCents: 0,
        pendingCents: 0,
        balanceAfterCents: 170000
      }
    ],
    ...overrides
  };
}

test("cabeçalho por empresa: nome, banco/agência/conta, Saldo Atual e Saldo Final positivo", () => {
  const text = Core.whatsappCompanyReportLines(reportData()).join("\n");
  assert.match(text, /^1️⃣ \*ATHENAS\*$/m);
  assert.match(text, /^ · Bradesco \| Ag: 02202 \| CC: 0393725-9$/m);
  assert.match(text, /💵 Saldo Atual: \*R\$ 5\.000,00\*/);
  assert.match(text, /🟢 Saldo Final: \*R\$ 1\.200,00\*/);
  assert.match(text, /📈 Saldo projetado com recebimentos: \*R\$ 1\.700,00\*/);
  assert.doesNotMatch(text, /Saldo insuficiente em/);
});

test("Saldo Final negativo ganha ícone de negativo e alerta com data e valor que falta", () => {
  const data = reportData({ finalCents: -100000, receiptsCents: 0, hasReceipts: false, projectedCents: -100000 });
  data.days[0].balanceAfterCents = -100000;
  const text = Core.whatsappCompanyReportLines(data).join("\n");
  assert.match(text, /🔴 Saldo Final: \*R\$ -1\.000,00\*/);
  assert.match(text, /🔴 \*Saldo insuficiente em 14\/12\/2026:\* faltam R\$ 1\.000,00/);
  assert.doesNotMatch(text, /Saldo projetado com recebimentos/);
});

test("Lançamentos Geral com total geral, autorizado, a autorizar e pago", () => {
  const text = Core.whatsappCompanyReportLines(reportData()).join("\n");
  assert.match(text, /\*Lançamentos Geral:\*/);
  assert.match(text, /Total Geral: \*R\$ 4\.300,00\*/);
  assert.match(text, /Total Autorizado: \*R\$ 800,00\*/);
  assert.match(text, /Total a Autorizar: \*R\$ 3\.000,00\*/);
  assert.match(text, /Total Pago: \*R\$ 500,00\*/);
});

test("Descrição por Data: só a autorizar, método/remessa no grupo e total com suficiência", () => {
  const text = Core.whatsappCompanyReportLines(reportData()).join("\n");
  assert.match(text, /\*Descrição por Data:\*/);
  assert.match(text, /➡️ \*Vencimentos de 14\/12\/2026\*/);
  assert.match(text, /\*✴️ A Autorizar · ✉️ Remessa 14\/12\/2026\* \| \*R\$ 3\.000,00\*/);
  assert.match(text, /✔️ R\$ 3\.000,00 \| Fornecedor A \| boleto/);
  assert.match(text, /Total: \*R\$ 3\.800,00\* — 🟢 saldo suficiente para a data/);
  assert.match(text, /^A Autorizar: \*R\$ 3\.000,00\*$/m);
  /* pago/autorizado já foram analisados: fora do detalhe, dentro
     dos totais gerais; recebimento também fora do detalhe */
  const detail = text.split("*Descrição por Data:*")[1];
  assert.doesNotMatch(detail, /Fornecedor B/);
  assert.doesNotMatch(detail, /^Autorizado:/m);
  assert.doesNotMatch(detail, /^Pago:/m);
  assert.doesNotMatch(detail, /Cliente X/);
  assert.match(text, /Total Autorizado: \*R\$ 800,00\*/);
});

test("projetado só aparece com lançamento de recebimentos; dia sem a autorizar é informado", () => {
  const semRecebimentos = Core.whatsappCompanyReportLines(
    reportData({ hasReceipts: false, receiptsCents: 0, projectedCents: 120000 })
  ).join("\n");
  assert.doesNotMatch(semRecebimentos, /Saldo projetado com recebimentos/);

  const data = reportData();
  data.days[0].groups = data.days[0].groups.filter((g) => g.kind !== "open");
  data.days[0].pendingCents = 0;
  const text = Core.whatsappCompanyReportLines(data).join("\n");
  assert.match(text, /📈 Saldo projetado com recebimentos/);
  assert.match(text, /🆗 Sem lançamento a autorizar para o dia\./);
  assert.doesNotMatch(text, /^A Autorizar:/m);
});

test("dia sem lançamento é informado e a observação resume cada data", () => {
  const text = Core.whatsappCompanyReportLines(reportData()).join("\n");
  assert.match(text, /➡️ \*Vencimentos de 15\/12\/2026\*\n🆗 Sem lançamento para o dia\./);
  assert.match(text, /\*Observação do saldo:\*/);
  assert.match(text, /➡️ \*14\/12\/2026:\* 🟢 Saldo suficiente — sobram \*R\$ 1\.700,00\*/);
  assert.match(text, /➡️ \*15\/12\/2026:\* 🆗 Sem lançamento para o dia — saldo permanece \*R\$ 1\.700,00\*\./);
});

test("observação avisa a data em que vai faltar dinheiro e quanto falta", () => {
  const lines = Core.whatsappBalanceObservationLines([
    { date: "2026-12-14", hasMovement: true, balanceAfterCents: 50000 },
    { date: "2026-12-16", hasMovement: true, balanceAfterCents: -25000 }
  ]);
  assert.match(lines[0], /14\/12\/2026.*Saldo suficiente/);
  assert.match(lines[1], /16\/12\/2026.*Vai faltar dinheiro — faltam \*R\$ 250,00\*/);
});

test("app prepara os dados com método/remessa e usa o formatador do núcleo", () => {
  assert.match(app, /function whatsappReportData\(company, index\)/);
  assert.match(app, /Core\.whatsappCompanyReportLines\(whatsappReportData\(company, index\)\)/);
  assert.match(app, /paymentRemittanceType\(payment\)/);
  assert.match(app, /Core\.whatsappBalanceObservationLines\(days\)/);
  assert.match(app, /hasReceipts: byDate\.some\(\(day\) => day\.receipts\.length\)/);
  assert.match(app, /kind: statusCountAs\(payment\.status\)/);
});

test("cartão em imagem compartilhável, com Saldo Atual/Final e método no item", () => {
  assert.match(app, /buildCompanyCardBlob/);
  assert.match(app, /navigator\.canShare/);
  assert.match(app, /navigator\.share\(\{ files:/);
  assert.match(app, /image\/png/);
  assert.match(app, /balanceBox\("Saldo Final"/);
  assert.match(app, /if \(hasReceipts\) \{\s*balanceBox\("Saldo projetado com recebimentos"/);
  assert.match(app, /Saldo Atual: \$\{formatCentsBR\(summary\.balanceCents\)\}/);
  assert.match(html, /id="shareCompanyCardButton"/);
  assert.match(html, /id="companyCardPreview"/);
});

test("prévia da leitura: caixas ao conteúdo, mesma linha no desktop e legível no celular", () => {
  assert.match(app, /import-field import-field-date/);
  assert.match(app, /import-field import-field-amount/);
  assert.match(app, /import-field import-field-supplier/);
  assert.match(app, /import-field import-field-history/);
  assert.match(app, /import-field import-field-status/);
  assert.match(css, /\.import-fields \{[\s\S]*?grid-template-columns:\s*154px\s*126px\s*minmax\(170px, 1\.25fr\)\s*minmax\(190px, 1\.55fr\)\s*minmax\(154px, \.85fr\)/);
  assert.match(css, /@media \(max-width: 600px\)[\s\S]*?\.import-fields \{ grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\); \}/);
  assert.match(css, /\.import-field-supplier, \.import-field-history, \.import-field-status \{ grid-column: 1 \/ -1; \}/);
});
