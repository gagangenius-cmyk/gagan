-- Security events of this company's workspace: sign-ins (and failed ones),
-- two-step verification, password changes, user / role / permission
-- changes, settings changes and data exports. Append-only from the app;
-- rows older than SECURITY_AUDIT_RETENTION_DAYS (default 400) are purged
-- nightly. Read in Settings > Security log (settings.manage).
CREATE TABLE IF NOT EXISTS crm_security_audit_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  occurred_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  event VARCHAR(60) NOT NULL,
  outcome ENUM('success','failure') NOT NULL DEFAULT 'success',
  actor_type ENUM('employee','client','system','platform') NOT NULL DEFAULT 'employee',
  actor_id VARCHAR(40) NULL,
  actor_name VARCHAR(150) NULL,
  target_type VARCHAR(40) NULL,
  target_id VARCHAR(64) NULL,
  ip VARCHAR(64) NULL,
  user_agent VARCHAR(255) NULL,
  detail JSON NULL,
  KEY idx_security_audit_time (occurred_at),
  KEY idx_security_audit_event (event, occurred_at),
  KEY idx_security_audit_actor (actor_type, actor_id, occurred_at),
  KEY idx_security_audit_target (target_type, target_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
