-- 062: User Activity Tracking accuracy repairs (non-destructive, idempotent).
--
-- * tracking_device_status.last_heartbeat_sent_at: the agent clock time (skew
--   corrected) of the newest heartbeat applied, so a delayed/replayed heartbeat
--   can never overwrite a newer live state.
-- * Indexes for "rows overlapping an IST day" queries (sessions/events that cross
--   midnight are attributed to each day by their overlap, not only by start date).
-- * tracking_alerts: persisted tracking alerts (device offline, sync failure,
--   unusually long session) with open/resolved/acknowledged history.
-- No existing rows are modified or removed.

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tracking_device_status' AND COLUMN_NAME = 'last_heartbeat_sent_at');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE tracking_device_status ADD COLUMN last_heartbeat_sent_at DATETIME(3) NULL AFTER last_heartbeat_at',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tracking_events' AND INDEX_NAME = 'idx_tracking_event_emp_start');
SET @sql := IF(@has_idx = 0,
  'ALTER TABLE tracking_events ADD KEY idx_tracking_event_emp_start (employee_id, started_at)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tracking_sessions' AND INDEX_NAME = 'idx_tracking_session_emp_start');
SET @sql := IF(@has_idx = 0,
  'ALTER TABLE tracking_sessions ADD KEY idx_tracking_session_emp_start (employee_id, started_at)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS tracking_alerts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  device_id BIGINT UNSIGNED NULL,
  kind VARCHAR(40) NOT NULL,
  severity ENUM('critical','warning','info') NOT NULL DEFAULT 'warning',
  message VARCHAR(500) NOT NULL,
  dedupe_key VARCHAR(120) NOT NULL,
  opened_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_seen_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  resolved_at DATETIME(3) NULL,
  resolution VARCHAR(200) NULL,
  acknowledged_at DATETIME(3) NULL,
  acknowledged_by BIGINT UNSIGNED NULL,
  UNIQUE KEY uq_tracking_alert_dedupe (dedupe_key),
  KEY idx_tracking_alert_employee (employee_id, opened_at),
  KEY idx_tracking_alert_open (resolved_at, opened_at),
  CONSTRAINT fk_tracking_alert_employee FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
