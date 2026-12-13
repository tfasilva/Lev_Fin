import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");

test("código de barras: retira espaços sem alterar dígitos nem ordem", () => {
  assert.equal(
    Core.cleanBarcode("34191.79001 01043.510047 91020.150008 5 96870000026000"),
    "34191790010104351004791020150008596870000026000"
  );
  // Espaços repetidos, tab e quebra de linha também saem.
  assert.equal(Core.cleanBarcode("  00190\t00009\n 01234  "), "001900000901234");
  // Hífens da linha digitável saem; dígitos e ordem intactos.
  assert.equal(Core.cleanBarcode("00190.00009-01234"), "001900000901234");
  // Vazio/nulo continua vazio; código já limpo não muda.
  assert.equal(Core.cleanBarcode(""), "");
  assert.equal(Core.cleanBarcode(null), "");
  assert.equal(Core.cleanBarcode("123456"), "123456");
});

test("card do código de barras fica acima das Configurações e não grava", () => {
  const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  const barcode = html.indexOf('id="barcodeSection"');
  const settings = html.indexOf('id="settingsDetails"');
  assert.ok(barcode > -1 && settings > -1 && barcode < settings);
  assert.match(html, /id="barcodeInput"/);
  assert.match(html, /id="barcodeOutput"[^>]*readonly/);
  assert.match(html, /id="barcodeCopyButton"/);
});
