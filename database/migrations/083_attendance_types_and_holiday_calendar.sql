-- 083: Attendance types (full / morning half / afternoon half / leave / on duty),
--      location-specific holiday calendar and per-employee attendance change log.
-- Non-destructive and idempotent: no attendance or holiday rows are deleted or rewritten.

-- 1. Half-day session on the existing attendance row (status stays 'half_day' so every
--    existing report that counts half days keeps working).
SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance' AND COLUMN_NAME = 'half_day_session');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE attendance ADD COLUMN half_day_session ENUM(''morning'',''afternoon'') NULL AFTER status',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance' AND INDEX_NAME = 'idx_attendance_date_status');
SET @sql := IF(@has_idx = 0,
  'ALTER TABLE attendance ADD KEY idx_attendance_date_status (work_date, status)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. Holiday calendar: description, grouping across locations, audit columns.
SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'holidays' AND COLUMN_NAME = 'description');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE holidays ADD COLUMN description VARCHAR(500) NULL AFTER holiday_type',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'holidays' AND COLUMN_NAME = 'group_key');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE holidays ADD COLUMN group_key VARCHAR(40) NULL AFTER location_id',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'holidays' AND COLUMN_NAME = 'created_by');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE holidays ADD COLUMN created_by BIGINT UNSIGNED NULL AFTER group_key',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'holidays' AND COLUMN_NAME = 'updated_at');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE holidays ADD COLUMN updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) AFTER created_at',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- NULL-safe location key (0 = all locations, maintained by the app) so the same holiday can exist once per location and once for "all".
SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'holidays' AND COLUMN_NAME = 'location_scope');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE holidays ADD COLUMN location_scope BIGINT UNSIGNED NOT NULL DEFAULT 0 AFTER location_id',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- (A generated column is not allowed here: location_id has an ON DELETE CASCADE foreign key.)
UPDATE holidays SET location_scope = IFNULL(location_id, 0) WHERE location_scope <> IFNULL(location_id, 0);

SET @has_idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'holidays' AND INDEX_NAME = 'uq_holidays_date_name_scope');
SET @sql := IF(@has_idx = 0,
  'ALTER TABLE holidays ADD UNIQUE KEY uq_holidays_date_name_scope (holiday_date, name, location_scope)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'holidays' AND INDEX_NAME = 'uq_holidays_date_name');
SET @sql := IF(@has_idx > 0,
  'ALTER TABLE holidays DROP INDEX uq_holidays_date_name',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'holidays' AND INDEX_NAME = 'idx_holidays_group');
SET @sql := IF(@has_idx = 0,
  'ALTER TABLE holidays ADD KEY idx_holidays_group (group_key)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Existing rows become their own single-row group.
UPDATE holidays SET group_key = CONCAT('legacy-', id) WHERE group_key IS NULL;

-- 3. Per-employee attendance change history (every register / bulk / override edit).
CREATE TABLE IF NOT EXISTS attendance_change_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  work_date DATE NOT NULL,
  before_status VARCHAR(24) NULL,
  before_session VARCHAR(12) NULL,
  after_status VARCHAR(24) NOT NULL,
  after_session VARCHAR(12) NULL,
  change_source VARCHAR(24) NOT NULL DEFAULT 'register',
  batch_id VARCHAR(40) NULL,
  is_override TINYINT(1) NOT NULL DEFAULT 0,
  reason VARCHAR(500) NULL,
  changed_by BIGINT UNSIGNED NULL,
  ip_address VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_acl_employee_date (employee_id, work_date),
  KEY idx_acl_date (work_date),
  KEY idx_acl_batch (batch_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Configurable half-day boundaries (HR can change them in the app).
INSERT IGNORE INTO system_settings (setting_key, setting_value) VALUES
  ('attendance_morning_start', '09:30'),
  ('attendance_morning_end', '14:00'),
  ('attendance_afternoon_start', '14:00'),
  ('attendance_afternoon_end', '21:30');
