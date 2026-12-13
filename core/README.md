# Núcleo compartilhado do levantamento

Versão do núcleo: **1.1.0** · Versão do contrato de adaptadores: **1**

Este diretório é o levantamento em si, sem dono de hospedagem. Ele nasceu
para ser usado em dois lugares sem duplicar código:

- **GitHub Pages** (hoje): hospedeiro em `../host/pages/`, dados no
  navegador, lançamento manual/OCR, trava Master/Operacional.
- **Módulo Premium dentro do LevvFinn gestão** (etapa 2): o gestão
  hospeda estes mesmos arquivos; parcelas, saldo e previsão vêm do que
  está lançado no gestão e os dados vão para o banco de dados dele.

Regra da interligação: **melhoria nasce aqui, no Lev_Fin, e propaga para
o gestão; os dados de cada lado não se misturam.** O que o Thiago faz no
git fica no navegador; o que ele faz no gestão vai para o banco de dados.

## Arquivos

| Arquivo | Papel |
|---|---|
| `finance-core.js` | Regras puras: centavos inteiros, parser de moeda, regra do saldo, período, histórico semanal, normalização. Sem DOM. |
| `ocr-print.js` | Motor puro de leitura de print: acha a tabela pelo cabeçalho em qualquer imagem, extrai só o necessário e ignora o restante (regra do espaço incluída). Sem DOM; devolve linhas + diagnóstico. |
| `levantamento-app.js` | Estado e comportamento da tela: lançamentos, histórico/versões, virada do dia, OCR, WhatsApp, PDF, Excel/CSV, backup, desfazer. Expõe `LevantamentoCore.createApp({ root, createAdapters })`. |
| `levantamento.html` | Fragmento da tela (sem cabeçalho, trava, rodapé ou PWA). Tem um espaço que o hospedeiro pode preencher: `hostAuthSettings` (senhas, só no Pages). O hospedeiro também fornece `#notice` (avisos/desfazer) fora do fragmento. |
| `levantamento.css` | Estilo da tela e variáveis de cor do módulo. Ainda contém seletores da casca do Pages (topo, trava, rodapé); separá-los é limpeza futura, sem mudança visual. |

## Contrato de adaptadores

O hospedeiro entrega `createAdapters(hooks)` e devolve quatro adaptadores.
O núcleo valida a presença dos métodos e falha com mensagem clara se
faltar algum.

### `storage` — onde os dados moram

O núcleo grava sempre o mesmo formato (configurações, histórico com
versões e rascunho, em texto JSON) e não sabe o destino.

- `init({ keys, historyKey })` → `Promise`: prepara a leitura síncrona.
- `get(key)` → texto ou `null`.
- `set(key, value)` → `Promise<boolean>`.
- `remove(key)` → `Promise<boolean>`.

No Pages: IndexedDB `levfin-db` com espelho em localStorage e aviso de
outra aba. No gestão: API do gestão/MySQL, com a empresa da sessão.

### `auth` — quem pode fazer o quê

O núcleo só pergunta; quem responde é o hospedeiro.

- `can(action)`: ações `use`, `admin`, `close`, `reopen`, `export`,
  `configure`, `backup`, `changePasswords`.
- `requireUse()` / `requireAdmin(rotulo)`: lançam erro (e mostram a
  trava/login) quando não pode.
- `showLock()`, `setup()`, `setupSettingsAccess()`,
  `updateSettingsAccessUI()`.
- `adminLabel`: nome do perfil administrador na tela ("Master" no Pages).

No Pages: Master pode tudo; Operacional usa o levantamento sem
configurações, backup ou reabrir dia fechado. No gestão: usuários e
permissões do gestão, com o servidor respondendo 403 sem o módulo.

### `dataSource` — de onde vêm os dados do dia

- `kind` e `capabilities` (`manualEntry`, `ocrImport`,
  `externalParcels`, `externalBalance`, `externalForecast`,
  `manageCompanies` e, opcional, `ocrLangPath`: onde mora o
  `por.traineddata` do OCR — no gestão, dentro do submodule; sem ele,
  vale a base da página, como no Pages).
- `getCompaniesSeed()` → lista de empresas ou `null` (usa as
  configurações salvas).
- `getDraftSeed()` → rascunho inicial ou `null` (rascunho salvo/novo).
- `refreshDaySeed({ startDate, endDate, referenceTime, companyIndex })` →
  semente externa do período ou `null`. No gestão devolve parcelas a
  pagar/receber com `origemLancamentoId`, saldo realizado e previsão
  informativa das contas; o núcleo mescla sem duplicar, preserva
  autorização local e linha manual/OCR, e só aplica saldo divergente
  com confirmação do usuário.
- `settleExternalItem({ origemLancamentoId, tipo, acao, valorCents,
  metodoBaixa, conta })` → obrigatório quando `externalParcels` é
  verdadeiro. `acao` é `baixar` ou `estornar`; o hospedeiro confirma no
  servidor de forma idempotente e devolve `{ ok, jaBaixado, paidAtISO }`.
  O núcleo pede confirmação explícita antes e reverte a tela em erro.

No Pages: `manual-ocr`, sem semente externa e sem botão de atualizar —
comportamento inalterado. No gestão (etapa 3): parcelas a pagar/receber
do período (incluindo vencidas em aberto e quitadas do período), saldo e
previsão do gestão entram por aqui, com vínculo de origem
anti-duplicação e regra cabeça/filhas da Fatura - Cartão no servidor; a
baixa/estorno no levantamento só reflete no gestão com confirmação
explícita, permissão dupla, idempotência e auditoria.

### `shell` — casca do hospedeiro

- `initTheme()`, `toggleTheme()`, `bindShellControls()`,
  `registerServiceWorker()`.

No Pages: tema próprio, botão de bloquear, olhos de senha e PWA. No
gestão: casca/tema do gestão e `registerServiceWorker` sem efeito.

### Ganchos (`hooks`) do núcleo para o hospedeiro

`notify`, `showError`, `render`, `renderHistory`,
`renderCompanySettingsFields`, `renderAppConfigSettings`,
`onAuthenticated(role, message)`, `onLocked(message)`,
`onStorageFailure(error)` e
`onExternalStorageChange({ key, refreshHistory })`.

## Etapas 2–3 plugadas aqui

1. Submodule deste repositório dentro do LevvFinn, apontando para um
   commit exato; melhoria mergeada aqui gera PR draft lá trocando só o
   ponteiro (merge continua sendo aprovação do Thiago).
2. Módulo Premium `levantamento` no catálogo do Console Root, com
   ativação por empresa e preço próprio na mensalidade.
3. Adaptadores do gestão (armazenamento no banco, usuários/permissões,
   origem nas parcelas/saldo/previsão) sem tocar neste núcleo.
