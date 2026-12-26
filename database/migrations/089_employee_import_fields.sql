-- 089: Employee import – PAN No and UAN No on the employee record.
-- DOJ (joining_date), DOB (date_of_birth), Gender, Email ID and Employment Status
-- already have columns. Non-destructive and idempotent: no row is changed or deleted.

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'gender');
SET @sql := IF(@has_col = 0, 'ALTER TABLE employees ADD COLUMN gender ENUM(''male'',''female'',''other'') NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'pan_number');
SET @sql := IF(@has_col = 0, 'ALTER TABLE employees ADD COLUMN pan_number VARCHAR(20) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'uan_number');
SET @sql := IF(@has_col = 0, 'ALTER TABLE employees ADD COLUMN uan_number VARCHAR(30) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
