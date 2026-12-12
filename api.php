<?php
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');
header('Cache-Control: no-store');

const MAX_JSON_BODY_BYTES = 5 * 1024 * 1024;
const SESSION_TTL_SECONDS = 12 * 60 * 60;
const AUTH_RATE_WINDOW_SECONDS = 15 * 60;
const AUTH_RATE_MAX_FAILURES = 10;

function respond(int $status, mixed $payload = null): never
{
    http_response_code($status);
    if ($payload !== null) {
        echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
    }
    exit;
}

function readEnvFile(string $file): array
{
    if (!is_readable($file)) {
        respond(500, ['error' => 'Arquivo .env do LevFin não encontrado ou sem permissão de leitura.']);
    }
    $values = [];
    foreach (file($file, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: [] as $line) {
        $line = trim($line);
        if ($line === '' || str_starts_with($line, '#') || !str_contains($line, '=')) continue;
        [$key, $value] = explode('=', $line, 2);
        $values[trim($key)] = trim(trim($value), "\"'");
    }
    return $values;
}

function jsonBody(): array
{
    $contentLength = isset($_SERVER['CONTENT_LENGTH']) ? (int)$_SERVER['CONTENT_LENGTH'] : 0;
    if ($contentLength > MAX_JSON_BODY_BYTES) {
        respond(413, ['error' => 'Corpo da requisição muito grande.']);
    }
    $raw = file_get_contents('php://input');
    if ($raw === false) respond(400, ['error' => 'Não foi possível ler o corpo da requisição.']);
    if (strlen($raw) > MAX_JSON_BODY_BYTES) {
        respond(413, ['error' => 'Corpo da requisição muito grande.']);
    }
    if (trim($raw) === '') return [];
    $data = json_decode($raw, true);
    if (!is_array($data)) respond(400, ['error' => 'Corpo JSON inválido.']);
    return $data;
}

function isValidDate(string $value): bool
{
    if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $value) !== 1) return false;
    [$year, $month, $day] = array_map('intval', explode('-', $value));
    return checkdate($month, $day, $year);
}

function validReport(array $report): bool
{
    if (!isset($report['startDate'], $report['endDate'], $report['companies'])) return false;
    if (!is_string($report['startDate']) || !isValidDate($report['startDate'])) return false;
    if (!is_string($report['endDate']) || !isValidDate($report['endDate'])) return false;
    $referenceTime = $report['referenceTime'] ?? '';
    if (!is_string($referenceTime) || ($referenceTime !== '' && preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $referenceTime) !== 1)) return false;
    if (!is_array($report['companies']) || count($report['companies']) < 1 || count($report['companies']) > 100) return false;
    foreach ($report['companies'] as $company) {
        if (!is_array($company)) return false;
        if (isset($company['payments']) && (!is_array($company['payments']) || count($company['payments']) > 10000)) return false;
        if (isset($company['receipts']) && (!is_array($company['receipts']) || count($company['receipts']) > 10000)) return false;
    }
    return true;
}

function formatReport(array $row): array
{
    $companies = is_array($row['companies'])
        ? $row['companies']
        : json_decode((string)$row['companies'], true, 512, JSON_THROW_ON_ERROR);
    $savedAt = str_replace(' ', 'T', (string)$row['saved_at']);
    return [
        'id' => (int)$row['id'],
        'startDate' => (string)$row['start_date'],
        'endDate' => (string)$row['end_date'],
        'referenceTime' => $row['reference_time'] ? substr((string)$row['reference_time'], 0, 5) : '',
        'companies' => $companies,
        'savedAt' => $savedAt . 'Z'
    ];
}

function isStrongSecret(string $value): bool
{
    if (strlen($value) < 32) return false;
    $lower = strtolower($value);
    foreach (['troque', 'exemplo', 'example', 'changeme', 'change-me', 'seu-token', 'your-token', 'placeholder', 'xxxx'] as $marker) {
        if (str_contains($lower, $marker)) return false;
    }
    return true;
}

function requireStrongApiConfiguration(string $apiToken, string $authSecret): void
{
    if (!isStrongSecret($apiToken) || !isStrongSecret($authSecret)) {
        respond(503, ['error' => 'API não configurada com segurança. Defina API_TOKEN e AUTH_SECRET fortes no .env privado.']);
    }
}

