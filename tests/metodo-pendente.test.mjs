import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");
const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");

/* Pedido do Thiago (14/12/2026): item vindo da leitura de print ou
   adicionado manualmente nasce com método "Pendente" em caixa
   pontilhada vermelha, sem presumir Remessa. */
test("método pendente é estado próprio, gravado e sem presumir o primeiro método", () => {
  assert.match(app, /const PENDING_METHOD_ID = "pending";/);
  assert.match(app, /const PENDING_METHOD_LABEL = "⚠️ Pendente";/);
  assert.match(app, /if \(id === PENDING_METHOD_ID\) return PENDING_METHOD_ID;/);
  assert.doesNotMatch(app, /firstRemittanceId\(\)/);
});

test("leitura de print e lançamento manual nascem Pendente, sem data de remessa", () => {
  assert.match(app, /remittanceType: needsRem \? PENDING_METHOD_ID : "",\s*\n\s*remittanceDate: "",/);
  assert.match(app, /const remType = needsRem \? \(info\.remittanceType \|\| PENDING_METHOD_ID\) : "";/);
  assert.match(app, /remittanceOptionsHTML\(PENDING_METHOD_ID, true\)/);
});

test("caixa Pendente pontilhada vermelha, igual à de selecionar Pix/Boleto", () => {
  assert.match(app, /is-pending-method/);
  assert.match(css, /select\.remittance-type-select\.is-pending-method/);
  assert.match(css, /border: 1px dashed var\(--red-badge-text\);/);
});

test("Pendente aparece coerente em tela, WhatsApp, PDF, Excel e cartão", () => {
  assert.match(app, /if \(isPendingMethod\(type\)\) return PENDING_METHOD_LABEL;/);
  assert.match(app, /needsRemittance \? " · " \+ PENDING_METHOD_LABEL/);
  assert.match(app, /paymentShowsRemittance\(payment\)\s*\n\s*\? PENDING_METHOD_LABEL/);
  assert.match(app, /!isPendingMethod\(paymentRemittanceType\(payment\)\) \? dateBR\(paymentRemittanceDate\(payment\)\)/);
});

test("Pendente salva e relata sem bloquear; Pago/Autorizado seguem não se aplica", () => {
  assert.match(app, /if \(!isPendingMethod\(remType\) && !getRemittanceMethodConfig\(remType\)\)/);
  assert.match(app, /remittance-not-needed/);
  assert.match(sw, /levfin-v44-20261215-remessa-retorno-situacao-amarela/);
});
