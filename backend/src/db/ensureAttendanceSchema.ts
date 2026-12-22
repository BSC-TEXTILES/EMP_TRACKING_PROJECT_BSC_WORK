import { execute, query } from './index.js';

async function safe(sql: string, params: unknown[] = []): Promise<void> {
  try {
    await execute(sql, params);
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code !== 'ER_DUP_FIELDNAME' && code !== 'ER_DUP_KEYNAME' && code !== 'ER_CANT_DROP_FIELD_OR_KEY') {
      console.warn('[ensureAttendanceSchema] note:', code || (err as Error)?.message);
    }
  }
}

async function hasIndex(table: string, index: string): Promise<boolean> {
  const rows = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [table, index],
  );
  return Number(rows[0]?.n ?? 0) > 0;
}

/**
 * Mirrors migration 083 at startup (idempotent, non-destructive): half-day session on
 * attendance, location-scoped holiday calendar and the attendance change log.
 */
export async function ensureAttendanceSchema(): Promise<void> {
  await safe("ALTER TABLE attendance ADD COLUMN half_day_session ENUM('morning','afternoon') NULL AFTER status");
  await safe('ALTER TABLE attendance ADD KEY idx_attendance_date_status (work_date, status)');

  await safe('ALTER TABLE holidays ADD COLUMN description VARCHAR(500) NULL AFTER holiday_type');
  await safe('ALTER TABLE holidays ADD COLUMN group_key VARCHAR(40) NULL AFTER location_id');
  await safe('ALTER TABLE holidays ADD COLUMN created_by BIGINT UNSIGNED NULL AFTER group_key');
  await safe(
    'ALTER TABLE holidays ADD COLUMN updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) AFTER created_at',
  );
  // Plain column (0 = all locations): a generated column is not allowed because location_id has a CASCADE FK.
  await safe('ALTER TABLE holidays ADD COLUMN location_scope BIGINT UNSIGNED NOT NULL DEFAULT 0 AFTER location_id');
  await safe('UPDATE holidays SET location_scope = IFNULL(location_id, 0) WHERE location_scope <> IFNULL(location_id, 0)');
  if (!(await hasIndex('holidays', 'uq_holidays_date_name_scope'))) {
    await safe('ALTER TABLE holidays ADD UNIQUE KEY uq_holidays_date_name_scope (holiday_date, name, location_scope)');
  }
  // The old (date, name) key would block the same holiday for two locations.
  if ((await hasIndex('holidays', 'uq_holidays_date_name_scope')) && (await hasIndex('holidays', 'uq_holidays_date_name'))) {
    await safe('ALTER TABLE holidays DROP INDEX uq_holidays_date_name');
  }
  await safe('ALTER TABLE holidays ADD KEY idx_holidays_group (group_key)');
  await safe("UPDATE holidays SET group_key = CONCAT('legacy-', id) WHERE group_key IS NULL");

  await safe(`CREATE TABLE IF NOT EXISTS attendance_change_log (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    employee_id BIGINT UNSIGNED NOT NULL,
    work_date DATE NOT NULL,
    before_status VARCHAR(24) NULL,
    before_session VARCHAR(12) NULL,
    after_status VARCHAR(24) NOT NULL,
    after_session VARCHAR(12) NULL,
    change_source VARCHAR(24) NOT NULL DEFAULT 'register',
    batch_id VARCHAR(40) NULL,
    is_override TINYINT(1) NOT NULL DEFAULT 0,
    reason VARCHAR(500) NULL,
    changed_by BIGINT UNSIGNED NULL,
    ip_address VARCHAR(64) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_acl_employee_date (employee_id, work_date),
    KEY idx_acl_date (work_date),
    KEY idx_acl_batch (batch_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await safe(
    `INSERT IGNORE INTO system_settings (setting_key, setting_value) VALUES
      ('attendance_morning_start', '09:30'), ('attendance_morning_end', '14:00'),
      ('attendance_afternoon_start', '14:00'), ('attendance_afternoon_end', '21:30')`,
  );
}
