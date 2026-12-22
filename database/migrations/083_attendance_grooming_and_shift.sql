-- 083: Attendance Register Grooming Checklist, Shift & Timing Columns
-- Non-destructive, idempotent migration.

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'gender');
SET @sql := IF(@has_col = 0,
  "ALTER TABLE employees ADD COLUMN gender ENUM('male','female','other') NULL AFTER full_name",
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'shift_code');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE employees ADD COLUMN shift_code VARCHAR(24) NULL AFTER gender',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance' AND COLUMN_NAME = 'arrival_time');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE attendance ADD COLUMN arrival_time VARCHAR(10) NULL AFTER notes',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance' AND COLUMN_NAME = 'shift_start_time');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE attendance ADD COLUMN shift_start_time VARCHAR(10) NULL AFTER arrival_time',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance' AND COLUMN_NAME = 'scheduled_closing_time');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE attendance ADD COLUMN scheduled_closing_time VARCHAR(10) NULL AFTER shift_start_time',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance' AND COLUMN_NAME = 'grooming_checklist_json');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE attendance ADD COLUMN grooming_checklist_json TEXT NULL AFTER scheduled_closing_time',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
