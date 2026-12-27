-- 097_resignations_and_bank_details.sql
-- * employee_requests: a head reports that somebody of the own team resigned (kind 'resign', last_day);
--   applied_at is set when it took effect. Existing requests stay as they are (kind 'move').
-- * employee_bank_details: bank name, account number and IFSC, all optional.
-- Nothing is deleted. Safe to run twice. Mirrored in backend/src/db/ensureStoreOpsSchema.ts.

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employee_requests' AND COLUMN_NAME = 'kind');
SET @sql := IF(@has_col = 0, 'ALTER TABLE employee_requests ADD COLUMN kind ENUM(''move'',''resign'') NOT NULL DEFAULT ''move''', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employee_requests' AND COLUMN_NAME = 'last_day');
SET @sql := IF(@has_col = 0, 'ALTER TABLE employee_requests ADD COLUMN last_day DATE NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employee_requests' AND COLUMN_NAME = 'applied_at');
SET @sql := IF(@has_col = 0, 'ALTER TABLE employee_requests ADD COLUMN applied_at DATETIME(3) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS employee_bank_details (
  employee_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  bank_name VARCHAR(120) NULL,
  account_number VARCHAR(34) NULL,
  ifsc VARCHAR(11) NULL,
  updated_by BIGINT UNSIGNED NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
