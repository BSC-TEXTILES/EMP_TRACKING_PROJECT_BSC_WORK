-- 074: Store Organizational Structure, Role Mapping & Hierarchical Supervisor Assignments
-- Non-destructive, idempotent migration. Extends locations, mall_floors, departments, mall_sections,
-- employees, and roles to support per-store floors, departments, sections, and hierarchical permissions.

-- 1. Extend departments with optional location_id and floor_id (NULL = global/legacy department)
SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'departments' AND COLUMN_NAME = 'location_id');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE departments ADD COLUMN location_id BIGINT UNSIGNED NULL AFTER code',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'departments' AND COLUMN_NAME = 'floor_id');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE departments ADD COLUMN floor_id BIGINT UNSIGNED NULL AFTER location_id',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'departments' AND INDEX_NAME = 'idx_departments_location_floor');
SET @sql := IF(@has_idx = 0,
  'ALTER TABLE departments ADD KEY idx_departments_location_floor (location_id, floor_id, is_active)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. Extend mall_floors with supervisor_employee_id
SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mall_floors' AND COLUMN_NAME = 'supervisor_employee_id');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE mall_floors ADD COLUMN supervisor_employee_id BIGINT UNSIGNED NULL AFTER sort_order',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 3. Extend mall_sections with location_id and supervisor_employee_id
SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mall_sections' AND COLUMN_NAME = 'location_id');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE mall_sections ADD COLUMN location_id BIGINT UNSIGNED NULL AFTER id',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mall_sections' AND COLUMN_NAME = 'supervisor_employee_id');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE mall_sections ADD COLUMN supervisor_employee_id BIGINT UNSIGNED NULL AFTER department_id',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Backfill mall_sections.location_id from mall_floors where missing
UPDATE mall_sections s
JOIN mall_floors f ON f.id = s.floor_id
SET s.location_id = f.location_id
WHERE s.location_id IS NULL AND f.location_id IS NOT NULL;

-- 4. Extend employees with assigned_supervisor_id (distinct from reporting manager_id)
SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'assigned_supervisor_id');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE employees ADD COLUMN assigned_supervisor_id BIGINT UNSIGNED NULL AFTER manager_id',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND INDEX_NAME = 'idx_employees_assigned_supervisor');
SET @sql := IF(@has_idx = 0,
  'ALTER TABLE employees ADD KEY idx_employees_assigned_supervisor (assigned_supervisor_id)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 5. Department-level access table (for Department Head hierarchical isolation)
CREATE TABLE IF NOT EXISTS employee_department_access (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  department_id BIGINT UNSIGNED NOT NULL,
  granted_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_emp_dept_access (employee_id, department_id),
  KEY idx_eda_dept (department_id),
  CONSTRAINT fk_eda_employee FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE CASCADE,
  CONSTRAINT fk_eda_department FOREIGN KEY (department_id) REFERENCES departments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Supervisor Assignments table (tracks store / floor / department / section supervisor mappings)
CREATE TABLE IF NOT EXISTS supervisor_assignments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  location_id BIGINT UNSIGNED NOT NULL,
  scope_type ENUM('store', 'floor', 'department', 'section') NOT NULL,
  floor_id BIGINT UNSIGNED NULL,
  department_id BIGINT UNSIGNED NULL,
  section_id BIGINT UNSIGNED NULL,
  role_id BIGINT UNSIGNED NULL,
  is_primary TINYINT(1) NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  assigned_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_sup_assign_emp (employee_id, is_active),
  KEY idx_sup_assign_loc (location_id, scope_type, is_active),
  KEY idx_sup_assign_floor (floor_id, is_active),
  KEY idx_sup_assign_dept (department_id, is_active),
  KEY idx_sup_assign_sec (section_id, is_active),
  CONSTRAINT fk_sa_employee FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE CASCADE,
  CONSTRAINT fk_sa_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_sa_floor FOREIGN KEY (floor_id) REFERENCES mall_floors (id) ON DELETE CASCADE,
  CONSTRAINT fk_sa_department FOREIGN KEY (department_id) REFERENCES departments (id) ON DELETE CASCADE,
  CONSTRAINT fk_sa_section FOREIGN KEY (section_id) REFERENCES mall_sections (id) ON DELETE CASCADE,
  CONSTRAINT fk_sa_role FOREIGN KEY (role_id) REFERENCES roles (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Ensure the 3 BSC Textiles store locations exist
INSERT IGNORE INTO locations (name, code, city, state, country, timezone, is_active) VALUES
  ('Davanagere', 'DAV', 'Davanagere', 'Karnataka', 'India', 'Asia/Kolkata', 1),
  ('Shivamogga', 'SHI', 'Shivamogga', 'Karnataka', 'India', 'Asia/Kolkata', 1),
  ('Belagavi', 'BEL', 'Belagavi', 'Karnataka', 'India', 'Asia/Kolkata', 1);

-- 8. Ensure standard floors exist for each of the 3 stores
INSERT IGNORE INTO mall_floors (location_id, name, code, sort_order, is_active)
SELECT l.id, f.name, f.code, f.sort_order, 1
FROM locations l
CROSS JOIN (
  SELECT 'Ground Floor' AS name, 'GF' AS code, 1 AS sort_order
  UNION ALL SELECT 'First Floor', 'FF', 2
  UNION ALL SELECT 'Central Operations & Billing', 'CO', 3
) f
WHERE l.code IN ('DAV', 'SHI', 'BEL');

-- 9. Ensure store-scoped departments exist for each of the 3 stores
INSERT IGNORE INTO departments (name, code, location_id, floor_id, description, is_active)
SELECT 'Billing', CONCAT(l.code, '-BILL'), l.id,
       (SELECT id FROM mall_floors WHERE location_id = l.id AND code = 'CO' LIMIT 1),
       'Billing & Cashier Operations', 1
FROM locations l WHERE l.code IN ('DAV', 'SHI', 'BEL');

INSERT IGNORE INTO departments (name, code, location_id, floor_id, description, is_active)
SELECT 'Saree Department', CONCAT(l.code, '-SAREE'), l.id,
       (SELECT id FROM mall_floors WHERE location_id = l.id AND code = 'GF' LIMIT 1),
       'Ground Floor Saree & Ethnic Wear', 1
FROM locations l WHERE l.code IN ('DAV', 'SHI', 'BEL');

INSERT IGNORE INTO departments (name, code, location_id, floor_id, description, is_active)
SELECT 'Kids Department', CONCAT(l.code, '-KIDS'), l.id,
       (SELECT id FROM mall_floors WHERE location_id = l.id AND code = 'FF' LIMIT 1),
       'First Floor Kids Wear', 1
FROM locations l WHERE l.code IN ('DAV', 'SHI', 'BEL');

INSERT IGNORE INTO departments (name, code, location_id, floor_id, description, is_active)
SELECT 'Ladies Department', CONCAT(l.code, '-LADIES'), l.id,
       (SELECT id FROM mall_floors WHERE location_id = l.id AND code = 'FF' LIMIT 1),
       'First Floor Ladies Wear', 1
FROM locations l WHERE l.code IN ('DAV', 'SHI', 'BEL');

INSERT IGNORE INTO departments (name, code, location_id, floor_id, description, is_active)
SELECT 'Mens Department', CONCAT(l.code, '-MENS'), l.id,
       (SELECT id FROM mall_floors WHERE location_id = l.id AND code = 'FF' LIMIT 1),
       'First Floor Mens Wear', 1
FROM locations l WHERE l.code IN ('DAV', 'SHI', 'BEL');

INSERT IGNORE INTO departments (name, code, location_id, floor_id, description, is_active)
SELECT 'Central Operations', CONCAT(l.code, '-COPS'), l.id,
       (SELECT id FROM mall_floors WHERE location_id = l.id AND code = 'CO' LIMIT 1),
       'VM, Data Analyst, Stock, Tailors, Packing & Maintenance', 1
FROM locations l WHERE l.code IN ('DAV', 'SHI', 'BEL');

-- 10. Ensure default sections exist per store
INSERT IGNORE INTO mall_sections (location_id, floor_id, department_id, name, code, is_active)
SELECT l.id,
       (SELECT id FROM mall_floors WHERE location_id = l.id AND code = 'CO' LIMIT 1),
       (SELECT id FROM departments WHERE code = CONCAT(l.code, '-BILL') LIMIT 1),
       'Billing Counter', CONCAT(l.code, '-SEC-BILL'), 1
FROM locations l WHERE l.code IN ('DAV', 'SHI', 'BEL');

INSERT IGNORE INTO mall_sections (location_id, floor_id, department_id, name, code, is_active)
SELECT l.id,
       (SELECT id FROM mall_floors WHERE location_id = l.id AND code = 'CO' LIMIT 1),
       (SELECT id FROM departments WHERE code = CONCAT(l.code, '-BILL') LIMIT 1),
       'Cashier Desk', CONCAT(l.code, '-SEC-CASH'), 1
FROM locations l WHERE l.code IN ('DAV', 'SHI', 'BEL');

INSERT IGNORE INTO mall_sections (location_id, floor_id, department_id, name, code, is_active)
SELECT l.id,
       (SELECT id FROM mall_floors WHERE location_id = l.id AND code = 'GF' LIMIT 1),
       (SELECT id FROM departments WHERE code = CONCAT(l.code, '-SAREE') LIMIT 1),
       'Silk & Bridal Sarees', CONCAT(l.code, '-SEC-SAREE-1'), 1
FROM locations l WHERE l.code IN ('DAV', 'SHI', 'BEL');

INSERT IGNORE INTO mall_sections (location_id, floor_id, department_id, name, code, is_active)
SELECT l.id,
       (SELECT id FROM mall_floors WHERE location_id = l.id AND code = 'GF' LIMIT 1),
       (SELECT id FROM departments WHERE code = CONCAT(l.code, '-SAREE') LIMIT 1),
       'Daily & Fancy Sarees', CONCAT(l.code, '-SEC-SAREE-2'), 1
FROM locations l WHERE l.code IN ('DAV', 'SHI', 'BEL');

INSERT IGNORE INTO mall_sections (location_id, floor_id, department_id, name, code, is_active)
SELECT l.id,
       (SELECT id FROM mall_floors WHERE location_id = l.id AND code = 'FF' LIMIT 1),
       (SELECT id FROM departments WHERE code = CONCAT(l.code, '-KIDS') LIMIT 1),
       'Kids Section', CONCAT(l.code, '-SEC-KIDS'), 1
FROM locations l WHERE l.code IN ('DAV', 'SHI', 'BEL');

INSERT IGNORE INTO mall_sections (location_id, floor_id, department_id, name, code, is_active)
SELECT l.id,
       (SELECT id FROM mall_floors WHERE location_id = l.id AND code = 'FF' LIMIT 1),
       (SELECT id FROM departments WHERE code = CONCAT(l.code, '-LADIES') LIMIT 1),
       'Ladies Section', CONCAT(l.code, '-SEC-LADIES'), 1
FROM locations l WHERE l.code IN ('DAV', 'SHI', 'BEL');

INSERT IGNORE INTO mall_sections (location_id, floor_id, department_id, name, code, is_active)
SELECT l.id,
       (SELECT id FROM mall_floors WHERE location_id = l.id AND code = 'FF' LIMIT 1),
       (SELECT id FROM departments WHERE code = CONCAT(l.code, '-MENS') LIMIT 1),
       'Mens Section', CONCAT(l.code, '-SEC-MENS'), 1
FROM locations l WHERE l.code IN ('DAV', 'SHI', 'BEL');

INSERT IGNORE INTO mall_sections (location_id, floor_id, department_id, name, code, is_active)
SELECT l.id,
       (SELECT id FROM mall_floors WHERE location_id = l.id AND code = 'CO' LIMIT 1),
       (SELECT id FROM departments WHERE code = CONCAT(l.code, '-COPS') LIMIT 1),
       'Stock & Packing', CONCAT(l.code, '-SEC-STOCK'), 1
FROM locations l WHERE l.code IN ('DAV', 'SHI', 'BEL');

INSERT IGNORE INTO mall_sections (location_id, floor_id, department_id, name, code, is_active)
SELECT l.id,
       (SELECT id FROM mall_floors WHERE location_id = l.id AND code = 'CO' LIMIT 1),
       (SELECT id FROM departments WHERE code = CONCAT(l.code, '-COPS') LIMIT 1),
       'Tailoring & Alterations', CONCAT(l.code, '-SEC-TAILOR'), 1
FROM locations l WHERE l.code IN ('DAV', 'SHI', 'BEL');

INSERT IGNORE INTO mall_sections (location_id, floor_id, department_id, name, code, is_active)
SELECT l.id,
       (SELECT id FROM mall_floors WHERE location_id = l.id AND code = 'CO' LIMIT 1),
       (SELECT id FROM departments WHERE code = CONCAT(l.code, '-COPS') LIMIT 1),
       'Visual Merchandising & Maintenance', CONCAT(l.code, '-SEC-VM'), 1
FROM locations l WHERE l.code IN ('DAV', 'SHI', 'BEL');

-- 11. Ensure operational designations exist
INSERT IGNORE INTO designations (title, department_id, level, is_active) VALUES
  ('Billing Supervisor', NULL, 10, 1),
  ('Cashier Supervisor', NULL, 10, 1),
  ('Ground Floor Supervisor', NULL, 12, 1),
  ('Saree Department Head', NULL, 13, 1),
  ('Saree Section Supervisor', NULL, 10, 1),
  ('First Floor Supervisor', NULL, 12, 1),
  ('Kids Supervisor', NULL, 10, 1),
  ('Ladies Supervisor', NULL, 10, 1),
  ('Mens Supervisor', NULL, 10, 1),
  ('Section Supervisor', NULL, 10, 1),
  ('Visual Merchandising (VM)', NULL, 8, 1),
  ('Data Analyst', NULL, 9, 1),
  ('Floor Operations Manager', NULL, 15, 1),
  ('Assistant Store Manager', NULL, 14, 1),
  ('Junior Admin Manager', NULL, 11, 1),
  ('Stock Inward/Outward Manager', NULL, 11, 1),
  ('Tailors', NULL, 5, 1),
  ('Packing Supervisor', NULL, 9, 1),
  ('Floor Maintenance Supervisor', NULL, 9, 1);
