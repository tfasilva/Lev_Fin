import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");

/* Fixture 100% sintética: código de boleto montado aqui, com o
   dígito verificador calculado pela regra FEBRABAN (módulo 11).
   Nenhum dado de boleto real entra neste teste. */
function syntheticBarcode() {
  const semDv = "0019" + "9" + "9999000001234" + "1234567890123456789012345";
  assert.equal(semDv.length, 43);
  let sum = 0;
  let weight = 2;
  for (let i = semDv.length - 1; i >= 0; i -= 1) {
    sum += Number(semDv[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const resto = sum % 11;
  const dv = resto === 0 || resto === 1 ? 1 : 11 - resto;
  return semDv.slice(0, 4) + String(dv) + semDv.slice(4);
}

const ITF = {
  0: "NNWWN", 1: "WNNNW", 2: "NWNNW", 3: "WWNNN", 4: "NNWNW",
  5: "WNWNN", 6: "NWWNN", 7: "NNNWW", 8: "WNNWN", 9: "NWNWN"
};
/* Desenha o ITF sintético numa imagem em tons de cinza, com
   margem branca e, opcionalmente, o "boleto" em volta (texto
   falso acima) e rotação de 90 graus. */
function renderBarcode(digits, { narrow = 3, wide = 8, height = 90, boleto = false, rotate = false } = {}) {
  const runs = [narrow, narrow, narrow, narrow];
  for (let i = 0; i < digits.length; i += 2) {
    const bars = ITF[digits[i]];
    const spaces = ITF[digits[i + 1]];
    for (let j = 0; j < 5; j += 1) {
      runs.push(bars[j] === "W" ? wide : narrow);
      runs.push(spaces[j] === "W" ? wide : narrow);
    }
  }
  runs.push(wide, narrow, narrow);
  const quiet = 30;
  const codeWidth = runs.reduce((a, b) => a + b, 0);
  const width = codeWidth + quiet * 2;
  const top = boleto ? 220 : 20;
  const imgHeight = top + height + 20;
  const gray = new Uint8ClampedArray(width * imgHeight).fill(255);
  if (boleto) {
    // Linhas de "texto" e moldura acima do código, como num boleto.
    for (let y = 30; y < 200; y += 18) {
      for (let x = 40; x < width - 40; x += 7) {
        if ((x + y) % 3) for (let dy = 0; dy < 8; dy += 1) gray[(y + dy) * width + x] = 60;
      }
    }
  }
  let x = quiet;
  runs.forEach((runWidth, index) => {
    if (index % 2 === 0) {
      for (let dx = 0; dx < runWidth; dx += 1) {
        for (let y = top; y < top + height; y += 1) gray[y * width + x + dx] = 0;
      }
    }
    x += runWidth;
  });
  if (!rotate) return { gray, width, height: imgHeight };
  const rotated = new Uint8ClampedArray(width * imgHeight).fill(255);
  for (let yy = 0; yy < imgHeight; yy += 1) {
    for (let xx = 0; xx < width; xx += 1) rotated[xx * imgHeight + yy] = gray[yy * width + xx];
  }
  return { gray: rotated, width: imgHeight, height: width };
}

test("validação: 44 dígitos com dígito verificador conferido; errado é recusado", () => {
  const code = syntheticBarcode();
  assert.equal(code.length, 44);
  assert.deepEqual(Core.validateBarcode(code), { ok: true, digits: code, kind: "codigo-barras" });
  const wrong = code.slice(0, 4) + String((Number(code[4]) + 1) % 10) + code.slice(5);
  assert.equal(Core.validateBarcode(wrong).ok, false);
  assert.equal(Core.validateBarcode("123").ok, false);
  assert.equal(Core.validateBarcode("").ok, false);
});

test("validação: linha digitável de 47 dígitos sintética confere campos e geral", () => {
  const code = syntheticBarcode();
  const mod10 = (digits) => {
    let sum = 0; let weight = 2;
    for (let i = digits.length - 1; i >= 0; i -= 1) {
      let p = Number(digits[i]) * weight;
      if (p > 9) p = Math.floor(p / 10) + (p % 10);
      sum += p; weight = weight === 2 ? 1 : 2;
    }
    return String((10 - (sum % 10)) % 10);
  };
  const campo1 = code.slice(0, 4) + code.slice(19, 24);
  const campo2 = code.slice(24, 34);
  const campo3 = code.slice(34, 44);
  const linha = campo1 + mod10(campo1) + campo2 + mod10(campo2) +
    campo3 + mod10(campo3) + code[4] + code.slice(5, 19);
  assert.equal(linha.length, 47);
  assert.equal(Core.validateBarcode(linha).ok, true);
  assert.equal(Core.validateBarcode(linha).kind, "linha-digitavel");
  const quebrada = linha.slice(0, 9) + String((Number(linha[9]) + 1) % 10) + linha.slice(10);
  assert.equal(Core.validateBarcode(quebrada).ok, false);
});

test("leitura da imagem: código isolado, boleto inteiro e foto virada", () => {
  const code = syntheticBarcode();
  const isolado = renderBarcode(code);
  assert.equal(Core.scanBarcodeImage(isolado.gray, isolado.width, isolado.height), code);
  const boleto = renderBarcode(code, { boleto: true });
  assert.equal(Core.scanBarcodeImage(boleto.gray, boleto.width, boleto.height), code);
  const virado = renderBarcode(code, { rotate: true });
  assert.equal(Core.scanBarcodeImage(virado.gray, virado.width, virado.height), code);
  const fino = renderBarcode(code, { narrow: 2, wide: 5, height: 60 });
  assert.equal(Core.scanBarcodeImage(fino.gray, fino.width, fino.height), code);
});

test("leitura da imagem: sem código ou com dígito errado, devolve vazio sem inventar", () => {
  const blank = new Uint8ClampedArray(400 * 200).fill(255);
  assert.equal(Core.scanBarcodeImage(blank, 400, 200), "");
  const code = syntheticBarcode();
  const wrong = code.slice(0, 4) + String((Number(code[4]) + 1) % 10) + code.slice(5);
  const img = renderBarcode(wrong);
  assert.equal(Core.scanBarcodeImage(img.gray, img.width, img.height), "");
});

test("janela: enviar, arrastar e colar imagem no mesmo modal, sem quebrar o colar manual", () => {
  const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");
  const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  assert.match(html, /id="barcodeDropZone"/);
  assert.match(html, /id="barcodeFileInput" type="file" accept="image\/\*,\.pdf"/);
  assert.match(html, /id="barcodeStatus" aria-live="polite"/);
  assert.match(html, /Ler imagem do código de barras ou do boleto/);
  assert.match(css, /\.barcode-dropzone \{/);
  assert.match(css, /\.barcode-status\.error/);
  // Nativo quando existe, leitor do núcleo como reserva, só com DV conferido.
  assert.match(app, /window\.BarcodeDetector/);
  assert.match(app, /Core\.scanBarcodeImage\(gray, width, height\)/);
  assert.match(app, /Core\.validateBarcode\(digits \|\| ""\)/);
  assert.match(app, /readBarcodeImageFile\(file\)/);
  assert.match(app, /barcodeDialog\.addEventListener\("paste"/);
  assert.match(app, /barcodeDropZone\.addEventListener\("drop"/);
  // PDF: limite nomeado, sem fingir leitura.
  assert.match(app, /PDF ainda não é lido aqui/);
  // Colar manual, Limpar, Copiar e recolhimento intactos.
  assert.match(app, /barcodeInput\.addEventListener\("paste"/);
  assert.match(app, /navigator\.clipboard\.readText\(\)/);
  assert.match(app, /Copiado ✓[\s\S]*barcodeDialog\.close\(\)/);
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(sw, /levfin-v51-20261221-codigo-barras-imagem/);
});
