import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");
const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");
const indexHtml = readFileSync(new URL("../index.html", import.meta.url), "utf8");

const kind = (payment) =>
  payment.status === "paid" ? "paid" : payment.status === "authorized" ? "authorized" : "open";
const clone = (value) => JSON.parse(JSON.stringify(value));

function previousReport() {
  return {
    id: 1, rootId: 1, version: 1,
    startDate: "2026-12-21", endDate: "2026-12-25", weekKey: "2026-12-21",
    referenceTime: "08:00", savedAt: "2026-12-21T14:00:00.000Z",
    companies: [{
      name: "Empresa A", bankName: "Banco Exemplo",
      balanceCents: 100000, balance: 1000,
      balanceUpdatedAtISO: "2026-12-21T11:00:00.000Z",
      startDate: "2026-12-21", endDate: "2026-12-25", periodManual: false,
      payments: [
        { dueDate: "2026-12-22", amountCents: 30000, status: "open", remittanceType: "pending", description: "Fornecedor Um | Item" }
      ],
      receipts: []
    }]
  };
}

function currentReport() {
  return {
    id: 2, rootId: 2, version: 1,
    startDate: "2026-12-28", endDate: "2027-01-01", weekKey: "2026-12-28",
    referenceTime: "08:00", savedAt: "2026-12-28T14:00:00.000Z",
    companies: [{
      name: "Empresa A", bankName: "Banco Exemplo",
      balanceCents: 0, balance: 0, usePreviousBalance: false,
      previousBalanceCents: 70000, previousBalanceFromWeekKey: "2026-12-21",
      startDate: "2026-12-28", endDate: "2027-01-01", periodManual: false,
      payments: [
        { dueDate: "2026-12-29", amountCents: 20000, status: "open", remittanceType: "pending", description: "Fornecedor Dois | Item" }
      ],
      receipts: [
        { date: "2026-12-30", amountCents: 5000, confirmed: false, description: "Cliente Um | Item" }
      ]
    }]
  };
}

test("caixa nasce desticada, valor anterior visível sem entrar nos totais", () => {
  const { report, decisions } = Core.applySeparateWeekBalance(
    currentReport(), previousReport(), kind);
  const company = report.companies[0];
  assert.equal(decisions[0].applied, false);
  assert.equal(decisions[0].availableCents, 70000);
  assert.equal(company.usePreviousBalance, false);
  assert.equal(company.balanceCents, 0);
  assert.equal(Core.previousBalanceCandidate(company).cents, 70000);
  const summary = Core.companySummary(company, kind,
    { startDate: report.startDate, endDate: report.endDate });
  assert.equal(summary.afterOpenCents, -20000);
  assert.equal(summary.projectedCents, -15000);
  assert.match(html, /id="usePreviousBalanceInput" type="checkbox"/);
  assert.match(html, /Utilizar saldo anterior/);
  assert.match(html, /id="previousBalanceValue"/);
  assert.match(app, /\? "Não utilizado"/);
  assert.doesNotMatch(html, /Não utilizado — digite o saldo real do banco/);
});

test("ticar pré-seleciona, desticar sem ajuste remove e recalcula", () => {
  const company = currentReport().companies[0];
  Core.setUsePreviousBalance(company, true);
  assert.equal(company.balanceCents, 70000);
  assert.equal(Core.usesPreviousBalance(company), true);
  Core.setUsePreviousBalance(company, false);
  assert.equal(company.balanceCents, 0);
  assert.equal(company.previousBalanceCents, 70000);
  assert.equal(Core.usesPreviousBalance(company), false);
});

test("desticado, saldo real digitado não é sobrescrito ao preparar, salvar e recarregar", () => {
  const report = currentReport();
  const company = report.companies[0];
  Core.markBalanceUpdated(company, 65000, "2026-12-28T12:00:00.000Z");
  const prepared = Core.applySeparateWeekBalance(report, previousReport(), kind);
  assert.equal(prepared.report.companies[0].balanceCents, 65000);
  assert.equal(prepared.report.companies[0].previousBalanceCents, 70000);
  const reloaded = clone(prepared.report);
  Core.normalizePreviousBalanceChoice(reloaded.companies[0]);
  assert.equal(reloaded.companies[0].balanceCents, 65000);
  assert.equal(reloaded.companies[0].usePreviousBalance, false);
});

