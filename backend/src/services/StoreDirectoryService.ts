import { execute, query, queryOne } from '../db/index.js';
import { ensureStoreDirectorySchemaAndSeed } from '../db/ensureStoreDirectorySeed.js';
import { ApiError } from '../lib/http.js';
import { recordAudit } from '../lib/audit.js';
import { broadcastEvent } from '../realtime/io.js';
import type { AuthUser } from './AuthService.js';

function canManageDirectory(user: AuthUser): boolean {
  return (
    user.roleSlug === 'super_admin' ||
    user.roleSlug === 'admin' ||
    user.permissions.includes('*') ||
    user.permissions.includes('mall.overview.view') ||
    (user.roleLevel ?? 0) >= 60
  );
}

export class StoreDirectoryService {
  static async getDirectory(user: AuthUser) {
    await ensureStoreDirectorySchemaAndSeed();

    const [floors, sections, items, progressRows] = await Promise.all([
      query<{
        id: number;
        slug: string;
        level_name: string;
        title: string;
        description: string | null;
        icon: string;
        image_url: string | null;
        sort_order: number;
      }>('SELECT id, slug, level_name, title, description, icon, image_url, sort_order FROM store_directory_floors ORDER BY sort_order ASC, id ASC'),
      query<{
        id: number;
        floor_id: number;
        slug: string;
        name: string;
        sort_order: number;
      }>('SELECT id, floor_id, slug, name, sort_order FROM store_directory_sections ORDER BY sort_order ASC, id ASC'),
      query<{
        id: number;
        section_id: number;
        name: string;
        image_url: string | null;
        video_url: string | null;
        notes: string | null;
        sort_order: number;
      }>('SELECT id, section_id, name, image_url, video_url, notes, sort_order FROM store_directory_items ORDER BY sort_order ASC, name ASC, id ASC'),
      query<{ floor_id: number; completed: number }>(
        'SELECT floor_id, completed FROM store_directory_progress WHERE employee_id = ?',
        [user.id],
      ),
    ]);

    const itemsBySection = new Map<number, typeof items>();
    for (const item of items) {
      const list = itemsBySection.get(item.section_id) ?? [];
      list.push(item);
      itemsBySection.set(item.section_id, list);
    }

    const sectionsByFloor = new Map<number, Array<{ id: number; slug: string; name: string; items: Array<{ id: number; name: string; imageUrl: string | null; videoUrl: string | null; notes: string | null }> }>>();
    for (const sec of sections) {
      const list = sectionsByFloor.get(sec.floor_id) ?? [];
      list.push({
        id: sec.id,
        slug: sec.slug,
        name: sec.name,
        items: (itemsBySection.get(sec.id) ?? []).map((it) => ({
          id: it.id,
          name: it.name,
          imageUrl: it.image_url,
          videoUrl: it.video_url,
          notes: it.notes,
        })),
      });
      sectionsByFloor.set(sec.floor_id, list);
    }

    const progressMap: Record<number, boolean> = {};
    for (const p of progressRows) {
      progressMap[p.floor_id] = Boolean(p.completed);
    }

    const completedCount = floors.filter((f) => progressMap[f.id]).length;
    const completionPercent = floors.length > 0 ? Math.round((completedCount / floors.length) * 100) : 0;

    return {
      canManage: canManageDirectory(user),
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

  static async createFloor(
    user: AuthUser,
    input: { level: string; title: string; description?: string; imageUrl?: string },
    ip?: string,
  ) {
    if (!canManageDirectory(user)) throw ApiError.forbidden('Only administrators or managers can add floors.');
    const slug = `${input.level.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${Date.now().toString(36)}`.slice(0, 60);
    const maxSort = await queryOne<{ m: number }>('SELECT COALESCE(MAX(sort_order), 0) AS m FROM store_directory_floors');
    const res = await execute(
      `INSERT INTO store_directory_floors (slug, level_name, title, description, icon, image_url, sort_order)
       VALUES (?, ?, ?, ?, 'layers', ?, ?)`,
      [slug, input.level.trim(), input.title.trim(), input.description?.trim() || null, input.imageUrl?.trim() || null, Number(maxSort?.m ?? 0) + 1],
    );
    await recordAudit({ actorId: user.id, action: 'store_directory.floor.create', entityType: 'store_directory_floor', entityId: res.insertId, after: input, ip });
    broadcastEvent('mall:updated', { module: 'directory' });
    return { id: res.insertId };
  }

  static async deleteFloor(user: AuthUser, floorId: number, ip?: string) {
    if (!canManageDirectory(user)) throw ApiError.forbidden('Only administrators or managers can remove floors.');
    const row = await queryOne<{ id: number; level_name: string }>('SELECT id, level_name FROM store_directory_floors WHERE id = ?', [floorId]);
    if (!row) throw ApiError.notFound('Floor not found.');
    await execute('DELETE FROM store_directory_floors WHERE id = ?', [floorId]);
    await recordAudit({ actorId: user.id, action: 'store_directory.floor.delete', entityType: 'store_directory_floor', entityId: floorId, before: row, ip });
    broadcastEvent('mall:updated', { module: 'directory' });
    return { ok: true };
  }

  static async toggleFloorProgress(user: AuthUser, floorId: number, completed: boolean) {
    const floor = await queryOne<{ id: number }>('SELECT id FROM store_directory_floors WHERE id = ?', [floorId]);
    if (!floor) throw ApiError.notFound('Floor not found.');
    await execute(
      `INSERT INTO store_directory_progress (employee_id, floor_id, completed, completed_at)
       VALUES (?, ?, ?, NOW(3))
       ON DUPLICATE KEY UPDATE completed = VALUES(completed), completed_at = NOW(3)`,
      [user.id, floorId, completed ? 1 : 0],
    );
    return { floorId, completed };
  }

  static async createSection(user: AuthUser, floorId: number, name: string, ip?: string) {
    if (!canManageDirectory(user)) throw ApiError.forbidden('Only administrators or managers can add departments.');
    const floor = await queryOne<{ id: number }>('SELECT id FROM store_directory_floors WHERE id = ?', [floorId]);
    if (!floor) throw ApiError.notFound('Floor not found.');
    const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${Date.now().toString(36)}`.slice(0, 75);
    const maxSort = await queryOne<{ m: number }>('SELECT COALESCE(MAX(sort_order), 0) AS m FROM store_directory_sections WHERE floor_id = ?', [floorId]);
    const res = await execute(
      'INSERT INTO store_directory_sections (floor_id, slug, name, sort_order) VALUES (?, ?, ?, ?)',
      [floorId, slug, name.trim(), Number(maxSort?.m ?? 0) + 1],
    );
    await recordAudit({ actorId: user.id, action: 'store_directory.section.create', entityType: 'store_directory_section', entityId: res.insertId, after: { floorId, name }, ip });
    broadcastEvent('mall:updated', { module: 'directory' });
    return { id: res.insertId };
  }

  static async deleteSection(user: AuthUser, sectionId: number, ip?: string) {
    if (!canManageDirectory(user)) throw ApiError.forbidden('Only administrators or managers can remove departments.');
    const row = await queryOne<{ id: number; name: string }>('SELECT id, name FROM store_directory_sections WHERE id = ?', [sectionId]);
    if (!row) throw ApiError.notFound('Department not found.');
    await execute('DELETE FROM store_directory_sections WHERE id = ?', [sectionId]);
    await recordAudit({ actorId: user.id, action: 'store_directory.section.delete', entityType: 'store_directory_section', entityId: sectionId, before: row, ip });
    broadcastEvent('mall:updated', { module: 'directory' });
    return { ok: true };
  }

  static async createItem(
    user: AuthUser,
    input: { sectionId: number; name: string; imageUrl?: string; videoUrl?: string; notes?: string },
    ip?: string,
  ) {
    if (!canManageDirectory(user)) throw ApiError.forbidden('Only administrators or managers can add products.');
    const sec = await queryOne<{ id: number }>('SELECT id FROM store_directory_sections WHERE id = ?', [input.sectionId]);
    if (!sec) throw ApiError.notFound('Department not found.');
    const res = await execute(
      'INSERT INTO store_directory_items (section_id, name, image_url, video_url, notes) VALUES (?, ?, ?, ?, ?)',
      [input.sectionId, input.name.trim(), input.imageUrl?.trim() || null, input.videoUrl?.trim() || null, input.notes?.trim() || null],
    );
    await recordAudit({ actorId: user.id, action: 'store_directory.item.create', entityType: 'store_directory_item', entityId: res.insertId, after: input, ip });
    broadcastEvent('mall:updated', { module: 'directory' });
    return { id: res.insertId };
  }

  static async updateItem(
    user: AuthUser,
    itemId: number,
    input: { name?: string; imageUrl?: string | null; videoUrl?: string | null; notes?: string | null },
    ip?: string,
  ) {
    if (!canManageDirectory(user)) throw ApiError.forbidden('Only administrators or managers can update products.');
    const existing = await queryOne<{ id: number; name: string }>('SELECT id, name FROM store_directory_items WHERE id = ?', [itemId]);
    if (!existing) throw ApiError.notFound('Product item not found.');
    await execute(
      `UPDATE store_directory_items
       SET name = COALESCE(?, name),
           image_url = ?,
           video_url = ?,
           notes = ?
       WHERE id = ?`,
      [
        input.name?.trim() || null,
        input.imageUrl === undefined ? null : input.imageUrl?.trim() || null,
        input.videoUrl === undefined ? null : input.videoUrl?.trim() || null,
        input.notes === undefined ? null : input.notes?.trim() || null,
        itemId,
      ],
    );
    await recordAudit({ actorId: user.id, action: 'store_directory.item.update', entityType: 'store_directory_item', entityId: itemId, after: input, ip });
    broadcastEvent('mall:updated', { module: 'directory' });
    return { ok: true };
  }

  static async deleteItem(user: AuthUser, itemId: number, ip?: string) {
    if (!canManageDirectory(user)) throw ApiError.forbidden('Only administrators or managers can delete products.');
    const existing = await queryOne<{ id: number; name: string }>('SELECT id, name FROM store_directory_items WHERE id = ?', [itemId]);
    if (!existing) throw ApiError.notFound('Product item not found.');
    await execute('DELETE FROM store_directory_items WHERE id = ?', [itemId]);
    await recordAudit({ actorId: user.id, action: 'store_directory.item.delete', entityType: 'store_directory_item', entityId: itemId, before: existing, ip });
    broadcastEvent('mall:updated', { module: 'directory' });
    return { ok: true };
  }

  static async getMonthlyAttendanceMatrix(
    user: AuthUser,
    filters: { month: string; locationId?: number; floorId?: number },
  ) {
    const isAdminOrHr =
      user.roleSlug === 'super_admin' ||
      user.roleSlug === 'admin' ||
      user.roleSlug === 'hr' ||
      user.permissions.includes('*') ||
      (user.roleLevel ?? 0) >= 60;
    if (!isAdminOrHr && !user.permissions.includes('attendance.view.team') && !user.permissions.includes('attendance.view.all')) {
      throw ApiError.forbidden('You do not have permission to view the monthly attendance register.');
    }

    const match = /^(\d{4})-(\d{2})$/.exec(filters.month);
    if (!match) throw ApiError.badRequest('Use YYYY-MM month format.');
    const year = Number(match[1]);
    const monthIdx = Number(match[2]);
    const daysInMonth = new Date(Date.UTC(year, monthIdx, 0)).getUTCDate();
    const startDate = `${filters.month}-01`;
    const endDate = `${filters.month}-${String(daysInMonth).padStart(2, '0')}`;

    const where: string[] = [`e.status = 'active'`];
    const params: unknown[] = [];

    const effectiveLoc = isAdminOrHr ? filters.locationId : user.locationId;
    if (effectiveLoc) {
      where.push('e.location_id = ?');
      params.push(effectiveLoc);
    }
    if (filters.floorId) {
      where.push('e.floor_id = ?');
      params.push(filters.floorId);
    }

    const employees = await query<{
      id: number;
      employee_code: string;
      full_name: string;
      floor_name: string | null;
      department_name: string | null;
    }>(
      `SELECT e.id, e.employee_code, e.full_name, mf.name AS floor_name, d.name AS department_name
       FROM employees e
       LEFT JOIN mall_floors mf ON mf.id = e.floor_id
       LEFT JOIN departments d ON d.id = e.department_id
       WHERE ${where.join(' AND ')}
       ORDER BY e.full_name ASC`,
      params,
    );

    const empIds = employees.map((e) => e.id);
    const attMap = new Map<string, string>();
    if (empIds.length > 0) {
      const attRows = await query<{
        employee_id: number;
        att_date: string;
        status: string;
      }>(
        `SELECT employee_id, DATE_FORMAT(attendance_date, '%Y-%m-%d') AS att_date, status
         FROM attendance_records
         WHERE attendance_date BETWEEN ? AND ?
           AND employee_id IN (${empIds.map(() => '?').join(',')})`,
        [startDate, endDate, ...empIds],
      );
      for (const r of attRows) {
        attMap.set(`${r.employee_id}:${r.att_date}`, r.status);
      }
    }

    const dailyTotals = Array.from({ length: daysInMonth }, (_, i) => ({
      day: i + 1,
      date: `${filters.month}-${String(i + 1).padStart(2, '0')}`,
      present: 0,
      absent: 0,
    }));

    const rows = employees.map((emp) => {
      let presentCount = 0;
      let absentCount = 0;
      const days: Record<number, 'P' | 'A' | ''> = {};
      for (let d = 1; d <= daysInMonth; d++) {
        const dateStr = `${filters.month}-${String(d).padStart(2, '0')}`;
        const raw = attMap.get(`${emp.id}:${dateStr}`);
        let code: 'P' | 'A' | '' = '';
        if (raw === 'present' || raw === 'late' || raw === 'half_day' || raw === 'remote') {
          code = 'P';
          presentCount++;
          dailyTotals[d - 1].present++;
        } else if (raw === 'absent') {
          code = 'A';
          absentCount++;
          dailyTotals[d - 1].absent++;
        }
        days[d] = code;
      }
      return {
        employeeId: emp.id,
        employeeCode: emp.employee_code,
        fullName: emp.full_name,
        floorName: emp.floor_name ?? '—',
        departmentName: emp.department_name ?? '—',
        presentCount,
        absentCount,
        days,
      };
    });

    return {
      month: filters.month,
      daysInMonth,
      dailyTotals,
      rows,
    };
  }
}
