import { execute, queryOne } from './index.js';
async function safeAlter(sql) {
    try {
        await execute(sql);
    }
    catch (err) {
        const code = err?.code;
        if (code !== 'ER_DUP_FIELDNAME' && code !== 'ER_DUP_KEYNAME' && code !== 'ER_CANT_DROP_FIELD_OR_KEY' && code !== 'ER_FK_DUP_NAME') {
            console.warn('[ensureStoreOpsSchema] alter note:', code || err?.message);
        }
    }
}
async function safeExec(sql, params = []) {
    try {
        await execute(sql, params);
    }
    catch (err) {
        console.warn('[ensureStoreOpsSchema] exec note:', err?.code || err?.message);
    }
}
/**
 * Ensures all Store Operations, EOD, SOP, Stock, Issues, Tasks, and WhatsApp EOD tables,
 * columns, indexes, and reference seeds (migrations 074-081) exist in MySQL on startup.
 * Idempotent and non-destructive: safe to run on every boot.
 */
/**
 * Ordinary employees have no login; heads, supervisors and administrators do.
 * Everybody already in the system had been given access when the switch was added, so it is taken back
 * once from staff roles. Kept: heads, Data Analysts, and anyone an administrator gave access by hand.
 */
async function takeStaffSignIn() {
    try {
        if (await queryOne("SELECT 1 AS done FROM system_settings WHERE setting_key = 'staff_sign_in_removed'"))
            return;
        const { affectedRows } = await execute(`UPDATE employees e JOIN roles r ON r.id = e.role_id LEFT JOIN designations dg ON dg.id = e.designation_id
       SET e.app_access = 0
       WHERE e.app_access = 1 AND r.level < 30 AND COALESCE(LOWER(TRIM(dg.title)), '') <> 'data analyst'
         AND NOT EXISTS (SELECT 1 FROM supervisor_assignments sa WHERE sa.employee_id = e.id AND sa.is_active = 1)
         AND NOT EXISTS (SELECT 1 FROM user_access_profiles p WHERE p.employee_id = e.id AND (p.permission_mode <> 'role_default' OR p.full_project_access = 1))
         AND NOT EXISTS (SELECT 1 FROM permission_change_logs l WHERE l.target_employee_id = e.id AND l.action_performed = 'GIVE_ACCESS')`);
        await execute("INSERT IGNORE INTO system_settings (setting_key, setting_value) VALUES ('staff_sign_in_removed', 'true')");
        if (affectedRows)
            console.log(`[ensureStoreOpsSchema] ${affectedRows} employee(s) without a head or administrator role no longer sign in.`);
    }
    catch (err) {
        console.warn('[ensureStoreOpsSchema] staff sign-in not changed:', err?.message);
    }
}
export async function ensureStoreOpsSchema() {
    // ---- 013, 031, 045, 052: older columns and tables that staff access, attendance and audits read.
    // A database whose early migrations stopped part-way would answer those pages with HTTP 500.
    await safeExec(`CREATE TABLE IF NOT EXISTS employee_locations (
    employee_id BIGINT UNSIGNED NOT NULL,
    location_id BIGINT UNSIGNED NOT NULL,
    granted_by BIGINT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (employee_id, location_id),
    KEY idx_employee_locations_location (location_id),
    CONSTRAINT fk_employee_locations_employee FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE CASCADE,
    CONSTRAINT fk_employee_locations_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS location_hr_assignments (
    location_id BIGINT UNSIGNED NOT NULL,
    employee_id BIGINT UNSIGNED NOT NULL,
    assigned_by BIGINT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (location_id, employee_id),
    KEY idx_location_hr_employee (employee_id),
    CONSTRAINT fk_location_hr_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
    CONSTRAINT fk_location_hr_employee FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE CASCADE,
    CONSTRAINT fk_location_hr_actor FOREIGN KEY (assigned_by) REFERENCES employees (id) ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeAlter('ALTER TABLE employees ADD COLUMN weekly_off_day TINYINT UNSIGNED NOT NULL DEFAULT 0');
    await safeAlter('ALTER TABLE attendance ADD COLUMN session_number TINYINT UNSIGNED NOT NULL DEFAULT 1 AFTER work_date');
    // ---- 074: Store Org Structure & Role Mapping ----
    await safeAlter('ALTER TABLE departments ADD COLUMN location_id BIGINT UNSIGNED NULL AFTER code');
    await safeAlter('ALTER TABLE departments ADD COLUMN floor_id BIGINT UNSIGNED NULL AFTER location_id');
    await safeAlter('ALTER TABLE departments ADD KEY idx_departments_location_floor (location_id, floor_id, is_active)');
    await safeAlter('ALTER TABLE mall_floors ADD COLUMN supervisor_employee_id BIGINT UNSIGNED NULL AFTER sort_order');
    await safeAlter('ALTER TABLE mall_sections ADD COLUMN location_id BIGINT UNSIGNED NULL AFTER id');
    await safeAlter('ALTER TABLE mall_sections ADD COLUMN supervisor_employee_id BIGINT UNSIGNED NULL AFTER department_id');
    await safeExec(`UPDATE mall_sections s
     JOIN mall_floors f ON f.id = s.floor_id
     SET s.location_id = f.location_id
     WHERE s.location_id IS NULL AND f.location_id IS NOT NULL`);
    await safeAlter('ALTER TABLE employees ADD COLUMN assigned_supervisor_id BIGINT UNSIGNED NULL AFTER manager_id');
    await safeAlter('ALTER TABLE employees ADD KEY idx_employees_assigned_supervisor (assigned_supervisor_id)');
    await safeExec(`CREATE TABLE IF NOT EXISTS employee_department_access (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    employee_id BIGINT UNSIGNED NOT NULL,
    department_id BIGINT UNSIGNED NOT NULL,
    granted_by BIGINT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_emp_dept_access (employee_id, department_id),
    KEY idx_eda_dept (department_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS supervisor_assignments (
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
    KEY idx_sup_assign_sec (section_id, is_active)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // 088: role to give back when someone stops being head.
    await safeAlter('ALTER TABLE supervisor_assignments ADD COLUMN previous_role_id BIGINT UNSIGNED NULL');
    const existingLocs = await queryOne('SELECT COUNT(*) AS cnt FROM locations');
    const adminOnlySetting = await queryOne("SELECT setting_value FROM system_settings WHERE setting_key = 'admin_only_mode'").catch(() => null);
    const skipDemoSeeds = Number(existingLocs?.cnt ?? 0) > 0 || adminOnlySetting?.setting_value === '1';
    if (!skipDemoSeeds) {
        await safeExec(`INSERT IGNORE INTO locations (name, code, city, state, country, timezone, is_active) VALUES
      ('Davanagere', 'DAV', 'Davanagere', 'Karnataka', 'India', 'Asia/Kolkata', 1),
      ('Belagavi', 'BEL', 'Belagavi', 'Karnataka', 'India', 'Asia/Kolkata', 1)`);
        await safeExec(`INSERT IGNORE INTO mall_floors (location_id, name, code, sort_order, is_active)
      SELECT l.id, f.name, f.code, f.sort_order, 1
      FROM locations l
      CROSS JOIN (
        SELECT 'Ground Floor' AS name, 'GF' AS code, 1 AS sort_order
        UNION ALL SELECT 'First Floor', 'FF', 2
        UNION ALL SELECT 'Central Operations & Billing', 'CO', 3
      ) f
      WHERE l.code IN ('DAV', 'BEL')`);
        const deptSeeds = [
            ['Billing', 'BILL', 'CO', 'Billing & Cashier Operations'],
            ['Saree Department', 'SAREE', 'GF', 'Ground Floor Saree & Ethnic Wear'],
            ['Kids Department', 'KIDS', 'FF', 'First Floor Kids Wear'],
            ['Ladies Department', 'LADIES', 'FF', 'First Floor Ladies Wear'],
            ['Mens Department', 'MENS', 'FF', 'First Floor Mens Wear'],
            ['Central Operations', 'COPS', 'CO', 'VM, Data Analyst, Stock, Tailors, Packing & Maintenance'],
        ];
        for (const [name, suffix, floorCode, desc] of deptSeeds) {
            await safeExec(`INSERT IGNORE INTO departments (name, code, location_id, floor_id, description, is_active)
         SELECT ?, CONCAT(l.code, '-', ?), l.id,
                (SELECT id FROM mall_floors WHERE location_id = l.id AND code = ? LIMIT 1),
                ?, 1
         FROM locations l WHERE l.code IN ('DAV', 'BEL')`, [name, suffix, floorCode, desc]);
        }
        const sectionSeeds = [
            ['Billing Counter', 'SEC-BILL', 'CO', 'BILL'],
            ['Cashier Desk', 'SEC-CASH', 'CO', 'BILL'],
            ['Silk & Bridal Sarees', 'SEC-SAREE-1', 'GF', 'SAREE'],
            ['Daily & Fancy Sarees', 'SEC-SAREE-2', 'GF', 'SAREE'],
            ['Kids Section', 'SEC-KIDS', 'FF', 'KIDS'],
            ['Ladies Section', 'SEC-LADIES', 'FF', 'LADIES'],
            ['Mens Section', 'SEC-MENS', 'FF', 'MENS'],
            ['Stock & Packing', 'SEC-STOCK', 'CO', 'COPS'],
            ['Tailoring & Alterations', 'SEC-TAILOR', 'CO', 'COPS'],
            ['Visual Merchandising & Maintenance', 'SEC-VM', 'CO', 'COPS'],
        ];
        for (const [secName, secSuffix, floorCode, deptSuffix] of sectionSeeds) {
            await safeExec(`INSERT IGNORE INTO mall_sections (location_id, floor_id, department_id, name, code, is_active)
         SELECT l.id,
                (SELECT id FROM mall_floors WHERE location_id = l.id AND code = ? LIMIT 1),
                (SELECT id FROM departments WHERE code = CONCAT(l.code, '-', ?) LIMIT 1),
                ?, CONCAT(l.code, '-', ?), 1
         FROM locations l WHERE l.code IN ('DAV', 'BEL')`, [floorCode, deptSuffix, secName, secSuffix]);
        }
    }
    const designationSeeds = [
        ['Billing Supervisor', 10],
        ['Cashier Supervisor', 10],
        ['Ground Floor Supervisor', 12],
        ['Saree Department Head', 13],
        ['Saree Section Supervisor', 10],
        ['First Floor Supervisor', 12],
        ['Kids Supervisor', 10],
        ['Ladies Supervisor', 10],
        ['Mens Supervisor', 10],
        ['Section Supervisor', 10],
        ['Visual Merchandising (VM)', 8],
        ['Data Analyst', 9],
        ['Floor Operations Manager', 15],
        ['Assistant Store Manager', 14],
        ['Junior Admin Manager', 11],
        ['Stock Inward/Outward Manager', 11],
        ['Tailors', 5],
        ['Packing Supervisor', 9],
        ['Floor Maintenance Supervisor', 9],
    ];
    // Starter designations for a brand-new database only. On an existing database
    // they are master data the admin manages: a deleted designation must not come back.
    for (const [title, level] of skipDemoSeeds ? [] : designationSeeds) {
        await safeExec(`INSERT INTO designations (title, department_id, level, is_active)
       SELECT ?, NULL, ?, 1
       FROM DUAL
       WHERE NOT EXISTS (SELECT 1 FROM designations WHERE title = ? AND department_id IS NULL)`, [title, level, title]);
    }
    // ---- 075: Department Attendance Workflow ----
    await safeAlter('ALTER TABLE attendance_corrections ADD COLUMN requested_status VARCHAR(24) NULL AFTER requested_check_out');
    await safeAlter('ALTER TABLE attendance_corrections ADD COLUMN requested_by BIGINT UNSIGNED NULL AFTER employee_id');
    await safeExec(`CREATE TABLE IF NOT EXISTS attendance_submissions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    work_date DATE NOT NULL,
    location_id BIGINT UNSIGNED NULL,
    floor_id BIGINT UNSIGNED NULL,
    department_id BIGINT UNSIGNED NULL,
    section_id BIGINT UNSIGNED NULL,
    submitted_by BIGINT UNSIGNED NOT NULL,
    total_employees INT NOT NULL DEFAULT 0,
    present_count INT NOT NULL DEFAULT 0,
    absent_count INT NOT NULL DEFAULT 0,
    half_day_count INT NOT NULL DEFAULT 0,
    leave_count INT NOT NULL DEFAULT 0,
    weekly_off_count INT NOT NULL DEFAULT 0,
    holiday_count INT NOT NULL DEFAULT 0,
    not_marked_count INT NOT NULL DEFAULT 0,
    notes VARCHAR(255) NULL,
    submitted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    KEY idx_att_sub_date_loc (work_date, location_id),
    KEY idx_att_sub_dept (work_date, department_id),
    KEY idx_att_sub_sec (work_date, section_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // ---- 076: Department Stock Management ----
    await safeAlter('ALTER TABLE stock_items ADD COLUMN department_id BIGINT UNSIGNED NULL AFTER floor_id');
    await safeExec(`CREATE TABLE IF NOT EXISTS department_stock_daily (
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
    KEY idx_dsd_verify (verification_status, stock_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS department_stock_transactions (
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
    KEY idx_dst_ref (location_id, tx_type, reference_no)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // ---- 091: Store-to-store parcels ----
    await safeExec(`CREATE TABLE IF NOT EXISTS department_stock_transfers (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    transfer_no VARCHAR(48) NOT NULL,
    from_location_id BIGINT UNSIGNED NOT NULL,
    from_department_id BIGINT UNSIGNED NOT NULL,
    from_section_id BIGINT UNSIGNED NULL,
    to_location_id BIGINT UNSIGNED NOT NULL,
    to_department_id BIGINT UNSIGNED NOT NULL,
    to_section_id BIGINT UNSIGNED NULL,
    received_section_id BIGINT UNSIGNED NULL,
    parcels_sent INT NOT NULL,
    pieces_sent DECIMAL(12,2) NOT NULL,
    unit VARCHAR(24) NOT NULL DEFAULT 'pcs',
    lr_number VARCHAR(80) NULL,
    remarks VARCHAR(500) NULL,
    status ENUM('in_transit','received','received_with_difference','cancelled') NOT NULL DEFAULT 'in_transit',
    sent_by BIGINT UNSIGNED NOT NULL,
    sent_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    parcels_received INT NULL,
    pieces_received DECIMAL(12,2) NULL,
    pieces_damaged DECIMAL(12,2) NULL,
    pieces_missing DECIMAL(12,2) NULL,
    received_by BIGINT UNSIGNED NULL,
    received_at DATETIME(3) NULL,
    difference_note VARCHAR(500) NULL,
    cancelled_by BIGINT UNSIGNED NULL,
    cancelled_at DATETIME(3) NULL,
    cancel_reason VARCHAR(255) NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_dstf_no (transfer_no),
    KEY idx_dstf_from (from_location_id, from_department_id, sent_at),
    KEY idx_dstf_to (to_location_id, to_department_id, status),
    KEY idx_dstf_status (status, sent_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeAlter('ALTER TABLE department_stock_transactions ADD COLUMN transfer_id BIGINT UNSIGNED NULL AFTER reference_no, ADD KEY idx_dst_transfer (transfer_id)');
    // ---- 077: Role-Wise SOP Management ----
    await safeExec(`CREATE TABLE IF NOT EXISTS role_sop_templates (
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
    KEY idx_rst_loc_dept (location_id, department_id, is_active)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS role_sop_submissions (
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
    KEY idx_rss_verify (verification_status, sop_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await ensureSopTargets();
    // ---- 078: Store Task Deadlines & EOD ----
    await safeAlter('ALTER TABLE tasks ADD COLUMN location_id BIGINT UNSIGNED NULL AFTER department_id');
    await safeAlter('ALTER TABLE tasks ADD COLUMN section_id BIGINT UNSIGNED NULL AFTER location_id');
    await safeAlter('ALTER TABLE tasks ADD COLUMN assigned_date DATE NULL AFTER manager_id');
    await safeAlter('ALTER TABLE tasks ADD COLUMN acknowledged_at DATETIME(3) NULL AFTER start_date');
    await safeAlter('ALTER TABLE tasks ADD COLUMN photo_evidence_url VARCHAR(500) NULL AFTER remarks');
    await safeExec(`CREATE TABLE IF NOT EXISTS task_deadline_extensions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    task_id BIGINT UNSIGNED NOT NULL,
    requested_by BIGINT UNSIGNED NOT NULL,
    current_due_date DATE NULL,
    current_due_time TIME NULL,
    requested_due_date DATE NOT NULL,
    requested_due_time TIME NULL,
    reason VARCHAR(500) NOT NULL,
    status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
    reviewed_by BIGINT UNSIGNED NULL,
    reviewed_at DATETIME(3) NULL,
    review_note VARCHAR(255) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_tde_task (task_id, status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS task_history (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    task_id BIGINT UNSIGNED NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    event_type VARCHAR(48) NOT NULL,
    from_status VARCHAR(24) NULL,
    to_status VARCHAR(24) NULL,
    previous_due_date DATE NULL,
    new_due_date DATE NULL,
    progress INT NULL,
    notes VARCHAR(500) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_th_task (task_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // ---- 079: Department Issues & Queries ----
    await safeAlter('ALTER TABLE issues ADD COLUMN section_id BIGINT UNSIGNED NULL AFTER department_id');
    await safeAlter('ALTER TABLE issues ADD COLUMN attachment_url VARCHAR(500) NULL AFTER resolution');
    await safeExec(`CREATE TABLE IF NOT EXISTS department_queries (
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
    KEY idx_dq_assigned (assigned_to, status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS department_query_replies (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    query_id BIGINT UNSIGNED NOT NULL,
    author_id BIGINT UNSIGNED NOT NULL,
    message TEXT NOT NULL,
    attachment_url VARCHAR(500) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_dqr_query (query_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // ---- 080: Department EOD Reports ----
    await safeExec(`CREATE TABLE IF NOT EXISTS department_eod_reports (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    eod_no VARCHAR(32) NOT NULL,
    business_date DATE NOT NULL,
    location_id BIGINT UNSIGNED NOT NULL,
    floor_id BIGINT UNSIGNED NULL,
    department_id BIGINT UNSIGNED NOT NULL,
    section_id BIGINT UNSIGNED NULL,
    supervisor_id BIGINT UNSIGNED NOT NULL,
    status ENUM('draft','submitted','under_review','approved','rejected','revision_requested') NOT NULL DEFAULT 'draft',
    is_locked TINYINT(1) NOT NULL DEFAULT 0,
    revision_no INT NOT NULL DEFAULT 1,
    snapshot_json LONGTEXT NOT NULL,
    supervisor_remarks TEXT NULL,
    exception_reason VARCHAR(500) NULL,
    validation_warnings_json TEXT NULL,
    submitted_at DATETIME(3) NULL,
    reviewed_by BIGINT UNSIGNED NULL,
    reviewed_at DATETIME(3) NULL,
    review_note VARCHAR(500) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_eod_no (eod_no),
    UNIQUE KEY uq_eod_date_scope (business_date, location_id, department_id, section_id),
    KEY idx_eod_loc_date (location_id, business_date, status),
    KEY idx_eod_sup (supervisor_id, business_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS department_eod_revisions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    eod_id BIGINT UNSIGNED NOT NULL,
    revision_no INT NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    action VARCHAR(48) NOT NULL,
    snapshot_json LONGTEXT NOT NULL,
    supervisor_remarks TEXT NULL,
    reason VARCHAR(500) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_eod_rev_eod (eod_id, revision_no)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // ---- 081: WhatsApp EOD Sharing ----
    await safeExec(`CREATE TABLE IF NOT EXISTS whatsapp_eod_recipients (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    location_id BIGINT UNSIGNED NULL,
    role_type ENUM('store_manager','assistant_store_manager','floor_operations_manager','senior_management','authorized_contact') NOT NULL,
    employee_id BIGINT UNSIGNED NULL,
    recipient_name VARCHAR(120) NOT NULL,
    phone_number VARCHAR(24) NOT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_by BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_wa_recip_loc_phone (location_id, phone_number),
    KEY idx_wa_recip_loc (location_id, is_active)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS whatsapp_eod_deliveries (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    report_type ENUM('department_eod','consolidated_eod') NOT NULL,
    share_mode ENUM('pdf_and_summary','summary_only') NOT NULL DEFAULT 'pdf_and_summary',
    report_id BIGINT UNSIGNED NULL,
    business_date DATE NOT NULL,
    location_id BIGINT UNSIGNED NOT NULL,
    recipient_id BIGINT UNSIGNED NULL,
    phone_number VARCHAR(24) NOT NULL,
    recipient_name VARCHAR(120) NOT NULL,
    dedupe_key VARCHAR(160) NOT NULL,
    provider_message_id VARCHAR(160) NULL,
    message_body TEXT NOT NULL,
    secure_pdf_token VARCHAR(96) NULL,
    token_expires_at DATETIME(3) NULL,
    status ENUM('pending','sent','delivered','read','failed') NOT NULL DEFAULT 'pending',
    failure_reason VARCHAR(500) NULL,
    retry_count INT NOT NULL DEFAULT 0,
    last_retry_at DATETIME(3) NULL,
    sent_by BIGINT UNSIGNED NOT NULL,
    sent_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_wa_dedupe (dedupe_key),
    KEY idx_wa_deliv_date (business_date, location_id, status),
    KEY idx_wa_deliv_report (report_type, report_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS whatsapp_eod_retry_logs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    delivery_id BIGINT UNSIGNED NOT NULL,
    attempt_no INT NOT NULL,
    status ENUM('sent','failed') NOT NULL,
    provider_message_id VARCHAR(160) NULL,
    failure_reason VARCHAR(500) NULL,
    retried_by BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_wa_retry_deliv (delivery_id, attempt_no)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // ---- 082: Bulk Organisational Assignment Audit Logs ----
    await safeExec(`CREATE TABLE IF NOT EXISTS org_assignment_audit_logs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    bulk_batch_id VARCHAR(64) NULL,
    operation_type ENUM('single', 'bulk', 'rollback') NOT NULL DEFAULT 'single',
    employee_id BIGINT UNSIGNED NOT NULL,
    employee_code VARCHAR(32) NOT NULL,
    employee_name VARCHAR(160) NOT NULL,
    previous_location_id BIGINT UNSIGNED NULL,
    new_location_id BIGINT UNSIGNED NULL,
    previous_location_name VARCHAR(120) NULL,
    new_location_name VARCHAR(120) NULL,
    previous_department_id BIGINT UNSIGNED NULL,
    new_department_id BIGINT UNSIGNED NULL,
    previous_department_name VARCHAR(120) NULL,
    new_department_name VARCHAR(120) NULL,
    previous_floor_id BIGINT UNSIGNED NULL,
    new_floor_id BIGINT UNSIGNED NULL,
    previous_floor_name VARCHAR(120) NULL,
    new_floor_name VARCHAR(120) NULL,
    previous_section_id BIGINT UNSIGNED NULL,
    new_section_id BIGINT UNSIGNED NULL,
    previous_section_name VARCHAR(120) NULL,
    new_section_name VARCHAR(120) NULL,
    previous_designation_id BIGINT UNSIGNED NULL,
    new_designation_id BIGINT UNSIGNED NULL,
    previous_designation_title VARCHAR(120) NULL,
    new_designation_title VARCHAR(120) NULL,
    previous_role_id BIGINT UNSIGNED NULL,
    new_role_id BIGINT UNSIGNED NULL,
    previous_role_name VARCHAR(120) NULL,
    new_role_name VARCHAR(120) NULL,
    previous_manager_id BIGINT UNSIGNED NULL,
    new_manager_id BIGINT UNSIGNED NULL,
    previous_manager_name VARCHAR(160) NULL,
    new_manager_name VARCHAR(160) NULL,
    previous_status VARCHAR(24) NULL,
    new_status VARCHAR(24) NULL,
    changed_fields_json TEXT NOT NULL,
    reason VARCHAR(255) NULL,
    updated_by BIGINT UNSIGNED NOT NULL,
    updated_by_name VARCHAR(160) NOT NULL,
    rolled_back_at DATETIME(3) NULL,
    rolled_back_by BIGINT UNSIGNED NULL,
    rollback_of_log_id BIGINT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_oaa_batch (bulk_batch_id),
    KEY idx_oaa_emp (employee_id, created_at),
    KEY idx_oaa_loc (new_location_id, created_at),
    KEY idx_oaa_dept (new_department_id, created_at),
    KEY idx_oaa_created (created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // ---- 070: User Access Trigger Rules & can_manage column ----
    await safeAlter('ALTER TABLE user_module_permissions ADD COLUMN can_manage TINYINT(1) NOT NULL DEFAULT 0 AFTER can_approve');
    await safeExec(`CREATE TABLE IF NOT EXISTS access_trigger_rules (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    name VARCHAR(150) NOT NULL,
    event_type VARCHAR(64) NOT NULL,
    role_slug VARCHAR(64) NULL,
    user_id BIGINT UNSIGNED NULL,
    location_id BIGINT UNSIGNED NULL,
    floor_id BIGINT UNSIGNED NULL,
    section_id BIGINT UNSIGNED NULL,
    conditions JSON NULL,
    actions JSON NOT NULL,
    recipients JSON NULL,
    is_enabled TINYINT(1) NOT NULL DEFAULT 1,
    created_by BIGINT UNSIGNED NULL,
    updated_by BIGINT UNSIGNED NULL,
    last_run_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_access_trigger_name (name),
    KEY idx_access_trigger_event (event_type, is_enabled)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS access_trigger_runs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    rule_id BIGINT UNSIGNED NOT NULL,
    event_type VARCHAR(64) NOT NULL,
    target_employee_id BIGINT UNSIGNED NULL,
    status ENUM('executed','skipped','failed') NOT NULL DEFAULT 'executed',
    result JSON NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    KEY idx_access_trigger_runs_rule (rule_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // ---- 083: Attendance Grooming Checklist & Shift Timings ----
    await safeAlter("ALTER TABLE employees ADD COLUMN gender ENUM('male','female','other') NULL AFTER full_name");
    await safeAlter('ALTER TABLE employees ADD COLUMN shift_code VARCHAR(24) NULL AFTER gender');
    await safeAlter('ALTER TABLE attendance ADD COLUMN arrival_time VARCHAR(10) NULL AFTER notes');
    await safeAlter('ALTER TABLE attendance ADD COLUMN shift_start_time VARCHAR(10) NULL AFTER arrival_time');
    await safeAlter('ALTER TABLE attendance ADD COLUMN scheduled_closing_time VARCHAR(10) NULL AFTER shift_start_time');
    await safeAlter('ALTER TABLE attendance ADD COLUMN grooming_checklist_json TEXT NULL AFTER scheduled_closing_time');
    // ---- 084: Employee Daily Grooming Checklists, Policies & Audit Extensions ----
    await safeExec(`CREATE TABLE IF NOT EXISTS employee_grooming_checklists (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    employee_id BIGINT UNSIGNED NOT NULL,
    work_date DATE NOT NULL,
    item_key VARCHAR(48) NOT NULL,
    item_label VARCHAR(120) NOT NULL,
    status ENUM('completed', 'pending', 'not_applicable') NOT NULL DEFAULT 'pending',
    checked_by BIGINT UNSIGNED NULL,
    checked_at DATETIME(3) NULL,
    remarks VARCHAR(255) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_egc_emp_date_item (employee_id, work_date, item_key),
    KEY idx_egc_date (work_date, status),
    KEY idx_egc_emp_date (employee_id, work_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS grooming_checklist_policies (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    location_id BIGINT UNSIGNED NULL,
    department_id BIGINT UNSIGNED NULL,
    section_id BIGINT UNSIGNED NULL,
    designation_id BIGINT UNSIGNED NULL,
    gender ENUM('male', 'female', 'other') NULL,
    item_key VARCHAR(48) NOT NULL,
    item_label VARCHAR(120) NOT NULL,
    sort_order INT NOT NULL DEFAULT 1,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    KEY idx_gcp_scope (location_id, department_id, section_id, gender, is_active)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeAlter('ALTER TABLE grooming_checklist_policies ADD COLUMN is_mandatory TINYINT(1) NOT NULL DEFAULT 1 AFTER sort_order');
    await safeAlter('ALTER TABLE grooming_checklist_policies ADD COLUMN effective_date DATE NULL AFTER is_mandatory');
    await safeExec(`INSERT INTO grooming_checklist_policies (location_id, department_id, section_id, designation_id, gender, item_key, item_label, sort_order, is_mandatory, is_active)
    SELECT NULL, NULL, NULL, NULL, v.gender, v.item_key, v.item_label, v.sort_order, 1, 1
    FROM (
      SELECT 'female' AS gender, 'hairline' AS item_key, 'Hairline' AS item_label, 1 AS sort_order
      UNION ALL SELECT NULL, 'shoes', 'Shoes', 2
      UNION ALL SELECT NULL, 'decent_dress', 'Decent Dress', 3
      UNION ALL SELECT NULL, 'no_phone', 'No Phone', 4
      UNION ALL SELECT NULL, 'no_chocolate', 'No Chocolate', 5
    ) v
    WHERE NOT EXISTS (SELECT 1 FROM grooming_checklist_policies WHERE item_key = v.item_key)`);
    await safeExec("UPDATE grooming_checklist_policies SET is_active = 0 WHERE item_key = 'hair_tied'");
    await safeExec("UPDATE grooming_checklist_policies SET is_active = 1 WHERE item_key IN ('hairline', 'no_chocolate')");
    await safeAlter('ALTER TABLE attendance_change_log ADD COLUMN previous_times_json TEXT NULL AFTER reason');
    await safeAlter('ALTER TABLE attendance_change_log ADD COLUMN new_times_json TEXT NULL AFTER previous_times_json');
    await safeAlter('ALTER TABLE attendance_change_log ADD COLUMN previous_grooming_json TEXT NULL AFTER new_times_json');
    await safeAlter('ALTER TABLE attendance_change_log ADD COLUMN new_grooming_json TEXT NULL AFTER previous_grooming_json');
    await safeAlter('ALTER TABLE attendance_change_log ADD COLUMN location_id BIGINT UNSIGNED NULL AFTER employee_id');
    // ---- 085: Grooming checklist is the single source of truth shared by the
    // Daily Checklist and the Attendance register. Each row records the shop it was
    // completed in and which screen completed it. (employee, date, item) stays unique,
    // so repeating the same action can never create a duplicate.
    await safeAlter('ALTER TABLE employee_grooming_checklists ADD COLUMN location_id BIGINT UNSIGNED NULL AFTER employee_id');
    await safeAlter("ALTER TABLE employee_grooming_checklists ADD COLUMN source VARCHAR(24) NOT NULL DEFAULT 'attendance' AFTER remarks");
    await safeAlter('ALTER TABLE employee_grooming_checklists ADD KEY idx_egc_loc_date (location_id, work_date)');
    await safeAlter('ALTER TABLE employee_grooming_checklists ADD CONSTRAINT fk_egc_employee FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE');
    await safeAlter('ALTER TABLE employee_grooming_checklists ADD CONSTRAINT fk_egc_location FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE SET NULL');
    await safeAlter('ALTER TABLE employee_grooming_checklists ADD CONSTRAINT fk_egc_checked_by FOREIGN KEY (checked_by) REFERENCES employees(id) ON DELETE SET NULL');
    await safeExec(`UPDATE employee_grooming_checklists g JOIN employees e ON e.id = g.employee_id
    SET g.location_id = e.location_id WHERE g.location_id IS NULL`);
    await safeExec("UPDATE grooming_checklist_policies SET gender = 'female', item_label = 'Hair Tied' WHERE item_key = 'hair_tied'");
    await ensureTaskAssignment();
}
/** 090: SOP targets. The copy of the old single-value columns happens once, then never again. */
async function ensureSopTargets() {
    await safeExec(`CREATE TABLE IF NOT EXISTS role_sop_targets (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    template_id BIGINT UNSIGNED NOT NULL,
    target_type ENUM('location','floor','department','section','designation','role','employee') NOT NULL,
    target_id BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_role_sop_target (template_id, target_type, target_id),
    KEY idx_role_sop_target_lookup (target_type, target_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeAlter("ALTER TABLE role_sop_templates ADD COLUMN audience ENUM('everyone','targeted') NOT NULL DEFAULT 'targeted' AFTER role_id");
    try {
        if (await queryOne("SELECT 1 AS done FROM system_settings WHERE setting_key = 'sop_targets_copied'"))
            return;
        const types = ['location', 'floor', 'department', 'section', 'designation', 'role'];
        for (const type of types) {
            await execute(`INSERT IGNORE INTO role_sop_targets (template_id, target_type, target_id)
         SELECT id, '${type}', ${type}_id FROM role_sop_templates WHERE ${type}_id IS NOT NULL`);
        }
        await execute(`UPDATE role_sop_templates SET audience = 'everyone', updated_at = updated_at
       WHERE ${types.map((type) => `${type}_id IS NULL`).join(' AND ')}
         AND NOT EXISTS (SELECT 1 FROM role_sop_targets g WHERE g.template_id = role_sop_templates.id)`);
        await execute("INSERT IGNORE INTO system_settings (setting_key, setting_value) VALUES ('sop_targets_copied', 'true')");
    }
    catch (err) {
        console.warn('[ensureStoreOpsSchema] SOP targets not copied:', err?.message);
    }
}
/** 092: which daily task set goes to which department and people. Defaults are added once, never re-added or switched back on. */
async function ensureTaskAssignment() {
    await safeExec(`CREATE TABLE IF NOT EXISTS task_templates (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    designation_title VARCHAR(100) NOT NULL,
    role_level INT NOT NULL DEFAULT 1,
    time_slot VARCHAR(32) NOT NULL DEFAULT 'operations',
    task_order INT NOT NULL DEFAULT 1,
    title VARCHAR(200) NOT NULL,
    description TEXT NULL,
    priority VARCHAR(16) NOT NULL DEFAULT 'medium',
    requires_evidence TINYINT(1) NOT NULL DEFAULT 0,
    evidence_type VARCHAR(64) NULL,
    requires_metric TINYINT(1) NOT NULL DEFAULT 0,
    metric_label VARCHAR(64) NULL,
    metric_unit VARCHAR(24) NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_task_templates_role_slot (designation_title, time_slot, is_active)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS task_assignment_rules (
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
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`INSERT IGNORE INTO task_assignment_rules (default_key, task_set, recipient, department_name, designations, sort_order) VALUES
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
    ('warehouse_staff', 'Warehouse Staff', 'staff', 'WAREHOUSE & STOCK', '["Warehouse", "Warehouse Staff"]', 180),
    ('packing_supervisor', 'Packing Supervisor', 'head', 'PACKING', NULL, 190),
    ('housekeeping_supervisor', 'Housekeeping Supervisor', 'head', 'HOUSEKEEPING', NULL, 200)`);
    await safeAlter('ALTER TABLE task_templates ADD COLUMN default_key VARCHAR(64) NULL, ADD UNIQUE KEY uq_task_templates_default (default_key)');
    await safeAlter('ALTER TABLE task_templates ADD COLUMN location_id BIGINT UNSIGNED NULL');
    await safeAlter('ALTER TABLE task_templates ADD COLUMN base_template_id BIGINT UNSIGNED NULL, ADD UNIQUE KEY uq_task_templates_store_copy (base_template_id, location_id)');
    await safeAlter('ALTER TABLE task_templates ADD COLUMN updated_by BIGINT UNSIGNED NULL');
    await safeAlter('ALTER TABLE task_templates ADD COLUMN updated_at DATETIME(3) NULL ON UPDATE CURRENT_TIMESTAMP(3)');
    await safeAlter('ALTER TABLE tasks ADD COLUMN template_id BIGINT UNSIGNED NULL, ADD KEY idx_tasks_template (template_id)');
    await safeAlter('ALTER TABLE tasks ADD COLUMN generated_key VARCHAR(64) NULL, ADD UNIQUE KEY uq_tasks_generated (generated_key)');
    await safeAlter('ALTER TABLE tasks ADD KEY idx_tasks_location_start (location_id, start_date)');
    // 093: Holiday Present, and shift changes that need approval.
    await safeAlter('ALTER TABLE attendance ADD COLUMN holiday_work TINYINT(1) NOT NULL DEFAULT 0');
    await safeExec(`CREATE TABLE IF NOT EXISTS shift_change_requests (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    employee_id BIGINT UNSIGNED NOT NULL,
    location_id BIGINT UNSIGNED NULL,
    from_shift VARCHAR(24) NULL,
    to_shift VARCHAR(24) NOT NULL,
    reason VARCHAR(255) NULL,
    status ENUM('pending','approved','rejected','cancelled') NOT NULL DEFAULT 'pending',
    pending_key BIGINT UNSIGNED NULL,
    requested_by BIGINT UNSIGNED NOT NULL,
    reviewed_by BIGINT UNSIGNED NULL,
    reviewed_at DATETIME(3) NULL,
    review_note VARCHAR(255) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_scr_pending (pending_key),
    KEY idx_scr_employee (employee_id, created_at),
    KEY idx_scr_status (status, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // 095: people added from now on get into the app only when an administrator gives access.
    await safeAlter('ALTER TABLE employees ADD COLUMN app_access TINYINT(1) NOT NULL DEFAULT 1');
    // 096: employee documents are private files; removing one only takes it off the list.
    await safeAlter('ALTER TABLE employee_documents ADD COLUMN storage_key VARCHAR(255) NULL');
    await safeAlter('ALTER TABLE employee_documents ADD COLUMN uploaded_by BIGINT UNSIGNED NULL');
    await safeAlter('ALTER TABLE employee_documents ADD COLUMN removed_at DATETIME(3) NULL');
    await safeAlter('ALTER TABLE employee_documents ADD COLUMN removed_by BIGINT UNSIGNED NULL');
    // 094: employee requests of heads, and where heads are while on duty.
    await safeExec(`CREATE TABLE IF NOT EXISTS employee_requests (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    employee_id BIGINT UNSIGNED NOT NULL,
    location_id BIGINT UNSIGNED NOT NULL,
    assignment_id BIGINT UNSIGNED NOT NULL,
    from_department_id BIGINT UNSIGNED NULL,
    from_section_id BIGINT UNSIGNED NULL,
    from_floor_id BIGINT UNSIGNED NULL,
    to_department_id BIGINT UNSIGNED NULL,
    to_section_id BIGINT UNSIGNED NULL,
    reason VARCHAR(255) NULL,
    status ENUM('pending','approved','rejected','cancelled') NOT NULL DEFAULT 'pending',
    pending_key BIGINT UNSIGNED NULL,
    requested_by BIGINT UNSIGNED NOT NULL,
    reviewed_by BIGINT UNSIGNED NULL,
    reviewed_at DATETIME(3) NULL,
    review_note VARCHAR(255) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_er_pending (pending_key),
    KEY idx_er_location (location_id, status),
    KEY idx_er_requester (requested_by, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // 097 (also in 097_resignations_and_bank_details.sql): a head reports that somebody resigned; approving it takes the person off work after the last day.
    await safeAlter("ALTER TABLE employee_requests ADD COLUMN kind ENUM('move','resign') NOT NULL DEFAULT 'move'");
    await safeAlter('ALTER TABLE employee_requests ADD COLUMN last_day DATE NULL');
    await safeAlter('ALTER TABLE employee_requests ADD COLUMN applied_at DATETIME(3) NULL');
    // 098 (also in 098_request_escalations.sql): a request nobody answered for a day goes to the next role.
    await safeExec(`CREATE TABLE IF NOT EXISTS request_escalations (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    kind VARCHAR(24) NOT NULL,
    request_id BIGINT UNSIGNED NOT NULL,
    step TINYINT UNSIGNED NOT NULL,
    sent_to VARCHAR(160) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_re_step (kind, request_id, step)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // 099 (also in 099_exit_checklist_and_id_cards.sql): the exit checklist, and which ID cards were printed.
    await safeExec(`CREATE TABLE IF NOT EXISTS employee_exit_items (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    employee_id BIGINT UNSIGNED NOT NULL,
    last_day DATE NOT NULL,
    item_key VARCHAR(32) NOT NULL,
    status ENUM('open','done','not_needed') NOT NULL DEFAULT 'open',
    note VARCHAR(255) NULL,
    done_by BIGINT UNSIGNED NULL,
    done_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_eei_item (employee_id, last_day, item_key),
    KEY idx_eei_status (status, last_day)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS employee_id_card_prints (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    employee_id BIGINT UNSIGNED NOT NULL,
    printed_by BIGINT UNSIGNED NOT NULL,
    printed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_icp_employee (employee_id, printed_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // 100 (also in 100_head_workspace.sql): requests to HR, maintenance and for stationery, and the head's own checklist.
    await safeExec(`CREATE TABLE IF NOT EXISTS support_requests (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    kind ENUM('hr','maintenance','stationery') NOT NULL,
    location_id BIGINT UNSIGNED NOT NULL,
    department_id BIGINT UNSIGNED NULL,
    section_id BIGINT UNSIGNED NULL,
    subject VARCHAR(200) NOT NULL,
    details TEXT NULL,
    items JSON NULL,
    urgent TINYINT(1) NOT NULL DEFAULT 0,
    status ENUM('open','in_progress','done','declined','cancelled') NOT NULL DEFAULT 'open',
    raised_by BIGINT UNSIGNED NOT NULL,
    handled_by BIGINT UNSIGNED NULL,
    handled_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    KEY idx_sr_open (status, kind, location_id),
    KEY idx_sr_raised (raised_by, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS support_request_updates (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    request_id BIGINT UNSIGNED NOT NULL,
    status VARCHAR(16) NOT NULL,
    note VARCHAR(500) NULL,
    employee_id BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_sru_request (request_id, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS section_checklist_items (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    location_id BIGINT UNSIGNED NOT NULL,
    department_id BIGINT UNSIGNED NULL,
    section_id BIGINT UNSIGNED NULL,
    title VARCHAR(160) NOT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_by BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    KEY idx_sci_unit (location_id, department_id, section_id, is_active)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS section_checklist_marks (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    item_id BIGINT UNSIGNED NOT NULL,
    work_date DATE NOT NULL,
    done TINYINT(1) NOT NULL DEFAULT 0,
    note VARCHAR(255) NULL,
    marked_by BIGINT UNSIGNED NOT NULL,
    marked_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_scm_day (item_id, work_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // 101 (also in 101_request_forms_and_checklist_reports.sql): more about a request, the stationery of a store, submitted checklists.
    await safeExec(`CREATE TABLE IF NOT EXISTS stationery_items (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    location_id BIGINT UNSIGNED NOT NULL,
    name VARCHAR(80) NOT NULL,
    quantity INT UNSIGNED NOT NULL DEFAULT 0,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    updated_by BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_sti_name (location_id, name)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS section_checklist_days (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    unit_key VARCHAR(48) NOT NULL,
    work_date DATE NOT NULL,
    remarks VARCHAR(1000) NULL,
    submitted_by BIGINT UNSIGNED NULL,
    submitted_at DATETIME(3) NULL,
    UNIQUE KEY uq_scd_day (unit_key, work_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeAlter('ALTER TABLE support_requests ADD COLUMN floor_id BIGINT UNSIGNED NULL');
    await safeAlter('ALTER TABLE support_requests ADD COLUMN problem VARCHAR(24) NULL');
    await safeAlter('ALTER TABLE support_requests ADD COLUMN employee_ids JSON NULL');
    await safeAlter('ALTER TABLE support_requests ADD COLUMN photo_ids JSON NULL');
    await safeAlter('ALTER TABLE support_requests ADD COLUMN is_purchase TINYINT(1) NOT NULL DEFAULT 0');
    // 102 (also in 102_checklist_answers.sql): the answers of a head's own checklist.
    await safeAlter("ALTER TABLE section_checklist_items ADD COLUMN answer_type VARCHAR(16) NOT NULL DEFAULT 'done'");
    await safeAlter('ALTER TABLE section_checklist_marks ADD COLUMN answer VARCHAR(255) NULL');
    // 103 (also in 103_transfer_invoice_number.sql): the invoice the sent goods belong to.
    await safeAlter('ALTER TABLE department_stock_transfers ADD COLUMN invoice_no VARCHAR(80) NULL');
    // 104 (also in 104_main_sections.sql): the sections a department head finds in the list of main sections.
    await safeAlter('ALTER TABLE mall_sections ADD COLUMN is_main TINYINT(1) NOT NULL DEFAULT 0');
    // 105 (also in 105_carry_bags_and_housekeeping.sql): carry bags by size and day, and requests for bags and housekeeping materials.
    await safeExec(`CREATE TABLE IF NOT EXISTS carry_bag_sizes (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    location_id BIGINT UNSIGNED NOT NULL,
    name VARCHAR(40) NOT NULL,
    in_hand INT UNSIGNED NOT NULL DEFAULT 0,
    sort_order INT NOT NULL DEFAULT 0,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    counted_on DATE NULL,
    updated_by BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_cbs_name (location_id, name)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS carry_bag_days (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    size_id BIGINT UNSIGNED NOT NULL,
    work_date DATE NOT NULL,
    used INT UNSIGNED NULL,
    received INT UNSIGNED NOT NULL DEFAULT 0,
    left_over INT UNSIGNED NULL,
    entered_by BIGINT UNSIGNED NULL,
    entered_at DATETIME(3) NULL,
    UNIQUE KEY uq_cbd_day (size_id, work_date),
    KEY idx_cbd_date (work_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    const kind = await queryOne("SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'support_requests' AND COLUMN_NAME = 'kind'");
    if (kind && !kind.COLUMN_TYPE.includes('housekeeping'))
        await safeAlter("ALTER TABLE support_requests MODIFY COLUMN kind ENUM('hr','maintenance','stationery','bags','housekeeping') NOT NULL");
    await safeAlter("ALTER TABLE stationery_items ADD COLUMN kind VARCHAR(16) NOT NULL DEFAULT 'stationery', ADD UNIQUE KEY uq_sti_kind_name (location_id, kind, name), DROP INDEX uq_sti_name");
    // 097: bank details typed in by the head, HR or an administrator. Optional.
    await safeExec(`CREATE TABLE IF NOT EXISTS employee_bank_details (
    employee_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    bank_name VARCHAR(120) NULL,
    account_number VARCHAR(34) NULL,
    ifsc VARCHAR(11) NULL,
    updated_by BIGINT UNSIGNED NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await takeStaffSignIn();
    await safeExec(`CREATE TABLE IF NOT EXISTS head_location_sharing (
    employee_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    sharing TINYINT(1) NOT NULL DEFAULT 0,
    agreed_at DATETIME(3) NULL,
    stopped_at DATETIME(3) NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS head_location_points (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    employee_id BIGINT UNSIGNED NOT NULL,
    location_id BIGINT UNSIGNED NULL,
    latitude DECIMAL(10,7) NOT NULL,
    longitude DECIMAL(10,7) NOT NULL,
    accuracy_m INT NULL,
    distance_m INT NULL,
    inside_store TINYINT(1) NULL,
    recorded_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_hlp_employee (employee_id, recorded_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // ---- Billing Management & Pending Bills ----
    await safeExec(`CREATE TABLE IF NOT EXISTS billing_customers (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(160) NOT NULL,
    phone VARCHAR(30) NULL,
    email VARCHAR(160) NULL,
    address VARCHAR(500) NULL,
    gstin VARCHAR(30) NULL,
    location_id BIGINT UNSIGNED NULL,
    created_by BIGINT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    KEY idx_bc_phone (phone),
    KEY idx_bc_name (name),
    KEY idx_bc_loc (location_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS bills (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    bill_number VARCHAR(64) NOT NULL,
    customer_id BIGINT UNSIGNED NULL,
    customer_name VARCHAR(160) NOT NULL,
    customer_phone VARCHAR(30) NULL,
    customer_details VARCHAR(500) NULL,
    bill_date DATE NOT NULL,
    due_date DATE NOT NULL,
    location_id BIGINT UNSIGNED NOT NULL,
    employee_id BIGINT UNSIGNED NULL,
    subtotal DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    discount_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    tax_rate DECIMAL(6,2) NOT NULL DEFAULT 0.00,
    tax_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    grand_total DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    paid_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    pending_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    status ENUM('pending','partially_paid','fully_paid','overdue','cancelled','refunded') NOT NULL DEFAULT 'pending',
    last_payment_date DATETIME(3) NULL,
    notes TEXT NULL,
    created_by BIGINT UNSIGNED NOT NULL,
    updated_by BIGINT UNSIGNED NULL,
    cancelled_by BIGINT UNSIGNED NULL,
    cancelled_at DATETIME(3) NULL,
    cancel_reason VARCHAR(500) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_bills_number (bill_number),
    KEY idx_bills_loc_status_date (location_id, status, bill_date),
    KEY idx_bills_due_status (due_date, status),
    KEY idx_bills_phone (customer_phone),
    KEY idx_bills_emp (employee_id),
    CONSTRAINT fk_bills_customer FOREIGN KEY (customer_id) REFERENCES billing_customers (id) ON DELETE SET NULL,
    CONSTRAINT fk_bills_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE RESTRICT,
    CONSTRAINT fk_bills_employee FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS bill_line_items (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    bill_id BIGINT UNSIGNED NOT NULL,
    item_order INT UNSIGNED NOT NULL DEFAULT 1,
    description VARCHAR(255) NOT NULL,
    quantity DECIMAL(12,2) NOT NULL DEFAULT 1.00,
    unit_price DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    discount_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    tax_rate DECIMAL(6,2) NOT NULL DEFAULT 0.00,
    tax_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    line_total DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    KEY idx_bli_bill (bill_id, item_order),
    CONSTRAINT fk_bli_bill FOREIGN KEY (bill_id) REFERENCES bills (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS bill_payments (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    payment_number VARCHAR(64) NOT NULL,
    bill_id BIGINT UNSIGNED NOT NULL,
    amount DECIMAL(14,2) NOT NULL,
    payment_date DATETIME(3) NOT NULL,
    payment_method ENUM('cash','upi','card','bank_transfer','cheque','other') NOT NULL DEFAULT 'cash',
    reference_number VARCHAR(120) NULL,
    remarks TEXT NULL,
    verification_status ENUM('recorded','verified','reversed','refunded') NOT NULL DEFAULT 'recorded',
    idempotency_key VARCHAR(80) NULL,
    recorded_by BIGINT UNSIGNED NOT NULL,
    verified_by BIGINT UNSIGNED NULL,
    verified_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_bp_number (payment_number),
    UNIQUE KEY uq_bp_idempotency (bill_id, idempotency_key),
    KEY idx_bp_bill_date (bill_id, payment_date),
    KEY idx_bp_method (payment_method),
    CONSTRAINT fk_bp_bill FOREIGN KEY (bill_id) REFERENCES bills (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS bill_attachments (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    bill_id BIGINT UNSIGNED NOT NULL,
    payment_id BIGINT UNSIGNED NULL,
    file_id BIGINT UNSIGNED NOT NULL,
    attachment_type ENUM('bill_image','scanned_invoice','payment_receipt','upi_screenshot','bank_proof','cheque_image','document') NOT NULL DEFAULT 'bill_image',
    caption VARCHAR(255) NULL,
    uploaded_by BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_ba_bill (bill_id),
    KEY idx_ba_payment (payment_id),
    CONSTRAINT fk_ba_bill FOREIGN KEY (bill_id) REFERENCES bills (id) ON DELETE CASCADE,
    CONSTRAINT fk_ba_payment FOREIGN KEY (payment_id) REFERENCES bill_payments (id) ON DELETE SET NULL,
    CONSTRAINT fk_ba_file FOREIGN KEY (file_id) REFERENCES files (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await safeExec(`CREATE TABLE IF NOT EXISTS bill_activity_logs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    bill_id BIGINT UNSIGNED NOT NULL,
    payment_id BIGINT UNSIGNED NULL,
    action VARCHAR(60) NOT NULL,
    summary VARCHAR(255) NOT NULL,
    details_json JSON NULL,
    actor_id BIGINT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_bal_bill (bill_id, created_at),
    CONSTRAINT fk_bal_bill FOREIGN KEY (bill_id) REFERENCES bills (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // Seed billing permissions and assign defaults to admin / manager / billing roles
    const billingPerms = [
        ['billing.view', 'View bills and pending bills'],
        ['billing.create', 'Create new bills'],
        ['billing.edit', 'Edit existing bills'],
        ['billing.pay', 'Record bill payments'],
        ['billing.verify', 'Verify or reverse recorded payments'],
        ['billing.cancel', 'Cancel bills'],
        ['billing.refund', 'Process bill refunds'],
        ['billing.export', 'Export billing reports'],
        ['billing.attachments.delete', 'Delete bill and payment attachments'],
    ];
    for (const [code, description] of billingPerms) {
        await safeExec('INSERT IGNORE INTO permissions (code, description) VALUES (?, ?)', [code, description]);
    }
    await safeExec(`INSERT IGNORE INTO role_permissions (role_id, permission_id)
     SELECT r.id, p.id
     FROM roles r
     JOIN permissions p ON p.code LIKE 'billing.%'
     WHERE r.slug IN ('super_admin', 'admin', 'store_manager', 'billing_supervisor')`);
    await safeExec(`INSERT IGNORE INTO role_permissions (role_id, permission_id)
     SELECT r.id, p.id
     FROM roles r
     JOIN permissions p ON p.code IN ('billing.view', 'billing.create', 'billing.pay', 'billing.export')
     WHERE r.slug IN ('hr', 'hr_manager', 'department_head', 'section_supervisor', 'junior_admin_manager')`);
}
//# sourceMappingURL=ensureStoreOpsSchema.js.map