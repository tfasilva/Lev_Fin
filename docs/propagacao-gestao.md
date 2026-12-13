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
