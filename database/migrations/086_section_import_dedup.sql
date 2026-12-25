-- 086: Section import with duplicate prevention.
--
-- A section is unique per store + floor + normalized name. The database enforces
-- this itself through generated columns, so no code path can insert a duplicate:
--   loc_key   = location_id (0 when none)
--   floor_key = floor_id    (0 when Unassigned)
--   name_key  = name trimmed, repeated spaces collapsed, lower-cased
-- Rows that were already duplicates before this migration are NOT deleted
-- (employees and records may point at them). The oldest row in each group keeps
-- dup_tag = 0; the others get dup_tag = their id so the unique key can be created,
-- and they stay listed for an admin to merge or deactivate.
-- Non-destructive, idempotent migration.

-- 1. Generated key columns.
SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mall_sections' AND COLUMN_NAME = 'name_key');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE mall_sections
     ADD COLUMN loc_key BIGINT UNSIGNED AS (COALESCE(location_id, 0)) VIRTUAL,
     ADD COLUMN floor_key BIGINT UNSIGNED AS (COALESCE(floor_id, 0)) VIRTUAL,
     ADD COLUMN name_key VARCHAR(120) AS (LOWER(TRIM(REGEXP_REPLACE(name, ''[[:space:]]+'', '' '')))) VIRTUAL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mall_sections' AND COLUMN_NAME = 'dup_tag');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE mall_sections ADD COLUMN dup_tag BIGINT UNSIGNED NOT NULL DEFAULT 0',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. Tag pre-existing duplicates (all but the oldest in each group). Nothing is deleted.
UPDATE mall_sections s
JOIN (
  SELECT loc_key, floor_key, name_key, MIN(id) AS keep_id
  FROM mall_sections
  WHERE dup_tag = 0
  GROUP BY loc_key, floor_key, name_key
  HAVING COUNT(*) > 1
) d ON d.loc_key = s.loc_key AND d.floor_key = s.floor_key AND d.name_key = s.name_key
SET s.dup_tag = s.id
WHERE s.id <> d.keep_id AND s.dup_tag = 0;

-- 3. The uniqueness rule.
SET @has_idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mall_sections' AND INDEX_NAME = 'uq_mall_section_scope_name');
SET @sql := IF(@has_idx = 0,
  'ALTER TABLE mall_sections ADD UNIQUE KEY uq_mall_section_scope_name (loc_key, floor_key, name_key, dup_tag)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mall_sections' AND INDEX_NAME = 'idx_mall_section_location');
SET @sql := IF(@has_idx = 0,
  'ALTER TABLE mall_sections ADD KEY idx_mall_section_location (location_id, is_active)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 4. Foreign key to the location master (only when no row points at a missing location).
SET @has_fk := (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mall_sections' AND CONSTRAINT_NAME = 'fk_mall_section_location');
SET @orphans := (SELECT COUNT(*) FROM mall_sections s LEFT JOIN locations l ON l.id = s.location_id
  WHERE s.location_id IS NOT NULL AND l.id IS NULL);
SET @sql := IF(@has_fk = 0 AND @orphans = 0,
  'ALTER TABLE mall_sections ADD CONSTRAINT fk_mall_section_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE SET NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 5. Import history.
CREATE TABLE IF NOT EXISTS section_import_batches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  location_id BIGINT UNSIGNED NULL,
  floor_mode VARCHAR(16) NOT NULL DEFAULT 'all',
  floor_id BIGINT UNSIGNED NULL,
  department_id BIGINT UNSIGNED NULL,
  source VARCHAR(16) NOT NULL,
  file_name VARCHAR(255) NULL,
  total_entries INT NOT NULL DEFAULT 0,
  valid_entries INT NOT NULL DEFAULT 0,
  unique_entries INT NOT NULL DEFAULT 0,
  existing_count INT NOT NULL DEFAULT 0,
  duplicate_count INT NOT NULL DEFAULT 0,
  invalid_count INT NOT NULL DEFAULT 0,
  inserted_count INT NOT NULL DEFAULT 0,
  inserted_ids_json TEXT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_sib_location_created (location_id, created_at),
  CONSTRAINT fk_sib_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE SET NULL,
  CONSTRAINT fk_sib_floor FOREIGN KEY (floor_id) REFERENCES mall_floors (id) ON DELETE SET NULL,
  CONSTRAINT fk_sib_department FOREIGN KEY (department_id) REFERENCES departments (id) ON DELETE SET NULL,
  CONSTRAINT fk_sib_created_by FOREIGN KEY (created_by) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
