-- 076: Department-Wise Daily Stock Reporting & Traceable Transactions
-- Keeps existing `stock_items` and `stock_movements` intact while adding department-level daily
-- Opening Balance, Inward, Stock Opened (separate operational metric), Outward, Damaged, and Closing Stock.

-- 1. Link stock_items optionally to department_id for department-level traceability
SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'stock_items' AND COLUMN_NAME = 'department_id');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE stock_items ADD COLUMN department_id BIGINT UNSIGNED NULL AFTER floor_id',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. Daily Department Stock Ledger
CREATE TABLE IF NOT EXISTS department_stock_daily (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  stock_date DATE NOT NULL,
  location_id BIGINT UNSIGNED NOT NULL,
  floor_id BIGINT UNSIGNED NULL,
  department_id BIGINT UNSIGNED NOT NULL,
  section_id BIGINT UNSIGNED NULL,
  unit VARCHAR(24) NOT NULL DEFAULT 'pcs',
  opening_stock_balance DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  opening_stock_date DATE NOT NULL,
  prev_closing_balance DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  inward_qty DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  cartons_received INT NOT NULL DEFAULT 0,
  cartons_opened INT NOT NULL DEFAULT 0,
  items_opened_from_cartons DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  outward_qty DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  damaged_qty DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  closing_stock DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  verification_status ENUM('pending','verified','rejected') NOT NULL DEFAULT 'pending',
  verified_by BIGINT UNSIGNED NULL,
  verified_at DATETIME(3) NULL,
  verification_note VARCHAR(255) NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_dept_stock_daily (stock_date, location_id, department_id, section_id, unit),
  KEY idx_dsd_date_loc (stock_date, location_id),
  KEY idx_dsd_dept (department_id, stock_date),
  KEY idx_dsd_verify (verification_status, stock_date),
  CONSTRAINT fk_dsd_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_dsd_floor FOREIGN KEY (floor_id) REFERENCES mall_floors (id) ON DELETE SET NULL,
  CONSTRAINT fk_dsd_department FOREIGN KEY (department_id) REFERENCES departments (id) ON DELETE CASCADE,
  CONSTRAINT fk_dsd_section FOREIGN KEY (section_id) REFERENCES mall_sections (id) ON DELETE SET NULL,
  CONSTRAINT fk_dsd_created_by FOREIGN KEY (created_by) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Traceable Department Stock Transactions
CREATE TABLE IF NOT EXISTS department_stock_transactions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  daily_id BIGINT UNSIGNED NOT NULL,
  stock_date DATE NOT NULL,
  location_id BIGINT UNSIGNED NOT NULL,
  floor_id BIGINT UNSIGNED NULL,
  department_id BIGINT UNSIGNED NOT NULL,
  section_id BIGINT UNSIGNED NULL,
  tx_type ENUM('opening','inward','opened','outward','damaged','correction') NOT NULL,
  quantity DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  cartons_count INT NOT NULL DEFAULT 0,
  unit VARCHAR(24) NOT NULL DEFAULT 'pcs',
  supplier_name VARCHAR(160) NULL,
  reference_no VARCHAR(80) NULL,
  destination_department_id BIGINT UNSIGNED NULL,
  destination_name VARCHAR(160) NULL,
  damage_reason VARCHAR(255) NULL,
  evidence_file_id BIGINT UNSIGNED NULL,
  evidence_url VARCHAR(500) NULL,
  responsible_employee_id BIGINT UNSIGNED NULL,
  authorized_by_employee_id BIGINT UNSIGNED NULL,
  tx_timestamp DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  remarks VARCHAR(500) NULL,
  is_correction TINYINT(1) NOT NULL DEFAULT 0,
  correction_of_tx_id BIGINT UNSIGNED NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_dst_daily (daily_id, created_at),
  KEY idx_dst_loc_date (location_id, stock_date, tx_type),
  KEY idx_dst_dept_date (department_id, stock_date),
  KEY idx_dst_ref (location_id, tx_type, reference_no),
  CONSTRAINT fk_dst_daily FOREIGN KEY (daily_id) REFERENCES department_stock_daily (id) ON DELETE CASCADE,
  CONSTRAINT fk_dst_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_dst_department FOREIGN KEY (department_id) REFERENCES departments (id) ON DELETE CASCADE,
  CONSTRAINT fk_dst_created_by FOREIGN KEY (created_by) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
