-- 063: BSC Textiles Mall Management, Daily Floor Audit Checklist, Stock, Sales & Attendance Register
-- Non-destructive, idempotent migration. Preserves all existing employee, attendance, and operational data.

-- 1. Mall Floors
CREATE TABLE IF NOT EXISTS mall_floors (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  location_id BIGINT UNSIGNED NULL,
  name VARCHAR(120) NOT NULL,
  code VARCHAR(24) NOT NULL,
  sort_order INT NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_mall_floor_loc_code (location_id, code),
  KEY idx_mall_floor_loc (location_id, is_active),
  CONSTRAINT fk_mall_floor_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Mall Sections
CREATE TABLE IF NOT EXISTS mall_sections (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  floor_id BIGINT UNSIGNED NULL,
  department_id BIGINT UNSIGNED NULL,
  name VARCHAR(120) NOT NULL,
  code VARCHAR(24) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_mall_section_code (code),
  KEY idx_mall_section_floor (floor_id, is_active),
  CONSTRAINT fk_mall_section_floor FOREIGN KEY (floor_id) REFERENCES mall_floors (id) ON DELETE SET NULL,
  CONSTRAINT fk_mall_section_dept FOREIGN KEY (department_id) REFERENCES departments (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Link employees to floor_id and section_id safely
SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'floor_id');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE employees ADD COLUMN floor_id BIGINT UNSIGNED NULL AFTER location_id',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'section_id');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE employees ADD COLUMN section_id BIGINT UNSIGNED NULL AFTER floor_id',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance' AND COLUMN_NAME = 'marked_by');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE attendance ADD COLUMN marked_by BIGINT UNSIGNED NULL AFTER source',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 4. SOP Tasks Master (Morning Opening SOP / Night Closing SOP)
CREATE TABLE IF NOT EXISTS sop_tasks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(200) NOT NULL,
  description VARCHAR(500) NULL,
  department ENUM('Ambience & Utilities','Billing & Packing','General Operations','Stock Management') NOT NULL,
  shift ENUM('morning','night') NOT NULL DEFAULT 'morning',
  floor_id BIGINT UNSIGNED NULL,
  sort_order INT NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_sop_tasks_shift_dept (shift, department, is_active),
  KEY idx_sop_tasks_floor (floor_id),
  CONSTRAINT fk_sop_task_floor FOREIGN KEY (floor_id) REFERENCES mall_floors (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Floor Audit Reports (Saved Daily Checklist Snapshots)
CREATE TABLE IF NOT EXISTS floor_audit_reports (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  audit_date DATE NOT NULL,
  location_id BIGINT UNSIGNED NULL,
  floor_id BIGINT UNSIGNED NOT NULL,
  shift ENUM('morning','night') NOT NULL,
  manager_id BIGINT UNSIGNED NULL,
  total_tasks INT NOT NULL DEFAULT 0,
  compliant_count INT NOT NULL DEFAULT 0,
  need_action_count INT NOT NULL DEFAULT 0,
  na_count INT NOT NULL DEFAULT 0,
  compliance_score DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  submitted_by BIGINT UNSIGNED NOT NULL,
  submitted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_floor_audit_date_loc_floor_shift (audit_date, location_id, floor_id, shift),
  KEY idx_floor_audit_date (audit_date, shift),
  KEY idx_floor_audit_manager (manager_id),
  CONSTRAINT fk_audit_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE SET NULL,
  CONSTRAINT fk_audit_floor FOREIGN KEY (floor_id) REFERENCES mall_floors (id) ON DELETE CASCADE,
  CONSTRAINT fk_audit_manager FOREIGN KEY (manager_id) REFERENCES employees (id) ON DELETE SET NULL,
  CONSTRAINT fk_audit_submitted_by FOREIGN KEY (submitted_by) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Floor Audit Items (Immutable historical task snapshots + responses)
CREATE TABLE IF NOT EXISTS floor_audit_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  report_id BIGINT UNSIGNED NOT NULL,
  sop_task_id BIGINT UNSIGNED NULL,
  task_title_snapshot VARCHAR(200) NOT NULL,
  task_description_snapshot VARCHAR(500) NULL,
  department_snapshot VARCHAR(80) NOT NULL,
  sort_order_snapshot INT NOT NULL DEFAULT 1,
  status ENUM('compliant','need_action','na','unanswered') NOT NULL DEFAULT 'unanswered',
  notes VARCHAR(1000) NULL,
  action_status ENUM('open','in_progress','resolved') NOT NULL DEFAULT 'open',
  responsible_employee_id BIGINT UNSIGNED NULL,
  reviewed_by BIGINT UNSIGNED NULL,
  reviewed_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_audit_item_report_task (report_id, sop_task_id),
  KEY idx_audit_item_status (status, action_status),
  CONSTRAINT fk_audit_item_report FOREIGN KEY (report_id) REFERENCES floor_audit_reports (id) ON DELETE CASCADE,
  CONSTRAINT fk_audit_item_task FOREIGN KEY (sop_task_id) REFERENCES sop_tasks (id) ON DELETE SET NULL,
  CONSTRAINT fk_audit_item_resp FOREIGN KEY (responsible_employee_id) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Stock Items & Movements
CREATE TABLE IF NOT EXISTS stock_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  location_id BIGINT UNSIGNED NOT NULL,
  floor_id BIGINT UNSIGNED NULL,
  sku VARCHAR(64) NOT NULL,
  name VARCHAR(160) NOT NULL,
  category VARCHAR(80) NOT NULL,
  unit VARCHAR(24) NOT NULL DEFAULT 'pcs',
  opening_qty DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  received_qty DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  issued_qty DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  adjusted_qty DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  current_qty DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  unit_price DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  reorder_level DECIMAL(12,2) NOT NULL DEFAULT 5.00,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_stock_loc_sku (location_id, sku),
  KEY idx_stock_category (category, is_active),
  KEY idx_stock_low (current_qty, reorder_level),
  CONSTRAINT fk_stock_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_stock_floor FOREIGN KEY (floor_id) REFERENCES mall_floors (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS stock_movements (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  item_id BIGINT UNSIGNED NOT NULL,
  location_id BIGINT UNSIGNED NOT NULL,
  movement_type ENUM('opening','received','issued','adjustment') NOT NULL,
  quantity DECIMAL(12,2) NOT NULL,
  unit_price DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  balance_after DECIMAL(12,2) NOT NULL,
  reference_no VARCHAR(80) NULL,
  notes VARCHAR(255) NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_stock_mov_item (item_id, created_at),
  KEY idx_stock_mov_loc (location_id, created_at),
  CONSTRAINT fk_stock_mov_item FOREIGN KEY (item_id) REFERENCES stock_items (id) ON DELETE CASCADE,
  CONSTRAINT fk_stock_mov_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Sales Entries
CREATE TABLE IF NOT EXISTS sales_entries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  location_id BIGINT UNSIGNED NOT NULL,
  floor_id BIGINT UNSIGNED NULL,
  bill_number VARCHAR(64) NOT NULL,
  sale_date DATE NOT NULL,
  customer_name VARCHAR(120) NULL,
  customer_phone VARCHAR(24) NULL,
  payment_method ENUM('cash','card','upi','credit','mixed') NOT NULL DEFAULT 'cash',
  amount DECIMAL(12,2) NOT NULL,
  discount_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  net_amount DECIMAL(12,2) NOT NULL,
  items_count INT UNSIGNED NOT NULL DEFAULT 1,
  notes VARCHAR(255) NULL,
  entered_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_sales_loc_bill (location_id, bill_number),
  KEY idx_sales_date_loc (sale_date, location_id),
  KEY idx_sales_entered_by (entered_by),
  CONSTRAINT fk_sales_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_sales_floor FOREIGN KEY (floor_id) REFERENCES mall_floors (id) ON DELETE SET NULL,
  CONSTRAINT fk_sales_entered_by FOREIGN KEY (entered_by) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. Seed Default Mall Floors & Sections (idempotent)
INSERT IGNORE INTO mall_floors (location_id, name, code, sort_order) VALUES
  (NULL, 'Ground Floor', 'GF', 1),
  (NULL, 'First Floor', '1F', 2),
  (NULL, 'Second Floor', '2F', 3),
  (NULL, 'Third Floor', '3F', 4),
  (NULL, 'Basement', 'B1', 0);

INSERT IGNORE INTO mall_sections (floor_id, department_id, name, code) VALUES
  ((SELECT id FROM mall_floors WHERE code = 'GF' LIMIT 1), NULL, 'Sarees & Ethnic', 'SAREES'),
  ((SELECT id FROM mall_floors WHERE code = '1F' LIMIT 1), NULL, 'Womenswear & Kurtis', 'WOMEN'),
  ((SELECT id FROM mall_floors WHERE code = '2F' LIMIT 1), NULL, 'Menswear & Formals', 'MEN'),
  ((SELECT id FROM mall_floors WHERE code = '3F' LIMIT 1), NULL, 'Kids & Infants', 'KIDS'),
  ((SELECT id FROM mall_floors WHERE code = 'GF' LIMIT 1), NULL, 'Billing & Packing', 'BILLING'),
  ((SELECT id FROM mall_floors WHERE code = 'GF' LIMIT 1), NULL, 'Ambience & Utilities', 'AMBIENCE'),
  ((SELECT id FROM mall_floors WHERE code = 'GF' LIMIT 1), NULL, 'General Operations', 'GENOPS'),
  ((SELECT id FROM mall_floors WHERE code = 'B1' LIMIT 1), NULL, 'Stock Management', 'STOCK');

-- 10. Seed Default Morning Opening SOP & Night Closing SOP Tasks (only if sop_tasks is empty)
INSERT INTO sop_tasks (title, description, department, shift, floor_id, sort_order, is_active)
SELECT * FROM (
  SELECT 'Main entrance & glass facade cleaned' AS title, 'Ensure front glass doors, handles, and entrance lobby are spotless before opening.' AS description, 'Ambience & Utilities' AS department, 'morning' AS shift, NULL AS floor_id, 1 AS sort_order, 1 AS is_active
  UNION ALL SELECT 'Floor lighting, HVAC & music system ON', 'Verify all LED display lights, AC temperature (22-24C), and background music are active.', 'Ambience & Utilities', 'morning', NULL, 2, 1
  UNION ALL SELECT 'Trial rooms & mirrors sanitized', 'Check trial room locks, hooks, seating, and clean full-length mirrors.', 'Ambience & Utilities', 'morning', NULL, 3, 1
  UNION ALL SELECT 'POS billing terminals & barcode scanners tested', 'Boot all billing PCs, verify receipt paper rolls, and test UPI/Card terminals.', 'Billing & Packing', 'morning', NULL, 4, 1
  UNION ALL SELECT 'Carry bags & packing material stocked', 'Confirm sufficient stock of small, medium, and large BSC Textiles carry bags and tags.', 'Billing & Packing', 'morning', NULL, 5, 1
  UNION ALL SELECT 'Opening cash float verified', 'Count opening petty cash float in the cash drawer and match with previous night closing.', 'Billing & Packing', 'morning', NULL, 6, 1
  UNION ALL SELECT 'Staff uniform, ID cards & morning briefing', 'Verify all floor staff are in neat uniform with ID badges and conduct 5-min morning huddle.', 'General Operations', 'morning', NULL, 7, 1
  UNION ALL SELECT 'Mannequins & promotional signage updated', 'Check display mannequins, price tags, and active offer standees on the floor.', 'General Operations', 'morning', NULL, 8, 1
  UNION ALL SELECT 'Fast-moving racks replenished', 'Refill empty sizes and colors from back-office/basement stock before customers arrive.', 'Stock Management', 'morning', NULL, 9, 1
  UNION ALL SELECT 'Damaged or altered items logged', 'Segregate any damaged garments or alteration pieces and log them in the register.', 'Stock Management', 'morning', NULL, 10, 1
  -- Night Closing SOP
  UNION ALL SELECT 'All floor AC units & display lights turned OFF', 'Switch off main HVAC zones, trial room lights, and non-essential display lighting.', 'Ambience & Utilities', 'night', NULL, 1, 1
  UNION ALL SELECT 'Floor sweeping & waste bins cleared', 'Ensure all aisles are cleared of hangers, pins, and packaging waste before closing.', 'Ambience & Utilities', 'night', NULL, 2, 1
  UNION ALL SELECT 'Day-end POS settlement & cash tally completed', 'Run EDC card batch settlement, tally UPI/Cash totals against bill register.', 'Billing & Packing', 'night', NULL, 3, 1
  UNION ALL SELECT 'Cash drawer locked & safe deposit logged', 'Secure cash bag in main vault and record handover in the register.', 'Billing & Packing', 'night', NULL, 4, 1
  UNION ALL SELECT 'Garment racks aligned & folded neatly', 'Straighten hangers, refold display tables, and return trial room garments to racks.', 'General Operations', 'night', NULL, 5, 1
  UNION ALL SELECT 'Emergency exits & shutters locked & sealed', 'Verify rear fire exits, shutter locks, and CCTV recording indicators are active.', 'General Operations', 'night', NULL, 6, 1
  UNION ALL SELECT 'Day stock inward/outward entries reconciled', 'Ensure all GRNs, transfers, and stock adjustments for the day are entered in system.', 'Stock Management', 'night', NULL, 7, 1
  UNION ALL SELECT 'Low-stock alerts reviewed for next day', 'Flag critical size/SKU shortages for morning replenishment.', 'Stock Management', 'night', NULL, 8, 1
) AS seed
WHERE NOT EXISTS (SELECT 1 FROM sop_tasks LIMIT 1);

-- 11. Permissions for Mall Operations
INSERT IGNORE INTO permissions (code, module, description) VALUES
  ('mall.overview.view', 'mall', 'View operational mall overview dashboard'),
  ('checklist.view.own', 'checklist', 'View own daily floor audit checklist'),
  ('checklist.view.all', 'checklist', 'View all daily floor audit checklists across permitted locations'),
  ('checklist.manage', 'checklist', 'Create, edit SOP tasks and submit floor audits'),
  ('stock.view', 'stock', 'View stock inventory and valuation'),
  ('stock.manage', 'stock', 'Create and adjust stock items and movements'),
  ('sales.view', 'sales', 'View sales entries and summaries'),
  ('sales.manage', 'sales', 'Create and update sales entries'),
  ('mall.reports.view', 'reports', 'View and export consolidated mall operational reports');

-- Grant new permissions to admin/manager roles
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.slug IN ('super_admin','company_owner','executive','general_manager','location_manager','store_manager','hr_manager','manager')
  AND p.code IN ('mall.overview.view','checklist.view.own','checklist.view.all','checklist.manage','stock.view','stock.manage','sales.view','sales.manage','mall.reports.view');

-- Grant employee-only permissions to employee role (strict 3-folder access: My Details, My Attendance, My Daily Checklist)
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.slug = 'employee'
  AND p.code IN ('checklist.view.own');
