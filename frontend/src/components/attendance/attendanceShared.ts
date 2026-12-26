export type RegisterStatus = 'present' | 'holiday_present' | 'half_day' | 'absent' | 'on_leave' | 'on_duty' | 'weekly_off' | 'holiday';
export type EffectiveStatus = RegisterStatus | 'not_marked';
export type HalfSession = 'morning' | 'afternoon';

export interface FilterOptions {
  locations: { id: number; code: string; name: string }[];
  floors: { id: number; name: string; locationId: number | null }[];
  sections: { id: number; name: string; floorId: number | null; locationId: number | null }[];
  departments: { id: number; name: string; locationId: number | null }[];
  designations: { id: number; title: string }[];
  shifts: string[];
}

export interface SessionTimes {
  morningStart: string;
  morningEnd: string;
  afternoonStart: string;
  afternoonEnd: string;
}

/** The six choices for a day, in the same order and colours everywhere attendance is marked. */
export type Choice = 'present' | 'absent' | 'half_day' | 'leave' | 'holiday' | 'holiday_present';
export const CHOICES: { value: Choice; label: string; cls: string }[] = [
  { value: 'present', label: 'Present', cls: 'border-emerald-700 bg-emerald-700 text-white' },
  { value: 'absent', label: 'Absent', cls: 'border-red-700 bg-red-700 text-white' },
  { value: 'half_day', label: 'Half Day', cls: 'border-amber-400 bg-amber-300 text-amber-950' },
  { value: 'leave', label: 'Leave', cls: 'border-blue-700 bg-blue-700 text-white' },
  { value: 'holiday', label: 'Holiday', cls: 'border-violet-700 bg-violet-700 text-white' },
  { value: 'holiday_present', label: 'Holiday Present', cls: 'border-sky-300 bg-sky-200 text-sky-950' },
];
const CHOICE = new Map(CHOICES.map((c) => [c.value as string, c]));

/** Any status word of the server: a choice, or one of the older values still shown on old days. */
export type AnyStatus = Choice | 'on_leave' | 'weekly_off' | 'on_duty' | 'not_marked';
export const asChoice = (status: AnyStatus): AnyStatus => (status === 'on_leave' ? 'leave' : status);
export function choiceClass(status: AnyStatus): string {
  return CHOICE.get(asChoice(status))?.cls ?? (status === 'not_marked' ? 'border-ink-300 bg-surface text-ink-700' : 'border-ink-400 bg-ink-200 text-ink-900');
}
export function choiceLabel(status: AnyStatus): string {
  return CHOICE.get(asChoice(status))?.label ?? { weekly_off: 'Weekly Off', on_duty: 'On Duty' }[status as string] ?? 'Not marked';
}

/** The monthly sheet edits one cell, so half day is offered as its two halves. */
export const BULK_OPTIONS: { value: string; label: string; status: Choice; session: HalfSession | null }[] = [
  { value: 'present', label: 'Present', status: 'present', session: null },
  { value: 'absent', label: 'Absent', status: 'absent', session: null },
  { value: 'morning', label: 'Half Day (morning)', status: 'half_day', session: 'morning' },
  { value: 'afternoon', label: 'Half Day (afternoon)', status: 'half_day', session: 'afternoon' },
  { value: 'leave', label: 'Leave', status: 'leave', session: null },
  { value: 'holiday', label: 'Holiday', status: 'holiday', session: null },
  { value: 'holiday_present', label: 'Holiday Present', status: 'holiday_present', session: null },
];

/** Monthly sheet cell codes → colours and labels. */
export const MONTH_CODES: Record<string, { label: string; cls: string }> = {
  P: { label: 'Present', cls: 'bg-emerald-50 text-emerald-700' },
  HP: { label: 'Holiday Present', cls: 'bg-sky-100 text-sky-800' },
  MH: { label: 'Morning Half Day', cls: 'bg-amber-50 text-amber-800' },
  AH: { label: 'Afternoon Half Day', cls: 'bg-amber-100 text-amber-900' },
  A: { label: 'Absent', cls: 'bg-red-50 text-red-700' },
  L: { label: 'Leave', cls: 'bg-blue-50 text-blue-700' },
  OD: { label: 'On Duty', cls: 'bg-teal-50 text-teal-700' },
  WO: { label: 'Weekly Off', cls: 'bg-ink-100 text-ink-500' },
  GH: { label: 'Government Holiday', cls: 'bg-violet-50 text-violet-700' },
  CH: { label: 'Company Holiday', cls: 'bg-violet-100 text-violet-800' },
  '-': { label: 'Before joining', cls: 'text-ink-300' },
};
