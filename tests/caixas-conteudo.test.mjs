import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");
test("saldo e tique dimensionados ao conteúdo, mesma altura", () => {
  assert.match(css, /\.balance-box \{[^}]*grid-template-columns: max-content 176px max-content;/s);
  assert.match(css, /\.previous-balance-toggle \{[^}]*height: 44px;[^}]*width: max-content;/s);
  assert.ok(!css.includes("minmax(360px, 470px)"));
  assert.ok(!css.includes("min-height: 64px"));
});
test("vazio, cards e histórico sem sobra desproporcional", () => {
  assert.match(css, /\.table-empty \{\s*padding: 14px 16px;/s);
  assert.match(css, /\.totals-grid--single \{[^}]*minmax\(220px, 320px\)/s);
  assert.match(css, /\.history-actions \{[^}]*align-self: center;/s);
  assert.match(css, /\.totals-warning \{[^}]*line-height: 1\.4;/s);
});
