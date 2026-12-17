-- 064: User-Wise Module Access, Full Project Access, ID Card Granular Permissions, Store/Floor/Section Access & Audit Trail
-- Non-destructive, idempotent migration.

CREATE TABLE IF NOT EXISTS user_access_profiles (
  employee_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  permission_mode ENUM('role_default','custom','full_access') NOT NULL DEFAULT 'role_default',
  full_project_access TINYINT(1) NOT NULL DEFAULT 0,
  id_card_mode ENUM('none','view_only','custom','full') NOT NULL DEFAULT 'none',
  all_locations TINYINT(1) NOT NULL DEFAULT 0,
  updated_by BIGINT UNSIGNED NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_uap_employee FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_module_permissions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  module_key VARCHAR(80) NOT NULL,
  can_view TINYINT(1) NOT NULL DEFAULT 0,
  can_create TINYINT(1) NOT NULL DEFAULT 0,
  can_edit TINYINT(1) NOT NULL DEFAULT 0,
  can_delete TINYINT(1) NOT NULL DEFAULT 0,
  can_export TINYINT(1) NOT NULL DEFAULT 0,
  can_approve TINYINT(1) NOT NULL DEFAULT 0,
  updated_by BIGINT UNSIGNED NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_user_module_perm (employee_id, module_key),
  KEY idx_ump_employee (employee_id),
  CONSTRAINT fk_ump_employee FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS employee_floor_access (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  floor_id BIGINT UNSIGNED NOT NULL,
  granted_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_emp_floor_access (employee_id, floor_id),
  CONSTRAINT fk_efa_employee FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE CASCADE,
  CONSTRAINT fk_efa_floor FOREIGN KEY (floor_id) REFERENCES mall_floors (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS employee_section_access (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  section_id BIGINT UNSIGNED NOT NULL,
  granted_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_emp_section_access (employee_id, section_id),
  CONSTRAINT fk_esa_employee FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE CASCADE,
  CONSTRAINT fk_esa_section FOREIGN KEY (section_id) REFERENCES mall_sections (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS permission_change_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  admin_employee_id BIGINT UNSIGNED NOT NULL,
  target_employee_id BIGINT UNSIGNED NOT NULL,
  module_key VARCHAR(80) NOT NULL,
  action_performed VARCHAR(80) NOT NULL,
  previous_value TEXT NULL,
  new_value TEXT NULL,
  location_scope VARCHAR(255) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_pcl_target (target_employee_id, created_at),
  KEY idx_pcl_admin (admin_employee_id, created_at),
  CONSTRAINT fk_pcl_admin FOREIGN KEY (admin_employee_id) REFERENCES employees (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pcl_target FOREIGN KEY (target_employee_id) REFERENCES employees (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Granular ID Card Module Permissions
INSERT IGNORE INTO permissions (code, module, description) VALUES
  ('id_card.view', 'id_card', 'View Employee ID Card'),
  ('id_card.create', 'id_card', 'Create Employee ID Card'),
  ('id_card.edit', 'id_card', 'Edit Employee ID Card'),
  ('id_card.delete', 'id_card', 'Delete Employee ID Card'),
  ('id_card.upload_photo', 'id_card', 'Upload Employee Photograph'),
  ('id_card.update_info', 'id_card', 'Update Employee Information on ID Card'),
  ('id_card.generate', 'id_card', 'Generate ID Card'),
  ('id_card.print', 'id_card', 'Print ID Card'),
  ('id_card.download', 'id_card', 'Download ID Card'),
  ('id_card.export', 'id_card', 'Export ID Card Records'),
  ('id_card.history', 'id_card', 'Access ID Card History'),
  ('id_card.templates', 'id_card', 'Manage ID Card Templates'),
  ('id_card.approve', 'id_card', 'Approve ID Card Requests');

-- Grant all ID card permissions to super_admin and hr_manager by default
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.slug IN ('super_admin', 'company_owner', 'hr_manager')
  AND p.module = 'id_card';
