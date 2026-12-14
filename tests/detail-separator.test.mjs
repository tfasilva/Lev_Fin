import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");

test("separador de detalhes entra sozinho entre trechos", () => {
  assert.equal(Core.normalizeDetailSeparators("Papelaria Central  NF 123  material"), "Papelaria Central | NF 123 | material");
  assert.equal(Core.normalizeDetailSeparators("Papelaria Central\tNF 123"), "Papelaria Central | NF 123");
});

test("não duplica separador digitado na mão nem quebra detalhe antigo", () => {
  assert.equal(Core.normalizeDetailSeparators("Papelaria Central | NF 123"), "Papelaria Central | NF 123");
  assert.equal(Core.normalizeDetailSeparators("Papelaria Central|NF 123"), "Papelaria Central | NF 123");
  assert.equal(Core.normalizeDetailSeparators("Papelaria Central |  | NF 123 |"), "Papelaria Central | NF 123");
  assert.equal(Core.normalizeDetailSeparators("Energia Elétrica"), "Energia Elétrica");
  assert.equal(Core.normalizeDetailSeparators(""), "");
});

test("dois campos: monta Fornecedor | Histórico e abre registro antigo dividido", () => {
  assert.equal(Core.composeDetail("Papelaria Central", "NF 123"), "Papelaria Central | NF 123");
  assert.equal(Core.composeDetail("Papelaria Central", ""), "Papelaria Central");
  assert.equal(Core.composeDetail("", "NF 123"), "NF 123");
  assert.equal(Core.composeDetail("", ""), "");
  assert.deepEqual(Core.splitDetailParts("Papelaria Central | NF 123 | material"),
    { supplier: "Papelaria Central", history: "NF 123 | material" });
  assert.deepEqual(Core.splitDetailParts("Papelaria Central"),
    { supplier: "Papelaria Central", history: "" });
  assert.equal(Core.composeDetail("Papelaria | Central", "NF 123"), "Papelaria | Central | NF 123");
});

test("fornecedor/histórico cortados na caixa mostram o texto completo no título", async () => {
  /* Print do Thiago (13/12/2026, noite): na tabela importada,
     "CASA DAS CORES COMERCI" e "6/6 NF 365865 MAT PINTUR" parecem
     truncados, mas é só a largura da caixa — o dado completo está
     no campo. O título (passar o mouse) mostra o texto inteiro em
     pagamentos, recebimentos e prévia da leitura. */
  const { readFile } = await import("node:fs/promises");
  const app = await readFile(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  assert.match(app, /data-field="supplier" title="\$\{escapeHTML\(ensureDetailParts\(payment\)\.supplier/);
  assert.match(app, /data-field="history" title="\$\{escapeHTML\(payment\.history/);
  assert.match(app, /data-field="supplier" title="\$\{escapeHTML\(ensureDetailParts\(receipt\)\.supplier/);
  assert.match(app, /data-import-field="supplier" title="\$\{escapeHTML\(row\.supplier/);
  assert.match(app, /data-import-field="history" title="\$\{escapeHTML\(row\.history/);
  assert.match(app, /input\.title = input\.value/);
});
