-- Server-side staff sessions (src/lib/sessions.ts): 15-minute access JWT plus a
-- rotating refresh token stored here as a SHA-256 hash. The app also creates
-- this table on first use; running the migration up front avoids that DDL.
CREATE TABLE IF NOT EXISTS crm_auth_sessions (
  id CHAR(36) NOT NULL PRIMARY KEY,
  employee_id INT NOT NULL,
  refresh_hash CHAR(64) NOT NULL,
  previous_hash CHAR(64) NULL,
  rotated_at DATETIME NULL,
  user_agent VARCHAR(255) NULL,
  ip VARCHAR(64) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_used_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NOT NULL,
  absolute_expires_at DATETIME NOT NULL,
  revoked_at DATETIME NULL,
  revoked_reason VARCHAR(40) NULL,
  UNIQUE KEY uq_auth_sessions_refresh (refresh_hash),
  KEY idx_auth_sessions_previous (previous_hash),
  KEY idx_auth_sessions_employee (employee_id, revoked_at)
);

-- Housekeeping (run periodically, e.g. monthly):
-- DELETE FROM crm_auth_sessions WHERE absolute_expires_at < NOW() - INTERVAL 30 DAY;
