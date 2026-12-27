-- 095_app_access.sql
-- * employees.app_access: 1 = may sign in, 0 = no access until an administrator gives it (User Access).
--   Everyone already in the system gets 1, so nobody loses access. New and imported people are added with 0.
-- Nothing is deleted. Safe to run twice. Mirrored in backend/src/db/ensureStoreOpsSchema.ts.

SET @has_app_access := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'app_access');
SET @sql := IF(@has_app_access = 0, 'ALTER TABLE employees ADD COLUMN app_access TINYINT(1) NOT NULL DEFAULT 1', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
