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
    await ensureQrSchema().catch(() => { });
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
    // 070_sop_audit_manager_allowlist: explicit 3-manager allowlist
    await execute(`CREATE TABLE IF NOT EXISTS sop_audit_manager_allowlist (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    employee_id BIGINT UNSIGNED NOT NULL,
    employee_code VARCHAR(64) NULL,
    slot_number TINYINT UNSIGNED NOT NULL,
    assigned_by BIGINT UNSIGNED NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    notes VARCHAR(255) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_sop_mgr_employee (employee_id),
    UNIQUE KEY uq_sop_mgr_slot (slot_number),
    KEY idx_sop_mgr_active (is_active)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    // Seed all 44 BSC Opening SOP tasks across 12 sections idempotently (INSERT IGNORE keyed by seed_key)
    await execute(`INSERT IGNORE INTO sop_tasks (seed_key, department, tag, title, description, shift, sort_order, is_active) VALUES
('bsc-open-01','Ambience & Environment','Ceiling & Track Lights','Ceiling Panels, Cove & Focus Spotlight Illumination','Turn on all primary ceiling panels, cove lighting, and focus spotlights directed at formal suit racks, ethnic sherwani mannequins, and curtain display rods; confirm zero flickering or fused bulbs.','morning',1,1),
('bsc-open-02','Ambience & Environment','HVAC Climate Control','Central HVAC & Zone Temperature Calibration (22°C–24°C)','Verify central air conditioning chillers and air-handling vents are operational and calibrated between 22°C and 24°C across men''s apparel aisles, home furnishing galleries, and tailor fitting rooms.','morning',2,1),
('bsc-open-03','Ambience & Environment','Acoustics & Aroma','Background Acoustic Playlist & Aroma Diffuser Check','Start store background acoustic playlist at comfortable ambient volume (under 60 dB) with zero speaker distortion; confirm automated citrus-cedar aroma diffusers have sufficient oil cartridges and are active.','morning',3,1),
('bsc-open-04','Ambience & Environment','Foyer Climate Barrier','Escalator Foyer Air Curtains & Dust Barrier Check','Verify the floor''s escalator landing air curtains and ventilation blowers run smoothly at full velocity to block dust and warm air drafts from lower floors.','morning',4,1),
('bsc-open-05','Ambience & Environment','Digital Displays & Signage','Promotional LED Video Walls & Brand Digital Panels','Power up all vertical promotional LED totems and brand shop-in-shop digital screens; confirm crisp resolution, current seasonal campaign creatives, and zero screen freeze.','morning',5,1),
('bsc-open-06','National & International Brands','Brand: Louis Philippe','Louis Philippe Shop-in-Shop (Gods & Kings, Permapress)','Audit Louis Philippe SIS counter: verify 3D crest logo backlight is active, formal shirts have collar stiffeners inserted with top buttons fastened, and cufflink/pocket-square pairings follow LP visual merchandising guidelines.','morning',6,1),
('bsc-open-07','National & International Brands','Brand: Van Heusen','Van Heusen Formalwear & Worldwear Collection','Inspect Van Heusen shirt and trouser gondolas: confirm all shirt plackets are steamed and crease-free, hangers are aligned with uniform 1.5-inch spacing, and necktie coordinates on display arms are properly knotted.','morning',7,1),
('bsc-open-08','National & International Brands','Brand: Allen Solly','Allen Solly Friday Dressing & Smart Casuals','Audit Allen Solly casual polo and chino bays: verify chinos are size-tagged (28 to 38), polo shirts follow the approved color-blocking gradient on shelving, and size stickers are intact on shirt plackets.','morning',8,1),
('bsc-open-09','National & International Brands','Brands: Peter England & USPA','Peter England & U.S. Polo Assn. Racks & Folding Tables','Inspect Peter England formal/casual racks (sizes 38–44) and USPA nesting tables: ensure t-shirts and polos are folded with acrylic folding boards showing chest logos, and promotional price callouts are accurate.','morning',9,1),
('bsc-open-10','National & International Brands','Brand: Levi''s','Levi''s Red Tab Denim Wall & Fit Categorization','Inspect Levi''s denim wall: confirm jeans are stacked strictly by cut (511 Slim, 501 Original, 512 Slim Taper) with rear leather Two-Horse patches facing forward and waist tags (28 to 38) clearly visible.','morning',10,1),
('bsc-open-11','National & International Brands','Premium Suiting & Smart Casuals','Rare Rabbit, Blackberrys, Arrow & Park Avenue Premium Bays','Audit contemporary smart casuals and suits across Rare Rabbit, Blackberrys, Arrow, and Park Avenue: ensure mannequin outfits match current seasonal themes, jackets are steamed, and brand hangers match each bay.','morning',11,1),
('bsc-open-12','National & International Brands','Tags & Loss Prevention','Brand SIS Barcode Integrity & EAS Anti-Theft Sensor Audit','Spot-check branded shirts, trousers, and blazers to verify ERP MRP/discount tags are intact and electronic article surveillance (EAS) hard sensor pins are securely clamped through internal seams without fabric damage.','morning',12,1),
('bsc-open-13','Men''s Formal, Casual & Ethnic','Men''s Suits & Blazers','Formal Suiting & Blazer Section Visual Merchandising','Inspect two-piece and three-piece suit racks, blazers, and waistcoats; ensure all lapels lie flat, shoulder pads are aligned, sleeve brand labels face the aisle, and garments are steamed and wrinkle-free.','morning',13,1),
('bsc-open-14','Men''s Formal, Casual & Ethnic','Men''s Shirts','Men''s Formal & Casual Shirt Size Progression (38 to 46)','Inspect formal and casual shirt racks; verify strict size order (38, 39, 40, 42, 44, 46) with color blocking from whites/pastels to dark patterns; replace any broken or mismatched hangers.','morning',14,1),
('bsc-open-15','Men''s Formal, Casual & Ethnic','Formal Trousers','Formal Trouser Display Racks & Non-Slip Hanger Grips','Verify flat-front and pleated formal trousers are hung with sharp front crease alignment; ensure rubber non-slip hanger clamps grip firmly so trousers do not slip onto the floor.','morning',15,1),
('bsc-open-16','Men''s Formal, Casual & Ethnic','Chinos & Denims','Casual Denim & Chino Folding Wall Alignment','Ensure denim and chino wall cubicles are stacked precisely by waist size (28 to 40) and fit (slim, regular, relaxed) with back-pocket labels visible and folded edges flush.','morning',16,1),
('bsc-open-17','Men''s Formal, Casual & Ethnic','Ethnic Sherwanis & Indo-Western','Groom Wedding Sherwanis & Indo-Western Showcase','Inspect ethnic sherwani, bandhgala, and indo-western mannequins; verify matching safas, stoles, kalgi brooches, and pocket squares are immaculately styled and dust-free.','morning',17,1),
('bsc-open-18','Men''s Formal, Casual & Ethnic','Kurtas, Modi Jackets & Pattu Panche','Ready-Made Kurta Pyjamas, Modi Jackets & Traditional Dhotis','Align festive kurta sets by chest size (36–46) with buttoned Modi waistcoats; verify traditional gold-zari border dhotis, silk panche sets, and angavastrams are neatly stacked in clear poly-sleeves.','morning',18,1),
('bsc-open-19','Innerwear & Loungewear','Brand: Jockey Core Line','Jockey Core Shop-in-Shop Gondola & Size Dividers','Inspect Jockey core collection (briefs, trunks, ribbed/square-cut vests, modern classics): verify size dividers (S, M, L, XL, XXL) are properly positioned, blister packs are intact, and no empty pegs remain.','morning',19,1),
('bsc-open-20','Innerwear & Loungewear','Athleisure & Sportswear','Jockey Move / Athleisure, Track Pants & Gym Wear Wall','Audit athleisure track pants, shorts, and quick-dry training tees: ensure proper hanger alignment, size color coding, and intact MRP barcode tags.','morning',20,1),
('bsc-open-21','Innerwear & Loungewear','Loungewear & Boxers','Premium Innerwear, Boxers, Sleepwear & Thermals','Verify woven cotton boxer shorts, modal sleepwear, lounge pants, and thermals (Van Heusen, VIP, Enamor) are sorted by size and fabric with tamper-evident pack seals intact.','morning',21,1),
('bsc-open-22','Innerwear & Loungewear','Socks & Multi-Pack Vests','Men''s Cotton/Bamboo Socks Carousel & Economy Vest Packs','Ensure socks carousels (ankle, crew, formal, sports) are pegged by brand and color, and 2-pack/3-pack cotton vests (75cm–105cm) are fully replenished on shelves.','morning',22,1),
('bsc-open-23','Suiting & Shirting Fabrics','Wool & Poly-Viscose Bolts','Suiting Fabric Bolts Display (Raymond, Siyaram, Reid & Taylor)','Audit suiting rolls: verify fabric bolts are stacked flush on wooden shelving with gold-stamped selvage borders (100% Wool, Poly-Viscose, Terry-Rayon) facing front and yarn count labels visible.','morning',23,1),
('bsc-open-24','Suiting & Shirting Fabrics','Linen & Cotton Shirting','Shirting Bolts & Pure Linen Fabric Rolls (Linen Club, Arvind)','Inspect shirting rolls; ensure pure linen, Giza cotton, and Egyptian cotton bolts are rolled tightly without sagging; verify 1.2m and 1.6m cut pieces carry accurate per-meter price tags.','morning',24,1),
('bsc-open-25','Suiting & Shirting Fabrics','Swatch Books & Cutting Desk','Customer Fabric Swatch Catalogs & Master Cutting Table','Verify Raymond, Siyaram, and Linen Club seasonal swatch ring binders are arranged on customer viewing tables with updated price lists, and brass measuring yardsticks/shears are ready.','morning',25,1),
('bsc-open-26','Suiting & Shirting Fabrics','Combo Gift Packs','Safari Suit & Pant-Shirt Combo Gift Box Stacking','Inspect pre-packed pant-shirt and safari gift combo boxes; confirm box seals are intact, transparent display windows are scratch-free, and boxes are tiered neatly by price range.','morning',26,1),
('bsc-open-27','Home Furnishings & Decor','Curtains & Drapes','Curtains, Sheers & Drapery Gallery Display','Inspect curtain gallery; check blackout, sheer, and jacquard drape display rods are level, pleats are steamed, length callout tags (7ft / 9ft) are clearly visible, and tiebacks are uniform.','morning',27,1),
('bsc-open-28','Home Furnishings & Decor','Blinds & Track Demo','Window Roller Blinds & Curtain Track Demo Units','Test sample zebra blinds, wooden Venetian blinds, and motorized/manual curtain tracks to ensure smooth pull-cord glide and clean demonstration operation.','morning',28,1),
('bsc-open-29','Home Furnishings & Decor','Bedsheets, Quilts & Mockup Bed','Bed Linen, Comforters & Mockup Bed Presentation','Align king/queen bedsheet sets (Bombay Dyeing, Spaces, D''Decor), duvet covers, and comforters by thread count (200–400 TC) and color; inspect display mockup bed for crisp hospital-corner tucking.','morning',29,1),
('bsc-open-30','Home Furnishings & Decor','Towels, Cushions & Mats','Bath Towels, Cushions, Mattress Protectors & Rugs Rack','Restack bath towel pyramids by GSM and color; fluff decorative cushions on display sofas; verify mattress protector swatches and anti-skid bath/door mats are neatly clamped and size-tagged.','morning',30,1),
('bsc-open-31','In-House Tailoring & Alteration','Tailoring Equipment','Tailoring Machinery, Steam Press & Thread Cone Readiness','Inspect master tailoring desk: test industrial sewing and overlock machines, verify gravity-feed steam iron press temperature, inspect scissor sharpness, and confirm matching thread cone stock.','morning',31,1),
('bsc-open-32','In-House Tailoring & Alteration','Measurement Tools','Master Tailor Measurement Tapes, Chalk & Pattern Station','Verify master tailors have calibrated metric/inch measuring tapes, non-marking tailor chalks, French curves, and clean fitting pins ready at the measurement podium.','morning',32,1),
('bsc-open-33','In-House Tailoring & Alteration','Alteration Delivery Queue','Tailor Job Slips & Today''s Customer Delivery Queue','Review pending alteration register; organize trouser hem, waist, and jacket sleeve jobs promised for today''s delivery by promised time slot and verify customer contact numbers.','morning',33,1),
('bsc-open-34','Trial Rooms & Housekeeping','Trial Rooms Inspection','Men''s Trial Rooms Sanitation, Mirrors & Wooden Hangers','Inspect all men''s trial rooms; sanitize door latches and full-length mirrors; verify smooth curtain/door operation, clean wall hooks, footstools, shoehorns, and wooden suit hangers.','morning',34,1),
('bsc-open-35','Trial Rooms & Housekeeping','Aisles & Vitrines','Main Aisle Dust Mopping & Accessory Glass Vitrine Polish','Confirm morning dust mopping and floor buffing are complete across suit galleries, brand bays, and curtain aisles; polish glass vitrines displaying ties, cufflinks, wallets, and leather belts.','morning',35,1),
('bsc-open-36','Billing Counter, Cash & Security','POS & Payment Hardware','Floor Billing POS Terminals, Scanners & EDC Machines','Power up the floor billing terminals; load thermal receipt rolls; test handheld barcode scanners, card/UPI EDC terminals, EAS hard-tag detachers, and alteration token printing.','morning',36,1),
('bsc-open-37','Billing Counter, Cash & Security','Till Opening Float','Cash Drawer Opening Float & UV Detector Verification','Count opening cash float (10, 20, 50, 100, 500 denominations) in billing drawers with head cashier; verify counterfeit currency UV detector lamp functionality.','morning',37,1),
('bsc-open-38','Billing Counter, Cash & Security','Bags & Packaging Stock','BSC Carry Bags, Suit Garment Covers & Gift Packaging Stock','Check replenishment of BSC branded matte shopping bags (small, medium, jumbo), zippered suit cover bags, and gift box ribbon spools at the billing desk.','morning',38,1),
('bsc-open-39','Staff Grooming & Floor Operations','Morning Briefing','Morning Team Briefing, Daily Sales Targets & Zone Allocation','Conduct morning floor huddle; communicate daily sales targets across men''s brands, suiting, and home furnishings; review VIP groom appointments and assign floor coverage zones.','morning',39,1),
('bsc-open-40','Staff Grooming & Floor Operations','Staff Grooming','Staff Formal Dress Code, Grooming & Official ID Badges','Verify all floor fashion advisors adhere to formal dress code (black trousers, navy blazer/formal shirt, polished formal shoes) with visible BSC official ID badges.','morning',40,1),
('bsc-open-41','Stock Inward & Floor Refilling','Stock Inward & GRN','Morning Stock Inward & GRN Carton Verification','Verify incoming floor cartons from central warehouse against Goods Receipt Note (GRN); check barcode stickers, MRP tags, and garment condition before moving onto the sales floor.','morning',41,1),
('bsc-open-42','Stock Inward & Floor Refilling','Floor Stock Refilling','Size-Set Replenishment & Back-Store Stock Refilling','Refill missing sizes (38–46 shirts, 28–40 denims, S–XXL innerwear) from the floor back-store bins onto primary display racks and folding tables.','morning',42,1),
('bsc-open-43','Floor Maintenance & Facility','Fixtures & Hardware','Racks, Gondolas, Trial Room Locks & Mirrors Stability Check','Check all garment display rods, wooden shelving, trial room door latches, curtain tracks, and mirrors for structural stability or loose fittings; log any repair tickets immediately.','morning',43,1),
('bsc-open-44','Floor Maintenance & Facility','Safety & Civil Maintenance','Electrical Panels, Fire Extinguishers & Escalator Landing Safety','Inspect the floor fire extinguishers (pressure needle in green zone), illuminated emergency exit signs, escalator landing plates, and electrical panels for safe operation.','morning',44,1)`).catch(() => { });
}
let qrSchemaReady = null;
/**
 * Ensures all QR Management tables, columns, indexes and default storefront
 * settings from migrations 070, 071 and 072 exist. Idempotent and safe on
 * every boot / first request. Simultaneous first requests wait for the same setup.
 */
export function ensureQrSchema() {
    qrSchemaReady ??= createQrSchema();
    return qrSchemaReady;
}
async function createQrSchema() {
    await execute(`CREATE TABLE IF NOT EXISTS qr_campaigns (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(160) NOT NULL,
    slug VARCHAR(100) NOT NULL,
    description VARCHAR(500) NULL,
    store_code VARCHAR(24) NULL,
    landing_page VARCHAR(64) NOT NULL DEFAULT 'home',
    social_enabled TINYINT(1) NOT NULL DEFAULT 1,
    animation_enabled TINYINT(1) NOT NULL DEFAULT 1,
    status ENUM('active','inactive') NOT NULL DEFAULT 'active',
    starts_at DATETIME(3) NULL,
    ends_at DATETIME(3) NULL,
    created_by BIGINT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_qr_campaign_slug (slug)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS qr_codes (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    unique_code VARCHAR(80) NOT NULL,
    entity_type ENUM('location','floor','section','general','campaign') NOT NULL,
    entity_id BIGINT UNSIGNED NOT NULL,
    location_id BIGINT UNSIGNED NULL,
    floor_id BIGINT UNSIGNED NULL,
    section_id BIGINT UNSIGNED NULL,
    label VARCHAR(200) NOT NULL,
    destination_type ENUM('store_directory','website','campaign','custom') NOT NULL DEFAULT 'store_directory',
    landing_page VARCHAR(64) NOT NULL DEFAULT 'home',
    custom_url VARCHAR(500) NULL,
    campaign_id BIGINT UNSIGNED NULL,
    store_code VARCHAR(24) NULL,
    animation_enabled TINYINT(1) NOT NULL DEFAULT 1,
    social_enabled TINYINT(1) NOT NULL DEFAULT 1,
    status ENUM('active','inactive','revoked') NOT NULL DEFAULT 'active',
    version INT UNSIGNED NOT NULL DEFAULT 1,
    generated_by BIGINT UNSIGNED NULL,
    generated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_qr_code (unique_code),
    KEY idx_qr_entity (entity_type, entity_id),
    KEY idx_qr_location (location_id, status),
    KEY idx_qr_floor (floor_id, status),
    KEY idx_qr_destination (destination_type, status),
    KEY idx_qr_campaign (campaign_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    // Upgrade older qr_codes tables (from migration 070 before 071/072 ran)
    await execute("ALTER TABLE qr_codes MODIFY COLUMN entity_type ENUM('location','floor','section','general','campaign') NOT NULL").catch(() => { });
    await execute("ALTER TABLE qr_codes ADD COLUMN destination_type ENUM('store_directory','website','campaign','custom') NOT NULL DEFAULT 'store_directory' AFTER label").catch(() => { });
    await execute("ALTER TABLE qr_codes ADD COLUMN landing_page VARCHAR(64) NOT NULL DEFAULT 'home' AFTER destination_type").catch(() => { });
    await execute('ALTER TABLE qr_codes ADD COLUMN custom_url VARCHAR(500) NULL AFTER landing_page').catch(() => { });
    await execute('ALTER TABLE qr_codes ADD COLUMN campaign_id BIGINT UNSIGNED NULL AFTER custom_url').catch(() => { });
    await execute('ALTER TABLE qr_codes ADD COLUMN store_code VARCHAR(24) NULL AFTER campaign_id').catch(() => { });
    await execute('ALTER TABLE qr_codes ADD COLUMN animation_enabled TINYINT(1) NOT NULL DEFAULT 1 AFTER store_code').catch(() => { });
    await execute('ALTER TABLE qr_codes ADD COLUMN social_enabled TINYINT(1) NOT NULL DEFAULT 1 AFTER animation_enabled').catch(() => { });
    await execute('ALTER TABLE qr_codes DROP INDEX uq_qr_entity, ADD KEY idx_qr_entity (entity_type, entity_id)').catch(() => { });
    await execute('ALTER TABLE qr_codes ADD KEY idx_qr_destination (destination_type, status)').catch(() => { });
    await execute('ALTER TABLE qr_codes ADD KEY idx_qr_campaign (campaign_id)').catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS qr_scan_history (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    qr_id BIGINT UNSIGNED NOT NULL,
    scanned_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ip VARCHAR(64) NULL,
    visitor_hash CHAR(64) NULL,
    device_category ENUM('mobile','tablet','desktop','other') NOT NULL DEFAULT 'other',
    referrer VARCHAR(255) NULL,
    user_agent VARCHAR(255) NULL,
    KEY idx_qr_scan_qr (qr_id, scanned_at),
    KEY idx_qr_scan_time (scanned_at),
    KEY idx_qr_visitor (qr_id, visitor_hash)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute('ALTER TABLE qr_scan_history ADD COLUMN visitor_hash CHAR(64) NULL AFTER ip').catch(() => { });
    await execute("ALTER TABLE qr_scan_history ADD COLUMN device_category ENUM('mobile','tablet','desktop','other') NOT NULL DEFAULT 'other' AFTER visitor_hash").catch(() => { });
    await execute('ALTER TABLE qr_scan_history ADD COLUMN referrer VARCHAR(255) NULL AFTER device_category').catch(() => { });
    await execute('ALTER TABLE qr_scan_history ADD KEY idx_qr_scan_time (scanned_at)').catch(() => { });
    await execute('ALTER TABLE qr_scan_history ADD KEY idx_qr_visitor (qr_id, visitor_hash)').catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS store_public_profiles (
    location_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    tagline VARCHAR(200) NULL,
    description TEXT NULL,
    phone VARCHAR(32) NULL,
    email VARCHAR(160) NULL,
    hours VARCHAR(255) NULL,
    maps_url VARCHAR(500) NULL,
    hero_image_url VARCHAR(500) NULL,
    updated_by BIGINT UNSIGNED NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS storefront_settings (
    setting_key VARCHAR(100) NOT NULL PRIMARY KEY,
    setting_value TEXT NULL,
    updated_by BIGINT UNSIGNED NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`INSERT IGNORE INTO storefront_settings (setting_key, setting_value) VALUES
    ('social.instagram', ''),
    ('social.facebook', ''),
    ('social.youtube', ''),
    ('brand.tagline', 'Complete Family Store'),
    ('brand.legacy', '88 Years of Legacy Since 1938'),
    ('brand.about', 'BSC Textiles has served families since 1938. From its early beginnings, the store has grown into a trusted family retail destination with three stores across Karnataka.')`).catch(() => { });
    await execute(`INSERT IGNORE INTO qr_codes
    (unique_code, entity_type, entity_id, location_id, label, destination_type, landing_page, animation_enabled, social_enabled, status)
    VALUES ('BSC-GENERAL-WEBSITE', 'general', 0, NULL, 'BSC Textiles — General Website', 'website', 'home', 1, 1, 'active')`).catch(() => { });
}
//# sourceMappingURL=ensureMallSchema.js.map