function bearerToken(string $authorization): string
{
    return str_starts_with($authorization, 'Bearer ') ? trim(substr($authorization, 7)) : '';
}

function clientIp(): string
{
    $ip = (string)($_SERVER['REMOTE_ADDR'] ?? '');
    return filter_var($ip, FILTER_VALIDATE_IP) ? $ip : 'unknown';
}

function pruneAuthAttempts(PDO $pdo): void
{
    $stmt = $pdo->prepare('DELETE FROM auth_attempts WHERE attempted_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? SECOND)');
    $stmt->bindValue(1, AUTH_RATE_WINDOW_SECONDS, PDO::PARAM_INT);
    $stmt->execute();
}

function enforceAuthRateLimit(PDO $pdo, string $action): void
{
    pruneAuthAttempts($pdo);
    $stmt = $pdo->prepare(
        'SELECT COUNT(*) AS failures,
                GREATEST(1, ? - TIMESTAMPDIFF(SECOND, MIN(attempted_at), UTC_TIMESTAMP())) AS retry_after
         FROM auth_attempts
         WHERE ip_address = ? AND action = ? AND success = 0
           AND attempted_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? SECOND)'
    );
    $stmt->bindValue(1, AUTH_RATE_WINDOW_SECONDS, PDO::PARAM_INT);
    $stmt->bindValue(2, clientIp());
    $stmt->bindValue(3, $action);
    $stmt->bindValue(4, AUTH_RATE_WINDOW_SECONDS, PDO::PARAM_INT);
    $stmt->execute();
    $row = $stmt->fetch();
    if ((int)($row['failures'] ?? 0) >= AUTH_RATE_MAX_FAILURES) {
        $retryAfter = max(1, (int)($row['retry_after'] ?? AUTH_RATE_WINDOW_SECONDS));
        header('Retry-After: ' . $retryAfter);
        respond(429, ['error' => 'Muitas tentativas. Aguarde antes de tentar novamente.', 'retryAfter' => $retryAfter]);
    }
}

function recordAuthAttempt(PDO $pdo, string $action, bool $success): void
{
    $stmt = $pdo->prepare('INSERT INTO auth_attempts (ip_address, action, success, attempted_at) VALUES (?, ?, ?, UTC_TIMESTAMP())');
    $stmt->execute([clientIp(), $action, $success ? 1 : 0]);
    if ($success) {
        $clear = $pdo->prepare('DELETE FROM auth_attempts WHERE ip_address = ? AND action = ? AND success = 0');
        $clear->execute([clientIp(), $action]);
    }
}

function sessionTokenHash(string $token, string $authSecret): string
{
    return hash_hmac('sha256', $token, $authSecret);
}

function issueSession(PDO $pdo, string $authSecret): array
{
    $cleanup = $pdo->prepare('DELETE FROM auth_sessions WHERE expires_at <= UTC_TIMESTAMP() OR revoked_at IS NOT NULL');
    $cleanup->execute();

    $token = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
    $expiresAt = time() + SESSION_TTL_SECONDS;
    $stmt = $pdo->prepare(
        'INSERT INTO auth_sessions (token_hash, created_at, expires_at, last_used_at, revoked_at)
         VALUES (?, UTC_TIMESTAMP(), FROM_UNIXTIME(?), UTC_TIMESTAMP(), NULL)'
    );
    $stmt->bindValue(1, sessionTokenHash($token, $authSecret));
    $stmt->bindValue(2, $expiresAt, PDO::PARAM_INT);
    $stmt->execute();

    return [
        'sessionToken' => $token,
        'expiresAt' => gmdate('Y-m-d\TH:i:s\Z', $expiresAt)
    ];
}

