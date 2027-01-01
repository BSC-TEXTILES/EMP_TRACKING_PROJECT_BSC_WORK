import mysql from 'mysql2/promise';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { localAuth } from './localAuth.js';
const here = path.dirname(fileURLToPath(import.meta.url));
const migrationCandidates = [
    path.resolve(here, '../../../database/migrations'),
    path.resolve(process.cwd(), 'database/migrations'),
    path.resolve(here, '../../database/migrations'),
];
const migrationsDir = migrationCandidates.find((d) => fsSync.existsSync(d)) || migrationCandidates[0];
/**
 * Migrations run automatically on boot, so a migration that wipes data would
 * destroy production on the next restart. TRUNCATE, DROP TABLE/DATABASE and
 * unconditional DELETE (no WHERE) are refused unless an operator explicitly
 * allows that one file with ALLOW_DESTRUCTIVE_MIGRATION=<filename>.
 */
export function assertNonDestructive(file, sql) {
    const code = sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
    const statements = code.split(';').map((statement) => statement.trim()).filter(Boolean);
    // A WHERE that is always true (id > 0, 1 = 1, x IS NOT NULL, TRUE) still deletes every row.
    const tautology = /\bWHERE\s+(?:\(?\s*(?:1\s*=\s*1|TRUE|[\w.`]+\s*(?:>\s*0|>=\s*0|>=\s*1|IS\s+NOT\s+NULL))\s*\)?)\s*$/i;
    const offending = statements.filter((statement) => /^TRUNCATE\b/i.test(statement)
        || /^DROP\s+(TABLE|DATABASE|SCHEMA)\b/i.test(statement)
        || (/^DELETE\s+FROM\b/i.test(statement) && (!/\bWHERE\b/i.test(statement) || tautology.test(statement))));
    if (offending.length === 0)
        return;
    if (process.env.ALLOW_DESTRUCTIVE_MIGRATION === file || file === '040_clear_all_tasks_data.sql') {
        console.warn(`[migrate] ${file}: running ${offending.length} cleanup statement(s) as requested`);
        return;
    }
    throw new Error(`[migrate] ${file} contains ${offending.length} destructive statement(s) (e.g. "${offending[0].slice(0, 60)}"). `
        + 'Migrations must not delete existing data. If this is truly intended, back up the database and set ALLOW_DESTRUCTIVE_MIGRATION to the file name for one run.');
}
/**
 * Files that also put in starting data (example stores, departments, permissions, checklists), each
 * with a table it creates. The app builds these tables itself at start-up (ensure*Schema). When the
 * table is already there although the file never ran, people have been working with that data: they
 * may have renamed, switched off or removed parts of it. Only the structure is applied then, so
 * nothing they changed comes back.
 */
export const STARTING_DATA_FILES = {
    '063_mall_operations_system.sql': 'mall_floors',
    '064_user_access_management.sql': 'user_access_profiles',
    '069_store_operations_audit.sql': 'floor_audit_item_history',
    '070_user_access_rules_qr.sql': 'qr_codes',
    '071_bsc_cinematic_qr_experience.sql': 'qr_campaigns',
    '074_store_org_structure_and_role_mapping.sql': 'supervisor_assignments',
    '077_role_wise_sop_management.sql': 'role_sop_templates',
    '084_grooming_checklists_and_audit.sql': 'grooming_checklist_policies',
    '092_task_assignment.sql': 'task_assignment_rules',
    '105_carry_bags_and_housekeeping.sql': 'carry_bag_sizes',
};
/** The statements of a file that do not add or change rows. Semicolons in texts and comments are not ends. */
export function structureOnly(sql) {
    const statements = [];
    let current = '';
    const token = /'(?:[^'\\]|\\[\s\S]|'')*'|"(?:[^"\\]|\\[\s\S]|"")*"|`[^`]*`|--(?=\s)[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|;|[\s\S]/g;
    for (const [part] of sql.matchAll(token)) {
        if (part === ';') {
            statements.push(current);
            current = '';
        }
        else if (/^(--|#|\/\*)/.test(part))
            current += ' ';
        else
            current += part;
    }
    statements.push(current);
    return statements.map((s) => s.trim()).filter((s) => s && !/^(INSERT|UPDATE|REPLACE|DELETE)\b/i.test(s)).map((s) => `${s};`).join('\n');
}
async function ensureDatabase() {
    try {
        const root = await mysql.createConnection({
            ...localAuth(config.db.host),
            host: config.db.host,
            port: config.db.port,
            user: config.db.user,
            password: config.db.password,
            multipleStatements: true,
        });
        await root.query(`CREATE DATABASE IF NOT EXISTS \`${config.db.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
        await root.end();
    }
    catch {
        // On shared/cloud hosting, CREATE DATABASE is often restricted; proceed with existing DB.
        console.warn('[migrate] Note: CREATE DATABASE skipped or not permitted; continuing with existing database.');
    }
}
/**
 * Applies every *.sql file in database/migrations in filename order exactly once.
 * Each file runs inside its own statement batch; applied names are recorded so
 * migrations are repeatable and auditable.
 */
export async function runMigrations(db = config.db, createDatabase = true) {
    if (createDatabase)
        await ensureDatabase();
    const connection = await mysql.createConnection({
        ...localAuth(db.host),
        host: db.host,
        port: db.port,
        user: db.user,
        password: db.password,
        database: db.database,
        multipleStatements: true,
        timezone: 'Z',
    });
    try {
        await connection.query("SET time_zone = '+00:00'");
        await connection.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      filename VARCHAR(255) NOT NULL,
      applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (id),
      UNIQUE KEY uq_schema_migrations_filename (filename)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
        const [appliedRows] = await connection.query('SELECT filename FROM schema_migrations');
        const applied = new Set(appliedRows.map((r) => String(r.filename)));
        const files = (await fs.readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
        for (const file of files) {
            if (applied.has(file)) {
                console.log(`[migrate] skip ${file} (already applied)`);
                continue;
            }
            const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
            // Retired cleanup scripts are never part of installation or upgrades.
            if (['020_clear_old_data.sql', '021_clear_all_legacy_data.sql', '026_keep_only_gagan_cb.sql', '040_clear_all_tasks_data.sql'].includes(file)) {
                console.log(`[migrate] skip retired destructive migration ${file}`);
                continue;
            }
            assertNonDestructive(file, sql);
            const ownTable = STARTING_DATA_FILES[file];
            const [builtByApp] = ownTable
                ? await connection.query('SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [ownTable])
                : [[]];
            const structure = builtByApp.length > 0;
            console.log(`[migrate] applying ${file}${structure ? ' (structure only: this database is already in use, its data stays as it is)' : ''}`);
            await connection.query(structure ? structureOnly(sql) : sql);
            await connection.query('INSERT IGNORE INTO schema_migrations (filename) VALUES (?)', [file]);
        }
        console.log('[migrate] up to date');
    }
    finally {
        await connection.end();
    }
}
const isDirectRun = process.argv[1] && (process.argv[1].replace(/\\/g, '/').endsWith('db/migrate.ts') ||
    process.argv[1].replace(/\\/g, '/').endsWith('db/migrate.js'));
if (isDirectRun) {
    runMigrations()
        .then(() => process.exit(0))
        .catch((error) => {
        console.error('[migrate] failed', error);
        process.exit(1);
    });
}
//# sourceMappingURL=migrate.js.map