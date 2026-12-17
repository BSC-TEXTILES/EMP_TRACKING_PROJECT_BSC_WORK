-- 065: Mall Operations Enhancements — Brand, Section, Stock Entry Date, Both-Shift SOP & Excel Import Batches
-- Non-destructive, idempotent migration.

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'stock_items' AND COLUMN_NAME = 'section_id');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE stock_items ADD COLUMN section_id BIGINT UNSIGNED NULL AFTER floor_id',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'stock_items' AND COLUMN_NAME = 'brand');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE stock_items ADD COLUMN brand VARCHAR(120) NULL AFTER category',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'stock_items' AND COLUMN_NAME = 'entry_date');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE stock_items ADD COLUMN entry_date DATE NULL AFTER unit_price',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sales_entries' AND COLUMN_NAME = 'section_id');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE sales_entries ADD COLUMN section_id BIGINT UNSIGNED NULL AFTER floor_id',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sales_entries' AND COLUMN_NAME = 'brand');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE sales_entries ADD COLUMN brand VARCHAR(120) NULL AFTER bill_number',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

ALTER TABLE sop_tasks MODIFY COLUMN shift ENUM('morning','night','both') NOT NULL DEFAULT 'morning';

CREATE TABLE IF NOT EXISTS import_batches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  import_type ENUM('stock','sales') NOT NULL,
  filename VARCHAR(255) NOT NULL,
  file_hash VARCHAR(64) NOT NULL,
  total_rows INT NOT NULL DEFAULT 0,
  imported_rows INT NOT NULL DEFAULT 0,
  failed_rows INT NOT NULL DEFAULT 0,
  duplicate_rows INT NOT NULL DEFAULT 0,
  created_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_import_type_hash (import_type, file_hash),
  KEY idx_import_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
