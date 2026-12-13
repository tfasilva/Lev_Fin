/* LevFin — adaptadores do hospedeiro GitHub Pages (etapa 1 da interligação).
   Tudo que é só do Pages mora aqui: armazenamento no navegador
   (IndexedDB + espelho em localStorage), trava Master/Operacional com
   PBKDF2, origem manual/OCR, tema próprio e PWA/service worker.
   O núcleo compartilhado (core/levantamento-app.js) só conhece as
   interfaces devolvidas por createPagesAdapters(hooks). */
(function (global) {
  "use strict";

  const THEME_KEY = "levfin_theme_v2";
  const APP_SESSION_AUTH_KEY = "levfin_app_auth_session_v4";
  const AUTH_CREDENTIALS_KEY = "levfin_auth_v1";
  const AUTH_ATTEMPTS_KEY = "levfin_auth_attempts_v1";
  const AUTH_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
  const AUTH_INACTIVITY_MS = 30 * 60 * 1000;

  function createStorageAdapter(hooks = {}, env = global) {
    const localStorage = env.localStorage;
    const DB_NAME = "levfin-db";
    const DB_VERSION = 3;
    /* Persistência Fase 2: IndexedDB é a fonte principal dos dados
       (histórico, rascunho e configurações), com cache em memória para as
       leituras síncronas da tela e espelho em localStorage como reserva.
       Na primeira abertura, os dados existentes no localStorage são
       migrados sem apagar a cópia antiga. Senhas continuam fora daqui. */
    let dataStorageKeys = [];
    let historyStorageKey = "levfin_history_v1";
    const storageCache = {};
    let dataDbPromise = null;
    const storageTabId = Math.random().toString(36).slice(2);
    let storageChannel = null;
    try { storageChannel = env.BroadcastChannel ? new env.BroadcastChannel("levfin-data") : null; } catch (_) { storageChannel = null; }

    function openDataDb() {
      if (dataDbPromise) return dataDbPromise;
      dataDbPromise = new Promise((resolve, reject) => {
        if (!env.indexedDB) { reject(new Error("IndexedDB indisponível")); return; }
        const request = env.indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("Falha ao abrir IndexedDB"));
      });
      return dataDbPromise;
    }
    function idbGet(key) {
      return openDataDb().then((db) => new Promise((resolve, reject) => {
        const tx = db.transaction("kv", "readonly");
        const req = tx.objectStore("kv").get(key);
        req.onsuccess = () => resolve(req.result === undefined ? null : req.result);
        req.onerror = () => reject(req.error);
      }));
    }
    function idbSet(key, value) {
      return openDataDb().then((db) => new Promise((resolve, reject) => {
        const tx = db.transaction("kv", "readwrite");
        tx.objectStore("kv").put(value, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error("Gravação interrompida"));
      }));
    }
    function idbDelete(key) {
      return openDataDb().then((db) => new Promise((resolve, reject) => {
        const tx = db.transaction("kv", "readwrite");
        tx.objectStore("kv").delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      }));
    }
    function storageGet(key) {
      if (Object.prototype.hasOwnProperty.call(storageCache, key)) return storageCache[key];
      try { return localStorage.getItem(key); } catch (_) { return null; }
    }
    function storageSet(key, value) {
      storageCache[key] = value;
      let localOk = true;
      try { localStorage.setItem(key, value); } catch (_) { localOk = false; }
      if (storageChannel) {
        try { storageChannel.postMessage({ tabId: storageTabId, key, at: Date.now() }); } catch (_) {}
      }
      return idbSet(key, value).catch((error) => {
        if (!localOk && hooks.onStorageFailure) hooks.onStorageFailure(error);
        return false;
      });
    }
    function storageRemove(key) {
      delete storageCache[key];
      try { localStorage.removeItem(key); } catch (_) {}
      if (storageChannel) {
        try { storageChannel.postMessage({ tabId: storageTabId, key, at: Date.now() }); } catch (_) {}
      }
      return idbDelete(key).catch(() => false);
    }
    async function initDataStorage(options = {}) {
      dataStorageKeys = Array.isArray(options.keys) ? options.keys.slice() : [];
      if (options.historyKey) historyStorageKey = options.historyKey;
      const withTimeout = (promise) => Promise.race([
        promise,
        new Promise((resolve) => setTimeout(() => resolve(null), 3000))
      ]);
      for (const key of dataStorageKeys) {
        let value = null;
        try { value = await withTimeout(idbGet(key)); } catch (_) { value = null; }
        if (value === null || value === undefined) {
          try { value = localStorage.getItem(key); } catch (_) { value = null; }
          if (value !== null && value !== undefined) {
            storageCache[key] = value;
            idbSet(key, value).catch(() => {});
          }
        } else {
          storageCache[key] = value;
        }
      }
      if (storageChannel) {
        storageChannel.onmessage = (event) => {
          const data = event && event.data;
          if (!data || data.tabId === storageTabId) return;
          idbGet(data.key).then((value) => {
            if (value !== null && value !== undefined) storageCache[data.key] = value;
            if (hooks.onExternalStorageChange) {
              hooks.onExternalStorageChange({ key: data.key, refreshHistory: data.key === historyStorageKey });
            }
          }).catch(() => {});
        };
      }
      env.addEventListener("storage", (event) => {
        if (event.key && dataStorageKeys.includes(event.key) && hooks.onExternalStorageChange) {
          hooks.onExternalStorageChange({ key: event.key, refreshHistory: false });
        }
      });
    }

    return {
      kind: "browser-indexeddb",
      init: initDataStorage,
      get: storageGet,
      set: storageSet,
      remove: storageRemove
    };
  }

  function createAuthAdapter(hooks = {}, env = global) {
    const document = env.document;
    const localStorage = env.localStorage;
    const sessionStorage = env.sessionStorage;
    const btoa = env.btoa ? env.btoa.bind(env) : global.btoa;
    const atob = env.atob ? env.atob.bind(env) : global.atob;
    const setTimeout = env.setTimeout ? env.setTimeout.bind(env) : global.setTimeout;
    const clearTimeout = env.clearTimeout ? env.clearTimeout.bind(env) : global.clearTimeout;
    const $ = (id) => document.getElementById(id);
    const authState = {
      authRole: null,
      authExpiresAt: 0,
      lastActivityAt: 0,
      inactivityTimer: null,
      authSessionTimer: null
    };
    /* Autenticação local e perfis de acesso
       As senhas não ficam no código nem em texto claro no navegador. O
       verificador local usa PBKDF2-HMAC-SHA256 com salt aleatório por
       perfil. Isto protege contra uso casual da interface; não transforma
       o localStorage em cofre: quem tem acesso técnico ao perfil do
       navegador ainda pode ler os dados financeiros gravados localmente. */
    const AUTH_PBKDF2_ITERATIONS = 210000;
    const AUTH_MIN_PASSWORD_LENGTH = 8;
    const AUTH_MAX_PASSWORD_LENGTH = 256;

    function bytesToBase64(bytes) {
      let binary = "";
      const chunkSize = 0x8000;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
      }
      return btoa(binary);
    }

    function base64ToBytes(value) {
      if (typeof value !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) {
        throw new Error("Valor base64 inválido.");
      }
      const binary = atob(value);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return bytes;
    }

    function constantTimeEqualBytes(left, right) {
      if (!(left instanceof Uint8Array) || !(right instanceof Uint8Array)) return false;
      let difference = left.length ^ right.length;
      const length = Math.max(left.length, right.length);
      for (let i = 0; i < length; i += 1) {
        difference |= (left[i] || 0) ^ (right[i] || 0);
      }
      return difference === 0;
    }

    function requireWebCrypto() {
      if (!env.crypto || !env.crypto.subtle || typeof env.crypto.getRandomValues !== "function") {
        throw new Error("Este navegador/contexto não oferece WebCrypto. Abra o LevFin por HTTPS ou localhost para definir e verificar as senhas com segurança.");
      }
      return env.crypto;
    }

    function randomBytes(length) {
      const bytes = new Uint8Array(length);
      requireWebCrypto().getRandomValues(bytes);
      return bytes;
    }

    async function derivePasswordVerifier(password, salt, iterations) {
      const cryptoApi = requireWebCrypto();
      const keyMaterial = await cryptoApi.subtle.importKey(
        "raw",
        new TextEncoder().encode(String(password)),
        "PBKDF2",
        false,
        ["deriveBits"]
      );
      const bits = await cryptoApi.subtle.deriveBits(
        { name: "PBKDF2", hash: "SHA-256", salt, iterations },
        keyMaterial,
        256
      );
      return new Uint8Array(bits);
    }

    async function createPasswordRecord(password) {
      const salt = randomBytes(16);
      const verifier = await derivePasswordVerifier(password, salt, AUTH_PBKDF2_ITERATIONS);
      return {
        algorithm: "PBKDF2-HMAC-SHA256",
        iterations: AUTH_PBKDF2_ITERATIONS,
        salt: bytesToBase64(salt),
        verifier: bytesToBase64(verifier)
      };
    }

    function isValidPasswordRecord(record) {
      if (!record || typeof record !== "object") return false;
      if (record.algorithm !== "PBKDF2-HMAC-SHA256") return false;
      if (!Number.isInteger(record.iterations) || record.iterations < 100000 || record.iterations > 1000000) return false;
      try {
        const salt = base64ToBytes(record.salt);
        const verifier = base64ToBytes(record.verifier);
        return salt.length >= 16 && salt.length <= 64 && verifier.length === 32;
      } catch (_) {
        return false;
      }
    }

    async function verifyPasswordRecord(password, record) {
      if (!isValidPasswordRecord(record)) return false;
      const salt = base64ToBytes(record.salt);
      const expected = base64ToBytes(record.verifier);
      const actual = await derivePasswordVerifier(password, salt, record.iterations);
      return constantTimeEqualBytes(actual, expected);
    }

    function validateNewPasswordPair(masterPassword, operationalPassword) {
      const master = String(masterPassword || "");
      const operational = String(operationalPassword || "");
      if (master.length < AUTH_MIN_PASSWORD_LENGTH || operational.length < AUTH_MIN_PASSWORD_LENGTH) {
        return `As senhas Master e Operacional devem ter pelo menos ${AUTH_MIN_PASSWORD_LENGTH} caracteres.`;
      }
      if (master.length > AUTH_MAX_PASSWORD_LENGTH || operational.length > AUTH_MAX_PASSWORD_LENGTH) {
        return `As senhas devem ter no máximo ${AUTH_MAX_PASSWORD_LENGTH} caracteres.`;
      }
      if (master === operational) return "A senha Master e a senha Operacional devem ser diferentes.";
      return "";
    }

    function readAuthCredentials() {
      try {
        const parsed = JSON.parse(localStorage.getItem(AUTH_CREDENTIALS_KEY) || "null");
        if (!parsed || parsed.version !== 1) return null;
        if (!isValidPasswordRecord(parsed.master) || !isValidPasswordRecord(parsed.operational)) return null;
        return parsed;
      } catch (_) {
        return null;
      }
    }

    function writeAuthCredentials(credentials) {
      localStorage.setItem(AUTH_CREDENTIALS_KEY, JSON.stringify(credentials));
    }

    function hasAuthCredentials() {
      return Boolean(readAuthCredentials());
    }

    function readAuthAttempts() {
      try {
        const parsed = JSON.parse(localStorage.getItem(AUTH_ATTEMPTS_KEY) || "null");
        if (!parsed || typeof parsed !== "object") return { failures: 0, lockedUntil: 0 };
        return {
          failures: Number.isInteger(parsed.failures) && parsed.failures > 0 ? parsed.failures : 0,
          lockedUntil: Number.isFinite(parsed.lockedUntil) && parsed.lockedUntil > 0 ? parsed.lockedUntil : 0
        };
      } catch (_) {
        return { failures: 0, lockedUntil: 0 };
      }
    }

    function writeAuthAttempts(attempts) {
      localStorage.setItem(AUTH_ATTEMPTS_KEY, JSON.stringify(attempts));
    }

    function clearAuthAttempts() {
      localStorage.removeItem(AUTH_ATTEMPTS_KEY);
    }

    function authLockRemainingMs(now = Date.now()) {
      return Math.max(0, readAuthAttempts().lockedUntil - now);
    }

    function registerFailedAuthAttempt(now = Date.now()) {
      const attempts = readAuthAttempts();
      if (attempts.lockedUntil > now) return attempts;
      attempts.failures += 1;
      if (attempts.failures >= 5) {
        const exponent = Math.min(attempts.failures - 5, 5);
        const waitMs = Math.min(30 * 1000 * (2 ** exponent), 15 * 60 * 1000);
        attempts.lockedUntil = now + waitMs;
      } else {
        attempts.lockedUntil = 0;
      }
      writeAuthAttempts(attempts);
      return attempts;
    }

    function createAuthSession(role) {
      if (role !== "master" && role !== "operational") throw new Error("Perfil de acesso inválido.");
      const now = Date.now();
      const session = {
        version: 1,
        role,
        token: bytesToBase64(randomBytes(32)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, ""),
        issuedAt: now,
        expiresAt: now + AUTH_SESSION_TTL_MS
      };
      sessionStorage.setItem(APP_SESSION_AUTH_KEY, JSON.stringify(session));
      authState.authRole = role;
      authState.authExpiresAt = session.expiresAt;
      authState.lastActivityAt = now;
      scheduleAuthTimers();
      return session;
    }

    function readAuthSession() {
      try {
        const session = JSON.parse(sessionStorage.getItem(APP_SESSION_AUTH_KEY) || "null");
        const now = Date.now();
        if (!session || session.version !== 1) return null;
        if (session.role !== "master" && session.role !== "operational") return null;
        if (typeof session.token !== "string" || !/^[A-Za-z0-9_-]{40,}$/.test(session.token)) return null;
        if (!Number.isFinite(session.issuedAt) || !Number.isFinite(session.expiresAt)) return null;
        if (session.expiresAt <= now || session.expiresAt > now + AUTH_SESSION_TTL_MS + 60 * 1000) return null;
        if (session.issuedAt > now + 60 * 1000 || session.expiresAt <= session.issuedAt) return null;
        return session;
      } catch (_) {
        return null;
      }
    }

    function syncAuthStateFromSession() {
      const session = readAuthSession();
      if (!session) {
        authState.authRole = null;
        authState.authExpiresAt = 0;
        authState.isAppUnlocked = false;
        authState.historyUnlocked = false;
        authState.settingsUnlocked = false;
        return null;
      }
      authState.authRole = session.role;
      authState.authExpiresAt = session.expiresAt;
      authState.isAppUnlocked = true;
      authState.historyUnlocked = true;
      authState.settingsUnlocked = session.role === "master";
      if (!authState.lastActivityAt) authState.lastActivityAt = Date.now();
      return session;
    }

    function currentAuthRole() {
      if (authState.authRole && authState.authExpiresAt > Date.now()) return authState.authRole;
      const session = syncAuthStateFromSession();
      return session ? session.role : null;
    }

    function isMasterAuthenticated() {
      return currentAuthRole() === "master";
    }

    function isOperationalAuthenticated() {
      return currentAuthRole() === "operational";
    }

    function isSystemAuthenticated() {
      return Boolean(currentAuthRole());
    }

    function clearAuthSession() {
      sessionStorage.removeItem(APP_SESSION_AUTH_KEY);
      authState.authRole = null;
      authState.authExpiresAt = 0;
      authState.lastActivityAt = 0;
      authState.isAppUnlocked = false;
      authState.historyUnlocked = false;
      authState.settingsUnlocked = false;
      if (authState.inactivityTimer) clearTimeout(authState.inactivityTimer);
      if (authState.authSessionTimer) clearTimeout(authState.authSessionTimer);
      authState.inactivityTimer = null;
      authState.authSessionTimer = null;
    }

    function scheduleAuthTimers() {
      if (authState.inactivityTimer) clearTimeout(authState.inactivityTimer);
      if (authState.authSessionTimer) clearTimeout(authState.authSessionTimer);
      if (!authState.authRole) return;

      const sessionRemaining = authState.authExpiresAt - Date.now();
      if (sessionRemaining <= 0) {
        lockApp("Sessão expirada. Desbloqueie novamente.");
        return;
      }
      authState.authSessionTimer = setTimeout(() => {
        lockApp("Sessão expirada. Desbloqueie novamente.");
      }, Math.min(sessionRemaining, 2147483647));

      const checkInactivity = () => {
        if (!authState.authRole) return;
        const idleFor = Date.now() - (authState.lastActivityAt || Date.now());
        const remaining = AUTH_INACTIVITY_MS - idleFor;
        if (remaining <= 0) {
          lockApp("Sistema bloqueado por inatividade.");
          return;
        }
        authState.inactivityTimer = setTimeout(checkInactivity, Math.min(remaining, 60 * 1000));
      };
      authState.inactivityTimer = setTimeout(checkInactivity, Math.min(AUTH_INACTIVITY_MS, 60 * 1000));
    }

    function markAuthActivity() {
      if (!authState.authRole) return;
      if (authState.authExpiresAt <= Date.now()) {
        lockApp("Sessão expirada. Desbloqueie novamente.");
        return;
      }
      authState.lastActivityAt = Date.now();
    }

    let authActivityTrackingStarted = false;
    function startAuthActivityTracking() {
      if (authActivityTrackingStarted) return;
      authActivityTrackingStarted = true;
      ["pointerdown", "keydown", "input", "touchstart"].forEach((eventName) => {
        document.addEventListener(eventName, markAuthActivity, { passive: true });
      });
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) markAuthActivity();
      });
    }

    function setLockError(message) {
      const errEl = $("appLockError");
      if (!errEl) return;
      errEl.textContent = message || "";
      errEl.classList.toggle("hidden", !message);
    }

    function clearLockPasswordFields() {
      [
        "appLockPasswordInput",
        "setupMasterPasswordInput",
        "setupMasterPasswordConfirmInput",
        "setupOperationalPasswordInput",
        "setupOperationalPasswordConfirmInput"
      ].forEach((id) => {
        const input = $(id);
        if (input) input.value = "";
      });
    }

    function updateLockMode() {
      const setupMode = !hasAuthCredentials();
      const title = $("appLockTitle");
      const subtitle = $("appLockSubtitle");
      const loginFields = $("appLockLoginFields");
      const setupFields = $("appLockSetupFields");
      const button = $("appUnlockBtn");
      if (title) title.textContent = setupMode ? "Definir senhas de acesso — LevFin" : "Acesso Protegido — LevFin";
      if (subtitle) {
        subtitle.textContent = setupMode
          ? "Primeiro acesso após a atualização de segurança: defina uma senha Master e uma senha Operacional novas. Elas não ficam gravadas em texto claro."
          : "Digite a senha Master ou Operacional para desbloquear o sistema.";
      }
      if (loginFields) loginFields.classList.toggle("hidden", setupMode);
      if (setupFields) setupFields.classList.toggle("hidden", !setupMode);
      if (button) button.textContent = setupMode ? "Definir senhas e entrar" : "Desbloquear Sistema";
      try {
        requireWebCrypto();
        if (button) button.disabled = false;
      } catch (error) {
        if (button) button.disabled = true;
        setLockError(error.message);
      }
      return setupMode;
    }

    function applySystemLockUI(locked) {
      document.body.classList.toggle("app-locked", locked);
      const overlay = $("appLockOverlay");
      const protectedElements = [
        document.querySelector("main.shell"),
        document.querySelector(".app-footer"),
        $("pdfDialog"),
        $("addPaymentDateDialog")
      ].filter(Boolean);

      if (locked) {
        updateLockMode();
        if (overlay) {
          overlay.classList.remove("hidden");
          overlay.removeAttribute("aria-hidden");
        }
        protectedElements.forEach((element) => {
          element.setAttribute("aria-hidden", "true");
          element.inert = true;
        });
        clearLockPasswordFields();
        const firstInput = hasAuthCredentials() ? $("appLockPasswordInput") : $("setupMasterPasswordInput");
        if (firstInput) setTimeout(() => firstInput.focus(), 50);
        return;
      }

      protectedElements.forEach((element) => {
        element.removeAttribute("aria-hidden");
        element.inert = false;
      });
      if (overlay) {
        overlay.classList.add("hidden");
        overlay.setAttribute("aria-hidden", "true");
      }
      clearLockPasswordFields();
      setLockError("");
    }

    function lockApp(message) {
      clearAuthSession();
      applySystemLockUI(true);
      if (hooks.onLocked) hooks.onLocked(message);
    }

    function completeAuthentication(role, message) {
      createAuthSession(role);
      applySystemLockUI(false);
      if (hooks.onAuthenticated) hooks.onAuthenticated(role, message);
    }

    async function setupInitialPasswords() {
      if (hasAuthCredentials()) {
        updateLockMode();
        throw new Error("As senhas já foram definidas. Desbloqueie com a senha Master ou Operacional.");
      }
      const master = $("setupMasterPasswordInput")?.value || "";
      const masterConfirm = $("setupMasterPasswordConfirmInput")?.value || "";
      const operational = $("setupOperationalPasswordInput")?.value || "";
      const operationalConfirm = $("setupOperationalPasswordConfirmInput")?.value || "";
      const validationError = validateNewPasswordPair(master, operational);
      if (validationError) throw new Error(validationError);
      if (master !== masterConfirm) throw new Error("A confirmação da senha Master não confere.");
      if (operational !== operationalConfirm) throw new Error("A confirmação da senha Operacional não confere.");

      const [masterRecord, operationalRecord] = await Promise.all([
        createPasswordRecord(master),
        createPasswordRecord(operational)
      ]);
      writeAuthCredentials({
        version: 1,
        createdAt: new Date().toISOString(),
        master: masterRecord,
        operational: operationalRecord
      });
      clearAuthAttempts();
      completeAuthentication("master", "Senhas definidas. Acesso Master liberado.");
    }

    async function unlockSystemAccess() {
      setLockError("");
      if (!hasAuthCredentials()) {
        await setupInitialPasswords();
        return;
      }

      const remainingMs = authLockRemainingMs();
      if (remainingMs > 0) {
        throw new Error(`Muitas tentativas incorretas. Aguarde ${Math.ceil(remainingMs / 1000)} segundo(s) e tente novamente.`);
      }

      const passInput = $("appLockPasswordInput");
      const value = passInput ? passInput.value : "";
      if (!value) throw new Error("Digite a senha de acesso.");

      const credentials = readAuthCredentials();
      const [isMaster, isOperational] = await Promise.all([
        verifyPasswordRecord(value, credentials.master),
        verifyPasswordRecord(value, credentials.operational)
      ]);

      if (!isMaster && !isOperational) {
        const attempts = registerFailedAuthAttempt();
        const waitMs = Math.max(0, attempts.lockedUntil - Date.now());
        if (passInput) {
          passInput.value = "";
          passInput.focus();
        }
        throw new Error(waitMs > 0
          ? `Senha incorreta. Aguarde ${Math.ceil(waitMs / 1000)} segundo(s) antes de tentar novamente.`
          : "Senha incorreta. Tente novamente.");
      }

      clearAuthAttempts();
      completeAuthentication(
        isMaster ? "master" : "operational",
        isMaster ? "Acesso Master liberado (Total + Configurações)!" : "Acesso Operacional liberado (Manuseio do site)!"
      );
    }

    function setupSystemLock() {
      const form = $("appLockForm");
      if (form && !form.dataset.authBound) {
        form.dataset.authBound = "true";
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          unlockSystemAccess().catch((error) => setLockError(error instanceof Error ? error.message : "Não foi possível desbloquear."));
        });
      }
      startAuthActivityTracking();
      const session = syncAuthStateFromSession();
      if (session && hasAuthCredentials()) {
        authState.lastActivityAt = Date.now();
        scheduleAuthTimers();
        applySystemLockUI(false);
      } else {
        clearAuthSession();
        applySystemLockUI(true);
      }
    }

    function requireHistoryAccess() {
      if (!isSystemAuthenticated()) {
        applySystemLockUI(true);
        throw new Error("Desbloqueie o sistema para acessar esta função.");
      }
    }

    function requireMasterAccess(actionLabel = "esta função") {
      if (isMasterAuthenticated()) return;
      if (isOperationalAuthenticated()) {
        throw new Error(`Somente o perfil Master pode acessar ${actionLabel}.`);
      }
      applySystemLockUI(true);
      throw new Error("Desbloqueie o sistema com a senha Master para acessar esta função.");
    }

    async function changeAccessPasswords() {
      requireMasterAccess("a troca de senhas");
      const current = $("changeCurrentMasterPasswordInput")?.value || "";
      const newMaster = $("changeMasterPasswordInput")?.value || "";
      const newMasterConfirm = $("changeMasterPasswordConfirmInput")?.value || "";
      const newOperational = $("changeOperationalPasswordInput")?.value || "";
      const newOperationalConfirm = $("changeOperationalPasswordConfirmInput")?.value || "";
      if (!current) throw new Error("Informe a senha Master atual.");
      if (!newMaster && !newOperational) throw new Error("Informe uma nova senha Master, uma nova senha Operacional ou as duas.");
      if (newMaster && newMaster !== newMasterConfirm) throw new Error("A confirmação da nova senha Master não confere.");
      if (newOperational && newOperational !== newOperationalConfirm) throw new Error("A confirmação da nova senha Operacional não confere.");

      const credentials = readAuthCredentials();
      if (!credentials) throw new Error("As senhas de acesso ainda não foram definidas.");
      if (!(await verifyPasswordRecord(current, credentials.master))) {
        throw new Error("Senha Master atual incorreta.");
      }

      // Quando só um perfil muda, o outro continua sendo o atual; por isso
      // a igualdade só pode ser conferida diretamente quando os dois são
      // informados. Nos demais casos, verificamos a nova senha contra o
      // verificador do perfil que permanece.
      if (newMaster && newOperational) {
        const validationError = validateNewPasswordPair(newMaster, newOperational);
        if (validationError) throw new Error(validationError);
      } else if (newMaster) {
        if (newMaster.length < AUTH_MIN_PASSWORD_LENGTH || newMaster.length > AUTH_MAX_PASSWORD_LENGTH) {
          throw new Error(`A nova senha Master deve ter entre ${AUTH_MIN_PASSWORD_LENGTH} e ${AUTH_MAX_PASSWORD_LENGTH} caracteres.`);
        }
        if (await verifyPasswordRecord(newMaster, credentials.operational)) {
          throw new Error("A senha Master e a senha Operacional devem ser diferentes.");
        }
      } else if (newOperational) {
        if (newOperational.length < AUTH_MIN_PASSWORD_LENGTH || newOperational.length > AUTH_MAX_PASSWORD_LENGTH) {
          throw new Error(`A nova senha Operacional deve ter entre ${AUTH_MIN_PASSWORD_LENGTH} e ${AUTH_MAX_PASSWORD_LENGTH} caracteres.`);
        }
        if (await verifyPasswordRecord(newOperational, credentials.master)) {
          throw new Error("A senha Master e a senha Operacional devem ser diferentes.");
        }
      }

      const updated = {
        ...credentials,
        updatedAt: new Date().toISOString(),
        master: newMaster ? await createPasswordRecord(newMaster) : credentials.master,
        operational: newOperational ? await createPasswordRecord(newOperational) : credentials.operational
      };
      writeAuthCredentials(updated);
      [
        "changeCurrentMasterPasswordInput",
        "changeMasterPasswordInput",
        "changeMasterPasswordConfirmInput",
        "changeOperationalPasswordInput",
        "changeOperationalPasswordConfirmInput"
      ].forEach((id) => { const input = $(id); if (input) input.value = ""; });
      clearAuthAttempts();
      createAuthSession("master");
      if (hooks.notify) hooks.notify("Senha(s) de acesso atualizada(s) com sucesso.");
    }

    function updateSettingsAccessUI() {
      const content = $("settingsContent");
      if (!content) return;
      const isMaster = isMasterAuthenticated();
      content.classList.toggle("hidden", !isMaster);
      let gate = $("settingsGate");
      if (!gate && content.parentElement) {
        gate = document.createElement("div");
        gate.id = "settingsGate";
        gate.className = "settings-gate";
        gate.innerHTML = `
          <div class="settings-gate-card">
            <div class="settings-gate-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg></div>
            <div class="settings-gate-body">
              <h4 class="settings-gate-title">Acesso às configurações</h4>
              <p class="settings-gate-description">Digite a senha Master de administrador para visualizar e editar as configurações do sistema.</p>
              <label class="settings-gate-label" for="settingsAccessPassword">Senha Master</label>
              <div class="settings-gate-row">
                <div class="password-field settings-gate-password">
                  <input id="settingsAccessPassword" type="password" placeholder="Digite a senha Master" autocomplete="current-password">
                  <button type="button" class="password-toggle" data-target="settingsAccessPassword" aria-label="Mostrar senha" title="Mostrar senha" aria-pressed="false"><svg class="icon-eye" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg><svg class="icon-eye-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/><line x1="3" y1="3" x2="21" y2="21"/></svg></button>
                </div>
                <button class="button primary" id="unlockSettingsBtn" type="button">Desbloquear</button>
              </div>
            </div>
          </div>`;
        content.parentElement.insertBefore(gate, content);
        $("unlockSettingsBtn").addEventListener("click", () => unlockSettingsAccess().catch((error) => { if (hooks.showError) hooks.showError(error); }));
        $("settingsAccessPassword").addEventListener("keydown", (e) => { if (e.key === "Enter") unlockSettingsAccess().catch((error) => { if (hooks.showError) hooks.showError(error); }); });
      }
      if (gate) gate.classList.toggle("hidden", isMaster);
      if (isMaster) {
        if (hooks.renderCompanySettingsFields) hooks.renderCompanySettingsFields();
        if (hooks.renderAppConfigSettings) hooks.renderAppConfigSettings();
      }
    }
    async function unlockSettingsAccess() {
      const input = $("settingsAccessPassword");
      const value = input ? input.value : "";
      if (!value) throw new Error("Digite a senha Master.");
      const remainingMs = authLockRemainingMs();
      if (remainingMs > 0) {
        throw new Error(`Muitas tentativas incorretas. Aguarde ${Math.ceil(remainingMs / 1000)} segundo(s) e tente novamente.`);
      }
      const credentials = readAuthCredentials();
      if (!credentials) {
        applySystemLockUI(true);
        throw new Error("Defina as senhas de acesso para continuar.");
      }
      if (!(await verifyPasswordRecord(value, credentials.master))) {
        const attempts = registerFailedAuthAttempt();
        const waitMs = Math.max(0, attempts.lockedUntil - Date.now());
        if (input) input.value = "";
        throw new Error(waitMs > 0
          ? `Senha Master incorreta. Aguarde ${Math.ceil(waitMs / 1000)} segundo(s) antes de tentar novamente.`
          : "Senha Master incorreta.");
      }
      clearAuthAttempts();
      if (input) input.value = "";
      completeAuthentication("master", "Configurações desbloqueadas com sucesso!");
    }
    function setupSettingsAccess() {
      const details = $("settingsDetails");
      if (!details) return;
      details.addEventListener("toggle", () => {
        if (details.open && !isMasterAuthenticated()) {
          updateSettingsAccessUI();
          setTimeout(() => { const i = $("settingsAccessPassword"); if (i) i.focus(); }, 0);
        } else {
          updateSettingsAccessUI();
        }
      });
      updateSettingsAccessUI();
    }


    function can(action) {
      if (action === "use") return isSystemAuthenticated();
      if (["admin", "close", "reopen", "export", "configure", "backup", "changePasswords"].includes(action)) {
        return isMasterAuthenticated();
      }
      return false;
    }
    function bindAuthControls() {
      const changeAccessPasswordsBtn = $("changeAccessPasswordsBtn");
      if (changeAccessPasswordsBtn && !changeAccessPasswordsBtn.dataset.authBound) {
        changeAccessPasswordsBtn.dataset.authBound = "true";
        changeAccessPasswordsBtn.addEventListener("click", () => {
          changeAccessPasswords().catch((error) => {
            if (hooks.showError) hooks.showError(error);
          });
        });
      }
    }
    return {
      kind: "pages-master-operational",
      adminLabel: "Master",
      role: currentAuthRole,
      can,
      requireUse: requireHistoryAccess,
      requireAdmin: requireMasterAccess,
      showLock: () => applySystemLockUI(true),
      lock: lockApp,
      setup: () => { setupSystemLock(); bindAuthControls(); },
      setupSettingsAccess,
      updateSettingsAccessUI,
      changePasswords: changeAccessPasswords
    };
  }

  function createDataSourceAdapter() {
    /* Pages: lançamento manual + OCR de print, empresas e saldo digitados
       na tela. No módulo do gestão, este adaptador é quem entregará
       parcelas, saldo e previsão vindos do que está lançado no gestão. */
    return {
      kind: "manual-ocr",
      capabilities: {
        manualEntry: true,
        ocrImport: true,
        externalParcels: false,
        externalBalance: false,
        externalForecast: false,
        manageCompanies: true
      },
      getCompaniesSeed: () => null,
      getDraftSeed: () => null,
      refreshDaySeed: async () => null
    };
  }

  function createShellAdapter(hooks = {}, env = global, auth = null) {
    const document = env.document;
    const localStorage = env.localStorage;
    const $ = (id) => document.getElementById(id);
    /* Alternar Modo Escuro */
    function initTheme() {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === "dark") {
        document.documentElement.setAttribute("data-theme", "dark");
      } else if (saved === "light") {
        document.documentElement.setAttribute("data-theme", "light");
      } else if (!saved && env.matchMedia && env.matchMedia("(prefers-color-scheme: light)").matches) {
        document.documentElement.setAttribute("data-theme", "light");
      } else if (!saved && env.matchMedia && env.matchMedia("(prefers-color-scheme: dark)").matches) {
        document.documentElement.setAttribute("data-theme", "dark");
      }
    }

    function syncThemeToggle() {
      const themeToggle = $("themeToggle");
      if (!themeToggle) return;
      const isDark = document.documentElement.getAttribute("data-theme") === "dark";
      themeToggle.setAttribute("aria-pressed", isDark ? "true" : "false");
      themeToggle.setAttribute("aria-label", isDark ? "Usar tema claro" : "Usar tema escuro");
      themeToggle.setAttribute("title", isDark ? "Usar tema claro" : "Usar tema escuro");
    }

    function toggleTheme() {
      const isDark = document.documentElement.getAttribute("data-theme") === "dark";
      const newTheme = isDark ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", newTheme);
      localStorage.setItem(THEME_KEY, newTheme);
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", newTheme === "dark" ? "#0c1613" : "#f0f4f1");
      syncThemeToggle();
    }

    function bindShellControls() {
      syncThemeToggle();
      const themeToggle = $("themeToggle");
      if (themeToggle && !themeToggle.dataset.shellBound) {
        themeToggle.dataset.shellBound = "true";
        themeToggle.addEventListener("click", toggleTheme);
      }
      const lockAppBtn = $("lockAppBtn");
      if (lockAppBtn && auth && !lockAppBtn.dataset.shellBound) {
        lockAppBtn.dataset.shellBound = "true";
        lockAppBtn.addEventListener("click", () => auth.lock("Sistema bloqueado."));
      }
      if (!document.documentElement.dataset.passwordToggleBound) {
        document.documentElement.dataset.passwordToggleBound = "true";
        document.addEventListener("click", (event) => {
          const btn = event.target.closest(".password-toggle");
          if (!btn) return;
          const input = document.getElementById(btn.dataset.target);
          if (!input) return;
          const show = input.type === "password";
          input.type = show ? "text" : "password";
          btn.setAttribute("aria-pressed", show ? "true" : "false");
          btn.setAttribute("aria-label", show ? "Ocultar senha" : "Mostrar senha");
          btn.setAttribute("title", show ? "Ocultar senha" : "Mostrar senha");
        });
      }
    }
    function registerServiceWorker() {
      if (!env.navigator || !("serviceWorker" in env.navigator)) return;
      const register = () => {
        env.navigator.serviceWorker.register("sw.js")
          .catch((err) => console.warn("Falha ao registrar o service worker:", err));
      };
      if (document.readyState === "complete") register();
      else env.addEventListener("load", register);
    }
    return {
      kind: "pages-pwa",
      initTheme,
      toggleTheme,
      bindShellControls,
      registerServiceWorker
    };
  }

  function createPagesAdapters(hooks = {}, env = global) {
    const storage = createStorageAdapter(hooks, env);
    const auth = createAuthAdapter(hooks, env);
    const dataSource = createDataSourceAdapter();
    const shell = createShellAdapter(hooks, env, auth);
    return { storage, auth, dataSource, shell };
  }

  const api = {
    createPagesAdapters,
    createStorageAdapter,
    createAuthAdapter,
    createDataSourceAdapter,
    createShellAdapter
  };
  global.LevFinPagesHost = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
