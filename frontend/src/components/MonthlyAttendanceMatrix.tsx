import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { todayDateString } from '../lib/format';
import { useToast } from '../contexts/ToastContext';
import { Card, Skeleton } from './ui';

interface MatrixRow {
  employeeId: number;
  employeeCode: string;
  fullName: string;
  floorName: string;
  departmentName: string;
  presentCount: number;
  absentCount: number;
  days: Record<number, 'P' | 'A' | ''>;
}

interface MatrixResponse {
  month: string;
  daysInMonth: number;
  dailyTotals: { day: number; date: string; present: number; absent: number }[];
  rows: MatrixRow[];
}

export function MonthlyAttendanceMatrix({
  floors,
  locations,
  canEdit,
}: {
  floors: { id: number; name: string }[];
  locations: { id: number; code: string; name: string }[];
  canEdit: boolean;
}) {
  const toast = useToast();
  const [month, setMonth] = useState(() => todayDateString().slice(0, 7));
  const [locationId, setLocationId] = useState('');
  const [floorId, setFloorId] = useState('');
  const [data, setData] = useState<MatrixResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [updatingCell, setUpdatingCell] = useState<string | null>(null);

  const loadMatrix = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ month });
      if (locationId) params.set('locationId', locationId);
      if (floorId) params.set('floorId', floorId);
      const res = await api.get<MatrixResponse>(`/mall/attendance/monthly?${params.toString()}`);
      setData(res);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [month, locationId, floorId, toast]);

  useEffect(() => {
    void loadMatrix();
  }, [loadMatrix]);

  const toggleDay = async (row: MatrixRow, day: number) => {
    if (!canEdit || !data) return;
    const current = row.days[day] || '';
    const nextStatus = current === 'P' ? 'absent' : 'present';
    const dateStr = `${data.month}-${String(day).padStart(2, '0')}`;
    const cellKey = `${row.employeeId}:${day}`;
    setUpdatingCell(cellKey);
    try {
      await api.post('/mall/attendance-register', {
        date: dateStr,
        entries: [{ employeeId: row.employeeId, status: nextStatus }],
      });
      toast.success(`Updated ${row.fullName} (${dateStr}) to ${nextStatus === 'present' ? 'Present' : 'Absent'}.`);
      await loadMatrix();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setUpdatingCell(null);
    }
  };

  const exportCsv = () => {
    if (!data) return;
    const dayHeaders = Array.from({ length: data.daysInMonth }, (_, i) => String(i + 1));
    const lines = [
      ['Code', 'Employee Name', 'Floor', 'Department', ...dayHeaders, 'Total P', 'Total A', 'Not Marked', 'Attendance %'].join(','),
      ...data.rows.map((r) => {
        const notMarked = Math.max(0, data.daysInMonth - r.presentCount - r.absentCount);
        const marked = r.presentCount + r.absentCount;
        const pct = marked > 0 ? Math.round((r.presentCount / marked) * 1000) / 10 : 0;
        return [
          `"${r.employeeCode}"`,
          `"${r.fullName.replace(/"/g, '""')}"`,
          `"${r.floorName}"`,
          `"${r.departmentName}"`,
          ...Array.from({ length: data.daysInMonth }, (_, i) => r.days[i + 1] || ''),
          r.presentCount,
          r.absentCount,
          notMarked,
          `${pct}%`,
        ].join(',');
      }),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `BSC-monthly-attendance-${data.month}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="grid items-end gap-3 sm:grid-cols-4">
          <div>
            <label className="label">Month</label>
            <input type="month" className="input" value={month} onChange={(e) => setMonth(e.target.value || todayDateString().slice(0, 7))} />
          </div>
          <div>
            <label className="label">Store / Location</label>
            <select className="input" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">All Stores</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>{l.code} · {l.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Floor</label>
            <select className="input" value={floorId} onChange={(e) => setFloorId(e.target.value)}>
              <option value="">All Floors</option>
              {floors.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          </div>
          <div className="flex justify-end">
            <button type="button" className="btn-secondary btn-sm" onClick={exportCsv} disabled={!data || data.rows.length === 0}>
              Export Matrix CSV
            </button>
          </div>
        </div>
      </Card>

      <Card className="overflow-hidden">
        {loading && !data ? (
          <div className="p-4"><Skeleton lines={8} /></div>
        ) : !data || data.rows.length === 0 ? (
          <div className="p-8 text-center text-xs text-ink-500">No employees matched the selected filters.</div>
        ) : (
          <div className="max-h-[70vh] overflow-auto">
            <table className="w-full border-collapse text-xs">
              <thead className="sticky top-0 z-20 bg-brand-900 text-white">
                <tr>
                  <th className="sticky left-0 z-30 border-b border-r border-slate-700 bg-brand-900 px-3 py-2.5 text-left font-semibold whitespace-nowrap">Code</th>
                  <th className="sticky left-[88px] z-30 border-b border-r border-slate-700 bg-brand-900 px-3 py-2.5 text-left font-semibold whitespace-nowrap">Employee</th>
                  <th className="border-b border-r border-slate-700 px-2.5 py-2.5 text-left font-semibold whitespace-nowrap">Floor</th>
                  {data.dailyTotals.map((dt) => (
                    <th key={dt.day} className="min-w-[30px] border-b border-r border-slate-700 px-1 py-2.5 text-center font-semibold tabular-nums">
                      {dt.day}
                    </th>
                  ))}
                  <th className="border-b border-r border-slate-700 bg-emerald-800 px-2.5 py-2.5 text-center font-semibold">P</th>
                  <th className="border-b border-r border-slate-700 bg-red-800 px-2.5 py-2.5 text-center font-semibold">A</th>
                  <th className="border-b border-r border-slate-700 bg-amber-800 px-2.5 py-2.5 text-center font-semibold">NM</th>
                  <th className="border-b border-slate-700 bg-brand-800 px-2.5 py-2.5 text-center font-semibold">%</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => {
                  const notMarked = Math.max(0, data.daysInMonth - row.presentCount - row.absentCount);
                  const marked = row.presentCount + row.absentCount;
                  const pct = marked > 0 ? Math.round((row.presentCount / marked) * 100) : 0;
                  return (
                  <tr key={row.employeeId} className="hover:bg-ink-50">
                    <td className="sticky left-0 z-10 border-b border-r border-ink-200 bg-surface px-3 py-2 font-mono text-[11px] font-medium whitespace-nowrap">
                      {row.employeeCode}
                    </td>
                    <td className="sticky left-[88px] z-10 border-b border-r border-ink-200 bg-surface px-3 py-2 font-medium text-ink-900 whitespace-nowrap">
                      {row.fullName}
                    </td>
                    <td className="border-b border-r border-ink-200 px-2.5 py-2 text-ink-600 whitespace-nowrap">{row.floorName}</td>
                    {data.dailyTotals.map((dt) => {
                      const val = row.days[dt.day] || '';
                      const isBusy = updatingCell === `${row.employeeId}:${dt.day}`;
                      return (
                        <td
                          key={dt.day}
                          onClick={() => void toggleDay(row, dt.day)}
                          title={canEdit ? `Click to toggle (${row.fullName} · ${dt.date})` : dt.date}
                          className={`border-b border-r border-ink-200 text-center font-semibold tabular-nums select-none ${
                            canEdit ? 'cursor-pointer hover:ring-2 hover:ring-inset hover:ring-brand-500' : ''
                          } ${
                            val === 'P'
                              ? 'bg-emerald-50 text-emerald-700'
                              : val === 'A'
                                ? 'bg-red-50 text-red-700'
                                : 'text-ink-300'
                          } ${isBusy ? 'opacity-40' : ''}`}
                        >
                          {val || '·'}
                        </td>
                      );
                    })}
                    <td className="border-b border-r border-ink-200 bg-emerald-50/60 px-2.5 py-2 text-center font-semibold tabular-nums text-emerald-800">
                      {row.presentCount}
                    </td>
                    <td className="border-b border-r border-ink-200 bg-red-50/60 px-2.5 py-2 text-center font-semibold tabular-nums text-red-700">
                      {row.absentCount}
                    </td>
                    <td className="border-b border-r border-ink-200 bg-amber-50/60 px-2.5 py-2 text-center font-semibold tabular-nums text-amber-700">
                      {notMarked}
                    </td>
                    <td className="border-b border-ink-200 bg-brand-50/60 px-2.5 py-2 text-center font-semibold tabular-nums text-brand-800">
                      {marked > 0 ? `${pct}%` : '—'}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
              <tfoot className="sticky bottom-0 z-20 text-xs font-semibold tabular-nums">
                <tr className="bg-emerald-100 text-emerald-900">
                  <td colSpan={3} className="border-t border-r border-ink-300 px-3 py-2 text-right">Daily Present Total</td>
                  {data.dailyTotals.map((dt) => (
                    <td key={dt.day} className="border-t border-r border-ink-300 px-1 py-2 text-center">{dt.present}</td>
                  ))}
                  <td colSpan={4} className="border-t border-ink-300 px-2 py-2 text-center">
                    {data.rows.reduce((s, r) => s + r.presentCount, 0)}
                  </td>
                </tr>
                <tr className="bg-red-100 text-red-900">
                  <td colSpan={3} className="border-t border-r border-ink-300 px-3 py-2 text-right">Daily Absent Total</td>
                  {data.dailyTotals.map((dt) => (
                    <td key={dt.day} className="border-t border-r border-ink-300 px-1 py-2 text-center">{dt.absent}</td>
                  ))}
                  <td colSpan={4} className="border-t border-ink-300 px-2 py-2 text-center">
                    {data.rows.reduce((s, r) => s + r.absentCount, 0)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
