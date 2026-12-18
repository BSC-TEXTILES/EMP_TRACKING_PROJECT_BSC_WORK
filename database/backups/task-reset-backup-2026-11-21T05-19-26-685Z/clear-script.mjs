// One-off full reset of all task data in the three project databases.
import mysql from 'mysql2/promise';

const databases = ['emp_tracking_test', 'u101820758_emp_tracking', 'emp_tracking'];

// Children first, then tasks. FK checks are disabled so order is not critical.
const tables = [
  'task_attachments',
  'task_comments',
  'task_subtasks',
  'task_time_logs',
  'task_assignments',
  'tasks',
  'task_templates',
  'store_daily_checkpoints',
  'employee_daily_performance',
];

const results = {};
for (const db of databases) {
  const conn = await mysql.createConnection({
    host: '127.0.0.1',
    port: 3306,
    user: 'u101820758_emp_tracking',
    password: 'Btpldvg@2026',
    database: db,
  });
  await conn.query('SET FOREIGN_KEY_CHECKS = 0');
  results[db] = {};

  const [existing] = await conn.query(
    'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?',
    [db],
  );
  const present = new Set(existing.map((row) => row.TABLE_NAME));

  for (const table of tables) {
    if (!present.has(table)) continue;
    const [result] = await conn.query(`DELETE FROM \`${table}\``);
    results[db][table] = result.affectedRows;
    await conn.query(`ALTER TABLE \`${table}\` AUTO_INCREMENT = 1`);
  }

  if (present.has('system_settings')) {
    const [result] = await conn.query("DELETE FROM system_settings WHERE setting_key = 'task_no_seq'");
    results[db]['system_settings:task_no_seq'] = result.affectedRows;
  }

  // Clear task references left on tickets/activity rows (FKs may only null them).
  if (present.has('tickets')) {
    const [result] = await conn.query('UPDATE tickets SET related_task_id = NULL WHERE related_task_id IS NOT NULL');
    results[db]['tickets.related_task_id'] = result.affectedRows;
  }
  if (present.has('internal_module_activity')) {
    const [result] = await conn.query('UPDATE internal_module_activity SET related_task_id = NULL WHERE related_task_id IS NOT NULL');
    results[db]['internal_module_activity.related_task_id'] = result.affectedRows;
  }

  await conn.query('SET FOREIGN_KEY_CHECKS = 1');
  await conn.end();
}

console.log(JSON.stringify(results, null, 2));
