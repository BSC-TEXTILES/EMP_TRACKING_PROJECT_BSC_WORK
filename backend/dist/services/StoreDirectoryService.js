import { execute, query, queryOne } from '../db/index.js';
import { ensureStoreDirectorySchemaAndSeed } from '../db/ensureStoreDirectorySeed.js';
import { ApiError } from '../lib/http.js';
import { recordAudit } from '../lib/audit.js';
import { broadcastEvent } from '../realtime/io.js';
function canManageDirectory(user) {
    return (user.roleSlug === 'super_admin' ||
        user.roleSlug === 'admin' ||
        user.permissions.includes('*') ||
        user.permissions.includes('mall.overview.view') ||
        (user.roleLevel ?? 0) >= 60);
}
/** A section or department head adds sections and products, and changes what a head added. */
const canAdd = (user) => canManageDirectory(user) || Boolean(user.headView);
async function assertMayChange(user, createdBy, what) {
    if (canManageDirectory(user))
        return;
    if (!user.headView)
        throw ApiError.forbidden(`Only managers and heads can change ${what}.`);
    if (createdBy !== user.id)
        throw ApiError.forbidden(`You can change the ${what} you added yourself. Ask your store manager for the others.`);
}
export class StoreDirectoryService {
    static async getDirectory(user) {
        await ensureStoreDirectorySchemaAndSeed();
        const [floors, sections, items, progressRows] = await Promise.all([
            query('SELECT id, slug, level_name, title, description, icon, image_url, sort_order FROM store_directory_floors ORDER BY sort_order ASC, id ASC'),
            query('SELECT id, floor_id, slug, name, sort_order, created_by, department_name FROM store_directory_sections ORDER BY sort_order ASC, id ASC'),
            query('SELECT id, section_id, name, image_url, video_url, notes, sort_order, created_by FROM store_directory_items ORDER BY sort_order ASC, name ASC, id ASC'),
            query('SELECT floor_id, completed FROM store_directory_progress WHERE employee_id = ?', [user.id]),
        ]);
        const mayChange = (createdBy) => canManageDirectory(user) || (Boolean(user.headView) && createdBy !== null && Number(createdBy) === user.id);
        const itemsBySection = new Map();
        for (const item of items) {
            const list = itemsBySection.get(item.section_id) ?? [];
            list.push(item);
            itemsBySection.set(item.section_id, list);
        }
        const sectionsByFloor = new Map();
        for (const sec of sections) {
            const list = sectionsByFloor.get(sec.floor_id) ?? [];
            list.push({
                id: sec.id,
                slug: sec.slug,
                name: sec.name,
                department: sec.department_name,
                canEdit: mayChange(sec.created_by),
                items: (itemsBySection.get(sec.id) ?? []).map((it) => ({
                    id: it.id,
                    name: it.name,
                    canEdit: mayChange(it.created_by),
                    imageUrl: it.image_url,
                    videoUrl: it.video_url,
                    notes: it.notes,
                })),
            });
            sectionsByFloor.set(sec.floor_id, list);
        }
        const progressMap = {};
        for (const p of progressRows) {
            progressMap[p.floor_id] = Boolean(p.completed);
        }
        const completedCount = floors.filter((f) => progressMap[f.id]).length;
        const completionPercent = floors.length > 0 ? Math.round((completedCount / floors.length) * 100) : 0;
        return {
            canManage: canManageDirectory(user),
            canAdd: canAdd(user),
            departments: (await query('SELECT DISTINCT name FROM departments WHERE is_active = 1 ORDER BY name')).map((d) => d.name),
            completionPercent,
            progress: progressMap,
            floors: floors.map((f) => ({
                id: f.id,
                slug: f.slug,
                level: f.level_name,
                title: f.title,
                description: f.description ?? '',
                icon: f.icon,
                imageUrl: f.image_url,
                sections: sectionsByFloor.get(f.id) ?? [],
            })),
        };
    }
    static async createFloor(user, input, ip) {
        if (!canManageDirectory(user))
            throw ApiError.forbidden('Only administrators or managers can add floors.');
        const slug = `${input.level.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${Date.now().toString(36)}`.slice(0, 60);
        const maxSort = await queryOne('SELECT COALESCE(MAX(sort_order), 0) AS m FROM store_directory_floors');
        const res = await execute(`INSERT INTO store_directory_floors (slug, level_name, title, description, icon, image_url, sort_order)
       VALUES (?, ?, ?, ?, 'layers', ?, ?)`, [slug, input.level.trim(), input.title.trim(), input.description?.trim() || null, input.imageUrl?.trim() || null, Number(maxSort?.m ?? 0) + 1]);
        await recordAudit({ actorId: user.id, action: 'store_directory.floor.create', entityType: 'store_directory_floor', entityId: res.insertId, after: input, ip });
        broadcastEvent('mall:updated', { module: 'directory' });
        return { id: res.insertId };
    }
    static async deleteFloor(user, floorId, ip) {
        if (!canManageDirectory(user))
            throw ApiError.forbidden('Only administrators or managers can remove floors.');
        const row = await queryOne('SELECT id, level_name FROM store_directory_floors WHERE id = ?', [floorId]);
        if (!row)
            throw ApiError.notFound('Floor not found.');
        await execute('DELETE FROM store_directory_floors WHERE id = ?', [floorId]);
        await recordAudit({ actorId: user.id, action: 'store_directory.floor.delete', entityType: 'store_directory_floor', entityId: floorId, before: row, ip });
        broadcastEvent('mall:updated', { module: 'directory' });
        return { ok: true };
    }
    static async toggleFloorProgress(user, floorId, completed) {
        const floor = await queryOne('SELECT id FROM store_directory_floors WHERE id = ?', [floorId]);
        if (!floor)
            throw ApiError.notFound('Floor not found.');
        await execute(`INSERT INTO store_directory_progress (employee_id, floor_id, completed, completed_at)
       VALUES (?, ?, ?, NOW(3))
       ON DUPLICATE KEY UPDATE completed = VALUES(completed), completed_at = NOW(3)`, [user.id, floorId, completed ? 1 : 0]);
        return { floorId, completed };
    }
    static async createSection(user, floorId, name, ip, department) {
        if (!canAdd(user))
            throw ApiError.forbidden('Only managers and heads can add sections.');
        const floor = await queryOne('SELECT id FROM store_directory_floors WHERE id = ?', [floorId]);
        if (!floor)
            throw ApiError.notFound('Floor not found.');
        const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${Date.now().toString(36)}`.slice(0, 75);
        const maxSort = await queryOne('SELECT COALESCE(MAX(sort_order), 0) AS m FROM store_directory_sections WHERE floor_id = ?', [floorId]);
        const res = await execute('INSERT INTO store_directory_sections (floor_id, slug, name, sort_order, created_by, department_name) VALUES (?, ?, ?, ?, ?, ?)', [floorId, slug, name.trim(), Number(maxSort?.m ?? 0) + 1, user.id, await StoreDirectoryService.department(department)]);
        await recordAudit({ actorId: user.id, action: 'store_directory.section.create', entityType: 'store_directory_section', entityId: res.insertId, after: { floorId, name }, ip });
        broadcastEvent('mall:updated', { module: 'directory' });
        return { id: res.insertId };
    }
    static async department(name) {
        if (!name?.trim())
            return null;
        const known = await queryOne('SELECT name FROM departments WHERE name = ? AND is_active = 1 LIMIT 1', [name.trim()]);
        if (!known)
            throw ApiError.badRequest('Choose a department from the list.');
        return known.name;
    }
    static async renameSection(user, sectionId, name, ip, department) {
        const row = await queryOne('SELECT id, name, created_by, department_name FROM store_directory_sections WHERE id = ?', [sectionId]);
        if (!row)
            throw ApiError.notFound('Section not found.');
        await assertMayChange(user, row.created_by === null ? null : Number(row.created_by), 'sections');
        await execute('UPDATE store_directory_sections SET name = ?, department_name = ? WHERE id = ?', [name.trim(), department === undefined ? row.department_name : await StoreDirectoryService.department(department), sectionId]);
        await recordAudit({ actorId: user.id, action: 'store_directory.section.update', entityType: 'store_directory_section', entityId: sectionId, before: { name: row.name, department: row.department_name }, after: { name, department }, ip });
        broadcastEvent('mall:updated', { module: 'directory' });
        return { ok: true };
    }
    static async deleteSection(user, sectionId, ip) {
        if (!canManageDirectory(user))
            throw ApiError.forbidden('Only administrators or managers can remove departments.');
        const row = await queryOne('SELECT id, name FROM store_directory_sections WHERE id = ?', [sectionId]);
        if (!row)
            throw ApiError.notFound('Department not found.');
        await execute('DELETE FROM store_directory_sections WHERE id = ?', [sectionId]);
        await recordAudit({ actorId: user.id, action: 'store_directory.section.delete', entityType: 'store_directory_section', entityId: sectionId, before: row, ip });
        broadcastEvent('mall:updated', { module: 'directory' });
        return { ok: true };
    }
    static async createItem(user, input, ip) {
        if (!canAdd(user))
            throw ApiError.forbidden('Only managers and heads can add products.');
        const sec = await queryOne('SELECT id FROM store_directory_sections WHERE id = ?', [input.sectionId]);
        if (!sec)
            throw ApiError.notFound('Department not found.');
        const res = await execute('INSERT INTO store_directory_items (section_id, name, image_url, video_url, notes, created_by) VALUES (?, ?, ?, ?, ?, ?)', [input.sectionId, input.name.trim(), input.imageUrl?.trim() || null, input.videoUrl?.trim() || null, input.notes?.trim() || null, user.id]);
        await recordAudit({ actorId: user.id, action: 'store_directory.item.create', entityType: 'store_directory_item', entityId: res.insertId, after: input, ip });
        broadcastEvent('mall:updated', { module: 'directory' });
        return { id: res.insertId };
    }
    static async updateItem(user, itemId, input, ip) {
        const existing = await queryOne('SELECT id, name, image_url, video_url, notes, created_by FROM store_directory_items WHERE id = ?', [itemId]);
        if (!existing)
            throw ApiError.notFound('Product item not found.');
        await assertMayChange(user, existing.created_by === null ? null : Number(existing.created_by), 'products');
        await execute(`UPDATE store_directory_items
       SET name = COALESCE(?, name),
           image_url = ?,
           video_url = ?,
           notes = ?
       WHERE id = ?`, [
            input.name?.trim() || null,
            input.imageUrl === undefined ? existing.image_url : input.imageUrl?.trim() || null,
            input.videoUrl === undefined ? existing.video_url : input.videoUrl?.trim() || null,
            input.notes === undefined ? existing.notes : input.notes?.trim() || null,
            itemId,
        ]);
        await recordAudit({ actorId: user.id, action: 'store_directory.item.update', entityType: 'store_directory_item', entityId: itemId, after: input, ip });
        broadcastEvent('mall:updated', { module: 'directory' });
        return { ok: true };
    }
    static async deleteItem(user, itemId, ip) {
        if (!canManageDirectory(user))
            throw ApiError.forbidden('Only administrators or managers can delete products.');
        const existing = await queryOne('SELECT id, name FROM store_directory_items WHERE id = ?', [itemId]);
        if (!existing)
            throw ApiError.notFound('Product item not found.');
        await execute('DELETE FROM store_directory_items WHERE id = ?', [itemId]);
        await recordAudit({ actorId: user.id, action: 'store_directory.item.delete', entityType: 'store_directory_item', entityId: itemId, before: existing, ip });
        broadcastEvent('mall:updated', { module: 'directory' });
        return { ok: true };
    }
}
//# sourceMappingURL=StoreDirectoryService.js.map