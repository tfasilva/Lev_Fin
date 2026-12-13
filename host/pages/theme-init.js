/* LevFin — tema antes da primeira pintura (hospedeiro Pages).
   Script externo curto carregado no <head>, sem defer: a CSP do
   index.html (script-src 'self') bloqueia script inline, então o
   data-theme é aplicado aqui, antes de o CSS pintar a tela — sem
   flash claro para quem usa o tema escuro. A chave é a mesma do
   adaptador de casca (host/pages/pages-adapters.js). */
(() => {
  "use strict";
  const THEME_KEY = "levfin_theme_v2";
  let theme = null;
  try {
    theme = window.localStorage.getItem(THEME_KEY);
  } catch (_) {
    theme = null;
  }
  if (theme !== "dark" && theme !== "light") {
    theme = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }
  document.documentElement.setAttribute("data-theme", theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "dark" ? "#0c1613" : "#f0f4f1");
})();
