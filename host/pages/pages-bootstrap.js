/* LevFin — casca do hospedeiro GitHub Pages.
   Monta o fragmento do núcleo, injeta os blocos só do Pages, cria o app
   com os adaptadores do navegador e registra o service worker. */
(() => {
  "use strict";

  const VERSION_QUERY = "20261212-nucleo-compartilhado";
  const root = document.getElementById("levantamentoRoot");
  const shell = window.LevFinPagesHost.createShellAdapter({}, window, null);

  function insertHostTemplate(templateId, placeholderId) {
    const template = document.getElementById(templateId);
    const placeholder = document.getElementById(placeholderId);
    if (template && placeholder) {
      placeholder.replaceWith(template.content.cloneNode(true));
    }
  }

  function showBootstrapError(error) {
    console.error(error);
    const errorBox = document.getElementById("appLockError");
    if (errorBox) {
      errorBox.textContent = "Não foi possível carregar a tela do levantamento. Atualize a página com Ctrl+F5.";
      errorBox.classList.remove("hidden");
    }
  }

  async function startPagesHost() {
    shell.initTheme();
    shell.registerServiceWorker();
    try {
      const response = await fetch(`core/levantamento.html?v=${VERSION_QUERY}`);
      if (!response.ok) throw new Error(`Falha ao carregar core/levantamento.html (${response.status}).`);
      root.innerHTML = await response.text();
      insertHostTemplate("hostPrintsTemplate", "hostPrintsSection");
      insertHostTemplate("hostAuthSettingsTemplate", "hostAuthSettings");
      root.dataset.levantamentoCoreVersion = window.LevantamentoCore.version;
      const app = window.LevantamentoCore.createApp({
        root,
        createAdapters: (hooks) => window.LevFinPagesHost.createPagesAdapters(hooks, window)
      });
      app.adapters.shell.bindShellControls();
      app.start();
    } catch (error) {
      showBootstrapError(error);
    }
  }

  startPagesHost();
})();
