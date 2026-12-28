# Propagação automática do núcleo para o gestão (etapa 4)

Melhoria feita e mergeada na `main` do **Lev_Fin** (Pages) migra
automaticamente para o módulo Levantamento dentro do **LevvFinn** (gestão).
"Automaticamente" quer dizer: o PR aparece pronto. **O merge continua
sendo aprovação do Thiago** — nada mergeia sozinho, porque é o gestão de
clientes que muda.

## Como funciona

1. Um merge (ou push) chega na `main` do Lev_Fin.
2. A Action `.github/workflows/propagar-nucleo-gestao.yml` roda os testes
   do núcleo (`node --test tests/*.test.mjs`). Se algum teste falhar, a
   propagação para e nenhum PR é aberto.
3. A Action lê o ponteiro atual do submodule `modules/levantamento/` na
   `main` do LevvFinn:
   - se o ponteiro já está no commit novo, não faz nada;
   - se já existe PR aberto para esse mesmo ponteiro, não duplica;
   - senão, cria a branch `atualizar-nucleo-levantamento-<commit>` no
     LevvFinn trocando **só o ponteiro gitlink** (modo 160000, nenhum
     arquivo do núcleo é copiado) e abre um **PR draft** com a versão do
     núcleo (antiga → nova), os commits que entram, o resultado dos
     testes e a conferência antes do merge.
4. PRs automáticos mais antigos ainda abertos são fechados como
   substituídos, porque o ponteiro novo já inclui tudo.
5. O Thiago revisa, confere no PC/XAMPP e mergeia quando aprovar.
   Rollback é reverter o PR do ponteiro: o módulo volta à versão
   anterior do núcleo sem tocar em dado nenhum.

Na **primeira execução** depois da ativação, se o ponteiro gitlink ainda
não existir na `main` do LevvFinn, a automação o registra apontando para
a `main` atual do Lev_Fin — é o mesmo registro que antes era um passo
local manual, agora feito pelo PR automático.

## Ativação — uma única vez, só o Thiago (uns 5 minutos)

A Action roda neste repositório (Lev_Fin, público) e precisa escrever em
outro repositório (LevvFinn). Para isso ela usa um token de acesso
limitado, guardado como **segredo do GitHub** — nunca no código, nunca no
chat.

1. No GitHub, clique na sua foto (canto superior direito) →
   **Settings** → **Developer settings** → **Personal access tokens** →
   **Fine-grained tokens** → **Generate new token**.
2. Preencha:
   - **Token name:** `propagacao-levfin-gestao` (ou outro nome que você
     reconheça depois);
   - **Expiration:** escolha um prazo (ex.: 1 ano). Quando vencer, a
     propagação para de abrir PR e basta gerar outro token e repetir o
     passo 4;
   - **Repository access:** **Only select repositories** → selecione
     **somente `LevvFinn`**;
   - **Permissions → Repository permissions:** **Contents: Read and
     write** e **Pull requests: Read and write** (Metadata: Read-only já
     vem marcada). Nada além disso.
3. Clique em **Generate token** e copie o valor gerado (ele só aparece
   uma vez). Não cole esse valor no chat nem em arquivo nenhum.
4. Abra o repositório **Lev_Fin** → **Settings** → **Secrets and
   variables** → **Actions** → **New repository secret**:
   - **Name:** `LEVVFINN_PROPAGACAO_TOKEN`
   - **Secret:** cole o token copiado → **Add secret**.
5. Para testar sem esperar uma melhoria: Lev_Fin → aba **Actions** →
   **Propagar núcleo para o gestão** → **Run workflow**. Se o ponteiro do
   gestão estiver atrás (ou ainda não existir), um PR draft nasce no
   LevvFinn; se já estiver atualizado, a execução termina dizendo que
   nada havia a fazer.

Segredo de Actions não aparece em código, log nem PR, e pull requests de
outras pessoas não têm acesso a ele. A Action só dispara em push na
`main` deste repositório e em execução manual sua.

## Se a execução ficar vermelha (sem PR no gestão)

Primeiro confira se o segredo existe em **Repository secrets** com o
nome exato `LEVVFINN_PROPAGACAO_TOKEN`. Na execução #22, em
28/12/2026, ele ainda não existia — e a execução ficou vermelha porque
os testes do núcleo falharam antes da propagação: o teste da leitura
de imagem do código de barras estava no repositório, mas a
implementação tinha se perdido em rodadas seguintes e a expectativa de
cache estava antiga. Vermelho, sozinho, **não prova** que o token é
inválido: olhe o passo vermelho. Se os testes passarem e o passo de
acesso/push/PR falhar, aí sim o token não consegue trabalhar no
LevvFinn — vencido, revogado, criado para outro repositório ou sem uma
das duas permissões.

