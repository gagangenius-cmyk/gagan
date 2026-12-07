-- crm_saved_reports was only ever created at request time by
-- /api/admin/reports. Its per-process "already created" flag is shared by
-- every tenant a process serves, so a new tenant database must already have
-- the table: create it here.
CREATE TABLE IF NOT EXISTS crm_saved_reports (
  id INT AUTO_INCREMENT PRIMARY KEY,
  report_name VARCHAR(255) NOT NULL,
  report_type VARCHAR(50) NOT NULL,
  filters TEXT NULL,
  columns TEXT NULL,
  group_by VARCHAR(50) NULL,
  created_by INT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
