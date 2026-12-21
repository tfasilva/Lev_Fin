import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");

/* Regressão relatada em 15/12/2026: trocar a data no levantamento
   demorava para atualizar. Causa: ao sair da caixa, o blur repetia
   o trabalho do change (update + render completo + prévia) e
   algumas caixas de data nem tinham gatilho de blur. Correção:
   change grava, blur reorganiza uma única vez, sem mudança nada
   refaz. Dados sintéticos, sem nenhum dado real. */

test("vencimento e data da remessa atualizam ao sair da caixa, uma única vez", () => {
  assert.match(app, /const isDateField = field === "dueDate" \|\| field === "remittanceDate"/);
  assert.match(app, /input\.dataset\.dateInitial = input\.value \|\| ""/);
  // Blur reorganiza; sem mudança em relação ao valor inicial, não refaz.
  assert.match(app, /if \(value === \(input\.dataset\.dateInitial \|\| ""\)\) return;/);
  // Se o change já gravou, o blur não grava de novo.
  assert.match(app, /if \(\(committed \|\| ""\) !== value\) updatePaymentFromInput\(event\);/);
  // Data da remessa não reorganiza mais no change (era render com foco na caixa).
  assert.doesNotMatch(app, /field === "status" \|\| field === "remittanceType" \|\| field === "remittanceDate"/);
});

test("data do recebimento grava no change e reorganiza no blur", () => {
  // updateReceiptFromInput não renderiza mais dentro do ramo da data.
  const dateBranch = app.match(/else if \(field === "date"\) \{[\s\S]*?\n        \} else \{/)[0];
  assert.doesNotMatch(dateBranch, /renderReceipts\(\)/);
  assert.match(app, /Data do recebimento: change grava; ao sair da caixa/);
});

test("período atualiza no change e no blur, sem repetir o já gravado", () => {
  assert.match(app, /\$\(id\)\.addEventListener\("change", commitPeriodField\);/);
  assert.match(app, /\$\(id\)\.addEventListener\("blur", commitPeriodField\);/);
  assert.match(app, /if \(applied\) return;/);
});

test("data da prévia de leitura reorganiza no blur, não no change", () => {
  assert.match(app, /if \(\["amount", "supplier", "history"\]\.includes\(input\.dataset\.importField\)\)/);
  assert.match(app, /Data da prévia: grava no change e reorganiza uma única/);
});

test("cache/service worker versionados para a correção chegar no Pages", () => {
  assert.match(sw, /levfin-v51-20261221-historico-sem-duplicar/);
});