function authenticateSession(PDO $pdo, string $authorization, string $authSecret): ?string
{
    $token = bearerToken($authorization);
    if ($token === '' || strlen($token) < 40 || strlen($token) > 200) return null;
    $tokenHash = sessionTokenHash($token, $authSecret);
    $stmt = $pdo->prepare(
        'SELECT token_hash, last_used_at FROM auth_sessions
         WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP()'
    );
    $stmt->execute([$tokenHash]);
    $row = $stmt->fetch();
    if (!$row || !hash_equals((string)$row['token_hash'], $tokenHash)) return null;

    $lastUsed = strtotime((string)($row['last_used_at'] ?? '')) ?: 0;
    if ($lastUsed < time() - 300) {
        $touch = $pdo->prepare('UPDATE auth_sessions SET last_used_at = UTC_TIMESTAMP() WHERE token_hash = ?');
        $touch->execute([$tokenHash]);
    }
    return $tokenHash;
}

function revokeSession(PDO $pdo, string $tokenHash): void
{
    $stmt = $pdo->prepare('UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP() WHERE token_hash = ? AND revoked_at IS NULL');
    $stmt->execute([$tokenHash]);
}

function revokeAllSessions(PDO $pdo): void
{
    $pdo->exec('UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP() WHERE revoked_at IS NULL');
}

$env = readEnvFile(__DIR__ . DIRECTORY_SEPARATOR . '.env');
$configuredOrigins = array_filter(array_map('trim', explode(',', $env['WEB_ORIGIN'] ?? '')));
$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
$apiToken = (string)($env['API_TOKEN'] ?? '');
$authSecret = (string)($env['AUTH_SECRET'] ?? '');

// Permite requisições locais (localhost / 127.0.0.1 em qualquer porta) ou as origens configuradas em WEB_ORIGIN.
$isAllowedOrigin = false;
if ($origin !== '') {
    if (in_array($origin, $configuredOrigins, true)) {
        $isAllowedOrigin = true;
    } elseif (preg_match('/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i', $origin)) {
        $isAllowedOrigin = true;
    }
}

if ($isAllowedOrigin) {
    header('Access-Control-Allow-Origin: ' . $origin);
    header('Vary: Origin');
    header('Access-Control-Allow-Headers: Authorization, Content-Type');
    header('Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS');
}
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') {
    http_response_code($origin === '' || $isAllowedOrigin ? 204 : 403);
    exit;
}
if ($origin !== '' && !$isAllowedOrigin) {
    respond(403, ['error' => 'Origem não autorizada.']);
}

