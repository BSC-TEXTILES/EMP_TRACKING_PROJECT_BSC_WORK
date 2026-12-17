-- 068_import_batch_errors.sql
-- Persist row-level import error details on import_batches for live inspection

SET @has_col := (
  SELECT COUNT(*)
  FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'import_batches'
    AND column_name = 'error_details_json'
);

SET @sql := IF(
  @has_col = 0,
  'ALTER TABLE import_batches ADD COLUMN error_details_json LONGTEXT NULL AFTER duplicate_rows',
  'SELECT 1'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
