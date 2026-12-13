# LevFin — Levantamento Financeiro

O LevFin é um site estático, pensado para GitHub Pages, e funciona no navegador. Os dados do levantamento, o histórico e as configurações ficam no **IndexedDB deste navegador e desta origem** (com migração automática dos dados antigos do localStorage e espelho de reserva) — **não há sincronização automática entre computadores** nesta versão.

Cada navegador/origem mantém seus próprios dados. GitHub Pages, Live Server e XAMPP são origens diferentes e, portanto, têm armazenamentos separados. Para transportar dados, use **Baixar Backup JSON** e **Restaurar Backup JSON** com o perfil Master. O backup é um arquivo JSON **em texto claro, sem criptografia**: guarde em local privado e só restaure arquivos de fonte confiável.

## Senhas Master e Operacional

Na primeira abertura após a atualização de segurança, o LevFin pede para definir uma senha **Master** e uma senha **Operacional** novas, diferentes e com pelo menos 8 caracteres. Nenhuma senha vem embutida no código.

- **Master:** manuseio do sistema, configurações, empresas/bancos, backup e troca de senhas.
- **Operacional:** manuseio do levantamento, sem configurações, empresas/bancos ou backup.
- A troca posterior fica em **Configurações → Senhas de Acesso** e exige a senha Master atual.
- A sessão local expira em 12 horas e a tela bloqueia após 30 minutos de inatividade. Tentativas incorretas repetidas geram espera progressiva.

As senhas não são gravadas em texto claro: o navegador guarda verificadores PBKDF2-HMAC-SHA256 com salt aleatório por perfil. Mesmo assim, os dados financeiros locais continuam em texto claro no navegador (IndexedDB/localStorage). A trava protege contra uso casual da interface; quem tem acesso técnico ao perfil do navegador pode ler os dados locais.

> As senhas antigas que estavam no código público devem ser consideradas comprometidas para sempre. Não as reutilize no LevFin nem em outro sistema.

## Uso no GitHub Pages ou Live Server

Publique/abre `index.html`, `core/`, `host/pages/`, `sw.js`, `manifest.webmanifest`, `assets/`, `icons/` e `por.traineddata`.

## Núcleo compartilhado e hospedeiro Pages

Desde a etapa 1 da interligação com o LevvFinn (gestão), o levantamento é **um núcleo, dois hospedeiros**:

- `core/finance-core.js` — regras puras de cálculo (centavos, saldo, período, histórico semanal).
- `core/levantamento-app.js` — estado, telas, histórico, virada do dia, OCR, WhatsApp, PDF, Excel, backup e desfazer. Não acessa diretamente o armazenamento do navegador, senhas, tema ou PWA.
- `core/levantamento.html` e `core/levantamento.css` — fragmento da tela e estilo do módulo.
- `host/pages/` — adaptadores só do GitHub Pages: IndexedDB/localStorage, trava Master/Operacional, origem manual/OCR, tema próprio e service worker.

O hospedeiro injeta adaptadores de **armazenamento**, **autenticação/papéis**, **origem dos dados** e **casca** (contrato em `core/README.md`). No Pages, os dados ficam no navegador. No módulo Premium dentro do gestão, os mesmos arquivos de `core/` são hospedados pelo gestão via submodule `modules/levantamento/`: parcelas, saldo e previsão vêm do que está lançado no gestão e os dados vão para o banco de dados dele. **O que propaga entre os lados é o código/melhorias; os dados de cada lado continuam separados.** Melhoria mergeada na `main` daqui gera automaticamente um PR draft no LevvFinn trocando só o ponteiro do submodule (o merge lá continua sendo aprovação do Thiago) — como funciona e o passo único de ativação estão em `docs/propagacao-gestao.md`. Regra de ouro: melhoria do levantamento só nasce neste repositório; correção feita direto no gestão por urgência precisa voltar para cá, senão o próximo PR de ponteiro a apaga. A identidade visual é a mesma do LevvFinn (gestão): o LevFin de levantamento é uma extensão do gestão e um módulo vendido dentro dele. O OCR carrega a biblioteca principal do Tesseract.js de uma CDN fixada por versão e SRI; por isso, importar print exige internet. O worker/core do OCR ainda vem da mesma CDN e não recebe SRI direto pela API atual da biblioteca.

Para a definição e verificação das senhas, abra por **HTTPS ou localhost**, onde o WebCrypto está disponível.

## Modelo de armazenamento

O LevFin é um site estático, pensado para GitHub Pages. Não há servidor, banco de dados remoto nem sincronização: os dados ficam no aparelho e no navegador de cada pessoa, separados por origem. Para levar os dados para outro navegador ou aparelho, exporte o backup JSON como Master e restaure no destino. Esse é o modelo escolhido para o projeto; backup/exportação é o caminho de transporte dos dados.

## Regra do saldo (Fase 2)

O campo é **"Saldo bancário atual (pagos já debitados)"**: informe o saldo do banco no momento da atualização. Pagamento já pago até essa hora não é subtraído de novo; pagamento em aberto subtrai; pagamento que vira pago **depois** da atualização continua considerado contra aquele saldo até a próxima atualização. Em todo lugar (tela, WhatsApp, observação, PDF e Excel) aparecem os dois números, iguais: **Saldo após pagamentos em aberto** (sem recebimentos) e **Saldo projetado com recebimentos** (com os recebimentos previstos). Valores são calculados em centavos inteiros e o período filtra os totais e o detalhe, incluindo vencimento em sábado/domingo.

## Histórico fechado e versões

Salvar cria uma **nova versão** do levantamento, sem sobrescrever o original; o rascunho é salvo automaticamente à parte e só entra no histórico ao clicar em Salvar. Ao virar o dia, o dia anterior é salvo no histórico/backup e a área de trabalho abre no dia atual. Quando ele passa **sem nenhuma pendência** (lançamento não pago ou recebimento não confirmado), sai do histórico ativo e aparece no topo **organizado por semana (segunda a domingo), fechado, só com o sintético** (totais congelados no fechamento); o botão **+** abre os detalhes daquele dia e o **−** fecha, sem interferir nos dados do dia atual nem dos futuros. Se ainda houver pendência, o dia anterior também sai da área de trabalho, mas **não é marcado como fechado**: continua ativo e visível no topo, com a quantidade de pendências. Reabrir um dia fechado para corrigir é ação explícita, só como Master, e gera uma nova versão.
