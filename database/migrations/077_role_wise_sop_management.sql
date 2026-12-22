-- 077: Configurable Role-Wise SOP Templates & Date-Specific Execution
-- Preserves existing `sop_tasks` and `floor_audit_reports` while adding configurable
-- Location/Floor/Department/Section/Designation/Role/Shift/Time-slot SOP templates and execution.

CREATE TABLE IF NOT EXISTS role_sop_templates (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(64) NOT NULL,
  title VARCHAR(200) NOT NULL,
  description VARCHAR(500) NULL,
  category VARCHAR(80) NOT NULL,
  location_id BIGINT UNSIGNED NULL,
  floor_id BIGINT UNSIGNED NULL,
  department_id BIGINT UNSIGNED NULL,
  section_id BIGINT UNSIGNED NULL,
  designation_id BIGINT UNSIGNED NULL,
  role_id BIGINT UNSIGNED NULL,
  shift ENUM('morning','evening','night','both') NOT NULL DEFAULT 'both',
  time_slot VARCHAR(64) NULL,
  deadline_time TIME NULL,
  sort_order INT NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_role_sop_tpl_code (code),
  KEY idx_rst_cat_active (category, is_active),
  KEY idx_rst_role (role_id, is_active),
  KEY idx_rst_loc_dept (location_id, department_id, is_active),
  CONSTRAINT fk_rst_loc FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE SET NULL,
  CONSTRAINT fk_rst_floor FOREIGN KEY (floor_id) REFERENCES mall_floors (id) ON DELETE SET NULL,
  CONSTRAINT fk_rst_dept FOREIGN KEY (department_id) REFERENCES departments (id) ON DELETE SET NULL,
  CONSTRAINT fk_rst_sec FOREIGN KEY (section_id) REFERENCES mall_sections (id) ON DELETE SET NULL,
  CONSTRAINT fk_rst_desig FOREIGN KEY (designation_id) REFERENCES designations (id) ON DELETE SET NULL,
  CONSTRAINT fk_rst_role FOREIGN KEY (role_id) REFERENCES roles (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS role_sop_submissions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  sop_date DATE NOT NULL,
  template_id BIGINT UNSIGNED NOT NULL,
  location_id BIGINT UNSIGNED NULL,
  floor_id BIGINT UNSIGNED NULL,
  department_id BIGINT UNSIGNED NULL,
  section_id BIGINT UNSIGNED NULL,
  employee_id BIGINT UNSIGNED NOT NULL,
  status ENUM('pending','completed','not_completed','not_applicable') NOT NULL DEFAULT 'pending',
  remarks VARCHAR(500) NULL,
  photo_evidence_url VARCHAR(500) NULL,
  completed_at DATETIME(3) NULL,
  corrective_action VARCHAR(500) NULL,
  deadline_at DATETIME(3) NULL,
  verification_status ENUM('pending','verified','rejected') NOT NULL DEFAULT 'pending',
  verified_by BIGINT UNSIGNED NULL,
  verified_at DATETIME(3) NULL,
  verification_note VARCHAR(255) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_role_sop_sub (sop_date, template_id, employee_id),
  KEY idx_rss_date_emp (sop_date, employee_id, status),
  KEY idx_rss_loc_dept (sop_date, location_id, department_id),
  KEY idx_rss_verify (verification_status, sop_date),
  CONSTRAINT fk_rss_tpl FOREIGN KEY (template_id) REFERENCES role_sop_templates (id) ON DELETE CASCADE,
  CONSTRAINT fk_rss_emp FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE CASCADE,
  CONSTRAINT fk_rss_verified_by FOREIGN KEY (verified_by) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Seed configurable role-wise SOP templates for all 15 operational categories
INSERT IGNORE INTO role_sop_templates (code, title, category, role_id, shift, time_slot, deadline_time, sort_order, is_active)
SELECT v.code, v.title, v.category, r.id, v.shift, v.time_slot, v.deadline_time, v.sort_order, 1
FROM (
  -- Billing Supervisor
  SELECT 'SOP-BILL-1' AS code, 'Billing counter readiness' AS title, 'Billing Supervisor' AS category, 'billing_supervisor' AS slug, 'morning' AS shift, '09:30 - 10:30' AS time_slot, '10:30:00' AS deadline_time, 1 AS sort_order
  UNION ALL SELECT 'SOP-BILL-2', 'Pending bills verification', 'Billing Supervisor', 'billing_supervisor', 'both', '13:00 - 14:00', '14:00:00', 2
  UNION ALL SELECT 'SOP-BILL-3', 'Billing staff attendance', 'Billing Supervisor', 'billing_supervisor', 'morning', '09:30 - 10:15', '10:15:00', 3
  UNION ALL SELECT 'SOP-BILL-4', 'Billing operations inspection', 'Billing Supervisor', 'billing_supervisor', 'both', '16:00 - 17:00', '17:00:00', 4
  UNION ALL SELECT 'SOP-BILL-5', 'Closing reconciliation', 'Billing Supervisor', 'billing_supervisor', 'night', '20:30 - 21:30', '21:30:00', 5
  -- Cashier Supervisor
  UNION ALL SELECT 'SOP-CASH-1', 'Cash opening balance', 'Cashier Supervisor', 'cashier_supervisor', 'morning', '09:30 - 10:15', '10:15:00', 1
  UNION ALL SELECT 'SOP-CASH-2', 'Cashier attendance', 'Cashier Supervisor', 'cashier_supervisor', 'morning', '09:30 - 10:15', '10:15:00', 2
  UNION ALL SELECT 'SOP-CASH-3', 'UPI/card/cash reconciliation', 'Cashier Supervisor', 'cashier_supervisor', 'night', '20:30 - 21:15', '21:15:00', 3
  UNION ALL SELECT 'SOP-CASH-4', 'Cash handover', 'Cashier Supervisor', 'cashier_supervisor', 'night', '21:00 - 21:30', '21:30:00', 4
  UNION ALL SELECT 'SOP-CASH-5', 'Closing cash verification', 'Cashier Supervisor', 'cashier_supervisor', 'night', '21:15 - 21:45', '21:45:00', 5
  -- Saree Supervisor
  UNION ALL SELECT 'SOP-SAREE-1', 'Saree display inspection', 'Saree Supervisor', 'saree_section_supervisor', 'morning', '09:45 - 10:30', '10:30:00', 1
  UNION ALL SELECT 'SOP-SAREE-2', 'Staff attendance', 'Saree Supervisor', 'saree_section_supervisor', 'morning', '09:30 - 10:15', '10:15:00', 2
  UNION ALL SELECT 'SOP-SAREE-3', 'Stock availability', 'Saree Supervisor', 'saree_section_supervisor', 'both', '11:00 - 12:00', '12:00:00', 3
  UNION ALL SELECT 'SOP-SAREE-4', 'Size and design arrangement', 'Saree Supervisor', 'saree_section_supervisor', 'morning', '10:00 - 11:00', '11:00:00', 4
  UNION ALL SELECT 'SOP-SAREE-5', 'Customer service', 'Saree Supervisor', 'saree_section_supervisor', 'both', '15:00 - 17:00', '17:00:00', 5
  UNION ALL SELECT 'SOP-SAREE-6', 'Closing inspection', 'Saree Supervisor', 'saree_section_supervisor', 'night', '20:30 - 21:30', '21:30:00', 6
  -- Kids Supervisor
  UNION ALL SELECT 'SOP-KIDS-1', 'Size availability', 'Kids Supervisor', 'kids_supervisor', 'morning', '09:45 - 10:30', '10:30:00', 1
  UNION ALL SELECT 'SOP-KIDS-2', 'Product arrangement', 'Kids Supervisor', 'kids_supervisor', 'morning', '10:00 - 11:00', '11:00:00', 2
  UNION ALL SELECT 'SOP-KIDS-3', 'Stock replenishment', 'Kids Supervisor', 'kids_supervisor', 'both', '14:00 - 15:00', '15:00:00', 3
  UNION ALL SELECT 'SOP-KIDS-4', 'Staff allocation', 'Kids Supervisor', 'kids_supervisor', 'morning', '09:30 - 10:15', '10:15:00', 4
  UNION ALL SELECT 'SOP-KIDS-5', 'Display inspection', 'Kids Supervisor', 'kids_supervisor', 'both', '12:00 - 13:00', '13:00:00', 5
  UNION ALL SELECT 'SOP-KIDS-6', 'Closing checklist', 'Kids Supervisor', 'kids_supervisor', 'night', '20:30 - 21:30', '21:30:00', 6
  -- Ladies Supervisor
  UNION ALL SELECT 'SOP-LADIES-1', 'Department cleanliness', 'Ladies Supervisor', 'ladies_supervisor', 'morning', '09:30 - 10:15', '10:15:00', 1
  UNION ALL SELECT 'SOP-LADIES-2', 'Product arrangement', 'Ladies Supervisor', 'ladies_supervisor', 'morning', '10:00 - 11:00', '11:00:00', 2
  UNION ALL SELECT 'SOP-LADIES-3', 'Stock availability', 'Ladies Supervisor', 'ladies_supervisor', 'both', '11:30 - 12:30', '12:30:00', 3
  UNION ALL SELECT 'SOP-LADIES-4', 'Staff allocation', 'Ladies Supervisor', 'ladies_supervisor', 'morning', '09:30 - 10:15', '10:15:00', 4
  UNION ALL SELECT 'SOP-LADIES-5', 'Customer complaints', 'Ladies Supervisor', 'ladies_supervisor', 'both', '17:00 - 18:00', '18:00:00', 5
  UNION ALL SELECT 'SOP-LADIES-6', 'Closing inspection', 'Ladies Supervisor', 'ladies_supervisor', 'night', '20:30 - 21:30', '21:30:00', 6
  -- Mens Supervisor
  UNION ALL SELECT 'SOP-MENS-1', 'Size availability', 'Mens Supervisor', 'mens_supervisor', 'morning', '09:45 - 10:30', '10:30:00', 1
  UNION ALL SELECT 'SOP-MENS-2', 'Product arrangement', 'Mens Supervisor', 'mens_supervisor', 'morning', '10:00 - 11:00', '11:00:00', 2
  UNION ALL SELECT 'SOP-MENS-3', 'Stock availability', 'Mens Supervisor', 'mens_supervisor', 'both', '12:00 - 13:00', '13:00:00', 3
  UNION ALL SELECT 'SOP-MENS-4', 'Display inspection', 'Mens Supervisor', 'mens_supervisor', 'both', '15:00 - 16:00', '16:00:00', 4
  UNION ALL SELECT 'SOP-MENS-5', 'Staff allocation', 'Mens Supervisor', 'mens_supervisor', 'morning', '09:30 - 10:15', '10:15:00', 5
  UNION ALL SELECT 'SOP-MENS-6', 'Closing inspection', 'Mens Supervisor', 'mens_supervisor', 'night', '20:30 - 21:30', '21:30:00', 6
  -- VM
  UNION ALL SELECT 'SOP-VM-1', 'Mannequin arrangement', 'VM', 'visual_merchandising', 'morning', '09:30 - 11:00', '11:00:00', 1
  UNION ALL SELECT 'SOP-VM-2', 'Visual display', 'VM', 'visual_merchandising', 'morning', '10:00 - 11:30', '11:30:00', 2
  UNION ALL SELECT 'SOP-VM-3', 'Signage', 'VM', 'visual_merchandising', 'both', '11:30 - 12:30', '12:30:00', 3
  UNION ALL SELECT 'SOP-VM-4', 'Promotional display', 'VM', 'visual_merchandising', 'both', '14:00 - 15:30', '15:30:00', 4
  UNION ALL SELECT 'SOP-VM-5', 'Lighting and presentation', 'VM', 'visual_merchandising', 'night', '18:00 - 19:00', '19:00:00', 5
  -- Data Analyst
  UNION ALL SELECT 'SOP-DA-1', 'Attendance data verification', 'Data Analyst', 'data_analyst', 'morning', '10:30 - 11:30', '11:30:00', 1
  UNION ALL SELECT 'SOP-DA-2', 'Sales data verification', 'Data Analyst', 'data_analyst', 'both', '15:00 - 16:30', '16:30:00', 2
  UNION ALL SELECT 'SOP-DA-3', 'Stock data verification', 'Data Analyst', 'data_analyst', 'both', '16:30 - 18:00', '18:00:00', 3
  UNION ALL SELECT 'SOP-DA-4', 'Daily report preparation', 'Data Analyst', 'data_analyst', 'night', '19:00 - 20:30', '20:30:00', 4
  UNION ALL SELECT 'SOP-DA-5', 'Data discrepancy reporting', 'Data Analyst', 'data_analyst', 'night', '20:30 - 21:15', '21:15:00', 5
  -- Floor Operations Manager
  UNION ALL SELECT 'SOP-FOM-1', 'Floor inspection', 'Floor Operations Manager', 'floor_operations_manager', 'morning', '09:30 - 10:30', '10:30:00', 1
  UNION ALL SELECT 'SOP-FOM-2', 'Department performance', 'Floor Operations Manager', 'floor_operations_manager', 'both', '14:00 - 15:30', '15:30:00', 2
  UNION ALL SELECT 'SOP-FOM-3', 'Staff allocation', 'Floor Operations Manager', 'floor_operations_manager', 'morning', '09:30 - 10:30', '10:30:00', 3
  UNION ALL SELECT 'SOP-FOM-4', 'Operational issue review', 'Floor Operations Manager', 'floor_operations_manager', 'both', '17:00 - 18:00', '18:00:00', 4
  UNION ALL SELECT 'SOP-FOM-5', 'Supervisor report verification', 'Floor Operations Manager', 'floor_operations_manager', 'night', '20:30 - 21:30', '21:30:00', 5
  -- Assistant Store Manager
  UNION ALL SELECT 'SOP-ASM-1', 'Overall floor inspection', 'Assistant Store Manager', 'assistant_store_manager', 'morning', '09:30 - 10:45', '10:45:00', 1
  UNION ALL SELECT 'SOP-ASM-2', 'Department report verification', 'Assistant Store Manager', 'assistant_store_manager', 'both', '16:00 - 17:30', '17:30:00', 2
  UNION ALL SELECT 'SOP-ASM-3', 'Task review', 'Assistant Store Manager', 'assistant_store_manager', 'both', '14:00 - 15:00', '15:00:00', 3
  UNION ALL SELECT 'SOP-ASM-4', 'Issue escalation', 'Assistant Store Manager', 'assistant_store_manager', 'both', '17:30 - 18:30', '18:30:00', 4
  UNION ALL SELECT 'SOP-ASM-5', 'Closing operations', 'Assistant Store Manager', 'assistant_store_manager', 'night', '21:00 - 21:45', '21:45:00', 5
  -- Junior Admin Manager
  UNION ALL SELECT 'SOP-JAM-1', 'Administrative checklist', 'Junior Admin Manager', 'junior_admin_manager', 'morning', '09:30 - 10:30', '10:30:00', 1
  UNION ALL SELECT 'SOP-JAM-2', 'Documentation', 'Junior Admin Manager', 'junior_admin_manager', 'both', '12:00 - 14:00', '14:00:00', 2
  UNION ALL SELECT 'SOP-JAM-3', 'Compliance', 'Junior Admin Manager', 'junior_admin_manager', 'both', '15:00 - 16:00', '16:00:00', 3
  UNION ALL SELECT 'SOP-JAM-4', 'Employee records', 'Junior Admin Manager', 'junior_admin_manager', 'both', '16:00 - 17:30', '17:30:00', 4
  UNION ALL SELECT 'SOP-JAM-5', 'Administrative issues', 'Junior Admin Manager', 'junior_admin_manager', 'night', '18:00 - 19:00', '19:00:00', 5
  -- Stock Inward/Outward Manager
  UNION ALL SELECT 'SOP-STK-1', 'Inward verification', 'Stock Inward/Outward Manager', 'stock_inward_outward_manager', 'morning', '10:00 - 12:00', '12:00:00', 1
  UNION ALL SELECT 'SOP-STK-2', 'Outward verification', 'Stock Inward/Outward Manager', 'stock_inward_outward_manager', 'both', '14:00 - 16:00', '16:00:00', 2
  UNION ALL SELECT 'SOP-STK-3', 'Stock transfer', 'Stock Inward/Outward Manager', 'stock_inward_outward_manager', 'both', '16:00 - 17:30', '17:30:00', 3
  UNION ALL SELECT 'SOP-STK-4', 'Inventory reconciliation', 'Stock Inward/Outward Manager', 'stock_inward_outward_manager', 'night', '19:30 - 20:45', '20:45:00', 4
  UNION ALL SELECT 'SOP-STK-5', 'Pending inward review', 'Stock Inward/Outward Manager', 'stock_inward_outward_manager', 'night', '20:45 - 21:30', '21:30:00', 5
  -- Tailors
  UNION ALL SELECT 'SOP-TLR-1', 'Alteration pending list', 'Tailors', 'tailors', 'morning', '09:30 - 10:30', '10:30:00', 1
  UNION ALL SELECT 'SOP-TLR-2', 'Completed alterations', 'Tailors', 'tailors', 'both', '16:00 - 17:30', '17:30:00', 2
  UNION ALL SELECT 'SOP-TLR-3', 'Quality inspection', 'Tailors', 'tailors', 'both', '17:30 - 18:30', '18:30:00', 3
  UNION ALL SELECT 'SOP-TLR-4', 'Delivery status', 'Tailors', 'tailors', 'night', '19:00 - 20:00', '20:00:00', 4
  UNION ALL SELECT 'SOP-TLR-5', 'Pending work report', 'Tailors', 'tailors', 'night', '20:30 - 21:15', '21:15:00', 5
  -- Packing Supervisor
  UNION ALL SELECT 'SOP-PCK-1', 'Packing team attendance', 'Packing Supervisor', 'packing_supervisor', 'morning', '09:30 - 10:15', '10:15:00', 1
  UNION ALL SELECT 'SOP-PCK-2', 'Packing quality', 'Packing Supervisor', 'packing_supervisor', 'both', '12:00 - 14:00', '14:00:00', 2
  UNION ALL SELECT 'SOP-PCK-3', 'Pending parcels', 'Packing Supervisor', 'packing_supervisor', 'both', '16:00 - 17:30', '17:30:00', 3
  UNION ALL SELECT 'SOP-PCK-4', 'Dispatch verification', 'Packing Supervisor', 'packing_supervisor', 'night', '19:00 - 20:30', '20:30:00', 4
  UNION ALL SELECT 'SOP-PCK-5', 'Closing reconciliation', 'Packing Supervisor', 'packing_supervisor', 'night', '20:30 - 21:30', '21:30:00', 5
  -- Floor Maintenance Supervisor
  UNION ALL SELECT 'SOP-MNT-1', 'Electrical inspection', 'Floor Maintenance Supervisor', 'floor_maintenance_supervisor', 'morning', '09:00 - 10:00', '10:00:00', 1
  UNION ALL SELECT 'SOP-MNT-2', 'Lighting', 'Floor Maintenance Supervisor', 'floor_maintenance_supervisor', 'morning', '09:15 - 10:15', '10:15:00', 2
  UNION ALL SELECT 'SOP-MNT-3', 'AC', 'Floor Maintenance Supervisor', 'floor_maintenance_supervisor', 'morning', '09:30 - 10:30', '10:30:00', 3
  UNION ALL SELECT 'SOP-MNT-4', 'Equipment maintenance', 'Floor Maintenance Supervisor', 'floor_maintenance_supervisor', 'both', '14:00 - 15:30', '15:30:00', 4
  UNION ALL SELECT 'SOP-MNT-5', 'Cleaning issues', 'Floor Maintenance Supervisor', 'floor_maintenance_supervisor', 'both', '16:00 - 17:00', '17:00:00', 5
  UNION ALL SELECT 'SOP-MNT-6', 'Pending repair requests', 'Floor Maintenance Supervisor', 'floor_maintenance_supervisor', 'night', '20:00 - 21:00', '21:00:00', 6
) v
LEFT JOIN roles r ON r.slug = v.slug;
