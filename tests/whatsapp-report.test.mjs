import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");

test("mensagem do WhatsApp refinada: dois saldos, pendências e vencimentos do dia", () => {
  assert.match(app, /Saldo após pagamentos em aberto:/);
  assert.match(app, /Saldo projetado com recebimentos:/);
  assert.match(app, /Pendências:/);
  assert.match(app, /Saldo insuficiente em/);
  assert.match(app, /Vencimentos de/);
  assert.match(app, /Outras datas:/);
  assert.match(app, /function companyDayData\(company\)/);
});

test("cartão em imagem compartilhável sem servidor", () => {
  assert.match(app, /buildCompanyCardBlob/);
  assert.match(app, /navigator\.canShare/);
  assert.match(app, /navigator\.share\(\{ files:/);
  assert.match(app, /image\/png/);
  assert.match(html, /id="shareCompanyCardButton"/);
  assert.match(html, /id="companyCardPreview"/);
});