test("editar depois do tique não destica nem volta; desticar mantém o real", () => {
  const company = currentReport().companies[0];
  Core.setUsePreviousBalance(company, true);
  Core.markBalanceUpdated(company, 65000, "2026-12-28T12:00:00.000Z",
    { preservePreviousChoice: true });
  assert.equal(Core.usesPreviousBalance(company), true);
  assert.equal(Core.previousBalanceWasAdjusted(company), true);
  const prepared = Core.preparePreviousBalance(
    company, previousReport(), kind, 1);
  assert.equal(prepared.reason, "previous-balance-adjusted-kept");
  assert.equal(company.balanceCents, 65000);
  Core.setUsePreviousBalance(company, false);
  assert.equal(company.balanceCents, 65000);
  assert.equal(Core.usesPreviousBalance(company), false);
});

test("ticar sobre saldo real e desticar sem ajuste devolve o saldo real", () => {
  const company = currentReport().companies[0];
  Core.markBalanceUpdated(company, 65000, "2026-12-28T12:00:00.000Z");
  company.balanceUpdatedAt = "28/12/2026 às 09:00";
  Core.setUsePreviousBalance(company, true);
  assert.equal(company.balanceCents, 70000);
  Core.setUsePreviousBalance(company, false);
  assert.equal(company.balanceCents, 65000);
  assert.equal(company.balanceUpdatedAtISO, "2026-12-28T12:00:00.000Z");
  assert.equal(company.balanceUpdatedAt, "28/12/2026 às 09:00");
});

test("pré-aplicação automática antiga sem tique deixa de entrar", () => {
  const legacy = {
    name: "Empresa A", balanceCents: 70000, balance: 700,
    balancePreAppliedFromWeekKey: "2026-12-21",
    balancePreAppliedCents: 70000, payments: [], receipts: []
  };
  Core.normalizePreviousBalanceChoice(legacy);
  assert.equal(legacy.balanceCents, 0);
  assert.equal(legacy.previousBalanceCents, 70000);
  assert.equal(Core.usesPreviousBalance(legacy), false);
  const editedLegacy = { ...legacy, balanceCents: 65000, balance: 650,
    balancePreAppliedFromWeekKey: "2026-12-21", balancePreAppliedCents: 70000 };
  Core.normalizePreviousBalanceChoice(editedLegacy);
  assert.equal(editedLegacy.balanceCents, 65000);
  assert.equal(editedLegacy.previousBalanceCents, 70000);
});

test("WhatsApp usa os mesmos números desticado e ticado", () => {
  const report = currentReport();
  const data = (company) => {
    const summary = Core.companySummary(company, kind,
      { startDate: report.startDate, endDate: report.endDate });
    return Core.whatsappCompanyReportLines({
      index: 0, name: "Empresa A", bank: "Banco Exemplo",
      balancePreApplied: Core.isPreAppliedBalance(company),
      balanceOriginLabel: Core.balanceOriginLabel(company),
      previousBalanceNotUsedLabel: Core.isPreAppliedBalance(company)
        ? "" : Core.PREVIOUS_BALANCE_NOT_USED_LABEL,
      balanceCents: summary.balanceCents,
      finalCents: summary.afterOpenCents,
      projectedCents: summary.projectedCents,
      receiptsCents: summary.receiptsCents,
      hasReceipts: true,
      totalGeneralCents: summary.payableCents,
      totalAuthorizedCents: summary.authorizedCents,
      totalPendingCents: summary.pendingCents,
      totalPaidCents: summary.paidCents,
      days: []
    }).join("\n");
  };
  assert.match(data(report.companies[0]), /Saldo Atual: \*R\$ 0,00\*/);
  assert.doesNotMatch(data(report.companies[0]), /Saldo anterior não utilizado/);
  Core.setUsePreviousBalance(report.companies[0], true);
  assert.match(data(report.companies[0]), /Saldo Inicial: \*R\$ 700,00\*/);
  assert.match(data(report.companies[0]), /Saldo anterior utilizado/);
  assert.doesNotMatch(app, /previousBalanceNotUsedLabel/);
  assert.doesNotMatch(app, /previousBalanceChoiceLabel/);
  assert.doesNotMatch(app, /Anterior não utilizado/);
});

