-- Phase 1 latency: indexes for the hottest lookups that currently scan whole tables.
--
-- 1. Duplicate-lead check (src/lib/duplicateLeadCheck.ts) runs on every lead
--    intake/create and matched phone/email through REPLACE()/LOWER() wrappers,
--    which no index can serve. Two indexed generated columns hold exactly the
--    same normalised values; the code switches to them automatically once they
--    exist (and keeps the old expressions until then, so deploy order does not
--    matter). VIRTUAL columns cost no storage in the row; only the index is stored.
-- 2. Remarks / agreements / compliance approvals are always fetched by lead or
--    opportunity id and had no index on that column.
--
-- Every statement is idempotent (checks information_schema first), so the file
-- can be re-run safely. Works on MySQL 8.x and MariaDB 10.5+.
-- Large tables: run in a quiet window; InnoDB builds these indexes online.

DELIMITER //
DROP PROCEDURE IF EXISTS dm_add_column_if_missing //
CREATE PROCEDURE dm_add_column_if_missing(IN p_table VARCHAR(64), IN p_column VARCHAR(64), IN p_ddl TEXT)
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = p_table)
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = DATABASE() AND table_name = p_table AND column_name = p_column) THEN
    SET @dm_sql = p_ddl;
    PREPARE dm_stmt FROM @dm_sql; EXECUTE dm_stmt; DEALLOCATE PREPARE dm_stmt;
  END IF;
END //
DROP PROCEDURE IF EXISTS dm_add_index_if_missing //
-- Skips when the table is missing or any index already starts with p_column.
CREATE PROCEDURE dm_add_index_if_missing(IN p_table VARCHAR(64), IN p_column VARCHAR(64), IN p_ddl TEXT)
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = p_table)
     AND NOT EXISTS (SELECT 1 FROM information_schema.statistics
                     WHERE table_schema = DATABASE() AND table_name = p_table
                       AND column_name = p_column AND seq_in_index = 1) THEN
    SET @dm_sql = p_ddl;
    PREPARE dm_stmt FROM @dm_sql; EXECUTE dm_stmt; DEALLOCATE PREPARE dm_stmt;
  END IF;
END //
DELIMITER ;

-- 1. Normalised phone / email on leads (expressions must stay identical to
--    normalizePhone() / the email normalisation in duplicateLeadCheck.ts).
CALL dm_add_column_if_missing('crm_forum_leads', 'phone_normalized',
  'ALTER TABLE crm_forum_leads ADD COLUMN phone_normalized VARCHAR(64) GENERATED ALWAYS AS (LEFT(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(phone,''''), ''+'', ''''), ''-'', ''''), '' '', ''''), ''('', ''''), '')'', ''''), ''.'', ''''), 64)) VIRTUAL');
CALL dm_add_column_if_missing('crm_forum_leads', 'email_normalized',
  'ALTER TABLE crm_forum_leads ADD COLUMN email_normalized VARCHAR(191) GENERATED ALWAYS AS (LEFT(LOWER(TRIM(COALESCE(email,''''))), 191)) VIRTUAL');
CALL dm_add_index_if_missing('crm_forum_leads', 'phone_normalized',
  'CREATE INDEX idx_leads_phone_normalized ON crm_forum_leads (phone_normalized)');
CALL dm_add_index_if_missing('crm_forum_leads', 'email_normalized',
  'CREATE INDEX idx_leads_email_normalized ON crm_forum_leads (email_normalized)');

-- 2. Child-table lookups by lead / opportunity.
CALL dm_add_index_if_missing('crm_forum_leads_remarks', 'lead',
  'CREATE INDEX idx_forum_leads_remarks_lead ON crm_forum_leads_remarks (lead)');
CALL dm_add_index_if_missing('crm_remarks', 'lead_id',
  'CREATE INDEX idx_remarks_lead_id ON crm_remarks (lead_id)');
CALL dm_add_index_if_missing('crm_opportunity_agreements', 'opportunityId',
  'CREATE INDEX idx_opportunity_agreements_opportunity ON crm_opportunity_agreements (opportunityId)');
CALL dm_add_index_if_missing('crm_opportunity_compliance_approvals', 'opportunityId',
  'CREATE INDEX idx_compliance_approvals_opportunity ON crm_opportunity_compliance_approvals (opportunityId)');
CALL dm_add_index_if_missing('crm_opportunity_compliance_approvals', 'leadId',
  'CREATE INDEX idx_compliance_approvals_lead ON crm_opportunity_compliance_approvals (leadId)');

DROP PROCEDURE IF EXISTS dm_add_column_if_missing;
DROP PROCEDURE IF EXISTS dm_add_index_if_missing;
