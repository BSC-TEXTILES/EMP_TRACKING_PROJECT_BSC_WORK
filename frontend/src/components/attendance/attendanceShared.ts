export type RegisterStatus = 'present' | 'half_day' | 'absent' | 'on_leave' | 'on_duty' | 'weekly_off' | 'holiday';
export type EffectiveStatus = RegisterStatus | 'not_marked';
export type HalfSession = 'morning' | 'afternoon';

export interface FilterOptions {
  locations: { id: number; code: string; name: string }[];
  floors: { id: number; name: string; locationId: number | null }[];
  sections: { id: number; name: string; floorId: number | null; locationId: number | null }[];
  departments: { id: number; name: string; locationId: number | null }[];
  designations: { id: number; title: string }[];
}

export interface SessionTimes {
  morningStart: string;
  morningEnd: string;
  afternoonStart: string;
  afternoonEnd: string;
}

/** Options shown in the per-employee status dropdown and bulk action menu. */
export const STATUS_OPTIONS: { value: RegisterStatus; label: string }[] = [
  { value: 'present', label: 'Full Day Present' },
  { value: 'half_day', label: 'Half Day' },
  { value: 'absent', label: 'Absent' },
  { value: 'on_leave', label: 'Leave' },
  { value: 'on_duty', label: 'On Duty' },
  { value: 'weekly_off', label: 'Weekly Off' },
  { value: 'holiday', label: 'Government Holiday' },
];

/** Bulk actions expand half day into its two sessions so one click is unambiguous. */
export const BULK_OPTIONS: { value: string; label: string; status: RegisterStatus; session: HalfSession | null }[] = [
  { value: 'present', label: 'Full Day Present', status: 'present', session: null },
  { value: 'morning', label: 'Morning Half Day', status: 'half_day', session: 'morning' },
  { value: 'afternoon', label: 'Afternoon Half Day', status: 'half_day', session: 'afternoon' },
  { value: 'absent', label: 'Absent', status: 'absent', session: null },
  { value: 'on_leave', label: 'Leave', status: 'on_leave', session: null },
  { value: 'on_duty', label: 'On Duty', status: 'on_duty', session: null },
  { value: 'weekly_off', label: 'Weekly Off', status: 'weekly_off', session: null },
  { value: 'holiday', label: 'Government Holiday', status: 'holiday', session: null },
];

export function statusText(status: EffectiveStatus, session?: HalfSession | null): string {
  switch (status) {
    case 'present': return 'Full Day Present';
    case 'half_day': return session === 'afternoon' ? 'Afternoon Half Day' : session === 'morning' ? 'Morning Half Day' : 'Half Day (choose half)';
    case 'absent': return 'Absent';
    case 'on_leave': return 'Leave';
    case 'on_duty': return 'On Duty';
    case 'weekly_off': return 'Weekly Off';
    case 'holiday': return 'Holiday';
    default: return 'Not Marked';
  }
}

export function statusTone(status: EffectiveStatus): string {
  switch (status) {
    case 'present': return 'success';
    case 'half_day': return 'info';
    case 'absent': return 'danger';
    case 'on_leave': return 'brand';
    case 'on_duty': return 'success';
    case 'weekly_off': return 'neutral';
    case 'holiday': return 'neutral';
    default: return 'warning';
  }
}

/** Monthly sheet cell codes → colours and labels. */
export const MONTH_CODES: Record<string, { label: string; cls: string }> = {
  P: { label: 'Full Day Present', cls: 'bg-emerald-50 text-emerald-700' },
  MH: { label: 'Morning Half Day', cls: 'bg-sky-50 text-sky-700' },
  AH: { label: 'Afternoon Half Day', cls: 'bg-indigo-50 text-indigo-700' },
  A: { label: 'Absent', cls: 'bg-red-50 text-red-700' },
  L: { label: 'Leave', cls: 'bg-violet-50 text-violet-700' },
  OD: { label: 'On Duty', cls: 'bg-teal-50 text-teal-700' },
  WO: { label: 'Weekly Off', cls: 'bg-ink-100 text-ink-500' },
  GH: { label: 'Government Holiday', cls: 'bg-amber-50 text-amber-800' },
  CH: { label: 'Company Holiday', cls: 'bg-orange-50 text-orange-700' },
  '-': { label: 'Before joining', cls: 'text-ink-300' },
};