test("botão: novo Salvar, salvo Salvo, alterado Atualizar, desfazer volta Salvo", () => {
  const saved = currentReport();
  const draft = clone(saved);
  assert.equal(Core.saveButtonState(draft, [saved], kind).state, "saved");

  const fresh = clone(saved);
  fresh.id = null; fresh.rootId = null;
  assert.equal(Core.saveButtonState(fresh, [], kind).state, "save");
  const empty = clone(fresh);
  empty.companies[0].payments = [];
  empty.companies[0].receipts = [];
  empty.companies[0].previousBalanceCents = undefined;
  delete empty.companies[0].previousBalanceCents;
  delete empty.companies[0].previousBalanceFromWeekKey;
  assert.equal(Core.saveButtonState(empty, [], kind).state, "save");

  const mutations = [
    (d) => { d.companies[0].payments[0].amountCents = 21000; },
    (d) => { d.companies[0].receipts[0].amountCents = 6000; },
    (d) => { Core.markBalanceUpdated(d.companies[0], 65000, "2026-12-28T12:00:00.000Z"); },
    (d) => { Core.setUsePreviousBalance(d.companies[0], true); },
    (d) => { d.companies[0].periodManual = true; d.companies[0].startDate = "2026-12-29"; d.startDate = "2026-12-29"; },
    (d) => { d.companies[0].payments[0].status = "authorized"; },
    (d) => { d.companies[0].payments[0].remittanceType = "standard"; d.companies[0].payments[0].remittanceDate = "2026-12-29"; }
  ];
  mutations.forEach((mutate) => {
    const changed = clone(saved);
    mutate(changed);
    assert.equal(Core.saveButtonState(changed, [saved], kind).state, "update");
    assert.equal(Core.saveButtonState(clone(saved), [saved], kind).state, "saved");
  });
});

