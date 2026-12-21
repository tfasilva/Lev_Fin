import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");
const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");

/* Regra do Thiago (21/12/2026): semana útil de segunda a sexta,
   data inicial no dia atual e data final na sexta-feira, com ou sem
   lançamento. 21/12/2026 é segunda; sexta é 25/12/2026. */
test("período automático: segunda começa segunda, terça começa terça, sexta é sex–sex", () => {
  assert.deepEqual(Core.autoPeriodForWeek("2026-12-21"),
    { startDate: "2026-12-21", endDate: "2026-12-25" });
  assert.deepEqual(Core.autoPeriodForWeek("2026-12-22"),
    { startDate: "2026-12-22", endDate: "2026-12-25" });
  assert.deepEqual(Core.autoPeriodForWeek("2026-12-25"),
    { startDate: "2026-12-25", endDate: "2026-12-25" });
  assert.equal(Core.fridayOfWeekISO("2026-12-21"), "2026-12-25");
});

test("período automático: fim de semana aponta para a semana útil seguinte", () => {
  // Sábado 26/12 e domingo 27/12 -> segunda 28/12 a sexta 01/01/2027.
  assert.deepEqual(Core.autoPeriodForWeek("2026-12-26"),
    { startDate: "2026-12-28", endDate: "2027-01-01" });
  assert.deepEqual(Core.autoPeriodForWeek("2026-12-27"),
    { startDate: "2026-12-28", endDate: "2027-01-01" });
  assert.equal(Core.autoPeriodForWeek("lixo"), null);
  assert.equal(Core.autoPeriodForWeek(""), null);
  assert.equal(Core.fridayOfWeekISO("lixo"), null);
});

test("período automático não depende de lançamento e preserva dia passado da semana", () => {
  // Sem lançamento também segue a semana: a regra é só pela data atual.
  assert.match(app, /Core\.autoPeriodForWeek\(todayISO\(\)\)/);
  assert.doesNotMatch(app, /autoPeriodForDates/);
  // Salvamento automático grava o rascunho inteiro (semana toda),
  // sem podar lançamento de dia já passado pelo período exibido.
  assert.match(app, /storageSet\(AUTOSAVE_KEY, JSON\.stringify\(state\.draft\)\)/);
  // Lançamento fora do período exibido avisa e não entra nos totais,
  // mas continua salvo no rascunho/histórico.
  assert.match(app, /lançamento fora do período não entra nos totais/);
  assert.match(app, /outOfPeriodPayments/);
});

test("ajuste manual pausa o automático, caixas abertas e o botão volta para ele", () => {
  assert.match(app, /active\.periodManual = true/);
  assert.match(app, /active\.periodManual = false/);
  assert.match(app, /autoAdjustCompanyPeriod/);
  assert.match(app, /Período automático: do dia atual até a sexta-feira da semana\./);
  assert.match(html, /id="autoPeriodButton"/);
  assert.match(html, /data inicial é o dia atual/);
  assert.match(html, /data final é a sexta-feira/);
  assert.match(html, /salvamento continua considerando a semana toda/);
  // Caixas do período nunca desabilitadas pelo automático.
  assert.doesNotMatch(html, /id="(startDate|endDate|referenceTime)"[^>]*disabled/);
  assert.doesNotMatch(app, /\$\("(startDate|endDate|referenceTime)"\)\.disabled/);
});

test("horário de corte é a hora da cópia/envio dos dados da empresa", () => {
  assert.match(app, /function stampCompanyCopyTime\(company/);
  assert.match(app, /company\.copiedAtISO = when\.toISOString\(\)/);
  assert.match(app, /company\.referenceTime = when\.toTimeString\(\)\.slice\(0, 5\)/);
  // Copiar tudo, copiar a empresa, abrir o WhatsApp e o cartão carimbam.
  assert.match(app, /async function copyWhatsApp\(\) \{\s+stampAllCompaniesCopyTime\(\)/);
  assert.match(app, /function openWhatsApp\(\) \{\s+stampAllCompaniesCopyTime\(\)/);
  assert.ok((app.match(/stampCompanyCopyTime\(company\)/g) || []).length >= 4);
  // Cabeçalho usa o carimbo da cópia, não a hora da prévia.
  assert.match(app, /company\.copiedAtISO/);
  assert.match(html, /hora em que você copiar os dados da empresa/);
});

test("lançamento manual indica - Por Pix ou - Por Boleto e agrupa separado", () => {
  assert.match(app, /function manualTypeSuffix\(payment\)/);
  assert.match(app, /return " - Por Pix"/);
  assert.match(app, /return " - Por Boleto"/);
  // Grupo do WhatsApp e subtotal da tela respeitam a distinção.
  assert.match(app, /manualTypeSuffix\(payment\)\}_\$\{remittanceDate\}/);
  assert.match(app, /methodConfig\.label \+ manualTypeSuffix\(payment\)/);
  assert.match(app, /type\}\$\{manualTypeSuffix\(payment\)\}/);
  // Cartão em imagem usa o mesmo sufixo.
  assert.match(app, /methodConfig\.label\.replace\(\/\^\\S\+\\s\+\/, ""\) \+ manualTypeSuffix\(payment\)/);
});

test("relatório na terça usa ter–sex e a segunda fica fora dos totais, sem apagar", () => {
  const period = Core.autoPeriodForWeek("2026-12-22"); // terça
  const company = {
    balanceCents: 100000,
    payments: [
      { dueDate: "2026-12-21", amountCents: 10000, status: "open" },
      { dueDate: "2026-12-22", amountCents: 20000, status: "open" }
    ],
    receipts: []
  };
  const summary = Core.companySummary(company, () => "open", period);
  assert.equal(summary.payableCents, 20000);
  assert.equal(summary.outOfPeriodPayments, 1);
  // O lançamento da segunda continua no dado salvo; só sai da janela.
  assert.equal(company.payments.length, 2);
  assert.deepEqual(Core.detailDates(period, ["2026-12-21", "2026-12-22"]),
    ["2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"]);
});
