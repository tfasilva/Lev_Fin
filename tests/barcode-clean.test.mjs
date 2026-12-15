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

test("código de barras sai da página: botão fixo abre janela e recolhe ao copiar", () => {
  const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  // Não fica mais como card/painel no fluxo da página.
  assert.doesNotMatch(html, /id="barcodeSection"/);
  // Botões fixos + janelas.
  assert.match(html, /class="quick-tools"/);
  assert.match(html, /id="openBarcodeButton"[^>]*aria-controls="barcodeDialog"/);
  assert.match(html, /<dialog[^>]*id="barcodeDialog"/);
  assert.match(html, /id="barcodeInput"/);
  assert.match(html, /id="barcodeOutput"[^>]*readonly/);
  assert.match(html, /id="barcodeCopyButton"/);
  assert.match(html, /id="barcodeClearButton"/);
  assert.match(html, /id="barcodeCount"/);
  assert.match(html, /Não fica gravado no histórico nem no backup/);
  // Fixo no canto, acessível no celular (alvo de toque) e fora da impressão.
  assert.match(css, /\.quick-tools \{[^}]*position: fixed/);
  assert.match(css, /\.quick-tool-button \{[^}]*min-height: 44px/);
  assert.match(css, /@media print \{[\s\S]*\.quick-tools/);
  // Abre a janela, foca o campo e, ao copiar, recolhe.
  assert.match(app, /openBarcodeButton[\s\S]*openQuickDialog\(barcodeDialog\)/);
  assert.match(app, /Copiado ✓[\s\S]*barcodeDialog\.close\(\)/);
  assert.match(app, /Core\.cleanBarcode\(barcodeInput\.value\)/);
});

test("retorno Bradesco: estrutura pronta sem ler o arquivo (aguardando exemplo)", () => {
  const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  assert.match(html, /id="openReturnFileButton"[^>]*aria-controls="returnFileDialog"/);
  assert.match(html, /<dialog[^>]*id="returnFileDialog"/);
  assert.match(html, /id="returnDropZone"/);
  assert.match(html, /id="returnFileInput" type="file"/);
  assert.match(html, /Aguardando o arquivo de exemplo/);
  // Selecionar/arrastar só mostra nome/tamanho; conteúdo não é lido.
  assert.match(app, /returnDropZone\.addEventListener\("drop"/);
  assert.match(app, /Leitura ainda não ativada/);
  const returnBlock = app.slice(app.indexOf("Arquivo retorno (Bradesco)"), app.indexOf('$("newReportButton")'));
  assert.doesNotMatch(returnBlock, /\.text\(\)|FileReader|readAsText|arrayBuffer/);
});