test("botão recarregado pelo autosave compara com histórico, não com rascunho", () => {
  const saved = currentReport();
  const autosavedExact = clone(saved);
  autosavedExact.id = null;
  autosavedExact.rootId = null;
  assert.equal(Core.saveButtonState(autosavedExact, [saved], kind).state, "saved");
  const autosavedChanged = clone(autosavedExact);
  autosavedChanged.companies[0].payments[0].description = "Fornecedor Alterado | Item";
  assert.equal(Core.saveButtonState(autosavedChanged, [saved], kind).state, "update");
  assert.match(app, /Core\.saveButtonState\(\s*state\.draft, readHistoryReports\(\), reportStatusKind\)/);
  assert.match(app, /function scheduleAutoSave\(\) \{\s*clearTimeout\(state\.autoSaveTimer\);\s*const buttonState = refreshSaveButton\(\);/);
});

test("botão: período automático de abertura não suja; manual suja", () => {
  const saved = currentReport();
  const opened = clone(saved);
  opened.startDate = "2026-12-30";
  opened.companies[0].startDate = "2026-12-30";
  opened.companies[0].periodManual = false;
  assert.equal(Core.saveButtonState(opened, [saved], kind).state, "saved");
  opened.companies[0].periodManual = true;
  assert.equal(Core.saveButtonState(opened, [saved], kind).state, "update");
});

test("botão visual: três estados, ícones, cores, tamanho fixo e desabilitado", () => {
  assert.match(html, /id="saveReportButton"[^>]*data-save-state="save"/);
  assert.match(app, /saved: \{ icon: "✓", label: "Salvo"/);
  assert.match(app, /save: \{ icon: "💾", label: "Salvar"/);
  assert.match(app, /update: \{ icon: "↻", label: "Atualizar"/);
  assert.match(app, /button\.disabled = result\.state === "saved" \|\| state\.savingReport/);
  assert.match(css, /\.button\.save-state-button \{[^}]*width: 132px;[^}]*min-width: min\(132px, 100%\);[^}]*max-width: 100%;[^}]*flex: 0 1 132px;/s);
  assert.match(css, /\.button\.save-state-button\.is-saved/);
  assert.match(css, /\.button\.save-state-button\.is-save/);
  assert.match(css, /\.button\.save-state-button\.is-update/);
  assert.match(css, /--update-bg: #8a5a00;/);
  assert.match(css, /--update-bg: #d99a2b;/);
  assert.match(css, /cursor: not-allowed;/);
});

test("layout: caixa do saldo anterior dimensionada, sem espremer nem sobrepor filtros", () => {
  /* Causa do print de 23/12: a caixa era item flexível sem largura
     mínima ao lado dos filtros e o texto quebrava palavra por
     palavra, alta e sobrepondo a linha. */
  assert.match(css, /\.balance-box \{[^}]*flex-wrap: wrap;[^}]*flex: 1 1 720px;[^}]*min-width: min\(720px, 100%\);/s);
  assert.match(css, /\.balance-input-wrap \{[^}]*flex-wrap: wrap;[^}]*flex: 1 1 492px;[^}]*min-width: min\(492px, 100%\);/s);
  assert.match(css, /\.payment-filters \{[^}]*flex-wrap: wrap;/s);
  assert.match(css, /\.previous-balance-toggle \{[^}]*display: flex;[^}]*flex: 1 1 300px;[^}]*min-width: min\(300px, 100%\);[^}]*max-width: 380px;/s);
  assert.match(css, /\.previous-balance-toggle-text \{[^}]*flex: 1 1 auto;[^}]*min-width: 0;/s);
  assert.match(css, /word-break: normal;/);
  /* Tela estreita: caixa desce alinhada em largura inteira. */
  assert.match(css, /@media \(max-width: 600px\) \{[^}]*\.previous-balance-toggle \{[^}]*width: 100%;[^}]*flex: 1 1 100%;[^}]*min-width: 0;[^}]*max-width: none;/s);
  assert.match(css, /@media \(max-width: 600px\) \{[\s\S]*?\.balance-box \{ flex-wrap: wrap; min-width: 0; \}/);
  /* Regra intacta: nasce desticada no HTML. */
  assert.match(html, /<input id="usePreviousBalanceInput" type="checkbox">/);
  assert.doesNotMatch(html, /id="usePreviousBalanceInput"[^>]*checked/);
});

test("ⓘ: explicação adicional no fim do título, tela só com o essencial", () => {
  /* Saldo bancário: texto longo sai da linha e vai para o ⓘ. */
  assert.doesNotMatch(html, /class="balance-help"/);
  assert.match(html, /id="balanceInputLabel"[^<]*<\/label>\s*<button class="info-help-button"[^>]*aria-controls="balanceInfoPopover"/);
  assert.match(html, /id="balanceInfoPopover"[\s\S]*?pagamentos já pagos até esta atualização não são subtraídos de novo/);
  assert.match(html, /id="balanceInfoPopover"[\s\S]*?atualize aqui o saldo real que está no banco/);
  /* Saldo anterior: título + ⓘ, valor/semana e estado curto. */
  assert.match(html, /Utilizar saldo anterior[\s\S]*?aria-controls="previousBalanceInfoPopover"/);
  /* Dentro do ⓘ dessa caixa vai só a semana do saldo anterior. */
  assert.match(html, /id="previousBalanceInfoPopover"[^>]*><span id="previousBalanceWeekInfo">Semana anterior<\/span><\/div>/);
  assert.match(app, /Semana de \$\{shortBR\(candidate\.fromWeekKey\)\} a \$\{shortBR\(Core\.addDaysISO\(candidate\.fromWeekKey, 4\)\)\}/);
  /* Formato dele em uma linha: Utilizar saldo anterior | R$ valor. */
  assert.match(html, /<span>Utilizar saldo anterior \|<\/span> <strong id="previousBalanceValue">/);
  assert.match(html, /<small id="previousBalanceState">Não utilizado<\/small>/);
  /* ⓘ fora do label da caixa: clicar nele não tica/destica. */
  const mainLabel = html.slice(html.indexOf('class="previous-balance-main"'), html.indexOf('aria-controls="previousBalanceInfoPopover"'));
  assert.ok(mainLabel.indexOf("</label>") > -1 && mainLabel.indexOf("</label>") < mainLabel.indexOf("data-info-help-button"));
  /* Balão independente: por cima do conteúdo, sem empurrar layout. */
  assert.match(css, /\.info-help-popover \{[^}]*position: fixed;[^}]*z-index: 1200;/s);
  assert.match(app, /document\.addEventListener\("mouseover"/);
  assert.match(app, /document\.addEventListener\("mouseout"/);
  assert.match(app, /positionInfoBalloon/);
  assert.match(css, /\.info-help-button \{[^}]*border: 1\.5px solid var\(--blue\);[^}]*background: var\(--blue-pale\);[^}]*color: var\(--blue-badge-text\);/s);
  assert.match(app, /closest\("\[data-info-help-button\]"\)/);
  assert.match(app, /aria-expanded/);
});

