import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const LevantamentoCore = require("../core/levantamento-app.js");
const PagesHost = require("../host/pages/pages-adapters.js");
const FinanceCore = require("../core/finance-core.js");

function fakeWebStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    _map: map
  };
}

function fakeEnv(overrides = {}) {
  return {
    localStorage: fakeWebStorage(),
    sessionStorage: fakeWebStorage(),
    document: {
      getElementById: () => null,
      querySelector: () => null,
      documentElement: { dataset: {} },
      body: { classList: { toggle() {} } },
      readyState: "complete",
      addEventListener() {}
    },
    navigator: {},
    crypto: globalThis.crypto,
    btoa,
    atob,
    setTimeout,
    clearTimeout,
    addEventListener() {},
    matchMedia: () => ({ matches: false }),
    ...overrides
  };
}

test("núcleo expõe versão, contrato e fábrica; rejeita adaptadores incompletos", () => {
  assert.equal(LevantamentoCore.version, "1.1.0");
  assert.equal(LevantamentoCore.adapterContractVersion, 1);
  assert.equal(typeof LevantamentoCore.createApp, "function");
  assert.throws(
    () => LevantamentoCore.createApp({ financeCore: FinanceCore }),
    /Adaptadores do levantamento não informados/
  );
  assert.throws(
    () => LevantamentoCore.createApp({
      financeCore: FinanceCore,
      adapters: { storage: { init() {}, get() {}, set() {} } }
    }),
    /Adaptador storage do levantamento sem o método remove/
  );
});

test("adaptadores Pages expõem armazenamento, autenticação, origem e casca", () => {
  const adapters = PagesHost.createPagesAdapters({}, fakeEnv());
  assert.equal(adapters.storage.kind, "browser-indexeddb");
  assert.equal(adapters.auth.kind, "pages-master-operational");
  assert.equal(adapters.auth.adminLabel, "Master");
  assert.equal(adapters.dataSource.kind, "manual-ocr");
  assert.equal(adapters.shell.kind, "pages-pwa");
  assert.deepEqual(adapters.dataSource.capabilities, {
    manualEntry: true,
    ocrImport: true,
    externalParcels: false,
    externalBalance: false,
    externalForecast: false,
    manageCompanies: true
  });
  assert.equal(adapters.dataSource.getCompaniesSeed(), null);
  assert.equal(adapters.dataSource.getDraftSeed(), null);
});

test("sem login, a trava do Pages não concede uso nem administração", () => {
  const adapters = PagesHost.createPagesAdapters({}, fakeEnv());
  assert.equal(adapters.auth.role(), null);
  assert.equal(adapters.auth.can("use"), false);
  assert.equal(adapters.auth.can("admin"), false);
  assert.equal(adapters.auth.can("reopen"), false);
  assert.equal(adapters.auth.can("backup"), false);
});

test("armazenamento Pages migra do localStorage e lê/grava/remove sem IndexedDB", async () => {
  const env = fakeEnv({
    localStorage: fakeWebStorage({ levfin_history_v1: "[]" })
  });
  const storage = PagesHost.createStorageAdapter({}, env);
  await storage.init({
    keys: ["levfin_settings_v1", "levfin_history_v1", "levfin_autosave_draft_v2"],
    historyKey: "levfin_history_v1"
  });
  assert.equal(storage.get("levfin_history_v1"), "[]");
  await storage.set("levfin_settings_v1", "{}");
  assert.equal(storage.get("levfin_settings_v1"), "{}");
  assert.equal(env.localStorage.getItem("levfin_settings_v1"), "{}");
  await storage.remove("levfin_settings_v1");
  assert.equal(storage.get("levfin_settings_v1"), null);
});

test("núcleo não acessa diretamente navegador, senhas, tema ou service worker", () => {
  const coreApp = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  assert.doesNotMatch(coreApp, /\bindexedDB\b/);
  assert.doesNotMatch(coreApp, /\blocalStorage\b/);
  assert.doesNotMatch(coreApp, /\bsessionStorage\b/);
  assert.doesNotMatch(coreApp, /serviceWorker/);
  assert.doesNotMatch(coreApp, /AUTH_CREDENTIALS_KEY|AUTH_ATTEMPTS_KEY|PBKDF2|levfin_theme/);
  assert.match(coreApp, /auth\.can\("admin"\)/);
  assert.match(coreApp, /storage\.init\(/);
  assert.match(coreApp, /dataSource\.getCompaniesSeed\(\)/);
  assert.match(coreApp, /dataSource\.getDraftSeed\(\)/);
});

test("casca Pages monta o fragmento do núcleo e o service worker pré-cacheia a estrutura", () => {
  const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const fragment = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
  const bootstrap = readFileSync(new URL("../host/pages/pages-bootstrap.js", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");

  assert.match(index, /id="levantamentoRoot"/);
  assert.match(index, /core\/finance-core\.js\?v=20261215-remessa-retorno-situacao-amarela/);
  assert.match(index, /core\/levantamento-app\.js\?v=20261215-remessa-retorno-situacao-amarela/);
  assert.match(index, /host\/pages\/pages-adapters\.js\?v=20261212-layout-ocr/);
  assert.match(index, /host\/pages\/pages-bootstrap\.js\?v=20261215-remessa-retorno-situacao-amarela/);
  assert.match(bootstrap, /core\/levantamento\.html\?v=/);
  assert.match(bootstrap, /createPagesAdapters\(hooks, window\)/);

  for (const id of ["balanceInput", "paymentRows", "receiptRows", "historyList", "settingsContent", "pdfDialog", "addPaymentDateDialog"]) {
    assert.match(fragment, new RegExp(`id="${id}"`), `fragmento sem #${id}`);
  }
  assert.doesNotMatch(fragment, /hostPrintsSection/);
  assert.match(fragment, /id="hostAuthSettings"/);
  assert.doesNotMatch(index, /hostPrintsTemplate|Prints e Melhorias Visuais/);
  assert.match(index, /core\/ocr-print\.js\?v=20261215-remessa-retorno-situacao-amarela/);
  assert.match(index, /host\/pages\/theme-init\.js\?v=20261212-layout-ocr/);
  assert.match(index, /id="hostAuthSettingsTemplate"/);
  assert.match(index, /id="appLockOverlay"/);

  assert.match(sw, /levfin-v44-20261215-remessa-retorno-situacao-amarela/);
  for (const path of [
    "core/finance-core.js",
    "core/ocr-print.js",
    "core/levantamento-app.js",
    "core/levantamento.css",
    "core/levantamento.html",
    "host/pages/pages-adapters.js",
    "host/pages/pages-bootstrap.js",
    "host/pages/pages.css"
  ]) {
    const versao = ["core/finance-core.js","core/ocr-print.js","core/levantamento-app.js","core/levantamento.css","core/levantamento.html","host/pages/pages-bootstrap.js"].includes(path) ? "20261215-remessa-retorno-situacao-amarela" : "20261212-layout-ocr";
    assert.ok(sw.includes(`./${path}?v=${versao}`), `sw sem ${path}`);
  }
});

test("OCR aceita ocrLangPath do hospedeiro e mantém a base da página no Pages", () => {
  const coreApp = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
  assert.match(coreApp, /dataSource\.capabilities\.ocrLangPath/);
  assert.match(coreApp, /"\.\/"/);
  const readme = readFileSync(new URL("../core/README.md", import.meta.url), "utf8");
  assert.match(readme, /ocrLangPath/);
  assert.match(readme, /#notice/);
});
