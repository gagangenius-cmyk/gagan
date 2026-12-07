-- Register of personal-data requests (GDPR / UAE PDPL right of access and
-- right to erasure) handled in this workspace: what was asked, by whom on
-- the team, for which lead records, and when it was completed. The subject
-- is stored only as a masked hint, so the register itself does not undo an
-- erasure.
CREATE TABLE IF NOT EXISTS crm_privacy_requests (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_type ENUM('access','erasure') NOT NULL,
  subject_hint VARCHAR(190) NOT NULL,
  lead_ids JSON NOT NULL,
  status ENUM('completed','failed') NOT NULL,
  handled_by INT NULL,
  handled_by_name VARCHAR(150) NULL,
  note VARCHAR(1000) NULL,
  summary JSON NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_privacy_requests_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
