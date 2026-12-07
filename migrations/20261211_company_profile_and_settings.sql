-- Per-company identity and integration settings, so nothing about one
-- company (name, legal entity, licence, timezone, Meta app, intake keys) is
-- hardcoded or taken from server-wide environment variables in a
-- multi-tenant deployment.

-- One row (id = 1): the company's own identity, shown in the app, on
-- receipts, reports and generated documents.
CREATE TABLE IF NOT EXISTS crm_company_profile (
  id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
  display_name VARCHAR(150) NOT NULL DEFAULT '',
  legal_name VARCHAR(200) NOT NULL DEFAULT '',
  trading_as VARCHAR(200) NOT NULL DEFAULT '',
  logo_url VARCHAR(500) NOT NULL DEFAULT '',
  primary_color VARCHAR(7) NOT NULL DEFAULT '#1d4ed8',
  support_email VARCHAR(190) NOT NULL DEFAULT '',
  support_phone VARCHAR(50) NOT NULL DEFAULT '',
  website VARCHAR(190) NOT NULL DEFAULT '',
  address VARCHAR(500) NOT NULL DEFAULT '',
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  default_currency CHAR(3) NOT NULL DEFAULT 'USD',
  -- 1 only for the original DM Consultants workspace: keeps its five
  -- bespoke, signed branch agreement templates and legal profiles.
  legacy_dm_templates TINYINT(1) NOT NULL DEFAULT 0,
  updated_by INT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO crm_company_profile (id) VALUES (1);

-- The legal entity each branch contracts as (agreement header, receipts).
-- A branch without a row uses the company profile.
CREATE TABLE IF NOT EXISTS crm_branch_legal_profiles (
  branch_id INT NOT NULL PRIMARY KEY,
  legal_name_en VARCHAR(200) NOT NULL DEFAULT '',
  legal_name_ar VARCHAR(200) NOT NULL DEFAULT '',
  address_en VARCHAR(500) NOT NULL DEFAULT '',
  address_ar VARCHAR(500) NOT NULL DEFAULT '',
  regulatory_line_en VARCHAR(500) NOT NULL DEFAULT '',
  regulatory_line_ar VARCHAR(500) NOT NULL DEFAULT '',
  contact_line_en VARCHAR(300) NOT NULL DEFAULT '',
  contact_line_ar VARCHAR(300) NOT NULL DEFAULT '',
  id_label_en VARCHAR(80) NOT NULL DEFAULT '',
  id_label_ar VARCHAR(80) NOT NULL DEFAULT '',
  currency_code CHAR(3) NOT NULL DEFAULT '',
  tax_line_en VARCHAR(500) NOT NULL DEFAULT '',
  tax_line_ar VARCHAR(500) NOT NULL DEFAULT '',
  governing_law_en TEXT NULL,
  governing_law_ar TEXT NULL,
  updated_by INT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Integration settings (Meta lead ads, public lead intake). Secrets are
-- stored encrypted (src/lib/encryption.ts) and never returned by the API.
CREATE TABLE IF NOT EXISTS crm_tenant_settings (
  setting_key VARCHAR(80) NOT NULL PRIMARY KEY,
  setting_value TEXT NULL,
  is_secret TINYINT(1) NOT NULL DEFAULT 0,
  updated_by INT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
