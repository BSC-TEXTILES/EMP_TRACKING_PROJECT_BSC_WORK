-- 079: Department Issues Extensions & Query Management
-- Reuses existing `issues` table while adding section_id, attachment_url, and separate `department_queries`.

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'issues' AND COLUMN_NAME = 'section_id');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE issues ADD COLUMN section_id BIGINT UNSIGNED NULL AFTER department_id',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'issues' AND COLUMN_NAME = 'attachment_url');
SET @sql := IF(@has_col = 0,
  'ALTER TABLE issues ADD COLUMN attachment_url VARCHAR(500) NULL AFTER resolution',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS department_queries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  query_no VARCHAR(32) NOT NULL,
  location_id BIGINT UNSIGNED NOT NULL,
  department_id BIGINT UNSIGNED NULL,
  section_id BIGINT UNSIGNED NULL,
  target_role ENUM('section_supervisor','department_head','floor_operations_manager','assistant_store_manager','store_manager') NOT NULL,
  assigned_to BIGINT UNSIGNED NULL,
  raised_by BIGINT UNSIGNED NOT NULL,
  subject VARCHAR(200) NOT NULL,
  question TEXT NOT NULL,
  attachment_url VARCHAR(500) NULL,
  status ENUM('open','answered','closed') NOT NULL DEFAULT 'open',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_dq_no (query_no),
  KEY idx_dq_loc_dept (location_id, department_id, status),
  KEY idx_dq_raised (raised_by, status),
  KEY idx_dq_assigned (assigned_to, status),
  CONSTRAINT fk_dq_loc FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_dq_dept FOREIGN KEY (department_id) REFERENCES departments (id) ON DELETE SET NULL,
  CONSTRAINT fk_dq_sec FOREIGN KEY (section_id) REFERENCES mall_sections (id) ON DELETE SET NULL,
  CONSTRAINT fk_dq_assigned FOREIGN KEY (assigned_to) REFERENCES employees (id) ON DELETE SET NULL,
  CONSTRAINT fk_dq_raised FOREIGN KEY (raised_by) REFERENCES employees (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS department_query_replies (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  query_id BIGINT UNSIGNED NOT NULL,
  author_id BIGINT UNSIGNED NOT NULL,
  message TEXT NOT NULL,
  attachment_url VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_dqr_query (query_id, created_at),
  CONSTRAINT fk_dqr_query FOREIGN KEY (query_id) REFERENCES department_queries (id) ON DELETE CASCADE,
  CONSTRAINT fk_dqr_author FOREIGN KEY (author_id) REFERENCES employees (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
