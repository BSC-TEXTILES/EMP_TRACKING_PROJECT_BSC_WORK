import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import mysql from 'mysql2/promise';
import { config } from '../config.js';
import { query } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { ApiError } from '../lib/http.js';
import { verifyPassword } from '../lib/crypto.js';
import { FileService } from './FileService.js';
import { NotificationService } from './NotificationService.js';
/**
 * A copy of the whole database every night, on the server and outside the website's own folder.
 * The file only creates tables and adds rows, so it is put back into an empty database and can
 * never delete anything. Uploaded photos and papers are files and are not part of it.
 */
const KEEP = 14;
const NAME = /^bsc-backup-\d{4}-\d{2}-\d{2}-\d{6}\.sql\.gz$/;
/** Sign-ins and one-time codes: useless after a restore, so only the empty tables are kept. */
const WITHOUT_ROWS = new Set(['employee_sessions', 'otp_verifications', 'mfa_challenge_attempts']);
const CHUNK = 500_000;
const folder = () => process.env.BACKUP_DIR || path.join(path.dirname(path.resolve(FileService.uploadRoot())), 'backups');
const superAdmin = (user) => { if (user.roleSlug !== 'super_admin')
    throw ApiError.forbidden('Only the Super Admin can use backups.'); };
let running = false;
async function writeDump(file) {
    // Its own connection: numbers and dates must come out exactly as they are stored.
    const conn = await mysql.createConnection({
        host: config.db.host, port: config.db.port, user: config.db.user, password: config.db.password, database: config.db.database,
        charset: 'utf8mb4', timezone: 'Z', dateStrings: true, supportBigNumbers: true, bigNumberStrings: true, decimalNumbers: false, jsonStrings: true,
    });
    const out = fs.createWriteStream(file, { flags: 'wx', mode: 0o600 });
    const gzip = createGzip();
    gzip.pipe(out);
    const failed = new Promise((_, reject) => { out.once('error', reject); gzip.once('error', reject); });
    failed.catch(() => undefined);
    const write = async (text) => { if (!gzip.write(text))
        await Promise.race([once(gzip, 'drain'), failed]); };
    try {
        await conn.query("SET time_zone = '+00:00'");
        // Every table as it was at one moment, without stopping anybody's work.
        await conn.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
        const [tables] = await conn.query("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME");
        const [generated] = await conn.query("SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND GENERATION_EXPRESSION <> ''");
        await write(`-- BSC Textiles backup, ${new Date().toISOString()}\n-- Put it back into an EMPTY database.\nSET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\nSET UNIQUE_CHECKS = 0;\nSET TIME_ZONE = '+00:00';\nSET SQL_MODE = 'NO_AUTO_VALUE_ON_ZERO';\n`);
        let rows = 0;
        for (const { name } of tables) {
            const id = mysql.escapeId(String(name), true);
            const [[create]] = await conn.query(`SHOW CREATE TABLE ${id}`);
            await write(`\n${create['Create Table']};\n`);
            if (WITHOUT_ROWS.has(String(name)))
                continue;
            const skip = new Set(generated.filter((g) => g.t === name).map((g) => String(g.c)));
            let columns = null;
            let batch = '';
            const stream = conn.connection.query(`SELECT * FROM ${id}`).stream({ highWaterMark: 200 });
            for await (const row of stream) {
                columns ??= Object.keys(row).filter((c) => !skip.has(c));
                const values = `(${columns.map((c) => mysql.escape(row[c], false, 'Z')).join(',')})`;
                batch += batch ? `,\n${values}` : `INSERT INTO ${id} (${columns.map((c) => mysql.escapeId(c, true)).join(',')}) VALUES\n${values}`;
                rows += 1;
                if (batch.length > CHUNK) {
                    await write(`${batch};\n`);
                    batch = '';
                }
            }
            if (batch)
                await write(`${batch};\n`);
        }
        await write('\nSET UNIQUE_CHECKS = 1;\nSET FOREIGN_KEY_CHECKS = 1;\n-- Complete\n');
        gzip.end();
        await finished(out);
        return { tables: tables.length, rows };
    }
    finally {
        out.destroy();
        conn.destroy();
    }
}
export class BackupService {
    static async files() {
        const names = (await fsp.readdir(folder()).catch(() => [])).filter((n) => NAME.test(n)).sort().reverse();
        return Promise.all(names.map(async (name) => {
            const stat = await fsp.stat(path.join(folder(), name));
            return { name, size: stat.size, createdAt: stat.mtime.toISOString() };
        }));
    }
    static async list(user) {
        superAdmin(user);
        return { backups: await BackupService.files(), keep: KEEP };
    }
    /** Makes one backup, and only then lets go of the oldest ones above the limit. */
    static async create(actorId) {
        if (running)
            throw ApiError.conflict('A backup is being made right now.');
        running = true;
        const dir = folder();
        const name = `bsc-backup-${new Date().toISOString().slice(0, 10)}-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.sql.gz`;
        const partial = path.join(dir, `${name}.partial`);
        try {
            await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
            const before = await BackupService.files();
            const disk = await fsp.statfs(dir);
            if (disk.bavail * disk.bsize < Math.max(50_000_000, 3 * (before[0]?.size ?? 0)))
                throw new ApiError(507, 'There is not enough free space on the server for a backup.', 'no_space');
            const result = await writeDump(partial);
            await fsp.rename(partial, path.join(dir, name));
            for (const old of (await BackupService.files()).slice(KEEP))
                await fsp.unlink(path.join(dir, old.name)).catch(() => undefined);
            const { size } = await fsp.stat(path.join(dir, name));
            await recordAudit({ actorId, action: 'backup.created', entityType: 'backup', after: { name, size, ...result } });
            return { name, size, ...result };
        }
        catch (error) {
            await fsp.unlink(partial).catch(() => undefined);
            throw error;
        }
        finally {
            running = false;
        }
    }
    /** The nightly run. The Super Admin hears about it only when it did not work. */
    static async nightly() {
        try {
            const b = await BackupService.create(null);
            return `${b.name}: ${b.tables} tables, ${b.rows} rows, ${Math.round(b.size / 1024)} KB`;
        }
        catch (error) {
            const admins = await query("SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id WHERE r.slug = 'super_admin' AND e.status = 'active'");
            await NotificationService.notify({
                employeeIds: admins.map((a) => Number(a.id)), type: 'system', priority: 'high', link: '/admin/backups',
                title: 'The nightly backup did not work', body: 'Open Backups and make one by hand. If that fails too, tell your technical person.',
            });
            // The reason may hold connection details; it stays in the server's own log.
            console.error('[backup] failed', error.code ?? 'unknown');
            throw new Error('Backup failed');
        }
    }
    static async isDue() {
        const [last] = await BackupService.files();
        return !last || Date.now() - Date.parse(last.createdAt) > 26 * 3_600_000;
    }
    /** The file holds everything about everybody, so the password is asked again. */
    static async open(user, name, password, ip) {
        superAdmin(user);
        const [row] = await query('SELECT password_hash FROM employees WHERE id = ?', [user.id]);
        if (!row || !(await verifyPassword(password, row.password_hash)))
            throw ApiError.badRequest('Your password is not right.');
        if (!NAME.test(name))
            throw ApiError.notFound('Backup not found.');
        const absolute = path.join(folder(), name);
        await fsp.access(absolute).catch(() => { throw ApiError.notFound('This backup is no longer on the server.'); });
        await recordAudit({ actorId: user.id, action: 'backup.downloaded', entityType: 'backup', after: { name }, ip });
        return absolute;
    }
}
//# sourceMappingURL=BackupService.js.map