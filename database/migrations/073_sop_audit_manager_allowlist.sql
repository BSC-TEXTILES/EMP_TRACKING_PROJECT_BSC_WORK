-- 070: Explicit 3-Manager Authorised Allowlist for BSC Store SOP Audits
-- Only the up to 3 configured manager accounts in this table (or env
-- SOP_AUDIT_MANAGER_CODES / SOP_AUDIT_MANAGER_IDS) may access the consolidated
-- section-wise audit dashboard and view/verify other users' audit reports.
-- Non-destructive and idempotent.

CREATE TABLE IF NOT EXISTS sop_audit_manager_allowlist (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  employee_code VARCHAR(64) NULL,
  slot_number TINYINT UNSIGNED NOT NULL,
  assigned_by BIGINT UNSIGNED NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  notes VARCHAR(255) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_sop_mgr_employee (employee_id),
  UNIQUE KEY uq_sop_mgr_slot (slot_number),
  KEY idx_sop_mgr_active (is_active),
  CONSTRAINT chk_sop_mgr_slot CHECK (slot_number BETWEEN 1 AND 3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
