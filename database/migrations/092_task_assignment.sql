-- 092_task_assignment.sql
-- Which daily task set goes to which department and which people.
-- * task_assignment_rules: one row per task set and department. location_id NULL = every store;
--   a row with base_rule_id replaces that rule in one store. Departments are matched by name.
-- * task_templates: a store can have its own tasks, or its own copy of a common task.
-- * tasks.generated_key: date + person + task, unique, so a daily task is never created twice.
-- Nothing is deleted. Safe to run twice. Mirrored in backend/src/db/ensureStoreOpsSchema.ts.

CREATE TABLE IF NOT EXISTS task_assignment_rules (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  default_key VARCHAR(64) NULL,
  base_rule_id BIGINT UNSIGNED NULL,
  location_id BIGINT UNSIGNED NULL,
  task_set VARCHAR(100) NOT NULL,
  recipient ENUM('head','staff','floor') NOT NULL,
  department_name VARCHAR(160) NULL,
  designations VARCHAR(1000) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 1000,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_tar_default (default_key),
  UNIQUE KEY uq_tar_store_override (base_rule_id, location_id),
  KEY idx_tar_location (location_id, is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A default that was changed or switched off stays that way: existing keys are ignored.
INSERT IGNORE INTO task_assignment_rules (default_key, task_set, recipient, department_name, designations, sort_order) VALUES
  ('store_manager', 'Store Manager', 'staff', 'EXECUTIVE OFFICE', '["Store Manager"]', 10),
  ('assistant_store_manager', 'Assistant Store Manager', 'staff', 'EXECUTIVE OFFICE', '["Assistant Store Manager"]', 20),
  ('floor_manager', 'Floor Manager', 'floor', NULL, '["Floor Manager", "Floor Operation Manager"]', 30),
  ('section_supervisor_gf_sarees', 'Section Supervisor', 'head', 'GF - SAREES', NULL, 40),
  ('section_supervisor_1f_sarees', 'Section Supervisor', 'head', '1F - SAREES', NULL, 50),
  ('section_supervisor_2f_cosmetics', 'Section Supervisor', 'head', '2F - COSMETICS', NULL, 60),
  ('section_supervisor_2f_kids_wear', 'Section Supervisor', 'head', '2F - KIDS WEAR', NULL, 70),
  ('section_supervisor_2f_ladies_wear', 'Section Supervisor', 'head', '2F - LADIES WEAR', NULL, 80),
  ('section_supervisor_3f_home_furnishing', 'Section Supervisor', 'head', '3F - HOME FURNISHING', NULL, 90),
  ('section_supervisor_3f_mens_wear', 'Section Supervisor', 'head', '3F - MENS WEAR', NULL, 100),
  ('section_supervisor_brand_mens', 'Section Supervisor', 'head', 'BRAND MENS', NULL, 110),
  ('billing_supervisor', 'Billing Supervisor', 'head', 'BILLERS', NULL, 120),
  ('cashier_supervisor', 'Cashier Supervisor', 'head', 'CASHIERS', NULL, 130),
  ('cashier', 'Cashier', 'staff', 'CASHIERS', '["Cashier"]', 140),
  ('crm_manager', 'CRM Manager', 'head', 'CRM TEAM', NULL, 150),
  ('crm_executive', 'CRM Executive', 'staff', 'CRM TEAM', '["CRM", "CRM Executive"]', 160),
  ('warehouse_manager', 'Warehouse Manager', 'head', 'WAREHOUSE & STOCK', NULL, 170),
  ('warehouse_staff', 'Warehouse Staff', 'staff', 'WAREHOUSE & STOCK', '["Warehouse", "Warehouse Staff"]', 180);

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'task_templates' AND COLUMN_NAME = 'default_key');
SET @s := IF(@c = 0, 'ALTER TABLE task_templates ADD COLUMN default_key VARCHAR(64) NULL, ADD UNIQUE KEY uq_task_templates_default (default_key)', 'SELECT 1');
PREPARE stmt FROM @s;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'task_templates' AND COLUMN_NAME = 'location_id');
SET @s := IF(@c = 0, 'ALTER TABLE task_templates ADD COLUMN location_id BIGINT UNSIGNED NULL', 'SELECT 1');
PREPARE stmt FROM @s;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'task_templates' AND COLUMN_NAME = 'base_template_id');
SET @s := IF(@c = 0, 'ALTER TABLE task_templates ADD COLUMN base_template_id BIGINT UNSIGNED NULL, ADD UNIQUE KEY uq_task_templates_store_copy (base_template_id, location_id)', 'SELECT 1');
PREPARE stmt FROM @s;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'task_templates' AND COLUMN_NAME = 'updated_by');
SET @s := IF(@c = 0, 'ALTER TABLE task_templates ADD COLUMN updated_by BIGINT UNSIGNED NULL', 'SELECT 1');
PREPARE stmt FROM @s;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'task_templates' AND COLUMN_NAME = 'updated_at');
SET @s := IF(@c = 0, 'ALTER TABLE task_templates ADD COLUMN updated_at DATETIME(3) NULL ON UPDATE CURRENT_TIMESTAMP(3)', 'SELECT 1');
PREPARE stmt FROM @s;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tasks' AND COLUMN_NAME = 'template_id');
SET @s := IF(@c = 0, 'ALTER TABLE tasks ADD COLUMN template_id BIGINT UNSIGNED NULL, ADD KEY idx_tasks_template (template_id)', 'SELECT 1');
PREPARE stmt FROM @s;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tasks' AND COLUMN_NAME = 'generated_key');
SET @s := IF(@c = 0, 'ALTER TABLE tasks ADD COLUMN generated_key VARCHAR(64) NULL, ADD UNIQUE KEY uq_tasks_generated (generated_key)', 'SELECT 1');
PREPARE stmt FROM @s;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @c := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tasks' AND INDEX_NAME = 'idx_tasks_location_start');
SET @s := IF(@c = 0, 'ALTER TABLE tasks ADD KEY idx_tasks_location_start (location_id, start_date)', 'SELECT 1');
PREPARE stmt FROM @s;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
