import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");

test("subtotal fecha cada grupo, sem quebrar entre lançamentos do mesmo grupo", () => {
  // Separação por situação + método/remessa restaurada (15/12/2026):
  // a linha de subtotal vem ao fim de cada grupo, não numa faixa
  // única no fim do dia; dentro do grupo as linhas são contínuas.
  assert.ok(app.includes("function paymentGroupKey(payment)"));
  assert.ok(app.includes("const subtotalRowHtml = isLastOfGroup ?"));
  assert.ok(!app.includes("dateSubtotalGroups"));
  assert.ok(!app.includes("const subtotalRowHtml = isLastOfDate ?"));
  // Atualização ao vivo do subtotal usa a mesma chave do grupo.
  assert.ok(app.includes('querySelectorAll(".payment-subtotal-method-item[data-subtotal-key]")'));
  assert.ok(app.includes("const key = paymentGroupKey(payment);"));
  // Linha de subtotal quebra em telas estreitas sem desalinhar.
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

test("área do saldo e filtros alinhados em grade, período em uma linha", () => {
  // Print de 23/12/2026: título quebrando com ⓘ flutuando, campo
  // em altura diferente, busca longe à direita.
  assert.match(css, /\.balance-box \{\s*display: grid;\s*grid-template-columns: minmax\(260px, 320px\) 184px minmax\(300px, 380px\);/s);
  assert.match(css, /\.balance-title-row label \{\s*flex: 0 1 auto;/s);
  assert.match(css, /\.balance-box > \.balance-input-wrap > input \{[^}]*min-height: 64px;/s);
  assert.match(css, /\.previous-balance-toggle \{\s*height: 100%;\s*min-height: 64px;/s);
  assert.match(css, /\.payment-filters \{\s*display: grid;\s*grid-template-columns: auto 190px 210px minmax\(220px, 420px\);/s);
  // Período tudo na mesma linha, como ele pediu depois.
  assert.match(css, /\.period-panel \{\s*display: flex;\s*align-items: center;\s*flex-wrap: wrap;/s);
  assert.match(css, /\.field-grid\.period-grid \{\s*display: flex;\s*align-items: center;\s*flex-wrap: wrap;/s);
  assert.match(css, /\.period-grid \.field \{\s*display: flex;\s*align-items: center;/s);
  assert.match(css, /\.period-grid \.field label \{\s*text-align: left;\s*white-space: nowrap;/s);
});

test("busca do histórico na linha do título, alinhada à direita", () => {
  const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  assert.ok(html.includes('class="panel-heading history-heading"'));
  assert.match(css, /\.history-heading \{\s*display: flex;\s*align-items: center;\s*justify-content: space-between;/s);
  assert.match(css, /#historySearchInput \{\s*flex: 0 1 420px;[^}]*margin: 0 0 0 auto;/s);
});

test("Fornecedor | Histórico ganha largura sem mexer nas demais colunas", () => {
  // Print de 23/12/2026: borda lateral grande e texto cortando.
  // Só a área da tabela avança sobre o respiro do painel e as
  // caixas perdem respiro interno; descrição absorve o ganho.
  assert.match(css, /@media \(min-width: 1101px\) \{\s*\.table-wrap:has\(#paymentRows\),\s*\.table-wrap:has\(#receiptRows\) \{\s*width: calc\(100% \+ 40px\);\s*margin-inline: -20px;/s);
  assert.match(css, /#paymentRows tr\[data-payment\] > td\.description-cell,\s*#receiptRows tr\[data-receipt\] > td\.description-cell \{\s*padding-inline: 0;/s);
  assert.match(css, /#paymentRows \.detail-fields,\s*#receiptRows \.detail-fields \{\s*gap: 3px;/s);
  assert.match(css, /#paymentRows td\.description-cell input,\s*#receiptRows td\.description-cell input \{\s*padding-inline: 6px;/s);
  // Demais colunas intactas nas larguras definidas.
  assert.match(css, /\.payment-col-date \{ width: 132px; \}/);
  assert.match(css, /\.payment-col-amount \{ width: 122px; \}/);
  assert.match(css, /\.payment-col-description \{ width: auto; \}/);
  assert.match(css, /\.payment-col-status \{ width: 146px; \}/);
  assert.match(css, /\.payment-col-remittance \{ width: 312px; \}/);
  assert.match(css, /\.payment-col-actions \{ width: 84px; \}/);
});