O passo vermelho nomeia a causa:

- **Token sem acesso ao LevvFinn** — o token não enxerga o repositório
  do gestão (vencido/revogado/outro repositório);
- **Token sem permissão de Pull requests** — enxerga, mas não lista PR;
- **Token sem permissão de escrita (Contents)** — lê, mas não empurra a
  branch do ponteiro.

Correção (só o Thiago, uns 5 minutos, sem mandar valor nenhum no chat):

1. Gere um token novo igual ao passo 1–3 da ativação acima:
   fine-grained, **Only select repositories → somente `LevvFinn`**,
   **Contents: Read and write** e **Pull requests: Read and write**,
   com prazo de validade que você controle (anote a data: quando
   vencer, a propagação volta a ficar vermelha do mesmo jeito).
2. No **Lev_Fin** → **Settings** → **Secrets and variables** →
   **Actions**, crie ou edite o segredo de repositório
   **`LEVVFINN_PROPAGACAO_TOKEN`** e cole o token novo (mesmo nome;
   não crie outro segredo nem segredo de ambiente).
3. **Actions** → **Propagar núcleo para o gestão** → **Run workflow**.
   Deu certo quando nasce um **PR draft** no LevvFinn trocando só o
   ponteiro `modules/levantamento` — execução verde sem PR e sem aviso
   de ponteiro já atualizado **não** é propagação provada.
4. Depois de confirmar o PR novo, revogue o token antigo em
   **Settings → Developer settings → Fine-grained tokens**.

Enquanto isso não for feito, melhoria do Lev_Fin **não** chega ao
módulo do gestão sozinha — o Pages segue atualizado, o gestão fica na
versão antiga do núcleo.

## Enquanto a ativação não for feita

Nada quebra: a cada merge na `main`, a Action roda os testes do núcleo e
termina com um aviso de que a propagação ainda não foi ativada, sem abrir
PR e sem marcar erro. Nesse meio-tempo, o ponteiro do submodule continua
sendo atualizado do jeito manual já documentado (registro local único e,
depois, a rodada que melhora o Pages entrega o PR do ponteiro no gestão).

## Regra de ouro da interligação

Melhoria do levantamento **só nasce neste repositório (Lev_Fin)**. Se um
dia algo for corrigido direto no gestão por urgência, a mesma correção
precisa voltar para cá na rodada seguinte — senão o próximo PR de
ponteiro apaga a correção sem avisar. Os dados continuam separados por
desenho: no Pages ficam no navegador; no gestão, no banco do gestão. O
que propaga é o código.

## Arquivo do workflow (conteúdo exato)

Se o arquivo `.github/workflows/propagar-nucleo-gestao.yml` ainda não
existir no repositório, crie-o com exatamente este conteúdo (pela
interface do GitHub: **Add file → Create new file**, caminho
`.github/workflows/propagar-nucleo-gestao.yml`, colar e commitar na
branch da rodada) — ou conceda a permissão **Workflows: Read and write**
ao aplicativo GitHub conectado e peça para reenviar. Depois que o
arquivo existir, esta seção é só referência; o que vale é o arquivo.

````yaml
name: Propagar núcleo para o gestão

# Etapa 4 da interligação Lev_Fin × LevvFinn.
# Melhoria mergeada na main do Lev_Fin gera um PR DRAFT no LevvFinn
# trocando só o ponteiro do submodule modules/levantamento/.
# O merge continua sendo aprovação do Thiago; nada mergeia sozinho.
# Ativação (uma única vez): docs/propagacao-gestao.md

on:
  push:
    branches: [main]
  workflow_dispatch:

# Este repositório só é lido. A escrita no LevvFinn usa o token
# guardado como segredo LEVVFINN_PROPAGACAO_TOKEN (ver a documentação).
permissions:
  contents: read

concurrency:
  group: propagar-nucleo-gestao
  cancel-in-progress: false

