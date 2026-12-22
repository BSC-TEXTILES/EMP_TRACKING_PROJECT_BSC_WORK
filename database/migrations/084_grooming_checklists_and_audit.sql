-- 084: Employee Daily Grooming Checklists, Policies & Attendance Audit Extensions
-- Non-destructive, idempotent migration.

CREATE TABLE IF NOT EXISTS employee_grooming_checklists (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  work_date DATE NOT NULL,
  item_key VARCHAR(48) NOT NULL,
  item_label VARCHAR(120) NOT NULL,
  status ENUM('completed', 'pending', 'not_applicable') NOT NULL DEFAULT 'pending',
  checked_by BIGINT UNSIGNED NULL,
  checked_at DATETIME(3) NULL,
  remarks VARCHAR(255) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_egc_emp_date_item (employee_id, work_date, item_key),
  KEY idx_egc_date (work_date, status),
  KEY idx_egc_emp_date (employee_id, work_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS grooming_checklist_policies (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  location_id BIGINT UNSIGNED NULL,
  department_id BIGINT UNSIGNED NULL,
  section_id BIGINT UNSIGNED NULL,
  designation_id BIGINT UNSIGNED NULL,
  gender ENUM('male', 'female', 'other') NULL,
  item_key VARCHAR(48) NOT NULL,
  item_label VARCHAR(120) NOT NULL,
  sort_order INT NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_gcp_scope (location_id, department_id, section_id, gender, is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO grooming_checklist_policies (location_id, department_id, section_id, designation_id, gender, item_key, item_label, sort_order, is_active)
SELECT NULL, NULL, NULL, NULL, v.gender, v.item_key, v.item_label, v.sort_order, 1
FROM (
  SELECT 'female' AS gender, 'hair_tied' AS item_key, 'Hair tied' AS item_label, 1 AS sort_order
  UNION ALL SELECT NULL, 'shoes', 'Shoes', 2
  UNION ALL SELECT NULL, 'decent_dress', 'Decent dress', 3
  UNION ALL SELECT NULL, 'no_phone', 'No phone', 4
  UNION ALL SELECT NULL, 'no_chocolate', 'No chocolate', 5
) v
WHERE NOT EXISTS (SELECT 1 FROM grooming_checklist_policies LIMIT 1);

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_change_log' AND COLUMN_NAME = 'previous_times_json');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE attendance_change_log ADD COLUMN previous_times_json TEXT NULL AFTER reason',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_change_log' AND COLUMN_NAME = 'new_times_json');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE attendance_change_log ADD COLUMN new_times_json TEXT NULL AFTER previous_times_json',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_change_log' AND COLUMN_NAME = 'previous_grooming_json');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE attendance_change_log ADD COLUMN previous_grooming_json TEXT NULL AFTER new_times_json',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_change_log' AND COLUMN_NAME = 'new_grooming_json');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE attendance_change_log ADD COLUMN new_grooming_json TEXT NULL AFTER previous_grooming_json',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_change_log' AND COLUMN_NAME = 'location_id');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE attendance_change_log ADD COLUMN location_id BIGINT UNSIGNED NULL AFTER employee_id',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
