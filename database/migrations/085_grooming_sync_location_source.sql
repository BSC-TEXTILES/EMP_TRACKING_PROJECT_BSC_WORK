-- 085: Grooming checklist shared by the shop Daily Checklist and the Attendance register.
-- Each row records the shop it was completed in and which screen completed it.
-- (employee_id, work_date, item_key) stays unique, so a repeated action cannot duplicate.
-- Non-destructive, idempotent migration.

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employee_grooming_checklists' AND COLUMN_NAME = 'location_id');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE employee_grooming_checklists ADD COLUMN location_id BIGINT UNSIGNED NULL AFTER employee_id',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employee_grooming_checklists' AND COLUMN_NAME = 'source');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE employee_grooming_checklists ADD COLUMN source VARCHAR(24) NOT NULL DEFAULT ''attendance'' AFTER remarks',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employee_grooming_checklists' AND INDEX_NAME = 'idx_egc_loc_date');
SET @sql := IF(@has_idx = 0,
  'ALTER TABLE employee_grooming_checklists ADD KEY idx_egc_loc_date (location_id, work_date)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_fk := (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employee_grooming_checklists' AND CONSTRAINT_NAME = 'fk_egc_employee');
SET @sql := IF(@has_fk = 0,
  'ALTER TABLE employee_grooming_checklists ADD CONSTRAINT fk_egc_employee FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_fk := (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employee_grooming_checklists' AND CONSTRAINT_NAME = 'fk_egc_location');
SET @sql := IF(@has_fk = 0,
  'ALTER TABLE employee_grooming_checklists ADD CONSTRAINT fk_egc_location FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE SET NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_fk := (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employee_grooming_checklists' AND CONSTRAINT_NAME = 'fk_egc_checked_by');
SET @sql := IF(@has_fk = 0,
  'ALTER TABLE employee_grooming_checklists ADD CONSTRAINT fk_egc_checked_by FOREIGN KEY (checked_by) REFERENCES employees(id) ON DELETE SET NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

UPDATE employee_grooming_checklists g JOIN employees e ON e.id = g.employee_id
SET g.location_id = e.location_id
WHERE g.location_id IS NULL;

-- Policy list: Hair Tied (women only), Shoes, Decent Dress, No Phone, No Chocolate.
INSERT INTO grooming_checklist_policies (location_id, department_id, section_id, designation_id, gender, item_key, item_label, sort_order, is_active)
SELECT NULL, NULL, NULL, NULL, NULL, 'no_chocolate', 'No Chocolate', 5, 1
WHERE NOT EXISTS (SELECT 1 FROM grooming_checklist_policies WHERE item_key = 'no_chocolate');

UPDATE grooming_checklist_policies SET gender = 'female', item_label = 'Hair Tied' WHERE item_key = 'hair_tied';
UPDATE grooming_checklist_policies SET is_active = 1 WHERE item_key = 'no_chocolate';
