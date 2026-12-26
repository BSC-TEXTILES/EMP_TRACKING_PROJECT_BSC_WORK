-- 093_holiday_present_and_shift_changes.sql
-- * attendance.holiday_work: 1 when the person worked on a holiday ("Holiday Present").
--   attendance.status stays 'present', so every existing report and payroll still counts the day.
-- * shift_change_requests: a head asks for another shift; HR, a store manager or another approver decides.
--   pending_key holds the employee id while a request is open, so there is never more than one.
-- Nothing is deleted. Safe to run twice. Mirrored in backend/src/db/ensureStoreOpsSchema.ts.

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance' AND COLUMN_NAME = 'holiday_work');
SET @s := IF(@c = 0, 'ALTER TABLE attendance ADD COLUMN holiday_work TINYINT(1) NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @s;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS shift_change_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  location_id BIGINT UNSIGNED NULL,
  from_shift VARCHAR(24) NULL,
  to_shift VARCHAR(24) NOT NULL,
  reason VARCHAR(255) NULL,
  status ENUM('pending','approved','rejected','cancelled') NOT NULL DEFAULT 'pending',
  pending_key BIGINT UNSIGNED NULL,
  requested_by BIGINT UNSIGNED NOT NULL,
  reviewed_by BIGINT UNSIGNED NULL,
  reviewed_at DATETIME(3) NULL,
  review_note VARCHAR(255) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_scr_pending (pending_key),
  KEY idx_scr_employee (employee_id, created_at),
  KEY idx_scr_status (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
