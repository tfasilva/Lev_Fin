import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");

test("subtotais agrupados no fim do dia, sem quebrar entre lançamentos", () => {
  // Uma faixa de subtotais por dia, renderizada só na última linha
  // do dia — nada de subtotal entre lançamentos do mesmo dia.
  assert.ok(app.includes("dateSubtotalGroups"));
  assert.ok(app.includes("const subtotalRowHtml = isLastOfDate ?"));
  assert.ok(app.includes('class="payment-subtotal-method-item" data-subtotal-key='));
  assert.ok(!app.includes("isLastOfMethod"));
  // Atualização ao vivo do subtotal segue a mesma chave do grupo.
  assert.ok(app.includes('querySelectorAll(".payment-subtotal-method-item[data-subtotal-key]")'));
  assert.ok(app.includes("remType + manualTypeSuffix(payment)"));
  // Faixa única que quebra em telas estreitas sem desalinhar.
  assert.match(css, /\.payment-subtotal-method-content \{[^}]*flex-wrap: wrap;/s);
  assert.match(css, /\.payment-subtotal-method-item \{[^}]*white-space: nowrap;/s);
});

test("caixa do método alinhada entre Remessa, Pendente e manual", () => {
  // Espaço da data reservado/invisível: Pendente tem a mesma
  // largura da caixa Remessa; manual ocupa a coluna da data.
  assert.ok(css.includes('#paymentRows .remittance-cell input[type="date"].hidden { display: block; visibility: hidden; }'));
  assert.ok(css.includes("#paymentRows .remittance-cell:has(.manual-type-select)"));
  assert.match(css, /select\.manual-type-select \{ flex: 0 0 132px;/);
  // Linhas do mesmo dia com a mesma altura de controle.
  assert.match(css, /#paymentRows tr\[data-payment\] input,\s*#paymentRows tr\[data-payment\] select,[^}]*height: var\(--control-height\);/s);
});
