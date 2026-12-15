import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");
const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");

/* Regra do Thiago (13/12/2026): data inicial na primeira data lançada,
   data final na última data lançada ou até a sexta-feira da semana. */
test("período automático: primeira data lançada até a sexta-feira", () => {
  // 14/12/2026 é segunda; 16/12 quarta; sexta é 18/12.
  assert.deepEqual(Core.autoPeriodForDates(["2026-12-16", "2026-12-14"]),
    { startDate: "2026-12-14", endDate: "2026-12-18" });
  assert.equal(Core.fridayOfWeekISO("2026-12-14"), "2026-12-18");
});

test("período automático: última na sexta, no fim de semana e na semana seguinte", () => {
  assert.deepEqual(Core.autoPeriodForDates(["2026-12-14", "2026-12-18"]),
    { startDate: "2026-12-14", endDate: "2026-12-18" });
  // Sábado depois da sexta: o fim segue o lançamento.
  assert.deepEqual(Core.autoPeriodForDates(["2026-12-14", "2026-12-19"]),
    { startDate: "2026-12-14", endDate: "2026-12-19" });
  // Lançamento na segunda seguinte estende até a sexta daquela semana.
  assert.deepEqual(Core.autoPeriodForDates(["2026-12-14", "2026-12-21"]),
    { startDate: "2026-12-14", endDate: "2026-12-25" });
  // Domingo sozinho não volta para a sexta anterior.
  assert.deepEqual(Core.autoPeriodForDates(["2026-12-13"]),
    { startDate: "2026-12-13", endDate: "2026-12-13" });
});

test("período automático: sem lançamento não há período automático", () => {
  assert.equal(Core.autoPeriodForDates([]), null);
  assert.equal(Core.autoPeriodForDates(["", "lixo", null]), null);
  assert.equal(Core.fridayOfWeekISO("lixo"), null);
});

test("ajuste manual pausa o automático e o botão volta para ele", () => {
  assert.match(app, /active\.periodManual = true/);
  assert.match(app, /active\.periodManual = false/);
  assert.match(app, /autoAdjustCompanyPeriod/);
  assert.match(html, /id="autoPeriodButton"/);
  assert.match(html, /primeira data lançada/);
  assert.match(html, /sexta-feira da semana/);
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
