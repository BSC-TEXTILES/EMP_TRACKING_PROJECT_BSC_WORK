-- 075: Department & Section Attendance Workflow Enhancements
-- Reuses existing `attendance` and `attendance_corrections` tables (no duplicate attendance records).

-- 1. Extend attendance_corrections with requested_status and requested_by for supervisor/department corrections
SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_corrections' AND COLUMN_NAME = 'requested_status');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE attendance_corrections ADD COLUMN requested_status VARCHAR(24) NULL AFTER requested_check_out',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_corrections' AND COLUMN_NAME = 'requested_by');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE attendance_corrections ADD COLUMN requested_by BIGINT UNSIGNED NULL AFTER employee_id',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. Track daily register submissions per scope (audit/sign-off metadata only)
CREATE TABLE IF NOT EXISTS attendance_submissions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  work_date DATE NOT NULL,
  location_id BIGINT UNSIGNED NULL,
  floor_id BIGINT UNSIGNED NULL,
  department_id BIGINT UNSIGNED NULL,
  section_id BIGINT UNSIGNED NULL,
  submitted_by BIGINT UNSIGNED NOT NULL,
  total_employees INT NOT NULL DEFAULT 0,
  present_count INT NOT NULL DEFAULT 0,
  absent_count INT NOT NULL DEFAULT 0,
  half_day_count INT NOT NULL DEFAULT 0,
  leave_count INT NOT NULL DEFAULT 0,
  weekly_off_count INT NOT NULL DEFAULT 0,
  holiday_count INT NOT NULL DEFAULT 0,
  not_marked_count INT NOT NULL DEFAULT 0,
  notes VARCHAR(255) NULL,
  submitted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_att_sub_date_loc (work_date, location_id),
  KEY idx_att_sub_dept (work_date, department_id),
  KEY idx_att_sub_sec (work_date, section_id),
  CONSTRAINT fk_att_sub_by FOREIGN KEY (submitted_by) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
