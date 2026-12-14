import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");

test("PDF: margem segura A4 e cards sem órfão, centralizados", () => {
  assert.match(app, /@page \{ size: A4; margin: 12mm 12mm 16mm 12mm; \}/);
  assert.match(css, /@page \{ size: A4; margin: 12mm 12mm 16mm 12mm; \}/);
  assert.match(app, /\.pdf-kpi-row \{ display: flex; flex-wrap: wrap;/);
  assert.match(app, /\.pdf-kpi-card \{ flex: 1 1 150px;[^}]*text-align: center;/);
});

test("PDF: projetado/recebimentos só com recebimentos e empresa vazia compacta", () => {
  assert.match(app, /hasReceipts \? `<div class="pdf-kpi-card tone-receipt-pdf">/);
  assert.match(app, /hasReceipts \? `<div class="pdf-kpi-card tone-final[^`]*Saldo projetado com recebimentos/);
  assert.match(app, /pdf-company-section pdf-company-compact/);
  assert.match(app, /Sem lançamentos no período\./);
});

test("PDF: subtotais por situação, manual - Por Pix/Boleto e observação do saldo", () => {
  assert.match(app, /footer\(byKind\("paid"\), "✅ Pago"\)/);
  assert.match(app, /footer\(byKind\("authorized"\), "✳️ Autorizado"\)/);
  assert.match(app, /footer\(byKind\("open"\), "✴️ A Autorizar"\)/);
  assert.match(app, /methodConfig\.label\}\$\{manualTypeSuffix\(payment\)\}/);
  assert.match(app, /💰 Observação do saldo/);
  assert.match(app, /stampCompanyCopyTime\(state\.draft\.companies\[index\], stampWhen\)/);
});

test("temas claro/escuro: tokens reforçados e foco visível", () => {
  assert.match(css, /--muted: #40564b;/);
  assert.match(css, /--line: #9db8a9;/);
  assert.match(css, /--focus-ring: #0b5a3c;/);
  assert.match(css, /\[data-theme="dark"\][\s\S]*--muted: #a9bcb1;/);
  assert.match(css, /--focus-ring: #8fe3b8;/);
  assert.match(css, /var\(--tone, var\(--ink-secondary\)\) 16%, var\(--paper\)/);
});

test("PDF: linhas/bordas um pouco mais escuras, consistentes no Ctrl+P", () => {
  assert.match(app, /\.pdf-table th, \.pdf-table td \{ border-bottom: 1px solid #b8cabd;/);
  assert.match(app, /\.pdf-date-group \{[^}]*border: 1px solid #aec4b7;/);
  assert.match(app, /\.pdf-kpi-card \{[^}]*border: 1px solid #a9bfb3;/);
  assert.doesNotMatch(app, /border[^;]*#e6ece8|border[^;]*#dfe9e3/);
  assert.match(css, /\.pdf-print-area th, \.pdf-print-area td \{\s*border: 1px solid #9fb4a8;/);
  assert.match(css, /\.pdf-observation \{[^}]*border: 1px solid #aec4b7;/);
});

test("PDF e Excel: Fornecedor e Histórico em colunas próprias", () => {
  assert.match(app, /<th class="pdf-col-supplier">Fornecedor<\/th><th class="pdf-col-history">Histórico<\/th>/);
  assert.doesNotMatch(app, /<th>Fornecedor \| Histórico<\/th>/);
  assert.match(app, /\.pdf-col-supplier \{ width: 27%;/);
  assert.match(app, /pdf-subtotal-row"><td colspan="4">/);
  assert.match(app, /"Situação", "Fornecedor", "Histórico", "Método"/);
  assert.match(app, /"Cliente \/ Origem", "Histórico", "Confirmado"/);
});

test("PDF: logo oficial enquadrada e identificação da empresa cadastrada", () => {
  assert.match(app, /querySelector\("\.brand-logo img, \.app-lock-logo img"\)/);
  assert.match(app, /pdf-logo-plate"><img src=/);
  assert.match(app, /\.pdf-logo-plate \{[^}]*aspect-ratio: 493 \/ 402;/);
  assert.match(app, /\.pdf-logo-plate img \{[^}]*object-fit: contain;/);
  assert.match(css, /\.pdf-logo-plate \{[^}]*aspect-ratio: 493 \/ 402;/);
  assert.match(app, /const companyNumber = \(selectedIndexes\[index\] \?\? index\) \+ 1;/);
  assert.match(app, /pdf-company-bank">\$\{escapeHTML\(companyBank\)\}/);
  assert.match(app, /const companyBank = getCompanyBankName\(company\);/);
});
