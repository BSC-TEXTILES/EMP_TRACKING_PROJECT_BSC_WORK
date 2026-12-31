import type { PoolConnection } from 'mysql2/promise';
import { query, transaction, txExecute, txQuery } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { addDays, toIso, today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds } from '../lib/scope.js';
import { keepsCarryBags, seesCarryBags } from '../lib/supplies.js';
import { broadcastEvent } from '../realtime/io.js';
import type { AuthUser } from './AuthService.js';

/**
 * The carry bags of a store by size: how many are in hand at the packing counters, how many were used
 * and received each day. What the Junior Admin Manager hands over is added, what is used is taken off,
 * and a count by the packing supervisor always wins.
 */

/** How far back a forgotten day can still be filled in. */
const DAYS_BACK = 7;
const MAX_PERIOD = 370;
const MAX_SIZES = 20;

interface Size { id: number; name: string; in_hand: number; is_active: number; counted_on: string | null; updated_at: string }
export interface BagLine { id: number; used?: number | null; inHand?: number | null }
const clean = (name: string) => name.replace(/\s+/g, ' ').trim();
const day = (v: unknown) => (v ? String(v).slice(0, 10) : null);

export const bagSizesOf = async (locationId: number) => (await query<{ id: number; name: string; in_hand: number }>(
  'SELECT id, name, in_hand FROM carry_bag_sizes WHERE location_id = ? AND is_active = 1 ORDER BY sort_order, id', [locationId])).map((s) => ({ id: Number(s.id), name: s.name, quantity: Number(s.in_hand) }));

export class CarryBagService {
  private static async stores(user: AuthUser): Promise<{ id: number; name: string }[]> {
    if (!seesCarryBags(user)) throw ApiError.forbidden('The packing supervisor keeps the carry bags.');
    const allowed = await allowedLocationIds(user);
    if (allowed !== null && allowed.length === 0) return [];
    return (await query<{ id: number; name: string }>(`SELECT id, name FROM locations WHERE is_active = 1 AND code <> 'ALL' ${allowed ? 'AND id IN (?)' : ''} ORDER BY name`, allowed ? [allowed] : []))
      .map((l) => ({ id: Number(l.id), name: l.name }));
  }

  private static async store(user: AuthUser, locationId?: number | null) {
    const stores = await CarryBagService.stores(user);
    const store = locationId ? stores.find((l) => l.id === locationId) : stores.find((l) => l.id === Number(user.locationId)) ?? stores[0];
    if (!store) throw ApiError.forbidden(locationId ? 'This is not one of your stores.' : 'No store is set for you. Ask your administrator.');
    return { stores, store };
  }

  private static async forWriting(user: AuthUser, locationId: number) {
    if (!keepsCarryBags(user)) throw ApiError.forbidden('Only the packing supervisor and the store manager can change the carry bags.');
    return CarryBagService.store(user, locationId);
  }

  /** What is in hand now, and per day what was used, received and left. */
  static async view(user: AuthUser, filters: { locationId?: number | null; from?: string; to?: string }) {
    const { stores, store } = await CarryBagService.store(user, filters.locationId);
    const now = today();
    const to = filters.to ?? now;
    const from = filters.from ?? addDays(to, -6);
    if (from > to) throw ApiError.badRequest('The first day must be before the last day.');
    if (addDays(from, MAX_PERIOD) < to) throw ApiError.badRequest('Choose a period of one year or less.');
    const [sizes, rows, late] = await Promise.all([
      query<Size>('SELECT id, name, in_hand, is_active, counted_on, updated_at FROM carry_bag_sizes WHERE location_id = ? ORDER BY sort_order, id', [store.id]),
      query<{ size_id: number; work_date: string; used: number | null; received: number; left_over: number | null; entered_at: string | null; full_name: string | null }>(
        `SELECT d.size_id, d.work_date, d.used, d.received, d.left_over, d.entered_at, e.full_name FROM carry_bag_days d JOIN carry_bag_sizes s ON s.id = d.size_id LEFT JOIN employees e ON e.id = d.entered_by
         WHERE s.location_id = ? AND d.work_date BETWEEN ? AND ? ORDER BY d.work_date DESC, d.entered_at DESC`, [store.id, from, to]),
      // The days that can still be filled in, whatever period is shown.
      query<{ size_id: number; work_date: string; used: number }>(
        'SELECT d.size_id, d.work_date, d.used FROM carry_bag_days d JOIN carry_bag_sizes s ON s.id = d.size_id WHERE s.location_id = ? AND d.work_date >= ? AND d.used IS NOT NULL', [store.id, addDays(now, -DAYS_BACK)]),
    ]);
    const shown = sizes.filter((s) => Number(s.is_active) === 1 || rows.some((r) => Number(r.size_id) === Number(s.id) && (Number(r.used) > 0 || Number(r.received) > 0)));
    const days = new Map<string, { date: string; used: Record<number, number>; received: Record<number, number>; left: Record<number, number>; by: string | null; at: string | null }>();
    for (const r of rows) {
      const date = day(r.work_date)!;
      const d = days.get(date) ?? { date, used: {}, received: {}, left: {}, by: null, at: null };
      days.set(date, d);
      const id = Number(r.size_id);
      if (r.used !== null) d.used[id] = Number(r.used);
      if (Number(r.received) > 0) d.received[id] = Number(r.received);
      if (r.left_over !== null) d.left[id] = Number(r.left_over);
      if (!d.at && r.entered_at) { d.by = r.full_name; d.at = toIso(r.entered_at); }
    }
    const recent: Record<string, Record<number, number>> = {};
    for (const r of late) (recent[day(r.work_date)!] ??= {})[Number(r.size_id)] = Number(r.used);
    return {
      stores, locationId: store.id, storeName: store.name, canEdit: keepsCarryBags(user), today: now, firstDay: addDays(now, -DAYS_BACK), from, to,
      sizes: shown.map((s) => ({ id: Number(s.id), name: s.name, inHand: Number(s.in_hand), active: Number(s.is_active) === 1, countedOn: day(s.counted_on) })),
      recent, days: [...days.values()],
    };
  }

