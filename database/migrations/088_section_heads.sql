-- 088: Section / department heads.
-- Remembers the role a person had before being made head, so removing them as head
-- puts that role back. Non-destructive and idempotent: no row is changed or deleted.
SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'supervisor_assignments' AND COLUMN_NAME = 'previous_role_id');
SET @has_table := (SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'supervisor_assignments');
SET @sql := IF(@has_table = 1 AND @has_col = 0, 'ALTER TABLE supervisor_assignments ADD COLUMN previous_role_id BIGINT UNSIGNED NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
