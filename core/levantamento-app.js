/* LevFin — núcleo compartilhado do levantamento (etapa 1 da interligação).
   Estado, telas, histórico semanal, virada do dia, OCR, WhatsApp, PDF,
   Excel, backup e desfazer vivem aqui uma única vez. O núcleo não conhece
   o armazenamento do navegador, senhas Master/Operacional, tema ou PWA: quem
   hospeda (GitHub Pages hoje; módulo Premium do gestão depois) injeta
   adaptadores de armazenamento, autenticação/papéis, origem dos dados e
   casca. No Pages os dados ficam no navegador; no gestão, irão para o
   banco de dados do gestão. O que propaga entre os lados é este código. */
(function (global) {
  "use strict";

  const CORE_VERSION = "1.1.0";
  const ADAPTER_CONTRACT_VERSION = 1;

  function requireAdapterMethods(adapters, adapterName, methods) {
    const adapter = adapters && adapters[adapterName];
    if (!adapter || typeof adapter !== "object") {
      throw new Error(`Adaptador do levantamento ausente: ${adapterName}.`);
    }
    methods.forEach((method) => {
      if (typeof adapter[method] !== "function") {
        throw new Error(`Adaptador ${adapterName} do levantamento sem o método ${method}().`);
      }
    });
    return adapter;
  }

  function validateAdapters(adapters) {
    if (!adapters || typeof adapters !== "object") {
      throw new Error("Adaptadores do levantamento não informados.");
    }
    requireAdapterMethods(adapters, "storage", ["init", "get", "set", "remove"]);
    requireAdapterMethods(adapters, "auth", [
      "can", "requireUse", "requireAdmin", "showLock", "setup",
      "setupSettingsAccess", "updateSettingsAccessUI"
    ]);
    const dataSource = requireAdapterMethods(adapters, "dataSource", [
      "getCompaniesSeed", "getDraftSeed"
    ]);
    if (!dataSource.kind || !dataSource.capabilities || typeof dataSource.capabilities !== "object") {
      throw new Error("Adaptador dataSource do levantamento sem kind/capabilities.");
    }
    if (dataSource.capabilities.externalParcels) {
      requireAdapterMethods(adapters, "dataSource", ["refreshDaySeed", "settleExternalItem"]);
    }
    requireAdapterMethods(adapters, "shell", [
      "initTheme", "toggleTheme", "bindShellControls", "registerServiceWorker"
    ]);
    return adapters;
  }

  function createLevantamentoApp(options = {}) {
    const root = options.root || null;
    const Core = options.financeCore || global.LevFinCore;
    if (!Core) throw new Error("core/finance-core.js não carregou. Atualize a página com Ctrl+F5.");

    /* Ganchos que o hospedeiro pode chamar. São setas para funções do
       núcleo declaradas abaixo; o hospedeiro só as chama depois que a
       tela existe, nunca durante a criação dos adaptadores. */
    const hooks = {
      notify: (...args) => notify(...args),
      showError: (...args) => showError(...args),
      render: () => render(),
      renderHistory: () => renderHistory(),
      renderCompanySettingsFields: () => renderCompanySettingsFields(),
      renderAppConfigSettings: () => renderAppConfigSettings(),
      onAuthenticated: (role, message) => handleAuthenticated(role, message),
      onLocked: (message) => handleLocked(message),
      onStorageFailure: (error) => handleStorageFailure(error),
      onExternalStorageChange: (event) => handleExternalStorageChange(event)
    };
    const adapters = validateAdapters(
      typeof options.createAdapters === "function"
        ? options.createAdapters(hooks)
        : options.adapters
    );
    const storage = adapters.storage;
    const auth = adapters.auth;
    const dataSource = adapters.dataSource;

    const AUTOSAVE_KEY = "levfin_autosave_draft_v2";
    const APP_CONFIG_KEY = "levfin_app_config_v1";
    const HISTORY_KEY = "levfin_history_v1";
    const DATA_STORAGE_KEYS = ["levfin_settings_v1", HISTORY_KEY, AUTOSAVE_KEY];
    let storageFailureNotified = false;

    /* Ícones SVG das ações de linha (mesma família do topo/olho de senha). */
    const ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';
    const ICON_TRASH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m3 0-1 13a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1L6 7"/></svg>';

    const $ = (id) => {
      if (root && typeof root.querySelector === "function") {
        const scoped = root.querySelector(`[id=${JSON.stringify(id)}]`);
        if (scoped) return scoped;
      }
      return document.getElementById(id);
    };

    /* Fronteira de armazenamento: o núcleo guarda sempre o mesmo formato
       (configurações, histórico/versões e rascunho em texto JSON); o
       destino — navegador no Pages, banco do gestão no módulo — é do
       adaptador. */
    const storageGet = (key) => storage.get(key);
    const storageSet = (key, value) => storage.set(key, value);
    const storageRemove = (key) => storage.remove(key);
    function initDataStorage() {
      return storage.init({ keys: DATA_STORAGE_KEYS, historyKey: HISTORY_KEY });
    }
    function handleStorageFailure(error) {
      console.warn("Falha ao salvar dados:", error);
      const indicator = $("autoSaveIndicator");
      if (indicator) indicator.textContent = "⚠️ Falha ao salvar — exporte um backup";
      if (!storageFailureNotified) {
        storageFailureNotified = true;
        try { notify("Não foi possível salvar os dados neste navegador. Exporte um backup agora.", true); } catch (_) {}
      }
    }
    function handleExternalStorageChange(event = {}) {
      notify("Outra aba salvou dados do LevFin. Recarregue esta aba antes de continuar editando para não sobrescrever.", true);
      if (event.refreshHistory) renderHistory().catch(() => {});
      try { refreshSaveButton(); } catch (_) {}
    }

    /* Fronteira de autenticação/papéis: o núcleo só pergunta se pode usar,
       administrar, fechar/reabrir ou exportar. No Pages quem responde é a
       trava Master/Operacional; no gestão serão os usuários/permissões. */
    const isMasterAuthenticated = () => auth.can("admin");
    const isSystemAuthenticated = () => auth.can("use");
    const requireMasterAccess = (actionLabel = "esta função") => auth.requireAdmin(actionLabel);
    const requireHistoryAccess = () => auth.requireUse();
    const applySystemLockUI = (locked) => { if (locked) auth.showLock(); };
    const updateSettingsAccessUI = () => auth.updateSettingsAccessUI();
    async function unlockHistory() {
      if (!isSystemAuthenticated()) {
        auth.showLock();
        return;
      }
      await renderHistory();
      notify("Histórico desbloqueado nesta sessão.");
    }
    function handleLocked(message) {
      if (state.appRendered) {
        renderHistory().catch(showError);
        updateSettingsAccessUI();
      }
      if (message) notify(message);
    }
    function handleAuthenticated(role, message) {
      if (state.appInitialized && !state.appRendered) {
        prepareDraftPreviousBalances();
        render();
      } else if (state.appRendered) {
        renderHistory().catch(showError);
      }
      updateSettingsAccessUI();
      if (state.pendingRolloverNotice) {
        const notice = state.pendingRolloverNotice;
        state.pendingRolloverNotice = "";
        notify(notice);
      } else if (message) {
        notify(message);
      }
      if (state.appInitialized) {
        rolloverPreviousDayIfNeeded({ fromDom: state.appRendered }).catch(showError);
      }
    }

      function defaultConfig() {
        return {
          statuses: [
            { id: "pending", label: "✴️ A Autorizar", remittanceRequired: true, countAs: "open" },
            { id: "authorized", label: "✳️ Autorizado", remittanceRequired: false, countAs: "authorized" },
            { id: "paid", label: "✅ Pago", remittanceRequired: false, countAs: "paid" },
            { id: "confirmation", label: "⚠️ Confirmação de Pagamento", remittanceRequired: true, countAs: "open" }
          ],
          remittanceMethods: [
            { id: "standard", label: "✉️ Remessa", requiresDate: true },
            { id: "pix", label: "✉️ Remessa_PIX", requiresDate: true },
            { id: "manual", label: "📝 Lançamento Manual", requiresDate: false },
            { id: "gestao", label: "📝 Lançamento Gestão", requiresDate: false }
          ]
        };
      }
      function normalizeConfig(raw) {
        const base = defaultConfig();
        const cfg = raw && typeof raw === "object" ? raw : {};
        const normList = (list, baseList, mapItem) => {
          if (!Array.isArray(list) || !list.length) return baseList;
          const used = new Set();
          const out = [];
          list.forEach((item, idx) => {
            const mapped = mapItem(item, idx);
            if (!mapped || !mapped.id || used.has(mapped.id)) return;
            used.add(mapped.id); out.push(mapped);
          });
          return out.length ? out : baseList;
        };
        const statuses = normList(cfg.statuses, base.statuses, (item, idx) => {
          const id = String(item?.id || item?.value || ("status_" + (idx + 1))).trim().replace(/[^a-zA-Z0-9_-]/g, "_") || ("status_" + (idx + 1));
          const label = String(item?.label || item?.name || id).trim() || id;
          const countAs = ["open","authorized","paid"].includes(item?.countAs) ? item.countAs : (id === "paid" ? "paid" : id === "authorized" ? "authorized" : "open");
          const remittanceRequired = item?.remittanceRequired !== undefined ? Boolean(item.remittanceRequired) : (countAs === "open");
          return { id, label, remittanceRequired, countAs };
        });
        const remittanceMethods = normList(cfg.remittanceMethods, base.remittanceMethods, (item, idx) => {
          const id = String(item?.id || item?.value || ("method_" + (idx + 1))).trim().replace(/[^a-zA-Z0-9_-]/g, "_") || ("method_" + (idx + 1));
          const label = String(item?.label || item?.name || id).trim() || id;
          const requiresDate = item?.requiresDate !== undefined ? Boolean(item.requiresDate) : !["manual","gestao"].includes(id);
          return { id, label, requiresDate };
        });
        return { statuses, remittanceMethods };
      }

      /* Configurações e histórico no formato comum, via adaptador de armazenamento. */
      function readSettingsStore() {
        try {
          const raw = JSON.parse(storageGet("levfin_settings_v1") || "{}");
          return raw && typeof raw === "object" ? raw : {};
        } catch (_) {
          return {};
        }
      }
      function writeSettingsStore(store) {
        storageSet("levfin_settings_v1", JSON.stringify(store || {}));
      }
      function getSetting(key) {
        return readSettingsStore()[key];
      }
      function setSetting(key, value) {
        const store = readSettingsStore();
        store[key] = value;
        writeSettingsStore(store);
      }
      function readHistoryReports() {
        try {
          const list = JSON.parse(storageGet(HISTORY_KEY) || "[]");
          if (!Array.isArray(list)) return [];
          return list.map((report) => {
            const normalized = normalizeImportedReport(report);
            if (!normalized) return null;
            delete normalized._rejectedPayments;
            delete normalized._rejectedReceipts;
            return normalized;
          }).filter(Boolean);
        } catch (_) {
          return [];
        }
      }
      function writeHistoryReports(list) {
        const normalized = (Array.isArray(list) ? list : []).map((report) => {
          const item = normalizeImportedReport(report);
          if (!item) return null;
          delete item._rejectedPayments;
          delete item._rejectedReceipts;
          return item;
        }).filter(Boolean);
        return storageSet(HISTORY_KEY, JSON.stringify(normalized));
      }

      const state = {
        companies: [],
        activeCompany: 0,
        draft: null,
        noticeTimer: null,
        autoSaveTimer: null,
        ocrWorker: null,
        ocrWorkerPromise: null,
        importRows: [],
        importDiagnostics: null,
        importWords: [],
        importImageSize: null,
        importMapping: {},
        importCompanyIndex: 0,
        importMode: "payments",
        filterText: "",
        paymentStatusFilter: "all",
        paymentSort: "date-asc",
        ocrFilterText: "",
        ocrSort: "date-asc",
        config: defaultConfig(),
        historySearch: "",
        historyLimit: 20,
        expandedHistoryWeeks: new Set(),
        expandedHistoryDays: new Set(),
        dayRolloverInProgress: false,
        dayRolloverWarnedFor: "",
        pendingRolloverNotice: "",
        appInitialized: false,
        appRendered: false,
        saveButtonState: "save",
        savingReport: false,
        externalRefreshing: false,
        externalSettling: new Set()
      };

      /* Resíduo de outro cadastro/empresa não pode vazar: busca e
         filtro de situação zeram ao trocar de empresa, iniciar Novo
         e abrir do histórico (ordenação escolhida fica). Lançamento
         novo nunca nasce invisível atrás de filtro antigo. */
      function resetPaymentFilters() {
        state.filterText = "";
        state.paymentStatusFilter = "all";
        const search = $("searchPaymentsInput");
        if (search) search.value = "";
        const statusFilter = $("paymentStatusFilter");
        if (statusFilter) statusFilter.value = "all";
      }

      /* Importar Print: abrir, fechar (Fechar/Esc), cancelar e colar
         global começam do zero — linhas, prévia, status, filtro e
         empresa da leitura anterior não herdam para a próxima, nem
         trocam de tipo (lançamento x recebimento) nem de empresa. */
      function resetImportState(mode, statusText = "") {
        state.importRows = [];
        state.importDiagnostics = null;
        state.importWords = [];
        state.importImageSize = null;
        state.importMapping = {};
        state.ocrFilterText = "";
        state.importCompanyIndex = state.activeCompany;
        state.importMode = mode === "receipts" ? "receipts" : "payments";
        const filter = $("ocrFilterInput");
        if (filter) filter.value = "";
        const rows = $("ocrRows");
        if (rows) rows.innerHTML = "";
        const summary = $("ocrSummary");
        if (summary) summary.innerHTML = "";
        const diagnostics = $("ocrDiagnostics");
        if (diagnostics) diagnostics.innerHTML = "";
        const review = $("ocrReview");
        if (review) review.classList.add("hidden");
        const status = $("ocrStatus");
        if (status) status.textContent = statusText;
        const progress = $("ocrProgress");
        if (progress) { progress.classList.add("hidden"); progress.value = 0; }
        const screenshot = $("screenshotInput");
        if (screenshot) screenshot.value = "";
        const heading = $("importTitle");
        if (heading) {
          heading.textContent = state.importMode === "receipts"
            ? "Importar recebimentos de um print"
            : "Importar lançamentos de um print";
        }
      }

      function getCompanyBankName(company) {
        const name = company && (company.bankName ?? company.bank);
        return typeof name === "string" ? name.trim() : "";
      }

      function getStatusConfig(id) {
        const list = (state.config && state.config.statuses) || defaultConfig().statuses;
        return list.find((s) => s.id === id) || list[0];
      }
      function getRemittanceMethodConfig(id) {
        const list = (state.config && state.config.remittanceMethods) || defaultConfig().remittanceMethods;
        return list.find((m) => m.id === id) || null;
      }
      function statusCountAs(id) { return getStatusConfig(id).countAs || "open"; }
      function statusRequiresRemittance(id) { return Boolean(getStatusConfig(id).remittanceRequired); }
      function methodRequiresDate(id) { const m = getRemittanceMethodConfig(id); return m ? Boolean(m.requiresDate) : false; }
      function firstStatusId() { return ((state.config && state.config.statuses && state.config.statuses[0]) || defaultConfig().statuses[0]).id; }
      function statusIdForKind(kind, fallback) {
        const found = (state.config.statuses || []).find((s) => s.countAs === kind);
        return found ? found.id : fallback;
      }
      function hasExternalParcels() {
        return Boolean(dataSource.capabilities && dataSource.capabilities.externalParcels);
      }
      function externalReadOnly() {
        return Boolean(dataSource.capabilities && dataSource.capabilities.readOnly);
      }
      function isExternalItem(item) {
        // Só trava como vinculada no hospedeiro com parcelas externas;
        // backup importado no Pages continua editável como manual.
        return Boolean(hasExternalParcels() && item && typeof item.origemLancamentoId === "string" && item.origemLancamentoId.trim());
      }
      function externalBadge(item) {
        if (!isExternalItem(item)) return "";
        const parcela = item.origemParcelaInfo ? ` · ${escapeHTML(item.origemParcelaInfo)}` : "";
        const ausente = item.origemAusente ? " · conferir no gestão" : "";
        return `<span class="external-origin-badge" title="Linha vinculada ao lançamento do gestão; atualizar não duplica">Gestão${parcela}${ausente}</span>`;
      }
      function stripExternalOrigin(item) {
        const copy = { ...item };
        ["origemLancamentoId","origemTipo","origemParcelaInfo","origemFaturaId","origemConta","origemSituacao","origemAusente","confirmedAt","jaNoSaldo"].forEach((k) => delete copy[k]);
        return copy;
      }
      /* Método ainda não escolhido (pedido do Thiago, 14/12/2026):
         item vindo da leitura de print ou adicionado manualmente nasce
         "Pendente", destacado em vermelho pontilhado, em vez de já vir
         Remessa presumido. Não é um método configurável: é a ausência
         de escolha, gravada como "pending" para sobreviver ao rascunho,
         ao backup e aos relatórios sem somar como remessa nem manual. */
      const PENDING_METHOD_ID = "pending";
      const PENDING_METHOD_LABEL = "⚠️ Pendente";
      function isPendingMethod(id) { return !id || id === PENDING_METHOD_ID; }
      function statusOptionsHTML(selected) {
        return (state.config.statuses || []).map((s) => `<option value="${escapeHTML(s.id)}"${s.id === selected ? " selected" : ""}>${escapeHTML(s.label)}</option>`).join("");
      }
      function remittanceOptionsHTML(selected, includePlaceholder) {
        const ph = includePlaceholder ? `<option value="${PENDING_METHOD_ID}"${isPendingMethod(selected) ? " selected" : ""}>${PENDING_METHOD_LABEL}</option>` : "";
        return ph + (state.config.remittanceMethods || []).map((m) => `<option value="${escapeHTML(m.id)}"${m.id === selected ? " selected" : ""}>${escapeHTML(m.label)}</option>`).join("");
      }
      function renderStatusFilterOptions() {
        const sel = $("paymentStatusFilter");
        if (!sel) return;
        const current = state.paymentStatusFilter || "all";
        sel.innerHTML = `<option value="all">Todas as situações</option>` + (state.config.statuses || []).map((s) => `<option value="${escapeHTML(s.id)}"${s.id === current ? " selected" : ""}>${escapeHTML(s.label)}</option>`).join("");
        if (![...sel.options].some((o) => o.value === current)) state.paymentStatusFilter = "all";
        sel.value = state.paymentStatusFilter;
      }


      function todayISO() {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      }

      function newDraft() {
        return {
          id: null,
          _workDateISO: todayISO(),
          startDate: todayISO(),
          endDate: todayISO(),
          referenceTime: new Date().toTimeString().slice(0, 5),
          companies: state.companies.map((entry) => {
            const obj = entry && typeof entry === "object" ? entry : { name: typeof entry === "string" ? entry : "" };
            return {
              name: typeof obj.name === "string" ? obj.name : "",
              bankName: typeof obj.bankName === "string" ? obj.bankName : (typeof obj.bank === "string" ? obj.bank : ""),
              balance: 0,
              balanceCents: 0,
              usePreviousBalance: false,
              payments: [],
              receipts: [],
              startDate: "",
              endDate: "",
              referenceTime: "",
              periodManual: false,
              copiedAtISO: ""
            };
          })
        };
      }


      /* Notificações Toast */
      function notify(message, error = false) {
        const box = $("notice");
        box.textContent = message;
        box.classList.toggle("error", error);
        box.classList.remove("hidden");
        clearTimeout(state.noticeTimer);
        state.noticeTimer = setTimeout(() => box.classList.add("hidden"), 4000);
      }

      let undoSnapshot = null;
      function snapshotDraft() {
        return JSON.parse(JSON.stringify(state.draft));
      }
      function showUndo(message, snapshot) {
        undoSnapshot = snapshot;
        const box = $("notice");
        box.innerHTML = "";
        const text = document.createElement("span");
        text.textContent = message + " ";
        const button = document.createElement("button");
        button.type = "button";
        button.className = "button small";
        button.textContent = "Desfazer";
        button.addEventListener("click", () => {
          if (!undoSnapshot) return;
          if (undoSnapshot.history) {
            writeHistoryReports(undoSnapshot.history);
            renderHistory().catch(showError);
            refreshSaveButton();
          }
          if (undoSnapshot.companies) {
            state.companies = undoSnapshot.companies;
            setSetting("companyNames", state.companies);
          }
          if (undoSnapshot.config) {
            state.config = undoSnapshot.config;
            setSetting(APP_CONFIG_KEY, state.config);
          }
          if (undoSnapshot.draft) {
            state.draft = undoSnapshot.draft;
            render();
            scheduleAutoSave();
          } else if (undoSnapshot.companies || undoSnapshot.config) {
            render();
          }
          undoSnapshot = null;
          box.classList.add("hidden");
          notify("Ação desfeita.");
        });
        box.append(text, button);
        box.classList.remove("hidden", "error");
        clearTimeout(state.noticeTimer);
        state.noticeTimer = setTimeout(() => box.classList.add("hidden"), 12000);
      }

      function showError(error) {
        console.error(error);
        notify(error instanceof Error ? error.message : "Ocorreu um erro inesperado.", true);
      }

      function escapeHTML(value) {
        if (value === null || value === undefined) return "";
        return String(value).replace(/[&<>"']/g, (character) => ({
          "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
        })[character]);
      }


      /* Validação de dados importados e saída CSV.
         Backup é entrada não confiável: somente campos conhecidos e tipados
         são aceitos. Registros inválidos são descartados e contados para
         aviso ao usuário, em vez de serem gravados crus no histórico. */
      function isPlainObject(value) {
        return Boolean(value) && typeof value === "object" && !Array.isArray(value);
      }

      function isValidISODate(value) {
        if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const [year, month, day] = value.split("-").map(Number);
        const date = new Date(Date.UTC(year, month - 1, day));
        return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
      }

      function isValidTime(value) {
        return value === "" || (typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value));
      }

      function sanitizeImportedText(value, maxLength = 600) {
        return typeof value === "string" ? value.slice(0, maxLength) : null;
      }

      function sanitizeImportedId(value) {
        const numeric = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
        return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : null;
      }

      function sanitizeImportedToken(value, fallback = "") {
        if (value === undefined || value === null || value === "") return fallback;
        if (typeof value !== "string") return null;
        const token = value.trim();
        return /^[A-Za-z0-9_-]{1,80}$/.test(token) ? token : null;
      }

      function sanitizeImportedAmount(value) {
        if (value === "") return "";
        const numeric = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
        return typeof numeric === "number" && Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
      }

      function normalizeExternalOrigin(item, normalized, tipo) {
        if (typeof item.origemLancamentoId !== "string" || !item.origemLancamentoId.trim()) return;
        normalized.origemLancamentoId = item.origemLancamentoId.trim().slice(0, 160);
        normalized.origemTipo = tipo;
        if (typeof item.origemParcelaInfo === "string" && item.origemParcelaInfo) normalized.origemParcelaInfo = item.origemParcelaInfo.slice(0, 20);
        if (typeof item.origemFaturaId === "string" && item.origemFaturaId) normalized.origemFaturaId = item.origemFaturaId.slice(0, 160);
        if (typeof item.origemConta === "string" && item.origemConta) normalized.origemConta = item.origemConta.slice(0, 160);
        if (typeof item.origemSituacao === "string" && item.origemSituacao) normalized.origemSituacao = item.origemSituacao.slice(0, 80);
        if (item.origemAusente === true) normalized.origemAusente = true;
      }

      /* Fornecedor | Histórico separados sobrevivem ao histórico
         em todo item, não só no vindo do gestão: descartar aqui
         fazia o rascunho (que tem as partes) divergir do gravado
         (só a descrição) e o botão nunca voltava para Salvo. */
      function normalizeDetailParts(item, normalized) {
        if (typeof item.supplier === "string") normalized.supplier = item.supplier.slice(0, 300);
        if (typeof item.history === "string") normalized.history = item.history.slice(0, 300);
      }

      function normalizeImportedPayment(payment) {
        if (!isPlainObject(payment)) return null;
        const dueDate = payment.dueDate === "" || payment.dueDate === undefined ? "" : payment.dueDate;
        const remittanceDate = payment.remittanceDate === "" || payment.remittanceDate === undefined ? "" : payment.remittanceDate;
        const amount = sanitizeImportedAmount(payment.amount);
        const description = sanitizeImportedText(payment.description ?? "", 600);
        const status = sanitizeImportedToken(payment.status, "pending");
        const remittanceType = sanitizeImportedToken(payment.remittanceType, "");
        const manualType = sanitizeImportedToken(payment.manualType, "");
        if ((dueDate !== "" && !isValidISODate(dueDate)) || (remittanceDate !== "" && !isValidISODate(remittanceDate))) return null;
        if (amount === null || description === null || status === null || remittanceType === null || manualType === null) return null;
        const amountCents = Number.isSafeInteger(payment.amountCents) && payment.amountCents >= 0
          ? payment.amountCents
          : (amount === "" ? "" : Core.centsFromValue(amount));
        const normalized = { dueDate, amount: amountCents === "" ? "" : amountCents / 100, amountCents, description, status, remittanceType, remittanceDate };
        if (manualType) normalized.manualType = manualType;
        if (typeof payment.paidAt === "string" && !Number.isNaN(Date.parse(payment.paidAt))) {
          normalized.paidAt = new Date(payment.paidAt).toISOString();
        }
        if (typeof payment.createdAt === "string" && !Number.isNaN(Date.parse(payment.createdAt))) {
          normalized.createdAt = new Date(payment.createdAt).toISOString();
        }
        normalizeDetailParts(payment, normalized);
        normalizeExternalOrigin(payment, normalized, "pagar");
        return normalized;
      }

      function normalizeImportedReceipt(receipt) {
        if (!isPlainObject(receipt)) return null;
        const date = receipt.date === "" || receipt.date === undefined ? "" : receipt.date;
        const amount = sanitizeImportedAmount(receipt.amount);
        const description = sanitizeImportedText(receipt.description ?? "", 600);
        if ((date !== "" && !isValidISODate(date)) || amount === null || description === null) return null;
        const amountCents = Number.isSafeInteger(receipt.amountCents) && receipt.amountCents >= 0
          ? receipt.amountCents
          : (amount === "" ? "" : Core.centsFromValue(amount));
        const normalized = { date, amount: amountCents === "" ? "" : amountCents / 100, amountCents, description };
        if (typeof receipt.confirmed === "boolean") normalized.confirmed = receipt.confirmed;
        if (typeof receipt.confirmedAt === "string" && !Number.isNaN(Date.parse(receipt.confirmedAt))) {
          normalized.confirmedAt = new Date(receipt.confirmedAt).toISOString();
        }
        if (receipt.jaNoSaldo === true) normalized.jaNoSaldo = true;
        normalizeDetailParts(receipt, normalized);
        normalizeExternalOrigin(receipt, normalized, "receber");
        return normalized;
      }

      function normalizeImportedCompany(company) {
        if (!isPlainObject(company)) return null;
        const name = sanitizeImportedText(company.name ?? "", 200);
        const bankName = sanitizeImportedText(company.bankName ?? company.bank ?? "", 200);
        const balance = typeof company.balance === "string" && company.balance.trim() !== "" ? Number(company.balance) : company.balance;
        const startDate = company.startDate === "" || company.startDate === undefined ? "" : company.startDate;
        const endDate = company.endDate === "" || company.endDate === undefined ? "" : company.endDate;
        const referenceTime = company.referenceTime === undefined ? "" : company.referenceTime;
        if (name === null || bankName === null || typeof balance !== "number" || !Number.isFinite(balance)) return null;
        if ((startDate !== "" && !isValidISODate(startDate)) || (endDate !== "" && !isValidISODate(endDate)) || !isValidTime(referenceTime)) return null;
        if (!Array.isArray(company.payments) || company.payments.length > 10000) return null;
        if (company.receipts !== undefined && (!Array.isArray(company.receipts) || company.receipts.length > 10000)) return null;

        const payments = [];
        let rejectedPayments = 0;
        company.payments.forEach((payment) => {
          const normalized = normalizeImportedPayment(payment);
          if (normalized) payments.push(normalized);
          else rejectedPayments += 1;
        });
        const receipts = [];
        let rejectedReceipts = 0;
        (company.receipts || []).forEach((receipt) => {
          const normalized = normalizeImportedReceipt(receipt);
          if (normalized) receipts.push(normalized);
          else rejectedReceipts += 1;
        });

        const balanceCents = Number.isSafeInteger(company.balanceCents) ? company.balanceCents : Core.centsFromValue(balance);
        /* Período invertido legado (segmento de fim de semana) não
           volta para a tela: repara trocando as pontas. */
        const periodStart = startDate && endDate && startDate > endDate ? endDate : startDate;
        const periodEnd = startDate && endDate && startDate > endDate ? startDate : endDate;
        const normalized = { name, bankName, balance: balanceCents / 100, balanceCents, payments, receipts, startDate: periodStart, endDate: periodEnd, referenceTime };
        if (typeof company.periodManual === "boolean") normalized.periodManual = company.periodManual;
        if (typeof company.copiedAtISO === "string" && !Number.isNaN(Date.parse(company.copiedAtISO))) {
          normalized.copiedAtISO = new Date(company.copiedAtISO).toISOString();
        }
        if (typeof company.balanceUpdatedAt === "string" && company.balanceUpdatedAt.length <= 64) {
          normalized.balanceUpdatedAt = company.balanceUpdatedAt;
        }
        if (typeof company.balanceUpdatedAtISO === "string" && !Number.isNaN(Date.parse(company.balanceUpdatedAtISO))) {
          normalized.balanceUpdatedAtISO = new Date(company.balanceUpdatedAtISO).toISOString();
        }
        /* Caixa "Utilizar saldo anterior": escolha, valor
           disponível e origem sobrevivem ao histórico/backup.
           Pré-aplicação automática antiga, sem tique gravado, não
           entra mais no saldo — fica só disponível para conferência
           ao lado da caixa desticada. */
        if (typeof company.usePreviousBalance === "boolean") {
          normalized.usePreviousBalance = company.usePreviousBalance;
        }
        if (Number.isSafeInteger(company.previousBalanceCents) &&
            isValidISODate(company.previousBalanceFromWeekKey)) {
          normalized.previousBalanceCents = company.previousBalanceCents;
          normalized.previousBalanceFromWeekKey =
            Core.weekRangeForISODate(company.previousBalanceFromWeekKey).startDate;
        }
        if (isValidISODate(company.balancePreAppliedFromWeekKey)) {
          normalized.balancePreAppliedFromWeekKey =
            Core.weekRangeForISODate(company.balancePreAppliedFromWeekKey).startDate;
          normalized.balancePreAppliedCents = Number.isSafeInteger(company.balancePreAppliedCents)
            ? company.balancePreAppliedCents : balanceCents;
        }
        if (Number.isSafeInteger(company.balanceBeforePreviousCents)) {
          normalized.balanceBeforePreviousCents = company.balanceBeforePreviousCents;
          if (typeof company.balanceBeforePreviousUpdatedAt === "string" &&
              company.balanceBeforePreviousUpdatedAt.length <= 64) {
            normalized.balanceBeforePreviousUpdatedAt =
              company.balanceBeforePreviousUpdatedAt;
          }
          if (typeof company.balanceBeforePreviousUpdatedAtISO === "string" &&
              !Number.isNaN(Date.parse(company.balanceBeforePreviousUpdatedAtISO))) {
            normalized.balanceBeforePreviousUpdatedAtISO =
              new Date(company.balanceBeforePreviousUpdatedAtISO).toISOString();
          }
        }
        Core.normalizePreviousBalanceChoice(normalized);
        if (Number.isSafeInteger(company.externalBalanceCents)) normalized.externalBalanceCents = company.externalBalanceCents;
        if (Number.isSafeInteger(company.externalForecastCents)) normalized.externalForecastCents = company.externalForecastCents;
        if (typeof company.externalBalanceSourceLabel === "string") normalized.externalBalanceSourceLabel = company.externalBalanceSourceLabel.slice(0, 200);
        if (typeof company.externalForecastLabel === "string") normalized.externalForecastLabel = company.externalForecastLabel.slice(0, 200);
        if (typeof company.externalGeneratedAtISO === "string" && !Number.isNaN(Date.parse(company.externalGeneratedAtISO))) {
          normalized.externalGeneratedAtISO = new Date(company.externalGeneratedAtISO).toISOString();
        }
        if (Array.isArray(company.externalWarnings)) {
          normalized.externalWarnings = company.externalWarnings.filter((w) => typeof w === "string").slice(0, 20).map((w) => w.slice(0, 300));
        }
        normalized._rejectedPayments = rejectedPayments;
        normalized._rejectedReceipts = rejectedReceipts;
        return normalized;
      }

      function sanitizeFrozenTotals(value) {
        if (!isPlainObject(value)) return null;
        const num = (v) => Number.isSafeInteger(v) ? v : null;
        const fields = ["balanceCents","payableCents","paidCents","openForBalanceCents","receiptsCents","afterOpenCents","projectedCents"];
        const out = {};
        for (const field of fields) {
          const v = num(value[field]);
          if (v === null) return null;
          out[field] = v;
        }
        out.companies = [];
        if (Array.isArray(value.companies)) {
          for (const item of value.companies.slice(0, 100)) {
            if (!isPlainObject(item)) continue;
            const entry = { name: typeof item.name === "string" ? item.name.slice(0, 200) : "" };
            let ok = true;
            for (const field of fields) {
              const v = num(item[field]);
              if (v === null) { ok = false; break; }
              entry[field] = v;
            }
            if (ok) out.companies.push(entry);
          }
        }
        return out;
      }

      function normalizeImportedReport(report) {
        if (!isPlainObject(report)) return null;
        const id = sanitizeImportedId(report.id);
        const referenceTime = report.referenceTime === undefined ? "" : report.referenceTime;
        if (id === null || !isValidISODate(report.startDate) || !isValidISODate(report.endDate) || !isValidTime(referenceTime)) return null;
        if (!Array.isArray(report.companies) || report.companies.length < 1 || report.companies.length > 100) return null;
        if (typeof report.savedAt !== "string" || Number.isNaN(Date.parse(report.savedAt))) return null;

        const companies = [];
        let rejectedPayments = 0;
        let rejectedReceipts = 0;
        for (const company of report.companies) {
          const normalized = normalizeImportedCompany(company);
          if (!normalized) return null;
          rejectedPayments += normalized._rejectedPayments || 0;
          rejectedReceipts += normalized._rejectedReceipts || 0;
          delete normalized._rejectedPayments;
          delete normalized._rejectedReceipts;
          companies.push(normalized);
        }
        const normalized = {
          id,
          startDate: report.startDate > report.endDate ? report.endDate : report.startDate,
          endDate: report.startDate > report.endDate ? report.startDate : report.endDate,
          referenceTime,
          companies,
          savedAt: new Date(report.savedAt).toISOString(),
          schemaVersion: 2,
          rootId: sanitizeImportedId(report.rootId) || id,
          version: Number.isSafeInteger(report.version) && report.version > 0 ? report.version : 1,
          _rejectedPayments: rejectedPayments,
          _rejectedReceipts: rejectedReceipts
        };
        const parentId = sanitizeImportedId(report.parentId);
        if (parentId) normalized.parentId = parentId;
        /* Divisão por semana útil: chave da semana, grupo da divisão e
           original substituído precisam sobreviver ao histórico/backup,
           senão a divisão se desfaz ao recarregar. */
        if (isValidISODate(report.weekKey)) normalized.weekKey = Core.weekRangeForISODate(report.weekKey).startDate;
        const splitGroupId = sanitizeImportedId(report.splitGroupId);
        if (splitGroupId) normalized.splitGroupId = splitGroupId;
        const splitFromId = sanitizeImportedId(report.splitFromId);
        if (splitFromId) normalized.splitFromId = splitFromId;
        if (report.supersededBySplit === true) normalized.supersededBySplit = true;
        if (report.supersededByConsolidation === true) normalized.supersededByConsolidation = true;
        /* Semanas juntas (escolha dele ao abrir outra semana): o
           modo e as semanas sobrevivem ao histórico/backup, senão o
           levantamento junto se dividiria ao recarregar. Original
           substituído pela junção continua no backup, fora da lista. */
        if (report.weeksMode === "juntas") {
          const joinedWeekKeys = Core.normalizeWeekKeys(report.joinedWeekKeys);
          if (joinedWeekKeys.length >= 2) {
            normalized.weeksMode = "juntas";
            normalized.joinedWeekKeys = joinedWeekKeys;
            normalized.weekKey = joinedWeekKeys[0];
          }
        }
        if (Array.isArray(report.joinedFromReportIds)) {
          const joinedFrom = report.joinedFromReportIds
            .map((id) => sanitizeImportedId(id)).filter(Boolean).slice(0, 52);
          if (joinedFrom.length) normalized.joinedFromReportIds = [...new Set(joinedFrom)];
        }
        if (report.supersededByJoin === true) normalized.supersededByJoin = true;
        const joinedIntoRootId = sanitizeImportedId(report.joinedIntoRootId);
        if (joinedIntoRootId) normalized.joinedIntoRootId = joinedIntoRootId;
        if (report.preservedBeforeTopDeletion === true) normalized.preservedBeforeTopDeletion = true;
        if (typeof report.closedAt === "string" && !Number.isNaN(Date.parse(report.closedAt))) {
          normalized.closedAt = new Date(report.closedAt).toISOString();
        }
        const frozen = sanitizeFrozenTotals(report.frozenTotals);
        if (frozen) normalized.frozenTotals = frozen;
        return normalized;
      }

      function normalizeBackupData(data) {
        if (!isPlainObject(data) || !Array.isArray(data.reports) || data.reports.length > 5000) {
          throw new Error("Arquivo de backup inválido.");
        }
        const reportsById = new Map();
        let rejectedReports = 0;
        let rejectedPayments = 0;
        let rejectedReceipts = 0;
        let duplicateReports = 0;
        data.reports.forEach((report) => {
          const normalized = normalizeImportedReport(report);
          if (!normalized) {
            rejectedReports += 1;
            return;
          }
          rejectedPayments += normalized._rejectedPayments || 0;
          rejectedReceipts += normalized._rejectedReceipts || 0;
          delete normalized._rejectedPayments;
          delete normalized._rejectedReceipts;
          if (reportsById.has(normalized.id)) duplicateReports += 1;
          reportsById.set(normalized.id, normalized);
        });

        let companies = null;
        let rejectedCompanies = 0;
        if (data.companies !== undefined) {
          if (!Array.isArray(data.companies) || data.companies.length > 100) {
            rejectedCompanies += 1;
          } else {
            companies = [];
            data.companies.forEach((item) => {
              const name = isPlainObject(item) ? sanitizeImportedText(item.name ?? "", 200) : sanitizeImportedText(item, 200);
              const bankName = isPlainObject(item) ? sanitizeImportedText(item.bankName ?? item.bank ?? "", 200) : "";
              if (name === null || bankName === null) rejectedCompanies += 1;
              else companies.push({ name, bankName });
            });
            if (!companies.length) companies = null;
          }
        }

        let config = null;
        if (data.config !== undefined) {
          if (isPlainObject(data.config) && Array.isArray(data.config.statuses) && Array.isArray(data.config.remittanceMethods)) {
            config = normalizeConfig(data.config);
            config.statuses = config.statuses.slice(0, 100).map((item) => ({ ...item, label: String(item.label).slice(0, 120) }));
            config.remittanceMethods = config.remittanceMethods.slice(0, 100).map((item) => ({ ...item, label: String(item.label).slice(0, 120) }));
          }
        }

        return {
          reports: [...reportsById.values()],
          companies,
          config,
          rejectedReports,
          rejectedPayments,
          rejectedReceipts,
          rejectedCompanies,
          duplicateReports
        };
      }

      function csvSafeCell(value) {
        const text = String(value ?? "");
        return /^[\t\r\n ]*[=+\-@]/.test(text) ? `'${text}` : text;
      }


      function dateBR(isoDate) {
        if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return "|";
        const [year, month, day] = isoDate.split("-");
        return `${day}/${month}/${year}`;
      }

      function dateShort(isoDate) {
        return dateBR(isoDate);
      }

      /* Formatação de Moeda Brasileira: centavos inteiros, 2 casas,
         sem arredondamento em nenhuma exibição. */
      function formatCentsBR(cents) {
        return Core.formatCentsBR(cents);
      }

      function formatPaymentAmount(item) {
        if (!item || (item.amount === "" && !Number.isSafeInteger(item.amountCents))) return "";
        return formatCentsBR(Core.amountCentsOf(item));
      }

      function parsePaymentAmount(value) {
        const text = String(value || "").trim();
        if (!text) return "";
        const cents = Core.parseMoneyToCents(text);
        return cents === null ? "" : cents / 100;
      }
      function parseAmountCents(value) {
        const text = String(value || "").trim();
        if (!text) return "";
        const cents = Core.parseMoneyToCents(text);
        return cents === null ? "" : cents;
      }

      /* Cálculos Financeiros */
      function companyPeriodOf(company) {
        const period = getCompanyPeriod(company || {});
        return Core.hasPeriod(period) ? { startDate: period.startDate, endDate: period.endDate } : null;
      }
      function companyFinance(company) {
        return Core.companySummary(company || {}, (payment) => statusCountAs(payment.status), companyPeriodOf(company || {}));
      }

      /* Etapa 3: dia montado do gestão. A semente vem do hospedeiro; o
         núcleo só mescla por vínculo de origem. Saldo do gestão é
         sugestão confirmada: dia vazio recebe direto; divergência pede
         confirmação e, se recusada, fica visível sem sobrescrever. */
      function formatBalanceUpdatedLabel(iso) {
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) return "";
        const pad = (n) => String(n).padStart(2, "0");
        return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} às ${pad(date.getHours())}:${pad(date.getMinutes())}`;
      }

      async function refreshExternalDay(options = {}) {
        if (!hasExternalParcels() || externalReadOnly() || state.externalRefreshing || !state.draft) return false;
        const companyIndex = state.activeCompany;
        const company = state.draft.companies[companyIndex];
        if (!company) return false;
        if (state.appRendered) readMetadata();
        const period = {
          startDate: company.startDate || state.draft.startDate || todayISO(),
          endDate: company.endDate || state.draft.endDate || todayISO(),
          referenceTime: company.referenceTime || state.draft.referenceTime || ""
        };
        if (!Core.hasPeriod(period)) {
          if (!options.silent) notify("Informe um período válido para montar o dia a partir do gestão.", true);
          return false;
        }
        state.externalRefreshing = true;
        const button = $("refreshExternalButton");
        if (button) { button.disabled = true; button.textContent = "Atualizando…"; }
        try {
          const seed = await dataSource.refreshDaySeed({ ...period, companyIndex });
          if (!seed || typeof seed !== "object") throw new Error("O gestão não devolveu as parcelas do período.");
          const current = state.draft.companies[companyIndex];
          const seedBalance = seed.company && Number.isSafeInteger(seed.company.balanceCents)
            ? seed.company.balanceCents : null;
          const currentBalance = Core.balanceCentsOf(current);
          const emptyDay = !(current.payments || []).length && !(current.receipts || []).length &&
            currentBalance === 0 && !current.balanceUpdatedAtISO;
          let applyBalance = false;
          if (seedBalance !== null) {
            if (emptyDay || seedBalance === currentBalance) applyBalance = true;
            else {
              applyBalance = window.confirm(
                `Saldo vindo do gestão: ${formatCentsBR(seedBalance)}.\n` +
                `Saldo atual do levantamento: ${formatCentsBR(currentBalance)}.\n\n` +
                "Usar o saldo do gestão como saldo bancário atual (pagos já debitados)? " +
                "Cancelar mantém o saldo atual e mostra a divergência."
              );
            }
          }
          const merged = Core.mergeExternalSeed(current, seed, {
            statusKind: (payment) => statusCountAs(payment.status),
            paidStatusId: statusIdForKind("paid", "paid"),
            openStatusId: statusIdForKind("open", firstStatusId()),
            applyBalance
          });
          if (merged.stats.balanceApplied) {
            merged.company.balanceUpdatedAt = formatBalanceUpdatedLabel(merged.company.balanceUpdatedAtISO);
          }
          state.draft.companies[companyIndex] = merged.company;
          render();
          scheduleAutoSave();
          const added = merged.stats.paymentsAdded + merged.stats.receiptsAdded;
          const updated = merged.stats.paymentsUpdated + merged.stats.receiptsUpdated;
          const warnings = merged.company.externalWarnings || [];
          notify(
            `Dia atualizado do gestão: ${added} linha(s) nova(s), ${updated} atualizada(s), sem duplicar.` +
            (merged.stats.missingLinked ? ` ${merged.stats.missingLinked} vinculada(s) não veio(ram) na semente e foi(ram) mantida(s) para conferir.` : "") +
            (warnings.length ? ` Avisos: ${warnings.join(" ")}` : ""),
            warnings.length > 0
          );
          return true;
        } catch (error) {
          if (!options.silent) showError(error);
          else notify(error.message || "Não foi possível montar o dia a partir do gestão.", true);
          return false;
        } finally {
          state.externalRefreshing = false;
          const btn = $("refreshExternalButton");
          if (btn) { btn.disabled = externalReadOnly(); btn.textContent = "↻ Atualizar do gestão"; }
        }
      }

      /* Baixa/estorno de linha vinculada: confirmação explícita antes,
         servidor idempotente, e erro reverte a tela (nunca finge sucesso). */
      async function settleExternalItem(item, tipo, acao) {
        const label = tipo === "receber" ? "recebimento" : "pagamento";
        const verb = acao === "baixar"
          ? (tipo === "receber" ? "dar baixa como recebido" : "dar baixa como pago")
          : "estornar a baixa";
        const ok = window.confirm(
          `Esta linha veio do gestão. Confirmar ${verb} também no gestão?\n\n` +
          `${item.description || label} · ${formatCentsBR(Core.amountCentsOf(item))}\n\n` +
          "Cancelar não altera nem o levantamento nem o gestão."
        );
        if (!ok) return null;
        const key = `${item.origemLancamentoId}:${acao}`;
        if (state.externalSettling.has(key)) return null;
        state.externalSettling.add(key);
        try {
          const result = await dataSource.settleExternalItem({
            origemLancamentoId: item.origemLancamentoId,
            tipo,
            acao,
            valorCents: Core.amountCentsOf(item),
            metodoBaixa: item.remittanceType === "pix" ? "PIX" : "",
            conta: item.origemConta || ""
          });
          if (!result || result.ok !== true) throw new Error("O gestão não confirmou a baixa.");
          return result;
        } finally {
          state.externalSettling.delete(key);
        }
      }

      function renderExternalSeedInfo() {
        const box = $("externalSeedInfo");
        const button = $("refreshExternalButton");
        const active = hasExternalParcels();
        if (button) {
          button.classList.toggle("hidden", !active);
          button.disabled = !active || externalReadOnly() || state.externalRefreshing;
        }
        if (!box) return;
        box.classList.toggle("hidden", !active);
        if (!active || !state.draft) { box.innerHTML = ""; return; }
        const company = state.draft.companies[state.activeCompany] || {};
        const parts = [];
        if (Number.isSafeInteger(company.externalBalanceCents)) {
          const divergence = company.externalBalanceCents - Core.balanceCentsOf(company);
          parts.push(`<strong>Saldo do gestão:</strong> ${formatCentsBR(company.externalBalanceCents)}${company.externalBalanceSourceLabel ? ` (${escapeHTML(company.externalBalanceSourceLabel)})` : ""}${divergence ? ` · <strong>divergência de ${formatCentsBR(divergence)}</strong> para o saldo confirmado` : " · igual ao saldo confirmado"}`);
        }
        if (Number.isSafeInteger(company.externalForecastCents)) {
          parts.push(`<strong>Previsão do gestão:</strong> ${formatCentsBR(company.externalForecastCents)}${company.externalForecastLabel ? ` (${escapeHTML(company.externalForecastLabel)})` : ""} — informativa, não soma de novo nos dois saldos do levantamento`);
        }
        if (company.externalGeneratedAtISO) {
          parts.push(`Atualizado do gestão em ${escapeHTML(formatBalanceUpdatedLabel(company.externalGeneratedAtISO))}`);
        }
        const warnings = Array.isArray(company.externalWarnings) ? company.externalWarnings : [];
        box.innerHTML = parts.length || warnings.length
          ? `${parts.map((part) => `<span>${part}</span>`).join("")}${warnings.map((w) => `<span class="external-seed-warning">⚠️ ${escapeHTML(w)}</span>`).join("")}`
          : "<span>Parcelas, saldo e previsão vêm do que está lançado no gestão. Use “Atualizar do gestão” para montar o dia sem duplicar.</span>";
      }
      /* Totais em reais derivados de centavos inteiros (compatibilidade com
         as telas existentes, sem soma em float). */
      function paymentTotals(company) {
        const summary = companyFinance(company);
        const reais = (cents) => cents / 100;
        return {
          payable: reais(summary.payableCents),
          paid: reais(summary.paidCents),
          authorized: reais(summary.authorizedCents),
          authorizedOrPaid: reais(summary.authorizedCents + summary.paidCents),
          pending: reais(summary.pendingCents),
          forecastOutflow: reais(summary.pendingCents),
          open: reais(summary.openStatusCents),
          openForBalance: reais(summary.openForBalanceCents),
          paidAfterBalanceUpdate: reais(summary.paidAfterBalanceUpdateCents),
          paidAlreadyDebited: reais(summary.paidAlreadyDebitedCents),
          receipts: reais(summary.receiptsCents),
          afterOpen: reais(summary.afterOpenCents),
          projected: reais(summary.projectedCents),
          summary
        };
      }

      function paymentRemittanceType(payment) {
        const id = payment && payment.remittanceType;
        if (id && getRemittanceMethodConfig(id)) return id;
        if (id === PENDING_METHOD_ID) return PENDING_METHOD_ID;
        const legacy = String((payment && payment.remittance) || "");
        if (/pendente/i.test(legacy)) return PENDING_METHOD_ID;
        if (/remessa\s*_?\s*pix/i.test(legacy) && getRemittanceMethodConfig("pix")) return "pix";
        if (/gestao|gestão/i.test(legacy) && getRemittanceMethodConfig("gestao")) return "gestao";
        if (/remessa/i.test(legacy) && getRemittanceMethodConfig("standard")) return "standard";
        if (/manual/i.test(legacy) && getRemittanceMethodConfig("manual")) return "manual";
        return PENDING_METHOD_ID;
      }

      function paymentRemittanceDate(payment) {
        if (payment.remittanceDate) return payment.remittanceDate;
        const legacyDate = String(payment.remittance || "").match(/(\d{2})[./-](\d{2})[./-](\d{4})/);
        if (legacyDate) return `${legacyDate[3]}-${legacyDate[2]}-${legacyDate[1]}`;
        const isoDate = String(payment.remittance || "").match(/(\d{4})-(\d{2})-(\d{2})/);
        return isoDate ? isoDate[0] : "";
      }

      /* Lançamento manual indica como o Master paga, no formato exato
         do Thiago (13/12/2026): "📝 Lançamento Manual - Por Pix" ou
         "📝 Lançamento Manual - Por Boleto". Sem tipo escolhido
         (Fila Lanç.), não inventa sufixo. */
      function manualTypeSuffix(payment) {
        if (paymentRemittanceType(payment) !== "manual") return "";
        const manualType = String((payment && payment.manualType) || "").trim();
        if (/^pix$/i.test(manualType)) return " - Por Pix";
        if (/^boleto$/i.test(manualType)) return " - Por Boleto";
        return "";
      }

      function remittanceLabel(payment) {
        const type = paymentRemittanceType(payment);
        if (isPendingMethod(type)) return PENDING_METHOD_LABEL;
        const cfg = getRemittanceMethodConfig(type);
        if (!cfg) return type || "|";
        const base = cfg.label.replace(/^[^\p{L}\p{N}]+/u, "").trim() || cfg.label;
        if (!cfg.requiresDate) return base + manualTypeSuffix(payment);
        const date = paymentRemittanceDate(payment);
        return `${base}${date ? ` - ${dateShort(date)}` : ""}`;
      }

      /* Método registrado aparece no relatório mesmo quando a
         situação não exige método (ex.: retorno sincronizado marca
         Remessa + data e Autorizado/Pago — Thiago quer ver qual
         remessa foi selecionada, fora do Pendente). Sem método
         registrado e situação que não exige: continua não se aplica. */
      function paymentShowsRemittance(payment) {
        if (statusRequiresRemittance(payment.status)) return true;
        const type = paymentRemittanceType(payment);
        return !isPendingMethod(type) && Boolean(getRemittanceMethodConfig(type));
      }

      /* Grupo da tela: dia + situação + método no banco (+ Pix/Boleto
         do manual, + data da remessa quando o método pede data).
         É a mesma separação do WhatsApp/PDF: cada grupo fecha com a
         sua linha de subtotal, separando do grupo seguinte. */
      function paymentGroupKey(payment) {
        const date = payment.dueDate || "";
        if (!paymentShowsRemittance(payment)) return `${date}__${payment.status}__none`;
        const type = paymentRemittanceType(payment) || "";
        const remDate = methodRequiresDate(type) ? paymentRemittanceDate(payment) : "";
        return `${date}__${payment.status}__${type}${manualTypeSuffix(payment)}__${remDate}`;
      }

      /* Botão interativo Salvar/Atualizar/Salvo: o estado vem da
         comparação com o histórico gravado, nunca do autosave do
         rascunho. Salvo desabilitado; novo Salvar; já salvo com
         alteração Atualizar. Mesmo tamanho/posição nos três. */
      function refreshSaveButton() {
        const button = $("saveReportButton");
        if (!button || !state.draft) return state.saveButtonState;
        let result;
        try {
          result = Core.saveButtonState(
            state.draft, readHistoryReports(), reportStatusKind);
        } catch (error) {
          console.warn("Falha ao conferir estado do botão de salvar:", error);
          result = { state: state.draft.id ? "update" : "save", pending: true };
        }
        state.saveButtonState = result.state;
        const visual = {
          saved: { icon: "✓", label: "Salvo",
            title: "Tudo salvo no histórico — nenhuma alteração pendente" },
          save: { icon: "💾", label: "Salvar",
            title: "Salvar este levantamento no histórico" },
          update: { icon: "↻", label: "Atualizar",
            title: "Há alteração pendente — atualizar o levantamento no histórico" }
        }[result.state];
        button.dataset.saveState = result.state;
        button.classList.toggle("is-saved", result.state === "saved");
        button.classList.toggle("is-save", result.state === "save");
        button.classList.toggle("is-update", result.state === "update");
        button.disabled = result.state === "saved" || state.savingReport;
        button.setAttribute("aria-disabled", button.disabled ? "true" : "false");
        button.title = state.savingReport ? "Salvando no histórico…" : visual.title;
        button.innerHTML =
          `<span class="save-button-icon" aria-hidden="true">${visual.icon}</span>` +
          `<span class="save-button-label">${visual.label}</span>`;
        return result.state;
      }

      /* Prepara o saldo anterior disponível da semana do rascunho
         sem aplicar desticado. Tique já salvo reaplica; ajuste
         depois do tique e saldo real digitado nunca são
         sobrescritos por esta conferência. */
      function prepareDraftPreviousBalances(draft = state.draft) {
        if (!draft || !Array.isArray(draft.companies)) return [];
        draft.companies.forEach((company) =>
          Core.normalizePreviousBalanceChoice(company));
        const weekKey = Core.isJoinedWeeksReport(draft)
          ? Core.reportWeekKeysOf(draft)[0]
          : draftAnchorWeekKey(draft);
        if (!weekKey) return [];
        const previous = previousWeekReportFor(weekKey, draft);
        const separated = Core.applySeparateWeekBalance(
          draft, previous, reportStatusKind);
        draft.companies = separated.report.companies;
        return separated.decisions;
      }

      /* Salvamento automático do rascunho (histórico só ao clicar
         em Salvar/Atualizar). O botão é conferido na hora da
         alteração e de novo depois do autosave: rascunho salvo
         nunca vira "Salvo" se o histórico ainda não tem a versão. */
      function scheduleAutoSave() {
        clearTimeout(state.autoSaveTimer);
        const buttonState = refreshSaveButton();
        const indicator = $("autoSaveIndicator");
        if (indicator) {
          indicator.textContent = buttonState === "saved"
            ? "✓ Salvo no histórico"
            : "✏️ Alterações não salvas no histórico";
        }
        state.autoSaveTimer = setTimeout(() => {
          try {
            readMetadata();
            const result = storageSet(AUTOSAVE_KEY, JSON.stringify(state.draft));
            const now = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
            Promise.resolve(result).then((ok) => {
              const currentState = refreshSaveButton();
              const el = $("autoSaveIndicator");
              if (el && ok !== false) {
                el.textContent = currentState === "saved"
                  ? "✓ Salvo no histórico"
                  : `⚡ Rascunho salvo às ${now} (histórico só ao clicar em ${currentState === "update" ? "Atualizar" : "Salvar"})`;
              }
            });
          } catch (e) {
            reportStorageFailure(e);
            refreshSaveButton();
          }
        }, 600);
      }

      function loadAutoSavedDraft() {
        try {
          const raw = storageGet(AUTOSAVE_KEY);
          if (!raw) return null;
          const parsed = JSON.parse(raw);
          if (parsed && Array.isArray(parsed.companies)) return parsed;
        } catch (e) {
          console.warn("Falha ao recuperar rascunho salvo:", e);
        }
        return null;
      }

      /* Processamento OCR */
      function normalizeText(value) {
        return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      }

      /* Campo de detalhes: dois espaços seguidos viram " | " na hora,
         sem precisar digitar o separador; ao sair do campo, o texto é
         normalizado (sem duplicar "|" digitado na mão). */
      function bindDetailSeparator(input, onCommit) {
        if (!input) return;
        /* texto completo no título: a caixa corta a exibição pela
           largura, mas o dado inteiro fica visível ao passar o
           mouse e ao editar — nada é truncado */
        input.title = input.value || "";
        input.addEventListener("input", () => {
          input.title = input.value || "";
          const value = input.value;
          if (/[^\s|] {2}$/.test(value)) {
            input.value = value.replace(/ {2}$/, " | ");
          }
        });
        input.addEventListener("blur", () => {
          const normalized = Core.normalizeDetailSeparators(input.value);
          if (normalized !== input.value) input.value = normalized;
          input.title = input.value || "";
          if (onCommit) onCommit();
        });
      }

      /* Garante Fornecedor/Histórico separados no item (registro antigo
         com "|" manual abre dividido no primeiro "|") e mantém
         description sempre montada "Fornecedor | Histórico" para tela,
         WhatsApp, cartão, PDF, Excel, backup e deduplicação. */
      function ensureDetailParts(item) {
        if (!item) return item;
        if (typeof item.supplier !== "string" || typeof item.history !== "string") {
          const parts = Core.splitDetailParts(item.description || "");
          if (typeof item.supplier !== "string") item.supplier = parts.supplier;
          if (typeof item.history !== "string") item.history = parts.history;
        }
        item.description = Core.composeDetail(item.supplier, item.history);
        return item;
      }

      function parseBrazilianAmount(value) {
        let text = String(value || "").trim();
        /* Vírgula dos centavos lida como ponto: "1.636,40" vira
           "1.636.40" — o último ponto é o decimal. */
        if (/^-?\d{1,3}(?:\.\d{3})+\.\d{1,2}$/.test(text)) {
          const lastDot = text.lastIndexOf(".");
          text = text.slice(0, lastDot).replace(/\./g, "") + "," + text.slice(lastDot + 1);
        } else if (/^-?\d{1,3}(?:\.\d{3})+\d{2}$/.test(text)) {
          /* Vírgula perdida, ponto de milhar mantido: "1.63640"
             é 1.636,40 — os dois últimos dígitos são os centavos. */
          const sign = text.startsWith("-") ? "-" : "";
          const digits = text.replace(/[-.]/g, "");
          text = sign + digits.slice(0, -2) + "," + digits.slice(-2);
        }
        const cents = Core.parseMoneyToCents(text, { ocr: true });
        return cents === null ? null : cents / 100;
      }

      function companyMovementDates(company) {
        return [
          ...((company && company.payments) || []).map((payment) => payment.dueDate),
          ...getCompanyReceipts(company || {}).map((receipt) => receipt.date)
        ].filter((date) => Core.isValidISODate(date));
      }

      /* Período automático (regra do Thiago, 21/12/2026): semana útil
         de segunda a sexta, data inicial no dia atual (terça começa
         terça) e data final na sexta-feira — com ou sem lançamento.
         Relatório aberto de outra semana segue a semana dele, não a
         de hoje: semana que vem abre de segunda a sexta dela, e
         semana já passada abre de segunda a sexta da semana passada
         à qual o relatório pertencia (_reportWeekKey, gravado ao
         abrir; rascunho novo, sem âncora, segue a semana atual).
         Só sincroniza a empresa do rascunho atual — histórico/backup
         não é reescrito e lançamento de dia já passado da semana
         continua salvo (o salvamento grava o rascunho inteiro).
         Ajuste manual nas datas marca periodManual e a regra para de
         mexer até ele tocar em "Período automático", que volta para
         a semana do relatório aberto; as caixas ficam sempre abertas
         para alterar. */
      function autoAdjustCompanyPeriod(company) {
        if (!company || company.periodManual === true) return false;
        if (!state.draft || !state.draft.companies.includes(company)) return false;
        /* Semanas juntas: o período cobre as semanas juntas e o
           automático de uma semana só não encolhe o conjunto. */
        if (Core.isJoinedWeeksReport(state.draft)) {
          company.startDate = state.draft.startDate;
          company.endDate = state.draft.endDate;
          company.periodManual = true;
          return false;
        }
        const auto = Core.isValidISODate(state.draft._reportWeekKey)
          ? Core.autoPeriodForReportWeek(state.draft._reportWeekKey, todayISO())
          : Core.autoPeriodForWeek(todayISO());
        if (!auto) return false;
        const changed = company.startDate !== auto.startDate || company.endDate !== auto.endDate;
        company.startDate = auto.startDate;
        company.endDate = auto.endDate;
        if (state.draft.companies[state.activeCompany] === company) {
          state.draft.startDate = auto.startDate;
          state.draft.endDate = auto.endDate;
          const startInput = $("startDate");
          const endInput = $("endDate");
          if (startInput) startInput.value = auto.startDate;
          if (endInput) endInput.value = auto.endDate;
        }
        return changed;
      }

      function updatePeriodFromOcrRows(rows) {
        const targetCompany = state.draft.companies[state.importCompanyIndex];
        if (!targetCompany) return false;
        const beforeStart = targetCompany.startDate;
        const beforeEnd = targetCompany.endDate;
        autoAdjustCompanyPeriod(targetCompany);
        return targetCompany.startDate !== beforeStart || targetCompany.endDate !== beforeEnd;
      }
      function updatePeriodFromReceiptRows(rows) {
        const targetCompany = state.draft.companies[state.importCompanyIndex];
        if (!targetCompany) return false;
        const beforeStart = targetCompany.startDate;
        const beforeEnd = targetCompany.endDate;
        autoAdjustCompanyPeriod(targetCompany);
        return targetCompany.startDate !== beforeStart || targetCompany.endDate !== beforeEnd;
      }
      function parseReviewAmount(value) {
        const text = String(value).trim();
        if (!text) return null;
        const cents = Core.parseMoneyToCents(text);
        return cents === null ? null : cents / 100;
      }

      /* Valor editado na prévia: amount e amountCents andam juntos.
         O resumo/total leem amountCents (Core.amountCentsOf); se só
         amount mudasse, o resumo ficava com o valor velho do print
         enquanto a caixa mostrava o novo. */
      function setImportRowAmount(row, text) {
        const cents = String(text).trim() === "" ? null : Core.parseMoneyToCents(text);
        row.amountCents = cents;
        row.amount = cents === null ? "" : cents / 100;
        return row.amount;
      }

      function formatReviewAmount(value) {
        if (value === '' || value === null || !Number.isFinite(Number(value))) return '';
        /* Padrão do Thiago: valor sempre com R$ e duas casas,
           "R$ 1.000,00", inclusive na prévia da leitura. */
        return Core.formatMoneyBR(Number(value));
      }

      /* Leitura de print: motor puro do núcleo (core/ocr-print.js).
         Independente da imagem, ele acha a tabela pelo cabeçalho, extrai
         só vencimento/data, valor, descrição e situação e ignora o
         restante — coluna extra de usuário leigo não quebra nem
         contamina o vizinho. Aqui o hospedeiro só entrega as palavras
         do OCR e mostra o diagnóstico na prévia. */
      function parsePrintWords(words, imageWidth, imageHeight, mapping) {
        const engine = typeof LevFinOcrPrint !== "undefined" ? LevFinOcrPrint : null;
        if (!engine || typeof engine.parsePrintWords !== "function") {
          return { rows: [], diagnostics: { found: false, explanation: "O mecanismo de leitura de print não foi carregado. Atualize a página com Ctrl+F5 e tente de novo.", headerText: "", usedColumns: [], ignoredColumns: [], ignoredRows: [], issues: [], mappingOptions: {}, duplicates: [] } };
        }
        const period = state.draft && state.draft.companies[state.importCompanyIndex];
        const referenceYear = period && /^\d{4}/.test(period.endDate || period.startDate || "")
          ? Number((period.endDate || period.startDate).slice(0, 4)) : new Date().getFullYear();
        return engine.parsePrintWords(words, {
          mode: state.importMode === "receipts" ? "receipts" : "payments",
          imageWidth, imageHeight, referenceYear,
          parseMoneyToCents: Core.parseMoneyToCents,
          mapping: mapping || {}
        });
      }

      function ocrFieldLabel(field) {
        const receipts = state.importMode === "receipts";
        return {
          dueDate: receipts ? "Data do recebimento" : "Vencimento",
          amount: receipts ? "Valor a receber" : "Valor",
          description: receipts ? "Cliente / Origem" : "Fornecedor / Histórico",
          supplier: receipts ? "Cliente / Origem" : "Fornecedor",
          history: "Histórico",
          status: "Situação"
        }[field] || field;
      }

      function renderOcrDiagnostics() {
        const box = $("ocrDiagnostics");
        if (!box) return;
        const diag = state.importDiagnostics;
        if (!diag) { box.innerHTML = ""; return; }
        const used = (diag.usedColumns || []).map((col) => `${ocrFieldLabel(col.field)}: “${col.label}”`).join(" · ");
        const ignoredCols = (diag.ignoredColumns || []).map((col) => col.label).filter(Boolean);
        const ignoredRows = diag.ignoredRows || [];
        const issues = diag.issues || [];
        const options = diag.mappingOptions || {};
        const mappingFields = ["dueDate", "amount", "description", "status"]
          .filter((field) => state.importMode !== "receipts" || field !== "status")
          .filter((field) => Array.isArray(options[field]) && options[field].length >= 1);
        const mappingHtml = mappingFields.length ? `
          <div class="ocr-mapping" aria-label="Colunas usadas na leitura">
            <span>Colunas usadas (trocar recalcula a leitura, sem gravar nada):</span>
            ${mappingFields.map((field) => `
              <label>${escapeHTML(ocrFieldLabel(field))}
                <select data-ocr-mapping="${field}">
                  ${options[field].map((label) => `<option value="${escapeHTML(label)}"${(state.importMapping[field] || (diag.usedColumns || []).find((col) => col.field === field)?.label) === label ? " selected" : ""}>${escapeHTML(label)}</option>`).join("")}
                </select>
              </label>`).join("")}
          </div>` : "";
        box.innerHTML = `
          <div class="ocr-diagnostics" role="status">
            <p><strong>O que foi entendido:</strong> ${escapeHTML(diag.explanation || "Tabela localizada.")}${used ? ` Colunas usadas — ${escapeHTML(used)}.` : ""}</p>
            ${ignoredCols.length ? `<p><strong>Ignorado:</strong> colunas ${escapeHTML(ignoredCols.join(", "))}.</p>` : ""}
            ${issues.length ? `<p><strong>Confira:</strong> ${escapeHTML(issues.join(" "))}</p>` : ""}
            ${ignoredRows.length ? `<details class="ocr-ignored-rows"><summary>${ignoredRows.length} linha(s) ignorada(s) — ver motivos</summary><ul>${ignoredRows.map((row) => `<li>${escapeHTML(row.text || "")} — ${escapeHTML(row.reason || "ignorado")}</li>`).join("")}</ul></details>` : ""}
            ${mappingHtml}
          </div>`;
        box.querySelectorAll("[data-ocr-mapping]").forEach((select) => {
          select.addEventListener("change", () => {
            state.importMapping = { ...state.importMapping, [select.dataset.ocrMapping]: select.value };
            if (!state.importWords.length || !state.importImageSize) return;
            const reparsed = parsePrintWords(state.importWords, state.importImageSize.width, state.importImageSize.height, state.importMapping);
            state.importRows = reparsed.rows;
            state.importDiagnostics = reparsed.diagnostics;
            renderOcrPreview();
          });
        });
      }

      function chooseMoreReliableRows(firstRows, secondRows) {
        const engine = typeof LevFinOcrPrint !== "undefined" ? LevFinOcrPrint : null;
        if (engine && typeof engine.mergeOcrRows === "function") {
          return engine.mergeOcrRows(firstRows, secondRows);
        }
        return secondRows.length > firstRows.length ? secondRows : firstRows;
      }
      async function refineOcrAmounts(rows, sourceCanvas, worker) {
        for (let index = 0; index < rows.length; index++) {
          const row = rows[index], crop = row.ocrCrop;
          $("ocrStatus").textContent = `Conferindo linha ${index + 1} de ${rows.length}...`;
          if (!crop || !Number.isFinite(crop.top) || !Number.isFinite(crop.bottom)) continue;
          const padY = Math.max(2, Math.round((crop.bottom - crop.top) * 0.12));
          const sy = Math.max(0, Math.floor(crop.top - padY));
          const bottom = Math.min(sourceCanvas.height, Math.ceil(crop.bottom + padY));
          const sh = bottom - sy;
          if (sh < 2) continue;
          const rowCanvas = document.createElement("canvas");
          rowCanvas.width = sourceCanvas.width; rowCanvas.height = sh;
          rowCanvas.getContext("2d").drawImage(sourceCanvas, 0, sy, sourceCanvas.width, sh, 0, 0, rowCanvas.width, rowCanvas.height);
          try {
            const result = await worker.recognize(rowCanvas, { tessedit_pageseg_mode: "7" }, { blocks: true });
            const amountWords = (result.data.words || []).filter((word) => {
              if (!word.text || !word.bbox) return false;
              const centerX = ((word.bbox.x0 + word.bbox.x1) / 2) / 2;
              return centerX >= crop.amountLeft && centerX < crop.amountRight;
            }).sort((a, b) => a.bbox.x0 - b.bbox.x0);
            const amountText = amountWords.map((word) => word.text).join(" ").trim();
            const candidate = parseBrazilianAmount(amountText);
            if (candidate === null || !Number.isFinite(candidate)) continue;
            const confidence = amountWords.length ? Math.round(amountWords.reduce((sum, word) => sum + (Number(word.confidence) || 0), 0) / amountWords.length) : 0;
            if (confidence < 40) continue;
            /* Regra do Thiago: centavos sempre com 2 dígitos,
               contando da direita para a esquerda. Releitura sem
               separador decimal ("19870"/"19.870") numa coluna em
               que a maioria traz centavos explícitos já é o valor
               em centavos — não é cem vezes maior. */
            const amountToken = (amountText.match(/-?\d[\d.,]*/) || [""])[0].replace(/[.,]+$/, "");
            const columnExplicitRows = rows.filter((item) =>
              /[.,]\d{2}$/.test(((String(item.ocrAmountText || "").match(/-?\d[\d.,]*/) || [""])[0]).replace(/[.,]+$/, "")) ||
              item.amountSeparatorCorrected).length;
            const valuedRows = rows.filter((item) => item.amount !== "" && item.amount !== null && item.amount !== undefined).length;
            let candidateValue = candidate;
            if (!/[.,]\d{1,2}$/.test(amountToken) &&
                (/^-?\d{3,}$/.test(amountToken) || /^-?\d{1,3}(?:\.\d{3})+$/.test(amountToken)) &&
                columnExplicitRows >= 2 &&
                columnExplicitRows >= Math.ceil(Math.max(valuedRows, 1) / 2)) {
              const digits = amountToken.replace(/[-.]/g, "");
              candidateValue = (amountToken.startsWith("-") ? -1 : 1) * Number(digits) / 100;
            }
            const previous = Number(row.amount);
            /* Releitura cem vezes maior/menor que a tabela é
               separador de centavos perdido numa das leituras.
               Quem traz o separador decimal explícito ("1.854,40"
               ou "1.854.40") vence quem veio agrupado sem decimal
               ("185.440"); sem essa diferença, fica a tabela. */
            if (row.amount !== "" && Number.isFinite(previous) && previous > 0 &&
                (Math.abs(candidateValue - previous * 100) <= 0.01 ||
                 Math.abs(candidateValue * 100 - previous) <= 0.01)) {
              const candidateToken = (amountText.match(/-?\d[\d.,]*/) || [""])[0].replace(/[.,]+$/, "");
              const tableToken = (String(row.ocrAmountText || "").match(/-?\d[\d.,]*/) || [""])[0].replace(/[.,]+$/, "");
              const candidateExplicit = /[.,]\d{2}$/.test(candidateToken) ||
                /^-?\d{1,3}(?:\.\d{3})+\d{2}$/.test(candidateToken);
              const tableExplicit = /[.,]\d{2}$/.test(tableToken) ||
                Boolean(row.amountSeparatorCorrected);
              if (candidateExplicit && !tableExplicit) {
                row.amount = Math.round(candidateValue * 100) / 100;
                row.amountCents = Math.round(candidateValue * 100);
                row.ocrAmountMissing = false;
                row.issues = (row.issues || []).filter((issue) =>
                  !/sem separador de centavos/.test(issue));
              }
              continue;
            }
            if (row.amount === "" || !Number.isFinite(previous)) {
              /* Releitura agrupada sem separador ("163640") numa
                 coluna em que a maioria traz centavos explícitos:
                 os dígitos são os centavos, não o valor cem vezes
                 maior. */
              const groupedCandidate = /^\d{4,}$/.test(amountText.trim()) ||
                /^\d{1,3}(?:\.\d{3})+$/.test(amountText.trim());
              const explicitRows = rows.filter((item) =>
                /[.,]\d{2}$/.test(((String(item.ocrAmountText || "").match(/-?\d[\d.,]*/) || [""])[0]).replace(/[.,]+$/, "")) ||
                item.amountSeparatorCorrected).length;
              const filled = candidateValue;
              row.amount = Math.round(filled * 100) / 100;
              row.amountCents = Math.round(filled * 100);
              row.confidence = Math.min(100, row.confidence + (row.ocrAmountMissing ? 25 : 0));
              row.ocrAmountMissing = false;
            } else if (Math.abs(previous - candidateValue) <= 0.01) {
              row.amount = Math.round(candidateValue * 100) / 100;
              row.amountCents = Math.round(candidateValue * 100);
            } else if (confidence >= row.amountConfidence + 6) {
              row.amount = Math.round(candidateValue * 100) / 100;
              row.amountCents = Math.round(candidateValue * 100);
              row.amountConfidence = confidence;
            } else if (row.amountConfidence >= confidence + 6) {
              // Keep the full-table value when its amount cell was read more clearly.
            } else {
              row.ocrAmountOriginal = previous;
              row.ocrAmountSuggestion = candidateValue;
              row.amount = "";
              row.amountCents = null;
              row.confidence = Math.min(row.confidence, 60);
              row.amountConflict = true;
            }
          } catch (error) { console.warn("A releitura da linha falhou; mantendo os valores reconhecidos na tabela.", error); }
        }
        return rows;
      }
      function loadOcrLibrary() {
        if (window.Tesseract) return Promise.resolve(window.Tesseract);
        return new Promise((resolve, reject) => {
          const script = document.createElement("script");
          script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
          script.integrity = "sha256-qOKZGNCYsrBuEBK9rv+0rsBEXF1WVHCQI+C9H0QqgOg=";
          script.crossOrigin = "anonymous";
          script.async = true;
          script.onload = () => {
            if (window.Tesseract) resolve(window.Tesseract);
            else reject(new Error("O mecanismo de leitura da imagem não foi carregado corretamente."));
          };
          script.onerror = () => reject(new Error("Não foi possível carregar o OCR. Verifique a conexão à internet e tente novamente."));
          document.head.appendChild(script);
        });
      }

      async function getOcrWorker() {
        if (state.ocrWorker) return state.ocrWorker;
        if (!state.ocrWorkerPromise) {
          state.ocrWorkerPromise = loadOcrLibrary().then((tesseract) => tesseract.createWorker("por", 1, {
            gzip: false,
            workerPath: "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js",
            corePath: "https://cdn.jsdelivr.net/npm/tesseract.js-core@5.0.0",
            // O hospedeiro pode indicar onde mora o por.traineddata
            // (no gestão, dentro do submodule); sem indicação, vale a
            // base da página, como no GitHub Pages.
            langPath: new URL(
              typeof dataSource.capabilities.ocrLangPath === "string" && dataSource.capabilities.ocrLangPath
                ? dataSource.capabilities.ocrLangPath
                : "./",
              document.baseURI
            ).href,
            logger: (progress) => {
              if (!progress || !Number.isFinite(progress.progress)) return;
              $("ocrProgress").value = progress.progress;
              $("ocrStatus").textContent = progress.status === "recognizing text"
                ? `Lendo imagem… ${Math.round(progress.progress * 100)}%`
                : "Preparando OCR em português…";
            }
          })).then((worker) => {
            state.ocrWorker = worker;
            return worker;
          }).catch((error) => {
            state.ocrWorkerPromise = null;
            throw error;
          });
        }
        return state.ocrWorkerPromise;
      }

      async function processScreenshot(file) {
        if (!file || !file.type.startsWith("image/")) throw new Error("Selecione um arquivo de imagem válido.");
        if (file.size > 20 * 1024 * 1024) throw new Error("A imagem deve ter até 20 MB.");
        state.importCompanyIndex = state.activeCompany;
        state.importRows = [];
        state.importMode = state.importMode || "payments";
        state.ocrFilterText = "";
        if ($("ocrFilterInput")) $("ocrFilterInput").value = "";
        $("ocrReview").classList.add("hidden");
        $("ocrProgress").classList.remove("hidden");
        $("ocrProgress").value = 0;
        $("selectScreenshotButton").disabled = true;
        $("ocrStatus").textContent = "Abrindo print…";

        let bitmap;
        try {
          bitmap = await createImageBitmap(file);
          const requestedScale = Math.min(3, Math.max(1.7, 3000 / bitmap.width));
          const pixelLimitScale = Math.sqrt(12000000 / (bitmap.width * bitmap.height));
          const scale = Math.min(requestedScale, pixelLimitScale);
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(bitmap.width * scale);
          canvas.height = Math.round(bitmap.height * scale);
          const context = canvas.getContext("2d", { willReadFrequently: true });
          if (!context) throw new Error("Não foi possível preparar a imagem para leitura.");
          context.fillStyle = "#fff";
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.imageSmoothingEnabled = true;
          context.imageSmoothingQuality = "high";
          context.filter = "contrast(1.12)";
          context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          context.filter = "none";
          bitmap.close();
          bitmap = null;

          const worker = await getOcrWorker();
          $("ocrStatus").textContent = "Identificando colunas e linhas financeiras…";
          const result = await worker.recognize(canvas, { preserve_interword_spaces: "1" }, { blocks: true });
          const words = result.data.words || [];
          state.importWords = words;
          state.importImageSize = { width: canvas.width, height: canvas.height };
          state.importMapping = {};
          let parsed = parsePrintWords(words, canvas.width, canvas.height, state.importMapping);
          state.importRows = parsed.rows;
          state.importDiagnostics = parsed.diagnostics;
          const needsSecondPass = !state.importRows.length || state.importRows.some((row) => !row.dueDate || row.amount === "" || !row.description || (state.importMode !== "receipts" && !row.status) || row.confidence < 80);
          if (needsSecondPass) {
            $("ocrStatus").textContent = "Conferindo campos não reconhecidos…";
            /* Segunda passada em tons de cinza com contraste forte:
               selo de situação branco em caixa colorida ("A pagar"
               no azul) lê melhor assim; a fusão campo a campo fica
               com a melhor leitura de cada passada. */
            const grayCanvas = document.createElement("canvas");
            grayCanvas.width = canvas.width;
            grayCanvas.height = canvas.height;
            const grayContext = grayCanvas.getContext("2d");
            grayContext.fillStyle = "#fff";
            grayContext.fillRect(0, 0, grayCanvas.width, grayCanvas.height);
            grayContext.filter = "grayscale(1) contrast(1.45)";
            grayContext.drawImage(canvas, 0, 0);
            grayContext.filter = "none";
            const secondPass = await worker.recognize(grayCanvas, { tessedit_pageseg_mode: "6", preserve_interword_spaces: "1" }, { blocks: true });
            const secondWords = secondPass.data.words || [];
            const secondParsed = parsePrintWords(secondWords, canvas.width, canvas.height, state.importMapping);
            const mergedRows = chooseMoreReliableRows(state.importRows, secondParsed.rows);
            if (mergedRows !== state.importRows || secondParsed.rows.length > state.importRows.length) {
              state.importWords = secondWords;
              state.importDiagnostics = secondParsed.diagnostics;
            }
            state.importRows = mergedRows;
          }
          state.importRows = await refineOcrAmounts(state.importRows, canvas, worker);
          const periodUpdated = false;
          if (!state.importRows.length) {
            const explanation = state.importDiagnostics && state.importDiagnostics.explanation;
            throw new Error(explanation || "Não achei uma tabela de lançamentos neste print. Tente outra imagem, com as linhas legíveis.");
          }
          renderOcrPreview();
          $("ocrReview").classList.remove("hidden");
          const companyName = state.draft.companies[state.importCompanyIndex].name;
          $("ocrStatus").textContent = `${state.importRows.length} ${state.importMode === "receipts" ? "recebimento(s)" : "lançamento(s)"} lido(s) para ${companyName}. Confira e confirme para importar; cancelar não altera nada.`;
        } finally {
          if (bitmap) bitmap.close();
          $("ocrProgress").classList.add("hidden");
          $("selectScreenshotButton").disabled = false;
          $("screenshotInput").value = "";
        }
      }

      function existingForImport() {
        const company = state.draft && state.draft.companies[state.importCompanyIndex];
        if (!company) return [];
        return state.importMode === "receipts"
          ? getCompanyReceipts(company).map((receipt) => ({ ...receipt, dueDate: receipt.date }))
          : (company.payments || []);
      }

      function importClassifications() {
        return Core.classifyImportRows(state.importRows, existingForImport(), state.importMode !== "receipts");
      }

      function renderOcrPreview() {
        const term = normalizeText(state.ocrFilterText);
        const visibleRows = state.importRows
          .map((row, originalIndex) => ({ row, originalIndex }))
          .filter(({ row }) => !term || normalizeText(`${row.description || ""} ${row.dueDate || ""} ${row.amount || ""}`).includes(term))
          .sort((a, b) => sortRows(a.row, b.row, state.ocrSort));

        const isReceiptImport = state.importMode === "receipts";
        const classifications = importClassifications();
        renderOcrDiagnostics();
        $("ocrRows").innerHTML = visibleRows.map(({ row, originalIndex }, displayIndex) => {
          const confidence = row.confidence < 75 ? "Leitura baixa | confira com atenção" : `Confiança ${row.confidence}%`;
          const confidenceClass = row.confidence < 75 ? "import-confidence low" : "import-confidence";
          const classification = classifications[originalIndex] || { kind: "new", source: "" };
          const duplicateNote = classification.kind === "exact"
            ? `<div class="import-duplicate-note exact">
                <strong>⛔ Duplicado — ${classification.source === "print" ? "repetido dentro do próprio print" : "já existe este lançamento"}.</strong>
                <span>Não será importado ao confirmar, para não lançar em duplicidade.</span>
                <label class="import-force-duplicate"><input type="checkbox" data-import-force="${originalIndex}"${row.forceDuplicate ? " checked" : ""}> Incluir mesmo assim (lançamento legítimo repetido)</label>
              </div>`
            : classification.kind === "similar"
              ? `<div class="import-duplicate-note similar"><strong>⚠️ Parecido com ${classification.source === "print" ? "outra linha do print" : "lançamento já existente"} — confira.</strong><span>Mesmo valor e fornecedor/cliente com data próxima. Não bloqueia: entra ao confirmar se estiver certo.</span></div>`
              : "";

          return `<article class="import-row${classification.kind === "exact" && !row.forceDuplicate ? " import-row-duplicate" : ""}" data-import-row="${originalIndex}">
            <div class="import-row-heading">
              <span>${isReceiptImport ? "Recebimento" : "Lançamento"} ${displayIndex + 1}</span>
              <div class="import-row-heading-actions">
                <span class="${confidenceClass}">${confidence}</span>
                <button class="action-btn-sm delete" type="button" data-import-remove="${originalIndex}" title="Excluir este lançamento" aria-label="Excluir lançamento ${displayIndex + 1}">✕</button>
              </div>
            </div>
            ${duplicateNote}
            <div class="import-fields">
              <div class="import-field import-field-date">
                <label>${isReceiptImport ? "Data do recebimento" : "Vencimento"}</label>
                <input type="date" class="${row.dueDate ? "" : "ocr-field-missing"}" data-import-field="dueDate" value="${escapeHTML(row.dueDate)}">
              </div>
              <div class="import-field import-field-amount">
                <label>Valor (R$)</label>
                <input type="text" inputmode="numeric" placeholder="R$ 0,00" class="${row.amount === "" ? "ocr-field-missing" : ""}" data-import-field="amount" value="${escapeHTML(formatReviewAmount(row.amount))}">
                ${row.amountConflict ? `<small class="import-conflict-hint">Tabela: ${escapeHTML(formatReviewAmount(row.ocrAmountOriginal))} | releitura: ${escapeHTML(formatReviewAmount(row.ocrAmountSuggestion))}</small>` : ""}
              </div>
              <div class="import-field import-field-supplier">
                <label>${isReceiptImport ? "Cliente / Origem" : "Fornecedor"}</label>
                <input type="text" maxlength="300" class="${ensureDetailParts(row).supplier ? "" : "ocr-field-missing"}" data-import-field="supplier" title="${escapeHTML(row.supplier || "")}" value="${escapeHTML(row.supplier || "")}">
              </div>
              <div class="import-field import-field-history">
                <label>Histórico</label>
                <input type="text" maxlength="300" data-import-field="history" title="${escapeHTML(row.history || "")}" value="${escapeHTML(row.history || "")}">
              </div>
              ${isReceiptImport ? `<div class="import-field import-field-status">
                <label>Confirmado</label>
                <label class="receipt-confirmed"><input type="checkbox" data-import-field="confirmed"${row.confirmed ? " checked" : ""}> Recebimento confirmado</label>
              </div>` : `<div class="import-field import-field-status">
                <label>Situação</label>
                <select data-import-field="status" class="${row.status ? "" : "ocr-field-missing"}">
                  <option value=""${!row.status ? " selected" : ""}>⚠️ Confirme a situação</option>
                  ${statusOptionsHTML(row.status)}
                </select>
                ${row.statusFromDebAut ? `<small class="import-assumed-hint">Autorizado pelo DEB. AUT. do histórico (já autorizado no banco e agendado) — pode trocar.</small>` : row.statusAssumed ? `<small class="import-assumed-hint">Assumido: A Autorizar (situação não veio legível no print) — pode trocar.</small>` : ""}
              </div>`}
            </div>
            ${Array.isArray(row.issues) && row.issues.length ? `<p class="import-row-issues">Confira: ${escapeHTML(row.issues.join(" "))}</p>` : ""}
          </article>`;
        }).join("");

        renderOcrSummary();
        if (!visibleRows.length) {
          $("ocrRows").innerHTML = '<div class="table-empty">Nenhum lançamento corresponde ao filtro.</div>';
        }
        $("ocrRows").querySelectorAll("[data-import-remove]").forEach((button) => {
          button.addEventListener("click", () => {
            const index = Number(button.dataset.importRemove);
            state.importRows.splice(index, 1);
            renderOcrPreview();
            if (!state.importRows.length) {
              $("ocrReview").classList.add("hidden");
              $("ocrStatus").textContent = "Todos os lançamentos da leitura foram removidos.";
            }

          });
        });

        $("ocrRows").querySelectorAll("[data-import-force]").forEach((input) => {
          input.addEventListener("change", () => {
            state.importRows[Number(input.dataset.importForce)].forceDuplicate = input.checked;
            renderOcrPreview();
          });
        });

        $("ocrRows").querySelectorAll("[data-import-field]").forEach((input) => {
          if (input.dataset.importField === "dueDate") input.dataset.dateInitial = input.value || "";
          const update = (event = {}) => {
            const card = input.closest("[data-import-row]");
            const index = Number(card.dataset.importRow);
            const field = input.dataset.importField;
            if (field === "amount") {
              setImportRowAmount(state.importRows[index], input.value);
            } else if (field === "confirmed") state.importRows[index].confirmed = input.checked;
            else if (field === "supplier" || field === "history") {
              ensureDetailParts(state.importRows[index]);
              state.importRows[index][field] = event.type === "blur" ? Core.normalizeDetailSeparators(input.value) : input.value;
              if (event.type === "blur") input.value = state.importRows[index][field];
              state.importRows[index].description = Core.composeDetail(state.importRows[index].supplier, state.importRows[index].history);
            }
            else state.importRows[index][field] = input.value;
            if (field === "dueDate" && methodRequiresDate(state.importRows[index].remittanceType)) {
              state.importRows[index].remittanceDate = input.value;
              const remittanceDateInput = card.querySelector('[data-import-field="remittanceDate"]');
              if (remittanceDateInput) remittanceDateInput.value = input.value;
            }
            if (field === "status") {
              renderOcrPreview();
              return;
            }

            const needsValue = ["dueDate", "amount", "supplier", "status"].includes(field);
            input.classList.toggle("ocr-field-missing", needsValue && !input.value);
            renderOcrSummary();
          };
          input.addEventListener("input", update);
          input.addEventListener("change", update);
          if (["amount", "supplier", "history"].includes(input.dataset.importField)) {
            input.addEventListener("change", () => renderOcrPreview());
          }
          /* Data da prévia: grava no change e reorganiza ao sair da
             caixa. Picker nativo dispara change sem blur posterior:
             agenda a reorganização e só executa se a caixa já não
             estiver focada (nunca destrói a caixa digitando). Enter
             sai da caixa e reorganiza pelo blur. */
          if (input.dataset.importField === "dueDate") {
            const regroupOcrDate = (event = {}) => {
              if ((input.value || "") === (input.dataset.dateInitial || "")) return;
              if (input.dataset.dateRegroupedFor === (input.value || "")) return;
              input.dataset.dateRegroupedFor = input.value || "";
              update(event);
              renderOcrPreview();
            };
            input.addEventListener("blur", regroupOcrDate);
            input.addEventListener("change", () => {
              setTimeout(() => {
                if (document.activeElement !== input) regroupOcrDate({ type: "change" });
              }, 0);
            });
            input.addEventListener("keydown", (event) => {
              if (event.key === "Enter") { event.preventDefault(); input.blur(); }
            });
          }
          if (input.dataset.importField === "supplier" || input.dataset.importField === "history") {
            bindDetailSeparator(input, () => update({ type: "blur" }));
          }
          if (input.dataset.importField === "amount") {
            input.addEventListener("blur", () => {
              const index = Number(input.closest("[data-import-row]").dataset.importRow);
              const parsedAmount = setImportRowAmount(state.importRows[index], input.value);
              input.value = parsedAmount === "" ? "" : formatReviewAmount(parsedAmount);
              renderOcrSummary();
            });
          }
        });
      }

      function sortRows(a, b, sort) {
        if (sort === "amount-desc" || sort === "amount-asc") {
          const direction = sort === "amount-desc" ? -1 : 1;
          return (Core.amountCentsOf(a) - Core.amountCentsOf(b)) * direction;
        }
        if (sort === "description-asc") return String(a.description || "").localeCompare(String(b.description || ""), "pt-BR");
        const direction = sort === "date-desc" ? -1 : 1;
        return String(a.dueDate || "").localeCompare(String(b.dueDate || "")) * direction;
      }

      function renderOcrSummary() {
        const summary = $("ocrSummary");
        if (!summary) return;
        const isReceiptImport = state.importMode === "receipts";
        const groups = new Map();
        let totalCents = 0;
        const classifications = importClassifications();
        state.importRows.forEach((row, index) => {
          if (classifications[index] && classifications[index].kind === "exact" && row.forceDuplicate !== true) return;
          const cents = Core.amountCentsOf(row);
          if (!Number.isFinite(cents) || cents < 0 || row.amount === "") return;
          const date = row.dueDate || "";
          groups.set(date, (groups.get(date) || 0) + cents);
          totalCents += cents;
        });
        const company = state.draft && state.draft.companies[state.importCompanyIndex];
        const bankBalanceCents = Core.balanceCentsOf(company || {});
        let remainingCents = bankBalanceCents;
        const dateRows = [...groups.entries()]
          .sort(([dateA], [dateB]) => dateA.localeCompare(dateB))
          .map(([date, dateTotalCents]) => {
            remainingCents += isReceiptImport ? dateTotalCents : -dateTotalCents;
            return `
            <div class="ocr-summary-date">
              <div>
                <span>${date ? `${isReceiptImport ? "Recebimentos de" : "Vencimentos de"} ${escapeHTML(dateBR(date))}` : "Data não informada"}</span>
                <strong>Total da data: ${formatCentsBR(dateTotalCents)}</strong>
              </div>
              <strong class="${remainingCents < 0 ? "money-negative" : ""}">${isReceiptImport ? "Saldo após recebimentos" : "Saldo após desconto"}: ${formatCentsBR(remainingCents)}</strong>
            </div>`;
          }).join("");
        const duplicateCount = classifications.filter((item, index) => item.kind === "exact" && state.importRows[index].forceDuplicate !== true).length;
        const similarCount = classifications.filter((item) => item.kind === "similar").length;
        summary.innerHTML = `
          ${duplicateCount ? `<p class="ocr-duplicates-note">⛔ ${duplicateCount} linha(s) duplicada(s) marcada(s) na prévia — não entram ao confirmar nem nos totais abaixo, salvo se você marcar "Incluir mesmo assim".</p>` : ""}
          ${similarCount ? `<p class="ocr-similar-note">⚠️ ${similarCount} linha(s) parecida(s) com lançamento existente — confira; não bloqueia a importação.</p>` : ""}
          <div class="ocr-summary-heading">
            <div>
              <strong>Resumo da conferência por data</strong>
              <span>Os valores são atualizados enquanto você corrige os campos.</span>
            </div>
            <span>${Core.isPreAppliedBalance(company) ? Core.balanceOriginLabel(company) : "Saldo bancário atual"}: <strong>${formatCentsBR(bankBalanceCents)}</strong></span>
          </div>
          <div class="ocr-summary-dates">${dateRows || '<div class="ocr-summary-empty">Informe valores válidos para visualizar o resumo.</div>'}</div>
          <div class="ocr-summary-totals">
            <span>Total final <strong>${formatCentsBR(totalCents)}</strong></span>
            <span class="${remainingCents < 0 ? "money-negative" : ""}">${isReceiptImport ? "Saldo projetado com estes recebimentos" : "Saldo após todos os descontos"} <strong>${formatCentsBR(remainingCents)}</strong></span>
          </div>`;
      }

      function importOcrRows() {
        if (state.importCompanyIndex !== state.activeCompany) {
          const readCompany = state.draft.companies[state.importCompanyIndex];
          const activeCompany = state.draft.companies[state.activeCompany];
          throw new Error(`Esta leitura foi feita para ${readCompany ? readCompany.name : "outra empresa"} e você está em ${activeCompany ? activeCompany.name : "outra empresa"}. Feche e importe de novo na empresa certa — nada foi gravado.`);
        }
        if (state.importMode === "receipts") return importReceiptOcrRows();
        const company = state.draft.companies[state.importCompanyIndex];
        const createdAt = new Date().toISOString();
        state.importRows.forEach((row, index) => {
          if (!row.dueDate || row.amount === "" || !Number.isFinite(Number(row.amount)) || Number(row.amount) < 0 || !row.description.trim()) {
            throw new Error(`Confira vencimento, valor e fornecedor/histórico do lançamento ${index + 1}.`);
          }
          if (!getStatusConfig(row.status) || !(state.config.statuses || []).some((status) => status.id === row.status)) {
            throw new Error(`Confirme a situação do lançamento ${index + 1}.`);
          }
        });
        const { accepted, duplicates } = Core.dedupeImportRows(state.importRows, company.payments || [], true);
        company.payments.push(...accepted.map((row) => { const { dueDate, amount, description, status } = row; const parts = Core.splitDetailParts(description);
          const needsRem = statusRequiresRemittance(status);
          const amountCents = Core.centsFromValue(amount);
          const payment = {
            dueDate,
            amount: amountCents / 100,
            amountCents,
            description: Core.composeDetail(row.supplier ?? parts.supplier, row.history ?? parts.history),
            supplier: row.supplier ?? parts.supplier,
            history: row.history ?? parts.history,
            status,
            remittanceType: needsRem ? PENDING_METHOD_ID : "",
            remittanceDate: "",
            createdAt
          };
          return payment;
        }));
        state.importRows = [];
        $("ocrReview").classList.add("hidden");
        resetPaymentFilters();
        $("printDialog").close();
        if (state.activeCompany === state.importCompanyIndex) renderPayments();
        renderTabs();
        renderOverview();
        updateWhatsAppPreview();
        scheduleAutoSave();
        notify(`${accepted.length} lançamento(s) importado(s) para ${company.name}${duplicates.length ? `; ${duplicates.length} duplicado(s) ignorado(s)` : ""}.`);
      }

      function importReceiptOcrRows() {
        if (state.importCompanyIndex !== state.activeCompany) {
          throw new Error("Esta leitura foi feita para outra empresa. Feche e importe de novo na empresa certa — nada foi gravado.");
        }
        const company = state.draft.companies[state.importCompanyIndex];
        state.importRows.forEach((row, index) => {
          if (!row.dueDate || row.amount === "" || !Number.isFinite(Number(row.amount)) || Number(row.amount) < 0 || !row.description.trim()) {
            throw new Error(`Confira data, valor e cliente/origem do recebimento ${index + 1}.`);
          }
        });
        const existing = getCompanyReceipts(company).map((receipt) => ({ ...receipt, dueDate: receipt.date }));
        const { accepted, duplicates } = Core.dedupeImportRows(state.importRows, existing, false);
        getCompanyReceipts(company).push(...accepted.map((row) => { const { dueDate, amount, description } = row;
          const amountCents = Core.centsFromValue(amount);
          const parts = Core.splitDetailParts(description); return { date: dueDate, amount: amountCents / 100, amountCents, description: Core.composeDetail(row.supplier ?? parts.supplier, row.history ?? parts.history), supplier: row.supplier ?? parts.supplier, history: row.history ?? parts.history, confirmed: row.confirmed === true };
        }));
        state.importRows = [];
        state.importMode = "payments";
        $("ocrReview").classList.add("hidden");
        $("printDialog").close();
        if (state.activeCompany === state.importCompanyIndex) renderReceipts();
        renderOverview();
        updateWhatsAppPreview();
        scheduleAutoSave();
        notify(`${accepted.length} recebimento(s) importado(s) para ${company.name}${duplicates.length ? `; ${duplicates.length} duplicado(s) ignorado(s)` : ""}.`);
      }

      function openReceiptPrintDialog() {
        resetImportState("receipts");
        document.documentElement.classList.add("dialog-open");
        document.body.classList.add("dialog-open");
        $("printDialog").showModal();
        $("printPasteBox").focus();
      }

      /* Renderização Principal */
      function render() {
        if (!isSystemAuthenticated()) {
          applySystemLockUI(true);
          return;
        }
        renderStatusFilterOptions();
        renderTabs();
        renderPayments();
        renderReceipts();
        renderOverview();
        renderExternalSeedInfo();
        renderCompanySettings();
        updateWhatsAppPreview();
        state.appRendered = true;
        refreshSaveButton();
        renderHistory().catch(showError);
      }

      /* Tabela de Recebimentos Previstos (entradas) */
      function renderReceipts() {
        if (!state.draft) return;
        const company = state.draft.companies[state.activeCompany];
        const receipts = getCompanyReceipts(company);

        const sorted = receipts.slice().sort((a, b) => {
          const dateOrder = String(a.date || "").localeCompare(String(b.date || ""));
          if (dateOrder !== 0) return dateOrder;
          return String(a.description || "").localeCompare(String(b.description || ""), "pt-BR");
        });

        $("receiptRows").innerHTML = sorted.map((receipt) => {
          const originalIndex = receipts.indexOf(receipt);
          return `
            <tr data-receipt="${originalIndex}">
              <td data-label="Data">
                <input aria-label="Data do recebimento" type="date" data-field="date" value="${escapeHTML(receipt.date || "")}"${isExternalItem(receipt) ? " readonly title=\"Vencimento vindo do gestão\"" : ""}>
              </td>
              <td data-label="Valor (R$)">
                <input aria-label="Valor" type="text" inputmode="numeric" placeholder="R$ 0,00" data-field="amount" value="${escapeHTML(formatPaymentAmount(receipt))}"${isExternalItem(receipt) ? " readonly title=\"Valor vindo do gestão\"" : ""}>
              </td>
              <td class="description-cell" data-label="Cliente / Origem | Histórico">
                <div class="detail-fields"><input aria-label="Cliente / Origem" type="text" maxlength="300" placeholder="Cliente / Origem" data-field="supplier" title="${escapeHTML(ensureDetailParts(receipt).supplier || "")}" value="${escapeHTML(ensureDetailParts(receipt).supplier || "")}"${isExternalItem(receipt) ? " readonly" : ""}><input aria-label="Histórico do recebimento" type="text" maxlength="300" placeholder="Histórico" data-field="history" title="${escapeHTML(receipt.history || "")}" value="${escapeHTML(receipt.history || "")}"${isExternalItem(receipt) ? " readonly" : ""}></div>
                ${externalBadge(receipt)}
              </td>
              <td class="col-center" data-label="Confirmado">
                <label class="confirm-toggle" title="Recebimento confirmado">
                  <input class="confirm-checkbox" aria-label="Recebimento confirmado" type="checkbox" data-field="confirmed"${receipt.confirmed === false ? "" : " checked"}>
                </label>
              </td>
              <td class="col-center">
                <div class="row-actions">
                  <button type="button" class="action-btn-sm" data-duplicate-receipt="${originalIndex}" title="Duplicar este recebimento" aria-label="Duplicar este recebimento">${ICON_COPY}</button>
                  <button type="button" class="action-btn-sm delete" data-remove-receipt="${originalIndex}" title="${isExternalItem(receipt) ? "Linha do gestão: exclua/estorne no gestão e atualize" : "Remover recebimento"}" aria-label="Remover recebimento"${isExternalItem(receipt) ? " disabled" : ""}>${ICON_TRASH}</button>
                </div>
              </td>
            </tr>`;
        }).join("");

        $("emptyReceipts").classList.toggle("hidden", receipts.length > 0);
        $("receiptRows").querySelectorAll("[data-field]").forEach((input) => {
          const field = input.dataset.field;
          input.addEventListener("change", updateReceiptFromInput);
          if (field !== "date") input.addEventListener("input", updateReceiptFromInput);
          if (field === "date") {
            /* Data do recebimento: change grava; ao sair da caixa
               reorganiza na hora, uma única vez. Picker nativo
               dispara change sem blur posterior: agenda e só
               reorganiza se a caixa já não estiver focada. Enter
               sai da caixa. Data incompleta reverte no blur. */
            input.dataset.dateInitial = input.value || "";
            const regroupReceiptDate = (event = { target: input }) => {
              if (!/^\d{4}-\d{2}-\d{2}$/.test(input.value)) {
                input.value = input.dataset.dateInitial || "";
                return;
              }
              if (input.value === input.dataset.dateInitial) return;
              if (input.dataset.dateRegroupedFor === input.value) return;
              input.dataset.dateRegroupedFor = input.value;
              const receipt = getCompanyReceipts(state.draft.companies[state.activeCompany])[Number(input.closest("[data-receipt]").dataset.receipt)];
              if (!receipt || receipt.date !== input.value) updateReceiptFromInput({ target: input });
              renderReceipts();
              renderOverview();
              updateWhatsAppPreview();
              scheduleAutoSave();
            };
            input.addEventListener("blur", regroupReceiptDate);
            input.addEventListener("change", () => {
              setTimeout(() => {
                if (document.activeElement !== input) regroupReceiptDate();
              }, 0);
            });
            input.addEventListener("keydown", (event) => {
              if (event.key === "Enter") { event.preventDefault(); input.blur(); }
            });
          }
          if (field === "supplier" || field === "history") {
            bindDetailSeparator(input, () => updateReceiptFromInput({ target: input }));
          }
          if (field === "amount") {
            input.addEventListener("blur", () => {
              const receipt = getCompanyReceipts(state.draft.companies[state.activeCompany])[Number(input.closest("[data-receipt]").dataset.receipt)];
              input.value = formatPaymentAmount(receipt);
            });
          }
        });
        $("receiptRows").querySelectorAll("[data-remove-receipt]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const company2 = state.draft.companies[state.activeCompany];
            const snapshot = { draft: snapshotDraft(), history: readHistoryReports() };
            if (!await preserveDraftBelowBeforeTopDeletion()) return;
            getCompanyReceipts(company2).splice(Number(btn.dataset.removeReceipt), 1);
            renderReceipts();
            renderOverview();
            updateWhatsAppPreview();
            scheduleAutoSave();
            showUndo("Recebimento removido em cima; cópia preservada embaixo no histórico/semana.", snapshot);
          });
        });
        $("receiptRows").querySelectorAll("[data-duplicate-receipt]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const company2 = state.draft.companies[state.activeCompany];
            const list = getCompanyReceipts(company2);
            list.push({ ...stripExternalOrigin(list[Number(btn.dataset.duplicateReceipt)]), confirmed: false });
            renderReceipts();
            renderOverview();
            updateWhatsAppPreview();
            scheduleAutoSave();
            notify("Recebimento duplicado.");
          });
        });

        const total = receiptTotalsCents(company);
        const totalEl = $("companyReceiptsTotals");
        if (totalEl) totalEl.innerHTML = `
          <div class="totals-grid totals-grid--single">
            <div class="totals-item tone-receipt"><span class="totals-label">Recebimentos Previstos</span><span class="totals-value">${formatCentsBR(total)}</span></div>
          </div>`;
      }

      function updateReceiptFromInput(event) {
        const row = event.target.closest("[data-receipt]");
        if (!row) return;
        const company = state.draft.companies[state.activeCompany];
        const receipt = getCompanyReceipts(company)[Number(row.dataset.receipt)];
        if (!receipt) return;
        const field = event.target.dataset.field;
        if (field === "amount") {
          receipt.amount = parsePaymentAmount(event.target.value);
          receipt.amountCents = parseAmountCents(event.target.value);
        } else if (field === "confirmed") {
          const nextConfirmed = Boolean(event.target.checked);
          if (isExternalItem(receipt) && hasExternalParcels() && nextConfirmed !== Boolean(receipt.confirmed)) {
            if (event.type !== "change") { event.target.checked = Boolean(receipt.confirmed); return; }
            event.target.checked = Boolean(receipt.confirmed);
            settleExternalItem(receipt, "receber", nextConfirmed ? "baixar" : "estornar")
              .then((result) => {
                if (!result) { renderReceipts(); return; }
                receipt.confirmed = nextConfirmed;
                if (nextConfirmed) {
                  receipt.confirmedAt = result.paidAtISO || new Date().toISOString();
                  const updatedMs = Core.balanceUpdatedAtMs(company);
                  receipt.jaNoSaldo = updatedMs !== null && Date.parse(receipt.confirmedAt) <= updatedMs;
                  if (!receipt.jaNoSaldo) delete receipt.jaNoSaldo;
                } else {
                  delete receipt.confirmedAt;
                  delete receipt.jaNoSaldo;
                }
                renderReceipts(); renderOverview(); updateWhatsAppPreview(); scheduleAutoSave();
                notify(result.jaBaixado ? "Já estava baixado no gestão; linha atualizada sem duplicar." : nextConfirmed ? "Baixa de recebimento registrada no gestão." : "Baixa de recebimento estornada no gestão.");
              })
              .catch((error) => { renderReceipts(); showError(error); });
            return;
          }
          receipt.confirmed = nextConfirmed;
          if (nextConfirmed && !receipt.confirmedAt) receipt.confirmedAt = new Date().toISOString();
          if (!nextConfirmed) { delete receipt.confirmedAt; delete receipt.jaNoSaldo; }
        } else if (field === "supplier" || field === "history") {
          ensureDetailParts(receipt);
          receipt[field] = event.target.value;
          receipt.description = Core.composeDetail(receipt.supplier, receipt.history);
        } else if (field === "date") {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(event.target.value)) return;
          receipt[field] = event.target.value;
          /* Sem render aqui: quem reorganiza é o blur da caixa,
             uma única vez ao clicar fora (ver vínculo abaixo). */
        } else {
          receipt[field] = event.target.value;
        }
        const totalEl = $("companyReceiptsTotals");
        if (totalEl) {
          const t = receiptTotalsCents(company);
          totalEl.innerHTML = `<div class="totals-grid totals-grid--single"><div class="totals-item tone-receipt"><span class="totals-label">Recebimentos Previstos</span><span class="totals-value">${formatCentsBR(t)}</span></div></div>`;
        }
        renderOverview();
        updateWhatsAppPreview();
        scheduleAutoSave();
      }

      function addReceipt() {
        const company = state.draft.companies[state.activeCompany];
        const list = getCompanyReceipts(company);
        list.push({ date: getCompanyPeriod(company).endDate || todayISO(), amount: "", amountCents: "", description: "", confirmed: false });
        renderReceipts();
        renderOverview();
        updateWhatsAppPreview();
        scheduleAutoSave();
        const rows = $("receiptRows").querySelectorAll("tr");
        if (rows.length) {
          const lastRow = rows[rows.length - 1];
          const dateInput = lastRow.querySelector('[data-field="date"]');
          if (dateInput) dateInput.focus();
        }
      }

      async function clearCompanyReceipts() {
        const company = state.draft.companies[state.activeCompany];
        const list = getCompanyReceipts(company);
        if (!list.length) return;
        const vinculados = list.filter(isExternalItem).length;
        if (!window.confirm(`Apagar os recebimentos manuais da empresa ${company.name} só em cima? Antes, o levantamento atual fica salvo embaixo no histórico/semana.${vinculados ? ` ${vinculados} linha(s) do gestão serão mantidas em cima.` : ""}`)) return;
        const snapshot = { draft: snapshotDraft(), history: readHistoryReports() };
        if (!await preserveDraftBelowBeforeTopDeletion()) return;
        company.receipts = list.filter(isExternalItem);
        renderReceipts();
        renderOverview();
        updateWhatsAppPreview();
        scheduleAutoSave();
        showUndo(`Recebimentos de ${company.name} removidos em cima; cópia preservada embaixo no histórico/semana.`, snapshot);
      }

      function renderTabs() {
        $("companyTabs").innerHTML = state.draft.companies.map((company, index) => {
          const pendingCount = (company.payments || []).filter((p) => statusCountAs(p.status) === "open").length;
          const badgeClass = pendingCount > 0 ? "tab-badge has-pending" : "tab-badge";
          const badgeText = pendingCount > 0 ? `${pendingCount} a autorizar` : `${(company.payments || []).length}`;
          return `
            <button type="button" class="company-tab${index === state.activeCompany ? " active" : ""}" data-company="${index}">
              <span>${escapeHTML(company.name || `Empresa ${index + 1}`)}</span>
              <span class="${badgeClass}">${badgeText}</span>
            </button>`;
        }).join("");

        $("companyTabs").querySelectorAll("[data-company]").forEach((button) => {
          button.addEventListener("click", () => {
            readActiveCompany();
            const nextCompany = Number(button.dataset.company);
            if (nextCompany !== state.activeCompany) resetPaymentFilters();
            state.activeCompany = nextCompany;
            prepareDraftPreviousBalances();
            renderTabs();
            renderPayments();
            renderReceipts();
            updateCompanyWhatsAppPreview();
            updateWhatsAppPreview();
          });
        });
      }

      function visiblePayments(company) {
        let list = [...(company.payments || [])];
        if (state.filterText) {
          const term = normalizeText(state.filterText);
          list = list.filter((payment) =>
            normalizeText(payment.description || "").includes(term) ||
            String(payment.amount || "").includes(term) ||
            dateBR(payment.dueDate).includes(term)
          );
        }
        if (state.paymentStatusFilter !== "all") {
          list = list.filter((payment) => payment.status === state.paymentStatusFilter);
        }
        return list;
      }

      function renderPreviousBalanceToggle(company) {
        const input = $("usePreviousBalanceInput");
        if (!input || !company) return;
        Core.normalizePreviousBalanceChoice(company);
        const candidate = Core.previousBalanceCandidate(company);
        const used = Core.usesPreviousBalance(company);
        const adjusted = Core.previousBalanceWasAdjusted(company);
        input.checked = used;
        input.disabled = !candidate && !used;
        const wrap = $("previousBalanceToggleWrap");
        if (wrap) {
          wrap.classList.toggle("is-used", used);
          wrap.classList.toggle("is-unavailable", input.disabled);
          /* Explicação completa fica no ⓘ no fim do título;
             na tela, só o essencial. */
        }
        const valueEl = $("previousBalanceValue");
        if (valueEl) {
          valueEl.textContent = candidate
            ? formatCentsBR(candidate.cents)
            : "—";
        }
        /* Dentro do ⓘ dessa caixa vai só a semana do saldo
           anterior, no formato dele: Semana de DD/MM a DD/MM. */
        const weekInfoEl = $("previousBalanceWeekInfo");
        if (weekInfoEl) {
          const shortBR = (iso) => {
            const br = dateBR(iso);
            return br ? br.slice(0, 5) : "";
          };
          weekInfoEl.textContent = candidate
            ? `Semana de ${shortBR(candidate.fromWeekKey)} a ${shortBR(Core.addDaysISO(candidate.fromWeekKey, 4))}`
            : "Semana anterior sem saldo disponível";
        }
        const stateEl = $("previousBalanceState");
        if (stateEl) {
          stateEl.textContent = used
            ? adjusted
              ? "Utilizado e ajustado"
              : "Utilizado — editável"
            : candidate
              ? "Não utilizado"
              : "Não utilizado";
        }
      }

      function renderPayments() {
        const company = state.draft.companies[state.activeCompany];
        Core.normalizePreviousBalanceChoice(company);
        $("balanceInput").value = (company.balance !== undefined && company.balance !== null && company.balance !== "") ? formatCentsBR(Core.balanceCentsOf(company)) : "";
        const balUpdatedEl = $("balanceUpdatedAt");
        if (balUpdatedEl) {
          /* Anterior ticado nunca parece saldo atualizado sozinho;
             ajuste depois do tique aparece como utilizado e ajustado. */
          const preApplied = Core.isPreAppliedBalance(company);
          balUpdatedEl.textContent = preApplied
            ? `⚠️ ${Core.balanceOriginLabel(company)}${company.balanceUpdatedAt ? ` · Atualizado em ${company.balanceUpdatedAt}` : ""}`
            : company.balanceUpdatedAt ? `Atualizado em ${company.balanceUpdatedAt}` : "Não atualizado";
          balUpdatedEl.classList.toggle("is-preapplied", preApplied);
          balUpdatedEl.title = preApplied
            ? `Saldo inicial vindo da sobra da semana de ${dateBR(company.balancePreAppliedFromWeekKey)}: confira e ajuste para o saldo real do banco se houve movimento fora do controle.`
            : "Data e hora da última atualização do saldo";
          const balanceLabel = $("balanceInputLabel");
          if (balanceLabel) {
            balanceLabel.textContent = preApplied
              ? "💰 Saldo inicial (saldo anterior utilizado) (R$):"
              : "💰 Saldo bancário atual (R$):";
          }
        }
        renderPreviousBalanceToggle(company);
        const companyPeriod = getCompanyPeriod(company);
        $("startDate").value = companyPeriod.startDate || "";
        $("endDate").value = companyPeriod.endDate || "";
        $("referenceTime").value = companyPeriod.referenceTime || "";

        let paymentsToRender = visiblePayments(company);
        const dateDirection = state.paymentSort === "date-desc" ? -1 : 1;
        // Ordenação inteligente: primeiro por Vencimento, depois por Situação (paid -> authorized -> open), depois pelo Método
        const statusSortOrder = (status) => {
          const cfg = getStatusConfig(status);
          const map = { paid: 0, authorized: 1, open: 2 };
          const base = (map[cfg.countAs] ?? 9) * 100;
          const idx = (state.config.statuses || []).findIndex((s) => s.id === cfg.id);
          return base + (idx === -1 ? 99 : idx);
        };
        const remittanceSortOrder = (payment) => {
          const type = paymentRemittanceType(payment);
          const list = (state.config.remittanceMethods || []).map((m) => m.id);
          const idx = list.indexOf(type);
          return idx === -1 ? 99 : idx;
        };

        paymentsToRender.sort((a, b) => {
          const dateOrder = String(a.dueDate || "").localeCompare(String(b.dueDate || "")) * dateDirection;
          if (dateOrder !== 0) return dateOrder;
          const statusOrder = statusSortOrder(a.status) - statusSortOrder(b.status);
          if (statusOrder !== 0) return statusOrder;
          const remOrder = remittanceSortOrder(a) - remittanceSortOrder(b);
          if (remOrder !== 0) return remOrder;
          const manualOrder = manualTypeSuffix(a).localeCompare(manualTypeSuffix(b));
          if (manualOrder !== 0) return manualOrder;
          const remDateOrder = paymentRemittanceDate(a).localeCompare(paymentRemittanceDate(b));
          if (remDateOrder !== 0) return remDateOrder;
          return sortRows(a, b, state.paymentSort);
        });

        const dateTotals = new Map();
        const dateByStatus = new Map();
        const dateMethodTotals = new Map();

        paymentsToRender.forEach((payment) => {
          const date = payment.dueDate || "";
          const amount = Core.amountCentsOf(payment);
          dateTotals.set(date, (dateTotals.get(date) || 0) + amount);
          if (!dateByStatus.has(date)) dateByStatus.set(date, {});
          const statusMap = dateByStatus.get(date);
          const sid = getStatusConfig(payment.status).id;
          statusMap[sid] = (statusMap[sid] || 0) + amount;

          // Subtotal por grupo: dia + situação + método/remessa
          const methodKey = paymentGroupKey(payment);
          dateMethodTotals.set(methodKey, (dateMethodTotals.get(methodKey) || 0) + amount);
        });

        $("paymentRows").innerHTML = paymentsToRender.map((payment, index) => {
          const originalIndex = company.payments.indexOf(payment);
          const statusCfg = getStatusConfig(payment.status);
          const remType = paymentRemittanceType(payment);
          const needsRemittance = paymentShowsRemittance(payment);
          const hidesDate = !needsRemittance || !methodRequiresDate(remType);
          const remClass = (hidesDate && remType !== "manual") ? "remittance-cell" : "remittance-cell has-date";
          const isFirstOfDate = index === 0 || paymentsToRender[index - 1].dueDate !== payment.dueDate;
          const dayHeaderHtml = isFirstOfDate && index !== 0 ? `
            <tr class="payment-column-titles-row">
              <th class="col-title">Vencimento</th>
              <th class="col-title">Valor</th>
              <th class="col-title">Fornecedor | Histórico</th>
              <th class="col-title">Situação</th>
              <th class="col-title">Método / Remessa</th>
              <th class="col-title">Ações</th>
            </tr>` : "";
          const isLastOfDate = index === paymentsToRender.length - 1 || paymentsToRender[index + 1].dueDate !== payment.dueDate;
          /* Separação por situação + método/remessa (como era antes
             do ajuste de alinhamento): cada grupo fecha com a sua
             linha de subtotal, que separa do grupo seguinte. Dentro
             do grupo as linhas seguem contínuas e alinhadas, sem
             quebra entre lançamentos do mesmo grupo. */
          const currentGroupKey = paymentGroupKey(payment);
          const nextPayment = index < paymentsToRender.length - 1 ? paymentsToRender[index + 1] : null;
          const isLastOfGroup = !nextPayment || paymentGroupKey(nextPayment) !== currentGroupKey;
          const subtotalLabelText = needsRemittance ? `${statusCfg.label} - ${remittanceLabel(payment)}` : `${statusCfg.label}`;
          const subtotalRowHtml = isLastOfGroup ? `
            <tr class="payment-subtotal-method-row">
              <td colspan="6">
                <div class="payment-subtotal-method-content">
                  <span class="payment-subtotal-method-item" data-subtotal-key="${escapeHTML(currentGroupKey)}">
                    <span>↳ Subtotal (${escapeHTML(subtotalLabelText)}):</span>
                    <strong>${formatCentsBR(dateMethodTotals.get(currentGroupKey) || 0)}</strong>
                  </span>
                </div>
              </td>
            </tr>` : "";
          const dateLabel = payment.dueDate ? dateBR(payment.dueDate) : "Data não informada";
          const statusDisplayOrder = { paid: 0, authorized: 1, open: 2 };
          const statusTotalsHtml = [...(state.config.statuses || [])]
            .sort((a, b) => (statusDisplayOrder[a.countAs] ?? 9) - (statusDisplayOrder[b.countAs] ?? 9))
            .map((s) => {
              const val = (dateByStatus.get(payment.dueDate || "") || {})[s.id] || 0;
              const tone = s.countAs === "paid" ? "tone-paid" : s.countAs === "authorized" ? "tone-authorized" : "tone-open";
              return `<div class="day-total-chip ${tone} clickable-filter" data-status-filter="${escapeHTML(s.id)}" data-status-id="${escapeHTML(s.id)}"><span class="day-total-chip-label">${escapeHTML(s.label)}</span><strong>${formatCentsBR(val)}</strong></div>`;
            }).join("");
          return `${dayHeaderHtml}
            <tr data-payment="${originalIndex}">
              <td data-label="Vencimento">
                <input aria-label="Vencimento" type="date" data-field="dueDate" value="${escapeHTML(payment.dueDate || "")}"${isExternalItem(payment) ? " readonly title=\"Vencimento vindo do gestão\"" : ""}>
              </td>
              <td data-label="Valor (R$)">
                <input aria-label="Valor" type="text" inputmode="numeric" placeholder="R$ 0,00" data-field="amount" value="${escapeHTML(formatPaymentAmount(payment))}"${isExternalItem(payment) ? " readonly title=\"Valor vindo do gestão\"" : ""}>
              </td>
              <td class="description-cell" data-label="Fornecedor | Histórico">
                <div class="detail-fields">
                  <input aria-label="Fornecedor" type="text" maxlength="300" placeholder="Fornecedor" data-field="supplier" title="${escapeHTML(ensureDetailParts(payment).supplier || "")}" value="${escapeHTML(ensureDetailParts(payment).supplier || "")}"${isExternalItem(payment) ? " readonly" : ""}>
                  <input aria-label="Histórico" type="text" maxlength="300" placeholder="Histórico" data-field="history" title="${escapeHTML(payment.history || "")}" value="${escapeHTML(payment.history || "")}"${isExternalItem(payment) ? " readonly" : ""}>
                </div>
                ${externalBadge(payment)}
              </td>
              <td data-label="Situação">
                <select aria-label="Situação" data-field="status">
                  ${statusOptionsHTML(statusCfg.id)}
                </select>
              </td>
              <td class="${remClass}" data-label="Método / Remessa">
                <div class="remittance-fields">
                ${!needsRemittance ? `<span class="remittance-not-needed">${escapeHTML(statusCfg.label)} (não se aplica)</span>` : `
                <select aria-label="Método bancário" data-field="remittanceType" class="remittance-type-select${isPendingMethod(remType) ? " is-pending-method" : ""}"${isPendingMethod(remType) ? ' title="Método pendente: selecione Remessa, Pix ou Boleto"' : ""}>
                  ${remittanceOptionsHTML(remType, true)}
                </select>
                ${remType === "manual" ? `<select aria-label="Tipo de lançamento manual" data-field="manualType" class="manual-type-select${!payment.manualType ? " is-empty" : ""}">
                  <option value=""${!payment.manualType ? " selected" : ""}>Fila Lanç.</option>
                  <option value="Boleto"${payment.manualType === "Boleto" ? " selected" : ""}>Boleto</option>
                  <option value="PIX"${payment.manualType === "PIX" ? " selected" : ""}>PIX</option>
                </select>` : ""}
                <input aria-label="Data da remessa" type="date" data-field="remittanceDate" value="${escapeHTML(paymentRemittanceDate(payment))}"${hidesDate ? ' class="hidden"' : ""}>`}
                </div>
              </td>
              <td class="col-center">
                <div class="row-actions">
                  <button type="button" class="action-btn-sm" data-duplicate="${originalIndex}" title="Duplicar este lançamento" aria-label="Duplicar este lançamento">${ICON_COPY}</button>
                  <button type="button" class="action-btn-sm delete" data-remove="${originalIndex}" title="${isExternalItem(payment) ? "Linha do gestão: exclua/estorne no gestão e atualize" : "Remover lançamento"}" aria-label="Remover lançamento"${isExternalItem(payment) ? " disabled" : ""}>${ICON_TRASH}</button>
                </div>
              </td>
            </tr>
            ${subtotalRowHtml}
            ${isLastOfDate ? `
            <tr class="payment-date-total" data-day-group="${escapeHTML(payment.dueDate || "")}">
              <td colspan="6">
                <div class="payment-date-total-content">
                  <div class="day-total-title">TOTAIS DE ${escapeHTML(dateLabel)}</div>
                  <div class="day-total-metrics">
                    ${statusTotalsHtml}
                    <div class="day-total-chip is-overall"><span class="day-total-chip-label">Total Geral</span><strong data-day-total="overall">${formatCentsBR(dateTotals.get(payment.dueDate || "") || 0)}</strong></div>
                  </div>
                </div>
              </td>
            </tr>` : ""}`;
        }).join("");

        $("emptyPayments").classList.toggle("hidden", paymentsToRender.length > 0);

        $("paymentRows").querySelectorAll("[data-field]").forEach((input) => {
          const field = input.dataset.field;
          const isDateField = field === "dueDate" || field === "remittanceDate";
          if (isDateField) input.dataset.dateInitial = input.value || "";
          // dueDate só dispara no "change" (data completa) — evita atualização com data parcial como "1" para "14".
          // status também: baixa vinculada pede confirmação uma única vez.
          if (field !== "dueDate" && field !== "status") {
            input.addEventListener("input", updatePaymentFromInput);
          }
          input.addEventListener("change", (event) => {
            /* Datas: o change grava o valor (totais/prévia na
               hora); a reorganização das linhas acontece ao sair
               da caixa — sem render duplicado change+blur. Picker
               nativo dispara change sem blur posterior: agenda a
               reorganização e só executa se a caixa já não estiver
               focada (nunca destrói a caixa digitando). */
            if (field === "dueDate") {
              if (!/^\d{4}-\d{2}-\d{2}$/.test(event.target.value)) return;
              updatePaymentFromInput(event);
              setTimeout(() => {
                if (document.activeElement !== input) regroupPaymentDate();
              }, 0);
              return;
            }
            updatePaymentFromInput(event);
            if (field === "remittanceDate") {
              setTimeout(() => {
                if (document.activeElement !== input) regroupPaymentDate();
              }, 0);
            }
            if (field === "status" || field === "remittanceType" || field === "manualType") {
              renderPayments();
              renderOverview();
              renderTabs();
              updateWhatsAppPreview();
              scheduleAutoSave();
              return;
            }
          });
          const regroupPaymentDate = () => {
            const value = input.value || "";
            if (field === "dueDate" && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
              input.value = input.dataset.dateInitial || "";
              return;
            }
            if (value === (input.dataset.dateInitial || "")) return;
            if (input.dataset.dateRegroupedFor === value) return;
            input.dataset.dateRegroupedFor = value;
            const payment = company.payments[Number(input.closest("[data-payment]").dataset.payment)];
            const committed = field === "dueDate" ? payment.dueDate : payment.remittanceDate;
            if ((committed || "") !== value) updatePaymentFromInput({ target: input });
            renderPayments();
            renderOverview();
            renderTabs();
            updateWhatsAppPreview();
            scheduleAutoSave();
          };
          if (isDateField) {
            /* Ao clicar fora da caixa de data, atualiza na hora:
               se o change já gravou, só reorganiza; se não
               disparou, grava e reorganiza. Sem mudança, nada
               refaz — tabular pela tela não trava. Enter sai da
               caixa e reorganiza pelo blur. */
            input.addEventListener("blur", regroupPaymentDate);
            input.addEventListener("keydown", (event) => {
              if (event.key === "Enter") { event.preventDefault(); input.blur(); }
            });
          }
          if (field === "supplier" || field === "history") {
            bindDetailSeparator(input, () => updatePaymentFromInput({ target: input }));
          }
          if (input.dataset.field === "amount") {
            input.addEventListener("input", updatePaymentDateTotals);
            input.addEventListener("blur", () => {
              const payment = company.payments[Number(input.closest("[data-payment]").dataset.payment)];
              input.value = formatPaymentAmount(payment);
              updatePaymentDateTotals();
            });
          }
        });

        $("paymentRows").querySelectorAll("[data-remove]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            readActiveCompany();
            const snapshot = { draft: snapshotDraft(), history: readHistoryReports() };
            if (!await preserveDraftBelowBeforeTopDeletion()) return;
            company.payments.splice(Number(btn.dataset.remove), 1);
            renderPayments();
            renderTabs();
            renderOverview();
            updateWhatsAppPreview();
            scheduleAutoSave();
            showUndo("Lançamento removido em cima; cópia preservada embaixo no histórico/semana.", snapshot);
          });
        });

        $("paymentRows").querySelectorAll("[data-duplicate]").forEach((btn) => {
          btn.addEventListener("click", () => {
            readActiveCompany();
            const source = company.payments[Number(btn.dataset.duplicate)];
            const copy = stripExternalOrigin(source);
            delete copy.paidAt;
            company.payments.push(copy);
            renderPayments();
            renderTabs();
            renderOverview();
            updateWhatsAppPreview();
            scheduleAutoSave();
            notify("Lançamento duplicado.");
          });
        });

        $("companyTotals").innerHTML = totalsMarkup(company);
      }

      function updatePaymentDateTotals() {
        const company = state.draft.companies[state.activeCompany];
        if (!company) return;
        const payments = visiblePayments(company);
        $("paymentRows").querySelectorAll(".payment-date-total").forEach((totalRow) => {
          const dateKey = totalRow.dataset.dayGroup ?? "";
          const dayPayments = payments.filter((payment) => (payment.dueDate || "") === dateKey);
          const byStatus = {};
          let overallCents = 0;
          dayPayments.forEach((payment) => {
            const cents = Core.amountCentsOf(payment);
            overallCents += cents;
            const sid = getStatusConfig(payment.status).id;
            byStatus[sid] = (byStatus[sid] || 0) + cents;
          });
          totalRow.querySelectorAll("[data-status-id]").forEach((chip) => {
            const strong = chip.querySelector("strong");
            if (strong) strong.textContent = formatCentsBR(byStatus[chip.dataset.statusId] || 0);
          });
          const overallEl = totalRow.querySelector('[data-day-total="overall"]') || totalRow.querySelector("[data-day-total]");
          if (overallEl) overallEl.textContent = formatCentsBR(overallCents);
        });
        const methodTotals = new Map();
        payments.forEach((payment) => {
          const key = paymentGroupKey(payment);
          methodTotals.set(key, (methodTotals.get(key) || 0) + Core.amountCentsOf(payment));
        });
        $("paymentRows").querySelectorAll(".payment-subtotal-method-item[data-subtotal-key]").forEach((subRow) => {
          const strong = subRow.querySelector("strong");
          if (strong) strong.textContent = formatCentsBR(methodTotals.get(subRow.dataset.subtotalKey) || 0);
        });
      }

      function totalsMarkup(company) {
        const summary = companyFinance(company);
        const warnings = [];
        if (summary.outOfPeriodPayments || summary.outOfPeriodReceipts) {
          const outOfPeriod = summary.outOfPeriodPayments + summary.outOfPeriodReceipts;
            warnings.push(outOfPeriod === 1
              ? "1 lançamento fora do período não entra nos totais."
              : `${outOfPeriod} lançamentos fora do período não entram nos totais.`);
        }
        if (summary.undatedPayments) warnings.push(`${summary.undatedPayments} lançamento(s) sem vencimento.`);
        if (summary.inconsistent) warnings.push("Há valores inválidos/negativos: confira os lançamentos.");
        if (summary.paidAfterBalanceUpdateCents) {
          warnings.push(`Pago após a atualização do saldo: ${formatCentsBR(summary.paidAfterBalanceUpdateCents)} ainda considerado contra este saldo.`);
        }
        const preAppliedBalance = Core.isPreAppliedBalance(company);
        const previousCandidate = Core.previousBalanceCandidate(company);
        if (preAppliedBalance) {
          warnings.push(`${Core.balanceOriginLabel(company)}: ponto de partida editável; ajuste para o saldo real do banco se houve movimento fora do controle.`);
        } else if (previousCandidate) {
          warnings.push(`Saldo anterior não utilizado: ${formatCentsBR(previousCandidate.cents)} da semana de ${dateBR(previousCandidate.fromWeekKey)} está só para conferência e não entra nos totais.`);
        }
        if (Core.isJoinedWeeksReport(state.draft)) {
          warnings.push(`Semanas juntas em cima: um levantamento só de ${dateBR(state.draft.startDate)} a ${dateBR(state.draft.endDate)}, compartilhando o saldo de cima. Ao salvar, embaixo fica separado por semana e a segunda nasce desticada, sem saldo anterior sem o seu tique.`);
        }
        return `
          <div class="totals-grid" aria-label="Resumo financeiro da empresa">
            <div class="totals-item tone-final is-highlight ${summary.afterOpenCents < 0 ? "is-negative" : ""}"><span class="totals-label">Saldo após pagamentos em aberto</span><span class="totals-value">${formatCentsBR(summary.afterOpenCents)}</span></div>
            <div class="totals-item tone-final is-highlight ${summary.projectedCents < 0 ? "is-negative" : ""}"><span class="totals-label">Saldo projetado com recebimentos</span><span class="totals-value">${formatCentsBR(summary.projectedCents)}</span></div>
            <div class="totals-item tone-balance"><span class="totals-label">${preAppliedBalance ? Core.balanceOriginLabel(company) : "Saldo bancário atual"}</span><span class="totals-value">${formatCentsBR(summary.balanceCents)}</span></div>
            <div class="totals-item tone-general"><span class="totals-label">Total Geral</span><span class="totals-value">${formatCentsBR(summary.payableCents)}</span></div>
            <div class="totals-item tone-open"><span class="totals-label">Total em Aberto</span><span class="totals-value">${formatCentsBR(summary.openForBalanceCents)}</span></div>
            <div class="totals-item tone-receipt"><span class="totals-label">Recebimentos Previstos</span><span class="totals-value">${formatCentsBR(summary.receiptsCents)}</span></div>
            <div class="totals-item tone-paid"><span class="totals-label">Total Pago</span><span class="totals-value">${formatCentsBR(summary.paidCents)}</span></div>
          </div>
          ${warnings.length ? `<div class="totals-warning" role="alert">⚠️ ${warnings.map(escapeHTML).join(" ")}</div>` : ""}`;
      }

      function updatePaymentFromInput(event) {
        const row = event.target.closest("[data-payment]");
        const company = state.draft.companies[state.activeCompany];
        const payment = company.payments[Number(row.dataset.payment)];
        const field = event.target.dataset.field;

        if (field === "amount") {
          payment.amount = parsePaymentAmount(event.target.value);
          payment.amountCents = parseAmountCents(event.target.value);
        } else if (field === "remittanceType") {
          payment.remittanceType = event.target.value;
          if (event.target.value !== "manual") {
            payment.manualType = "";
          }
          if (!methodRequiresDate(event.target.value)) {
            payment.remittanceDate = "";
          } else if (!payment.remittanceDate) {
            payment.remittanceDate = payment.dueDate || state.draft.endDate || "";
          }
        } else if (field === "manualType") {
          payment.manualType = event.target.value;
        } else if (field === "remittanceDate") {
          payment.remittanceDate = event.target.value;
        } else if (field === "status") {
          const nextStatus = event.target.value;
          const wasPaid = statusCountAs(payment.status) === "paid";
          const willPaid = statusCountAs(nextStatus) === "paid";
          if (isExternalItem(payment) && hasExternalParcels() && wasPaid !== willPaid) {
            event.target.value = payment.status;
            settleExternalItem(payment, "pagar", willPaid ? "baixar" : "estornar")
              .then((result) => {
                if (!result) { renderPayments(); return; }
                payment.status = nextStatus;
                if (willPaid) {
                  payment.paidAt = result.paidAtISO || new Date().toISOString();
                  payment.remittanceType = ""; payment.remittanceDate = ""; payment.manualType = "";
                } else {
                  delete payment.paidAt;
                  if (!payment.remittanceType) payment.remittanceType = "gestao";
                }
                renderPayments(); renderTabs(); renderOverview(); updateWhatsAppPreview(); scheduleAutoSave();
                notify(result.jaBaixado ? "Já estava baixado no gestão; linha atualizada sem duplicar." : willPaid ? "Baixa registrada no gestão." : "Baixa estornada no gestão.");
              })
              .catch((error) => { renderPayments(); showError(error); });
            return;
          }
          payment[field] = nextStatus;
          if (statusCountAs(payment.status) === "paid") {
            if (!payment.paidAt) payment.paidAt = new Date().toISOString();
          } else {
            delete payment.paidAt;
          }
          if (!statusRequiresRemittance(payment.status)) {
            payment.remittanceType = "";
            payment.remittanceDate = "";
            payment.manualType = "";
          } else if (isPendingMethod(payment.remittanceType)) {
            payment.remittanceType = PENDING_METHOD_ID;
            payment.remittanceDate = "";
            payment.manualType = "";
          } else if (!methodRequiresDate(payment.remittanceType)) {
            payment.remittanceDate = "";
          }
        } else if (field === "supplier" || field === "history") {
          ensureDetailParts(payment);
          payment[field] = event.target.value;
          payment.description = Core.composeDetail(payment.supplier, payment.history);
        } else {
          payment[field] = event.target.value;
          if (field === "dueDate") {
            if (methodRequiresDate(paymentRemittanceType(payment))) {
              payment.remittanceDate = event.target.value;
              const remittanceDateInput = row.querySelector('[data-field="remittanceDate"]');
              if (remittanceDateInput) remittanceDateInput.value = event.target.value;
            }
          }
        }

        $("companyTotals").innerHTML = totalsMarkup(company);
        updatePaymentDateTotals();
        renderOverview();
        renderTabs();
        updateWhatsAppPreview();
        scheduleAutoSave();
      }

      function readActiveCompany(updateBalanceTimestamp = false) {
        const company = state.draft.companies[state.activeCompany];
        if (company) {
          const val = $("balanceInput").value;
          company.balanceCents = val === "" ? 0 : (parseAmountCents(val) || 0);
          company.balance = company.balanceCents / 100;
          if (updateBalanceTimestamp && val.trim() === "") {
            /* Apagar o campo destica: o anterior continua só
               disponível ao lado da caixa, sem voltar sozinho. */
            Core.setUsePreviousBalance(company, false);
            company.balanceCents = 0;
            company.balance = 0;
            delete company.balanceUpdatedAt;
            delete company.balanceUpdatedAtISO;
          }
          if (updateBalanceTimestamp && val.trim() !== "") {
            const now = new Date();
            /* Desticado, digitar o saldo real manda e o anterior
               não sobrescreve. Tocado depois do tique, o ajuste
               mantém o tique e não volta ao valor anterior. */
            Core.markBalanceUpdated(company, company.balanceCents, now.toISOString(), {
              preservePreviousChoice: Core.usesPreviousBalance(company)
            });
            const day = String(now.getDate()).padStart(2, "0");
            const month = String(now.getMonth() + 1).padStart(2, "0");
            const year = now.getFullYear();
            const hours = String(now.getHours()).padStart(2, "0");
            const minutes = String(now.getMinutes()).padStart(2, "0");
            company.balanceUpdatedAt = `${day}/${month}/${year} às ${hours}:${minutes}`;
            const balUpdatedEl = $("balanceUpdatedAt");
            if (balUpdatedEl) {
              const preApplied = Core.isPreAppliedBalance(company);
              balUpdatedEl.textContent = preApplied
                ? `⚠️ ${Core.balanceOriginLabel(company)} · Atualizado em ${company.balanceUpdatedAt}`
                : `Atualizado em ${company.balanceUpdatedAt}`;
              balUpdatedEl.classList.toggle("is-preapplied", preApplied);
            }
            const balanceLabel = $("balanceInputLabel");
            if (balanceLabel) {
              balanceLabel.textContent = Core.isPreAppliedBalance(company)
                ? "💰 Saldo inicial (saldo anterior utilizado) (R$):"
                : "💰 Saldo bancário atual (R$):";
            }
          }
          renderPreviousBalanceToggle(company);
          if (company.periodManual === true) {
            company.startDate = $("startDate").value;
            company.endDate = $("endDate").value;
          } else {
            autoAdjustCompanyPeriod(company);
          }
          company.referenceTime = $("referenceTime").value;
        }
      }

      function readMetadata() {
        if (!state.draft) return;
        const activeCompany = state.draft.companies[state.activeCompany];
        if (activeCompany && activeCompany.periodManual === true) {
          activeCompany.startDate = $("startDate").value;
          activeCompany.endDate = $("endDate").value;
        } else if (activeCompany) {
          autoAdjustCompanyPeriod(activeCompany);
        }
        if (activeCompany) activeCompany.referenceTime = $("referenceTime").value;
        state.draft.startDate = activeCompany ? activeCompany.startDate || $("startDate").value : $("startDate").value;
        state.draft.endDate = activeCompany ? activeCompany.endDate || $("endDate").value : $("endDate").value;
        state.draft.referenceTime = $("referenceTime").value;
        readActiveCompany();
      }

      function renderOverview() {
        const companies = state.draft.companies;
        const summaries = companies.map((company) => companyFinance(company));
        const total = Core.sumSummaries(summaries);
        const breakdown = (key) => companies.map((company, index) => `
          <div class="stat-breakdown-row">
            <span title="${escapeHTML(company.name || `Empresa ${index + 1}`)}">${escapeHTML(company.name || `Empresa ${index + 1}`)}</span>
            <strong>${formatCentsBR(summaries[index][key])}</strong>
          </div>`).join("");
        $("overallReceipts").textContent = formatCentsBR(total.receiptsCents);
        $("receiptsByCompany").innerHTML = breakdown("receiptsCents");
        $("overallBalance").textContent = formatCentsBR(total.balanceCents);
        const overallBalanceLabel = $("overallBalanceLabel");
        if (overallBalanceLabel) {
          overallBalanceLabel.textContent = companies.some((company) =>
              Core.isPreAppliedBalance(company))
            ? "Saldo inicial (saldo anterior utilizado)"
            : "Saldo bancário atual";
        }
        $("overallGeneral").textContent = formatCentsBR(total.payableCents);
        $("overallOpen").textContent = formatCentsBR(total.openForBalanceCents);
        $("overallPaid").textContent = formatCentsBR(total.paidCents);
        $("overallFinal").textContent = formatCentsBR(total.afterOpenCents);
        $("overallFinalCard").classList.toggle("is-negative", total.afterOpenCents < 0);
        $("overallFinalCard").classList.toggle("is-positive", total.afterOpenCents >= 0);
        const projectedEl = $("overallProjected");
        if (projectedEl) {
          projectedEl.textContent = formatCentsBR(total.projectedCents);
          $("projectedByCompany").innerHTML = breakdown("projectedCents");
          $("overallProjectedCard").classList.toggle("is-negative", total.projectedCents < 0);
          $("overallProjectedCard").classList.toggle("is-positive", total.projectedCents >= 0);
        }
        $("balanceByCompany").innerHTML = breakdown("balanceCents");
        $("generalByCompany").innerHTML = breakdown("payableCents");
        $("openByCompany").innerHTML = breakdown("openForBalanceCents");
        $("paidByCompany").innerHTML = breakdown("paidCents");
        $("finalByCompany").innerHTML = breakdown("afterOpenCents");
      }

      /* Histórico de Levantamentos (Fase 2 + organização semanal):
         - salvar cria uma NOVA VERSÃO, nunca sobrescreve o original;
         - ao virar o dia, o dia anterior é salvo no histórico/backup e a
           área de trabalho abre no dia atual;
         - dia passado sem pendência fecha, fica no topo organizado por
           semana (segunda a domingo), só com o sintético e totais
           congelados; botão + abre o detalhe e − fecha;
         - dia anterior com pendência também sai da área de trabalho, mas
           NÃO é marcado como fechado: continua ativo e visível no topo;
         - pendência = lançamento não pago ou recebimento não confirmado. */
      function reportStatusKind(payment) { return statusCountAs(payment.status); }
      function latestReportsByRoot(reports) {
        const byRoot = new Map();
        reports.forEach((report) => {
          if (report.supersededBySplit === true || report.supersededByConsolidation === true || report.supersededByJoin === true) return;
          const rootId = report.rootId || report.id;
          const current = byRoot.get(rootId);
          if (!current || (report.version || 1) > (current.version || 1) ||
              ((report.version || 1) === (current.version || 1) && String(report.savedAt) > String(current.savedAt))) {
            byRoot.set(rootId, report);
          }
        });
        return [...byRoot.values()];
      }
      /* Sintético do card de baixo representa o mesmo conjunto do
         detalhe da semana (segunda e sábado entram), não a janela
         recortada de cima nem o período do rascunho atual. Frozen
         velho que não bate com o detalhe é recalculado. */
      function historyPeriodOf(company, report) {
        return Core.historyCompanyPeriod(company, report);
      }
      function syntheticTotalsOf(report) {
        const fresh = Core.frozenTotalsFor(report, reportStatusKind,
          (company) => historyPeriodOf(company, report));
        const frozen = report.frozenTotals;
        if (frozen && ["balanceCents", "payableCents", "paidCents", "openForBalanceCents", "receiptsCents"]
            .every((field) => Number(frozen[field]) === Number(fresh[field]))) {
          return frozen;
        }
        return fresh;
      }
      function ensureClosedFrozen(reports) {
        let changed = false;
        const today = todayISO();
        reports.forEach((report) => {
          if (!Core.isClosedReport(report, today, reportStatusKind)) return;
          const fresh = syntheticTotalsOf(report);
          if (!report.frozenTotals || fresh !== report.frozenTotals) {
            report.frozenTotals = fresh;
            report.closedAt = report.closedAt || new Date().toISOString();
            changed = true;
          }
        });
        if (changed) writeHistoryReports(reports);
        return reports;
      }
      /* Sintético do histórico: fileira de métricas nomeadas e
         centralizadas (mesma leitura na semana e no dia), em vez de
         frase corrida. Os dois saldos levam o nome completo. */
      function syntheticMetricsHtml(totals, projectedLabel = "Saldo projetado com recebimentos") {
        const metric = (label, cents, tone) =>
          `<div class="history-metric ${tone}${cents < 0 ? " is-negative" : ""}"><span class="history-metric-label">${escapeHTML(label)}</span><strong class="history-metric-value">${escapeHTML(formatCentsBR(cents))}</strong></div>`;
        return `<div class="history-metrics">
          ${metric("Pago", totals.paidCents, "tone-paid")}
          ${metric("Em aberto", totals.openForBalanceCents, "tone-open")}
          ${metric("Recebimentos", totals.receiptsCents, "tone-receipt")}
          ${metric("Saldo após pagamentos em aberto", totals.afterOpenCents, "tone-final")}
          ${metric(projectedLabel, totals.projectedCents, "tone-final")}
        </div>`;
      }
      function reportTitleLine(report) {
        const companies = report.companies.map((c) => c.name).filter(Boolean).join(", ");
        return `${dateBR(report.startDate)} a ${dateBR(report.endDate)}${companies ? " · " + companies : ""}`;
      }
      function reportSyntheticHtml(report) {
        return syntheticMetricsHtml(syntheticTotalsOf(report));
      }
      function historyToggleButton(kind, key, expanded, label) {
        return `<button class="history-toggle" type="button" data-history-${kind}-toggle="${escapeHTML(key)}" aria-expanded="${expanded ? "true" : "false"}" aria-label="${expanded ? "Fechar" : "Abrir"} ${escapeHTML(label)}" title="${expanded ? "Fechar detalhes" : "Mais detalhes"}">${expanded ? "−" : "+"}</button>`;
      }
      function historyDetailHtml(report, preservedVersions = []) {
        const frozen = syntheticTotalsOf(report);
        const detailCompanies = report.companies.map((company, index) => {
          const fc = frozen && frozen.companies[index];
          const paymentRows = (company.payments || []).map((payment) =>
            `<tr><td>${escapeHTML(dateBR(payment.dueDate))}</td><td class="history-detail-amount">${escapeHTML(formatCentsBR(Core.amountCentsOf(payment)))}</td><td>${escapeHTML(payment.description || "Sem descrição")}</td><td>${escapeHTML(getStatusConfig(payment.status).label)}</td></tr>`).join("");
          const receiptRows = (company.receipts || []).map((receipt) =>
            `<tr class="is-receipt"><td>${escapeHTML(dateBR(receipt.date))}</td><td class="history-detail-amount">${escapeHTML(formatCentsBR(Core.amountCentsOf(receipt)))}</td><td>📥 ${escapeHTML(receipt.description || "Recebimento")}</td><td>${receipt.confirmed === false ? "Recebimento não confirmado" : "Recebimento confirmado"}</td></tr>`).join("");
          const rows = paymentRows + receiptRows;
          return `<div class="history-detail-company">
            <strong class="history-detail-company-name">${escapeHTML(company.name || `Empresa ${index + 1}`)}</strong>
            ${Core.isPreAppliedBalance(company) ? `<div class="history-detail-line">⚠️ Saldo ${escapeHTML(formatCentsBR(Core.balanceCentsOf(company)))} — ${escapeHTML(Core.balanceOriginLabel(company).toLowerCase())}.</div>` : ""}
            ${fc ? syntheticMetricsHtml(fc) : ""}
            ${rows ? `<div class="history-detail-table-wrap"><table class="history-detail-table">
              <thead><tr><th>Data</th><th>Valor</th><th>Descrição</th><th>Situação</th></tr></thead>
              <tbody>${rows}</tbody>
            </table></div>` : '<div class="history-detail-line">Sem lançamentos.</div>'}
          </div>`;
        }).join("");
        const preservedHtml = preservedVersions.map((preserved) => `
          <div class="history-detail-company">
            <strong class="history-detail-company-name">🗄️ Cópia preservada ao apagar em cima — versão ${preserved.version || 1} (continua salva embaixo)</strong>
            ${historyDetailHtml(preserved)}
          </div>`).join("");
        return (detailCompanies || '<div class="history-detail-line">Sem lançamentos.</div>') + preservedHtml;
      }
      async function renderHistory() {
        if (!isSystemAuthenticated()) {
          $("historyList").innerHTML = `
            <div class="history-locked">
              <strong>🔒 Histórico protegido</strong>
              <span>Desbloqueie o sistema para visualizar os levantamentos salvos.</span>
              <button class="button small primary" type="button" id="unlockHistoryButton">🔓 Desbloquear Sistema</button>
            </div>`;
          $("unlockHistoryButton").addEventListener("click", () => applySystemLockUI(true));
          return;
        }
        /* Duplicados da mesma semana já gravados (preservado com dados
           + salvamento novo vazio, por exemplo) se consolidam ao abrir
           o histórico: um card só por semana útil, sem perder
           lançamento de nenhum dos dois. */
        const consolidated = Core.consolidateDuplicateWeekReports(
          splitLegacyMultiWeekReports(readHistoryReports()));
        if (consolidated.changed) writeHistoryReports(consolidated.reports);
        const allReports = ensureClosedFrozen(consolidated.reports);
        const latestByRoot = latestReportsByRoot(allReports);
        const latestIds = new Set(latestByRoot.map((report) => String(report.id)));
        /* Cópia preservada ao apagar em cima continua salva embaixo e
           acessível no detalhe do card da semana — sem virar um
           segundo card do mesmo período: em cima apaga para não ficar
           massante, embaixo não apaga. */
        const preservedOlder = allReports.filter((report) =>
          report.preservedBeforeTopDeletion === true && !latestIds.has(String(report.id)) &&
          report.supersededBySplit !== true && report.supersededByConsolidation !== true && report.supersededByJoin !== true);
        const preservedVersionsOf = (report) => preservedOlder.filter((preserved) =>
          String(preserved.rootId || preserved.id) === String(report.rootId || report.id) ||
          Core.reportWeekKeyOf(preserved) === Core.reportWeekKeyOf(report));
        const latest = [...latestByRoot]
          .sort((a, b) => String(b.endDate).localeCompare(String(a.endDate)) || String(b.savedAt).localeCompare(String(a.savedAt)));
        const today = todayISO();
        const term = normalizeText(state.historySearch || "");
        const matches = (report) => {
          if (!term) return true;
          const week = Core.weekRangeForISODate(report.endDate);
          return normalizeText(
            `${dateBR(report.startDate)} ${dateBR(report.endDate)} ${week ? week.label : ""} ${report.companies.map((c) => c.name).join(" ")}`
          ).includes(term);
        };
        const closed = latest.filter((report) => Core.reportWeekState(report, today, reportStatusKind) === "closed" && matches(report));
        const activeAll = latest.filter((report) => Core.reportWeekState(report, today, reportStatusKind) !== "closed" && matches(report));
        /* Semana útil já encerrada com pendência desce para dias
           anteriores; semana atual/futura fica nos ativos. */
        const pastPending = activeAll.filter((report) =>
          Core.reportWeekState(report, today, reportStatusKind) === "past-pending");
        const currentActiveAll = activeAll.filter((report) => !pastPending.includes(report));
        const limit = state.historyLimit || 20;
        const active = currentActiveAll.slice(0, limit);
        const versionCount = (report) => allReports.filter((r) =>
          (r.rootId || r.id) === (report.rootId || report.id) &&
          r.supersededBySplit !== true && r.supersededByConsolidation !== true && r.supersededByJoin !== true).length;
        const versionLabel = (report) => `versão ${report.version || 1}${versionCount(report) > 1 ? ` de ${versionCount(report)}` : ""}`;
        const preservedLabel = (report) => (report.preservedBeforeTopDeletion || preservedVersionsOf(report).length)
          ? " · 🗄️ preservado ao apagar em cima — continua salvo embaixo" : "";
        const joinedLabel = (report) => Core.isJoinedWeeksReport(report)
          ? ` · 🗓️ Semanas juntas (${Core.reportWeekKeysOf(report).length} semanas, um levantamento só, saldo compartilhado)` : "";
        const preAppliedLabel = (report) => {
          const companies = report.companies || [];
          if (companies.some((company) => Core.isPreAppliedBalance(company))) {
            return ` · ⚠️ ${Core.PRE_APPLIED_BALANCE_LABEL}`;
          }
          return "";
        };

        const closedDayHtml = (report) => {
          const expanded = state.expandedHistoryDays.has(String(report.id));
          return `<div class="history-item history-closed">
            <div class="history-day-main">
              ${historyToggleButton("day", report.id, expanded, `detalhes de ${dateBR(report.endDate)}`)}
              <div class="history-summary">
                <span class="history-title">📅 ${escapeHTML(reportTitleLine(report))}</span>
                <span class="history-meta">Fechado · tudo pago/confirmado · ${versionLabel(report)}${joinedLabel(report)}${preAppliedLabel(report)}${preservedLabel(report)}</span>
                ${reportSyntheticHtml(report)}
              </div>
            </div>
            <div class="history-detail"${expanded ? "" : " hidden"}>${historyDetailHtml(report, preservedVersionsOf(report))}
              <div class="history-actions">
                ${isMasterAuthenticated() ? `<button class="button small" type="button" data-reopen="${escapeHTML(report.id)}">Reabrir para corrigir (${escapeHTML(auth.adminLabel || "Master")})</button>` : ""}
                <button class="button small danger" type="button" data-delete="${escapeHTML(report.id)}">Excluir</button>
              </div>
            </div>
          </div>`;
        };

        const weekGroups = Core.groupClosedReportsByWeek(closed, reportStatusKind, (company, report) => historyPeriodOf(company, report));
        const closedHtml = weekGroups.length ? `
          <div class="history-closed-heading">🔒 Histórico fechado por semana — só o sintético; use + para detalhes</div>
          ${weekGroups.map((group) => {
            const expanded = Boolean(term) || state.expandedHistoryWeeks.has(group.key);
            const totals = group.totals;
            return `<section class="history-week" aria-label="${escapeHTML(group.label)}">
              <div class="history-week-header">
                ${historyToggleButton("week", group.key, expanded, group.label)}
                <div class="history-summary">
                  <span class="history-title">🗓️ ${escapeHTML(group.label)} · ${group.reports.length} dia(s) fechado(s)</span>
                  ${syntheticMetricsHtml(totals, "Saldo projetado com recebimentos (soma dos dias)")}
                </div>
              </div>
              <div class="history-week-days"${expanded ? "" : " hidden"}>
                ${group.reports.map(closedDayHtml).join("")}
              </div>
            </section>`;
          }).join("")}` : "";

        const pastPendingHtml = pastPending.length ? `
          <div class="history-closed-heading history-pending-heading">⚠️ Dias anteriores com pendência — salvos no histórico, ainda ativos</div>
          ${pastPending.map((report) => {
            const pendencies = Core.reportPendencies(report, reportStatusKind);
            const expanded = state.expandedHistoryDays.has(String(report.id));
            return `<div class="history-item history-past-pending">
              <div class="history-day-main">
                ${historyToggleButton("day", report.id, expanded, `detalhes de ${dateBR(report.endDate)}`)}
                <div class="history-summary">
                  <span class="history-title">📅 ${escapeHTML(reportTitleLine(report))}</span>
                  <span class="history-meta">⚠️ ${pendencies.total} pendência(s): ${pendencies.payments} lançamento(s) não pago(s) e ${pendencies.receipts} recebimento(s) não confirmado(s) · ${versionLabel(report)}${joinedLabel(report)}${preAppliedLabel(report)}${preservedLabel(report)}</span>
                  ${reportSyntheticHtml(report)}
                </div>
                <div class="history-actions">
                  <button class="button small" type="button" data-load="${escapeHTML(report.id)}">Abrir</button>
                  <button class="button small danger" type="button" data-delete="${escapeHTML(report.id)}">Excluir</button>
                </div>
              </div>
              <div class="history-detail"${expanded ? "" : " hidden"}>${historyDetailHtml(report, preservedVersionsOf(report))}</div>
            </div>`;
          }).join("")}` : "";

        const activeHtml = active.length ? `
          <div class="history-closed-heading">📂 Levantamentos ativos</div>
          ${active.map((report) => {
            const label = `${dateBR(report.startDate)} a ${dateBR(report.endDate)}`;
            const dateSaved = new Date(report.savedAt).toLocaleString("pt-BR");
            const totalPayments = report.companies.reduce((sum, c) => sum + (c.payments ? c.payments.length : 0), 0);
            const pendencies = Core.reportPendencies(report, reportStatusKind).total;
            const expanded = state.expandedHistoryDays.has(String(report.id));
            return `
            <div class="history-item history-active">
              <div class="history-day-main">
                ${historyToggleButton("day", report.id, expanded, `detalhes de ${label}`)}
                <div class="history-summary">
                  <div class="history-title">📅 Levantamento: ${escapeHTML(label)}</div>
                  <div class="history-meta">Salvo em ${escapeHTML(dateSaved)} · ${report.companies.length} empresas · ${totalPayments} lançamento(s) · ${versionLabel(report)}${pendencies ? ` · ${pendencies} pendência(s)` : ""}${joinedLabel(report)}${preAppliedLabel(report)}${preservedLabel(report)}</div>
                  ${reportSyntheticHtml(report)}
                </div>
                <div class="history-actions">
                  <button class="button small" type="button" data-load="${escapeHTML(report.id)}">Abrir</button>
                  <button class="button small danger" type="button" data-delete="${escapeHTML(report.id)}">Excluir</button>
                </div>
              </div>
              <div class="history-detail"${expanded ? "" : " hidden"}>${historyDetailHtml(report, preservedVersionsOf(report))}</div>
            </div>`;
          }).join("")}
          ${currentActiveAll.length > active.length ? `<button class="button small" type="button" id="historyMoreButton">Mostrar mais (${currentActiveAll.length - active.length} restante(s))</button>` : ""}` : "";

        /* Ordem do Thiago: levantamentos ativos acima dos dias
           anteriores com pendência; histórico fechado por último. */
        $("historyList").innerHTML = (activeHtml + pastPendingHtml + closedHtml) ||
          `<div class="empty-history">Nenhum levantamento salvo ainda. Crie o primeiro acima e clique em 'Salvar Levantamento'.</div>`;

        $("historyList").querySelectorAll("[data-history-week-toggle]").forEach((button) => {
          button.addEventListener("click", () => {
            const key = button.dataset.historyWeekToggle;
            if (state.expandedHistoryWeeks.has(key)) state.expandedHistoryWeeks.delete(key);
            else state.expandedHistoryWeeks.add(key);
            renderHistory().catch(showError);
          });
        });
        $("historyList").querySelectorAll("[data-history-day-toggle]").forEach((button) => {
          button.addEventListener("click", () => {
            const key = button.dataset.historyDayToggle;
            if (state.expandedHistoryDays.has(key)) state.expandedHistoryDays.delete(key);
            else state.expandedHistoryDays.add(key);
            renderHistory().catch(showError);
          });
        });
        $("historyList").querySelectorAll("[data-load]").forEach((button) => {
          button.addEventListener("click", () => loadReport(Number(button.dataset.load)).catch(showError));
        });
        $("historyList").querySelectorAll("[data-reopen]").forEach((button) => {
          button.addEventListener("click", () => loadReport(Number(button.dataset.reopen), "local", true).catch(showError));
        });
        $("historyList").querySelectorAll("[data-delete]").forEach((button) => {
          button.addEventListener("click", () => deleteReport(Number(button.dataset.delete)).catch(showError));
        });
        const moreButton = $("historyMoreButton");
        if (moreButton) moreButton.addEventListener("click", () => {
          state.historyLimit = (state.historyLimit || 20) + 20;
          renderHistory().catch(showError);
        });
      }

      function validateDraft() {
        if (!state.draft.startDate || !state.draft.endDate) throw new Error("Informe as datas inicial e final do levantamento.");
        if (state.draft.endDate < state.draft.startDate) throw new Error("A data final não pode ser anterior à data inicial.");
        for (const company of state.draft.companies) {
          for (const payment of company.payments) {
            if (payment.amount === "" || !Number.isFinite(Number(payment.amount)) || Number(payment.amount) < 0) {
              throw new Error(`Confira os valores dos lançamentos de ${company.name}.`);
            }
            const remType = paymentRemittanceType(payment);
            if (statusRequiresRemittance(payment.status)) {
              if (!isPendingMethod(remType) && !getRemittanceMethodConfig(remType)) {
                throw new Error(`Selecione o método no banco/remessa em ${company.name}.`);
              }
              if (!isPendingMethod(remType) && methodRequiresDate(remType) && !paymentRemittanceDate(payment)) {
                throw new Error(`Informe a data da remessa de ${company.name}.`);
              }
            }
            if (!payment.dueDate) throw new Error(`Informe o vencimento de todos os lançamentos de ${company.name}.`);
            if (!payment.description.trim()) throw new Error(`Informe a descrição de todos os lançamentos de ${company.name}.`);
          }
          for (const receipt of getCompanyReceipts(company)) {
            if (receipt.amount === "" || !Number.isFinite(Number(receipt.amount)) || Number(receipt.amount) < 0) {
              throw new Error(`Confira os valores dos recebimentos de ${company.name}.`);
            }
            if (!receipt.date) throw new Error(`Informe a data de todos os recebimentos de ${company.name}.`);
          }
        }
      }

      function comparableReport(item) {
        return JSON.stringify({
          startDate: item.startDate, endDate: item.endDate, referenceTime: item.referenceTime, companies: item.companies
        });
      }

      /* Relatório antigo já salvo atravessando semanas (antes da
         divisão): nasce um relatório por semana a partir dele e o
         original fica marcado como substituído — continua no
         histórico/backup, só sai da lista para não duplicar. Nada é
         apagado; abrir qualquer semana traz só os itens dela. */
      function splitLegacyMultiWeekReports(reports) {
        /* Card junto já salvo (PR #40) se separa por semana embaixo
           ao carregar, sem perder lançamento: em cima pode trabalhar
           junto, embaixo nunca fica card junto. */
        const separatedJoined = Core.separateJoinedReportsBelow(reports, reportStatusKind);
        reports = separatedJoined.reports;
        const latestIds = new Set(latestReportsByRoot(reports).map((r) => String(r.id)));
        let changed = separatedJoined.changed;
        const additions = [];
        reports.forEach((report) => {
          const visible = latestIds.has(String(report.id)) || report.preservedBeforeTopDeletion === true;
          if (!visible || report.supersededBySplit === true) return;
          const segments = Core.splitReportByWorkWeek(report, reportStatusKind);
          /* Só semana com movimento vira card: segmento vazio de
             semana intermediária (saldo copiado) não nasce. Sem
             movimento nenhum, o original fica como está. */
          const itemSegments = segments.filter((segment) => Core.reportItemCount(segment) > 0);
          if (segments.length < 2 || !itemSegments.length) return;
          const splitGroupId = report.splitGroupId || report.rootId || report.id;
          let allRepresented = true;
          itemSegments.forEach((segment, index) => {
            const existing = [...reports, ...additions].find((r) =>
              r !== report &&
              String(r.splitGroupId || "") === String(splitGroupId) &&
              Core.reportWeekKeyOf(r) === segment.weekKey &&
              r.supersededBySplit !== true && r.supersededByConsolidation !== true && r.supersededByJoin !== true);
            if (existing) {
              /* Segmento já existe mas pode estar desatualizado
                 (item novo ficou no original expandido): une os
                 itens que faltam nele em vez de só marcar o
                 original como substituído e perder o item. */
              if (!Core.reportContainsReportItems(existing, segment)) {
                const merged = Core.mergeReportItems(existing, segment).report;
                merged.id = existing.id;
                merged.rootId = existing.rootId || existing.id;
                merged.version = existing.version || 1;
                merged.splitGroupId = splitGroupId;
                merged.weekKey = segment.weekKey;
                merged.savedAt = existing.savedAt;
                if (report.preservedBeforeTopDeletion === true) merged.preservedBeforeTopDeletion = true;
                delete merged.frozenTotals;
                delete merged.closedAt;
                Object.keys(existing).forEach((key) => { delete existing[key]; });
                Object.assign(existing, merged);
                changed = true;
              }
              if (!Core.reportContainsReportItems(existing, segment)) allRepresented = false;
              return;
            }
            segment.id = Date.now() + Math.floor(Math.random() * 1000) + index;
            segment.rootId = segment.id;
            segment.version = 1;
            segment.splitGroupId = splitGroupId;
            segment.splitFromId = report.id;
            segment.savedAt = report.savedAt;
            segment.schemaVersion = 2;
            if (report.preservedBeforeTopDeletion === true) segment.preservedBeforeTopDeletion = true;
            additions.push(segment);
          });
          /* Original só sai da lista se cada semana com movimento
             estiver representada por segmento com os itens dela. */
          if (allRepresented) {
            report.supersededBySplit = true;
            changed = true;
          }
        });
        if (!changed) return reports;
        const next = [...additions, ...reports];
        writeHistoryReports(next);
        return readHistoryReports();
      }

      /* Grava um rascunho no histórico/backup sem sobrescrever versões.
         Levantamento que atravessa mais de uma semana útil é salvo
         como um relatório por semana (regra do Thiago, 21/12/2026),
         cada semana com sua própria cadeia de versões ligada pelo
         splitGroupId; salvar de novo atualiza a versão de cada semana
         sem duplicar relatório. Com closeIfEligible, semana passada
         sem pendência recebe totais congelados e closedAt; com
         pendência, fica ativa e depois desce para dias anteriores. */
      async function archiveDraftToHistory(draft, options = {}) {
        const base = JSON.parse(JSON.stringify(draft));
        base.savedAt = new Date().toISOString();
        base.schemaVersion = 2;
        delete base._storage;
        delete base._reopenedFrom;
        delete base._workDateISO;
        delete base._reportWeekKey;
        /* Em cima Juntos compartilha o saldo; ao salvar, embaixo
           fica separado por semana (retorno do Thiago, 22/12/2026):
           um relatório por semana útil, sem card junto no
           histórico. Da segunda semana em diante a caixa nasce
           desticada, com a sobra só disponível para conferência;
           tique/ajuste/saldo real já salvos naquela semana ficam. */
        const joinedDraft = Core.isJoinedWeeksReport(base);
        const joinedFromIds = joinedDraft
          ? [...new Set([...(base._joinedFromReportIds || []), ...(base.joinedFromReportIds || [])]
              .filter((id) => id !== null && id !== undefined && id !== "").map(String))]
          : [];
        delete base._joinedFromReportIds;
        const segments = Core.splitReportByWorkWeek(base, reportStatusKind);
        /* Card junto antigo se separa embaixo e duplicados da mesma
           semana consolidam antes de salvar, para o salvamento cair
           no card separado certo de cada semana. */
        const consolidated = Core.consolidateDuplicateWeekReports(
          splitLegacyMultiWeekReports(readHistoryReports()));
        const history = consolidated.reports;
        const splitGroupId = segments.length > 1
          ? (base.splitGroupId || base.rootId || base.id || (Date.now() + Math.floor(Math.random() * 1000)))
          : (base.splitGroupId || null);
        let changed = consolidated.changed;
        const savedRecords = [];
        const anySegmentHasItems = segments.some((segment) => Core.reportItemCount(segment) > 0);

        segments.forEach((segment, segmentIndex) => {
          segment.savedAt = base.savedAt;
          segment.schemaVersion = 2;
          if (splitGroupId) segment.splitGroupId = splitGroupId;
          /* Segmento de baixo nunca é card junto, mesmo vindo do
             conjunto junto de cima. */
          delete segment.weeksMode;
          delete segment.joinedWeekKeys;
          delete segment.joinedFromReportIds;
          /* Identidade primeiro (splitGroupId/id da mesma semana);
             sem ela — rascunho novo do mesmo período — o relatório
             da semana útil é reaproveitado, nunca um segundo card. */
          const byIdentity = segments.length > 1
            ? history
                .filter((r) => String(r.splitGroupId || "") === String(splitGroupId) &&
                  Core.reportWeekKeyOf(r) === segment.weekKey && r.supersededBySplit !== true && r.supersededByConsolidation !== true && r.supersededByJoin !== true)
                .sort((a, b) => (b.version || 1) - (a.version || 1) ||
                  String(b.savedAt).localeCompare(String(a.savedAt)))[0] || null
            : (draft.id !== null && draft.id !== undefined
                ? history.find((r) => String(r.id) === String(draft.id) &&
                    Core.reportWeekKeyOf(r) === segment.weekKey &&
                    r.supersededBySplit !== true && r.supersededByConsolidation !== true && r.supersededByJoin !== true) || null
                : null);
          const existing = byIdentity || Core.findWeekReportToReuse(history, segment);
          const foundByWeekReuse = Boolean(existing && !byIdentity);
          const segmentEmpty = Core.reportItemCount(segment) === 0;

          /* Semana vazia intermediária (item distante cria semanas
             no meio só com saldo copiado) não cria card. Sem
             movimento em semana nenhuma, só o primeiro segmento
             pode nascer como card de saldo — saldo não se copia
             para cada semana do período. */
          if (segmentEmpty && !existing &&
              ((anySegmentHasItems && segments.length > 1) ||
               (!anySegmentHasItems && segmentIndex > 0))) {
            return;
          }
          /* Salvamento vazio sem conteúdo e sem relatório da semana
             não cria card. */
          if (segmentEmpty && !existing && !Core.reportHasContent(segment)) {
            segment.id = null;
            segment.rootId = null;
            segment.version = 1;
            savedRecords.push(segment);
            return;
          }

          /* Reaproveitar o relatório da semana UNE os itens dele com
             os novos — salvar terça sem o item de segunda não faz a
             segunda sumir. Salvar só saldo novo sobre semana com
             lançamentos atualiza o saldo e mantém os itens. Já
             salvar nova versão do próprio relatório aberto (mesma
             identidade, com itens) substitui: apagar em cima e
             salvar não ressuscita o apagado no card (a cópia
             preservada continua embaixo, no detalhe). */
          let toSave = segment;
          if (existing && (foundByWeekReuse || segmentEmpty)) {
            toSave = Core.mergeReportItems(segment, existing).report;
            toSave.savedAt = base.savedAt;
            toSave.schemaVersion = 2;
            if (splitGroupId) toSave.splitGroupId = splitGroupId;
            else if (existing.splitGroupId) toSave.splitGroupId = existing.splitGroupId;
            delete toSave.weeksMode;
            delete toSave.joinedWeekKeys;
            delete toSave.joinedFromReportIds;
          }
          if (segmentIndex > 0 && existing) {
            Core.preservePreviousBalanceChoices(toSave, existing);
          }
          /* Saldo atualizado próprio daquela semana (card que não
             foi o juntado neste conjunto) manda sobre o anterior
             ticado sem ajuste: ele não volta por cima do real. */
          if (joinedDraft && existing &&
              !joinedFromIds.includes(String(existing.id)) &&
              !joinedFromIds.includes(String(existing.rootId || existing.id))) {
            Core.preserveUpdatedOwnBalances(toSave, existing);
          }
          const closed = Boolean(options.closeIfEligible &&
            Core.isClosedReport(toSave, todayISO(), reportStatusKind));
          let savedRecord = toSave;

          if (existing && Core.canonicalSaveReport(existing) ===
              Core.canonicalSaveReport(toSave)) {
            savedRecord = existing;
            if (options.preservedBeforeTopDeletion && !existing.preservedBeforeTopDeletion) {
              existing.preservedBeforeTopDeletion = true;
              changed = true;
            }
            if (closed && syntheticTotalsOf(existing) !== existing.frozenTotals) {
              existing.frozenTotals = syntheticTotalsOf(existing);
              existing.closedAt = existing.closedAt || new Date().toISOString();
              changed = true;
            }
          } else if (existing) {
            toSave.rootId = existing.rootId || existing.id;
            toSave.parentId = existing.id;
            toSave.version = (existing.version || 1) + 1;
            toSave.id = Date.now() + Math.floor(Math.random() * 1000) + segmentIndex;
            if (options.preservedBeforeTopDeletion ||
                ((foundByWeekReuse || segmentEmpty) &&
                 existing.preservedBeforeTopDeletion === true)) {
              toSave.preservedBeforeTopDeletion = true;
            } else {
              delete toSave.preservedBeforeTopDeletion;
            }
            delete toSave.closedAt;
            delete toSave.frozenTotals;
            if (closed) {
              toSave.frozenTotals = Core.frozenTotalsFor(toSave, reportStatusKind,
                (company) => historyPeriodOf(company, toSave));
              toSave.closedAt = new Date().toISOString();
            }
            history.unshift(toSave);
            changed = true;
          } else {
            toSave.id = Date.now() + Math.floor(Math.random() * 1000) + segmentIndex;
            toSave.rootId = toSave.id;
            toSave.version = 1;
            if (options.preservedBeforeTopDeletion) toSave.preservedBeforeTopDeletion = true;
            else delete toSave.preservedBeforeTopDeletion;
            delete toSave.closedAt;
            delete toSave.frozenTotals;
            if (closed) {
              toSave.frozenTotals = Core.frozenTotalsFor(toSave, reportStatusKind,
                (company) => historyPeriodOf(company, toSave));
              toSave.closedAt = new Date().toISOString();
            }
            history.unshift(toSave);
            changed = true;
          }
          savedRecords.push(savedRecord);
        });

        /* Salvar o conjunto junto NÃO esconde card separado nem
           grava card junto: cada semana já foi gravada separada
           acima, reaproveitando o card da semana dela. */

        /* Rascunho aberto de um relatório antigo inteiro: o original
           sai da lista (continua no backup) e as semanas assumem —
           só se cada semana com movimento foi salva. */
        if (segments.length > 1 && draft.id !== null && draft.id !== undefined) {
          const original = history.find((r) => String(r.id) === String(draft.id) &&
            !savedRecords.includes(r) && r.supersededBySplit !== true);
          if (original && Core.splitReportByWorkWeek(original, reportStatusKind).length > 1 &&
              segments.filter((segment) => Core.reportItemCount(segment) > 0)
                .every((segment) => savedRecords.some((record) =>
                  Core.reportWeekKeyOf(record) === segment.weekKey &&
                  Core.reportContainsReportItems(record, segment)))) {
            original.supersededBySplit = true;
            changed = true;
          }
        }

        const today = todayISO();
        const primary = savedRecords.find((r) => r.startDate <= today && today <= r.endDate) ||
          savedRecords.find((r) => r.startDate > today) || savedRecords[savedRecords.length - 1];
        const pendencies = savedRecords.reduce((acc, record) => {
          const item = Core.reportPendencies(record, reportStatusKind);
          return {
            payments: acc.payments + item.payments,
            receipts: acc.receipts + item.receipts,
            total: acc.total + item.total
          };
        }, { payments: 0, receipts: 0, total: 0 });
        const closed = savedRecords.length > 0 && savedRecords.every((record) =>
          Core.isClosedReport(record, today, reportStatusKind));

        if (changed) {
          const ok = await writeHistoryReports(history);
          if (ok === false) return { ok: false, record: primary, records: savedRecords, changed, closed, pendencies, splitGroupId };
        }
        return { ok: true, record: primary, records: savedRecords, changed, closed, pendencies, splitGroupId };
      }


      /* Apagar em cima não apaga embaixo (pedido do Thiago): antes de
         remover lançamento/recebimento, limpar a empresa ou iniciar
         outro levantamento na área de trabalho, o estado atual é
         preservado no histórico/semana lá embaixo. Se ele salvar depois
         a versão já sem o lançamento, a cópia preservada continua
         visível embaixo (renderHistory inclui preservados antigos).
         Se não der para preservar, não apaga em cima. */
      function meaningfulTopItem(item, kind) {
        if (!item) return false;
        const description = String(item.description || "").trim();
        const amount = Number(item.amountCents) > 0 || Number(item.amount) > 0;
        const date = kind === "receipt" ? item.date : item.dueDate;
        return Boolean(description || amount || date);
      }
      function topItemKey(item, kind) {
        const normalized = kind === "receipt" ? normalizeImportedReceipt(item) : normalizeImportedPayment(item);
        return normalized ? JSON.stringify(normalized) : null;
      }
      /* Preservação por semana: cada segmento do rascunho só casa
         com relatório preservado da MESMA semana (e, havendo
         identidade, do mesmo root/grupo). Rascunho novo sem id/root
         nunca casa qualquer preservado antigo — preservado de outra
         semana não é contaminado nem expandido. */
      function meaningfulSegment(segment) {
        const clone = JSON.parse(JSON.stringify(segment));
        clone.companies = (clone.companies || []).map((company) => ({
          ...company,
          payments: (company.payments || []).filter((item) => meaningfulTopItem(item, "payment")),
          receipts: (company.receipts || []).filter((item) => meaningfulTopItem(item, "receipt"))
        }));
        return clone;
      }
      function segmentPreservedBelow(segment, reports) {
        const preserved = (reports || []).filter((report) =>
          report.preservedBeforeTopDeletion === true &&
          Core.reportWeekKeyOf(report) === segment.weekKey);
        if (!preserved.length) return false;
        let combined = preserved[0];
        preserved.slice(1).forEach((report) => {
          combined = Core.mergeReportItems(combined, report).report;
        });
        return Core.reportContainsReportItems(combined, meaningfulSegment(segment));
      }
      function draftItemsPreservedBelow() {
        const reports = readHistoryReports();
        return Core.splitReportByWorkWeek(state.draft, reportStatusKind)
          .filter((segment) => Core.reportItemCount(meaningfulSegment(segment)) > 0)
          .every((segment) => segmentPreservedBelow(segment, reports));
      }
      async function preserveDraftBelowBeforeTopDeletion() {
        readMetadata();
        const hasItems = state.draft.companies.some((company) =>
          (company.payments || []).some((item) => meaningfulTopItem(item, "payment")) ||
          (company.receipts || []).some((item) => meaningfulTopItem(item, "receipt")));
        if (!hasItems) return true;
        const invalid = !isValidISODate(state.draft.startDate) || !isValidISODate(state.draft.endDate) ||
          state.draft.companies.some((company) =>
            (company.payments || []).some((item) => meaningfulTopItem(item, "payment") && !topItemKey(item, "payment")) ||
            (company.receipts || []).some((item) => meaningfulTopItem(item, "receipt") && !topItemKey(item, "receipt")));
        if (invalid) {
          notify("Não apaguei em cima: confira datas/valores para o lançamento ficar salvo embaixo no histórico/semana.", true);
          return false;
        }
        const rootId = state.draft.rootId || state.draft.id;
        const splitGroupId = state.draft.splitGroupId || rootId;
        const matchesIdentity = (report, segment) =>
          Core.reportWeekKeyOf(report) === segment.weekKey &&
          (!rootId ||
            String(report.rootId || report.id) === String(rootId) ||
            String(report.splitGroupId || "") === String(splitGroupId));
        const itemSegments = Core.splitReportByWorkWeek(state.draft, reportStatusKind)
          .filter((segment) => Core.reportItemCount(meaningfulSegment(segment)) > 0);
        const fail = () => {
          notify("Não apaguei em cima: não foi possível preservar embaixo no histórico. Exporte um backup agora.", true);
          return false;
        };

        for (const segment of itemSegments) {
          let history = readHistoryReports();
          if (segmentPreservedBelow(segment, history)) continue;
          const preserved = history.filter((report) =>
            report.preservedBeforeTopDeletion === true && matchesIdentity(report, segment));
          /* Target preservado já contaminado com item de outra
             semana não recebe união nova (não expandir target
             multi-semana com weekKey velho): o segmento é arquivado
             no card da semana dele e a divisão legada separa o
             target depois, sem perder item. */
          const monday = segment.weekKey;
          const sunday = Core.addDaysISO(monday, 6);
          const target = preserved
            .filter((report) => (report.companies || []).every((company) =>
              [...(company.payments || []).map((item) => item.dueDate),
               ...(company.receipts || []).map((item) => item.date)]
                .every((date) => !Core.isValidISODate(date) || (date >= monday && date <= sunday))))
            .sort((a, b) => (b.version || 1) - (a.version || 1) ||
              String(b.savedAt || "").localeCompare(String(a.savedAt || "")))[0] || null;
          if (target) {
            const merged = Core.mergeReportItems(meaningfulSegment(segment), target).report;
            Core.preserveUpdatedOwnBalances(merged, target);
            merged.id = target.id;
            merged.rootId = target.rootId || target.id;
            merged.version = target.version || 1;
            if (target.splitGroupId) merged.splitGroupId = target.splitGroupId;
            else delete merged.splitGroupId;
            merged.weekKey = segment.weekKey;
            merged.preservedBeforeTopDeletion = true;
            merged.savedAt = new Date().toISOString();
            delete merged.frozenTotals;
            delete merged.closedAt;
            Object.keys(target).forEach((key) => { delete target[key]; });
            Object.assign(target, merged);
            const ok = await writeHistoryReports(history);
            if (ok === false || !segmentPreservedBelow(segment, readHistoryReports())) return fail();
            continue;
          }
          const alreadyBelow = history.find((report) =>
            matchesIdentity(report, segment) &&
            Core.reportContainsReportItems(report, meaningfulSegment(segment)));
          if (alreadyBelow) {
            alreadyBelow.preservedBeforeTopDeletion = true;
            const ok = await writeHistoryReports(history);
            if (ok === false || !segmentPreservedBelow(segment, readHistoryReports())) return fail();
            continue;
          }
          const result = await archiveDraftToHistory(
            { ...segment, id: null, rootId: null, splitGroupId: state.draft.splitGroupId || null },
            { preservedBeforeTopDeletion: true });
          if (!result.ok || !segmentPreservedBelow(segment, readHistoryReports())) return fail();
          if (itemSegments.length === 1 && !state.draft.id && result.record && result.record.id) {
            state.draft.id = result.record.id;
            state.draft.rootId = result.record.rootId || result.record.id;
            state.draft.version = result.record.version || 1;
          }
          if (result.splitGroupId && !state.draft.splitGroupId) {
            state.draft.splitGroupId = result.splitGroupId;
          }
        }
        if (!draftItemsPreservedBelow()) return fail();
        renderHistory().catch(showError);
        return true;
      }

      async function saveReport(silent = false) {
        if (state.savingReport) return;
        readMetadata();
        refreshSaveButton();
        try { validateDraft(); } catch (e) {
          refreshSaveButton();
          if (!silent) showError(e);
          return;
        }
        state.savingReport = true;
        refreshSaveButton();
        let saveOutcome = null;
        try {
          const result = await archiveDraftToHistory(state.draft);
          saveOutcome = result;
          if (!result.ok) {
            notify("Não foi possível gravar o histórico neste navegador — nada foi atualizado. Exporte um backup agora e tente de novo.", true);
            return;
          }
          if (result.record && result.record.id) {
            state.draft.id = result.record.id;
            state.draft.rootId = result.record.rootId || result.record.id;
            state.draft.version = result.record.version || 1;
          }
          if (result.splitGroupId) state.draft.splitGroupId = result.splitGroupId;
          state.draft._workDateISO = todayISO();
          if (!result.changed) {
            if (!silent) notify("Nenhuma alteração para salvar — o histórico continua como estava.");
            return;
          }
          if (!silent) notify(Core.isJoinedWeeksReport(state.draft)
            ? `Semanas juntas em cima salvas embaixo separadas por semana: ${result.records.length} relatório(s) no histórico, um por semana. Da segunda em diante, o saldo anterior só entra se a caixa estiver ticada.`
            : result.records && result.records.length > 1
              ? `Levantamento salvo em ${result.records.length} relatórios, um por semana, no histórico.`
              : `Levantamento salvo no histórico (versão ${result.record.version}).`);
          renderHistory();
        } catch (error) {
          saveOutcome = { ok: false };
          if (!silent) {
            notify("Não foi possível gravar o histórico — nada foi atualizado. Exporte um backup agora e tente de novo.", true);
          }
          console.warn("Falha ao gravar o histórico:", error);
        } finally {
          state.savingReport = false;
          const buttonState = refreshSaveButton();
          /* Gravou mas o botão continua pendente: ele precisa
             saber na hora, nunca ficar na dúvida se atualizou. */
          if (!silent && saveOutcome && saveOutcome.ok &&
              buttonState !== "saved") {
            notify("Gravou no histórico, mas ainda há diferença pendente — o botão continua em Atualizar. Clique de novo; se repetir, exporte um backup e me mostre esta tela.", true);
          }
          scheduleAutoSave();
        }
      }

      /* Virada do dia: salva o dia anterior no histórico/backup, fecha a
         aba de trabalho dele e abre o dia atual. Sem pendência, o anterior
         fica fechado/sintético por semana. Com pendência, continua ativo e
         visível no topo do histórico — nunca é escondido como fechado. */
      async function rolloverPreviousDayIfNeeded(options = {}) {
        if (!state.draft || state.dayRolloverInProgress) return false;
        if (options.fromDom && state.appRendered) readMetadata();
        const today = todayISO();
        const plan = Core.previousDayRolloverPlan(state.draft, today, reportStatusKind);
        if (plan.action === "keep") {
          if (state.draft.endDate >= today && state.draft._workDateISO !== today) {
            state.draft._workDateISO = today;
          }
          return false;
        }

        state.dayRolloverInProgress = true;
        try {
          let notice = "";
          if (plan.archive) {
            try {
              validateDraft();
            } catch (error) {
              const warningKey = `${state.draft.endDate}|${error.message}`;
              if (state.dayRolloverWarnedFor !== warningKey) {
                state.dayRolloverWarnedFor = warningKey;
                const message = `O dia anterior não foi fechado porque falta completar: ${error.message}`;
                if (isSystemAuthenticated()) notify(message, true);
                else state.pendingRolloverNotice = message;
              }
              return false;
            }
            const result = await archiveDraftToHistory(state.draft, { closeIfEligible: true });
            if (!result.ok) {
              const message = "Não foi possível salvar o dia anterior no histórico. Ele continua aberto para não perder dados; exporte um backup agora.";
              if (isSystemAuthenticated()) notify(message, true);
              else state.pendingRolloverNotice = message;
              return false;
            }
            notice = result.closed
              ? `Dia ${dateBR(result.record.endDate)} salvo no histórico e fechado sem pendência. Novo dia iniciado.`
              : result.pendencies.total
                ? `Dia ${dateBR(result.record.endDate)} salvo no histórico com ${result.pendencies.total} pendência(s) e continua ativo no topo. Novo dia iniciado.`
                : `Dia ${dateBR(result.record.endDate)} salvo no histórico sem pendência e continua ativo até sexta-feira. Novo dia iniciado.`;
          }

          state.draft = newDraft();
          state.activeCompany = 0;
          prepareDraftPreviousBalances();
          resetPaymentFilters();
          resetImportState("payments");
          state.dayRolloverWarnedFor = "";
          if (hasExternalParcels() && !externalReadOnly() && isSystemAuthenticated()) {
            setTimeout(() => refreshExternalDay({ silent: true }), 0);
          }
          refreshSaveButton();
          await storageSet(AUTOSAVE_KEY, JSON.stringify(state.draft));
          if (state.appRendered && isSystemAuthenticated()) {
            render();
          } else if (state.appInitialized) {
            renderHistory().catch(showError);
          }
          if (notice) {
            if (isSystemAuthenticated()) notify(notice);
            else state.pendingRolloverNotice = notice;
          }
          return true;
        } finally {
          state.dayRolloverInProgress = false;
        }
      }

      let dayRolloverWatcherStarted = false;
      function startDayRolloverWatcher() {
        if (dayRolloverWatcherStarted) return;
        dayRolloverWatcherStarted = true;
        const check = () => {
          if (!state.appInitialized || !isSystemAuthenticated()) return;
          rolloverPreviousDayIfNeeded({ fromDom: state.appRendered }).catch(showError);
        };
        window.setInterval(check, 60 * 1000);
        document.addEventListener("visibilitychange", () => { if (!document.hidden) check(); });
        window.addEventListener("focus", check);
      }

      /* Saídas (PDF/Excel) leem o mesmo estado corrigido da tela e
         do WhatsApp: um bloco por semana com movimento, sem bloco
         vazio de semana intermediária com saldo copiado. Sem
         movimento nenhum, um bloco só. */
      function outputSegments(draft) {
        /* Juntas: um bloco só cobrindo as semanas, saldo
           compartilhado. Separadas: um bloco por semana. */
        const segments = Core.reportOutputSegments(draft);
        const withItems = segments.filter((segment) => Core.reportItemCount(segment) > 0);
        return withItems.length ? segments : segments.slice(0, 1);
      }

      function openPdfDialog() {
        const options = $("pdfCompanyOptions");
        options.innerHTML = state.draft.companies.map((company, index) => `
          <label class="pdf-company-option">
            <input type="checkbox" value="${index}" checked>
            <span class="pdf-company-check" aria-hidden="true">✓</span>
            <span class="pdf-company-name">${escapeHTML(company.name || `Empresa ${index + 1}`)}</span>
          </label>`).join("");
        $("pdfDialog").showModal();
      }

      function renderPdfArea(selectedIndexes) {
        if (!state.pdfSegmentRendering) {
          readMetadata();
          /* Período atravessando semanas: um relatório por semana no
             mesmo PDF, cada um com período e consolidado próprios. */
          const segments = outputSegments(state.draft);
          if (segments.length > 1) {
            const originalDraft = state.draft;
            const parts = [];
            state.pdfSegmentRendering = true;
            try {
              segments.forEach((segment) => {
                state.draft = segment;
                renderPdfArea(selectedIndexes);
                parts.push($("pdfPrintArea").innerHTML);
              });
            } finally {
              state.draft = originalDraft;
              state.pdfSegmentRendering = false;
            }
            $("pdfPrintArea").innerHTML = parts
              .map((part) => `<div style="page-break-after: always;">${part}</div>`).join("");
            return;
          }
        }
        const companies = state.draft.companies.filter((_, index) => selectedIndexes.includes(index));
        const statusLabel = (payment) => (getStatusConfig(payment.status).label || "").replace(/^[^\p{L}\p{N}]+/u, "").trim() || getStatusConfig(payment.status).label || "";
        const statusClass = (payment) => { const k = statusCountAs(payment.status); return k === "paid" ? "is-paid" : k === "authorized" ? "is-authorized" : "is-pending"; };

        const consolidated = Core.sumSummaries(companies.map((company) => companyFinance(company)));

        const moneyClass = (value) => value < 0 ? "pdf-negative" : "pdf-positive";

        const rowsForDate = (payments) => {
          if (!payments.length) return '<div class="pdf-empty">Sem movimentação.</div>';
          const sorted = [...payments].sort((a, b) => {
            const rank = { paid: 0, authorized: 1, pending: 2, confirmation: 3 };
            return (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
          });
          const line = (payment) => {
            /* Método com ícone e formato exato do manual
               ("📝 Lançamento Manual - Por Pix/Boleto"), como no
               relatório do WhatsApp. */
            const methodConfig = paymentShowsRemittance(payment)
              ? getRemittanceMethodConfig(paymentRemittanceType(payment)) : null;
            const remittanceDate = methodConfig && methodConfig.requiresDate
              ? paymentRemittanceDate(payment) : "";
            const methodText = methodConfig
              ? `${methodConfig.label}${manualTypeSuffix(payment)}${remittanceDate ? ` - ${dateBR(remittanceDate)}` : ""}`
              : paymentShowsRemittance(payment)
                ? PENDING_METHOD_LABEL
                : `${getStatusConfig(payment.status).label || statusLabel(payment)} (não se aplica)`;
            return `
            <tr class="${statusClass(payment)}">
              <td class="pdf-col-amount">${escapeHTML(formatCentsBR(Core.amountCentsOf(payment)))}</td>
              <td class="pdf-col-supplier">${escapeHTML(ensureDetailParts(payment).supplier || "Sem fornecedor")}</td>
              <td class="pdf-col-history">${escapeHTML(payment.history || "")}</td>
              <td class="pdf-col-status"><span class="pdf-status-pill ${statusClass(payment)}">${escapeHTML(statusLabel(payment))}</span></td>
              <td class="pdf-col-method">${escapeHTML(methodText)}</td>
            </tr>`;
          };
          const totalsBy = (list) => list.reduce((sum, payment) => sum + Core.amountCentsOf(payment), 0);
          const byKind = (kind) => payments.filter((p) => statusCountAs(p.status) === kind);
          /* Total do dia só com mais de um método/grupo, como no
             WhatsApp: com um único grupo ele só repetiria o subtotal. */
          const methodGroupCount = new Set(payments.map((payment) => {
            const needsRemittance = paymentShowsRemittance(payment);
            const type = needsRemittance ? paymentRemittanceType(payment) : "";
            const remittanceDate = needsRemittance && methodRequiresDate(type) ? paymentRemittanceDate(payment) : "";
            return `${payment.status}_${type}${manualTypeSuffix(payment)}_${remittanceDate}`;
          })).size;
          const footer = (list, label) => {
            if (!list.length) return "";
            return `<tr class="pdf-subtotal-row"><td colspan="4">${escapeHTML(label)}</td><td class="pdf-col-amount">${formatCentsBR(totalsBy(list))}</td></tr>`;
          };
          return `
            <table class="pdf-table">
              <thead><tr><th class="pdf-col-amount">Valor</th><th class="pdf-col-supplier">Fornecedor</th><th class="pdf-col-history">Histórico</th><th class="pdf-col-status">Situação</th><th class="pdf-col-method">Método / Remessa</th></tr></thead>
              <tbody>${sorted.map(line).join("")}</tbody>
              <tfoot>
                ${footer(byKind("paid"), "✅ Pago")}
                ${footer(byKind("authorized"), "✳️ Autorizado")}
                ${footer(byKind("open"), "✴️ A Autorizar")}
                ${methodGroupCount > 1 ? `<tr class="pdf-total-row"><td colspan="4">Total do dia</td><td class="pdf-col-amount">${formatCentsBR(totalsBy(payments))}</td></tr>` : ""}
              </tfoot>
            </table>`;
        };

        const datesForCompany = (company) => getRelevantPaymentDates(company).map((date) => {
          const payments = (company.payments || []).filter((payment) => payment.dueDate === date);
          const dayReceipts = getCompanyReceipts(company).filter((r) => (r.date || "") === date);
          const receiptTotal = dayReceipts.reduce((sum, r) => sum + Core.amountCentsOf(r), 0);
          return `<div class="pdf-date-group">
            <div class="pdf-date-heading">
              <span>${escapeHTML(dateBR(date))}</span>
              <span class="pdf-date-meta">${payments.length ? `${payments.length} lançamento(s)` : "Sem movimentação"}${payments.length ? ` · ${formatCentsBR(payments.reduce((sum, payment) => sum + Core.amountCentsOf(payment), 0))}` : ""}${receiptTotal ? ` · 📥 ${formatCentsBR(receiptTotal)}` : ""}</span>
            </div>
            ${receiptTotal ? `<div class="pdf-receipt-note">📥 Recebimentos previstos nesta data: <strong>${formatCentsBR(receiptTotal)}</strong>${dayReceipts.length ? ` (${dayReceipts.map((r) => `${escapeHTML(formatCentsBR(Core.amountCentsOf(r)))} ${escapeHTML(r.description || "")}`).join(" · ")})` : ""}</div>` : ""}
            ${rowsForDate(payments)}
          </div>`;
        }).join("");

        /* Cards de totais do PDF: Recebimentos/Projetado só quando
           houver recebimentos, como no relatório aprovado. A grade
           flexível estica a última linha, sem card órfão nem espaço
           sobrando à direita. */
        const balanceKpiLabel = (company) => company
          ? (Core.isPreAppliedBalance(company)
              ? Core.balanceOriginLabel(company)
              : "Saldo bancário atual")
          : (companies.some((item) => Core.isPreAppliedBalance(item))
              ? "Saldo bancário atual / inicial com anterior utilizado"
              : "Saldo bancário atual");
        const kpiCards = (summary, hasReceipts, company = null) => `
              <div class="pdf-kpi-card tone-balance"><span class="pdf-kpi-label">${escapeHTML(balanceKpiLabel(company))}</span><strong class="pdf-kpi-value">${formatCentsBR(summary.balanceCents)}</strong></div>
              <div class="pdf-kpi-card tone-general"><span class="pdf-kpi-label">Total Geral</span><strong class="pdf-kpi-value">${formatCentsBR(summary.payableCents)}</strong></div>
              <div class="pdf-kpi-card tone-open"><span class="pdf-kpi-label">Total em Aberto</span><strong class="pdf-kpi-value">${formatCentsBR(summary.openForBalanceCents)}</strong></div>
              <div class="pdf-kpi-card tone-paid"><span class="pdf-kpi-label">Total Pago</span><strong class="pdf-kpi-value">${formatCentsBR(summary.paidCents)}</strong></div>
              ${hasReceipts ? `<div class="pdf-kpi-card tone-receipt-pdf"><span class="pdf-kpi-label">Recebimentos Previstos</span><strong class="pdf-kpi-value">${formatCentsBR(summary.receiptsCents)}</strong></div>` : ""}
              <div class="pdf-kpi-card tone-final ${moneyClass(summary.afterOpenCents)}"><span class="pdf-kpi-label">Saldo após pagamentos em aberto</span><strong class="pdf-kpi-value">${formatCentsBR(summary.afterOpenCents)}</strong></div>
              ${hasReceipts ? `<div class="pdf-kpi-card tone-final ${moneyClass(summary.projectedCents)}"><span class="pdf-kpi-label">Saldo projetado com recebimentos</span><strong class="pdf-kpi-value">${formatCentsBR(summary.projectedCents)}</strong></div>` : ""}`;
        const companyHasReceipts = (company) => companyDayData(company).byDate.some((day) => day.receipts.length);
        const companyHasMovement = (company) => companyDayData(company).byDate.some((day) => day.payments.length || day.receipts.length);
        /* Observação do saldo por data, mesma do WhatsApp, sem a
           formatação de texto (negrito/itálico viram HTML simples). */
        const observationForCompany = (company, companyIndex) => {
          const days = companyDayData(company).byDate.map((day) => ({
            date: day.date,
            hasMovement: Boolean(day.payments.length || day.receipts.length),
            balanceAfterCents: day.balanceAfterCents
          }));
          if (!days.some((day) => day.hasMovement)) return "";
          const items = Core.whatsappBalanceObservationLines(days)
            .map((line) => `<li>${escapeHTML(line.replace(/[*_]/g, ""))}</li>`).join("");
          const header = Core.companyObservationHeaderLines(company.name, companyIndex)
            .map((line) => escapeHTML(line.replace(/[*_]/g, ""))).join("<br>");
          return `<div class="pdf-observation"><h4>💰 Observação do saldo</h4><p>${header}</p><ul>${items}</ul></div>`;
        };

        const generatedAt = new Date().toLocaleString("pt-BR");
        const companyPeriods = companies.map((company) => getCompanyPeriod(company)).filter((period) => period.startDate && period.endDate);
        const generalStart = companyPeriods.map((period) => period.startDate).sort()[0] || state.draft.startDate;
        const generalEnd = companyPeriods.map((period) => period.endDate).sort().reverse()[0] || state.draft.endDate;
        /* Logo oficial já carregada na página (mesma placa do
           cabeçalho), sem inventar caminho: reaproveita o src
           absoluto dela; sem ela, resolve o asset ao lado da página. */
        const logoImg = document.querySelector(".brand-logo img, .app-lock-logo img");
        const logoSrc = (logoImg && logoImg.src) || new URL("assets/logo-levvfinn.svg", window.location.href).href;
        $("pdfPrintArea").innerHTML = `
          <header class="pdf-report-header">
            <div class="pdf-report-brand">
              <span class="pdf-logo-plate"><img src="${escapeHTML(logoSrc)}" alt="LevFin — Sistema Financeiro"></span>
              <div>
              <h1>Levantamento Financeiro</h1>
              <p class="pdf-report-subtitle">Período geral: ${escapeHTML(dateBR(generalStart))} a ${escapeHTML(dateBR(generalEnd))}</p>
              </div>
            </div>
            <div class="pdf-report-meta">
              <span>${escapeHTML(String(companies.length))} empresa(s)</span>
              <span>Gerado em ${escapeHTML(generatedAt)}</span>
            </div>
          </header>

          <section class="pdf-section-block">
            <h3 class="pdf-section-title">Consolidado</h3>
            <div class="pdf-kpi-row">${kpiCards(consolidated, companies.some(companyHasReceipts))}
            </div>
          </section>

          <section class="pdf-company-list">
            ${companies.map((company, index) => {
              const summary = companyFinance(company);
              const companyPeriod = getCompanyPeriod(company);
              const companyNumber = (selectedIndexes[index] ?? index) + 1;
              const companyBank = getCompanyBankName(company);
              const header = `<div class="pdf-company-header">
                  <div>
                    <h2>${companyNumber}. ${escapeHTML(company.name || `Empresa ${companyNumber}`)}</h2>
                    ${companyBank ? `<p class="pdf-company-bank">${escapeHTML(companyBank)}</p>` : ""}
                    <p class="pdf-company-period">Período: ${escapeHTML(dateBR(companyPeriod.startDate))} a ${escapeHTML(dateBR(companyPeriod.endDate))}${companyPeriod.referenceTime ? ` · Corte ${escapeHTML(companyPeriod.referenceTime)}` : ""}${Core.isJoinedWeeksReport(state.draft) ? " · Semanas juntas — um levantamento só, saldo compartilhado" : ""}${Core.isPreAppliedBalance(company) ? ` · ⚠️ ${escapeHTML(Core.balanceOriginLabel(company))}` : ""}</p>
                  </div>
                </div>`;
              /* Empresa sem lançamento continua no relatório, mas
                 compacta: cabeçalho e uma linha de resumo, sem grade
                 de cards alongando o PDF. */
              const outOfPeriod = summary.outOfPeriodPayments + summary.outOfPeriodReceipts;
              const outNote = outOfPeriod ? `<p class="pdf-out-note">⚠️ ${outOfPeriod} lançamento${outOfPeriod === 1 ? "" : "s"} fora do período não entra${outOfPeriod === 1 ? "" : "m"} nestes totais.</p>` : "";
              if (!companyHasMovement(company)) {
                return `<article class="pdf-company-section pdf-company-compact">
                ${header}
                ${outNote}
                <p class="pdf-compact-summary">Sem lançamentos no período. · ${escapeHTML(balanceKpiLabel(company))}: <strong>${formatCentsBR(summary.balanceCents)}</strong> · Total Geral: <strong>${formatCentsBR(summary.payableCents)}</strong></p>
              </article>`;
              }
              return `<article class="pdf-company-section">
                <div class="pdf-company-head">
                ${header}
                <div class="pdf-kpi-row pdf-kpi-row-company">${kpiCards(summary, companyHasReceipts(company), company)}
                </div>
                </div>
                ${outNote}
                <div class="pdf-dates">${datesForCompany(company) || '<div class="pdf-empty">Sem lançamentos no período.</div>'}</div>
                ${observationForCompany(company, selectedIndexes[index] ?? index)}
              </article>`;
            }).join("")}
          </section>`;
        $("pdfPrintArea").classList.remove("hidden");
      }

      function printSelectedCompanies() {
        const selectedIndexes = [...$("pdfCompanyOptions").querySelectorAll("input:checked")].map((input) => Number(input.value));
        if (!selectedIndexes.length) throw new Error("Selecione pelo menos uma empresa para gerar o PDF.");
        /* Gerar o PDF é enviar: carimba o horário de cópia das
           empresas selecionadas, como copiar/WhatsApp. */
        const stampWhen = new Date();
        selectedIndexes.forEach((index) => stampCompanyCopyTime(state.draft.companies[index], stampWhen));
        renderPdfArea(selectedIndexes);
        $("pdfDialog").close();
        const printWindow = window.open("", "_blank");
        if (!printWindow) throw new Error("O navegador bloqueou a janela de impressão. Permita pop-ups para gerar o PDF.");
        const footerText = "Site Criado por Thiago de Freitas (contato: tfasilva92@gmail.com)";
        const printStyles = `
          /* Linhas um pouco mais escuras a pedido do Thiago (2026-12-13):
             divisórias/bordas visíveis na impressão, sem pesar no texto. */
          @page { size: A4; margin: 12mm 12mm 16mm 12mm; }
          * { box-sizing: border-box; }
          body { margin: 0; padding: 0 2mm; color: #10231d; background: #fff; font-family: "Segoe UI", Arial, sans-serif; font-size: 11px; line-height: 1.4; }
          h1 { margin: 0; font-size: 24px; color: #0f2a22; letter-spacing: -.02em; }
          h2 { margin: 0; font-size: 17px; color: #12362b; }
          h3 { margin: 0; }
          p { margin: 0; }
          .pdf-report-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; padding-bottom: 12px; border-bottom: 2px solid #1d6a4f; margin-bottom: 14px; }
          .pdf-report-brand { display: flex; align-items: center; gap: 14px; }
          .pdf-logo-plate { display: grid; place-items: center; height: 56px; aspect-ratio: 493 / 402; padding: 3px; border: 1px solid #aec4b7; border-radius: 10px; background: #0f2a22; overflow: hidden; flex: none; }
          .pdf-logo-plate img { display: block; width: 100%; height: 100%; object-fit: contain; }
          .pdf-company-bank { margin-top: 2px; font-size: 11.5px; font-weight: 600; color: #d8ebe3; }
          .pdf-report-subtitle { margin-top: 4px; color: #3f5a50; font-size: 12px; }
          .pdf-report-meta { text-align: right; color: #5b7268; font-size: 10.5px; display: flex; flex-direction: column; gap: 2px; }
          .pdf-section-block { margin-bottom: 14px; }
          .pdf-section-title { font-size: 12px; text-transform: uppercase; letter-spacing: .4px; color: #35584a; margin: 0 0 8px; }
          .pdf-kpi-row { display: flex; flex-wrap: wrap; gap: 8px; }
          .pdf-kpi-card.tone-receipt-pdf { background: #eaf2ff; border-color: #8fb0f5; border-left-color: #2563eb; }
          .pdf-kpi-card.tone-receipt-pdf .pdf-kpi-label, .pdf-kpi-card.tone-receipt-pdf .pdf-kpi-value { color: #1e40af; }
          .pdf-kpi-row-company { margin-bottom: 10px; }
          .pdf-kpi-card { flex: 1 1 150px; display: flex; flex-direction: column; justify-content: center; text-align: center; border: 1px solid #a9bfb3; border-radius: 10px; padding: 10px 12px; background: #f7faf8; border-left: 5px solid #9bb8ab; break-inside: avoid; page-break-inside: avoid; }
          .pdf-kpi-label { display: block; font-size: 10px; color: #4f685d; text-transform: uppercase; letter-spacing: .3px; margin-bottom: 4px; font-weight: 700; }
          .pdf-kpi-value { font-size: 15px; color: #10231d; font-weight: 800; }
          .pdf-kpi-card.tone-balance { background: #eaf3ff; border-color: #8fb0f5; border-left-color: #2563eb; }
          .pdf-kpi-card.tone-balance .pdf-kpi-label, .pdf-kpi-card.tone-balance .pdf-kpi-value { color: #1e40af; }
          .pdf-kpi-card.tone-general { background: #f3f4f6; border-color: #a8b0ba; border-left-color: #4b5563; }
          .pdf-kpi-card.tone-general .pdf-kpi-label, .pdf-kpi-card.tone-general .pdf-kpi-value { color: #374151; }
          .pdf-kpi-card.tone-open { background: #fff7e6; border-color: #dfae5f; border-left-color: #d97706; }
          .pdf-kpi-card.tone-open .pdf-kpi-label, .pdf-kpi-card.tone-open .pdf-kpi-value { color: #92400e; }
          .pdf-kpi-card.tone-paid { background: #eafaf0; border-color: #8fc7a2; border-left-color: #16a34a; }
          .pdf-kpi-card.tone-paid .pdf-kpi-label, .pdf-kpi-card.tone-paid .pdf-kpi-value { color: #166534; }
          .pdf-kpi-card.tone-final { background: #eef7f2; border-color: #8fc7a2; border-left-color: #15803d; }
          .pdf-kpi-card.tone-final.pdf-negative { background: #fef2f2; border-color: #e79a9a; border-left-color: #dc2626; }
          .pdf-kpi-card.tone-final.pdf-negative .pdf-kpi-label, .pdf-kpi-card.tone-final.pdf-negative .pdf-kpi-value { color: #991b1b; }
          .pdf-kpi-card.tone-final.pdf-positive .pdf-kpi-label, .pdf-kpi-card.tone-final.pdf-positive .pdf-kpi-value { color: #166534; }
          .pdf-positive { color: #166534; }
          .pdf-negative { color: #991b1b; }
          .pdf-company-list { display: block; }
          .pdf-company-section { margin: 0 0 14px; break-inside: auto; page-break-inside: auto; }
          .pdf-company-head { break-inside: avoid; page-break-inside: avoid; break-after: avoid; page-break-after: avoid; }
          .pdf-company-compact { break-inside: avoid; page-break-inside: avoid; }
          .pdf-company-compact .pdf-company-header { border-radius: 8px 8px 0 0; margin-bottom: 0; }
          .pdf-compact-summary { padding: 7px 10px; border: 1px solid #aec4b7; border-top: none; border-radius: 0 0 8px 8px; color: #415a51; }
          .pdf-observation { margin-top: 8px; padding: 8px 10px; border: 1px solid #aec4b7; border-radius: 6px; background: #f8fbfa; break-inside: avoid; page-break-inside: avoid; }
          .pdf-observation h4 { margin: 0 0 4px; font-size: 11px; color: #153d31; }
          .pdf-observation ul { margin: 0; padding-left: 16px; }
          .pdf-observation li { margin: 2px 0; }
          .pdf-out-note { margin: 6px 0; padding: 6px 10px; border: 1px solid #dfae5f; border-radius: 6px; background: #fff7e6; color: #92400e; font-weight: 600; }
          .pdf-company-header { display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; margin-bottom: 8px; padding: 8px 10px; background: #12362b; color: #fff; border-radius: 8px 8px 0 0; break-inside: avoid; page-break-inside: avoid; }
          .pdf-company-header h2 { color: #fff; }
          .pdf-company-period { margin-top: 2px; font-size: 11px; color: #d8ebe3; }
          .pdf-dates { display: block; }
          .pdf-date-group { margin: 8px 0; border: 1px solid #aec4b7; border-radius: 6px; overflow: hidden; break-inside: auto; page-break-inside: auto; }
           .pdf-date-heading { break-after: avoid; page-break-after: avoid; display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 7px 10px; background: #edf5f0; color: #153d31; font-weight: 700; border-bottom: 1px solid #aec4b7; break-inside: avoid; page-break-inside: avoid; }
          .pdf-date-meta { font-weight: 600; font-size: 10.5px; color: #35584a; }
          .pdf-table { width: 100%; border-collapse: collapse; font-size: 10.5px; table-layout: fixed; }
          .pdf-table th, .pdf-table td { border-bottom: 1px solid #b8cabd; padding: 6px 8px; text-align: left; vertical-align: top; }
          .pdf-table th { background: #f8fbfa; color: #2f4b40; font-size: 10px; text-transform: uppercase; letter-spacing: .25px; }
          .pdf-table tr:last-child td { border-bottom: none; }
          .pdf-col-amount { width: 86px; text-align: right; white-space: nowrap; font-weight: 600; }
          .pdf-col-status { width: 98px; }
          .pdf-col-method { width: 148px; color: #415a51; }
          .pdf-col-supplier { width: 27%; word-break: break-word; }
          .pdf-col-history { word-break: break-word; }
          .pdf-status-pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 9.5px; font-weight: 700; border: 1px solid transparent; }
          .pdf-status-pill.is-paid { background: #e7f6ec; color: #166534; border-color: #8fc7a2; }
          .pdf-status-pill.is-authorized { background: #e8f1ff; color: #1d4ed8; border-color: #8fb0f5; }
          .pdf-status-pill.is-pending { background: #fff4db; color: #92400e; border-color: #dfae5f; }
          .pdf-status-pill.is-confirmation { background: #fce7f3; color: #9d174d; border-color: #e79ac0; }
          .pdf-subtotal-row td, .pdf-total-row td { background: #f6faf8; font-weight: 700; border-top: 1px solid #a9bfb3; }
          .pdf-total-row td { background: #edf5f0; color: #12362b; padding-top: 12px; }
          .pdf-empty { padding: 10px; color: #61786d; font-style: italic; }
          .pdf-receipt-note { padding: 5px 10px; font-size: 10.5px; color: #1e40af; background: #eaf2ff; border-bottom: 1px solid #aec4b7; }
          .pdf-page-footer { position: fixed; left: 0; right: 0; bottom: 0; text-align: center; font-size: 9px; color: #5b7268; border-top: 1px solid #aec4b7; padding: 4px 10mm 0; background: #fff; }
          @media print {
            body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            .pdf-table tr, .pdf-date-heading, .pdf-company-header, .pdf-kpi-card { break-inside: avoid; page-break-inside: avoid; }
            thead { display: table-header-group; }
            tfoot { display: table-footer-group; }
          }
        `;
        let printed = false;
        const print = () => {
          if (printed || printWindow.closed) return;
          printed = true;
          printWindow.focus();
          printWindow.print();
        };
        printWindow.document.open();
        printWindow.document.write(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Levantamento Financeiro</title><style>${printStyles}</style></head><body><div class="pdf-content">${$("pdfPrintArea").innerHTML}</div><footer class="pdf-page-footer">${footerText}</footer></body></html>`);
        printWindow.document.close();
        printWindow.onload = print;
        window.setTimeout(() => {
          print();
          $("pdfPrintArea").classList.add("hidden");
        }, 400);
      }

      /* Semanas juntas ou separadas (pedido do Thiago, 22/12/2026):
         estando numa semana e abrindo outra — pelo Abrir/Reabrir do
         histórico/ativos ou trocando o período para outra semana —
         abre a caixa perguntando Juntos ou Separados. Cancelar (×
         ou Cancelar) não muda nada; nenhuma opção perde lançamento:
         separado preserva a semana de cima embaixo antes de trocar,
         junto une sem duplicar lançamento nem saldo. */
      function draftHasContent(draft) {
        if (!draft || !Array.isArray(draft.companies)) return false;
        return Core.reportHasContent(draft) || draft.companies.some((company) =>
          Core.balanceUpdatedAtMs(company) !== null || Core.isPreAppliedBalance(company));
      }
      function draftAnchorWeekKey(draft) {
        if (!draft) return null;
        if (Core.isValidISODate(draft._reportWeekKey)) {
          return Core.weekRangeForISODate(draft._reportWeekKey).startDate;
        }
        const active = draft.companies && draft.companies[state.activeCompany];
        const base = (active && active.startDate) || draft.startDate || draft.endDate;
        return Core.isValidISODate(base) ? Core.weekRangeForISODate(base).startDate : null;
      }
      function currentDraftWeekKeys() {
        if (!state.draft) return [];
        if (Core.isJoinedWeeksReport(state.draft)) return Core.reportWeekKeysOf(state.draft);
        const anchor = draftAnchorWeekKey(state.draft);
        return anchor ? [anchor] : [];
      }
      function weekLabelOf(weekKey) {
        return `semana de ${dateBR(weekKey)} a ${dateBR(Core.addDaysISO(weekKey, 4))}`;
      }
      function visibleLatestReports() {
        const consolidated = Core.consolidateDuplicateWeekReports(
          splitLegacyMultiWeekReports(readHistoryReports()));
        if (consolidated.changed) writeHistoryReports(consolidated.reports);
        return latestReportsByRoot(consolidated.reports);
      }
      function latestReportForWeek(weekKey) {
        const latest = visibleLatestReports();
        const bySavedAt = (a, b) => String(b.savedAt || "").localeCompare(String(a.savedAt || ""));
        return latest.filter((report) =>
            !Core.isJoinedWeeksReport(report) && Core.reportWeekKeyOf(report) === weekKey)
            .sort(bySavedAt)[0] ||
          latest.filter((report) =>
            Core.isJoinedWeeksReport(report) && Core.reportWeekKeysOf(report).includes(weekKey))
            .sort(bySavedAt)[0] || null;
      }
      /* Semana anterior para o saldo disponível: se ele estava nela, a
         sobra é a do levantamento de cima (com o que ele acabou de
         lançar); senão, o card mais recente daquela semana — junto
         terminando nela também vale, a sobra é a do conjunto. */
      function previousWeekReportFor(targetWeekKey, currentSnapshot) {
        if (!Core.isValidISODate(targetWeekKey)) return null;
        const previousKey = Core.addDaysISO(targetWeekKey, -7);
        if (currentSnapshot && draftHasContent(currentSnapshot)) {
          const currentKeys = Core.isJoinedWeeksReport(currentSnapshot)
            ? Core.reportWeekKeysOf(currentSnapshot)
            : [draftAnchorWeekKey(currentSnapshot)].filter(Boolean);
          if (currentKeys[currentKeys.length - 1] === previousKey) return currentSnapshot;
          /* Semana anterior só dentro do conjunto junto de cima
             (ainda sem card separado embaixo): a sobra é a do
             conjunto até o fim dela. */
          if (Core.isJoinedWeeksReport(currentSnapshot) &&
              currentKeys.includes(previousKey)) {
            return Core.reportThroughWeek(currentSnapshot, previousKey);
          }
        }
        const latest = visibleLatestReports();
        const bySavedAt = (a, b) => String(b.savedAt || "").localeCompare(String(a.savedAt || ""));
        const separate = latest.filter((report) =>
            !Core.isJoinedWeeksReport(report) && Core.reportWeekKeyOf(report) === previousKey)
            .sort(bySavedAt)[0];
        if (separate) return separate;
        const joinedEnding = latest.filter((report) =>
            Core.isJoinedWeeksReport(report) &&
            Core.reportWeekKeysOf(report).slice(-1)[0] === previousKey)
            .sort(bySavedAt)[0];
        if (joinedEnding) return joinedEnding;
        /* Semana anterior só dentro de um conjunto junto: a sobra
           é a do conjunto até o fim dela. */
        const joinedContaining = latest.filter((report) =>
            Core.isJoinedWeeksReport(report) &&
            Core.reportWeekKeysOf(report).includes(previousKey))
            .sort(bySavedAt)[0];
        return joinedContaining
          ? Core.reportThroughWeek(joinedContaining, previousKey) : null;
      }
      async function preserveCurrentDraftBelow() {
        if (!draftHasContent(state.draft)) return true;
        if (!await preserveDraftBelowBeforeTopDeletion()) return false;
        const hasItems = state.draft.companies.some((company) =>
          (company.payments || []).length || (company.receipts || []).length);
        if (!hasItems) {
          /* Só saldo em cima: grava a semana dele embaixo também,
             para separar não perder o saldo informado. */
          const result = await archiveDraftToHistory(state.draft);
          if (!result.ok) {
            notify("Não troquei de semana: não foi possível preservar a semana atual embaixo. Exporte um backup agora.", true);
            return false;
          }
        }
        return true;
      }
      function askWeekJoinChoice(currentWeekKeys, targetWeekKeys) {
        const dialog = $("weekJoinDialog");
        if (!dialog || typeof dialog.showModal !== "function" || dialog.open) {
          return Promise.resolve(null);
        }
        const currentLabel = currentWeekKeys.map(weekLabelOf).join(" + ");
        const targetLabel = targetWeekKeys.map(weekLabelOf).join(" + ");
        const text = $("weekJoinText");
        if (text) {
          text.textContent =
            `Você está na ${currentLabel} e está abrindo a ${targetLabel}. ` +
            "Os lançamentos das duas semanas ficam juntos ou separados? " +
            "Cancelar não muda nada e nenhuma opção perde lançamento.";
        }
        const togetherText = $("weekJoinTogetherText");
        if (togetherText) {
          togetherText.textContent =
            "Em cima, um levantamento só com os lançamentos das duas semanas, " +
            "compartilhando o saldo de cima, sem duplicar lançamento nem saldo. " +
            "Ao salvar, embaixo fica separado por semana. Da segunda em diante, " +
            "a caixa Utilizar saldo anterior nasce desticada: a sobra fica só " +
            "disponível para conferência e não entra sem o seu tique.";
        }
        const separateText = $("weekJoinSeparateText");
        if (separateText) {
          separateText.textContent =
            "Cada semana com seu relatório: a semana de cima fica salva embaixo. " +
            "A caixa Utilizar saldo anterior nasce desticada, porque movimento " +
            "fora do controle pode fazer o calculado não bater com o banco: " +
            "digite o saldo real, ou tique para pré-selecionar a sobra anterior " +
            "como ponto de partida editável.";
        }
        return new Promise((resolve) => {
          const togetherButton = $("weekJoinTogetherButton");
          const separateButton = $("weekJoinSeparateButton");
          const cancelButton = $("weekJoinCancelButton");
          const closeButton = $("weekJoinCloseButton");
          const cleanup = () => {
            togetherButton.removeEventListener("click", onTogether);
            separateButton.removeEventListener("click", onSeparate);
            cancelButton.removeEventListener("click", onCancel);
            closeButton.removeEventListener("click", onCancel);
            dialog.removeEventListener("cancel", onDialogCancel);
          };
          const finish = (choice) => {
            cleanup();
            if (dialog.open) dialog.close();
            resolve(choice);
          };
          const onTogether = () => finish("juntas");
          const onSeparate = () => finish("separadas");
          const onCancel = () => finish(null);
          /* Fecha só pelo ×/Cancelar ou escolhendo: Esc não fecha. */
          const onDialogCancel = (event) => event.preventDefault();
          togetherButton.addEventListener("click", onTogether);
          separateButton.addEventListener("click", onSeparate);
          cancelButton.addEventListener("click", onCancel);
          closeButton.addEventListener("click", onCancel);
          dialog.addEventListener("cancel", onDialogCancel);
          dialog.showModal();
          togetherButton.focus();
        });
      }
      function applyLoadedDraft(report, options = {}) {
        const draft = report;
        draft._storage = "local";
        draft._workDateISO = todayISO();
        /* Abrir recalcula as datas pela semana do relatório (regra
           do Thiago, 21/12/2026): esta semana pega do dia atual até
           sexta; semana que vem, segunda a sexta dela; semana já
           passada, segunda a sexta da semana à qual ele pertencia.
           Semanas juntas mantêm o período cobrindo as duas. */
        draft._reportWeekKey = Core.reportWeekKeyOf(report);
        if (options.reopenClosed) draft._reopenedFrom = report.id;
        delete draft.closedAt;
        delete draft.frozenTotals;
        const joined = Core.isJoinedWeeksReport(draft);
        draft.companies.forEach((company, index) => {
          const entry = state.companies[index];
          if (!company.name || company.name === `Empresa ${index + 1}`) company.name = (entry && typeof entry === "object" ? entry.name : (typeof entry === "string" ? entry : "")) || "";
          if (company.bankName === undefined || company.bankName === null) company.bankName = (entry && typeof entry === "object" ? (entry.bankName || "") : "");
          if (company.startDate === undefined) company.startDate = "";
          if (company.endDate === undefined) company.endDate = "";
          if (joined) {
            company.startDate = draft.startDate;
            company.endDate = draft.endDate;
            company.periodManual = true;
          } else {
            company.periodManual = false;
          }
          if (company.referenceTime === undefined) company.referenceTime = "";
          if (!Array.isArray(company.receipts)) company.receipts = [];
          if (!Array.isArray(company.payments)) company.payments = [];
          Core.normalizePreviousBalanceChoice(company);
        });
        state.draft = draft; state.activeCompany = 0;
        resetPaymentFilters();
        prepareDraftPreviousBalances(draft);
        resetImportState("payments");
        if (!joined) {
          draft.companies.forEach((company) => autoAdjustCompanyPeriod(company));
        }
        render();
      }
      function emptyWeekReport(weekKey, sourceDraft) {
        const endDate = Core.addDaysISO(weekKey, 4);
        return {
          id: null,
          rootId: null,
          version: 1,
          startDate: weekKey,
          endDate,
          weekKey,
          referenceTime: (sourceDraft && sourceDraft.referenceTime) || "",
          companies: ((sourceDraft && sourceDraft.companies) || []).map((company) => ({
            name: company.name || "",
            bankName: company.bankName || "",
            balance: 0,
            balanceCents: 0,
            usePreviousBalance: false,
            payments: [],
            receipts: [],
            startDate: weekKey,
            endDate,
            referenceTime: company.referenceTime || "",
            periodManual: false
          }))
        };
      }
      /* Separado pelo período: preserva a semana de cima embaixo e
         abre a outra semana sozinha — card dela se existir, senão
         semana nova desticada, com a sobra só disponível. */
      async function openSeparateWeek(weekKey, typedPeriod, currentSnapshot) {
        if (!await preserveCurrentDraftBelow()) return false;
        const card = latestReportForWeek(weekKey);
        const base = card && !Core.isJoinedWeeksReport(card)
          ? card
          : card
            ? Core.extractWeekReport(card, weekKey, reportStatusKind)
            : emptyWeekReport(weekKey, currentSnapshot);
        const previous = previousWeekReportFor(weekKey, currentSnapshot);
        const separated = Core.applySeparateWeekBalance(base, previous, reportStatusKind);
        applyLoadedDraft(separated.report);
        if (typedPeriod && Core.isValidISODate(typedPeriod.startDate) &&
            Core.isValidISODate(typedPeriod.endDate) &&
            typedPeriod.startDate <= typedPeriod.endDate &&
            Core.weekRangeForISODate(typedPeriod.startDate).startDate === weekKey &&
            Core.weekRangeForISODate(typedPeriod.endDate).startDate === weekKey) {
          const active = state.draft.companies[state.activeCompany];
          if (active) {
            active.startDate = typedPeriod.startDate;
            active.endDate = typedPeriod.endDate;
            active.periodManual = true;
            state.draft.startDate = typedPeriod.startDate;
            state.draft.endDate = typedPeriod.endDate;
            render();
          }
        }
        const usedPrevious = separated.decisions.filter((decision) => decision.applied);
        const availablePrevious = separated.decisions.filter((decision) =>
          !decision.applied && decision.availableCents !== null &&
          decision.availableCents !== undefined);
        notify(usedPrevious.length
          ? `Semana separada aberta (${weekLabelOf(weekKey)}). ${Core.PRE_APPLIED_BALANCE_LABEL} — confira/ajuste para o saldo real do banco se houve movimento fora do controle.`
          : availablePrevious.length
            ? `Semana separada aberta (${weekLabelOf(weekKey)}). Saldo anterior não utilizado: digite o saldo real do banco ou tique Utilizar saldo anterior.`
            : `Semana separada aberta (${weekLabelOf(weekKey)}). A semana anterior ficou salva embaixo, sem perder lançamento.`);
        scheduleAutoSave();
        return true;
      }
      /* Juntos pelo período: une a semana de cima com o card de
         cada semana nova do período (semana sem card entra vazia),
         um levantamento só compartilhando o saldo de cima. */
      function joinWithWeeks(newWeekKeys, currentSnapshot) {
        let joined = currentSnapshot;
        newWeekKeys.forEach((weekKey) => {
          const card = latestReportForWeek(weekKey);
          const target = card || emptyWeekReport(weekKey, currentSnapshot);
          joined = Core.joinWeekReports(joined, target, { targetWeekKey: weekKey });
        });
        applyLoadedDraft(joined);
        notify(`Semanas juntas em cima: um levantamento só de ${dateBR(joined.startDate)} a ${dateBR(joined.endDate)}, compartilhando o saldo de cima. Ao salvar, embaixo fica separado por semana.`);
        scheduleAutoSave();
        return true;
      }

      async function loadReport(id, storage = "local", reopenClosed = false) {
        requireHistoryAccess();
        if (reopenClosed) requireMasterAccess("reabrir um dia fechado");
        /* Card junto já salvo se separa por semana embaixo ao
           carregar: reabrir pelo histórico é abrir a semana dela,
           oferecendo Juntos/Separados como sempre. */
        const rawHistory = readHistoryReports();
        const migrated = Core.consolidateDuplicateWeekReports(
          splitLegacyMultiWeekReports(rawHistory));
        if (migrated.changed) writeHistoryReports(migrated.reports);
        const report = migrated.reports.find((r) => String(r.id) === String(id) &&
          r.supersededBySplit !== true && r.supersededByConsolidation !== true &&
          r.supersededByJoin !== true);
        if (!report) {
          if (rawHistory.some((r) => String(r.id) === String(id))) {
            notify("Esse levantamento já ficou separado/consolidado por semana embaixo no histórico — abra a semana que você quer.");
            renderHistory().catch(showError);
            return;
          }
          throw new Error("Levantamento não encontrado.");
        }
        if (state.appRendered) readMetadata();
        const currentSnapshot = JSON.parse(JSON.stringify(state.draft));
        const currentWeekKeys = currentDraftWeekKeys();
        const targetWeekKeys = Core.reportWeekKeysOf(report);
        const alreadyContained = Core.reportContainsReportItems(state.draft, report);
        const decision = Core.openingWeekDecision({
          currentWeekKeys,
          targetWeekKeys,
          currentHasContent: draftHasContent(state.draft),
          currentJoined: Core.isJoinedWeeksReport(state.draft),
          targetAlreadyContained: alreadyContained,
          targetSeparateCard: !Core.isJoinedWeeksReport(report)
        });
        if (!decision.needsChoice && Core.isJoinedWeeksReport(state.draft) &&
            targetWeekKeys.length && targetWeekKeys.every((key) => currentWeekKeys.includes(key)) &&
            alreadyContained) {
          notify("Essa semana já está junta no levantamento de cima — nada foi alterado.");
          return;
        }
        let mode = "separadas";
        if (decision.needsChoice) {
          const choice = await askWeekJoinChoice(currentWeekKeys, targetWeekKeys);
          if (!choice) {
            notify("Abertura cancelada — nada foi alterado.");
            return;
          }
          mode = choice;
        }
        if (mode === "juntas") {
          const joined = Core.joinWeekReports(currentSnapshot, report, {
            currentWeekKey: currentWeekKeys[0],
            targetWeekKey: targetWeekKeys[0]
          });
          applyLoadedDraft(joined, { reopenClosed });
          notify(`Semanas juntas em cima: um levantamento só de ${dateBR(joined.startDate)} a ${dateBR(joined.endDate)}, compartilhando o saldo de cima. Ao salvar, embaixo fica separado por semana e a segunda nasce desticada, sem saldo anterior sem o seu tique.`);
          scheduleAutoSave();
          return;
        }
        /* Separados: a semana de cima fica salva embaixo antes de
           trocar (nenhum lançamento se perde) e a outra abre
           sozinha, desticada por padrão, com a sobra anterior só
           disponível para conferência. */
        if (decision.needsChoice && !await preserveCurrentDraftBelow()) return;
        const previous = previousWeekReportFor(targetWeekKeys[0], currentSnapshot);
        const separated = Core.applySeparateWeekBalance(report, previous, reportStatusKind);
        applyLoadedDraft(separated.report, { reopenClosed });
        const usedPrevious = separated.decisions.filter((item) => item.applied);
        const availablePrevious = separated.decisions.filter((item) =>
          !item.applied && item.availableCents !== null &&
          item.availableCents !== undefined);
        notify(usedPrevious.length
          ? `Levantamento carregado separado. ${Core.PRE_APPLIED_BALANCE_LABEL} — confira/ajuste para o saldo real do banco se houve movimento fora do controle.`
          : availablePrevious.length
            ? "Levantamento carregado separado. Saldo anterior não utilizado: digite o saldo real do banco ou tique Utilizar saldo anterior."
            : reopenClosed
              ? "Dia fechado reaberto para correção. Ao salvar, nasce uma nova versão; o fechamento original continua no histórico."
              : "Levantamento carregado. Editar aqui não altera o original: salvar cria uma nova versão.");
        scheduleAutoSave();
      }

      async function deleteReport(id, storage = "local") {
        requireHistoryAccess();
        const history = readHistoryReports();
        const target = history.find((r) => String(r.id) === String(id));
        if (!target) return;
        const rootId = target.rootId || target.id;
        const versions = history.filter((r) => (r.rootId || r.id) === rootId);
        const onlyPreservedCopy = target.preservedBeforeTopDeletion === true && versions.length > 1;
        if (!window.confirm(onlyPreservedCopy
          ? "Excluir só esta cópia preservada do histórico? As outras versões continuam salvas embaixo."
          : `Excluir este levantamento (${versions.length} versão(ões)) do histórico?`)) return;
        const snapshot = { history: JSON.parse(JSON.stringify(history)) };
        const nextHistory = onlyPreservedCopy
          ? history.filter((r) => String(r.id) !== String(id))
          : history.filter((r) => (r.rootId || r.id) !== rootId);
        /* Excluir o levantamento junto traz de volta os cards
           separados das semanas, que estavam só fora da lista. */
        if (!onlyPreservedCopy && Core.isJoinedWeeksReport(target)) {
          nextHistory.forEach((record) => {
            if (record.supersededByJoin === true &&
                String(record.joinedIntoRootId) === String(rootId)) {
              delete record.supersededByJoin;
              delete record.joinedIntoRootId;
            }
          });
        }
        writeHistoryReports(nextHistory);
        if (String(state.draft.id) === String(id)) { state.draft.id = null; state.draft.rootId = null; state.draft.version = null; }
        refreshSaveButton();
        renderHistory();
        showUndo("Levantamento excluído do histórico.", snapshot);
      }

      /* Utilitários de Dias Úteis */
      function parseISODate(isoStr) {
        const [y, m, d] = isoStr.split("-").map(Number);
        return new Date(y, m - 1, d, 12, 0, 0); // Usar meio-dia (12:00) para evitar desvios de fuso horário / horário de verão
      }

      function formatISODate(d) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, "0");
        const day = String(d.getDate()).padStart(2, "0");
        return `${y}-${m}-${day}`;
      }

      function isBusinessDay(isoStr) {
        if (!isoStr) return false;
        const d = parseISODate(isoStr);
        const dayOfWeek = d.getDay(); // 0 = Domingo, 6 = Sábado
        return dayOfWeek !== 0 && dayOfWeek !== 6;
      }

      function getBusinessDaysInRange(minDateStr, maxDateStr) {
        if (!minDateStr || !maxDateStr) return [];
        const current = parseISODate(minDateStr);
        const end = parseISODate(maxDateStr);
        const list = [];
        while (current <= end) {
          const dayOfWeek = current.getDay(); // 0 = Domingo, 6 = Sábado
          if (dayOfWeek !== 0 && dayOfWeek !== 6) {
            list.push(formatISODate(current));
          }
          current.setDate(current.getDate() + 1);
        }
        return list;
      }

      /* Divisória única do relatório, a mesma do núcleo (modelo do
         Thiago): cheia, 27 caracteres, sem quebrar no celular. */
      const WHATSAPP_SEPARATOR = Core.WHATSAPP_SEPARATOR;

      function formatNoMovementLine(date) {
        return `➡️ *PARA ${dateBR(date)}:* Sem movimentação.`;
      }

      function getCompanyPeriod(company) {
        autoAdjustCompanyPeriod(company);
        const paymentDates = companyMovementDates(company).sort();
        // Automático segue a semana (dia atual até sexta); manual preserva o ajuste dele.
        return {
          startDate: company.startDate || paymentDates[0] || state.draft.startDate,
          endDate: company.endDate || paymentDates[paymentDates.length - 1] || state.draft.endDate,
          referenceTime: company.referenceTime || state.draft.referenceTime || ""
        };
      }

      function getRelevantPaymentDates(company) {
        const movementDates = [
          ...(company.payments || []).map((payment) => payment.dueDate),
          ...getCompanyReceipts(company).map((receipt) => receipt.date)
        ].filter(Boolean);
        return Core.detailDates(companyPeriodOf(company), movementDates);
      }

      /* Previsão de Recebimentos (entradas) */
      function getCompanyReceipts(company) {
        return Array.isArray(company.receipts) ? company.receipts : (company.receipts = []);
      }

      function receiptTotalsCents(company) {
        return companyFinance(company).receiptsCents;
      }

      function getReceiptDates(company) {
        return getRelevantPaymentDates(company);
      }

      /* Observação do saldo: breve resumo por data dizendo se o saldo
         cobre os vencimentos ou se vai faltar dinheiro, e quanto falta.
         Mesmo saldo corrido do relatório (companyDayData). */
      function calculateCompanyReceiptObservation(company, companyIndexInput) {
        const { summary, byDate } = companyDayData(company);
        const days = byDate.map((day) => ({
          date: day.date,
          hasMovement: Boolean(day.payments.length || day.receipts.length),
          balanceAfterCents: day.balanceAfterCents
        }));
        const companyIndex = Number.isSafeInteger(companyIndexInput) && companyIndexInput >= 0
          ? companyIndexInput
          : Math.max(0, state.draft.companies.indexOf(company));
        const lines = [
          ...Core.companyObservationHeaderLines(company.name, companyIndex),
          ...Core.whatsappBalanceObservationLines(days)
        ];
        lines.push(WHATSAPP_SEPARATOR);
        lines.push(`💵 Saldo após pagamentos em aberto: *${formatCentsBR(summary.afterOpenCents)}*`);
        if (byDate.some((day) => day.receipts.length)) {
          lines.push(`📈 Saldo projetado com recebimentos: *${formatCentsBR(summary.projectedCents)}*`);
        }
        return lines.join("\n");
      }

      function calculateCompanyObservation(company, companyIndex) {
        return calculateCompanyReceiptObservation(company, companyIndex);
      }

      /* Dados do dia da empresa para a mensagem e o cartão do WhatsApp:
         mesmos números da tela/PDF/Excel (companyFinance), sem parede
         de texto — vencimentos do dia em detalhe, outras datas em
         resumo de uma linha e pendências em destaque. */
      function companyDayData(company) {
        const summary = companyFinance(company);
        const updatedMs = Core.balanceUpdatedAtMs(company);
        const countsAgainstBalance = (payment) => {
          if (statusCountAs(payment.status) !== "paid") return true;
          const paidMs = Core.paidAtMs(payment);
          return paidMs !== null && updatedMs !== null && paidMs > updatedMs;
        };
        const today = new Date();
        const todayISO = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
        const dates = getRelevantPaymentDates(company);
        const focusDate = dates.find((date) => date >= todayISO) || dates[dates.length - 1] || "";
        /* Saldo corrido do núcleo, em centavos inteiros: o mesmo
           número da observação, do WhatsApp, do PDF e do Excel. */
        const byDate = Core.companyDayBalances(company,
          (payment) => statusCountAs(payment.status), companyPeriodOf(company));
        const pendingPayments = (company.payments || []).filter((payment) =>
          statusCountAs(payment.status) === "open" && dates.includes(payment.dueDate));
        const insufficient = byDate.filter((day) => day.balanceAfterCents < 0);
        return { summary, dates, focusDate, byDate, pendingPayments, insufficient, countsAgainstBalance };
      }

      /* Relatório do WhatsApp por empresa (modelo do Thiago, 13/12/2026):
         cabeçalho com banco/agência/conta, Saldo Atual e Saldo Final,
         Lançamentos Geral e Descrição por Data com situação e
         método/remessa de cada grupo — é esse relatório que o analista
         manda para o Master aprovar, então o método precisa aparecer
         (remessa tem processo no banco; manual é só entrar e aprovar).
         O texto é montado pelo formatador puro do núcleo; aqui só
         preparamos os dados, com os mesmos números da tela. */
      function whatsappReportData(company, index) {
        const { summary, byDate } = companyDayData(company);
        const statusDisplayOrder = { paid: 0, authorized: 1, open: 2 };
        const days = byDate.map((day) => {
          const groupsByKey = new Map();
          day.payments.forEach((payment) => {
            const needsRemittance = statusRequiresRemittance(payment.status);
            const type = needsRemittance ? paymentRemittanceType(payment) : "";
            const remittanceDate = needsRemittance && methodRequiresDate(type) ? paymentRemittanceDate(payment) : "";
            const key = `${payment.status}_${type}${manualTypeSuffix(payment)}_${remittanceDate}`;
            if (!groupsByKey.has(key)) {
              const methodConfig = type ? getRemittanceMethodConfig(type) : null;
              const label = `${getStatusConfig(payment.status).label}${methodConfig ? " · " + methodConfig.label + manualTypeSuffix(payment) : needsRemittance ? " · " + PENDING_METHOD_LABEL : ""}${remittanceDate ? " " + dateBR(remittanceDate) : ""}`;
              groupsByKey.set(key, {
                kind: statusCountAs(payment.status),
                label,
                order: statusDisplayOrder[statusCountAs(payment.status)] ?? 9,
                cents: 0,
                items: []
              });
            }
            const group = groupsByKey.get(key);
            const cents = Core.amountCentsOf(payment);
            group.cents += cents;
            group.items.push({ cents, description: (payment.description || "").trim() || "Sem descrição" });
          });
          const kindCents = (kind) => day.payments
            .filter((payment) => statusCountAs(payment.status) === kind)
            .reduce((sum, payment) => sum + Core.amountCentsOf(payment), 0);
          return {
            date: day.date,
            hasMovement: Boolean(day.payments.length || day.receipts.length),
            receipts: day.receipts.map((receipt) => ({
              cents: Core.amountCentsOf(receipt),
              description: (receipt.description || "Recebimento").trim(),
              confirmed: Boolean(receipt.confirmed)
            })),
            groups: [...groupsByKey.values()].sort((a, b) => a.order - b.order),
            totalCents: day.payableCents,
            paidCents: kindCents("paid"),
            authorizedCents: kindCents("authorized"),
            pendingCents: kindCents("open"),
            balanceAfterCents: day.balanceAfterCents
          };
        });
        const joinedDraft = Core.isJoinedWeeksReport(state.draft);
        return {
          index,
          name: company.name.trim() || `Empresa ${index + 1}`,
          bank: getCompanyBankName(company),
          weeksJoinedLabel: joinedDraft
            ? `Semanas juntas: ${dateBR(company.startDate || state.draft.startDate)} a ${dateBR(company.endDate || state.draft.endDate)} — um levantamento só, saldo compartilhado`
            : "",
          balancePreApplied: Core.isPreAppliedBalance(company),
          balanceOriginLabel: Core.balanceOriginLabel(company),
          balanceCents: summary.balanceCents,
          finalCents: summary.afterOpenCents,
          projectedCents: summary.projectedCents,
          receiptsCents: summary.receiptsCents,
          hasReceipts: byDate.some((day) => day.receipts.length),
          paidAfterBalanceUpdateCents: summary.paidAfterBalanceUpdateCents,
          outOfPeriodCount: summary.outOfPeriodPayments + summary.outOfPeriodReceipts,
          totalGeneralCents: summary.payableCents,
          totalAuthorizedCents: summary.authorizedCents,
          totalPendingCents: summary.pendingCents,
          totalPaidCents: summary.paidCents,
          days
        };
      }

      function formatCompanyWhatsApp(company, index, includeHeading = true) {
        const lines = Core.whatsappCompanyReportLines(whatsappReportData(company, index));
        return includeHeading ? lines : lines.slice(1);
      }

      /* Cartão em imagem da empresa para o WhatsApp: desenhado no
         navegador (canvas), sem servidor e sem custo. Compartilha pela
         folha do celular (Web Share API) quando disponível; sem ela,
         baixa o PNG para anexar manualmente. */
      async function buildCompanyCardBlob(company, index) {
        const { summary, focusDate, byDate, pendingPayments, insufficient } = companyDayData(company);
        const companyName = company.name.trim() || `Empresa ${index + 1}`;
        const focus = byDate.find((day) => day.date === focusDate);
        const items = focus ? [
          ...focus.payments.map((payment) => {
            const methodConfig = paymentShowsRemittance(payment)
              ? getRemittanceMethodConfig(paymentRemittanceType(payment)) : null;
            const methodLabel = methodConfig ? methodConfig.label.replace(/^\S+\s+/, "") + manualTypeSuffix(payment)
              : paymentShowsRemittance(payment) ? PENDING_METHOD_LABEL : "";
            const statusLabel = getStatusConfig(payment.status).label.replace(/^\S+\s+/, "");
            return {
              cents: Core.amountCentsOf(payment),
              text: `${(payment.description || "").trim() || "Sem descrição"} (${statusLabel}${methodLabel ? " · " + methodLabel : ""})`,
              receipt: false
            };
          }),
          ...focus.receipts.map((receipt) => ({ cents: Core.amountCentsOf(receipt), text: (receipt.description || "Recebimento").trim(), receipt: true }))
        ] : [];
        const shown = items.slice(0, 8);
        const hasReceipts = byDate.some((day) => day.receipts.length);
        /* Subtotais do dia em foco por situação, só os que existem,
           como no relatório de texto. */
        const focusKindCents = (kind) => focus ? focus.payments
          .filter((payment) => statusCountAs(payment.status) === kind)
          .reduce((sum, payment) => sum + Core.amountCentsOf(payment), 0) : 0;
        const focusSubtotals = [
          ["✅ Pago", focusKindCents("paid")],
          ["✳️ Autorizado", focusKindCents("authorized")],
          ["✴️ A Autorizar", focusKindCents("open")]
        ].filter(([, cents]) => cents);
        const width = 1080;
        const height = (hasReceipts ? 1226 : 1052) + shown.length * 64 + (items.length > shown.length ? 56 : 0) + (focusSubtotals.length ? 54 : 0);
        const canvas = document.createElement("canvas");
        canvas.width = width; canvas.height = height;
        const ctx = canvas.getContext("2d");
        const navy = "#07182b", ink = "#12233a", muted = "#5b6b82", green = "#15803d", red = "#b91c1c", amber = "#96590d", line = "#dbe4f0";
        ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = navy; ctx.fillRect(0, 0, width, 230);
        const logoImg = document.querySelector(".brand-logo img, .app-lock-logo img");
        if (logoImg && logoImg.complete && logoImg.naturalWidth) {
          const logoH = 120, logoW = Math.min(460, logoH * (logoImg.naturalWidth / logoImg.naturalHeight));
          try { ctx.drawImage(logoImg, 56, 42, logoW, logoH); } catch (error) { /* sem logo, segue com texto */ }
        }
        ctx.fillStyle = "#ffffff";
        ctx.font = "700 44px system-ui, sans-serif";
        ctx.fillText("Levantamento do dia", 56, 205);
        ctx.textAlign = "right";
        ctx.font = "600 36px system-ui, sans-serif";
        ctx.fillText(dateBR(focusDate || new Date().toISOString().slice(0, 10)), width - 56, 205);
        ctx.textAlign = "left";
        let y = 310;
        ctx.fillStyle = ink; ctx.font = "800 52px system-ui, sans-serif";
        ctx.fillText(companyName.slice(0, 34), 56, y); y += 52;
        const bank = getCompanyBankName(company);
        if (bank) { ctx.fillStyle = muted; ctx.font = "500 34px system-ui, sans-serif"; ctx.fillText(bank.slice(0, 44), 56, y); y += 30; }
        const cardPeriod = getCompanyPeriod(company);
        ctx.fillStyle = muted; ctx.font = "500 32px system-ui, sans-serif";
        ctx.fillText(`Período: ${dateBR(cardPeriod.startDate)} a ${dateBR(cardPeriod.endDate)}${cardPeriod.referenceTime ? " · Corte " + cardPeriod.referenceTime : ""}`, 56, y + 16); y += 46;
        y += 26;
        const balanceBox = (label, cents, color) => {
          ctx.fillStyle = "#f2f6fc"; ctx.strokeStyle = line; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.roundRect(56, y, width - 112, 150, 24); ctx.fill(); ctx.stroke();
          ctx.fillStyle = muted; ctx.font = "600 30px system-ui, sans-serif";
          ctx.fillText(label, 88, y + 52);
          ctx.fillStyle = color; ctx.font = "800 56px system-ui, sans-serif";
          ctx.fillText(formatCentsBR(cents), 88, y + 118);
          y += 174;
        };
        balanceBox("Saldo Final", summary.afterOpenCents, summary.afterOpenCents >= 0 ? green : red);
        if (hasReceipts) {
          balanceBox("Saldo projetado com recebimentos", summary.projectedCents, summary.projectedCents >= 0 ? green : red);
        }
        ctx.fillStyle = muted; ctx.font = "500 32px system-ui, sans-serif";
        ctx.fillText(Core.isPreAppliedBalance(company)
          ? `Saldo Inicial (anterior utilizado): ${formatCentsBR(summary.balanceCents)}`
          : `Saldo Atual: ${formatCentsBR(summary.balanceCents)}`, 56, y + 6); y += 58;
        if (pendingPayments.length || insufficient.length) {
          ctx.fillStyle = amber; ctx.font = "700 34px system-ui, sans-serif";
          if (pendingPayments.length) { ctx.fillText(`Pendências: ${pendingPayments.length} · ${formatCentsBR(summary.pendingCents)}`, 56, y); y += 50; }
          insufficient.slice(0, 2).forEach((day) => {
            ctx.fillStyle = red;
            ctx.fillText(`Saldo Insuficiente em ${dateBR(day.date)}: Faltam ${formatCentsBR(-day.balanceAfterCents)}`, 56, y); y += 50;
          });
          y += 8;
        }
        ctx.strokeStyle = line; ctx.beginPath(); ctx.moveTo(56, y); ctx.lineTo(width - 56, y); ctx.stroke(); y += 58;
        ctx.fillStyle = ink; ctx.font = "700 38px system-ui, sans-serif";
        ctx.fillText(focusDate ? `Vencimentos de ${dateBR(focusDate)}` : "Sem movimentação", 56, y); y += 30;
        if (!shown.length) {
          ctx.fillStyle = muted; ctx.font = "500 34px system-ui, sans-serif";
          ctx.fillText("Sem movimentação nesta data.", 56, y + 44); y += 64;
        }
        shown.forEach((item) => {
          y += 64;
          ctx.fillStyle = item.receipt ? green : ink;
          ctx.font = "700 36px system-ui, sans-serif";
          ctx.fillText(`${item.receipt ? "+ " : ""}${formatCentsBR(item.cents)}`, 56, y);
          ctx.fillStyle = ink; ctx.font = "500 34px system-ui, sans-serif";
          ctx.fillText(item.text.slice(0, 30), 430, y);
        });
        if (items.length > shown.length) {
          y += 56; ctx.fillStyle = muted; ctx.font = "500 32px system-ui, sans-serif";
          ctx.fillText(`+ ${items.length - shown.length} lançamento(s) no relatório completo`, 56, y);
        }
        if (focusSubtotals.length) {
          y += 54; ctx.fillStyle = ink; ctx.font = "600 32px system-ui, sans-serif";
          ctx.fillText(focusSubtotals.map(([label, cents]) => `${label}: ${formatCentsBR(cents)}`).join("  ·  "), 56, y);
        }
        y = height - 64;
        ctx.fillStyle = muted; ctx.font = "500 30px system-ui, sans-serif";
        ctx.fillText("LevFin · Levantamento Financeiro", 56, y);
        ctx.textAlign = "right";
        ctx.fillText(dateBR(new Date().toISOString().slice(0, 10)), width - 56, y);
        ctx.textAlign = "left";
        return new Promise((resolve, reject) => canvas.toBlob(
          (blob) => blob ? resolve(blob) : reject(new Error("Não foi possível gerar a imagem do cartão.")), "image/png"));
      }

      let companyCardUrl = "";
      async function shareCompanyCard() {
        const company = state.draft && state.draft.companies[state.activeCompany];
        if (!company) return;
        stampCompanyCopyTime(company);
        updateWhatsAppPreview(); scheduleAutoSave();
        const blob = await buildCompanyCardBlob(company, state.activeCompany);
        const fileName = `levantamento-${(company.name || "empresa").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-")}.png`;
        const preview = $("companyCardPreview");
        if (preview) {
          if (companyCardUrl) URL.revokeObjectURL(companyCardUrl);
          companyCardUrl = URL.createObjectURL(blob);
          preview.src = companyCardUrl;
          preview.classList.remove("hidden");
        }
        const file = new File([blob], fileName, { type: "image/png" });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: `Levantamento — ${company.name || "empresa"}` });
          notify("Cartão pronto para enviar pelo WhatsApp.");
          return;
        }
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url; link.download = fileName; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        notify("Cartão baixado em imagem. Anexe no WhatsApp para enviar.");
      }

      /* Horário de referência = hora em que ele copiou os dados da
         empresa para enviar (regra do Thiago, 13/12/2026). Copiar,
         enviar pelo WhatsApp, baixar o .txt ou compartilhar o cartão
         carimba copiedAtISO/referenceTime naquele momento; a prévia
         mostra o último carimbo (antes da primeira cópia, a hora
         atual como provisória) e a próxima cópia atualiza. */
      function stampCompanyCopyTime(company, when = new Date()) {
        if (!company) return when;
        company.copiedAtISO = when.toISOString();
        company.referenceTime = when.toTimeString().slice(0, 5);
        if (state.draft && state.draft.companies[state.activeCompany] === company) {
          state.draft.referenceTime = company.referenceTime;
          const input = $("referenceTime");
          if (input) input.value = company.referenceTime;
        }
        return when;
      }

      function stampAllCompaniesCopyTime(when = new Date()) {
        (state.draft ? state.draft.companies : []).forEach((company) => stampCompanyCopyTime(company, when));
        if (state.draft) state.draft.referenceTime = when.toTimeString().slice(0, 5);
        return when;
      }

      function formatWhatsAppPeriodHeader(company = null) {
        const period = company ? getCompanyPeriod(company) : state.draft;
        const start = dateBR(period.startDate);
        const end = dateBR(period.endDate);
        const copiedAt = company && typeof company.copiedAtISO === "string"
          ? new Date(company.copiedAtISO) : null;
        const when = copiedAt && !Number.isNaN(copiedAt.getTime()) ? copiedAt : new Date();
        const pad = (n) => String(n).padStart(2, "0");
        const dateTimeStr = `${pad(when.getDate())}/${pad(when.getMonth() + 1)}/${when.getFullYear()} | ${pad(when.getHours())}:${pad(when.getMinutes())}`;

        const periodDatesStr = (start && end && start !== "|" && end !== "|")
          ? (start === end ? start : `${start} a ${end}`)
          : (start !== "|" ? start : (end !== "|" ? end : "A definir"));

        return [
          "*Levantamento de Pagamentos*",
          `🕒 *Data/hora do levantamento:* ${dateTimeStr}`,
          `📅 *Datas Analisadas:* ${periodDatesStr}`
        ];
      }

      function formatWhatsApp() {
        if (!state.draft) return "";
        readMetadata();
        const lines = [];
        /* Período atravessando semanas gera um relatório por semana,
           na mesma mensagem, cada um com seu cabeçalho de período. */
        outputSegments(state.draft).forEach((segment) => {
          segment.companies.forEach((company, index) => {
            lines.push(...formatWhatsAppPeriodHeader(company));
            lines.push("");
            lines.push(...formatCompanyWhatsApp(company, index));
            lines.push(WHATSAPP_SEPARATOR);
          });
        });

        return lines.join("\n").trim();
      }

      function updateWhatsAppPreview() {
        const text = formatWhatsApp();
        const preview = $("whatsappPreview");
        if (preview) preview.textContent = text || "Preencha os dados do levantamento para visualizar a mensagem.";
        updateCompanyWhatsAppPreview();
      }

      async function copyWhatsApp() {
        stampAllCompaniesCopyTime();
        const text = formatWhatsApp();
        updateWhatsAppPreview(); scheduleAutoSave();
        if (!navigator.clipboard || !navigator.clipboard.writeText) {
          throw new Error("A cópia automática não está disponível neste navegador. Use a opção 'Baixar .txt'.");
        }
        await navigator.clipboard.writeText(text);
        notify("Mensagem copiada para a área de transferência! Cole no WhatsApp.");
      }

      async function copyCompanyWhatsApp() {
        const company = state.draft && state.draft.companies[state.activeCompany];
        if (!company) return;
        stampCompanyCopyTime(company);
        const segments = Core.reportOutputSegments({
          startDate: company.startDate || state.draft.startDate,
          endDate: company.endDate || state.draft.endDate,
          referenceTime: company.referenceTime || state.draft.referenceTime || "",
          weeksMode: state.draft.weeksMode,
          joinedWeekKeys: state.draft.joinedWeekKeys,
          companies: [company]
        });
        const text = segments.map((segment) => {
          const segmentCompany = segment.companies[0];
          const header = state.activeCompany === 0 || segments.length > 1
            ? [...formatWhatsAppPeriodHeader(segmentCompany), ""] : [];
          return [...header, ...formatCompanyWhatsApp(segmentCompany, state.activeCompany)].join("\n");
        }).join("\n" + WHATSAPP_SEPARATOR + "\n");
        updateWhatsAppPreview(); scheduleAutoSave();
        if (!navigator.clipboard || !navigator.clipboard.writeText) {
          throw new Error("A cópia automática não está disponível neste navegador.");
        }
        await navigator.clipboard.writeText(text);
        notify(`Mensagem da empresa ${company.name} copiada para a área de transferência!`);
      }

      function updateCompanyWhatsAppPreview() {
        const company = state.draft && state.draft.companies[state.activeCompany];
        if (!company) return;
        $("companyPreviewName").textContent = company.name || `Empresa ${state.activeCompany + 1}`;
        // Cabeçalho "Levantamento de Pagamento de ... a ..." em caixa separada (colagem individual)
        $("companyWhatsAppHeader").textContent = formatWhatsAppPeriodHeader(company).join("\n");
        $("companyWhatsAppPreview").textContent = formatCompanyWhatsApp(company, state.activeCompany).join("\n");
        
        const obsBox = $("companyWhatsAppObservation");
        if (obsBox) {
          obsBox.textContent = calculateCompanyReceiptObservation(company);
        }
      }

      /* Ao clicar na caixa e pressionar Ctrl+A (ou Cmd+A), seleciona apenas o conteúdo dessa caixa */
      function setupPreviewTextSelection() {
        const selectBoxContent = (box) => {
          const range = document.createRange();
          range.selectNodeContents(box);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        };

        ["companyWhatsAppHeader", "companyWhatsAppPreview", "companyWhatsAppObservation"].forEach((id) => {
          const box = $(id);
          if (!box) return;
          box.setAttribute("tabindex", "0");
          box.style.userSelect = "text";
          box.addEventListener("click", () => box.focus());
          box.addEventListener("keydown", (event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === "a") {
              event.preventDefault();
              selectBoxContent(box);
            }
          });
        });
      }

      function openWhatsApp() {
        stampAllCompaniesCopyTime();
        const text = formatWhatsApp();
        updateWhatsAppPreview(); scheduleAutoSave();
        window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
      }

      function downloadWhatsApp() {
        stampAllCompaniesCopyTime();
        const text = formatWhatsApp();
        updateWhatsAppPreview(); scheduleAutoSave();
        const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `levantamento-${state.draft.startDate}-${state.draft.endDate}.txt`;
        link.click();
        URL.revokeObjectURL(url);
      }

      /* Exportação para CSV (Excel Brasil com UTF-8 BOM e separador ;) */
      function exportToCSV() {
        readMetadata();
        const hasContent = state.draft.companies.some((company) =>
          (company.payments || []).length || getCompanyReceipts(company).length);
        if (!hasContent) {
          notify("Nada para exportar: lance pagamentos ou recebimentos primeiro.", true);
          return;
        }
        const money = (cents) => (cents / 100).toFixed(2).replace(".", ",");
        const rows = [];
        /* Um bloco por semana útil, igual ao salvamento: resumo,
           pagamentos e recebimentos só daquela semana. */
        outputSegments(state.draft).forEach((segment) => {
          rows.push([Core.isJoinedWeeksReport(segment)
            ? `SEMANAS JUNTAS ${dateBR(segment.startDate)} A ${dateBR(segment.endDate)} — UM LEVANTAMENTO SÓ, SALDO COMPARTILHADO`
            : `SEMANA ${dateBR(segment.startDate)} A ${dateBR(segment.endDate)}`]);
          rows.push(["RESUMO POR EMPRESA"]);
          rows.push(["Empresa", "Banco", "Período inicial", "Período final", "Horário de corte", "Saldo bancário atual (R$)", "Origem do saldo", "Total Geral (R$)", "Total Pago (R$)", "Total em Aberto (R$)", "Recebimentos Previstos (R$)", "Saldo após pagamentos em aberto (R$)", "Saldo projetado com recebimentos (R$)"]);
          const summaries = segment.companies.map((company) => companyFinance(company));
          segment.companies.forEach((company, index) => {
            const summary = summaries[index];
            const period = getCompanyPeriod(company);
            rows.push([
              company.name, getCompanyBankName(company), dateBR(period.startDate), dateBR(period.endDate), period.referenceTime || "",
              money(summary.balanceCents),
              Core.isPreAppliedBalance(company)
                ? `${Core.balanceOriginLabel(company)} (ponto de partida editável)`
                : Core.balanceUpdatedAtMs(company) !== null ? "Atualizado no banco" : "Não atualizado",
              money(summary.payableCents), money(summary.paidCents),
              money(summary.openForBalanceCents), money(summary.receiptsCents),
              money(summary.afterOpenCents), money(summary.projectedCents)
            ]);
          });
          const consolidated = Core.sumSummaries(summaries);
          rows.push(["CONSOLIDADO", "", "", "", "", money(consolidated.balanceCents), "", money(consolidated.payableCents),
            money(consolidated.paidCents), money(consolidated.openForBalanceCents), money(consolidated.receiptsCents),
            money(consolidated.afterOpenCents), money(consolidated.projectedCents)]);
          rows.push([]);
          rows.push(["PAGAMENTOS"]);
          rows.push(["Empresa", "Vencimento", "Valor (R$)", "Situação", "Fornecedor", "Histórico", "Método", "Data Remessa"]);
          segment.companies.forEach((company) => {
            (company.payments || []).forEach((payment) => {
              rows.push([
                company.name,
                dateBR(payment.dueDate),
                money(Core.amountCentsOf(payment)),
                getStatusConfig(payment.status).label || payment.status || "",
                ensureDetailParts(payment).supplier || "",
                payment.history || "",
                paymentShowsRemittance(payment) ? remittanceLabel(payment) : "",
                paymentShowsRemittance(payment) && !isPendingMethod(paymentRemittanceType(payment)) ? dateBR(paymentRemittanceDate(payment)) : ""
              ]);
            });
          });
          rows.push([]);
          rows.push(["RECEBIMENTOS PREVISTOS"]);
          rows.push(["Empresa", "Data", "Valor (R$)", "Cliente / Origem", "Histórico", "Confirmado"]);
          segment.companies.forEach((company) => {
            getCompanyReceipts(company).forEach((receipt) => {
              rows.push([
                company.name,
                dateBR(receipt.date),
                money(Core.amountCentsOf(receipt)),
                ensureDetailParts(receipt).supplier || "",
                receipt.history || "",
                receipt.confirmed === false ? "Não" : "Sim"
              ]);
            });
          });
          rows.push([]);
          rows.push(["OBSERVAÇÃO DO SALDO"]);
          segment.companies.forEach((company, index) => {
            calculateCompanyObservation(company, index).split("\n").forEach((line) => rows.push([line]));
            rows.push([]);
          });
        });
        const csvContent = "\uFEFF" + rows.map((row) =>
          row.map((cell) => `"${csvSafeCell(cell).replace(/"/g, '""')}"`).join(";")
        ).join("\r\n");
        const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `levantamento-financeiro-${state.draft.startDate}-a-${state.draft.endDate}.csv`;
        link.click();
        URL.revokeObjectURL(url);
        notify("Planilha exportada com resumo, pagamentos e recebimentos.");
      }

      /* Adicionar e Manipular Lançamentos */
      function createPaymentWithDate(data) {
        readActiveCompany();
        const company = state.draft.companies[state.activeCompany];
        const info = data && typeof data === "object" ? data : {};
        const chosenDueDate = info.dueDate || "";
        const createdAt = new Date().toISOString();
        if (!company.referenceTime) company.referenceTime = new Date().toTimeString().slice(0, 5);
        const defStatus = (state.config.statuses.find((s) => s.id === "pending") || state.config.statuses[0] || { id: "pending" }).id;
        const statusId = info.status || defStatus;
        const needsRem = statusRequiresRemittance(statusId);
        const remType = needsRem ? (info.remittanceType || PENDING_METHOD_ID) : "";
        const amountCents = info.amount === "" || info.amount === undefined ? "" : Core.centsFromValue(info.amount);
        const newPayment = {
          dueDate: chosenDueDate,
          amount: amountCents === "" ? "" : amountCents / 100,
          amountCents,
          description: Core.composeDetail(info.supplier ?? Core.splitDetailParts(info.description || "").supplier, info.history ?? Core.splitDetailParts(info.description || "").history),
          supplier: info.supplier ?? Core.splitDetailParts(info.description || "").supplier,
          history: info.history ?? Core.splitDetailParts(info.description || "").history,
          status: statusId,
          remittanceType: remType,
          remittanceDate: needsRem && methodRequiresDate(remType) ? (info.remittanceDate || chosenDueDate || "") : "",
          createdAt
        };
        if (statusCountAs(statusId) === "paid") newPayment.paidAt = createdAt;
        if (remType === "manual" && info.manualType) newPayment.manualType = info.manualType;
        company.payments.push(newPayment);
        const newIndex = company.payments.length - 1;
        resetPaymentFilters();
        renderPayments();
        renderTabs();
        renderOverview();
        updateWhatsAppPreview();
        scheduleAutoSave();

        const targetRow = $("paymentRows").querySelector(`tr[data-payment="${newIndex}"]`);
        if (targetRow) {
          const amountInput = targetRow.querySelector('[data-field="amount"]');
          if (amountInput) amountInput.focus();
        }
      }

      function updateNewPaymentDialogGroups() {
        const statusSel = $("newPaymentStatusInput");
        const remSel = $("newPaymentRemittanceTypeInput");
        if (!statusSel || !remSel) return;
        const statusId = statusSel.value;
        const remId = remSel.value;
        const needsRem = statusRequiresRemittance(statusId);
        const remGroup = $("newPaymentRemittanceGroup");
        if (remGroup) remGroup.classList.toggle("hidden", !needsRem);
        const manualGroup = $("newPaymentManualTypeGroup");
        if (manualGroup) manualGroup.classList.toggle("hidden", !(needsRem && remId === "manual"));
        const remDateGroup = $("newPaymentRemittanceDateGroup");
        if (remDateGroup) remDateGroup.classList.toggle("hidden", !(needsRem && methodRequiresDate(remId)));
        remSel.classList.toggle("is-pending-method", needsRem && isPendingMethod(remId));
      }

      function addPayment() {
        const dialog = $("addPaymentDateDialog");
        const dateInput = $("newPaymentDueDateInput");
        if (!dialog || !dateInput) {
          createPaymentWithDate({});
          return;
        }
        const company = state.draft.companies[state.activeCompany];
        const period = getCompanyPeriod(company);
        const defaultDate = period.endDate || todayISO();
        dateInput.value = defaultDate;
        const amountInput = $("newPaymentAmountInput");
        if (amountInput) amountInput.value = "";
        const supplierInput = $("newPaymentSupplierInput");
        if (supplierInput) supplierInput.value = "";
        const historyInput = $("newPaymentHistoryInput");
        if (historyInput) historyInput.value = "";
        const statusSel = $("newPaymentStatusInput");
        if (statusSel) statusSel.innerHTML = statusOptionsHTML(firstStatusId());
        const remSel = $("newPaymentRemittanceTypeInput");
        if (remSel) remSel.innerHTML = remittanceOptionsHTML(PENDING_METHOD_ID, true);
        const manualSel = $("newPaymentManualTypeInput");
        if (manualSel) manualSel.value = "";
        const remDateInput = $("newPaymentRemittanceDateInput");
        if (remDateInput) remDateInput.value = defaultDate;
        updateNewPaymentDialogGroups();
        dialog.showModal();
        dateInput.focus();
      }

      async function markAllCompanyPayments(newStatus) {
        readActiveCompany();
        const company = state.draft.companies[state.activeCompany];
        if (!company.payments.length) return;
        const visible = visiblePayments(company);
        const targets = visible.filter((payment) => {
          if (payment.status === newStatus) return false;
          if (statusCountAs(newStatus) !== "paid" && statusCountAs(payment.status) === "paid") return false;
          return true;
        });
        if (!targets.length) {
          notify("Nenhum lançamento visível para alterar (pagos não voltam para autorizado).");
          return;
        }
        const label = getStatusConfig(newStatus).label;
        const linked = targets.filter((payment) => isExternalItem(payment) && hasExternalParcels() && statusCountAs(newStatus) === "paid");
        const confirmText = linked.length
          ? `Marcar ${targets.length} lançamento(s) como ${label} e dar baixa também no gestão em ${linked.length} linha(s) vinculada(s)? Cancelar não altera nada.`
          : `Marcar ${targets.length} lançamento(s) visível(is) de ${company.name} como ${label}?`;
        if (!window.confirm(confirmText)) return;
        const snapshot = { draft: snapshotDraft() };
        const nowISO = new Date().toISOString();
        const failures = [];
        for (const payment of targets) {
          if (linked.includes(payment)) {
            try {
              const result = await dataSource.settleExternalItem({
                origemLancamentoId: payment.origemLancamentoId,
                tipo: "pagar",
                acao: "baixar",
                valorCents: Core.amountCentsOf(payment),
                metodoBaixa: payment.remittanceType === "pix" ? "PIX" : "",
                conta: payment.origemConta || ""
              });
              if (!result || result.ok !== true) throw new Error("sem confirmação do gestão");
              payment.paidAt = result.paidAtISO || nowISO;
            } catch (error) {
              failures.push(`${payment.description || "linha do gestão"}: ${error.message || "falha na baixa"}`);
              continue;
            }
          }
          payment.status = newStatus;
          if (statusCountAs(newStatus) === "paid") {
            if (!payment.paidAt) payment.paidAt = nowISO;
          } else {
            delete payment.paidAt;
          }
          if (!statusRequiresRemittance(payment.status)) {
            payment.remittanceType = "";
            payment.remittanceDate = "";
            payment.manualType = "";
          } else if (isPendingMethod(payment.remittanceType)) {
            payment.remittanceType = PENDING_METHOD_ID;
            payment.remittanceDate = "";
            payment.manualType = "";
          } else if (!methodRequiresDate(payment.remittanceType)) {
            payment.remittanceDate = "";
          }
        }
        renderPayments();
        renderTabs();
        renderOverview();
        updateWhatsAppPreview();
        scheduleAutoSave();
        if (failures.length) {
          notify(`Baixa em lote parcial: ${failures.length} linha(s) do gestão não foram baixadas e continuam abertas. ${failures.join(" ")}`, true);
        } else if (linked.length) {
          notify(`${targets.length} lançamento(s) marcados como ${label}; baixa das linhas do gestão registrada (desfazer local não estorna o gestão).`);
        } else {
          showUndo(`${targets.length} lançamento(s) de ${company.name} marcados como ${label}.`, snapshot);
        }
      }

      async function clearCompanyPayments() {
        const company = state.draft.companies[state.activeCompany];
        if (!company.payments.length) return;
        const vinculados = company.payments.filter(isExternalItem).length;
        if (!window.confirm(`Apagar os lançamentos manuais da empresa ${company.name} só em cima? Antes, o levantamento atual fica salvo embaixo no histórico/semana.${vinculados ? ` ${vinculados} linha(s) do gestão serão mantidas em cima.` : ""}`)) return;
        readActiveCompany();
        const snapshot = { draft: snapshotDraft(), history: readHistoryReports() };
        if (!await preserveDraftBelowBeforeTopDeletion()) return;
        company.payments = company.payments.filter(isExternalItem);
        renderPayments();
        renderTabs();
        renderOverview();
        updateWhatsAppPreview();
        scheduleAutoSave();
        showUndo(`Lançamentos de ${company.name} removidos em cima; cópia preservada embaixo no histórico/semana.`, snapshot);
      }

      async function startNewReport() {
        if (window.confirm("Iniciar um novo levantamento? Antes de limpar em cima, o levantamento atual fica salvo embaixo no histórico/semana.")) {
          if (!await preserveDraftBelowBeforeTopDeletion()) return;
          storageRemove(AUTOSAVE_KEY);
          state.draft = newDraft();
          state.activeCompany = 0;
          prepareDraftPreviousBalances();
          resetPaymentFilters();
          resetImportState("payments");
          render();
          notify("Novo levantamento iniciado.");
          if (hasExternalParcels() && !externalReadOnly()) refreshExternalDay({ silent: true });
        }
      }

      /* Acesso e Configurações do Sistema */
      const STATUS_ID_OPTIONS = [
        { id: "pending", label: "A Autorizar" },
        { id: "authorized", label: "Autorizado" },
        { id: "paid", label: "Pago" },
        { id: "queue", label: "Fila de Envio" },
        { id: "confirmation", label: "Confirmação de Pagamento" }
      ];
      const REMITTANCE_ID_OPTIONS = [
        { id: "standard", label: "Remessa" },
        { id: "pix", label: "Remessa PIX" },
        { id: "manual", label: "Lançamento Manual" },
        { id: "gestao", label: "Lançamento Gestão" }
      ];
      function statusIdOptionsHTML(selected, usedIds) {
        const opts = [...STATUS_ID_OPTIONS];
        if (selected && !opts.some((o) => o.id === selected)) opts.push({ id: selected, label: `Personalizado (${selected})` });
        return opts.map((o) => {
          const disabled = usedIds && usedIds.has(o.id) && o.id !== selected ? " disabled" : "";
          return `<option value="${escapeHTML(o.id)}"${o.id === selected ? " selected" : ""}${disabled}>${escapeHTML(o.label)}</option>`;
        }).join("");
      }
      function remittanceIdOptionsHTML(selected, usedIds) {
        const opts = [...REMITTANCE_ID_OPTIONS];
        if (selected && !opts.some((o) => o.id === selected)) opts.push({ id: selected, label: `Personalizado (${selected})` });
        return opts.map((o) => {
          const disabled = usedIds && usedIds.has(o.id) && o.id !== selected ? " disabled" : "";
          return `<option value="${escapeHTML(o.id)}"${o.id === selected ? " selected" : ""}${disabled}>${escapeHTML(o.label)}</option>`;
        }).join("");
      }

      function configStatusRow(status, index) {
        const usedIds = new Set((state.config.statuses || []).map((s) => s.id));
        return `
          <div class="config-row status-row" data-status-index="${index}">
            <div><label>Rótulo</label><input type="text" data-cfg="label" value="${escapeHTML(status.label || "")}"></div>
            <div><label>Conta como</label><select data-cfg="countAs">
              <option value="open"${status.countAs === "open" ? " selected" : ""}>Em aberto</option>
              <option value="authorized"${status.countAs === "authorized" ? " selected" : ""}>Autorizado</option>
              <option value="paid"${status.countAs === "paid" ? " selected" : ""}>Pago</option>
            </select></div>
            <div><label>Método/Remessa</label><select data-cfg="remittanceRequired">
              <option value="true"${status.remittanceRequired ? " selected" : ""}>Obrigatório</option>
              <option value="false"${!status.remittanceRequired ? " selected" : ""}>Não se aplica</option>
            </select></div>
            <div><label>Identificador (ID)</label><select data-cfg="id">${statusIdOptionsHTML(status.id, usedIds)}</select></div>
            <div><button class="button small danger" type="button" data-remove-status="${index}" title="Excluir situação" aria-label="Excluir situação">✕</button></div>
          </div>`;
      }
      function configRemittanceRow(method, index) {
        const usedIds = new Set((state.config.remittanceMethods || []).map((m) => m.id));
        return `
          <div class="config-row remittance-row" data-remittance-index="${index}">
            <div><label>Rótulo</label><input type="text" data-cfg="label" value="${escapeHTML(method.label || "")}"></div>
            <div><label>Exige data da remessa</label><select data-cfg="requiresDate">
              <option value="true"${method.requiresDate ? " selected" : ""}>Sim</option>
              <option value="false"${!method.requiresDate ? " selected" : ""}>Não</option>
            </select></div>
            <div><label>Identificador (ID)</label><select data-cfg="id">${remittanceIdOptionsHTML(method.id, usedIds)}</select></div>
            <div><button class="button small danger" type="button" data-remove-remittance="${index}" title="Excluir método" aria-label="Excluir método">✕</button></div>
          </div>`;
      }
      function renderAppConfigSettings() {
        if (!isMasterAuthenticated()) return;
        const sl = $("statusConfigList");
        if (sl) {
          sl.innerHTML = (state.config.statuses || []).map(configStatusRow).join("");
          sl.querySelectorAll("[data-remove-status]").forEach((btn) => btn.addEventListener("click", () => {
            const idx = Number(btn.dataset.removeStatus);
            if ((state.config.statuses || []).length <= 1) return notify("Mantenha pelo menos uma situação.", true);
            state.config.statuses.splice(idx, 1);
            renderAppConfigSettings();
          }));
        }
        const rl = $("remittanceConfigList");
        if (rl) {
          rl.innerHTML = (state.config.remittanceMethods || []).map(configRemittanceRow).join("");
          rl.querySelectorAll("[data-remove-remittance]").forEach((btn) => btn.addEventListener("click", () => {
            const idx = Number(btn.dataset.removeRemittance);
            if ((state.config.remittanceMethods || []).length <= 1) return notify("Mantenha pelo menos um método.", true);
            state.config.remittanceMethods.splice(idx, 1);
            renderAppConfigSettings();
          }));
        }
      }
      function readAppConfigFromUI() {
        const statuses = [];
        const seenStatus = new Set();
        $("statusConfigList")?.querySelectorAll(".status-row").forEach((row) => {
          const id = row.querySelector('[data-cfg="id"]').value.trim();
          const label = row.querySelector('[data-cfg="label"]').value.trim() || id;
          const countAs = row.querySelector('[data-cfg="countAs"]').value;
          const remittanceRequired = row.querySelector('[data-cfg="remittanceRequired"]').value === "true";
          if (id && !seenStatus.has(id)) { seenStatus.add(id); statuses.push({ id, label, countAs, remittanceRequired }); }
        });
        const remittanceMethods = [];
        const seenMethod = new Set();
        $("remittanceConfigList")?.querySelectorAll(".remittance-row").forEach((row) => {
          const id = row.querySelector('[data-cfg="id"]').value.trim();
          const label = row.querySelector('[data-cfg="label"]').value.trim() || id;
          const requiresDate = row.querySelector('[data-cfg="requiresDate"]').value === "true";
          if (id && !seenMethod.has(id)) { seenMethod.add(id); remittanceMethods.push({ id, label, requiresDate }); }
        });
        return normalizeConfig({ statuses, remittanceMethods });
      }
      async function saveAppConfig() {
        requireMasterAccess("as configurações");
        state.config = readAppConfigFromUI();
        setSetting(APP_CONFIG_KEY, state.config);
        renderStatusFilterOptions();
        renderPayments();
        renderOverview();
        updateWhatsAppPreview();
        scheduleAutoSave();
        notify("Configurações salvas.");
      }
      async function resetAppConfig() {
        requireMasterAccess("as configurações");
        if (!window.confirm("Restaurar situações e métodos para o padrão?")) return;
        state.config = defaultConfig();
        setSetting(APP_CONFIG_KEY, state.config);
        renderStatusFilterOptions();
        renderPayments();
        renderOverview();
        updateWhatsAppPreview();
        renderAppConfigSettings();
        scheduleAutoSave();
        notify("Configurações restauradas para o padrão.");
      }
      function addStatusConfig() {
        requireMasterAccess("as configurações");
        const used = new Set((state.config.statuses || []).map((s) => s.id));
        let next = STATUS_ID_OPTIONS.find((o) => !used.has(o.id));
        if (!next) {
          // Permite adicionar situações personalizadas infinitas sem bloquear
          let counter = (state.config.statuses || []).length + 1;
          while (used.has(`status_${counter}`)) counter++;
          next = { id: `status_${counter}`, label: `Nova Situação ${counter}` };
        }
        const isPaid = next.id === "paid";
        const isAuth = next.id === "authorized";
        const defCountAs = isPaid ? "paid" : (isAuth ? "authorized" : "open");
        const defRem = next.id === "pending" || next.id === "confirmation" || next.id === "queue";
        const defLabel = next.id === "queue" ? "🟡 Fila de Envio" : next.label;
        state.config.statuses.push({
          id: next.id,
          label: defLabel,
          remittanceRequired: defRem,
          countAs: defCountAs
        });
        renderAppConfigSettings();
      }
      function addRemittanceConfig() {
        requireMasterAccess("as configurações");
        const used = new Set((state.config.remittanceMethods || []).map((m) => m.id));
        let next = REMITTANCE_ID_OPTIONS.find((o) => !used.has(o.id));
        if (!next) {
          let counter = (state.config.remittanceMethods || []).length + 1;
          while (used.has(`method_${counter}`)) counter++;
          next = { id: `method_${counter}`, label: `Novo Método ${counter}` };
        }
        state.config.remittanceMethods.push({
          id: next.id,
          label: next.label,
          requiresDate: next.id === "standard" || next.id === "pix"
        });
        renderAppConfigSettings();
      }

      /* Configuração dos Nomes das Empresas */
      function renderCompanySettingsFields() {
        const grid = $("settingsGrid");
        if (!grid) return;
        grid.innerHTML = state.companies.map((entry, index) => {
          const company = entry && typeof entry === "object" ? entry : { name: typeof entry === "string" ? entry : "", bankName: "" };
          const draftComp = state.draft && state.draft.companies && state.draft.companies[index];
          const currentBank = company.bankName || (draftComp && (draftComp.bankName || draftComp.bank)) || "";
          return `
          <div class="field company-config-field">
            <label for="companyNameInput_${index}">Empresa ${index + 1}</label>
            <input type="text" id="companyNameInput_${index}" data-company-name-index="${index}" value="${escapeHTML(company.name || (draftComp && draftComp.name) || "")}" placeholder="Nome da empresa">
            <label class="company-bank-label" for="companyBankInput_${index}">Banco da empresa ${index + 1}</label>
            <input type="text" id="companyBankInput_${index}" data-company-bank-index="${index}" value="${escapeHTML(currentBank)}" placeholder="Ex.: Bradesco">
          </div>`;
        }).join("");
      }

      function updateLastBackupLabel() {
        const el = $("lastBackupAt");
        if (!el) return;
        const saved = getSetting("lastBackupAt");
        const when = saved ? new Date(saved) : null;
        el.textContent = when && !Number.isNaN(when.getTime())
          ? `Último backup baixado neste navegador: ${when.toLocaleString("pt-BR")}.`
          : "Último backup baixado neste navegador: nenhum registro.";
      }

      function renderCompanySettings() {
        if (!isMasterAuthenticated()) {
          const grid = $("settingsGrid");
          if (grid) grid.innerHTML = "";
          updateSettingsAccessUI();
          return;
        }
        renderCompanySettingsFields();
        updateLastBackupLabel();
      }

      async function saveCompanyNames() {
        requireMasterAccess("empresas e bancos");
        const inputs = $("settingsGrid").querySelectorAll("[data-company-name-index]");
        const newCompanies = [];
        inputs.forEach((input) => {
          const idx = Number(input.dataset.companyNameIndex);
          const name = input.value.trim();
          const bankInput = $("settingsGrid").querySelector(`[data-company-bank-index="${idx}"]`);
          const bankName = bankInput ? bankInput.value.trim() : ((state.companies[idx] && state.companies[idx].bankName) || "");
          newCompanies.push({ name, bankName });
        });
        state.companies = newCompanies;
        if (state.draft && state.draft.companies) {
          state.draft.companies.forEach((comp, idx) => {
            const entry = state.companies[idx] || { name: "", bankName: "" };
            comp.name = entry.name;
            comp.bankName = entry.bankName;
          });
        }
        setSetting("companyNames", state.companies);
        renderTabs();
        updateWhatsAppPreview();
        scheduleAutoSave();
        notify("Empresas e bancos atualizados com sucesso!");
      }

      function addCompany() {
        requireMasterAccess("empresas e bancos");
        readActiveCompany();
        state.companies.push({ name: "", bankName: "" });
        state.draft.companies.push({ name: "", bankName: "", balance: 0,
              balanceCents: 0, usePreviousBalance: false, payments: [], receipts: [], startDate: "", endDate: "", referenceTime: "", periodManual: false, copiedAtISO: "" });
        renderCompanySettings();
        renderTabs();
        scheduleAutoSave();
      }

      async function resetCompanyNames() {
        requireMasterAccess("empresas e bancos");
        if (!window.confirm("Restaurar empresas e bancos para o padrão?")) return;
        state.companies = [{ name: "", bankName: "" }];
        state.draft.companies.forEach((comp) => { comp.name = ""; comp.bankName = ""; });
        state.activeCompany = Math.min(state.activeCompany, Math.max(0, state.draft.companies.length - 1));
        setSetting("companyNames", state.companies);
        renderCompanySettings();
        renderTabs();
        updateWhatsAppPreview();
        scheduleAutoSave();
        notify("Empresas e bancos restaurados para o padrão.");
      }

      /* Backup e Restauração */
      async function exportBackup() {
        requireMasterAccess("o backup");
        const reports = readHistoryReports();
        const backupData = {
          app: "LevFin",
          version: "3.0",
          exportedAt: new Date().toISOString(),
          warning: "Arquivo em texto claro, sem criptografia. Guarde em local privado.",
          companies: state.companies,
          config: state.config,
          reports
        };
        const blob = new Blob([JSON.stringify(backupData, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `backup-levfin-${todayISO()}.json`;
        link.click();
        URL.revokeObjectURL(url);
        setSetting("lastBackupAt", new Date().toISOString());
        updateLastBackupLabel();
        notify("Backup baixado. Atenção: o arquivo JSON está em texto claro, sem criptografia.");
      }

      async function importBackup(file) {
        if (!file) return;
        try {
          requireMasterAccess("o backup");
          if (file.size > 10 * 1024 * 1024) throw new Error("O arquivo de backup deve ter até 10 MB.");
          const text = await file.text();
          let data;
          try {
            data = JSON.parse(text);
          } catch (_) {
            throw new Error("Arquivo de backup inválido: JSON não reconhecido.");
          }
          const normalized = normalizeBackupData(data);
          if (!normalized.reports.length && !normalized.companies && !normalized.config) {
            throw new Error("Nenhum registro válido foi encontrado neste backup.");
          }

          const existing = readHistoryReports();
          const existingIds = new Set(existing.map((report) => report.id));
          const overwriteCount = normalized.reports.filter((report) => existingIds.has(report.id)).length;
          const rejectedTotal = normalized.rejectedReports + normalized.rejectedPayments + normalized.rejectedReceipts + normalized.rejectedCompanies;
          const details = [
            `${normalized.reports.length} levantamento(s) válido(s)`,
            overwriteCount ? `${overwriteCount} substituirá(ão) registro(s) existente(s) de mesmo ID` : "nenhum registro existente será substituído",
            rejectedTotal ? `${rejectedTotal} registro(s)/item(ns) inválido(s) será(ão) descartado(s)` : "nenhum item inválido encontrado",
            normalized.duplicateReports ? `${normalized.duplicateReports} ID(s) duplicado(s) no arquivo; vale o último` : ""
          ].filter(Boolean).join("; ");
          if (!window.confirm(`Restaurar este backup? ${details}. O arquivo é texto claro e só deve vir de uma fonte confiável.`)) {
            return;
          }

          const undo = {
            history: JSON.parse(JSON.stringify(existing)),
            companies: JSON.parse(JSON.stringify(state.companies)),
            config: JSON.parse(JSON.stringify(state.config))
          };
          const byId = new Map(existing.map((report) => [report.id, report]));
          normalized.reports.forEach((report) => byId.set(report.id, report));
          writeHistoryReports([...byId.values()]);
          if (normalized.companies) {
            state.companies = normalized.companies;
            setSetting("companyNames", state.companies);
          }
          if (normalized.config) {
            state.config = normalized.config;
            setSetting(APP_CONFIG_KEY, state.config);
          }
          prepareDraftPreviousBalances();
          render();
          showUndo(rejectedTotal
            ? `Backup restaurado com ${rejectedTotal} item(ns) inválido(s) descartado(s).`
            : "Backup restaurado com sucesso!", undo);
        } catch (err) {
          showError(err);
        } finally {
          $("backupImportInput").value = "";
        }
      }

      /* Configuração de Drag & Drop e Cola Global (Ctrl+V) */
      function setupClipboardAndDropZone() {
        const pasteBox = $("printPasteBox");

        const handlePasteImage = (event) => {
          const clipboardData = event.clipboardData || window.clipboardData;
          if (!clipboardData) return;

          // 1. Tentar pegar por items (mais comum para imagens copiadas com Print Screen / Ctrl+C)
          const items = clipboardData.items;
          let imageFile = null;
          if (items) {
            for (let i = 0; i < items.length; i++) {
              const item = items[i];
              if (item.type && item.type.startsWith("image/")) {
                imageFile = item.getAsFile();
                if (imageFile) break;
              }
            }
          }

          // 2. Fallback para clipboardData.files (caso venha como arquivo colado)
          if (!imageFile && clipboardData.files && clipboardData.files.length > 0) {
            for (let i = 0; i < clipboardData.files.length; i++) {
              const file = clipboardData.files[i];
              if (file.type && file.type.startsWith("image/")) {
                imageFile = file;
                break;
              }
            }
          }

          if (imageFile) {
            event.preventDefault();
            event.stopPropagation();
            // Se o modal do print não estiver aberto, abre para exibir o progresso e a conferência
            const dialog = $("printDialog");
            if (dialog && !dialog.open) {
              /* Ctrl+V global fora da janela: leitura nova de
                 lançamentos da empresa ativa, sem herdar tipo,
                 linhas ou empresa de uma importação anterior. */
              resetImportState("payments");
              document.documentElement.classList.add("dialog-open");
              document.body.classList.add("dialog-open");
              dialog.showModal();
            }
            notify("Imagem capturada da área de transferência! Processando OCR...");
            processScreenshot(imageFile).catch(showError);
          }
        };

        // Permite colar tanto dentro da caixa de print quanto globalmente na tela
        if (pasteBox) {
          pasteBox.addEventListener("paste", handlePasteImage);
          pasteBox.addEventListener("click", (event) => {
            if (event.target === pasteBox || event.target.tagName !== "BUTTON") pasteBox.focus();
          });
        }

        // Listener global de paste no documento (se copiar um print e apertar Ctrl+V em qualquer lugar da tela)
        window.addEventListener("paste", (event) => {
          // Se o usuário estiver digitando em um input de texto ou textarea, não interceptar a menos que seja imagem
          const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : "";
          const isTextInput = (activeTag === "input" && !["button", "checkbox", "radio"].includes(document.activeElement.type)) || activeTag === "textarea";
          
          const clipboardData = event.clipboardData || window.clipboardData;
          const hasImage = clipboardData && Array.from(clipboardData.items || []).some((item) => item.type && item.type.startsWith("image/"));
          
          if (hasImage) {
            handlePasteImage(event);
          }
        });

        const dropZone = $("importDropZone");
        if (dropZone) {
          ["dragenter", "dragover"].forEach((eventName) => {
            dropZone.addEventListener(eventName, (e) => {
              e.preventDefault();
              dropZone.classList.add("dragover");
            });
          });
          ["dragleave", "drop"].forEach((eventName) => {
            dropZone.addEventListener(eventName, (e) => {
              e.preventDefault();
              dropZone.classList.remove("dragover");
            });
          });
          dropZone.addEventListener("drop", (e) => {
            e.preventDefault();
            dropZone.classList.remove("dragover");
            const files = e.dataTransfer?.files;
            if (files && files.length > 0) {
              for (let i = 0; i < files.length; i++) {
                if (files[i].type && files[i].type.startsWith("image/")) {
                  processScreenshot(files[i]).catch(showError);
                  break;
                }
              }
            }
          });
        }
      }

      /* Inicialização Geral da Aplicação */
      async function initialize() {
        auth.setup();
        auth.setupSettingsAccess();
        try {
          await initDataStorage();
          /* Origem dos dados: no Pages, empresas vêm das configurações
             do navegador; no gestão, o hospedeiro poderá entregar a
             empresa logada (e, na etapa das parcelas, saldo/previsão
             do que está lançado no gestão) já como semente. */
          const seededCompanies = dataSource.getCompaniesSeed();
          let savedNames = Array.isArray(seededCompanies) ? seededCompanies : [];
          if (!Array.isArray(seededCompanies)) {
            const savedSettings = getSetting("companyNames");
            if (Array.isArray(savedSettings)) {
              savedNames = savedSettings;
            }
          }

          state.companies = savedNames.length
            ? savedNames.map((item) => {
                if (item && typeof item === "object") {
                  return { name: typeof item.name === "string" ? item.name.trim() : "", bankName: typeof item.bankName === "string" ? item.bankName.trim() : (typeof item.bank === "string" ? item.bank.trim() : "") };
                }
                return { name: typeof item === "string" ? item.trim() : "", bankName: "" };
              })
            : [{ name: "", bankName: "" }];

          if (JSON.stringify(savedNames) !== JSON.stringify(state.companies)) {
            setSetting("companyNames", state.companies);
          }

          const savedAppConfig = getSetting(APP_CONFIG_KEY);
          if (savedAppConfig) state.config = normalizeConfig(savedAppConfig);

          const autoSaved = loadAutoSavedDraft();
          if (autoSaved) {
            state.draft = autoSaved;
            state.draft.companies.forEach((comp, idx) => {
              const entry = state.companies[idx];
              if (entry) {
                if (entry.name) comp.name = entry.name;
                if (entry.bankName) comp.bankName = entry.bankName;
              }
              if (comp.bankName === undefined) comp.bankName = "";
              if (comp.startDate === undefined) comp.startDate = "";
              if (comp.endDate === undefined) comp.endDate = "";
              if (comp.referenceTime === undefined) comp.referenceTime = "";
              if (!Array.isArray(comp.receipts)) comp.receipts = [];
              if (!Number.isSafeInteger(comp.balanceCents)) comp.balanceCents = Core.centsFromValue(comp.balance);
              comp.balance = comp.balanceCents / 100;
              Core.normalizePreviousBalanceChoice(comp);
              (comp.payments || []).forEach((payment) => {
                if (!Number.isSafeInteger(payment.amountCents) && payment.amount !== "") payment.amountCents = Core.centsFromValue(payment.amount);
                if (Number.isSafeInteger(payment.amountCents)) payment.amount = payment.amountCents / 100;
              });
              comp.receipts.forEach((receipt) => {
                if (!Number.isSafeInteger(receipt.amountCents) && receipt.amount !== "") receipt.amountCents = Core.centsFromValue(receipt.amount);
                if (Number.isSafeInteger(receipt.amountCents)) receipt.amount = receipt.amountCents / 100;
              });
            });
            const indicator = $("autoSaveIndicator");
            if (indicator) indicator.textContent = "⚡ Rascunho restaurado";
          } else {
            const seededDraft = dataSource.getDraftSeed();
            state.draft = seededDraft && typeof seededDraft === "object" ? seededDraft : newDraft();
            (state.draft.companies || []).forEach((company) =>
              Core.normalizePreviousBalanceChoice(company));
          }
          const sd = $("settingsDetails");
          if (sd) sd.open = false;
          state.appInitialized = true;
          await rolloverPreviousDayIfNeeded({ fromDom: false });
          startDayRolloverWatcher();
          if (isSystemAuthenticated()) {
            prepareDraftPreviousBalances();
            render();
            updateSettingsAccessUI();
            if (hasExternalParcels() && !externalReadOnly() && state.draft.endDate >= todayISO()) {
              refreshExternalDay({ silent: true });
            }
          } else {
            applySystemLockUI(true);
            renderHistory().catch(showError);
          }
          setupClipboardAndDropZone();
        } catch (error) {
          showError(error);
          const historyList = $("historyList");
          if (historyList) historyList.innerHTML = '<div class="empty-history">O armazenamento não pôde ser iniciado.</div>';
        }
      }

    function bindCoreEvents() {
        /* Máscara de valores centavos primeiro em todos os campos
           de valor do mesmo modelo: Nova Parcela, saldo bancário,
           linhas de lançamentos/recebimentos e prévia da leitura
           de print. Digitar só dígitos, os dois últimos são os
           centavos (1 = R$ 0,01; 123456 = R$ 1.234,56), com ponto
           de milhar/milhão/bilhão automático e cursor no fim.
           Busca, código de barras e data nunca recebem esta
           máscara. */
        const moneyMaskSelector = '#newPaymentAmountInput, #balanceInput, [data-field="amount"], [data-import-field="amount"]';
        /* Backspace recua um dígito da sequência de centavos, sem
           prender no separador nem no zero: R$ 1.234,56 apaga para
           R$ 123,45 e R$ 0,01 apaga até esvaziar. */
        document.addEventListener("beforeinput", (e) => {
          const input = e.target;
          if (!input.matches || !input.matches(moneyMaskSelector) || input.readOnly) return;
          if (e.inputType !== "deleteContentBackward") return;
          const digits = input.value.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
          if (!digits) return;
          e.preventDefault();
          const rest = digits.slice(0, -1);
          const negative = input.value.includes("-");
          input.value = rest
            ? Core.formatMoneyTyping((negative ? "-" : "") + rest, { prefix: true })
            : "";
          try { input.setSelectionRange(input.value.length, input.value.length); } catch (_) {}
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        document.addEventListener("input", (e) => {
          const input = e.target;
          if (!input.matches || !input.matches(moneyMaskSelector) || input.readOnly) return;
          const formatted = Core.formatMoneyTyping(input.value, { prefix: true });
          if (formatted === input.value) return;
          input.value = formatted;
          try { input.setSelectionRange(formatted.length, formatted.length); } catch (_) {}
        });
        document.addEventListener("focusout", (e) => {
          const input = e.target;
          if (!input.matches || !input.matches(moneyMaskSelector) || input.readOnly) return;
          const cents = Core.parseMoneyToCents(input.value);
          if (cents === null) return;
          input.value = Core.formatCentsBR(cents);
        });
        /* Event Listeners */
        $("balanceInput").addEventListener("input", () => {
          readActiveCompany(true);
          if ($("companyTotals")) $("companyTotals").innerHTML = totalsMarkup(state.draft.companies[state.activeCompany]);
          renderOverview();
          renderTabs();
          updateWhatsAppPreview();
          scheduleAutoSave();
        });
        $("balanceInput").addEventListener("blur", () => {
          readActiveCompany(false);
          $("balanceInput").value = formatCentsBR(Core.balanceCentsOf(state.draft.companies[state.activeCompany]));
          refreshSaveButton();
        });
        const previousBalanceInput = $("usePreviousBalanceInput");
        if (previousBalanceInput) {
          previousBalanceInput.addEventListener("change", () => {
            const company = state.draft.companies[state.activeCompany];
            if (!company) return;
            readActiveCompany(false);
            prepareDraftPreviousBalances();
            const decision = Core.setUsePreviousBalance(
              company, previousBalanceInput.checked);
            renderPayments();
            renderReceipts();
            renderOverview();
            renderTabs();
            updateWhatsAppPreview();
            scheduleAutoSave();
            if (decision.applied) {
              notify(`Saldo anterior pré-selecionado: ${formatCentsBR(decision.cents)}. É ponto de partida editável — ajuste para o saldo real do banco se houve movimento fora do controle.`);
            } else if (decision.reason === "no-previous-balance") {
              notify("Sem saldo anterior calculado para esta empresa/semana — digite o saldo real do banco.", true);
            } else if (decision.reason === "unused-adjusted-kept") {
              notify("Saldo anterior não utilizado. O valor real ajustado ficou no campo, sem voltar sozinho.");
            } else {
              notify("Saldo anterior não utilizado — ele fica só para conferência e não entra nos totais.");
            }
          });
        }

        ["startDate", "endDate", "referenceTime"].forEach((id) => {
          /* Período: change e blur atualizam na hora, sem demora;
             o blur só repete se o change ainda não tiver gravado
             aquele valor (sem render duplicado). Trocar o período
             para outra semana, estando numa semana com conteúdo,
             abre a caixa Juntos/Separados antes de aplicar:
             cancelar reverte a caixa e não muda nada. */
          const commitPeriodField = async (event) => {
            const value = event.target.value;
            if ((id === "startDate" || id === "endDate") && value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
            if (id === "referenceTime" && value && !/^\d{2}:\d{2}$/.test(value)) return;
            const active = state.draft && state.draft.companies[state.activeCompany];
            if (event.type === "blur" && active) {
              const applied = id === "referenceTime"
                ? active.referenceTime === value
                : active.periodManual === true && active[id] === value;
              if (applied) return;
              if (event.target.dataset.weekChoiceCancelledFor === value) {
                delete event.target.dataset.weekChoiceCancelledFor;
                return;
              }
            }
            if (state.weekChoicePending) return;
            if ((id === "startDate" || id === "endDate") && active && value) {
              const newStart = id === "startDate" ? value : $("startDate").value;
              const newEnd = id === "endDate" ? value : $("endDate").value;
              const beforeValue = active[id] || "";
              if (Core.isValidISODate(newStart) && Core.isValidISODate(newEnd) && newStart <= newEnd) {
                const currentWeekKeys = currentDraftWeekKeys();
                const targetWeekKeys = Core.weekKeysForPeriod(newStart, newEnd);
                const decision = Core.openingWeekDecision({
                  currentWeekKeys,
                  targetWeekKeys,
                  currentHasContent: draftHasContent(state.draft),
                  currentJoined: Core.isJoinedWeeksReport(state.draft),
                  targetAlreadyContained: targetWeekKeys.every((key) =>
                    currentWeekKeys.includes(key))
                });
                if (decision.needsChoice) {
                  state.weekChoicePending = true;
                  try {
                    const currentSnapshot = JSON.parse(JSON.stringify(state.draft));
                    const choice = await askWeekJoinChoice(currentWeekKeys, targetWeekKeys);
                    if (!choice) {
                      event.target.dataset.weekChoiceCancelledFor = value;
                      event.target.value = beforeValue;
                      renderPayments();
                      renderReceipts();
                      renderOverview();
                      updateWhatsAppPreview();
                      notify("Troca de semana cancelada — nada foi alterado.");
                      return;
                    }
                    if (choice === "juntas") {
                      joinWithWeeks(decision.newWeekKeys, currentSnapshot);
                      return;
                    }
                    const changedWeekKey = Core.weekRangeForISODate(value).startDate;
                    const separateWeekKey = currentWeekKeys.includes(changedWeekKey)
                      ? decision.newWeekKeys[decision.newWeekKeys.length - 1]
                      : changedWeekKey;
                    await openSeparateWeek(
                      separateWeekKey, { startDate: newStart, endDate: newEnd }, currentSnapshot);
                    return;
                  } finally {
                    state.weekChoicePending = false;
                  }
                }
                if (Core.isJoinedWeeksReport(state.draft) && draftHasContent(state.draft) &&
                    (newStart !== state.draft.startDate || newEnd !== state.draft.endDate)) {
                  /* Junto, o período cobre as semanas juntas: ajuste
                     dentro delas não encolhe o conjunto em silêncio. */
                  event.target.dataset.weekChoiceCancelledFor = value;
                  event.target.value = beforeValue;
                  renderPayments();
                  renderReceipts();
                  renderOverview();
                  updateWhatsAppPreview();
                  notify("Semanas juntas: o período cobre as semanas juntas. Para abrir outra semana, troque o período para ela e escolha Juntos ou Separados.");
                  return;
                }
              }
            }
            // Ajuste manual nas datas: a regra automática para de mexer
            // nesta empresa até ele tocar em "Período automático".
            if ((id === "startDate" || id === "endDate") && active) {
              active.periodManual = true;
            }
            readMetadata();
            prepareDraftPreviousBalances();
            renderPayments();
            renderReceipts();
            renderOverview();
            updateWhatsAppPreview();
            scheduleAutoSave();
          };
          $(id).addEventListener("change", (event) => commitPeriodField(event).catch(showError));
          $(id).addEventListener("blur", (event) => commitPeriodField(event).catch(showError));
        });

        const autoPeriodButton = $("autoPeriodButton");
        if (autoPeriodButton) autoPeriodButton.addEventListener("click", () => {
          const active = state.draft && state.draft.companies[state.activeCompany];
          if (!active) return;
          if (Core.isJoinedWeeksReport(state.draft)) {
            notify("Semanas juntas: o período cobre as semanas juntas e o automático de uma semana só não desfaz o conjunto.");
            return;
          }
          active.periodManual = false;
          const changed = autoAdjustCompanyPeriod(active);
          prepareDraftPreviousBalances();
          renderPayments(); renderReceipts(); renderOverview(); updateWhatsAppPreview(); scheduleAutoSave();
          notify(Core.isValidISODate(state.draft._reportWeekKey)
            ? "Período automático: datas da semana deste relatório."
            : "Período automático: do dia atual até a sexta-feira da semana.");
        });

        $("searchPaymentsInput").addEventListener("input", (e) => {
          state.filterText = e.target.value;
          renderPayments();
        });
        $("paymentStatusFilter").addEventListener("change", (e) => {
          state.paymentStatusFilter = e.target.value;
          renderPayments();
        });

        /* Filtro interativo pelos subtotais de status (linha de total do dia) */
        $("paymentRows").addEventListener("click", (e) => {
          const chip = e.target.closest(".clickable-filter");
          if (!chip) return;
          const status = chip.dataset.statusFilter;
          if (!status) return;
          state.paymentStatusFilter = status;
          $("paymentStatusFilter").value = status;
          renderPayments();
        });

        $("paymentRows").addEventListener("focusin", (e) => {
          if (e.target.matches('td:nth-child(4) select, .remittance-cell select')) {
            e.target.classList.add("is-open");
          }
        });
        $("paymentRows").addEventListener("focusout", (e) => {
          if (e.target.matches('td:nth-child(4) select, .remittance-cell select')) {
            e.target.classList.remove("is-open");
          }
        });
        $("paymentRows").addEventListener("change", (e) => {
          if (e.target.matches('td:nth-child(4) select, .remittance-cell select')) {
            e.target.classList.remove("is-open");
          }
        });
        $("paymentSort").addEventListener("change", (e) => {
          state.paymentSort = e.target.value;
          renderPayments();
        });
        $("ocrFilterInput").addEventListener("input", (e) => {
          state.ocrFilterText = e.target.value;
          renderOcrPreview();
        });
        $("ocrSort").addEventListener("change", (e) => {
          state.ocrSort = e.target.value;
          renderOcrPreview();
        });

        $("addReceiptButton").addEventListener("click", addReceipt);
        $("clearReceiptsButton").addEventListener("click", clearCompanyReceipts);
        $("addPaymentButton").addEventListener("click", addPayment);
        $("newPaymentStatusInput").addEventListener("change", updateNewPaymentDialogGroups);
        $("newPaymentRemittanceTypeInput").addEventListener("change", updateNewPaymentDialogGroups);
        ["newPaymentDueDateInput", "newPaymentAmountInput", "newPaymentSupplierInput", "newPaymentHistoryInput", "newPaymentManualTypeInput"].forEach((id) => {
          const el = $(id);
          if (!el) return;
          el.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              $("confirmAddPaymentDateButton").click();
            }
          });
        });
        if ($("confirmAddPaymentDateButton")) {
          $("confirmAddPaymentDateButton").addEventListener("click", () => {
            const val = $("newPaymentDueDateInput").value;
            if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) {
              notify("Informe uma data de vencimento válida.", true);
              $("newPaymentDueDateInput").focus();
              return;
            }
            const amountVal = parseReviewAmount($("newPaymentAmountInput").value || "");
            if (amountVal === null || !Number.isFinite(amountVal) || amountVal < 0) {
              notify("Informe um valor válido.", true);
              $("newPaymentAmountInput").focus();
              return;
            }
            const supplierVal = Core.normalizeDetailSeparators($("newPaymentSupplierInput").value || "");
            const historyVal = Core.normalizeDetailSeparators($("newPaymentHistoryInput").value || "");
            const descVal = Core.composeDetail(supplierVal, historyVal);
            if (!descVal) {
              notify("Informe a descrição / fornecedor.", true);
              $("newPaymentSupplierInput").focus();
              return;
            }
            const statusVal = $("newPaymentStatusInput").value;
            const remSel = $("newPaymentRemittanceTypeInput");
            const remVal = remSel ? remSel.value : "";
            const manualSel = $("newPaymentManualTypeInput");
            const manualVal = manualSel ? manualSel.value : "";
            if (statusRequiresRemittance(statusVal) && remVal === "manual" && !manualVal) {
              notify("Selecione o tipo: Fila Lanç., Boleto ou PIX.", true);
              manualSel.focus();
              return;
            }
            $("addPaymentDateDialog").close();
            createPaymentWithDate({
              dueDate: val,
              amount: amountVal,
              description: descVal,
              supplier: supplierVal,
              history: historyVal,
              status: statusVal,
              remittanceType: remVal,
              manualType: manualVal,
              remittanceDate: $("newPaymentRemittanceDateInput") ? $("newPaymentRemittanceDateInput").value : ""
            });
          });
        }
        if ($("cancelAddPaymentDateButton")) {
          $("cancelAddPaymentDateButton").addEventListener("click", () => $("addPaymentDateDialog").close());
        }
        if ($("closeAddPaymentDateButton")) {
          $("closeAddPaymentDateButton").addEventListener("click", () => $("addPaymentDateDialog").close());
        }
        if ($("newPaymentDueDateInput")) {
          $("newPaymentDueDateInput").addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              $("confirmAddPaymentDateButton").click();
            }
          });
        }
        $("markAllAuthorizedButton").addEventListener("click", () => markAllCompanyPayments("authorized"));
        $("markAllPaidButton").addEventListener("click", () => markAllCompanyPayments("paid"));
        $("clearCompanyPaymentsButton").addEventListener("click", clearCompanyPayments);

        $("openReceiptPrintDialogButton").addEventListener("click", () => {
          try { openReceiptPrintDialog(); } catch (error) { showError(error); }
        });
        $("openPrintDialogButton").addEventListener("click", () => {
          resetImportState("payments");
          document.documentElement.classList.add("dialog-open");
          document.body.classList.add("dialog-open");
          $("printDialog").showModal();
          $("printPasteBox").focus();
        });
        $("closePrintDialogButton").addEventListener("click", () => $("printDialog").close());
        $("printDialog").addEventListener("close", () => {
          document.documentElement.classList.remove("dialog-open");
          document.body.classList.remove("dialog-open");
          /* Fechar/Esc limpa a leitura: reabrir não herda linhas,
             prévia, status, filtro nem empresa da vez anterior. */
          resetImportState("payments", state.importCloseStatus || "");
          state.importCloseStatus = "";
        });
        $("selectScreenshotButton").addEventListener("click", () => $("screenshotInput").click());
        $("screenshotInput").addEventListener("change", (event) => {
          if (event.target.files && event.target.files[0]) {
            processScreenshot(event.target.files[0]).catch(showError);
          }
        });

        $("importRecognizedButton").addEventListener("click", () => {
          try { importOcrRows(); } catch (error) { showError(error); }
        });
        const cancelImportBtn = $("cancelImportButton");

        $("cancelImportButton").addEventListener("click", () => {
          state.importCloseStatus = "Importação cancelada.";
          resetImportState("payments", state.importCloseStatus);
          $("printDialog").close();
        });

        /* Ferramentas rápidas fixas: código de barras e arquivo retorno.
           Botões flutuantes fora do fluxo da página; cada um abre sua
           janela e ela recolhe ao fechar. Nada grava em histórico/backup. */
        const openQuickDialog = (dialog) => {
          if (!dialog || dialog.open) return;
          document.documentElement.classList.add("dialog-open");
          document.body.classList.add("dialog-open");
          dialog.showModal();
        };
        const bindQuickDialogClose = (dialog, closeButton) => {
          if (!dialog) return;
          if (closeButton) closeButton.addEventListener("click", () => dialog.close());
          /* Clique no fundo (backdrop) também recolhe a janela. */
          dialog.addEventListener("click", (event) => {
            if (event.target === dialog) dialog.close();
          });
          dialog.addEventListener("close", () => {
            document.documentElement.classList.remove("dialog-open");
            document.body.classList.remove("dialog-open");
          });
        };

        /* Código de barras sem espaços: digita/cola, copia limpo e a
           janela recolhe. Atualiza ao colar/digitar. */
        const barcodeDialog = $("barcodeDialog");
        const barcodeInput = $("barcodeInput");
        const barcodeOutput = $("barcodeOutput");
        const barcodeCount = $("barcodeCount");
        const barcodeCopyButton = $("barcodeCopyButton");
        const barcodeClearButton = $("barcodeClearButton");
        const barcodePasteButton = $("barcodePasteButton");
        const barcodeDropZone = $("barcodeDropZone");
        const barcodeFileInput = $("barcodeFileInput");
        const barcodeStatus = $("barcodeStatus");
        bindQuickDialogClose(barcodeDialog, $("closeBarcodeButton"));
        if ($("openBarcodeButton")) $("openBarcodeButton").addEventListener("click", () => {
          /* Reabre limpo: código anterior não reaparece nem fica
             copiável por engano. */
          if (barcodeInput) barcodeInput.value = "";
          if (barcodeOutput) barcodeOutput.value = "";
          if (barcodeCount) barcodeCount.textContent = "";
          if ($("barcodeStatus")) $("barcodeStatus").textContent = "";
          if ($("barcodeFileInput")) $("barcodeFileInput").value = "";
          if (barcodeCopyButton) barcodeCopyButton.disabled = true;
          openQuickDialog(barcodeDialog);
          if (barcodeInput) barcodeInput.focus();
        });
        if (barcodeInput && barcodeOutput) {
          const updateBarcode = () => {
            const cleaned = Core.cleanBarcode(barcodeInput.value);
            barcodeOutput.value = cleaned;
            const digits = (cleaned.match(/\d/g) || []).length;
            if (barcodeCount) barcodeCount.textContent = cleaned ? `${digits} dígito${digits === 1 ? "" : "s"}` : "";
            if (barcodeCopyButton) barcodeCopyButton.disabled = !cleaned;
            return cleaned;
          };
          /* Colar é o caminho principal: lê o texto colado na hora e
             já mostra o código sem espaços/pontos, sem depender só do
             evento input (que alguns navegadores/teclados não disparam
             do mesmo jeito ao colar). Arrastar o texto para a caixa e
             o botão "Colar e limpar" usam o mesmo caminho. */
          const insertBarcodeText = (text, replaceAll = false) => {
            const value = String(text == null ? "" : text);
            if (!value) return;
            if (replaceAll || barcodeInput.selectionStart == null) {
              barcodeInput.value = value;
            } else {
              const start = barcodeInput.selectionStart;
              const end = barcodeInput.selectionEnd == null ? start : barcodeInput.selectionEnd;
              barcodeInput.value = barcodeInput.value.slice(0, start) + value + barcodeInput.value.slice(end);
              const cursor = start + value.length;
              try { barcodeInput.setSelectionRange(cursor, cursor); } catch (error) { /* caixa sem seleção */ }
            }
            updateBarcode();
          };
          /* Leitura por imagem (21/12/2026): imagem do código
             isolado ou do boleto inteiro, selecionando, arrastando
             ou colando. Tudo neste aparelho: primeiro o
             BarcodeDetector nativo do navegador, quando existe;
             senão o leitor ITF do núcleo varre a imagem (linhas e
             colunas, foto virada inclusive). Só preenche a caixa
             com dígito verificador conferido; falhando, avisa sem
             inventar código e o colar manual continua igual.
             Nada fica gravado em histórico/backup. */
          const setBarcodeStatus = (message, kind) => {
            if (!barcodeStatus) return;
            barcodeStatus.textContent = message || "";
            barcodeStatus.className = `barcode-status${kind ? ` ${kind}` : ""}`;
          };
          const applyBarcodeImageResult = (digits) => {
            const checked = Core.validateBarcode(digits || "");
            if (!checked.ok) return false;
            insertBarcodeText(checked.digits, true);
            setBarcodeStatus(`✓ Código lido da imagem e dígito verificador conferido (${checked.digits.length} dígitos). Confira e toque em Copiar.`, "ok");
            if (barcodeCopyButton) barcodeCopyButton.focus();
            return true;
          };
          const readBarcodeWithNativeDetector = async (bitmap) => {
            if (typeof window.BarcodeDetector !== "function") return "";
            try {
              const supported = typeof window.BarcodeDetector.getSupportedFormats === "function"
                ? await window.BarcodeDetector.getSupportedFormats() : [];
              const formats = ["itf", "code_128", "ean_13", "code_39"].filter((f) => !supported.length || supported.includes(f));
              if (!formats.length) return "";
              const detector = new window.BarcodeDetector({ formats });
              const results = await detector.detect(bitmap);
              for (const result of results || []) {
                const digits = Core.cleanBarcode(result && result.rawValue);
                if (Core.validateBarcode(digits).ok) return digits;
              }
            } catch (error) { /* cai para o leitor do núcleo */ }
            return "";
          };
          const readBarcodeWithCoreScanner = (bitmap) => {
            const scales = [1, 0.5, 2];
            for (const scale of scales) {
              const width = Math.round(bitmap.width * scale);
              const height = Math.round(bitmap.height * scale);
              if (width < 80 || height < 20 || width * height > 16000000) continue;
              const canvas = document.createElement("canvas");
              canvas.width = width;
              canvas.height = height;
              const context = canvas.getContext("2d", { willReadFrequently: true });
              if (!context) return "";
              context.drawImage(bitmap, 0, 0, width, height);
              const data = context.getImageData(0, 0, width, height).data;
              const gray = new Uint8ClampedArray(width * height);
              for (let i = 0; i < width * height; i += 1) {
                gray[i] = Math.round(data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114);
              }
              const found = Core.scanBarcodeImage(gray, width, height);
              if (found) return found;
            }
            return "";
          };
          const readBarcodeImageFile = async (file) => {
            if (!file) return;
            if (/\.pdf$/i.test(file.name || "") || file.type === "application/pdf") {
              setBarcodeStatus("PDF ainda não é lido aqui: tire uma foto ou print do boleto (ou só do código de barras) e envie a imagem. O colar manual continua funcionando.", "error");
              return;
            }
            if (file.type && !file.type.startsWith("image/")) {
              setBarcodeStatus("Esse arquivo não é uma imagem. Envie a foto/print do código de barras ou do boleto.", "error");
              return;
            }
            setBarcodeStatus("Lendo a imagem…");
            let bitmap = null;
            try {
              bitmap = await createImageBitmap(file);
              const native = await readBarcodeWithNativeDetector(bitmap);
              if (applyBarcodeImageResult(native)) return;
              const scanned = readBarcodeWithCoreScanner(bitmap);
              if (applyBarcodeImageResult(scanned)) return;
              setBarcodeStatus("Não consegui ler o código nessa imagem. Tente uma foto mais perto, reta e com boa luz — ou cole o código manualmente na caixa abaixo.", "error");
            } catch (error) {
              setBarcodeStatus("Não consegui abrir essa imagem. Tente outra foto/print do boleto ou cole o código manualmente.", "error");
            } finally {
              if (bitmap && bitmap.close) bitmap.close();
            }
          };
          const barcodeImageFromTransfer = (transfer) => {
            if (!transfer) return null;
            const files = transfer.files ? Array.from(transfer.files) : [];
            const file = files.find((f) => (f.type && f.type.startsWith("image/")) || /\.pdf$/i.test(f.name || ""));
            if (file) return file;
            const items = transfer.items ? Array.from(transfer.items) : [];
            const item = items.find((i) => i.type && i.type.startsWith("image/"));
            return item && item.getAsFile ? item.getAsFile() : null;
          };
          if (barcodeDropZone && barcodeFileInput) {
            barcodeDropZone.addEventListener("click", () => barcodeFileInput.click());
            barcodeDropZone.addEventListener("keydown", (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                barcodeFileInput.click();
              }
            });
            barcodeFileInput.addEventListener("change", () => {
              const file = barcodeFileInput.files && barcodeFileInput.files[0];
              barcodeFileInput.value = "";
              readBarcodeImageFile(file);
            });
            ["dragenter", "dragover"].forEach((name) => barcodeDropZone.addEventListener(name, (event) => {
              event.preventDefault();
              barcodeDropZone.classList.add("dragging");
            }));
            ["dragleave", "drop"].forEach((name) => barcodeDropZone.addEventListener(name, (event) => {
              event.preventDefault();
              barcodeDropZone.classList.remove("dragging");
            }));
            barcodeDropZone.addEventListener("drop", (event) => {
              const file = barcodeImageFromTransfer(event.dataTransfer);
              if (file) readBarcodeImageFile(file);
            });
          }
          if (barcodeDialog) {
            barcodeDialog.addEventListener("paste", (event) => {
              const file = barcodeImageFromTransfer(event.clipboardData);
              if (!file) return;
              event.preventDefault();
              readBarcodeImageFile(file);
            });
            barcodeDialog.addEventListener("dragover", (event) => event.preventDefault());
            barcodeDialog.addEventListener("drop", (event) => {
              const file = barcodeImageFromTransfer(event.dataTransfer);
              if (!file) return;
              event.preventDefault();
              readBarcodeImageFile(file);
            });
          }
          barcodeInput.addEventListener("paste", (event) => {
            const clipboardData = event.clipboardData || window.clipboardData;
            const text = clipboardData ? (clipboardData.getData("text/plain") || clipboardData.getData("text")) : "";
            if (!text) return;
            event.preventDefault();
            event.stopPropagation();
            insertBarcodeText(text);
          });
          barcodeInput.addEventListener("drop", (event) => {
            const text = event.dataTransfer ? (event.dataTransfer.getData("text/plain") || event.dataTransfer.getData("text")) : "";
            if (!text) return;
            event.preventDefault();
            event.stopPropagation();
            insertBarcodeText(text, true);
          });
          barcodeInput.addEventListener("input", updateBarcode);
          barcodeInput.addEventListener("change", updateBarcode);
          if (barcodePasteButton) barcodePasteButton.addEventListener("click", async () => {
            try {
              if (!navigator.clipboard || !navigator.clipboard.readText) throw new Error("sem leitura da área de transferência");
              const text = await navigator.clipboard.readText();
              if (!text) {
                notify("Nada para colar: copie o código primeiro.");
                barcodeInput.focus();
                return;
              }
              insertBarcodeText(text, true);
              barcodeInput.focus();
            } catch (error) {
              barcodeInput.focus();
              barcodeInput.select();
              notify("Cole o código na caixa com Ctrl+V: os espaços e pontos saem automaticamente.");
            }
          });
          barcodeInput.addEventListener("keydown", (event) => {
            if (event.key === "Enter" && barcodeCopyButton && !barcodeCopyButton.disabled) {
              event.preventDefault();
              barcodeCopyButton.click();
            }
          });
          if (barcodeClearButton) barcodeClearButton.addEventListener("click", () => {
            barcodeInput.value = "";
            setBarcodeStatus("");
            updateBarcode();
            barcodeInput.focus();
          });
          if (barcodeCopyButton) barcodeCopyButton.addEventListener("click", async () => {
            const cleaned = barcodeOutput.value;
            if (!cleaned) return;
            try {
              if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error("A cópia automática não está disponível neste navegador.");
              await navigator.clipboard.writeText(cleaned);
            } catch (error) {
              barcodeOutput.focus();
              barcodeOutput.select();
              showError(error);
              return;
            }
            const original = barcodeCopyButton.textContent;
            barcodeCopyButton.textContent = "Copiado ✓";
            notify("Código de barras copiado sem espaços.");
            /* Copiou, recolhe a janela (o aviso fica visível acima
               dos botões fixos). */
            setTimeout(() => {
              barcodeCopyButton.textContent = original;
              if (barcodeDialog && barcodeDialog.open) barcodeDialog.close();
            }, 450);
          });
          updateBarcode();
        }

        /* Remessa | Retorno: o banco é detectado automaticamente pelo
           código no header do arquivo (caminho principal); o botão
           Banco dentro da janela, montado do registro do núcleo, permite
           escolher manualmente como alternativa/confirmação. Hoje só
           Bradesco (CNAB 240) tem leitura mapeada; banco detectado
           sem layout mapeado avisa sem fingir leitura, e banco novo
           entra no registro quando o layout dele for mapeado. Selecionar ou arrastar lê
           e organiza lançamento a lançamento, com ícones/cores por
           situação, para conferir erro de processamento. É só leitura
           de conferência: nada grava em lançamento/histórico/backup.
           Arquivo de remessa (código 1) avisa que ainda não há
           ocorrência do banco; retorno (código 2) mostra sucesso e
           erro/rejeição com o motivo de cada ocorrência. */
        const returnFileDialog = $("returnFileDialog");
        const returnDropZone = $("returnDropZone");
        const returnFileInput = $("returnFileInput");
        const returnFileStatus = $("returnFileStatus");
        const returnFileResults = $("returnFileResults");
        const returnFileClearButton = $("returnFileClearButton");
        const returnBankMenuButton = $("returnBankMenuButton");
        const returnBankMenu = $("returnBankMenu");
        const returnBankMenuValue = $("returnBankMenuValue");
        const returnViewMenuButton = $("returnViewMenuButton");
        const returnViewMenu = $("returnViewMenu");
        const returnViewMenuValue = $("returnViewMenuValue");
        const returnDueMenuButton = $("returnDueMenuButton");
        const returnDueMenu = $("returnDueMenu");
        const returnDueMenuValue = $("returnDueMenuValue");
        const returnFilterMenuButton = $("returnFilterMenuButton");
        const returnFilterMenu = $("returnFilterMenu");
        const returnFilterMenuValue = $("returnFilterMenuValue");
        const returnFilterOptions = $("returnFilterOptions");
        const returnFilterNameInput = $("returnFilterNameInput");
        const returnFilterValueInput = $("returnFilterValueInput");
        const returnFilterClearSearch = $("returnFilterClearSearch");
        const returnDropZoneHint = $("returnDropZoneHint");
        const returnTabButtons = [...document.querySelectorAll("[data-return-tab]")];
        const returnTabCounts = {
          "remessa-retorno": $("returnTabRemessaRetornoCount"),
          dda: $("returnTabDdaCount")
        };
        /* ⓘ balão independente (pedido dele, 23/12/2026): passar
           o mouse sobre o ⓘ mostra o balão por cima do conteúdo,
           sem empurrar o layout; sair o mouse, desaparece. Toque/
           clique fixa aberto e tocar de novo fecha (celular).
           Balão inteiro visível: acima quando não couber abaixo,
           preso às bordas da tela. Vale para todos os ⓘ, inclusive
           remessa/retorno e senhas (delegação no documento). */
        const infoBalloon = { button: null, popover: null, pinned: false, openedAt: 0 };
        const positionInfoBalloon = () => {
          const { button, popover } = infoBalloon;
          if (!button || !popover || popover.classList.contains("hidden")) return;
          const rect = button.getBoundingClientRect();
          const width = popover.offsetWidth;
          const height = popover.offsetHeight;
          const margin = 8;
          let left = rect.left + rect.width / 2 - width / 2;
          left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
          let top = rect.bottom + margin;
          if (top + height > window.innerHeight - margin &&
              rect.top - height - margin >= margin) {
            top = rect.top - height - margin;
          }
          top = Math.max(margin, Math.min(top, window.innerHeight - height - margin));
          popover.style.left = `${left}px`;
          popover.style.top = `${top}px`;
        };
        const closeInfoBalloon = () => {
          if (infoBalloon.popover) infoBalloon.popover.classList.add("hidden");
          if (infoBalloon.button) infoBalloon.button.setAttribute("aria-expanded", "false");
          infoBalloon.button = null;
          infoBalloon.popover = null;
          infoBalloon.pinned = false;
        };
        const openInfoBalloon = (button, pinned) => {
          const popover = document.getElementById(button.getAttribute("aria-controls") || "");
          if (!popover) return;
          if (infoBalloon.button !== button) closeInfoBalloon();
          infoBalloon.button = button;
          infoBalloon.popover = popover;
          infoBalloon.pinned = pinned;
          if (popover.classList.contains("hidden")) infoBalloon.openedAt = Date.now();
          popover.classList.remove("hidden");
          button.setAttribute("aria-expanded", "true");
          positionInfoBalloon();
        };
        document.addEventListener("mouseover", (event) => {
          const button = event.target.closest("[data-info-help-button]");
          if (button) {
            if (infoBalloon.button !== button || infoBalloon.popover.classList.contains("hidden")) {
              openInfoBalloon(button, infoBalloon.pinned && infoBalloon.button === button);
            }
            return;
          }
          if (infoBalloon.popover && !infoBalloon.pinned &&
              !infoBalloon.popover.contains(event.target)) {
            closeInfoBalloon();
          }
        });
        document.addEventListener("mouseout", (event) => {
          if (!infoBalloon.button || infoBalloon.pinned) return;
          const leaving = event.target.closest("[data-info-help-button]");
          const to = event.relatedTarget;
          if (leaving === infoBalloon.button &&
              !(to && infoBalloon.popover && infoBalloon.popover.contains(to))) {
            closeInfoBalloon();
          } else if (infoBalloon.popover && infoBalloon.popover.contains(event.target) &&
              !(to && (infoBalloon.popover.contains(to) || to === infoBalloon.button))) {
            closeInfoBalloon();
          }
        });
        document.addEventListener("focusin", (event) => {
          const button = event.target.closest && event.target.closest("[data-info-help-button]");
          if (button) openInfoBalloon(button, infoBalloon.pinned && infoBalloon.button === button);
        });
        document.addEventListener("focusout", (event) => {
          if (infoBalloon.button && !infoBalloon.pinned &&
              event.target === infoBalloon.button) closeInfoBalloon();
        });
        document.addEventListener("click", (event) => {
          const button = event.target.closest("[data-info-help-button]");
          if (button) {
            /* No toque, mouseover/foco abrem junto com o clique:
               esse primeiro toque só fixa aberto; o seguinte fecha. */
            if (infoBalloon.button === button && !infoBalloon.pinned &&
                Date.now() - infoBalloon.openedAt < 600) {
              infoBalloon.pinned = true;
              return;
            }
            if (infoBalloon.button === button && infoBalloon.pinned) closeInfoBalloon();
            else openInfoBalloon(button, true);
            return;
          }
          if (infoBalloon.popover && !infoBalloon.popover.contains(event.target)) {
            closeInfoBalloon();
          }
        });
        document.addEventListener("keydown", (event) => {
          if (event.key === "Escape" && infoBalloon.popover) closeInfoBalloon();
        });
        window.addEventListener("resize", positionInfoBalloon);
        window.addEventListener("scroll", positionInfoBalloon, true);
        /* Botões em linha (Banco, Visualização, Vencimento e Filtro):
           clicar abre as opções, clicar fora/Esc fecha, setas do
           teclado navegam e Enter/Espaço escolhe (botão nativo). */
        const returnMenus = [
          [returnBankMenuButton, returnBankMenu],
          [returnViewMenuButton, returnViewMenu],
          [returnDueMenuButton, returnDueMenu],
          [returnFilterMenuButton, returnFilterMenu]
        ].filter(([button, menu]) => button && menu);
        const closeReturnMenus = (exceptMenu = null) => {
          returnMenus.forEach(([button, menu]) => {
            if (menu === exceptMenu) return;
            menu.classList.add("hidden");
            button.setAttribute("aria-expanded", "false");
          });
        };
        const returnMenuOptions = (menu) =>
          [...menu.querySelectorAll(".return-menu-option:not(:disabled)")];
        returnMenus.forEach(([button, menu]) => {
          button.addEventListener("click", () => {
            const willOpen = menu.classList.contains("hidden");
            closeReturnMenus();
            if (willOpen) {
              menu.classList.remove("hidden");
              button.setAttribute("aria-expanded", "true");
            }
          });
          button.addEventListener("keydown", (event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            closeReturnMenus(menu);
            menu.classList.remove("hidden");
            button.setAttribute("aria-expanded", "true");
            const options = returnMenuOptions(menu);
            const checked = options.find((option) =>
              option.getAttribute("aria-checked") === "true");
            const target = event.key === "ArrowUp"
              ? options[options.length - 1] : (checked || options[0]);
            if (target) target.focus();
          });
          menu.addEventListener("keydown", (event) => {
            /* Nos campos de pesquisa do Filtro, as teclas são do
               texto (setas/Home/End); só Esc fecha o menu. */
            if (event.target.closest("input") && event.key !== "Escape") return;
            const options = returnMenuOptions(menu);
            const index = options.indexOf(document.activeElement);
            let target = null;
            if (event.key === "ArrowDown") target = options[(index + 1) % options.length];
            else if (event.key === "ArrowUp") target = options[(index - 1 + options.length) % options.length];
            else if (event.key === "Home") target = options[0];
            else if (event.key === "End") target = options[options.length - 1];
            else if (event.key === "Escape" || event.key === "Tab") {
              closeReturnMenus();
              if (event.key === "Escape") { event.preventDefault(); button.focus(); }
              return;
            } else return;
            event.preventDefault();
            if (target) target.focus();
          });
        });
        document.addEventListener("click", (event) => {
          if (!event.target.closest(".return-menu")) closeReturnMenus();
        });
        /* Marca a opção escolhida (✓ + aria-checked) num menu. */
        const markReturnMenuChoice = (menu, chosenOption) => {
          if (!menu) return;
          menu.querySelectorAll(".return-menu-option").forEach((option) => {
            const chosen = option === chosenOption;
            option.setAttribute("aria-checked", String(chosen));
            const base = option.dataset.returnOptionLabel || option.textContent.replace(/^✓\s*/, "");
            option.dataset.returnOptionLabel = base;
            option.textContent = chosen ? `✓ ${base}` : base;
          });
        };
        bindQuickDialogClose(returnFileDialog, $("closeReturnFileButton"));
        if ($("closeReturnFileButton")) $("closeReturnFileButton").addEventListener("click", () => {
          closeReturnMenus();
          if (returnHelpPopover) returnHelpPopover.classList.add("hidden");
          if (returnHelpButton) returnHelpButton.setAttribute("aria-expanded", "false");
        });
        if ($("openReturnFileButton")) $("openReturnFileButton").addEventListener("click", () => {
          openQuickDialog(returnFileDialog);
          if (returnDropZone) returnDropZone.focus();
        });
        if (returnDropZone && returnFileInput && returnFileStatus) {
          /* Botão Banco montado do registro do núcleo: cadastrar um
             banco mapeado lá faz ele aparecer aqui sozinho. A opção
             desativada deixa claro que banco sem layout mapeado
             ainda não lê arquivo — sem prometer leitura. */
          const returnBanks = Core.listRemessaRetornoBanks();
          /* "auto" = automático (detectar pelo arquivo, padrão);
             id do banco = escolha manual no botão. */
          let selectedReturnBankId = "auto";
          if (returnBankMenu && returnBanks.length) {
            returnBankMenu.innerHTML =
              `<button class="return-menu-option" type="button" role="menuitemradio" aria-checked="true" data-return-bank="auto">✓ Automático — detectar pelo arquivo</button>` +
              returnBanks.map((bank) =>
                `<button class="return-menu-option" type="button" role="menuitemradio" aria-checked="false" data-return-bank="${escapeHTML(bank.id)}"${bank.mapped ? "" : " disabled"}>${escapeHTML(bank.label)}${bank.mapped ? "" : " — layout ainda não mapeado"}</button>`
              ).join("") +
              `<button class="return-menu-option" type="button" role="menuitemradio" aria-checked="false" disabled>Outros bancos — em breve, quando o layout for mapeado</button>`;
          }
          const selectedReturnBank = () =>
            returnBanks.find((bank) => bank.id === selectedReturnBankId) || null;
          const refreshReturnBankControl = () => {
            const bank = selectedReturnBank();
            if (returnBankMenuValue) returnBankMenuValue.textContent =
              bank ? `${bank.name} (${bank.code})` : "Automático";
            if (returnBankMenu) markReturnMenuChoice(returnBankMenu,
              returnBankMenu.querySelector(`[data-return-bank="${selectedReturnBankId}"]`));
            if (returnDropZoneHint) returnDropZoneHint.textContent = bank
              ? `${bank.name} (${bank.layout}): remessa, retorno ou títulos DDA · leitura de conferência; baixa só com a sua confirmação.`
              : "Remessa, retorno ou títulos DDA · leitura de conferência; baixa só com a sua confirmação.";
          };
          refreshReturnBankControl();
          const formatReturnFileSize = (bytes) => {
            if (!Number.isFinite(bytes) || bytes < 0) return "";
            if (bytes < 1024) return `${bytes} B`;
            if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(".", ",")} KB`;
            return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
          };
          /* Verde só para pago (00/03). Inclusão/alteração/exclusão aceita
             (BD/BE/BF) fica amarelo, sem ícone de pago, porque ainda
             não foi pago; erro vermelho, DDA azul e remessa âmbar. */
          const returnStatusVisual = {
            pago: { icon: "✅", badge: "is-pago" },
            agendado: { icon: "🟡", badge: "is-agendado" },
            erro: { icon: "⛔", badge: "is-erro" },
            remessa: { icon: "📤", badge: "" },
            dda: { icon: "📬", badge: "is-info" },
            "sem-ocorrencia": { icon: "⚠️", badge: "" }
          };
          const returnVisualStatusFor = (item) => item.visualStatus ||
            (item.status === "sucesso"
              ? item.occurrences?.some((occ) => occ.paid || occ.code === "00" || occ.code === "03")
                ? "pago" : "agendado"
              : item.status);
          const returnOccurrenceIconFor = (occ) =>
            occ.tone === "pago" || occ.paid || occ.code === "00" || occ.code === "03" ? "✅"
            : occ.tone === "agendado" || occ.scheduled ||
                ["BD", "BE", "BF"].includes(occ.code) ? "🟡" : "⛔";
          const returnOccurrenceToneFor = (occ) =>
            occ.tone || (returnOccurrenceIconFor(occ) === "✅" ? "pago"
              : returnOccurrenceIconFor(occ) === "🟡" ? "agendado" : "erro");
          let lastReturnEntries = [];
          /* Abas separadas: Remessa/Retorno numa aba e DDA em outra,
             sem misturar. Cada aba tem seu estado próprio de
             visualização (Lista analítica padrão ou Cards sintética),
             ordenação por vencimento e filtro (vencimentos em seleção
             múltipla + pesquisa por nome/valor). */
          let activeReturnTab = "remessa-retorno";
          const createReturnTabState = () => ({
            viewMode: "list", dueSort: "asc", dueFilters: new Set(),
            nameSearch: "", valueSearch: ""
          });
          const returnTabStates = {
            "remessa-retorno": createReturnTabState(),
            dda: createReturnTabState()
          };
          const returnTabState = () => returnTabStates[activeReturnTab];
          const returnTabForItem = (item) =>
            item.isDDA ? "dda" : "remessa-retorno";
          const returnTabItemCounts = () => {
            const counts = { "remessa-retorno": 0, dda: 0 };
            lastReturnEntries.forEach((entry) => {
              if (!entry.reading.ok) return;
              entry.reading.items.forEach((item) => {
                counts[returnTabForItem(item)] += 1;
              });
            });
            return counts;
          };
          const refreshReturnTabs = () => {
            const counts = returnTabItemCounts();
            returnTabButtons.forEach((button) => {
              const tab = button.dataset.returnTab;
              const active = tab === activeReturnTab;
              button.classList.toggle("is-active", active);
              button.setAttribute("aria-selected", String(active));
              button.tabIndex = active ? 0 : -1;
              if (returnTabCounts[tab])
                returnTabCounts[tab].textContent = String(counts[tab] || 0);
              if (active && returnFileResults)
                returnFileResults.setAttribute("aria-labelledby", button.id);
            });
          };
          const normalizeReturnSearch = (text) => String(text || "")
            .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
            .toLowerCase().trim();
          const clearReturnSearch = (state = returnTabState()) => {
            state.nameSearch = "";
            state.valueSearch = "";
            if (state === returnTabState()) {
              if (returnFilterNameInput) returnFilterNameInput.value = "";
              if (returnFilterValueInput) returnFilterValueInput.value = "";
            }
          };
          const resetReturnTabStates = () => {
            returnTabStates["remessa-retorno"] = createReturnTabState();
            returnTabStates.dda = createReturnTabState();
            activeReturnTab = "remessa-retorno";
            if (returnFilterNameInput) returnFilterNameInput.value = "";
            if (returnFilterValueInput) returnFilterValueInput.value = "";
          };
          /* Ordem e largura das colunas da Lista analítica:
             preferência local via adaptador de armazenamento, fora
             do backup de lançamentos. Arrastar o título (ou
             Alt+←→) reordena; arrastar a bordinha direita do
             título redimensiona. Sem sinais visíveis no título. */
          const RETURN_LIST_COLUMNS = [
            ["bank", "Banco"], ["file", "Arquivo"], ["kind", "Tipo"],
            ["due", "Vencimento"], ["payment", "Pagamento"],
            ["name", "Nome"], ["amount", "Valor"],
            ["process", "Processo"], ["situation", "Situação"],
            ["observation", "Observação"], ["action", "Ação"]
          ];
          const RETURN_LIST_DEFAULT_WIDTHS = {
            bank: 140, file: 118, kind: 140, due: 130, payment: 146,
            name: 190, amount: 108, process: 142, situation: 205,
            observation: 215, action: 160
          };
          const RETURN_LIST_MIN_WIDTH = 64;
          const RETURN_LIST_MAX_WIDTH = 520;
          const clampReturnListWidth = (value, fallback) => {
            const width = Math.round(Number(value));
            return Number.isFinite(width)
              ? Math.max(RETURN_LIST_MIN_WIDTH,
                  Math.min(RETURN_LIST_MAX_WIDTH, width))
              : fallback;
          };
          const RETURN_LIST_COLUMNS_KEY = "levfin_return_list_columns_v1";
          const RETURN_LIST_WIDTHS_KEY = "levfin_return_list_column_widths_v1";
          const loadReturnListColumnOrder = () => {
            const fallback = RETURN_LIST_COLUMNS.map(([key]) => key);
            try {
              const saved = getSetting(RETURN_LIST_COLUMNS_KEY);
              if (Array.isArray(saved) && saved.length &&
                  saved.every((key) => fallback.includes(key)) &&
                  new Set(saved).size === saved.length) {
                /* Ordem guardada antes de uma coluna nova existir
                   (ex.: Pagamento): mantém a ordem dele e encaixa a
                   coluna nova logo depois da vizinha padrão. */
                const order = [...saved];
                fallback.forEach((key, index) => {
                  if (order.includes(key)) return;
                  const previous = fallback[index - 1];
                  const at = previous ? order.indexOf(previous) : -1;
                  if (at >= 0) order.splice(at + 1, 0, key);
                  else order.push(key);
                });
                return order;
              }
            } catch (_) { /* preferência ilegível: volta à ordem padrão */ }
            return fallback;
          };
          let returnListColumnOrder = loadReturnListColumnOrder();
          const saveReturnListColumnOrder = () => {
            try { setSetting(RETURN_LIST_COLUMNS_KEY, [...returnListColumnOrder]); }
            catch (_) { /* sem armazenamento: vale só nesta abertura */ }
          };
          const loadReturnListColumnWidths = () => {
            const widths = { ...RETURN_LIST_DEFAULT_WIDTHS };
            try {
              const saved = getSetting(RETURN_LIST_WIDTHS_KEY);
              if (saved && typeof saved === "object" && !Array.isArray(saved)) {
                Object.keys(widths).forEach((key) => {
                  widths[key] = clampReturnListWidth(saved[key], widths[key]);
                });
              }
            } catch (_) { /* preferência ilegível: volta ao padrão */ }
            return widths;
          };
          let returnListColumnWidths = loadReturnListColumnWidths();
          const saveReturnListColumnWidths = () => {
            try { setSetting(RETURN_LIST_WIDTHS_KEY, { ...returnListColumnWidths }); }
            catch (_) { /* sem armazenamento: vale só nesta abertura */ }
          };
          const clearReturnReading = () => {
            lastReturnEntries = [];
            resetReturnTabStates();
            refreshReturnTabControls();
            returnFileStatus.textContent = "Nenhum arquivo selecionado.";
            if (returnFileResults) {
              returnFileResults.innerHTML = "";
              returnFileResults.classList.add("hidden");
            }
            if (returnFileClearButton) returnFileClearButton.classList.add("hidden");
          };
          if (returnBankMenu) returnBankMenu.addEventListener("click", (event) => {
            const option = event.target.closest("[data-return-bank]");
            if (!option || option.disabled) return;
            selectedReturnBankId = option.dataset.returnBank || "auto";
            closeReturnMenus();
            if (returnBankMenuButton) returnBankMenuButton.focus();
            /* Trocar o banco limpa a leitura anterior: resultado de um
               banco nunca fica exibido como se fosse de outro. */
            returnFileInput.value = "";
            clearReturnReading();
            refreshReturnBankControl();
            const bank = selectedReturnBank();
            returnFileStatus.textContent = bank
              ? `Banco selecionado manualmente: ${bank.name} (${bank.code}). Nenhum arquivo selecionado.`
              : "Detecção automática do banco pelo arquivo. Nenhum arquivo selecionado.";
          });
          /* Vários arquivos de uma vez: cada lançamento identifica
             o arquivo de origem na coluna Arquivo (e no card), sem
             blocos por arquivo; DDA fica em aba separada. */
          const computeReturnMatches = () => {
            /* Correspondência com as parcelas considerando TODOS os
               arquivos juntos: cada parcela casa uma vez só, mesmo se
               o mesmo lançamento aparecer em dois arquivos. */
            const matchCompanies = (state.draft.companies || []).map((company) => ({
              name: company.name,
              payments: (company.payments || []).map((payment) => ({
                ...payment, statusKind: statusCountAs(payment.status)
              }))
            }));
            const flatItems = [];
            const flatKeys = [];
            lastReturnEntries.forEach((entry, fileIndex) => {
              if (!entry.reading.ok) return;
              entry.reading.items.forEach((item, itemIndex) => {
                flatItems.push(item);
                flatKeys.push(`${fileIndex}:${itemIndex}`);
              });
            });
            const flatMatches = Core.matchReturnItemsToPayments(flatItems, matchCompanies);
            const matchesByKey = {};
            flatKeys.forEach((key, flatIndex) => {
              if (!flatMatches[flatIndex]) return;
              const match = flatMatches[flatIndex];
              /* Já Autorizada/Paga mas ainda no método Pendente: ainda
                 dá para sincronizar e selecionar Remessa + data, sem
                 duplicar a situação. */
              if ((match.state === "already-authorized" || match.state === "already-paid")) {
                const payment = matchCompanies[match.companyIndex]?.payments[match.paymentIndex];
                if (payment && isPendingMethod(paymentRemittanceType(payment))) {
                  match.state = "matched";
                }
              }
              matchesByKey[key] = match;
            });
            return { matchCompanies, matchesByKey };
          };
          /* Por aba: Remessa/Retorno numa aba e DDA em outra, cada
             uma com sua lista (abertura padrão) ou cards, totais e
             filtro. Dentro da aba, os arquivos ficam juntos,
             separados por vencimento e identificados na coluna
             Arquivo (ou no card), sem blocos por arquivo. */
          /* Barra de rolagem horizontal sempre à vista: a barra
             nativa da lista fica no fim dela (lista longa = barra
             abaixo da área visível, coluna Ação inalcançável).
             A barra espelhada fica presa (sticky) ao rodapé da
             janela enquanto a lista está na tela e rola junto com
             ela nos dois sentidos; some quando as colunas cabem. */
          const syncReturnListScrollbar = () => {
            if (!returnFileResults) return;
            const wrap = returnFileResults.querySelector(".return-list-wrap");
            const bar = returnFileResults.querySelector(".return-list-scrollbar");
            if (!wrap || !bar) return;
            const update = () => {
              bar.classList.toggle("hidden",
                wrap.scrollWidth <= wrap.clientWidth + 1);
              if (Math.abs(bar.scrollLeft - wrap.scrollLeft) > 1)
                bar.scrollLeft = wrap.scrollLeft;
            };
            let syncing = false;
            const mirror = (from, to) => {
              if (syncing) return;
              syncing = true;
              to.scrollLeft = from.scrollLeft;
              syncing = false;
            };
            wrap.addEventListener("scroll", () => mirror(wrap, bar),
              { passive: true });
            bar.addEventListener("scroll", () => mirror(bar, wrap),
              { passive: true });
            update();
            if (typeof requestAnimationFrame === "function")
              requestAnimationFrame(update);
          };
          const renderReturnReadings = () => {
            if (!returnFileResults) return;
            const tabState = returnTabState();
            refreshReturnTabs();
            refreshReturnDueFilterOptions();
            const { matchCompanies, matchesByKey } = computeReturnMatches();
            /* Correspondência com o levantamento, separada em
               observação (ex.: Lançado em "EMPRESA") e ação (botão de
               sincronizar): nos cards os dois vão juntos; na Lista
               analítica cada um tem sua coluna. */
            const syncInfoFor = ({ item, fileIndex, itemIndex }) => {
              const match = matchesByKey[`${fileIndex}:${itemIndex}`];
              if (!item.syncAction || !match) return { observation: "", action: "" };
              const companyName = matchCompanies[match.companyIndex]?.name || "";
              const launchedIn = companyName ? `Lançado em "${escapeHTML(companyName)}"` : "";
              if (match.state === "matched") {
                const label = item.syncAction === "remessa"
                  ? "🔄 Sincronizar Remessa no relatório"
                  : item.syncAction === "baixa"
                    ? "🔄 Validar e colocar Pago" : "🔄 Sincronizar como Autorizado";
                const effect = item.syncAction === "remessa"
                  ? "sai do Pendente, método <strong>Remessa</strong>, data da remessa = vencimento (situação não muda)"
                  : `método <strong>Remessa</strong>, data da remessa = vencimento, situação <strong>${item.syncAction === "baixa" ? "Pago" : "Autorizado"}</strong>`;
                return {
                  observation: `${launchedIn || "🔎 Parcela encontrada no levantamento"}<br><span class="return-list-sub">Ao confirmar: ${effect}.</span>`,
                  cardText: `🔎 Parcela encontrada no levantamento${companyName ? ` (${escapeHTML(companyName)})` : ""}. Ao confirmar: ${effect}.`,
                  action: `<button class="button small primary" type="button" data-return-sync="${fileIndex}:${itemIndex}">${label}</button>`
                };
              }
              if (match.state === "already-remessa") return {
                observation: `${launchedIn ? `${launchedIn}<br>` : ""}✅ Já está com Remessa selecionada (data = vencimento) — sem duplicar.`,
                cardText: "✅ Parcela já está com Remessa selecionada (data = vencimento) — sem duplicar.",
                action: "" };
              if (match.state === "already-paid") return {
                observation: `${launchedIn ? `${launchedIn}<br>` : ""}✅ Já baixada (Pago) — sem duplicar.`,
                cardText: "✅ Parcela encontrada e já baixada (Pago) — sem duplicar.",
                action: "" };
              if (match.state === "already-authorized") return {
                observation: `${launchedIn ? `${launchedIn}<br>` : ""}✅ Já está Autorizada.`,
                cardText: "✅ Parcela encontrada e já está Autorizada.",
                action: "" };
              if (match.state === "ambiguous") return {
                observation: "⚠️ Mais de uma parcela parecida no levantamento — sem sincronizar, confira manualmente.",
                cardText: "⚠️ Mais de uma parcela parecida no levantamento — sem sincronizar, confira manualmente.",
                action: "" };
              return {
                observation: "🔎 Parcela não encontrada no levantamento — só conferência.",
                cardText: "🔎 Parcela não encontrada no levantamento — só conferência.",
                action: "" };
            };
            const syncHtmlFor = (row) => {
              const info = syncInfoFor(row);
              if (!info.cardText && !info.action) return "";
              return `<div class="return-sync"><span>${info.cardText || info.observation}</span>${info.action}</div>`;
            };
            /* Achata os arquivos mantendo a origem (arquivo/índices)
               em cada linha, mas separa por aba: Remessa/Retorno
               numa aba e DDA em outra, sem misturar. */
            const allRows = [];
            lastReturnEntries.forEach((entry, fileIndex) => {
              if (!entry.reading.ok) return;
              entry.reading.items.forEach((item, itemIndex) =>
                allRows.push({ entry, fileIndex, item, itemIndex }));
            });
            const tabRows = allRows.filter(({ item }) =>
              returnTabForItem(item) === activeReturnTab);
            /* Filtro da aba ativa antes de agrupar: um ou mais
               vencimentos + pesquisa por nome e por valor,
               combinados. Ordenação por vencimento menor→maior
               (padrão) ou maior→menor, sem vencimento sempre por
               último, erro primeiro dentro do mesmo vencimento. */
            const direction = tabState.dueSort === "desc" ? -1 : 1;
            const nameQuery = normalizeReturnSearch(tabState.nameSearch);
            const valueDigits = tabState.valueSearch.replace(/\D/g, "");
            const rows = tabRows
              .filter(({ item }) =>
                (!tabState.dueFilters.size ||
                  tabState.dueFilters.has(item.dueDate || "")) &&
                (!nameQuery ||
                  normalizeReturnSearch(item.name).includes(nameQuery)) &&
                (!valueDigits ||
                  String(item.amountCents).includes(valueDigits)))
              .sort((a, b) => {
                const dueA = a.item.dueDate || "", dueB = b.item.dueDate || "";
                if (!dueA || !dueB) return !dueA && !dueB ? 0 : !dueA ? 1 : -1;
                if (dueA !== dueB) return direction * dueA.localeCompare(dueB);
                const erro = (a.item.status === "erro" ? 0 : 1) -
                  (b.item.status === "erro" ? 0 : 1);
                return erro || a.fileIndex - b.fileIndex ||
                  a.itemIndex - b.itemIndex;
              });
            const dueGroups = (() => {
              const groups = [];
              rows.forEach((row) => {
                const dueDate = row.item.dueDate || "";
                const last = groups[groups.length - 1];
                if (last && last.dueDate === dueDate) last.entries.push(row);
                else groups.push({ dueDate, entries: [row] });
              });
              return groups.map((group) => ({
                ...group,
                totalCents: group.entries.reduce(
                  (sum, row) => sum + row.item.amountCents, 0),
                errorCount: group.entries.filter(
                  (row) => row.item.status === "erro").length
              }));
            })();
            const dueGroupLabel = (group) => group.dueDate
              ? `📅 Vencimento ${Core.dateBR(group.dueDate)}` : "📅 Sem vencimento";
            const dueGroupSummary = (group) =>
              `${group.entries.length} lançamento(s) · ${formatCentsBR(group.totalCents)}${group.errorCount ? ` · ⛔ ${group.errorCount} com erro` : ""}`;
            /* Resumo compacto só da aba ativa: arquivos com
               lançamentos nesta aba, exibidos/total da aba e totais
               por processo sem misturar DDA com remessa/retorno. */
            const overall = tabRows.reduce((acc, { item }) => {
              acc.count += 1;
              acc.totalCents += item.amountCents;
              if (item.status === "sucesso") {
                acc.successCount += 1;
                acc.successCents += item.amountCents;
                if (returnVisualStatusFor(item) === "pago") {
                  acc.paidCount += 1;
                  acc.paidCents += item.amountCents;
                } else {
                  acc.scheduledCount += 1;
                  acc.scheduledCents += item.amountCents;
                }
              } else if (item.status === "erro") {
                acc.errorCount += 1;
                acc.errorCents += item.amountCents;
              } else if (item.status === "dda") {
                acc.ddaCount += 1;
                acc.ddaCents += item.amountCents;
              } else {
                acc.pendingCount += 1;
                acc.pendingCents += item.amountCents;
              }
              return acc;
            }, { count: 0, totalCents: 0,
              successCount: 0, successCents: 0, paidCount: 0, paidCents: 0,
              scheduledCount: 0, scheduledCents: 0, errorCount: 0,
              errorCents: 0, ddaCount: 0, ddaCents: 0,
              pendingCount: 0, pendingCents: 0 });
            const tabFileCount = new Set(tabRows.map((row) => row.fileIndex)).size;
            const visibleCents = rows.reduce(
              (sum, row) => sum + row.item.amountCents, 0);
            const summaryCard = (cls, icon, value, label) =>
              `<div class="return-summary-card ${cls}"><span class="return-summary-icon">${icon}</span><strong>${escapeHTML(value)}</strong><span>${escapeHTML(label)}</span></div>`;
            const summaryHtml = `<div class="return-summary">` + [
              summaryCard("is-info", "🗂️",
                `${tabFileCount} arquivo(s)`,
                activeReturnTab === "dda"
                  ? "com títulos DDA nesta aba"
                  : "com remessa/retorno nesta aba"),
              summaryCard("is-total", "🧾",
                `${rows.length} de ${overall.count} · ${formatCentsBR(visibleCents)}`,
                (tabState.dueFilters.size || tabState.nameSearch || tabState.valueSearch) ? "Lançamentos no filtro/pesquisa desta aba" : "Lançamentos nesta aba"),
              overall.paidCount ? summaryCard("is-pago", "✅",
                `${overall.paidCount} · ${formatCentsBR(overall.paidCents)}`,
                "Pagos — pagamento efetuado") : "",
              overall.scheduledCount ? summaryCard("is-agendado", "🟡",
                `${overall.scheduledCount} · ${formatCentsBR(overall.scheduledCents)}`,
                "Aceito/agendado — ainda não pago") : "",
              overall.errorCount ? summaryCard("is-erro", "⛔",
                `${overall.errorCount} · ${formatCentsBR(overall.errorCents)}`,
                "Com erro/rejeição") : "",
              overall.ddaCount ? summaryCard("is-dda", "📬",
                `${overall.ddaCount} · ${formatCentsBR(overall.ddaCents)}`,
                "Títulos DDA capturados") : "",
              overall.pendingCount ? summaryCard("is-pendente", "📤",
                `${overall.pendingCount} · ${formatCentsBR(overall.pendingCents)}`,
                "Aguardando retorno / sem ocorrência") : ""
            ].join("") + `</div>`;
            /* Arquivo não lido e avisos: linhas de alerta compactas
               identificando o arquivo, sem bloco separado. */
            const alerts = [];
            lastReturnEntries.forEach((entry) => {
              if (!entry.reading.ok) {
                if (activeReturnTab === "remessa-retorno")
                  alerts.push(`<div class="return-banner is-erro"><span class="return-banner-icon">⛔</span><div><strong>Não deu para ler ${escapeHTML(entry.fileName)}.</strong><br>${escapeHTML(entry.reading.error)}</div></div>`);
                return;
              }
              const hasDda = entry.reading.items.some((item) => item.isDDA);
              const hasMain = entry.reading.items.some((item) => !item.isDDA);
              const alertTab = hasDda && hasMain ? "ambas"
                : hasDda ? "dda" : "remessa-retorno";
              if (alertTab !== "ambas" && alertTab !== activeReturnTab) return;
              entry.reading.warnings
                .filter((warning) => !warning.startsWith("Este arquivo é a remessa"))
                .forEach((warning) => alerts.push(
                  `<div class="return-banner is-remessa"><span class="return-banner-icon">⚠️</span><div><strong>${escapeHTML(entry.fileName)}</strong><br>${escapeHTML(warning)}</div></div>`));
            });
            const bankLabelFor = (reading) => reading.bankName
              ? `🏦 ${escapeHTML(reading.bankName)} (${escapeHTML(reading.detectedBankCode || reading.bank)})`
              : reading.detectedBankCode
                ? `🏦 Banco ${escapeHTML(reading.detectedBankCode)}` : "🏦 —";
            const kindLabelFor = (row) => row.item.isDDA ? "📬 DDA"
              : row.entry.reading.kind === "remessa" ? "📤 Remessa" : "📥 Retorno";
            /* Data de pagamento vem no arquivo: boleto (segmento J),
               transferência/Pix (A, data real da efetivação) e
               conta/tributo (O). Título DDA (G) não tem, porque ainda
               não foi pago. Na remessa a data é a prevista; no
               retorno, a do pagamento. Mostra sempre, junto do
               vencimento, mesmo quando é o mesmo dia. */
            const paymentDateLabelFor = (row) => {
              const { entry, item } = row;
              if (item.isDDA) return "💸 Pagamento — (DDA, ainda não pago)";
              if (!item.paymentDate) return "💸 Pagamento — (sem data no arquivo)";
              return entry.reading.kind === "remessa"
                ? `💸 Pagamento previsto ${Core.dateBR(item.paymentDate)}`
                : `💸 Pagamento ${Core.dateBR(item.paymentDate)}`;
            };
            const itemCardHtml = (row) => {
              const { entry, item } = row;
              const visualStatus = returnVisualStatusFor(item);
              const visual = returnStatusVisual[visualStatus] || returnStatusVisual.remessa;
              const meta = [
                `📄 ${entry.fileName}`,
                entry.reading.bankName ? `🏦 ${entry.reading.bankName} (${entry.reading.detectedBankCode || entry.reading.bank})` : entry.reading.detectedBankCode ? `🏦 Banco ${entry.reading.detectedBankCode}` : "🏦 —",
                kindLabelFor(row),
                `🏷️ ${item.typeLabel}${item.formLabel ? ` · ${item.formLabel}` : ""}`,
                item.dueDate ? `📅 Vencimento ${Core.dateBR(item.dueDate)}` : "",
                paymentDateLabelFor(row),
                item.documentRef ? `🔖 ${item.documentRef}` : "",
                item.lot ? `Lote ${item.lot}` : ""
              ].filter(Boolean).map((part) => `<span>${escapeHTML(part)}</span>`).join("");
              const occurrences = item.occurrences.length
                ? `<ul class="return-occurrences">${item.occurrences.map((occ) =>
                    `<li class="is-${escapeHTML(returnOccurrenceToneFor(occ))}">${returnOccurrenceIconFor(occ)} <strong>${escapeHTML(occ.code)}</strong> — ${escapeHTML(occ.label)}</li>`).join("")}</ul>`
                : "";
              return `<article class="return-item is-${escapeHTML(visualStatus)}">
                <div class="return-item-head">
                  <span class="return-item-name">${escapeHTML(item.name || "Favorecido não informado")}</span>
                  <span class="return-item-amount">${escapeHTML(formatCentsBR(item.amountCents))}</span>
                </div>
                <div><span class="return-badge ${visual.badge}">${visual.icon} ${escapeHTML(item.statusLabel)}</span></div>
                <div class="return-item-meta">${meta}</div>
                ${occurrences}
                ${syncHtmlFor(row)}
              </article>`;
            };
            /* Lista analítica em colunas, títulos centralizados e a
               informação abaixo de cada título: Banco | Arquivo |
               Tipo (remessa/retorno) | Vencimento | Nome | Valor |
               Processo (com erro ou sem) | Situação (ocorrência) |
               Observação (onde foi lançado) | Ação (sincronizar).
               A ordem muda arrastando o título e a largura
               arrastando a bordinha direita dele (ordem e largura
               guardadas); a barra de rolagem horizontal fica
               visível e todas as colunas são alcançáveis. */
            const returnProcessLabel = (item) =>
              item.status === "erro" ? "⛔ Com erro"
              : returnVisualStatusFor(item) === "pago" ? "✅ Sem erro — pago"
              : returnVisualStatusFor(item) === "agendado" ? "🟡 Sem erro — ainda não pago"
              : item.status === "remessa" ? "📤 Aguardando retorno"
              : item.status === "dda" ? "📬 Capturado (DDA)"
              : "⚠️ Sem ocorrência";
            const itemRowHtml = (row) => {
              const { entry, item } = row;
              const reading = entry.reading;
              const visualStatus = returnVisualStatusFor(item);
              const visual = returnStatusVisual[visualStatus] || returnStatusVisual.remessa;
              const situation = item.occurrences.length
                ? `<ul class="return-occurrences">${item.occurrences.map((occ) =>
                    `<li class="is-${escapeHTML(returnOccurrenceToneFor(occ))}">${returnOccurrenceIconFor(occ)} <strong>${escapeHTML(occ.code)}</strong> — ${escapeHTML(occ.label)}</li>`).join("")}</ul>`
                : `<span class="return-badge ${visual.badge}">${visual.icon} ${escapeHTML(item.statusLabel)}</span>`;
              const info = syncInfoFor(row);
              const cells = {
                bank: `<td class="return-list-bank">${bankLabelFor(reading)}<br><span class="return-list-sub">${reading.detection === "automatica" ? "detectado pelo arquivo" : "escolhido manualmente"}</span></td>`,
                file: `<td class="return-list-file">${escapeHTML(entry.fileName)}</td>`,
                kind: `<td class="return-list-kind">${kindLabelFor(row)}${item.typeLabel ? `<br><span class="return-list-sub">${escapeHTML(item.typeLabel)}${item.formLabel ? ` · ${escapeHTML(item.formLabel)}` : ""}</span>` : ""}</td>`,
                due: `<td class="return-list-date">${item.dueDate ? escapeHTML(Core.dateBR(item.dueDate)) : "—"}</td>`,
                payment: `<td class="return-list-date return-list-payment">${item.paymentDate && !item.isDDA ? escapeHTML(Core.dateBR(item.paymentDate)) : "—"}<br><span class="return-list-sub">${escapeHTML(paymentDateLabelFor(row))}</span></td>`,
                name: `<td class="return-list-name">${escapeHTML(item.name || "Favorecido não informado")}${item.documentRef ? `<br><span class="return-list-sub">🔖 ${escapeHTML(item.documentRef)}</span>` : ""}${item.lot ? `<br><span class="return-list-sub">Lote ${escapeHTML(item.lot)}</span>` : ""}</td>`,
                amount: `<td class="return-list-amount">${escapeHTML(formatCentsBR(item.amountCents))}</td>`,
                process: `<td class="return-list-process"><span class="return-badge ${visual.badge}">${escapeHTML(returnProcessLabel(item))}</span></td>`,
                situation: `<td class="return-list-situation">${situation}</td>`,
                observation: `<td class="return-list-observation">${info.observation || "—"}</td>`,
                action: `<td class="return-list-action">${info.action || "—"}</td>`
              };
              return `<tr class="is-${escapeHTML(visualStatus)}">${returnListColumnOrder.map((key) => cells[key]).join("")}</tr>`;
            };
            /* Título limpo, sem sinais: arrastar o título reordena
               (mouse, toque ou Alt+←/→) e arrastar a bordinha
               direita redimensiona (ou setas com a borda focada;
               duplo clique na borda volta à largura padrão). */
            const returnListHeaderHtml = () => {
              const labels = Object.fromEntries(RETURN_LIST_COLUMNS);
              return returnListColumnOrder.map((key) =>
                `<th tabindex="0" data-return-column="${key}" title="Arraste para reordenar a coluna ${escapeHTML(labels[key])} (ou Alt+←/→). Arraste a borda direita para redimensionar." aria-label="Coluna ${escapeHTML(labels[key])}. Arraste para reordenar, ou use Alt mais setas."><span class="return-col-label">${escapeHTML(labels[key])}</span><span class="return-col-resize" tabindex="0" role="separator" aria-orientation="vertical" data-return-column-resize="${key}" title="Arraste para redimensionar a coluna ${escapeHTML(labels[key])} (duplo clique volta ao padrão)" aria-label="Redimensionar coluna ${escapeHTML(labels[key])}. Use as setas esquerda e direita, ou Home para voltar ao padrão."></span></th>`
              ).join("");
            };
            const returnListColgroupHtml = () =>
              `<colgroup>${returnListColumnOrder.map((key) =>
                `<col data-return-col-width="${key}" style="width:${returnListColumnWidths[key]}px">`).join("")}</colgroup>`;
            const returnListTotalWidth = () => returnListColumnOrder
              .reduce((sum, key) => sum + returnListColumnWidths[key], 0);
            const filterEmptyHtml = tabRows.length
              ? `<p class="return-filter-empty">Nenhum lançamento com este filtro/pesquisa nesta aba. Limpe a pesquisa ou marque outros vencimentos no botão Filtro.</p>`
              : `<p class="return-filter-empty">Nenhum lançamento ${activeReturnTab === "dda" ? "DDA" : "de remessa/retorno"} nesta leitura. ${activeReturnTab === "dda" ? "Os lançamentos de remessa/retorno estão na outra aba." : "Os títulos DDA, se houver, estão na aba DDA."}</p>`;
            const cardsHtml = dueGroups.length ? `<div class="return-items">` +
              dueGroups.map((group) =>
                `<div class="return-due-group-head"><strong>${escapeHTML(dueGroupLabel(group))}</strong><span>${escapeHTML(dueGroupSummary(group))}</span></div>` +
                group.entries.map(itemCardHtml).join("")).join("") + `</div>`
              : filterEmptyHtml;
            const rowsHtml = dueGroups.map((group) =>
              `<tr class="return-due-group-row"><td colspan="${RETURN_LIST_COLUMNS.length}">${escapeHTML(dueGroupLabel(group))} — ${escapeHTML(dueGroupSummary(group))}</td></tr>` +
              group.entries.map(itemRowHtml).join("")).join("");
            const listHtml = dueGroups.length ? `<div class="return-list-shell"><div class="return-list-wrap" tabindex="0" aria-label="Lista de lançamentos da remessa/retorno. Role para o lado para ver todas as colunas."><table class="return-list" style="width:${returnListTotalWidth()}px">
              ${returnListColgroupHtml()}
              <thead><tr>${returnListHeaderHtml()}</tr></thead>
              <tbody>${rowsHtml}</tbody></table></div><div class="return-list-scrollbar" aria-hidden="true"><div class="return-list-scrollbar-spacer" style="width:${returnListTotalWidth()}px"></div></div></div>` : filterEmptyHtml;
            returnFileResults.innerHTML = summaryHtml + alerts.join("") +
              (tabState.viewMode === "list" ? listHtml : cardsHtml);
            returnFileResults.classList.remove("hidden");
            syncReturnListScrollbar();
          };
          /* Botão Filtro: pesquisa por nome/valor (campos fixos no
             menu) + opções de vencimento montadas da leitura (Todos
             + cada data com a quantidade). Só as opções são
             remontadas, para não apagar/perder o foco da pesquisa. */
          const refreshReturnDueFilterOptions = () => {
            if (!returnFilterMenu) return;
            const tabState = returnTabState();
            const counts = new Map();
            lastReturnEntries.forEach((entry) => {
              if (!entry.reading.ok) return;
              entry.reading.items.forEach((item) => {
                if (returnTabForItem(item) !== activeReturnTab) return;
                if (item.dueDate) counts.set(item.dueDate, (counts.get(item.dueDate) || 0) + 1);
              });
            });
            const dates = [...counts.keys()].sort();
            [...tabState.dueFilters].forEach((due) => {
              if (!counts.has(due)) tabState.dueFilters.delete(due);
            });
            const optionsBox = returnFilterOptions || returnFilterMenu;
            optionsBox.innerHTML =
              `<button class="return-menu-option" type="button" role="menuitemcheckbox" aria-checked="${String(!tabState.dueFilters.size)}" data-return-due-filter="">${tabState.dueFilters.size ? "" : "✓ "}Todos os vencimentos</button>` +
              dates.map((due) =>
                `<button class="return-menu-option" type="button" role="menuitemcheckbox" aria-checked="${String(tabState.dueFilters.has(due))}" data-return-due-filter="${escapeHTML(due)}">${tabState.dueFilters.has(due) ? "☑ " : "☐ "}${escapeHTML(Core.dateBR(due))} (${counts.get(due)})</button>`).join("");
            if (returnFilterMenuValue) {
              const dueLabel = !tabState.dueFilters.size ? "Todos"
                : tabState.dueFilters.size === 1 ? Core.dateBR([...tabState.dueFilters][0])
                : `${tabState.dueFilters.size} vencimentos`;
              const searching = Boolean(tabState.nameSearch || tabState.valueSearch);
              returnFilterMenuValue.textContent = searching
                ? (tabState.dueFilters.size ? `${dueLabel} + busca` : "Busca")
                : dueLabel;
            }
          };
          const readReturnFiles = async (files) => {
            const list = Array.from(files || []).filter(Boolean);
            if (!list.length) { clearReturnReading(); return; }
            returnFileStatus.textContent = list.length === 1
              ? `Lendo ${list[0].name}…` : `Lendo ${list.length} arquivos…`;
            if (returnFileClearButton) returnFileClearButton.classList.remove("hidden");
            const bank = selectedReturnBank();
            const entries = [];
            for (const file of list) {
              const sizeLabel = formatReturnFileSize(file.size);
              try {
                /* CNAB vem em Windows-1252 (acentos); UTF-8 também é
                   aceito porque os campos posicionais são ASCII. */
                const buffer = await file.arrayBuffer();
                let text;
                try { text = new TextDecoder("windows-1252").decode(buffer); }
                catch (_) { text = new TextDecoder().decode(buffer); }
                entries.push({ fileName: file.name, sizeLabel,
                  reading: Core.parseRemessaRetornoFile(text, bank ? bank.id : "auto") });
              } catch (error) {
                entries.push({ fileName: file.name, sizeLabel,
                  reading: { ok: false, bank: "", bankName: "", detectedBankCode: "",
                    detection: bank ? "manual" : "automatica", generatedDate: "",
                    items: [], warnings: [], totals: { count: 0, totalCents: 0 },
                    error: "O navegador não conseguiu ler este arquivo selecionado." } });
              }
            }
            lastReturnEntries = entries;
            /* Leitura nova: cada aba volta para Lista analítica,
               menor→maior vencimento e sem filtro. Abre em
               Remessa/Retorno; se só houver DDA, abre na aba DDA. */
            resetReturnTabStates();
            const tabCounts = returnTabItemCounts();
            activeReturnTab = tabCounts["remessa-retorno"] || !tabCounts.dda
              ? "remessa-retorno" : "dda";
            refreshReturnTabControls();
            const readCount = entries.filter((entry) => entry.reading.ok).length;
            const itemCount = tabCounts["remessa-retorno"] + tabCounts.dda;
            const errorCount = entries.reduce((sum, entry) =>
              sum + (entry.reading.ok ? entry.reading.totals.errorCount : 0), 0);
            returnFileStatus.textContent =
              `${entries.length} arquivo(s): ${readCount} lido(s)` +
              `${readCount < entries.length ? `, ${entries.length - readCount} não lido(s)` : ""}` +
              `, ${itemCount} lançamento(s) no total` +
              `${errorCount ? `, ${errorCount} com erro/rejeição` : ""}. ` +
              `${tabCounts["remessa-retorno"]} em Remessa/Retorno e ${tabCounts.dda} em DDA, separados por aba; o arquivo de origem está na coluna Arquivo. Leitura de conferência, nada gravado.`;
            renderReturnReadings();
          };
          returnDropZone.addEventListener("click", () => returnFileInput.click());
          returnDropZone.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              returnFileInput.click();
            }
          });
          returnFileInput.addEventListener("change", () => {
            const files = returnFileInput.files;
            readReturnFiles(files).finally(() => { returnFileInput.value = ""; });
          });
          ["dragenter", "dragover"].forEach((name) => returnDropZone.addEventListener(name, (event) => {
            event.preventDefault();
            returnDropZone.classList.add("is-dragover");
          }));
          ["dragleave", "drop"].forEach((name) => returnDropZone.addEventListener(name, (event) => {
            event.preventDefault();
            returnDropZone.classList.remove("is-dragover");
          }));
          returnDropZone.addEventListener("drop", (event) => {
            readReturnFiles(event.dataTransfer && event.dataTransfer.files);
          });
          if (returnFileClearButton) returnFileClearButton.addEventListener("click", () => {
            returnFileInput.value = "";
            clearReturnReading();
            returnDropZone.focus();
          });
          const refreshReturnTabControls = () => {
            const tabState = returnTabState();
            if (returnViewMenuValue) returnViewMenuValue.textContent =
              tabState.viewMode === "list" ? "☰ Lista" : "🗂️ Cards";
            if (returnViewMenu) markReturnMenuChoice(returnViewMenu,
              returnViewMenu.querySelector(`[data-return-view="${tabState.viewMode}"]`));
            refreshReturnDueControl();
            if (returnFilterNameInput)
              returnFilterNameInput.value = tabState.nameSearch;
            if (returnFilterValueInput)
              returnFilterValueInput.value = tabState.valueSearch;
            refreshReturnTabs();
            refreshReturnDueFilterOptions();
          };
          const setActiveReturnTab = (tab, focus = false) => {
            activeReturnTab = tab === "dda" ? "dda" : "remessa-retorno";
            closeReturnMenus();
            refreshReturnTabControls();
            if (lastReturnEntries.length) renderReturnReadings();
            if (focus) {
              const button = returnTabButtons.find(
                (item) => item.dataset.returnTab === activeReturnTab);
              if (button) button.focus();
            }
          };
          returnTabButtons.forEach((button) => {
            button.addEventListener("click", () =>
              setActiveReturnTab(button.dataset.returnTab));
            button.addEventListener("keydown", (event) => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const index = returnTabButtons.indexOf(button);
              const next = event.key === "Home" ? 0
                : event.key === "End" ? returnTabButtons.length - 1
                : (index + (event.key === "ArrowRight" ? 1 : -1) +
                    returnTabButtons.length) % returnTabButtons.length;
              setActiveReturnTab(returnTabButtons[next].dataset.returnTab, true);
            });
          });
          const setReturnViewMode = (mode) => {
            returnTabState().viewMode = mode === "list" ? "list" : "cards";
            refreshReturnTabControls();
            if (lastReturnEntries.length) renderReturnReadings();
          };
          if (returnViewMenu) returnViewMenu.addEventListener("click", (event) => {
            const option = event.target.closest("[data-return-view]");
            if (!option) return;
            closeReturnMenus();
            if (returnViewMenuButton) returnViewMenuButton.focus();
            setReturnViewMode(option.dataset.returnView);
          });
          const refreshReturnDueControl = () => {
            const tabState = returnTabState();
            if (returnDueMenuValue) returnDueMenuValue.textContent =
              tabState.dueSort === "desc" ? "↓ Maior → menor" : "↑ Menor → maior";
            if (returnDueMenu) markReturnMenuChoice(returnDueMenu,
              returnDueMenu.querySelector(`[data-return-due-sort="${tabState.dueSort}"]`));
          };
          const setReturnDueSort = (sort) => {
            returnTabState().dueSort = sort === "desc" ? "desc" : "asc";
            refreshReturnDueControl();
            if (lastReturnEntries.length) renderReturnReadings();
          };
          if (returnDueMenu) returnDueMenu.addEventListener("click", (event) => {
            const option = event.target.closest("[data-return-due-sort]");
            if (!option) return;
            closeReturnMenus();
            if (returnDueMenuButton) returnDueMenuButton.focus();
            setReturnDueSort(option.dataset.returnDueSort);
          });
          if (returnFilterMenu) returnFilterMenu.addEventListener("click", (event) => {
            const option = event.target.closest("[data-return-due-filter]");
            if (!option) return;
            const due = option.dataset.returnDueFilter || "";
            const tabState = returnTabState();
            if (!due) {
              /* "Todos" limpa a seleção múltipla desta aba e fecha. */
              tabState.dueFilters.clear();
              closeReturnMenus();
              if (returnFilterMenuButton) returnFilterMenuButton.focus();
            } else {
              /* Seleção múltipla desta aba: marca/desmarca e o menu
                 continua aberto para escolher mais vencimentos. */
              if (tabState.dueFilters.has(due)) tabState.dueFilters.delete(due);
              else tabState.dueFilters.add(due);
            }
            refreshReturnDueFilterOptions();
            if (lastReturnEntries.length) renderReturnReadings();
            if (due) {
              const again = returnFilterMenu.querySelector(
                `[data-return-due-filter="${due}"]`);
              if (again) again.focus();
            }
          });
          /* Pesquisa por nome/valor: digitar já filtra a lista e os
             cards, combinando com os vencimentos marcados; o menu
             continua aberto e o foco fica no campo. */
          const onReturnSearchInput = () => {
            const tabState = returnTabState();
            tabState.nameSearch = returnFilterNameInput
              ? returnFilterNameInput.value : "";
            tabState.valueSearch = returnFilterValueInput
              ? returnFilterValueInput.value : "";
            refreshReturnDueFilterOptions();
            if (lastReturnEntries.length) renderReturnReadings();
          };
          if (returnFilterNameInput)
            returnFilterNameInput.addEventListener("input", onReturnSearchInput);
          if (returnFilterValueInput)
            returnFilterValueInput.addEventListener("input", onReturnSearchInput);
          if (returnFilterClearSearch)
            returnFilterClearSearch.addEventListener("click", () => {
              clearReturnSearch();
              refreshReturnDueFilterOptions();
              if (lastReturnEntries.length) renderReturnReadings();
              if (returnFilterNameInput) returnFilterNameInput.focus();
            });
          /* Colunas da Lista, sem sinais visíveis no título:
             arrastar o título reordena (mouse ou toque, pelo
             ponteiro; Alt+←/→ no teclado) e arrastar a bordinha
             direita do título redimensiona (setas com a borda
             focada, Home ou duplo clique volta ao padrão). Ordem
             e largura ficam guardadas no navegador e valem nas
             próximas leituras. */
          const moveReturnListColumn = (key, targetIndex) => {
            const from = returnListColumnOrder.indexOf(key);
            const to = Math.max(0, Math.min(returnListColumnOrder.length - 1, targetIndex));
            if (from < 0 || from === to) return;
            returnListColumnOrder.splice(from, 1);
            returnListColumnOrder.splice(to, 0, key);
            saveReturnListColumnOrder();
            if (lastReturnEntries.length) renderReturnReadings();
            const head = returnFileResults &&
              returnFileResults.querySelector(`th[data-return-column="${key}"]`);
            if (head) head.focus();
          };
          /* Aplica a largura na hora (coluna + tabela), sem
             remontar a lista, para o arrasto ficar suave e o
             foco não se perder. */
          const applyReturnListColumnWidth = (key, width) => {
            returnListColumnWidths[key] = clampReturnListWidth(
              width, RETURN_LIST_DEFAULT_WIDTHS[key]);
            if (!returnFileResults) return;
            const col = returnFileResults.querySelector(
              `col[data-return-col-width="${key}"]`);
            if (col) col.style.width = `${returnListColumnWidths[key]}px`;
            const table = returnFileResults.querySelector(".return-list");
            const totalWidth = returnListColumnOrder
              .reduce((sum, k) => sum + returnListColumnWidths[k], 0);
            if (table) table.style.width = `${totalWidth}px`;
            /* A barra espelhada acompanha a nova largura total e
               aparece/some conforme as colunas passam a caber. */
            const spacer = returnFileResults.querySelector(
              ".return-list-scrollbar-spacer");
            if (spacer) spacer.style.width = `${totalWidth}px`;
            const wrap = returnFileResults.querySelector(".return-list-wrap");
            const bar = returnFileResults.querySelector(
              ".return-list-scrollbar");
            if (wrap && bar) {
              bar.classList.toggle("hidden",
                wrap.scrollWidth <= wrap.clientWidth + 1);
              bar.scrollLeft = wrap.scrollLeft;
            }
          };
          const resizeReturnListColumn = (key, width) => {
            applyReturnListColumnWidth(key, width);
            saveReturnListColumnWidths();
          };
          /* Janela mudou de tamanho: a barra espelhada aparece ou
             some conforme as colunas passam a caber ou não. */
          window.addEventListener("resize", () => {
            if (!returnFileResults) return;
            const wrap = returnFileResults.querySelector(".return-list-wrap");
            const bar = returnFileResults.querySelector(
              ".return-list-scrollbar");
            if (!wrap || !bar) return;
            bar.classList.toggle("hidden",
              wrap.scrollWidth <= wrap.clientWidth + 1);
            bar.scrollLeft = wrap.scrollLeft;
          });
          if (returnFileResults) {
            let columnGesture = null;
            const clearColumnGestureMarks = () => {
              returnFileResults.querySelectorAll(
                "th.is-dragging, th.is-drop-target, th.is-resizing")
                .forEach((el) => el.classList.remove(
                  "is-dragging", "is-drop-target", "is-resizing"));
            };
            returnFileResults.addEventListener("pointerdown", (event) => {
              if (event.button !== undefined && event.button !== 0) return;
              const handle = event.target.closest("[data-return-column-resize]");
              const head = event.target.closest("th[data-return-column]");
              if (!head) return;
              if (handle) {
                event.preventDefault();
                columnGesture = { kind: "resize", pointerId: event.pointerId,
                  key: handle.dataset.returnColumnResize,
                  startX: event.clientX,
                  /* Largura real na tela (a tabela pode estar
                     esticada para preencher a janela). */
                  startWidth: head.getBoundingClientRect().width,
                  savedWidth: returnListColumnWidths[handle.dataset.returnColumnResize],
                  active: true };
                head.classList.add("is-resizing");
              } else {
                columnGesture = { kind: "reorder", pointerId: event.pointerId,
                  key: head.dataset.returnColumn,
                  startX: event.clientX, startY: event.clientY,
                  targetIndex: returnListColumnOrder.indexOf(head.dataset.returnColumn),
                  active: false };
              }
              try { head.setPointerCapture(event.pointerId); } catch (_) {}
            });
            /* Arrastando perto da borda da lista, ela rola junto
               para alcançar as colunas fora da vista. */
            const autoScrollReturnList = (clientX) => {
              const wrap = returnFileResults.querySelector(".return-list-wrap");
              if (!wrap) return;
              const rect = wrap.getBoundingClientRect();
              if (clientX < rect.left + 36) wrap.scrollLeft -= 28;
              else if (clientX > rect.right - 36) wrap.scrollLeft += 28;
            };
            returnFileResults.addEventListener("pointermove", (event) => {
              if (!columnGesture || event.pointerId !== columnGesture.pointerId) return;
              if (columnGesture.kind === "resize") {
                event.preventDefault();
                autoScrollReturnList(event.clientX);
                applyReturnListColumnWidth(columnGesture.key,
                  columnGesture.startWidth + event.clientX - columnGesture.startX);
                return;
              }
              if (!columnGesture.active &&
                  Math.abs(event.clientX - columnGesture.startX) < 7 &&
                  Math.abs(event.clientY - columnGesture.startY) < 7) return;
              columnGesture.active = true;
              event.preventDefault();
              autoScrollReturnList(event.clientX);
              const heads = [...returnFileResults.querySelectorAll(
                "th[data-return-column]")];
              const dragged = heads.find(
                (el) => el.dataset.returnColumn === columnGesture.key);
              if (dragged) dragged.classList.add("is-dragging");
              /* Coluna alvo: a última cujo meio já foi passado
                 pelo ponteiro (vale rolando para os dois lados). */
              let targetIndex = 0;
              heads.forEach((el, index) => {
                const rect = el.getBoundingClientRect();
                if (event.clientX >= rect.left + rect.width / 2) targetIndex = index;
              });
              columnGesture.targetIndex = targetIndex;
              heads.forEach((el, index) => el.classList.toggle(
                "is-drop-target", index === targetIndex &&
                  el.dataset.returnColumn !== columnGesture.key));
            });
            const finishColumnGesture = (event, cancelled) => {
              if (!columnGesture || event.pointerId !== columnGesture.pointerId) return;
              const gesture = columnGesture;
              columnGesture = null;
              clearColumnGestureMarks();
              if (gesture.kind === "resize") {
                if (cancelled) applyReturnListColumnWidth(
                  gesture.key, gesture.savedWidth);
                saveReturnListColumnWidths();
                return;
              }
              if (!cancelled && gesture.active)
                moveReturnListColumn(gesture.key, gesture.targetIndex);
            };
            returnFileResults.addEventListener("pointerup",
              (event) => finishColumnGesture(event, false));
            returnFileResults.addEventListener("pointercancel",
              (event) => finishColumnGesture(event, true));
            returnFileResults.addEventListener("dblclick", (event) => {
              const handle = event.target.closest("[data-return-column-resize]");
              if (!handle) return;
              event.preventDefault();
              resizeReturnListColumn(handle.dataset.returnColumnResize,
                RETURN_LIST_DEFAULT_WIDTHS[handle.dataset.returnColumnResize]);
            });
            returnFileResults.addEventListener("keydown", (event) => {
              const handle = event.target.closest("[data-return-column-resize]");
              if (handle) {
                const key = handle.dataset.returnColumnResize;
                const step = event.shiftKey ? 2 : 10;
                if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                  event.preventDefault();
                  resizeReturnListColumn(key, returnListColumnWidths[key] +
                    (event.key === "ArrowRight" ? step : -step));
                } else if (event.key === "Home") {
                  event.preventDefault();
                  resizeReturnListColumn(key, RETURN_LIST_DEFAULT_WIDTHS[key]);
                }
                return;
              }
              const head = event.target.closest("th[data-return-column]");
              if (!head || !event.altKey) return;
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              const key = head.dataset.returnColumn;
              moveReturnListColumn(key, returnListColumnOrder.indexOf(key) +
                (event.key === "ArrowRight" ? 1 : -1));
            });
          }
          /* Sincronizar com a parcela encontrada: só com confirmação
             dele, nunca automático; já baixada não baixa de novo. */
          if (returnFileResults) returnFileResults.addEventListener("click", async (event) => {
            const button = event.target.closest("[data-return-sync]");
            if (!button || !lastReturnEntries.length) return;
            const [fileIndex, itemIndex] = String(button.dataset.returnSync)
              .split(":").map(Number);
            const entry = lastReturnEntries[fileIndex];
            const item = entry && entry.reading.ok
              ? entry.reading.items[itemIndex] : null;
            if (!item || !item.syncAction) return;
            const { matchesByKey } = computeReturnMatches();
            const match = matchesByKey[`${fileIndex}:${itemIndex}`];
            if (!match || match.state !== "matched") {
              renderReturnReadings();
              return;
            }
            const company = state.draft.companies[match.companyIndex];
            const payment = company.payments[match.paymentIndex];
            const isBaixa = item.syncAction === "baixa";
            const isRemessaSync = item.syncAction === "remessa";
            /* Desenho do Thiago (15/12/2026): ao ler a REMESSA, a
               parcela (cadastrada por dia) sai do método Pendente e
               seleciona Remessa + data da remessa = vencimento no
               relatório, sem mudar a situação. O RETORNO vem depois:
               débito efetuado valida Pago (inclusão = Autorizado).
               Tudo mostrado aqui e só grava com a confirmação dele. */
            const remittanceDateISO = payment.dueDate || item.dueDate || "";
            const currentStatusLabel = getStatusConfig(payment.status).label || payment.status;
            const occurrenceText = item.occurrences.map((occ) => `${occ.code} — ${occ.label}`).join("; ");
            const ok = window.confirm(
              `Sincronizar esta parcela do levantamento com o retorno?\n\n` +
              `${payment.description || item.name} · ${formatCentsBR(item.amountCents)}` +
              `${payment.dueDate ? ` · vencimento ${Core.dateBR(payment.dueDate)}` : ""}\n` +
              `Empresa: ${company.name || ""}\nArquivo: ${entry.fileName}\n` +
              `${occurrenceText ? `Ocorrência: ${occurrenceText}\n` : ""}` +
              (!isRemessaSync && item.paymentDate
                ? `Data de pagamento no retorno: ${Core.dateBR(item.paymentDate)}\n`
                : isBaixa
                  ? "Data de pagamento: sem data no arquivo (ao confirmar, vale a data de hoje)\n"
                  : "") + "\n" +
              "O que será alterado:\n" +
              (isRemessaSync
                ? `• Situação: mantém ${currentStatusLabel} (remessa não autoriza nem paga)\n`
                : `• Situação: ${currentStatusLabel} → ${isBaixa ? "Pago" : "Autorizado"}\n`) +
              `• Método no banco: ${remittanceLabel(payment)} → Remessa (sai do Pendente)\n` +
              `• Data da remessa: ${remittanceDateISO ? Core.dateBR(remittanceDateISO) : "—"} (= vencimento)\n\n` +
              "Cancelar não altera nada.");
            if (!ok) return;
            button.disabled = true;
            try {
              let paidAtISO = item.paymentDate
                ? new Date(`${item.paymentDate}T12:00:00`).toISOString()
                : new Date().toISOString();
              if (!isRemessaSync && isBaixa && isExternalItem(payment) && hasExternalParcels()) {
                const result = await settleExternalItem(payment, "pagar", "baixar");
                if (!result) { button.disabled = false; return; }
                paidAtISO = result.paidAtISO || paidAtISO;
              }
              if (!isRemessaSync) {
                payment.status = statusIdForKind(isBaixa ? "paid" : "authorized",
                  isBaixa ? "paid" : "authorized");
                if (isBaixa) payment.paidAt = paidAtISO;
              }
              payment.remittanceType = "standard";
              payment.remittanceDate = remittanceDateISO;
              payment.manualType = "";
              renderPayments(); renderTabs(); renderOverview();
              updateWhatsAppPreview(); scheduleAutoSave();
              renderReturnReadings();
              notify(isRemessaSync
                ? `Remessa selecionada no relatório: ${remittanceDateISO ? Core.dateBR(remittanceDateISO) : ""} (saiu do Pendente).`
                : isBaixa
                  ? `Pagamento validado pelo retorno: Remessa ${remittanceDateISO ? Core.dateBR(remittanceDateISO) : ""}, Pago.`
                  : `Parcela sincronizada: Remessa ${remittanceDateISO ? Core.dateBR(remittanceDateISO) : ""}, Autorizada.`);
            } catch (error) {
              button.disabled = false;
              showError(error);
            }
          });

        }

        $("newReportButton").addEventListener("click", startNewReport);
        const refreshExternalButton = $("refreshExternalButton");
        if (refreshExternalButton) refreshExternalButton.addEventListener("click", () => refreshExternalDay());
        $("saveReportButton").addEventListener("click", () => saveReport().catch(showError));
        $("copyReportButton").addEventListener("click", () => copyWhatsApp().catch(showError));
        $("copyCompanyReportButton").addEventListener("click", () => copyCompanyWhatsApp().catch(showError));
        const shareCardBtn = $("shareCompanyCardButton");
        if (shareCardBtn) shareCardBtn.addEventListener("click", () => shareCompanyCard().catch(showError));
        $("copyPreviewHeaderButton").addEventListener("click", async () => {
          const company = state.draft && state.draft.companies[state.activeCompany];
          if (!company) return;
          stampCompanyCopyTime(company);
          const text = formatWhatsAppPeriodHeader(company).join("\n");
          updateWhatsAppPreview(); scheduleAutoSave();
          if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error("A cópia automática não está disponível neste navegador.");
          await navigator.clipboard.writeText(text);
          notify("Cabeçalho do levantamento copiado!");
        });
        $("copyPreviewCompanyButton").addEventListener("click", async () => {
          const company = state.draft && state.draft.companies[state.activeCompany];
          if (!company) return;
          // Copia apenas os dados da empresa (corpo), sem o cabeçalho do período
          stampCompanyCopyTime(company);
          const text = formatCompanyWhatsApp(company, state.activeCompany).join("\n");
          updateWhatsAppPreview(); scheduleAutoSave();
          if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error("A cópia automática não está disponível neste navegador.");
          await navigator.clipboard.writeText(text);
          notify(`Dados da empresa ${company.name} copiados!`);
        });
        $("copyPreviewObservationButton").addEventListener("click", async () => {
          const company = state.draft && state.draft.companies[state.activeCompany];
          if (!company) return;
          stampCompanyCopyTime(company);
          const text = calculateCompanyObservation(company);
          updateWhatsAppPreview(); scheduleAutoSave();
          if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error("A cópia automática não está disponível neste navegador.");
          await navigator.clipboard.writeText(text);
          notify(`Observação do saldo da empresa ${company.name} copiada!`);
        });
        $("whatsappButton").addEventListener("click", () => {
          try { openWhatsApp(); } catch (error) { showError(error); }
        });
        $("downloadReportButton").addEventListener("click", () => {
          try { downloadWhatsApp(); } catch (error) { showError(error); }
        });
        $("exportCsvButton").addEventListener("click", exportToCSV);
        $("printPdfButton").addEventListener("click", openPdfDialog);
        $("closePdfDialogButton").addEventListener("click", () => $("pdfDialog").close());
        $("selectAllPdfCompaniesButton").addEventListener("click", () => {
          $("pdfCompanyOptions").querySelectorAll("input").forEach((input) => { input.checked = true; });
        });
        $("confirmPdfButton").addEventListener("click", () => {
          try { printSelectedCompanies(); } catch (error) { showError(error); }
        });

        $("saveCompanyNamesBtn").addEventListener("click", () => saveCompanyNames().catch(showError));
        $("addCompanyBtn").addEventListener("click", () => { try { addCompany(); } catch (error) { showError(error); } });
        $("resetCompanyNamesBtn").addEventListener("click", () => resetCompanyNames().catch(showError));

        const addStatusBtn = $("addStatusBtn"); if (addStatusBtn) addStatusBtn.addEventListener("click", () => { try { addStatusConfig(); } catch (error) { showError(error); } });
        const addRemittanceBtn = $("addRemittanceBtn"); if (addRemittanceBtn) addRemittanceBtn.addEventListener("click", () => { try { addRemittanceConfig(); } catch (error) { showError(error); } });
        const saveAppConfigBtn = $("saveAppConfigBtn"); if (saveAppConfigBtn) saveAppConfigBtn.addEventListener("click", () => saveAppConfig().catch(showError));
        const resetAppConfigBtn = $("resetAppConfigBtn"); if (resetAppConfigBtn) resetAppConfigBtn.addEventListener("click", () => resetAppConfig().catch(showError));

        $("backupExportBtn").addEventListener("click", () => exportBackup().catch(showError));
        $("backupImportBtn").addEventListener("click", () => {
          try {
            requireMasterAccess("o backup");
            $("backupImportInput").click();
          } catch (error) { showError(error); }
        });
        $("backupImportInput").addEventListener("change", (e) => {
          if (e.target.files && e.target.files[0]) {
            importBackup(e.target.files[0]);
          }
        });

        const historySearchInput = $("historySearchInput");
        if (historySearchInput) {
          historySearchInput.addEventListener("input", (event) => {
            state.historySearch = event.target.value;
            state.historyLimit = 20;
            renderHistory().catch(showError);
          });
        }
        setupPreviewTextSelection();

        const previewToggle = $("companyPreviewToggle");
        const previewBody = $("companyPreviewBody");
        if (previewToggle && previewBody) {
          const setPreviewOpen = (open) => {
            previewBody.classList.toggle("hidden", !open);
            previewToggle.textContent = open ? "−" : "+";
            previewToggle.setAttribute("aria-expanded", open ? "true" : "false");
            const label = open ? "Recolher pré-visualização" : "Abrir pré-visualização";
            previewToggle.setAttribute("aria-label", label);
            previewToggle.setAttribute("title", label);
          };
          previewToggle.addEventListener("click", () => {
            setPreviewOpen(previewBody.classList.contains("hidden"));
          });
          /* No celular a prévia nasce recolhida: a tela volta ao
             lançamento e as ações principais seguem visíveis. */
          if (window.matchMedia && window.matchMedia("(max-width: 820px)").matches) {
            setPreviewOpen(false);
          }
        }

        /* Ctrl+P honesto: gera a área de impressão na hora, com todas
           as empresas, em vez de imprimir área vazia/antiga. */
        window.addEventListener("beforeprint", () => {
          if (!isSystemAuthenticated() || !state.draft) return;
          try {
            renderPdfArea(state.draft.companies.map((_, index) => index));
          } catch (_) { /* mantém a área como está */ }
        });
        window.addEventListener("afterprint", () => {
          const area = $("pdfPrintArea");
          if (area) area.classList.add("hidden");
        });
    }

    let started = false;
    function start() {
      if (started) return;
      started = true;
      bindCoreEvents();
      initialize();
    }

    return { version: CORE_VERSION, start, adapters };
  }

  const api = {
    version: CORE_VERSION,
    adapterContractVersion: ADAPTER_CONTRACT_VERSION,
    createApp: createLevantamentoApp
  };
  global.LevantamentoCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