  /** Bags used on a day and, for today, how many are in hand. Everything of one save is kept or nothing. */
  static async save(user: AuthUser, input: { locationId: number; date: string; lines: BagLine[] }, ip?: string) {
    const { store } = await CarryBagService.forWriting(user, input.locationId);
    const now = today();
    if (input.date > now) throw ApiError.badRequest('This day has not come yet.');
    if (input.date < addDays(now, -DAYS_BACK)) throw ApiError.badRequest(`Only the last ${DAYS_BACK} days can still be changed.`);
    const lines = input.lines.filter((l) => l.used != null || l.inHand != null);
    if (lines.length === 0) throw ApiError.badRequest('Write at least one number.');
    if (new Set(lines.map((l) => l.id)).size !== lines.length) throw ApiError.badRequest('One size is there twice.');
    if (input.date !== now && lines.some((l) => l.inHand != null)) throw ApiError.badRequest('Bags in hand can only be counted for today.');
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    await transaction(async (conn) => {
      const sizes = await txQuery<Size>(conn, 'SELECT id, name, in_hand, counted_on FROM carry_bag_sizes WHERE location_id = ? AND is_active = 1 ORDER BY id FOR UPDATE', [store.id]);
      for (const line of lines) {
        const size = sizes.find((s) => Number(s.id) === line.id);
        if (!size) throw ApiError.badRequest('One of these sizes is no longer in the list. Open the page again.');
        const rows = await txQuery<{ work_date: string; used: number | null; received: number; left_over: number | null }>(conn,
          'SELECT work_date, used, received, left_over FROM carry_bag_days WHERE size_id = ? AND work_date >= ? FOR UPDATE', [line.id, input.date]);
        const own = rows.find((r) => day(r.work_date) === input.date);
        const later = rows.filter((r) => day(r.work_date)! > input.date);
        const wasUsed = own?.used == null ? null : Number(own.used);
        const used = line.used ?? wasUsed;
        const more = (used ?? 0) - (wasUsed ?? 0);
        const hand = Number(size.in_hand);
        // Bags counted on a later day already leave out what was used on this one.
        const countedLater = (day(size.counted_on) ?? '') > input.date;
        let left = own?.left_over == null ? null : Number(own.left_over);
        let next = hand;
        if (line.inHand != null) {
          next = line.inHand;
          left = next;
        } else if (!countedLater) {
          next = hand - more;
          if (next < 0) throw ApiError.badRequest(`Only ${hand + (wasUsed ?? 0)} bags of size ${size.name} were in hand. Count them and correct the number in hand first.`);
          left = next + later.reduce((sum, r) => sum + Number(r.used ?? 0) - Number(r.received), 0);
          if (left < 0) left = null;
          if (more !== 0) await txExecute(conn, 'UPDATE carry_bag_days SET left_over = IF(left_over >= ?, left_over - ?, 0) WHERE size_id = ? AND work_date > ? AND left_over IS NOT NULL', [more, more, line.id, input.date]);
        }
        if (line.inHand != null) await txExecute(conn, 'UPDATE carry_bag_sizes SET in_hand = ?, counted_on = ?, updated_by = ? WHERE id = ?', [next, now, user.id, line.id]);
        else if (next !== hand) await txExecute(conn, 'UPDATE carry_bag_sizes SET in_hand = ?, updated_by = ? WHERE id = ?', [next, user.id, line.id]);
        await txExecute(conn, `INSERT INTO carry_bag_days (size_id, work_date, used, left_over, entered_by, entered_at) VALUES (?, ?, ?, ?, ?, NOW(3))
          ON DUPLICATE KEY UPDATE used = VALUES(used), left_over = VALUES(left_over), entered_by = VALUES(entered_by), entered_at = VALUES(entered_at)`, [line.id, input.date, used, left, user.id]);
        before[size.name] = { used: wasUsed, inHand: hand };
        after[size.name] = { used, inHand: next };
      }
    }, { retryDeadlocks: true });
    await recordAudit({ actorId: user.id, action: 'carry_bags.saved', entityType: 'location', entityId: store.id, before, after: { date: input.date, ...after }, ip });
    broadcastEvent('bags:updated', { locationId: store.id });
    return { ok: true };
  }

