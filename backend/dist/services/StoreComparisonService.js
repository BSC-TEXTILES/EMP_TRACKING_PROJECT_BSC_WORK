import { query } from '../db/index.js';
import { addDays, dayBounds, today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
/**
 * All stores side by side, week by week (Monday to Sunday), for whoever is responsible for every
 * store. It ignores the store chosen in the top bar: comparing needs all of them.
 */
export const seesAllStores = (user) => user.permissions.includes('*') || user.permissions.includes('locations.view.all');
const percent = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);
export class StoreComparisonService {
    static async get(user, weeks) {
        if (!seesAllStores(user))
            throw ApiError.forbidden('The store comparison is for the Super Admin and administrators of all stores.');
        const now = today();
        const weekday = (new Date(`${now}T00:00:00Z`).getUTCDay() + 6) % 7;
        const starts = Array.from({ length: weeks }, (_, i) => addDays(now, -weekday - 7 * (weeks - 1 - i)));
        const first = starts[0];
        const weekSql = (column) => `FLOOR(DATEDIFF(${column}, ?) / 7)`;
        const [stores, people, stock, issues] = await Promise.all([
            query("SELECT id, name FROM locations WHERE is_active = 1 AND code <> 'ALL' ORDER BY id"),
            // Percent of the people who should work: weekly offs and holidays are left out, unmarked days are not guessed.
            query(`SELECT t.location_id, t.w, COUNT(*) AS people, SUM(CASE WHEN t.away THEN 0 WHEN t.status = 'half_day' THEN 0.5 ELSE 1 END) AS worked,
                SUM(NOT t.away) AS at_work, SUM(NOT t.away AND t.checked) AS checked
         FROM (SELECT e.location_id, ${weekSql('a.work_date')} AS w, a.status, a.status IN ('absent','leave','on_leave') AS away,
                      EXISTS(SELECT 1 FROM employee_grooming_checklists g WHERE g.employee_id = a.employee_id AND g.work_date = a.work_date) AS checked
               FROM attendance a JOIN employees e ON e.id = a.employee_id
               WHERE a.work_date BETWEEN ? AND ? AND a.session_number = 1 AND a.status NOT IN ('weekly_off','holiday') AND e.location_id IS NOT NULL) t
         GROUP BY t.location_id, t.w`, [first, first, now]),
            query(`SELECT location_id, ${weekSql('stock_date')} AS w, SUM(damaged_qty) AS damaged, SUM(inward_qty) AS received, SUM(outward_qty) AS sent_out
         FROM department_stock_daily WHERE stock_date BETWEEN ? AND ? GROUP BY location_id, w`, [first, first, now]),
            query(`SELECT location_id, created_at AS opened, IF(status IN ('resolved','closed'), COALESCE(resolved_at, updated_at), NULL) AS closed
         FROM issues WHERE location_id IS NOT NULL AND (status NOT IN ('resolved','closed') OR COALESCE(resolved_at, updated_at) >= ?)`, [dayBounds(first).start]),
        ]);
        return {
            weeks: starts,
            stores: stores.map((s) => ({
                id: Number(s.id), name: s.name,
                weeks: starts.map((start, w) => {
                    const mine = (r) => Number(r.location_id) === Number(s.id) && Number(r.w) === w;
                    const p = people.find(mine);
                    const q = stock.find(mine);
                    const end = dayBounds(addDays(start, 6)).end;
                    return {
                        start,
                        attendance: p ? percent(Number(p.worked), Number(p.people)) : null,
                        grooming: p ? percent(Number(p.checked), Number(p.at_work)) : null,
                        damaged: Number(q?.damaged ?? 0), received: Number(q?.received ?? 0), sentOut: Number(q?.sent_out ?? 0),
                        openIssues: issues.filter((i) => Number(i.location_id) === Number(s.id) && i.opened < end && (i.closed === null || i.closed >= end)).length,
                    };
                }),
            })),
        };
    }
}
//# sourceMappingURL=StoreComparisonService.js.map