-- 101_request_forms_and_checklist_reports.sql
-- * support_requests: the employees an HR request is about; floor, kind of problem and photos of a maintenance
--   request; and whether something has to be bought because the store has none.
-- * stationery_items: what the Junior Admin Manager has in the store, with the number that is left.
-- * section_checklist_days: a head's daily checklist that was submitted, so its report can be downloaded.
-- Nothing is deleted. Safe to run twice. Mirrored in backend/src/db/ensureStoreOpsSchema.ts.

CREATE TABLE IF NOT EXISTS stationery_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  location_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(80) NOT NULL,
  quantity INT UNSIGNED NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  updated_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_sti_name (location_id, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS section_checklist_days (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  unit_key VARCHAR(48) NOT NULL,
  work_date DATE NOT NULL,
  remarks VARCHAR(1000) NULL,
  submitted_by BIGINT UNSIGNED NULL,
  submitted_at DATETIME(3) NULL,
  UNIQUE KEY uq_scd_day (unit_key, work_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'support_requests' AND COLUMN_NAME = 'floor_id');
SET @sql := IF(@has_col = 0, 'ALTER TABLE support_requests ADD COLUMN floor_id BIGINT UNSIGNED NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'support_requests' AND COLUMN_NAME = 'problem');
SET @sql := IF(@has_col = 0, 'ALTER TABLE support_requests ADD COLUMN problem VARCHAR(24) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'support_requests' AND COLUMN_NAME = 'employee_ids');
SET @sql := IF(@has_col = 0, 'ALTER TABLE support_requests ADD COLUMN employee_ids JSON NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'support_requests' AND COLUMN_NAME = 'photo_ids');
SET @sql := IF(@has_col = 0, 'ALTER TABLE support_requests ADD COLUMN photo_ids JSON NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'support_requests' AND COLUMN_NAME = 'is_purchase');
SET @sql := IF(@has_col = 0, 'ALTER TABLE support_requests ADD COLUMN is_purchase TINYINT(1) NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