  static async addSizes(user: AuthUser, locationId: number, sizes: { name: string; inHand: number }[], ip?: string) {
    const { store } = await CarryBagService.forWriting(user, locationId);
    const fresh = sizes.map((s) => ({ name: clean(s.name), inHand: s.inHand }));
    await transaction(async (conn) => {
      const have = await txQuery<Size>(conn, 'SELECT id, name, is_active FROM carry_bag_sizes WHERE location_id = ? FOR UPDATE', [store.id]);
      const names = new Set(have.filter((s) => Number(s.is_active) === 1).map((s) => s.name.toLowerCase()));
      if (names.size + fresh.length > MAX_SIZES) throw ApiError.badRequest(`A store can have at most ${MAX_SIZES} sizes.`);
      for (const { name } of fresh) {
        if (names.has(name.toLowerCase())) throw ApiError.conflict(`${name} is already in the list.`);
        names.add(name.toLowerCase());
      }
      for (const [i, s] of fresh.entries()) await CarryBagService.putSize(conn, store.id, s.name, s.inHand, have.length + i, user.id, true);
    }, { retryDeadlocks: true });
    await recordAudit({ actorId: user.id, action: 'carry_bags.size_added', entityType: 'location', entityId: store.id, after: { sizes: fresh }, ip });
    broadcastEvent('bags:updated', { locationId: store.id });
    return { ok: true };
  }

  /** A size taken off the list earlier comes back under its name, with its history. */
  private static async putSize(conn: PoolConnection, locationId: number, name: string, inHand: number, order: number, userId: number, counted: boolean) {
    await txExecute(conn, `INSERT INTO carry_bag_sizes (location_id, name, in_hand, sort_order, counted_on, updated_by) VALUES (?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE name = VALUES(name), in_hand = VALUES(in_hand), sort_order = VALUES(sort_order), counted_on = VALUES(counted_on), is_active = 1, updated_by = VALUES(updated_by)`,
      [locationId, name, inHand, order, counted ? today() : null, userId]);
  }

  /** Takes a size off the list. The days it was used on stay. */
  static async removeSize(user: AuthUser, id: number, ip?: string) {
    const [size] = await query<{ location_id: number; name: string; in_hand: number }>('SELECT location_id, name, in_hand FROM carry_bag_sizes WHERE id = ? AND is_active = 1', [id]);
    if (!size) throw ApiError.notFound('This size is no longer in the list.');
    const locationId = Number(size.location_id);
    await CarryBagService.forWriting(user, locationId);
    await query('UPDATE carry_bag_sizes SET is_active = 0, updated_by = ? WHERE id = ?', [user.id, id]);
    await recordAudit({ actorId: user.id, action: 'carry_bags.size_removed', entityType: 'location', entityId: locationId, before: { name: size.name, inHand: Number(size.in_hand) }, ip });
    broadcastEvent('bags:updated', { locationId });
    return { ok: true };
  }

  /** The Junior Admin Manager handed bags over: they are in hand from now on. Part of the answer to the request. */
  static async receive(conn: PoolConnection, locationId: number, items: { name: string; quantity: number; itemId?: number }[], userId: number): Promise<void> {
    const sizes = await txQuery<Size>(conn, 'SELECT id, name, in_hand, is_active FROM carry_bag_sizes WHERE location_id = ? ORDER BY id FOR UPDATE', [locationId]);
    for (const [i, item] of items.entries()) {
      let size = sizes.find((s) => Number(s.id) === item.itemId) ?? sizes.find((s) => s.name.toLowerCase() === clean(item.name).toLowerCase());
      if (!size || Number(size.is_active) !== 1) {
        // A size that was only written in the request, or taken off the list, starts with what came now.
        await CarryBagService.putSize(conn, locationId, size?.name ?? clean(item.name).slice(0, 40), 0, sizes.length + i, userId, false);
        [size] = await txQuery<Size>(conn, 'SELECT id, name, in_hand, is_active FROM carry_bag_sizes WHERE location_id = ? AND name = ?', [locationId, size?.name ?? clean(item.name).slice(0, 40)]);
      }
      const inHand = Number(size.in_hand) + item.quantity;
      size.in_hand = inHand;
      await txExecute(conn, 'UPDATE carry_bag_sizes SET in_hand = ?, updated_by = ? WHERE id = ?', [inHand, userId, size.id]);
      await txExecute(conn, 'INSERT INTO carry_bag_days (size_id, work_date, received, left_over) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE received = received + VALUES(received), left_over = VALUES(left_over)', [size.id, today(), item.quantity, inHand]);
    }
  }
}
