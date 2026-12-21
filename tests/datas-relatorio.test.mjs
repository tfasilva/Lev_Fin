import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");
const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");

/* Regra do Thiago (21/12/2026, 16:48 e 16:49): ao abrir um
   relatório, as datas são as da semana útil à qual ele pertence.
   21/12/2026 é segunda; a semana que vem começa 28/12/2026 e a
   passada começou 14/12/2026. Datas sintéticas de calendário. */

test("abrir relatório desta semana: do dia atual até a sexta", () => {
  // Segunda 21/12 abrindo o relatório da semana de 21/12.
  assert.deepEqual(Core.autoPeriodForReportWeek("2026-12-21", "2026-12-21"),
    { startDate: "2026-12-21", endDate: "2026-12-25" });
  // Terça 22/12: a segunda já passou, começa na terça.
  assert.deepEqual(Core.autoPeriodForReportWeek("2026-12-21", "2026-12-22"),
    { startDate: "2026-12-22", endDate: "2026-12-25" });
  // Sexta 25/12: sex–sex.
  assert.deepEqual(Core.autoPeriodForReportWeek("2026-12-21", "2026-12-25"),
    { startDate: "2026-12-25", endDate: "2026-12-25" });
});

test("abrir relatório da semana que vem: segunda a sexta daquela semana", () => {
  // Hoje segunda 21/12, relatório salvo de 28/12 a 30/12 (recorte da
  // divisão): abre 28/12 a 01/01/2027, sem puxar para esta semana.
  assert.deepEqual(Core.autoPeriodForReportWeek("2026-12-28", "2026-12-21"),
    { startDate: "2026-12-28", endDate: "2027-01-01" });
  // weekKey fora da segunda normaliza para a segunda da semana dele.
  assert.deepEqual(Core.autoPeriodForReportWeek("2026-12-30", "2026-12-21"),
    { startDate: "2026-12-28", endDate: "2027-01-01" });
});

test("relatório que já passou a data: segunda a sexta da semana que pertencia", () => {
  // Hoje 21/12, relatório da semana passada (14/12 a 18/12): abre
  // com as datas da semana passada, sem puxar para a atual.
  assert.deepEqual(Core.autoPeriodForReportWeek("2026-12-14", "2026-12-21"),
    { startDate: "2026-12-14", endDate: "2026-12-18" });
  // Bem mais antigo também fica na semana dele.
  assert.deepEqual(Core.autoPeriodForReportWeek("2026-11-30", "2026-12-21"),
    { startDate: "2026-11-30", endDate: "2026-12-04" });
  assert.equal(Core.autoPeriodForReportWeek("lixo", "2026-12-21"), null);
  assert.equal(Core.autoPeriodForReportWeek("2026-12-21", ""), null);
});

test("virada de semana: o mesmo relatório muda de janela conforme o dia", () => {
  // Relatório da semana de 28/12 aberto no sábado 26/12 (automático
  // já aponta para a semana seguinte): segunda a sexta dela.
  assert.deepEqual(Core.autoPeriodForReportWeek("2026-12-28", "2026-12-26"),
    { startDate: "2026-12-28", endDate: "2027-01-01" });
  // Na quarta 30/12 ele vira a semana atual: começa no dia atual.
  assert.deepEqual(Core.autoPeriodForReportWeek("2026-12-28", "2026-12-30"),
    { startDate: "2026-12-30", endDate: "2027-01-01" });
  // Na segunda seguinte (04/01/2027) já é semana passada: volta a
  // abrir segunda a sexta da semana dele, inteira.
  assert.deepEqual(Core.autoPeriodForReportWeek("2026-12-28", "2027-01-04"),
    { startDate: "2026-12-28", endDate: "2027-01-01" });
  // Relatório da semana de 21/12 aberto no sábado 26/12: semana que
  // acabou de fechar, segunda a sexta dela.
  assert.deepEqual(Core.autoPeriodForReportWeek("2026-12-21", "2026-12-26"),
    { startDate: "2026-12-21", endDate: "2026-12-25" });
});

test("abrir não move lançamento: totais e detalhe seguem a semana do relatório", () => {
  const period = Core.autoPeriodForReportWeek("2026-12-28", "2026-12-21");
  const company = {
    balanceCents: 100000,
    payments: [
      { dueDate: "2026-12-29", amountCents: 10000, status: "open" },
      { dueDate: "2027-01-01", amountCents: 20000, status: "open" }
    ],
    receipts: [{ date: "2026-12-31", amountCents: 5000, confirmed: false }]
  };
  const summary = Core.companySummary(company, () => "open", period);
  assert.equal(summary.payableCents, 30000);
  assert.equal(summary.outOfPeriodPayments, 0);
  assert.deepEqual(
    Core.detailDates(period, ["2026-12-29", "2026-12-31", "2027-01-01"]),
    ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"]);
  // Salvamento continua um relatório por semana, item na semana do
  // vencimento: abrir e salvar não desloca nada para esta semana.
  const segments = Core.splitReportByWorkWeek({
    startDate: period.startDate, endDate: period.endDate, companies: [company]
  });
  assert.equal(segments.length, 1);
  assert.equal(segments[0].weekKey, "2026-12-28");
  assert.equal(segments[0].companies[0].payments.length, 2);
});

test("app ancora o automático na semana do relatório aberto", () => {
  // Âncora gravada ao abrir, pela semana do relatório salvo.
  assert.match(app, /draft\._reportWeekKey = Core\.reportWeekKeyOf\(report\)/);
  // Automático usa a âncora; rascunho novo segue a semana atual.
  assert.match(app, /Core\.autoPeriodForReportWeek\(state\.draft\._reportWeekKey, todayISO\(\)\)/);
  assert.match(app, /Core\.autoPeriodForWeek\(todayISO\(\)\)/);
  // Abrir recalcula todas as empresas, sem a data velha segurar.
  assert.match(app, /company\.periodManual = false;/);
  assert.match(app, /draft\.companies\.forEach\(\(company\) => autoAdjustCompanyPeriod\(company\)\)/);
  // Âncora não vaza para o histórico/backup salvo.
  assert.match(app, /delete base\._reportWeekKey;/);
});

test("edição manual pausa só naquela empresa e o botão volta para a semana do relatório", () => {
  assert.match(app, /if \(!company \|\| company\.periodManual === true\) return false;/);
  assert.match(app, /active\.periodManual = true/);
  assert.match(app, /active\.periodManual = false/);
  assert.match(app, /Período automático: datas da semana deste relatório\./);
  assert.match(html, /semana já passada abre de segunda a sexta da semana à qual o relatório pertencia/);
  assert.match(html, /semana que vem abre de segunda a sexta dela/);
});