try {
    $host = $env['MYSQL_HOST'] ?? '127.0.0.1';
    $port = (int)($env['MYSQL_PORT'] ?? 3306);
    $database = $env['MYSQL_DATABASE'] ?? 'levfin';
    $dsn = "mysql:host={$host};port={$port};dbname={$database};charset=utf8mb4";
    $pdo = new PDO($dsn, $env['MYSQL_USER'] ?? '', $env['MYSQL_PASSWORD'] ?? '', [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false
    ]);
    $pdo->exec("SET time_zone = '+00:00'");

    $path = '/' . trim((string)($_GET['path'] ?? ''), '/');
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    $authorization = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    $providedBearer = bearerToken($authorization);
    $apiTokenValid = isStrongSecret($apiToken)
        && $providedBearer !== ''
        && hash_equals($apiToken, $providedBearer);

    $storedPasswordHash = $pdo->prepare('SELECT setting_value FROM settings WHERE setting_key = ?');
    $storedPasswordHash->execute(['authPasswordHash']);
    $passwordHash = $storedPasswordHash->fetchColumn();
    $isConfigured = is_string($passwordHash) && $passwordHash !== '';

    if ($path === '/auth/setup' && $method === 'POST') {
        requireStrongApiConfiguration($apiToken, $authSecret);
        enforceAuthRateLimit($pdo, 'setup');
        if (!$apiTokenValid) {
            recordAuthAttempt($pdo, 'setup', false);
            respond(401, ['error' => 'Token de acesso inválido.', 'authRequired' => true]);
        }
        if ($isConfigured) {
            respond(409, ['error' => 'A senha do servidor já foi configurada.']);
        }
        $body = jsonBody();
        $password = $body['password'] ?? '';
        if (!is_string($password) || strlen($password) < 12 || strlen($password) > 256) {
            recordAuthAttempt($pdo, 'setup', false);
            respond(400, ['error' => 'A senha do servidor deve ter entre 12 e 256 caracteres.']);
        }
        $hash = password_hash($password, PASSWORD_DEFAULT);
        try {
            // INSERT sem ON DUPLICATE KEY UPDATE: uma corrida no setup não sobrescreve a senha.
            $stmt = $pdo->prepare('INSERT INTO settings (setting_key, setting_value) VALUES (?, ?)');
            $stmt->execute(['authPasswordHash', $hash]);
        } catch (PDOException $error) {
            if ((string)$error->getCode() === '23000') {
                respond(409, ['error' => 'A senha do servidor já foi configurada.']);
            }
            throw $error;
        }
        recordAuthAttempt($pdo, 'setup', true);
        respond(201, ['configured' => true]);
    }

    if ($path === '/auth/login' && $method === 'POST') {
        requireStrongApiConfiguration($apiToken, $authSecret);
        enforceAuthRateLimit($pdo, 'login');
        $body = jsonBody();
        $password = $body['password'] ?? '';
        if (!is_string($password) || strlen($password) > 256 || !$isConfigured || !password_verify($password, $passwordHash)) {
            recordAuthAttempt($pdo, 'login', false);
            respond(401, ['error' => 'Senha inválida.']);
        }
        recordAuthAttempt($pdo, 'login', true);
        respond(200, issueSession($pdo, $authSecret));
    }

    $sessionTokenHash = null;
    if (!$apiTokenValid && isStrongSecret($authSecret)) {
        $sessionTokenHash = authenticateSession($pdo, $authorization, $authSecret);
    }
    $authorized = $apiTokenValid || $sessionTokenHash !== null;

    if ($path === '/auth/status' && $method === 'GET') {
        if (!$authorized) respond(401, ['error' => 'Autenticação necessária.', 'authRequired' => true]);
        respond(200, ['configured' => $isConfigured]);
    }

    if ($path === '/auth/logout' && $method === 'POST') {
        if ($sessionTokenHash === null) {
            respond(401, ['error' => 'Sessão inválida ou expirada.', 'authRequired' => true]);
        }
        revokeSession($pdo, $sessionTokenHash);
        respond(204);
    }

    if ($path === '/auth/change-password' && $method === 'POST') {
        requireStrongApiConfiguration($apiToken, $authSecret);
        if ($sessionTokenHash === null) {
            respond(401, ['error' => 'Sessão inválida ou expirada.', 'authRequired' => true]);
        }
        enforceAuthRateLimit($pdo, 'change-password');
        $body = jsonBody();
        $currentPassword = $body['currentPassword'] ?? '';
        $newPassword = $body['newPassword'] ?? '';
        if (!is_string($currentPassword) || strlen($currentPassword) > 256 || !$isConfigured || !password_verify($currentPassword, $passwordHash)) {
            recordAuthAttempt($pdo, 'change-password', false);
            respond(401, ['error' => 'Senha atual inválida.']);
        }
        if (!is_string($newPassword) || strlen($newPassword) < 12 || strlen($newPassword) > 256) {
            recordAuthAttempt($pdo, 'change-password', false);
            respond(400, ['error' => 'A nova senha do servidor deve ter entre 12 e 256 caracteres.']);
        }
        if (hash_equals($currentPassword, $newPassword)) {
            respond(400, ['error' => 'A nova senha deve ser diferente da senha atual.']);
        }

        $pdo->beginTransaction();
        try {
            $stmt = $pdo->prepare('UPDATE settings SET setting_value = ? WHERE setting_key = ?');
            $stmt->execute([password_hash($newPassword, PASSWORD_DEFAULT), 'authPasswordHash']);
            revokeAllSessions($pdo);
            $pdo->commit();
        } catch (Throwable $error) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            throw $error;
        }
        recordAuthAttempt($pdo, 'change-password', true);
        respond(200, ['changed' => true, 'sessionsRevoked' => true]);
    }

    if (!$authorized) {
        respond(401, ['error' => 'Autenticação necessária.', 'authRequired' => true]);
    }

    if ($path === '/health' && $method === 'GET') {
        $pdo->query('SELECT 1')->fetchColumn();
        respond(200, ['ok' => true, 'database' => 'mysql']);
    }

    if ($path === '/settings/company-names' && $method === 'GET') {
        $stmt = $pdo->prepare('SELECT setting_value FROM settings WHERE setting_key = ?');
        $stmt->execute(['companyNames']);
        $value = $stmt->fetchColumn();
        respond(200, $value === false ? null : json_decode((string)$value, true, 512, JSON_THROW_ON_ERROR));
    }

    if ($path === '/settings/company-names' && $method === 'PUT') {
        $names = jsonBody();
        if (array_values($names) !== $names || count($names) < 1 || count($names) > 100) {
            respond(400, ['error' => 'Informe entre 1 e 100 nomes de empresa.']);
        }
        $normalized = [];
        foreach ($names as $name) {
            if (!is_string($name) || mb_strlen(trim($name)) < 1 || mb_strlen($name) > 100) {
                respond(400, ['error' => 'Nome de empresa inválido.']);
            }
            $normalized[] = trim($name);
        }
        $stmt = $pdo->prepare('INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)');
        $stmt->execute(['companyNames', json_encode($normalized, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR)]);
        respond(200, $normalized);
    }

    if ($path === '/reports' && $method === 'GET') {
        $rows = $pdo->query('SELECT id, start_date, end_date, reference_time, companies, saved_at FROM reports ORDER BY saved_at DESC, id DESC')->fetchAll();
        respond(200, array_map('formatReport', $rows));
    }

    if (preg_match('#^/reports/(\d+)$#', $path, $match) === 1) {
        $id = (int)$match[1];
        if ($method === 'GET') {
            $stmt = $pdo->prepare('SELECT id, start_date, end_date, reference_time, companies, saved_at FROM reports WHERE id = ?');
            $stmt->execute([$id]);
            $row = $stmt->fetch();
            if (!$row) respond(404, ['error' => 'Levantamento não encontrado.']);
            respond(200, formatReport($row));
        }
        if ($method === 'PUT') {
            $report = jsonBody();
            if (!validReport($report)) respond(400, ['error' => 'Dados do levantamento inválidos.']);
            $savedAt = gmdate('Y-m-d H:i:s') . sprintf('.%03d', (int)((microtime(true) * 1000) % 1000));
            $stmt = $pdo->prepare('UPDATE reports SET start_date = ?, end_date = ?, reference_time = ?, companies = ?, saved_at = ? WHERE id = ?');
            $stmt->execute([$report['startDate'], $report['endDate'], ($report['referenceTime'] ?? '') ?: null, json_encode($report['companies'], JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR), $savedAt, $id]);
            if (!$stmt->rowCount()) {
                $check = $pdo->prepare('SELECT 1 FROM reports WHERE id = ?');
                $check->execute([$id]);
                if (!$check->fetchColumn()) respond(404, ['error' => 'Levantamento não encontrado.']);
            }
            respond(200, [...$report, 'id' => $id, 'savedAt' => str_replace(' ', 'T', $savedAt) . 'Z']);
        }
        if ($method === 'DELETE') {
            $stmt = $pdo->prepare('DELETE FROM reports WHERE id = ?');
            $stmt->execute([$id]);
            if (!$stmt->rowCount()) respond(404, ['error' => 'Levantamento não encontrado.']);
            respond(204);
        }
    }

    if ($path === '/reports' && $method === 'POST') {
        $report = jsonBody();
        if (!validReport($report)) respond(400, ['error' => 'Dados do levantamento inválidos.']);
        $savedAt = gmdate('Y-m-d H:i:s') . sprintf('.%03d', (int)((microtime(true) * 1000) % 1000));
        $stmt = $pdo->prepare('INSERT INTO reports (start_date, end_date, reference_time, companies, saved_at) VALUES (?, ?, ?, ?, ?)');
        $stmt->execute([$report['startDate'], $report['endDate'], ($report['referenceTime'] ?? '') ?: null, json_encode($report['companies'], JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR), $savedAt]);
        respond(201, [...$report, 'id' => (int)$pdo->lastInsertId(), 'savedAt' => str_replace(' ', 'T', $savedAt) . 'Z']);
    }

    respond(404, ['error' => 'Rota da API não encontrada.']);
} catch (Throwable $error) {
    error_log('LevFin API: ' . $error->getMessage());
    respond(500, ['error' => 'Falha ao acessar o servidor MySQL. Confira a configuração, a migração do schema e o log do Apache.']);
}
