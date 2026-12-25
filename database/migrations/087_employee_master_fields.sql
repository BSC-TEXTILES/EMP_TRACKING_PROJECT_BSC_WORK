-- 087: Employee master – the 11 employee fields, Unfilled Data and import history.
--
-- Fields: Emp ID (employee_code), Emp Name (full_name), Phone No (mobile),
-- Blood Group, Section, Location, Division, Designation, Floor, Department, Shift.
-- Missing information is stored as NULL, never as a placeholder:
--   * mobile becomes nullable (the unique key allows any number of NULLs), and the
--     placeholder '0000000000' written by the old Excel import is cleared to NULL.
--   * blood_group and division are new nullable columns.
-- Non-destructive, idempotent migration: no row is deleted.

-- 1. New columns.
SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'blood_group');
SET @sql := IF(@has_col = 0, 'ALTER TABLE employees ADD COLUMN blood_group VARCHAR(8) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'division');
SET @sql := IF(@has_col = 0, 'ALTER TABLE employees ADD COLUMN division VARCHAR(80) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Excel values that did not match a master record (e.g. an unknown section name),
-- kept so HR can see what the file said while completing the record.
SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'import_hints_json');
SET @sql := IF(@has_col = 0, 'ALTER TABLE employees ADD COLUMN import_hints_json TEXT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. Phone number may be missing.
ALTER TABLE employees MODIFY COLUMN mobile VARCHAR(20) NULL;
UPDATE employees SET mobile = NULL WHERE mobile IN ('0000000000', '');

-- 3. Search and filter indexes.
SET @has_idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND INDEX_NAME = 'idx_employees_blood_group');
SET @sql := IF(@has_idx = 0, 'ALTER TABLE employees ADD KEY idx_employees_blood_group (blood_group)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND INDEX_NAME = 'idx_employees_division');
SET @sql := IF(@has_idx = 0, 'ALTER TABLE employees ADD KEY idx_employees_division (division)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND INDEX_NAME = 'idx_employees_shift');
SET @sql := IF(@has_idx = 0, 'ALTER TABLE employees ADD KEY idx_employees_shift (shift_code)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND INDEX_NAME = 'idx_employees_section_floor');
SET @sql := IF(@has_idx = 0, 'ALTER TABLE employees ADD KEY idx_employees_section_floor (section_id, floor_id)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 4. Field-level update history (who changed what, and when).
CREATE TABLE IF NOT EXISTS employee_profile_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_id BIGINT UNSIGNED NOT NULL,
  field_key VARCHAR(32) NOT NULL,
  old_value VARCHAR(255) NULL,
  new_value VARCHAR(255) NULL,
  source VARCHAR(16) NOT NULL DEFAULT 'manual',
  changed_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_emp_profile_history_employee (employee_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Employee Excel import runs, with the row report for download.
CREATE TABLE IF NOT EXISTS employee_master_imports (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  file_name VARCHAR(255) NULL,
  total_rows INT NOT NULL DEFAULT 0,
  created_count INT NOT NULL DEFAULT 0,
  updated_count INT NOT NULL DEFAULT 0,
  incomplete_count INT NOT NULL DEFAULT 0,
  duplicate_count INT NOT NULL DEFAULT 0,
  skipped_count INT NOT NULL DEFAULT 0,
  error_count INT NOT NULL DEFAULT 0,
  report_json MEDIUMTEXT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_emp_master_imports_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
