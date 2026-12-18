// One-off backup of all task-related data before the task reset.
import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';

const databases = ['emp_tracking_test', 'u101820758_emp_tracking', 'emp_tracking'];
const tables = [
  'tasks',
  'task_assignments',
  'task_comments',
  'task_subtasks',
  'task_time_logs',
  'task_attachments',
  'task_templates',
  'store_daily_checkpoints',
  'employee_daily_performance',
];

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = path.resolve('tmp', `task-reset-backup-${stamp}`);
fs.mkdirSync(outDir, { recursive: true });

const summary = {};
for (const db of databases) {
  const conn = await mysql.createConnection({
    host: '127.0.0.1',
    port: 3306,
    user: 'u101820758_emp_tracking',
    password: 'Btpldvg@2026',
    database: db,
  });
  summary[db] = {};
  const [existing] = await conn.query(
    'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?',
    [db],
  );
  const present = new Set(existing.map((row) => row.TABLE_NAME));
  const dbDir = path.join(outDir, db);
  fs.mkdirSync(dbDir, { recursive: true });

  for (const table of tables) {
    if (!present.has(table)) continue;
    const [rows] = await conn.query(`SELECT * FROM \`${table}\``);
    fs.writeFileSync(path.join(dbDir, `${table}.json`), JSON.stringify(rows, null, 2));
    summary[db][table] = rows.length;
  }

  if (present.has('system_settings')) {
    const [rows] = await conn.query("SELECT * FROM system_settings WHERE setting_key = 'task_no_seq'");
    fs.writeFileSync(path.join(dbDir, 'system_settings-task_no_seq.json'), JSON.stringify(rows, null, 2));
    summary[db]['system_settings:task_no_seq'] = rows.length;
  }

  await conn.end();
}

fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(`Backup written to ${outDir}`);
console.log(JSON.stringify(summary, null, 2));
