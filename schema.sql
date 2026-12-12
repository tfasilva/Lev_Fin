CREATE DATABASE IF NOT EXISTS levfin
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE levfin;

CREATE TABLE IF NOT EXISTS reports (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  reference_time TIME NULL,
  companies JSON NOT NULL,
  saved_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_reports_saved_at (saved_at)
);

-- setting_value guarda tanto JSON (companyNames) quanto o hash da senha da
-- API. Hash não é JSON; por isso a coluna é TEXT.
CREATE TABLE IF NOT EXISTS settings (
  setting_key VARCHAR(100) NOT NULL,
  setting_value TEXT NOT NULL,
  PRIMARY KEY (setting_key)
);

-- Migração idempotente para bancos criados com a versão anterior do schema.
-- Faça backup antes de executar em um banco existente.
ALTER TABLE settings MODIFY setting_value TEXT NOT NULL;

CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash CHAR(64) NOT NULL,
  created_at DATETIME NOT NULL,
  expires_at DATETIME NOT NULL,
  last_used_at DATETIME NULL,
  revoked_at DATETIME NULL,
  PRIMARY KEY (token_hash),
  KEY idx_auth_sessions_expires_at (expires_at),
  KEY idx_auth_sessions_revoked_at (revoked_at)
);

CREATE TABLE IF NOT EXISTS auth_attempts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  ip_address VARCHAR(45) NOT NULL,
  action VARCHAR(32) NOT NULL,
  success TINYINT(1) NOT NULL DEFAULT 0,
  attempted_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY idx_auth_attempts_lookup (ip_address, action, success, attempted_at)
);
