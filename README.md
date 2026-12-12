# LevFin — Levantamento Financeiro

O LevFin funciona como página local no navegador. Os dados do levantamento, o histórico e as configurações ficam no **localStorage deste navegador e desta origem** — não é IndexedDB e **não há sincronização automática entre computadores** nesta versão.

Cada navegador/origem mantém seus próprios dados. GitHub Pages, Live Server e XAMPP são origens diferentes e, portanto, têm armazenamentos separados. Para transportar dados, use **Baixar Backup JSON** e **Restaurar Backup JSON** com o perfil Master. O backup é um arquivo JSON **em texto claro, sem criptografia**: guarde em local privado e só restaure arquivos de fonte confiável.

## Senhas Master e Operacional

Na primeira abertura após a atualização de segurança, o LevFin pede para definir uma senha **Master** e uma senha **Operacional** novas, diferentes e com pelo menos 8 caracteres. Nenhuma senha vem embutida no código.

- **Master:** manuseio do sistema, configurações, empresas/bancos, backup e troca de senhas.
- **Operacional:** manuseio do levantamento, sem configurações, empresas/bancos ou backup.
- A troca posterior fica em **Configurações → Senhas de Acesso** e exige a senha Master atual.
- A sessão local expira em 12 horas e a tela bloqueia após 30 minutos de inatividade. Tentativas incorretas repetidas geram espera progressiva.

As senhas não são gravadas em texto claro: o navegador guarda verificadores PBKDF2-HMAC-SHA256 com salt aleatório por perfil. Mesmo assim, os dados financeiros locais continuam em texto claro no localStorage. A trava protege contra uso casual da interface; quem tem acesso técnico ao perfil do navegador pode ler os dados locais.

> As senhas antigas que estavam no código público devem ser consideradas comprometidas para sempre. Não as reutilize no LevFin nem em outro sistema.

## Uso no GitHub Pages ou Live Server

Publique/abre `index.html`, `app.js`, `styles.css`, `sw.js`, `manifest.webmanifest`, `icons/` e `por.traineddata`. O OCR carrega a biblioteca principal do Tesseract.js de uma CDN fixada por versão e SRI; por isso, importar print exige internet. O worker/core do OCR ainda vem da mesma CDN e não recebe SRI direto pela API atual da biblioteca.

Para a definição e verificação das senhas, abra por **HTTPS ou localhost**, onde o WebCrypto está disponível.

## API PHP/MySQL opcional

`api.php` e `schema.sql` são uma API opcional e **o frontend atual não a chama**. Ela não sincroniza os dados da página. Não publique a API se não for utilizá-la; se publicar, trate-a como serviço administrativo protegido.

Requisitos para usar a API:

- XAMPP/servidor com Apache, MySQL/MariaDB, PHP, `PDO` e `pdo_mysql`.
- Banco criado/migrado com `schema.sql` (faça backup antes em banco existente).
- `.env` privado fora da pasta pública, baseado em `.env.example`.
- `API_TOKEN` e `AUTH_SECRET` aleatórios, diferentes e com pelo menos 32 caracteres cada.
- HTTPS e firewall para qualquer acesso fora da máquina local.

Comportamento de segurança da API:

- O setup inicial (`POST /auth/setup`) sempre exige `Authorization: Bearer <API_TOKEN>` e senha do servidor com pelo menos 12 caracteres. Sem token forte configurado, o setup é recusado.
- O login (`POST /auth/login`) emite um token de sessão aleatório por login, válido por 12 horas. O servidor guarda somente um hash HMAC do token.
- `POST /auth/logout` revoga a sessão atual.
- `POST /auth/change-password`, com sessão válida e senha atual, troca a senha do servidor e revoga todas as sessões.
- Setup, login e troca de senha têm limite de tentativas por IP.
- Rotas de dados e `/health` exigem `API_TOKEN` ou uma sessão válida.
- O corpo JSON tem limite de 5 MB.

### XAMPP local

O ponto de entrada Apache em `C:\xampp\htdocs\levfin-api.php` carrega a API em `C:\xampp\levfin\api.php`. A pasta `C:\xampp\levfin` fica fora da raiz pública do Apache e contém o `.env` privado.

Se atualizar `api.php`, `schema.sql` ou `.env` no projeto, execute `deploy-xampp.ps1` para copiar as versões atuais para a pasta privada do XAMPP e atualizar o ponto de entrada. Depois, importe/migre `schema.sql` no phpMyAdmin e confira a API com uma requisição autenticada para `?path=%2Fhealth`; a resposta esperada é `{"ok":true,"database":"mysql"}`.

O usuário MySQL `levfin_app` deve ter somente as permissões necessárias no banco `levfin`. Nunca publique `.env`, `API_TOKEN`, `AUTH_SECRET` ou backups JSON.
