import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const appSource =
  await readFile(new URL("core/levantamento-app.js", root), "utf8") +
  await readFile(new URL("host/pages/pages-adapters.js", root), "utf8");
const indexSource =
  await readFile(new URL("index.html", root), "utf8") +
  await readFile(new URL("core/levantamento.html", root), "utf8");
const readmeSource = await readFile(new URL("README.md", root), "utf8");
const swSource = await readFile(new URL("sw.js", root), "utf8");
const coreSource = await readFile(new URL("core/finance-core.js", root), "utf8");

function extractFunction(source, name) {
  const pattern = new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`);
  const match = pattern.exec(source);
  assert.ok(match, `função ${name} não encontrada`);
  const start = match.index;
  const bodyStart = source.indexOf("{", start);
  let depth = 0;
  let quote = null;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;

  for (let i = bodyStart; i < source.length; i += 1) {
    const char = source[i];
    const next = source[i + 1] || "";
    if (lineComment) {
      if (char === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") {
        blockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "/" && next === "/") {
      lineComment = true;
      i += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      blockComment = true;
      i += 1;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      continue;
    }
    if (char === "{") depth += 1;
    if (char === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`função ${name} sem fechamento`);
}

const storage = new Map();
const localStorage = {
  getItem: (key) => storage.has(key) ? storage.get(key) : null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key)
};

const functionNames = [
  "defaultConfig",
  "normalizeConfig",
  "bytesToBase64",
  "base64ToBytes",
  "constantTimeEqualBytes",
  "requireWebCrypto",
  "randomBytes",
  "derivePasswordVerifier",
  "createPasswordRecord",
  "isValidPasswordRecord",
  "verifyPasswordRecord",
  "validateNewPasswordPair",
  "readAuthAttempts",
  "writeAuthAttempts",
  "clearAuthAttempts",
  "authLockRemainingMs",
  "registerFailedAuthAttempt",
  "isPlainObject",
  "isValidISODate",
  "isValidTime",
  "sanitizeImportedText",
  "sanitizeImportedId",
  "sanitizeImportedToken",
  "sanitizeImportedAmount",
  "normalizeExternalOrigin",
  "normalizeImportedPayment",
  "normalizeImportedReceipt",
  "normalizeImportedCompany",
  "sanitizeFrozenTotals",
  "normalizeImportedReport",
  "normalizeBackupData",
  "csvSafeCell"
];

const context = vm.createContext({
  console,
  TextEncoder,
  TextDecoder,
  btoa,
  atob,
  localStorage,
  crypto: globalThis.crypto
});
context.window = context;
vm.runInContext(coreSource + "\nglobalThis.Core = globalThis.LevFinCore;", context);
vm.runInContext(`
  const AUTH_CREDENTIALS_KEY = "levfin_auth_v1";
  const AUTH_ATTEMPTS_KEY = "levfin_auth_attempts_v1";
  const AUTH_PBKDF2_ITERATIONS = 210000;
  const AUTH_MIN_PASSWORD_LENGTH = 8;
  const AUTH_MAX_PASSWORD_LENGTH = 256;
  const env = { crypto: globalThis.crypto, localStorage, btoa, atob };
  ${functionNames.map((name) => extractFunction(appSource, name)).join("\n")}
  globalThis.__levfin = { ${functionNames.join(", ")} };
`, context);
const levfin = context.__levfin;

function validReport(overrides = {}) {
  return {
    id: 123,
    startDate: "2026-12-01",
    endDate: "2026-12-12",
    referenceTime: "09:30",
    savedAt: "2026-12-12T12:00:00.000Z",
    companies: [{
      name: "Empresa",
      bankName: "Banco",
      balance: 1000,
      startDate: "2026-12-01",
      endDate: "2026-12-12",
      referenceTime: "09:30",
      payments: [{
        dueDate: "2026-12-12",
        amount: 100,
        description: "Fornecedor",
        status: "pending",
        remittanceType: "pix",
        remittanceDate: "2026-12-12"
      }],
      receipts: [{ date: "2026-12-12", amount: 200, description: "Cliente" }]
    }],
    ...overrides
  };
}

test("PBKDF2 cria verificador com salt e aceita somente a senha correta", async () => {
  const first = await levfin.createPasswordRecord("senha-de-teste-123");
  const second = await levfin.createPasswordRecord("senha-de-teste-123");
  assert.equal(first.algorithm, "PBKDF2-HMAC-SHA256");
  assert.equal(first.iterations, 210000);
  assert.notEqual(first.salt, second.salt);
  assert.notEqual(first.verifier, second.verifier);
  assert.equal(await levfin.verifyPasswordRecord("senha-de-teste-123", first), true);
  assert.equal(await levfin.verifyPasswordRecord("senha-errada-123", first), false);
  assert.equal(levfin.isValidPasswordRecord({ ...first, iterations: 1 }), false);
});

test("validação exige senhas longas o bastante e diferentes", () => {
  assert.match(levfin.validateNewPasswordPair("curta", "outra-senha"), /pelo menos 8/);
  assert.match(levfin.validateNewPasswordPair("mesma-senha", "mesma-senha"), /diferentes/);
  assert.equal(levfin.validateNewPasswordPair("master-senha", "operacional-senha"), "");
});

test("tentativas incorretas geram espera progressiva após cinco falhas", () => {
  storage.clear();
  const now = 1_700_000_000_000;
  for (let i = 0; i < 4; i += 1) levfin.registerFailedAuthAttempt(now);
  assert.equal(levfin.authLockRemainingMs(now), 0);
  const fifth = levfin.registerFailedAuthAttempt(now);
  assert.equal(fifth.lockedUntil - now, 30_000);
  const sixth = levfin.registerFailedAuthAttempt(now + 30_000);
  assert.equal(sixth.lockedUntil - (now + 30_000), 60_000);
  levfin.clearAuthAttempts();
  assert.equal(levfin.authLockRemainingMs(now), 0);
});

test("backup válido é normalizado sem perder campos conhecidos", () => {
  const normalized = levfin.normalizeBackupData({
    reports: [validReport()],
    companies: [{ name: "Empresa", bankName: "Banco" }],
    config: levfin.defaultConfig()
  });
  assert.equal(normalized.reports.length, 1);
  assert.equal(normalized.reports[0].id, 123);
  assert.equal(normalized.reports[0].companies[0].payments[0].description, "Fornecedor");
  assert.equal(normalized.rejectedReports, 0);
});

test("backup rejeita ID malicioso e descarta itens inválidos contando o descarte", () => {
  const malicious = validReport({ id: '1"><script>alert(1)</script>' });
  const mixed = validReport({ id: 456 });
  mixed.companies[0].payments.push({
    dueDate: "2026-02-31",
    amount: "não-numero",
    description: "inválido",
    status: "pending"
  });
  mixed.companies[0].receipts.push({ date: "12/12/2026", amount: 10, description: "inválido" });

  const normalized = levfin.normalizeBackupData({ reports: [malicious, mixed, mixed] });
  assert.equal(normalized.reports.length, 1);
  assert.equal(normalized.reports[0].id, 456);
  assert.equal(normalized.rejectedReports, 1);
  assert.equal(normalized.rejectedPayments, 2);
  assert.equal(normalized.rejectedReceipts, 2);
  assert.equal(normalized.duplicateReports, 1);
  assert.equal(JSON.stringify(normalized).includes("<script>"), false);
});

test("CSV neutraliza fórmulas mesmo após espaços e tabulações", () => {
  assert.equal(levfin.csvSafeCell("=2+2"), "'=2+2");
  assert.equal(levfin.csvSafeCell("  +2+2"), "'  +2+2");
  assert.equal(levfin.csvSafeCell("\t-2+2"), "'\t-2+2");
  assert.equal(levfin.csvSafeCell("@SUM(A1:A2)"), "'@SUM(A1:A2)");
  assert.equal(levfin.csvSafeCell("Fornecedor"), "Fornecedor");
});

test("contratos estáticos de CSP, SRI, cache e modelo estático", () => {
  assert.match(indexSource, /Content-Security-Policy/);
  assert.match(indexSource, /core\/levantamento-app\.js\?v=20261215-remessa-retorno-situacao-amarela/);
  assert.match(indexSource, /core\/levantamento\.css\?v=20261215-remessa-retorno-situacao-amarela/);
  assert.match(indexSource, /host\/pages\/pages-adapters\.js\?v=20261212-layout-ocr/);
  assert.match(appSource, /script\.integrity = "sha256-/);
  assert.match(appSource, /script\.crossOrigin = "anonymous"/);
  assert.match(swSource, /levfin-v44-20261215-remessa-retorno-situacao-amarela/);
  assert.match(swSource, /networkFirst/);
  assert.match(readmeSource, /site estático/);
  assert.match(readmeSource, /localStorage/);
  assert.match(readmeSource, /sem sincronização|Não há servidor/);
  assert.doesNotMatch(appSource + indexSource, /api\.php|schema\.sql|deploy-xampp/);
  assert.doesNotMatch(appSource, /auth_master_token_secure|MASTER_SIGNATURE|OPERATIONAL_SIGNATURE/);
});
