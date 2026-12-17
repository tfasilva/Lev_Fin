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
  assert.match(css, /\.quick-tool-button \{[^}]*min-height: 36px/);
  assert.match(css, /\.quick-tool-button \{[^}]*font-size: 10\.5px/);
  assert.match(css, /\.quick-tool-button \{ height: 40px; min-height: 40px;[^}]*font-size: 10\.5px/);
  assert.match(css, /@media print \{[\s\S]*\.quick-tools/);
  // Abre a janela, foca o campo e, ao copiar, recolhe.
  assert.match(app, /openBarcodeButton[\s\S]*openQuickDialog\(barcodeDialog\)/);
  assert.match(app, /Copiado ✓[\s\S]*barcodeDialog\.close\(\)/);
  assert.match(app, /Core\.cleanBarcode\(barcodeInput\.value\)/);
});

test("Remessa | Retorno: botão fixo menor abre janela com detecção automática do banco", () => {
  const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  // Discreto e no mesmo padrão visual: "Rem. | Ret." em uma linha,
  // mesma cor (primary), mesma largura/altura do código de barras;
  // nome completo no title (mouse) e no aria-label (leitor de tela).
  const css2 = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");
  assert.match(html, /class="button primary quick-tool-button" id="openReturnFileButton"[^>]*aria-controls="returnFileDialog"[^>]*aria-label="Remessa e retorno[^"]*"[^>]*title="Remessa e retorno[^"]*">📄 Rem\. \| Ret\.<\/button>/);
  assert.match(html, /class="button primary quick-tool-button" id="openBarcodeButton"[^>]*aria-label="Código de barras sem espaços"[^>]*>🧾 Cód\. barras<\/button>/);
  assert.match(css2, /\.quick-tools \{[^}]*justify-items: stretch/);
  assert.match(css2, /\.quick-tool-button \{[^}]*width: 118px;[^}]*height: 36px;[^}]*min-height: 36px/);
  assert.match(html, /id="returnBankMenuButton"/);
  assert.match(html, /data-return-bank="auto">✓ Automático — detectar pelo arquivo<\/button>/);
  assert.match(html, /data-return-bank="bradesco">Bradesco \(237\) — CNAB 240<\/button>/);
  assert.match(html, /<dialog[^>]*id="returnFileDialog"/);
  assert.match(html, /id="returnDropZone"/);
  assert.match(html, /id="returnFileInput" type="file" multiple/);
  assert.match(html, /id="returnFileResults"/);
  // Selecionar/arrastar lê o CNAB 240 e organiza; nada é gravado.
  assert.match(app, /returnDropZone\.addEventListener\("drop"/);
  assert.match(app, /Core\.parseRemessaRetornoFile\(text, bank \? bank\.id : "auto"\)/);
  assert.match(app, /Core\.listRemessaRetornoBanks\(\)/);
  assert.doesNotMatch(html, /Aguardando o arquivo de exemplo/);
});

test("código de barras: colar na caixa limpa espaços e pontos na hora", () => {
  const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  // Caixa de colar e caixa do resultado, com os nomes do caminho real.
  assert.match(html, /Cole o código aqui/);
  assert.match(html, /Código limpo — sem espaços e pontos/);
  assert.match(html, /id="barcodePasteButton"[^>]*>📋 Colar e limpar<\/button>/);
  // Colar (Ctrl+V/menu), arrastar e digitar atualizam o resultado;
  // o botão lê a área de transferência quando o navegador permite.
  assert.match(app, /barcodeInput\.addEventListener\("paste"/);
  assert.match(app, /clipboardData\.getData\("text\/plain"\)/);
  assert.match(app, /barcodeInput\.addEventListener\("drop"/);
  assert.match(app, /barcodeInput\.addEventListener\("input", updateBarcode\)/);
  assert.match(app, /navigator\.clipboard\.readText\(\)/);
  assert.match(app, /insertBarcodeText\(text, true\)/);
});