test("ⓘ em todo o levantamento: explicação adicional fora da tela", () => {
  /* Nenhuma descrição explicativa ocupando a tela. */
  assert.doesNotMatch(html, /class="panel-description"/);
  assert.doesNotMatch(html, /class="settings-section-description"/);
  assert.doesNotMatch(indexHtml, /class="settings-section-description"/);
  assert.doesNotMatch(html, /class="subtitle"/);
  /* Cada título com seu ⓘ no fim e painel próprio. */
  for (const id of ["pageInfoPopover","periodInfoPopover","companiesInfoPopover",
    "receiptsInfoPopover","historyInfoPopover","settingsCompaniesInfoPopover",
    "statusConfigInfoPopover","methodsConfigInfoPopover","backupInfoPopover",
    "pdfInfoPopover","newPaymentInfoPopover","barcodeInfoPopover",
    "balanceInfoPopover","previousBalanceInfoPopover"]) {
    assert.match(html, new RegExp(`aria-controls="${id}"`), id);
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  assert.match(indexHtml, /aria-controls="passwordsInfoPopover"/);
  assert.match(indexHtml, /id="passwordsInfoPopover"/);
  /* Remessa/retorno no mesmo padrão ⓘ. */
  assert.match(html, /class="info-help-button" id="returnHelpButton"[^>]*>i<\/button>/);
  /* Alerta e instrução de ação continuam visíveis. */
  assert.match(html, /class="backup-warning"/);
  assert.match(html, /class="import-warning"/);
  assert.match(html, /Copie o print, clique na caixa abaixo e use Ctrl\+V/);
  assert.match(html, /Cole o código ou envie a imagem do boleto\./);
});

test("botão volta para Salvo: partes do detalhe no rascunho não são diferença fantasma", () => {
  /* Causa do relato de 23/12 às 12:25: renderizar a linha adiciona
     supplier/history ao item do rascunho, mas o histórico gravado
     tinha só a description montada (e manualType vazio descartado).
     Mesmo conteúdo acusava Atualizar para sempre. */
  const saved = currentReport();
  const draft = clone(saved);
  draft.companies[0].payments[0].supplier = "Fornecedor Dois";
  draft.companies[0].payments[0].history = "Item";
  draft.companies[0].payments[0].manualType = "";
  draft.companies[0].receipts[0].supplier = "Cliente Um";
  draft.companies[0].receipts[0].history = "Item";
  draft.companies[0].receipts[0].jaNoSaldo = false;
  assert.equal(Core.saveButtonState(draft, [saved], kind).state, "saved");
  /* E o inverso: histórico novo com partes, rascunho só com descrição. */
  const savedWithParts = clone(draft);
  assert.equal(Core.saveButtonState(clone(saved), [savedWithParts], kind).state, "saved");
  /* Alteração real nas partes continua acendendo Atualizar. */
  const changed = clone(draft);
  changed.companies[0].payments[0].history = "Outro item";
  changed.companies[0].payments[0].description = "Fornecedor Dois | Outro item";
  assert.equal(Core.saveButtonState(changed, [saved], kind).state, "update");
});

test("ciclo inteiro: alterar acende, gravar volta Salvo, recarregar continua Salvo", () => {
  const saved = currentReport();
  const draft = clone(saved);
  draft.companies[0].payments[0].supplier = "Fornecedor Dois";
  draft.companies[0].payments[0].history = "Item";
  draft.companies[0].payments[0].amountCents = 21000;
  draft.companies[0].payments[0].amount = 210;
  assert.equal(Core.saveButtonState(draft, [saved], kind).state, "update");
  /* Gravar = segmento vira card do histórico, normalizado como o
     app grava (sem manualType vazio, partes preservadas). */
  const recorded = clone(draft);
  recorded.version = 2;
  recorded.savedAt = "2026-12-23T15:25:00.000Z";
  assert.equal(Core.saveButtonState(draft, [recorded], kind).state, "saved");
  const reloaded = clone(draft);
  assert.equal(Core.saveButtonState(reloaded, [clone(recorded)], kind).state, "saved");
  reloaded.companies[0].balanceCents = 12345;
  assert.equal(Core.saveButtonState(reloaded, [recorded], kind).state, "update");
});

test("falha ao gravar avisa claro e botão não finge Salvo", () => {
  assert.match(app, /normalizeDetailParts\(payment, normalized\)/);
  assert.match(app, /normalizeDetailParts\(receipt, normalized\)/);
  assert.match(app, /nada foi atualizado\. Exporte um backup agora e tente de novo/);
  assert.match(app, /ainda há diferença pendente — o botão continua em Atualizar/);
  assert.match(app, /const buttonState = refreshSaveButton\(\);/);
});

test("ⓘ balão independente e caixa do tique em uma linha no formato dele", () => {
  /* Balão por cima, sem empurrar layout; hover mostra, sair some,
     toque fixa, Esc/clique fora fecham, acima se não couber abaixo. */
  assert.match(css, /\.info-help-popover \{[^}]*position: fixed;[^}]*max-width: min\(420px, calc\(100vw - 16px\)\);[^}]*box-shadow:/s);
  assert.match(app, /rect\.top - height - margin >= margin/);
  assert.match(app, /infoBalloon\.pinned = true/);
  assert.match(app, /event\.key === "Escape" && infoBalloon\.popover/);
  /* Uma linha sem quebra: Utilizar saldo anterior | R$ valor. */
  assert.match(css, /\.previous-balance-toggle-text \{[^}]*flex-direction: row;[^}]*white-space: nowrap;/s);
  assert.match(app, /valueEl\.textContent = candidate\s*\? formatCentsBR\(candidate\.cents\)/);
  /* Espaçamento proporcional da área do saldo/filtros. */
  assert.match(css, /\.balance-box \{\s*grid-template-columns: max-content 176px max-content;\s*gap: 16px;/);
  assert.match(css, /\.company-toolbar \{ gap: 14px; \}/);
});

test("sobras entre cards de saldo, aviso e Pré-visualização uniformes", () => {
  assert.match(css, /\.table-bottom-bar \{ gap: 12px; margin-top: 12px; \}/);
  assert.match(css, /\.totals-grid, \.overview \{ gap: 12px; \}/);
  assert.match(css, /\.totals-warning \{ margin-top: 12px; line-height: 1\.5; \}/);
  assert.match(css, /\.company-preview-panel \{ margin-top: 12px; \}/);
  assert.match(css, /\.company-preview-body \{ gap: 12px; padding: 14px; \}/);
});

test("sobras em todo o site: escala única de espaçamento", () => {
  assert.match(css, /\.panel \{ margin-bottom: 14px; padding: 18px; \}/);
  assert.match(css, /\.panel-heading \{ margin-bottom: 12px; gap: 12px; \}/);
  assert.match(css, /\.field-grid \{ gap: 12px; \}/);
  assert.match(css, /\.company-tabs-container \{ margin-bottom: 12px; \}/);
  assert.match(css, /\.history-list \{ gap: 10px; \}/);
  assert.match(css, /\.settings-section \{ padding: 14px 0; \}/);
});