jobs:
  propagar:
    name: Testes do núcleo e PR de ponteiro no gestão
    runs-on: ubuntu-latest
    env:
      GESTAO_REPO: tfasilva/LevvFinn
      SUBMODULE_PATH: modules/levantamento
    steps:
      - name: Conferir se a propagação está ativada
        id: ativacao
        env:
          TOKEN: ${{ secrets.LEVVFINN_PROPAGACAO_TOKEN }}
        run: |
          if [ -z "$TOKEN" ]; then
            echo "ativo=false" >> "$GITHUB_OUTPUT"
            echo "::warning title=Propagação ainda não ativada::O segredo LEVVFINN_PROPAGACAO_TOKEN não existe neste repositório, então nenhum PR foi aberto no LevvFinn. Passo único de ativação: docs/propagacao-gestao.md"
          else
            echo "ativo=true" >> "$GITHUB_OUTPUT"
          fi

      - name: Baixar o Lev_Fin (histórico completo)
        uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - name: Preparar o Node
        uses: actions/setup-node@v4
        with:
          node-version: '20'

      - name: Rodar os testes do núcleo
        run: node --test tests/*.test.mjs

      # Diagnóstico nomeado (28/12/2026, execução #22 vermelha sem PR
      # nem branch no gestão): o segredo existe, então a falha está no
      # acesso do token ao LevvFinn. Este passo separa as causas em vez
      # de deixar um erro genérico no checkout/push/PR. Nunca imprime o
      # valor do token.
      - name: Conferir acesso do token ao gestão
        if: steps.ativacao.outputs.ativo == 'true'
        env:
          GH_TOKEN: ${{ secrets.LEVVFINN_PROPAGACAO_TOKEN }}
        run: |
          if ! gh api "repos/$GESTAO_REPO" --jq '.full_name' >/dev/null 2>&1; then
            echo "::error title=Token sem acesso ao LevvFinn::O segredo LEVVFINN_PROPAGACAO_TOKEN existe, mas o token não enxerga o repositório $GESTAO_REPO (vencido, revogado ou criado para outro repositório). Gere um fine-grained token novo só para o LevvFinn, com Contents: Read and write e Pull requests: Read and write, e atualize o segredo com o mesmo nome. Passo a passo: docs/propagacao-gestao.md (seção Se a execução ficar vermelha). Nunca cole o valor do token no chat."
            exit 1
          fi
          if ! gh pr list --repo "$GESTAO_REPO" --state open --limit 1 >/dev/null 2>&1; then
            echo "::error title=Token sem permissão de Pull requests::O token enxerga o $GESTAO_REPO, mas não consegue listar PRs. Gere um fine-grained token novo só para o LevvFinn, com Contents: Read and write e Pull requests: Read and write, e atualize o segredo LEVVFINN_PROPAGACAO_TOKEN. Passo a passo: docs/propagacao-gestao.md (seção Se a execução ficar vermelha)."
            exit 1
          fi
          echo "Token com acesso ao $GESTAO_REPO e permissão de PR conferidos."

      - name: Baixar o LevvFinn (gestão)
        if: steps.ativacao.outputs.ativo == 'true'
        uses: actions/checkout@v4
        with:
          repository: ${{ env.GESTAO_REPO }}
          token: ${{ secrets.LEVVFINN_PROPAGACAO_TOKEN }}
          path: gestao
          fetch-depth: 1

      - name: Abrir PR draft de ponteiro no gestão (sem duplicar)
        if: steps.ativacao.outputs.ativo == 'true'
        env:
          GH_TOKEN: ${{ secrets.LEVVFINN_PROPAGACAO_TOKEN }}
        run: |
          set -euo pipefail

          novo="$GITHUB_SHA"
          curto="${novo:0:7}"

          # Ponteiro atual do submodule na main do gestão (vazio se o
          # gitlink ainda não foi registrado — a primeira execução
          # desta automação registra o ponteiro).
          atual="$(git -C gestao ls-tree HEAD "$SUBMODULE_PATH" | awk '{print $3}')"

          if [ "$atual" = "$novo" ]; then
            echo "O ponteiro do gestão já está em $curto. Nada a fazer." >> "$GITHUB_STEP_SUMMARY"
            exit 0
          fi

          branch="atualizar-nucleo-levantamento-$curto"

          # Não duplicar: se já existe PR aberto para este ponteiro, para aqui.
          existente="$(gh pr list --repo "$GESTAO_REPO" --head "$branch" --state open --json url --jq '.[0].url // empty')"
          if [ -n "$existente" ]; then
            echo "Já existe PR aberto para o núcleo $curto: $existente" >> "$GITHUB_STEP_SUMMARY"
            exit 0
          fi

          # Versões legíveis do núcleo (core/README.md), antiga e nova.
          versao_nova="$(grep -m1 -oE 'Versão do núcleo: \*\*[0-9]+\.[0-9]+\.[0-9]+\*\*' core/README.md | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' || echo '')"
          versao_antiga=""
          if [ -n "$atual" ]; then
            versao_antiga="$(git show "$atual:core/README.md" 2>/dev/null | grep -m1 -oE 'Versão do núcleo: \*\*[0-9]+\.[0-9]+\.[0-9]+\*\*' | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' || echo '')"
          fi
          rotulo_novo="${versao_nova:-$curto}"
          rotulo_antigo="${versao_antiga:-${atual:0:7}}"
          [ -n "$atual" ] || rotulo_antigo="(sem ponteiro registrado)"

          # Resumo do que entra: commits do Lev_Fin desde o ponteiro atual.
          if [ -n "$atual" ] && git cat-file -e "$atual^{commit}" 2>/dev/null; then
            commits="$(git log --oneline --no-decorate -30 "$atual..$novo")"
          else
            commits="$(git log --oneline --no-decorate -1 "$novo")"
          fi

          # Branch de destino: se uma branch com esse nome já existe sem PR
          # aberto (ex.: PR fechado sem apagar a branch), usa um sufixo —
          # nunca força push por cima de trabalho existente.
          if git -C gestao ls-remote --exit-code --heads origin "$branch" >/dev/null 2>&1; then
            branch="$branch-$GITHUB_RUN_NUMBER"
          fi

          git -C gestao config user.name "github-actions[bot]"
          git -C gestao config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git -C gestao checkout -b "$branch"
          # Registra/atualiza só o ponteiro gitlink (modo 160000), sem
          # copiar nenhum arquivo do núcleo para dentro do gestão.
          git -C gestao update-index --add --cacheinfo "160000,$novo,$SUBMODULE_PATH"
          git -C gestao commit -m "Atualiza núcleo do levantamento para $rotulo_novo ($curto)"
          if ! git -C gestao push origin "$branch"; then
            echo "::error title=Token sem permissão de escrita (Contents)::O token lê o $GESTAO_REPO, mas não conseguiu empurrar a branch $branch. Gere um fine-grained token novo só para o LevvFinn, com Contents: Read and write e Pull requests: Read and write, e atualize o segredo LEVVFINN_PROPAGACAO_TOKEN. Passo a passo: docs/propagacao-gestao.md (seção Se a execução ficar vermelha)."
            exit 1
          fi

          corpo="$(mktemp)"
          {
            echo "## Atualização automática do núcleo do levantamento"
            echo
            echo "- Núcleo: **$rotulo_antigo → $rotulo_novo**"
            echo "- Ponteiro do submodule \`$SUBMODULE_PATH\`: \`${atual:-nenhum}\` → \`$novo\`"
            echo "- Testes do núcleo no Lev_Fin: passaram antes da abertura deste PR (ver a execução da Action)."
            echo
            echo "### Commits do Lev_Fin que entram"
            echo
            echo '```'
            echo "$commits"
            echo '```'
            echo
            echo "### Conferência antes do merge (Thiago)"
            echo
            echo "1. No PC/XAMPP, na pasta do LevvFinn: \`git pull\`, depois \`git submodule update --init\`."
            echo "2. Abrir o módulo Levantamento com **Ctrl+F5** e conferir a versão do núcleo no rodapé."
            echo "3. Conferência rápida: dia montado das parcelas, dois saldos nomeados, histórico semanal +/−."
            echo
            echo "Rollback: reverter este PR devolve o módulo à versão anterior do núcleo, sem tocar em dado nenhum."
            echo
            echo "Gerado pela Action \`Propagar núcleo para o gestão\` do Lev_Fin. O merge é aprovação do Thiago; nada mergeia sozinho."
          } > "$corpo"

          url="$(gh pr create --repo "$GESTAO_REPO" --base main --head "$branch" --draft \
            --title "Atualizar núcleo do levantamento para $rotulo_novo ($curto)" \
            --body-file "$corpo")"
          echo "PR draft aberto no gestão: $url" >> "$GITHUB_STEP_SUMMARY"

          # Fecha PRs automáticos mais antigos ainda abertos: o ponteiro
          # novo já inclui tudo o que eles traziam.
          gh pr list --repo "$GESTAO_REPO" --state open --json number,headRefName \
            --jq ".[] | select(.headRefName | startswith(\"atualizar-nucleo-levantamento-\")) | select(.headRefName != \"$branch\") | .number" \
          | while read -r numero; do
              [ -n "$numero" ] || continue
              gh pr close "$numero" --repo "$GESTAO_REPO" \
                --comment "Substituído por $url, que já traz o núcleo mais recente ($rotulo_novo). Nada foi mergeado automaticamente." || true
            done

      - name: Resumo da falha (o que conferir)
        if: failure()
        run: |
          {
            echo "## Propagação não concluída"
            echo
            echo "Nenhum PR de ponteiro foi aberto no LevvFinn nesta execução."
            echo "O passo vermelho acima nomeia a causa. Se for o token:"
            echo "1. Gere um fine-grained token novo só para o LevvFinn (Contents: Read and write + Pull requests: Read and write)."
            echo "2. Atualize o segredo LEVVFINN_PROPAGACAO_TOKEN neste repositório (Settings → Secrets and variables → Actions), sem colar o valor no chat."
            echo "3. Rode de novo: Actions → Propagar núcleo para o gestão → Run workflow."
            echo "Detalhe: docs/propagacao-gestao.md, seção Se a execução ficar vermelha."
          } >> "$GITHUB_STEP_SUMMARY"
````
