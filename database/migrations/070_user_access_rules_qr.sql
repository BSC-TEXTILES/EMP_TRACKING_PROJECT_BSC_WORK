-- 070: Manage permission column, Trigger Rules and dynamic QR management.
-- Additive and non-destructive. Existing rows are preserved.

SET @has_manage := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_module_permissions' AND COLUMN_NAME = 'can_manage'
);
SET @sql := IF(@has_manage = 0,
  'ALTER TABLE user_module_permissions ADD COLUMN can_manage TINYINT(1) NOT NULL DEFAULT 0 AFTER can_approve',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS access_trigger_rules (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(150) NOT NULL,
  event_type VARCHAR(64) NOT NULL,
  role_slug VARCHAR(64) NULL,
  user_id BIGINT UNSIGNED NULL,
  location_id BIGINT UNSIGNED NULL,
  floor_id BIGINT UNSIGNED NULL,
  section_id BIGINT UNSIGNED NULL,
  conditions JSON NULL,
  actions JSON NOT NULL,
  recipients JSON NULL,
  is_enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  last_run_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_access_trigger_name (name),
  KEY idx_access_trigger_event (event_type, is_enabled),
  CONSTRAINT fk_atr_user FOREIGN KEY (user_id) REFERENCES employees (id) ON DELETE SET NULL,
  CONSTRAINT fk_atr_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE SET NULL,
  CONSTRAINT fk_atr_floor FOREIGN KEY (floor_id) REFERENCES mall_floors (id) ON DELETE SET NULL,
  CONSTRAINT fk_atr_section FOREIGN KEY (section_id) REFERENCES mall_sections (id) ON DELETE SET NULL,
  CONSTRAINT fk_atr_creator FOREIGN KEY (created_by) REFERENCES employees (id) ON DELETE SET NULL,
  CONSTRAINT fk_atr_updater FOREIGN KEY (updated_by) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS access_trigger_runs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  rule_id BIGINT UNSIGNED NOT NULL,
  event_type VARCHAR(64) NOT NULL,
  target_employee_id BIGINT UNSIGNED NULL,
  status ENUM('executed','skipped','failed') NOT NULL DEFAULT 'executed',
  result JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_access_trigger_runs_rule (rule_id, created_at),
  CONSTRAINT fk_atrun_rule FOREIGN KEY (rule_id) REFERENCES access_trigger_rules (id) ON DELETE CASCADE,
  CONSTRAINT fk_atrun_employee FOREIGN KEY (target_employee_id) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS qr_codes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  unique_code VARCHAR(80) NOT NULL,
  entity_type ENUM('location','floor','section') NOT NULL,
  entity_id BIGINT UNSIGNED NOT NULL,
  location_id BIGINT UNSIGNED NULL,
  floor_id BIGINT UNSIGNED NULL,
  section_id BIGINT UNSIGNED NULL,
  label VARCHAR(200) NOT NULL,
  status ENUM('active','inactive','revoked') NOT NULL DEFAULT 'active',
  version INT UNSIGNED NOT NULL DEFAULT 1,
  generated_by BIGINT UNSIGNED NULL,
  generated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_qr_code (unique_code),
  UNIQUE KEY uq_qr_entity (entity_type, entity_id),
  KEY idx_qr_location (location_id, status),
  KEY idx_qr_floor (floor_id, status),
  CONSTRAINT fk_qr_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_qr_floor FOREIGN KEY (floor_id) REFERENCES mall_floors (id) ON DELETE CASCADE,
  CONSTRAINT fk_qr_section FOREIGN KEY (section_id) REFERENCES mall_sections (id) ON DELETE CASCADE,
  CONSTRAINT fk_qr_creator FOREIGN KEY (generated_by) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS qr_scan_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  qr_id BIGINT UNSIGNED NOT NULL,
  scanned_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  ip VARCHAR(64) NULL,
  user_agent VARCHAR(255) NULL,
  PRIMARY KEY (id),
  KEY idx_qr_scan_qr (qr_id, scanned_at),
  CONSTRAINT fk_qr_scan_qr FOREIGN KEY (qr_id) REFERENCES qr_codes (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Generate codes for existing locations, floors and sections. New entities are
-- synchronized automatically when QR management or the structure API is read.
INSERT IGNORE INTO qr_codes (unique_code, entity_type, entity_id, location_id, label)
SELECT CONCAT('BSC-L-', UPPER(SUBSTRING(SHA2(CONCAT('location:', id), 256), 1, 12))), 'location', id, id, CONCAT(name, ' (', code, ')')
FROM locations WHERE is_active = 1;

INSERT IGNORE INTO qr_codes (unique_code, entity_type, entity_id, location_id, floor_id, label)
SELECT CONCAT('BSC-F-', UPPER(SUBSTRING(SHA2(CONCAT('floor:', f.id), 256), 1, 12))), 'floor', f.id, f.location_id, f.id,
       CONCAT(COALESCE(l.code, 'STORE'), ' · ', f.name)
FROM mall_floors f LEFT JOIN locations l ON l.id = f.location_id WHERE f.is_active = 1;

INSERT IGNORE INTO qr_codes (unique_code, entity_type, entity_id, location_id, floor_id, section_id, label)
SELECT CONCAT('BSC-S-', UPPER(SUBSTRING(SHA2(CONCAT('section:', s.id), 256), 1, 12))), 'section', s.id, f.location_id, s.floor_id, s.id,
       CONCAT(COALESCE(l.code, 'STORE'), ' · ', COALESCE(f.name, 'Floor'), ' · ', s.name)
FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id LEFT JOIN locations l ON l.id = f.location_id WHERE s.is_active = 1;
