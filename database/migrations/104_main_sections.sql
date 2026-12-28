-- 104_main_sections.sql
-- * mall_sections.is_main: chosen for the list of main sections of the heads. While nothing is chosen, every section is listed.
-- Nothing is deleted or changed. Safe to run twice. Mirrored in backend/src/db/ensureStoreOpsSchema.ts.

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mall_sections' AND COLUMN_NAME = 'is_main');
SET @sql := IF(@has_col = 0, 'ALTER TABLE mall_sections ADD COLUMN is_main TINYINT(1) NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
