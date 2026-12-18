import { execute, queryOne } from './index.js';
import { ensureStoreDirectorySchemaAndSeed } from './ensureStoreDirectorySeed.js';
/**
 * Ensures all Mall Operations (063) and User Access Management (064) tables,
 * columns, and default reference rows exist in MySQL on startup.
 * Idempotent and non-destructive: safe to run on every boot.
 */
export async function ensureMallAndAccessSchema() {
    await execute(`CREATE TABLE IF NOT EXISTS mall_floors (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    location_id BIGINT UNSIGNED NULL,
    name VARCHAR(120) NOT NULL,
    code VARCHAR(24) NOT NULL,
    sort_order INT NOT NULL DEFAULT 1,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_mall_floor_loc_code (location_id, code),
    KEY idx_mall_floor_loc (location_id, is_active)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS mall_sections (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    floor_id BIGINT UNSIGNED NULL,
    department_id BIGINT UNSIGNED NULL,
    name VARCHAR(120) NOT NULL,
    code VARCHAR(24) NOT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_mall_section_code (code),
    KEY idx_mall_section_floor (floor_id, is_active)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute('ALTER TABLE employees ADD COLUMN floor_id BIGINT UNSIGNED NULL AFTER location_id').catch(() => { });
    await execute('ALTER TABLE employees ADD COLUMN section_id BIGINT UNSIGNED NULL AFTER floor_id').catch(() => { });
    await execute('ALTER TABLE attendance ADD COLUMN marked_by BIGINT UNSIGNED NULL AFTER source').catch(() => { });
    await execute('ALTER TABLE stock_items ADD COLUMN section_id BIGINT UNSIGNED NULL AFTER floor_id').catch(() => { });
    await execute('ALTER TABLE stock_items ADD COLUMN brand VARCHAR(120) NULL AFTER category').catch(() => { });
    await execute('ALTER TABLE stock_items ADD COLUMN entry_date DATE NULL AFTER unit_price').catch(() => { });
    await execute('ALTER TABLE sales_entries ADD COLUMN section_id BIGINT UNSIGNED NULL AFTER floor_id').catch(() => { });
    await execute('ALTER TABLE sales_entries ADD COLUMN brand VARCHAR(120) NULL AFTER bill_number').catch(() => { });
    await execute("ALTER TABLE sop_tasks MODIFY COLUMN shift ENUM('morning','night','both') NOT NULL DEFAULT 'morning'").catch(() => { });
    await execute("ALTER TABLE import_batches MODIFY COLUMN import_type ENUM('stock','sales','employee') NOT NULL").catch(() => { });
    await execute('ALTER TABLE import_batches ADD COLUMN error_details_json LONGTEXT NULL AFTER duplicate_rows').catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS import_batches (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    import_type ENUM('stock','sales') NOT NULL,
    filename VARCHAR(255) NOT NULL,
    file_hash VARCHAR(64) NOT NULL,
    total_rows INT NOT NULL DEFAULT 0,
    imported_rows INT NOT NULL DEFAULT 0,
    failed_rows INT NOT NULL DEFAULT 0,
    duplicate_rows INT NOT NULL DEFAULT 0,
    created_by BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_import_type_hash (import_type, file_hash),
    KEY idx_import_created (created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS sop_tasks (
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
    KEY idx_sop_tasks_floor (floor_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS floor_audit_reports (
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
    KEY idx_floor_audit_manager (manager_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS floor_audit_items (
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
    KEY idx_audit_item_status (status, action_status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS stock_items (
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
    KEY idx_stock_low (current_qty, reorder_level)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS stock_movements (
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
    KEY idx_stock_mov_loc (location_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS sales_entries (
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
    KEY idx_sales_entered_by (entered_by)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS user_access_profiles (
    employee_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    permission_mode ENUM('role_default','custom','full_access') NOT NULL DEFAULT 'role_default',
    full_project_access TINYINT(1) NOT NULL DEFAULT 0,
    id_card_mode ENUM('none','view_only','custom','full') NOT NULL DEFAULT 'none',
    all_locations TINYINT(1) NOT NULL DEFAULT 0,
    updated_by BIGINT UNSIGNED NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS user_module_permissions (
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
    KEY idx_ump_employee (employee_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS employee_floor_access (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    employee_id BIGINT UNSIGNED NOT NULL,
    floor_id BIGINT UNSIGNED NOT NULL,
    granted_by BIGINT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_emp_floor_access (employee_id, floor_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS employee_section_access (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    employee_id BIGINT UNSIGNED NOT NULL,
    section_id BIGINT UNSIGNED NOT NULL,
    granted_by BIGINT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_emp_section_access (employee_id, section_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS permission_change_logs (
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
    KEY idx_pcl_admin (admin_employee_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    // Seed default floors & sections if empty
    const floorCheck = await queryOne('SELECT COUNT(*) AS cnt FROM mall_floors').catch(() => null);
    if (floorCheck && Number(floorCheck.cnt) === 0) {
        await execute(`INSERT IGNORE INTO mall_floors (location_id, name, code, sort_order) VALUES
      (NULL, 'Ground Floor', 'GF', 1),
      (NULL, 'First Floor', '1F', 2),
      (NULL, 'Second Floor', '2F', 3),
      (NULL, 'Third Floor', '3F', 4),
      (NULL, 'Basement', 'B1', 0)`).catch(() => { });
    }
    const sectionCheck = await queryOne('SELECT COUNT(*) AS cnt FROM mall_sections').catch(() => null);
    if (sectionCheck && Number(sectionCheck.cnt) === 0) {
        await execute(`INSERT IGNORE INTO mall_sections (floor_id, department_id, name, code) VALUES
      ((SELECT id FROM mall_floors WHERE code = 'GF' LIMIT 1), NULL, 'Sarees & Ethnic', 'SAREES'),
      ((SELECT id FROM mall_floors WHERE code = '1F' LIMIT 1), NULL, 'Womenswear & Kurtis', 'WOMEN'),
      ((SELECT id FROM mall_floors WHERE code = '2F' LIMIT 1), NULL, 'Menswear & Formals', 'MEN'),
      ((SELECT id FROM mall_floors WHERE code = '3F' LIMIT 1), NULL, 'Kids & Infants', 'KIDS'),
      ((SELECT id FROM mall_floors WHERE code = 'GF' LIMIT 1), NULL, 'Billing & Packing', 'BILLING'),
      ((SELECT id FROM mall_floors WHERE code = 'GF' LIMIT 1), NULL, 'Ambience & Utilities', 'AMBIENCE'),
      ((SELECT id FROM mall_floors WHERE code = 'GF' LIMIT 1), NULL, 'General Operations', 'GENOPS'),
      ((SELECT id FROM mall_floors WHERE code = 'B1' LIMIT 1), NULL, 'Stock Management', 'STOCK')`).catch(() => { });
    }
    const sopCheck = await queryOne('SELECT COUNT(*) AS cnt FROM sop_tasks').catch(() => null);
    if (sopCheck && Number(sopCheck.cnt) === 0) {
        await execute(`INSERT INTO sop_tasks (title, description, department, shift, floor_id, sort_order, is_active) VALUES
      ('Main entrance & glass facade cleaned', 'Ensure front glass doors, handles, and entrance lobby are spotless before opening.', 'Ambience & Utilities', 'morning', NULL, 1, 1),
      ('Floor lighting, HVAC & music system ON', 'Verify all LED display lights, AC temperature (22-24C), and background music are active.', 'Ambience & Utilities', 'morning', NULL, 2, 1),
      ('Trial rooms & mirrors sanitized', 'Check trial room locks, hooks, seating, and clean full-length mirrors.', 'Ambience & Utilities', 'morning', NULL, 3, 1),
      ('POS billing terminals & barcode scanners tested', 'Boot all billing PCs, verify receipt paper rolls, and test UPI/Card terminals.', 'Billing & Packing', 'morning', NULL, 4, 1),
      ('Carry bags & packing material stocked', 'Confirm sufficient stock of small, medium, and large BSC Textiles carry bags and tags.', 'Billing & Packing', 'morning', NULL, 5, 1),
      ('Opening cash float verified', 'Count opening petty cash float in the cash drawer and match with previous night closing.', 'Billing & Packing', 'morning', NULL, 6, 1),
      ('Staff uniform, ID cards & morning briefing', 'Verify all floor staff are in neat uniform with ID badges and conduct 5-min morning huddle.', 'General Operations', 'morning', NULL, 7, 1),
      ('Mannequins & promotional signage updated', 'Check display mannequins, price tags, and active offer standees on the floor.', 'General Operations', 'morning', NULL, 8, 1),
      ('Fast-moving racks replenished', 'Refill empty sizes and colors from back-office/basement stock before customers arrive.', 'Stock Management', 'morning', NULL, 9, 1),
      ('Damaged or altered items logged', 'Segregate any damaged garments or alteration pieces and log them in the register.', 'Stock Management', 'morning', NULL, 10, 1),
      ('All floor AC units & display lights turned OFF', 'Switch off main HVAC zones, trial room lights, and non-essential display lighting.', 'Ambience & Utilities', 'night', NULL, 1, 1),
      ('Floor sweeping & waste bins cleared', 'Ensure all aisles are cleared of hangers, pins, and packaging waste before closing.', 'Ambience & Utilities', 'night', NULL, 2, 1),
      ('Day-end POS settlement & cash tally completed', 'Run EDC card batch settlement, tally UPI/Cash totals against bill register.', 'Billing & Packing', 'night', NULL, 3, 1),
      ('Cash drawer locked & safe deposit logged', 'Secure cash bag in main vault and record handover in the register.', 'Billing & Packing', 'night', NULL, 4, 1),
      ('Garment racks aligned & folded neatly', 'Straighten hangers, refold display tables, and return trial room garments to racks.', 'General Operations', 'night', NULL, 5, 1),
      ('Emergency exits & shutters locked & sealed', 'Verify rear fire exits, shutter locks, and CCTV recording indicators are active.', 'General Operations', 'night', NULL, 6, 1),
      ('Day stock inward/outward entries reconciled', 'Ensure all GRNs, transfers, and stock adjustments for the day are entered in system.', 'Stock Management', 'night', NULL, 7, 1),
      ('Low-stock alerts reviewed for next day', 'Flag critical size/SKU shortages for morning replenishment.', 'Stock Management', 'night', NULL, 8, 1)`).catch(() => { });
    }
    // Ensure permissions exist
    await execute(`INSERT IGNORE INTO permissions (code, module, description) VALUES
    ('mall.overview.view', 'mall', 'View operational mall overview dashboard'),
    ('checklist.view.own', 'checklist', 'View own daily floor audit checklist'),
    ('checklist.view.all', 'checklist', 'View all daily floor audit checklists across permitted locations'),
    ('checklist.manage', 'checklist', 'Create, edit SOP tasks and submit floor audits'),
    ('stock.view', 'stock', 'View stock inventory and valuation'),
    ('stock.manage', 'stock', 'Create and adjust stock items and movements'),
    ('sales.view', 'sales', 'View sales entries and summaries'),
    ('sales.manage', 'sales', 'Create and update sales entries'),
    ('mall.reports.view', 'reports', 'View and export consolidated mall operational reports'),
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
    ('id_card.approve', 'id_card', 'Approve ID Card Requests')`).catch(() => { });
    await ensureStoreDirectorySchemaAndSeed().catch(() => { });
    await ensureStoreAuditSchema().catch(() => { });
}
let storeAuditSchemaEnsured = false;
export async function ensureStoreAuditSchema() {
    if (storeAuditSchemaEnsured)
        return;
    storeAuditSchemaEnsured = true;
    // 069_store_operations_audit columns & tables (idempotent)
    await execute('ALTER TABLE sop_tasks MODIFY COLUMN department VARCHAR(120) NOT NULL').catch(() => { });
    await execute('ALTER TABLE sop_tasks MODIFY COLUMN description TEXT NULL').catch(() => { });
    await execute('ALTER TABLE sop_tasks ADD COLUMN tag VARCHAR(120) NULL AFTER title').catch(() => { });
    await execute('ALTER TABLE sop_tasks ADD COLUMN location_id BIGINT UNSIGNED NULL AFTER floor_id').catch(() => { });
    await execute('ALTER TABLE sop_tasks ADD COLUMN version INT NOT NULL DEFAULT 1 AFTER is_active').catch(() => { });
    await execute('ALTER TABLE sop_tasks ADD COLUMN seed_key VARCHAR(40) NULL AFTER version, ADD UNIQUE KEY uq_sop_tasks_seed_key (seed_key)').catch(() => { });
    await execute("ALTER TABLE floor_audit_reports ADD COLUMN status ENUM('draft','submitted') NOT NULL DEFAULT 'submitted' AFTER shift").catch(() => { });
    await execute('ALTER TABLE floor_audit_reports ADD COLUMN declared_at DATETIME(3) NULL AFTER submitted_at').catch(() => { });
    await execute('ALTER TABLE floor_audit_reports ADD COLUMN verified_by BIGINT UNSIGNED NULL AFTER declared_at, ADD COLUMN verified_at DATETIME(3) NULL AFTER verified_by').catch(() => { });
    await execute('ALTER TABLE floor_audit_items MODIFY COLUMN task_description_snapshot TEXT NULL').catch(() => { });
    await execute('ALTER TABLE floor_audit_items MODIFY COLUMN department_snapshot VARCHAR(120) NOT NULL').catch(() => { });
    await execute("ALTER TABLE floor_audit_items MODIFY COLUMN action_status ENUM('open','in_progress','resolved','pending_verification','reopened') NOT NULL DEFAULT 'open'").catch(() => { });
    await execute('ALTER TABLE floor_audit_items ADD COLUMN tag_snapshot VARCHAR(120) NULL AFTER task_title_snapshot').catch(() => { });
    await execute('ALTER TABLE floor_audit_items ADD COLUMN sop_version_snapshot INT NULL AFTER sort_order_snapshot').catch(() => { });
    await execute('ALTER TABLE floor_audit_items ADD COLUMN na_reason VARCHAR(500) NULL AFTER notes').catch(() => { });
    await execute("ALTER TABLE floor_audit_items ADD COLUMN issue_priority ENUM('low','medium','high','critical') NULL AFTER na_reason").catch(() => { });
    await execute('ALTER TABLE floor_audit_items ADD COLUMN assigned_department VARCHAR(120) NULL AFTER issue_priority').catch(() => { });
    await execute('ALTER TABLE floor_audit_items ADD COLUMN corrective_action VARCHAR(1000) NULL AFTER assigned_department').catch(() => { });
    await execute('ALTER TABLE floor_audit_items ADD COLUMN due_date DATE NULL AFTER corrective_action').catch(() => { });
    await execute('ALTER TABLE floor_audit_items ADD COLUMN resolution_notes VARCHAR(1000) NULL AFTER due_date').catch(() => { });
    await execute('ALTER TABLE floor_audit_items ADD COLUMN resolved_at DATETIME(3) NULL AFTER resolution_notes').catch(() => { });
    await execute('ALTER TABLE floor_audit_items ADD COLUMN verified_by BIGINT UNSIGNED NULL AFTER reviewed_at').catch(() => { });
    await execute('ALTER TABLE floor_audit_items ADD COLUMN verified_at DATETIME(3) NULL AFTER verified_by').catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS floor_audit_item_history (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    item_id BIGINT UNSIGNED NOT NULL,
    actor_id BIGINT UNSIGNED NULL,
    action VARCHAR(40) NOT NULL,
    from_status VARCHAR(40) NULL,
    to_status VARCHAR(40) NULL,
    notes VARCHAR(1000) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_audit_item_history_item (item_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS floor_audit_item_evidence (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    item_id BIGINT UNSIGNED NOT NULL,
    file_id BIGINT UNSIGNED NOT NULL,
    uploaded_by BIGINT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_audit_item_evidence (item_id, file_id),
    KEY idx_audit_item_evidence_file (file_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
}
//# sourceMappingURL=ensureMallSchema.js.map