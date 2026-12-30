-- 105_carry_bags_and_housekeeping.sql
-- * carry_bag_sizes: the sizes of carry bags of a store and how many are in hand at the packing counters.
-- * carry_bag_days: per size and day, how many were used, received and left.
-- * support_requests.kind: two more kinds, carry bags and housekeeping materials.
-- * stationery_items.kind: the same list also holds the housekeeping materials of a store.
-- * task_assignment_rules: daily tasks for the heads of PACKING and HOUSEKEEPING.
-- Nothing is deleted. Safe to run twice. Mirrored in backend/src/db/ensureStoreOpsSchema.ts.

CREATE TABLE IF NOT EXISTS carry_bag_sizes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  location_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(40) NOT NULL,
  in_hand INT UNSIGNED NOT NULL DEFAULT 0,
  sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  counted_on DATE NULL,
  updated_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_cbs_name (location_id, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS carry_bag_days (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  size_id BIGINT UNSIGNED NOT NULL,
  work_date DATE NOT NULL,
  used INT UNSIGNED NULL,
  received INT UNSIGNED NOT NULL DEFAULT 0,
  left_over INT UNSIGNED NULL,
  entered_by BIGINT UNSIGNED NULL,
  entered_at DATETIME(3) NULL,
  UNIQUE KEY uq_cbd_day (size_id, work_date),
  KEY idx_cbd_date (work_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE support_requests MODIFY COLUMN kind ENUM('hr','maintenance','stationery','bags','housekeeping') NOT NULL;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'stationery_items' AND COLUMN_NAME = 'kind');
SET @sql := IF(@has_col = 0, 'ALTER TABLE stationery_items ADD COLUMN kind VARCHAR(16) NOT NULL DEFAULT ''stationery'', ADD UNIQUE KEY uq_sti_kind_name (location_id, kind, name), DROP INDEX uq_sti_name', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

INSERT IGNORE INTO task_assignment_rules (default_key, task_set, recipient, department_name, designations, sort_order) VALUES
  ('packing_supervisor', 'Packing Supervisor', 'head', 'PACKING', NULL, 190),
  ('housekeeping_supervisor', 'Housekeeping Supervisor', 'head', 'HOUSEKEEPING', NULL, 200);
