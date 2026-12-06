-- crm_hr_payslips created by an older build lacks generated_by/generated_at,
-- which the payslip list and generator use. Idempotent.
DELIMITER $$
DROP PROCEDURE IF EXISTS dm_payslip_generated_columns $$
CREATE PROCEDURE dm_payslip_generated_columns()
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'crm_hr_payslips') THEN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'crm_hr_payslips' AND column_name = 'generated_by') THEN
      ALTER TABLE crm_hr_payslips ADD COLUMN generated_by CHAR(36) NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'crm_hr_payslips' AND column_name = 'generated_at') THEN
      ALTER TABLE crm_hr_payslips ADD COLUMN generated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP;
    END IF;
  END IF;
END $$
DELIMITER ;
CALL dm_payslip_generated_columns();
DROP PROCEDURE IF EXISTS dm_payslip_generated_columns;
