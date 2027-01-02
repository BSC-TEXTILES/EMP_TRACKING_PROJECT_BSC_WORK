/**
 * The Packing Supervisor and the Housekeeping Supervisor: who they are, what they do every day, and
 * who may look at the carry bags. Both ask the Junior Admin Manager for what they need
 * (SupportRequestService); the packing supervisor also keeps the carry bags (CarryBagService).
 */
export const PACKING_ROLE = 'packing_supervisor';
export const HOUSEKEEPING_ROLE = 'housekeeping_supervisor';
/** Names of their task sets; also the designations. */
export const PACKING_TASK_SET = 'Packing Supervisor';
export const HOUSEKEEPING_TASK_SET = 'Housekeeping Supervisor';

const PACKING_UNIT = /^pack(ing|ers?)\b/i;
const HOUSEKEEPING_UNIT = /^house\s*-?\s*keep(ing|ers?)\b/i;
const is = (text: string | null | undefined, name: string) => (text ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === name.toLowerCase();

/** By role, by designation, or because they head the packing or housekeeping department or section. */
export function supplyDuty(person: { roleSlug: string; designationTitle?: string | null; units?: string[] }): { packing: boolean; housekeeping: boolean } {
  const heads = (unit: RegExp) => (person.units ?? []).some((name) => unit.test(name.trim()));
  return {
    packing: person.roleSlug === PACKING_ROLE || is(person.designationTitle, PACKING_TASK_SET) || heads(PACKING_UNIT),
    housekeeping: person.roleSlug === HOUSEKEEPING_ROLE || is(person.designationTitle, HOUSEKEEPING_TASK_SET) || heads(HOUSEKEEPING_UNIT),
  };
}

const BAG_VIEWERS = new Set(['super_admin', 'data_analyst', 'company_owner', 'general_manager', 'store_manager', 'assistant_store_manager', 'junior_admin_manager']);
const BAG_EDITORS = new Set(['super_admin', 'data_analyst', 'store_manager', 'assistant_store_manager']);
/** Who opens the carry bags: the packing supervisor writes, the Junior Admin Manager reads, the managers can do both. */
export const seesCarryBags = (user: { roleSlug: string; packing?: boolean }): boolean => Boolean(user.packing) || BAG_VIEWERS.has(user.roleSlug);
export const keepsCarryBags = (user: { roleSlug: string; packing?: boolean }): boolean => Boolean(user.packing) || BAG_EDITORS.has(user.roleSlug);

type Slot = 'morning' | 'operations' | 'evening' | 'closing';
interface DailyTask { slot: Slot; title: string; description: string; photo?: boolean; number?: [label: string, unit: string]; high?: boolean }

const PACKING: DailyTask[] = [
  { slot: 'morning', title: 'Check that the packing counters are clean and ready', description: 'Before opening, see that every packing counter is clean, with tape, scissors, covers and carry bags in place.', photo: true },
  { slot: 'morning', title: 'Check that packing staff are at their counters', description: 'See who has come, and move people so that no counter is left without a packer.' },
  { slot: 'morning', title: 'Count the carry bags of every size', description: 'Open Carry Bags and correct the number in hand for each size.', high: true },
  { slot: 'operations', title: 'Check products against the bill before packing', description: 'The number of pieces, the size and the colour must be the same as on the bill.', high: true },
  { slot: 'operations', title: 'Keep damaged or wrong pieces aside', description: 'Do not pack them. Tell the section and the billing counter so that the customer gets the right piece.' },
  { slot: 'operations', title: 'Ask for the bag sizes that are running low', description: 'Look at Carry Bags. Ask the Junior Admin Manager for the sizes and numbers you need, before they are used up.' },
  { slot: 'evening', title: 'Keep the packing queue short in the busy hours', description: 'Put more people on packing when customers wait, and see that packed bags are given to the right customer.' },
  { slot: 'evening', title: 'Check packed bags that customers have not collected', description: 'Count the packed bags still waiting at the counter and keep them with the name and bill number on them.', number: ['Packed bags not collected', 'bags'] },
  { slot: 'closing', title: 'Enter the carry bags used today, by size', description: 'Open Carry Bags and write how many of each size were used today. Check that the number in hand is right.', high: true },
  { slot: 'closing', title: 'Close the packing counters', description: 'Clean the counters, put away tape and scissors, and lock the bags that are left.', photo: true },
];

const HOUSEKEEPING: DailyTask[] = [
  { slot: 'morning', title: 'Check that housekeeping staff have come and know their floor', description: 'See who has come, and give each person their floor and work for the day.' },
  { slot: 'morning', title: 'Check that floors, stairs and the entrance are clean before opening', description: 'Every floor, the stairs, the lift and the entrance must be swept and mopped before customers come in.', photo: true, high: true },
  { slot: 'morning', title: 'Check the washrooms before opening', description: 'They must be clean and dry, with water, hand wash and tissue.', photo: true, high: true },
  { slot: 'morning', title: 'Check the trial rooms and mirrors', description: 'Trial rooms swept, mirrors wiped, hooks and doors in order.', photo: true },
  { slot: 'operations', title: 'Check the washrooms again during the day', description: 'Look at every washroom at least once every two hours.', high: true },
  { slot: 'operations', title: 'Go round every floor and have spills and litter cleaned at once', description: 'Look also at the billing counters, the stairs and the drinking water place.' },
  { slot: 'operations', title: 'Check the housekeeping materials that are left', description: 'Phenyl, hand wash, brooms, mops, garbage bags and so on. Ask the Junior Admin Manager for what is running low, under Requests.' },
  { slot: 'evening', title: 'Check washrooms and trial rooms in the busy hours', description: 'Clean them again before and during the evening rush.' },
  { slot: 'closing', title: 'Check that all dustbins are emptied and garbage is taken out', description: 'Every floor, the washrooms, the packing counters and the pantry.', photo: true },
  { slot: 'closing', title: 'Check that cleaning tools are washed and put away', description: 'Mops, brooms, buckets and cleaning liquids go back to their place.' },
  { slot: 'closing', title: 'Tell maintenance about anything broken', description: 'Taps, lights, doors or tiles you saw during the day: send it under Requests, Maintenance.' },
];

/** The housekeeping checklist of the company, in its order. */
export const HOUSEKEEPING_CHECKS = [
  'Gardening', 'Dry mopping', 'Wet mopping', 'Mirror cleaning', 'Glass cleaning', 'Dusting', 'Lift cleaning', 'Wall cleaning', 'Washroom cleaning',
  'Back office cleaning (storage room)', 'Room fragrance', 'Staircase cleaning', 'Podium cleaning', 'Mannequin cleaning', 'Racks cleaning', 'Tables, chairs and stands cleaning',
];

/** The packing checklist of the company, in the order of the day. Every point is answered Completed, WIP or Not completed. */
export const PACKING_CHECKS = [
  "Packers' opening time (10:00 AM)", 'Counter cleaning and packing pending items', 'Bag setting', 'Stationery items check', 'Saree box check', 'Attendance check', 'Grooming check',
  'Staff work allocation (weekly shuffling)', 'Lunch break (1:00 to 4:00 PM, all floors)', 'Repeat bag setting', 'Jowli counter checking and cleaning',
  'Tea break (5:00 to 6:00 PM, 15–20 minutes only)', "Watch packers' work", 'Packing quality check', 'Customer service monitoring', 'All floors cleanliness and discipline',
  'Stock availability and staff management', 'Floor inspection and pending work follow-up', 'Staff attendance follow-up (9:00 PM)',
  'End-of-day check of all counters: transactions, materials, bags, stationery and supplies ready for next day', 'Daily report to SM/ASM: completed work, pending work, issues and follow-up',
];
/** Of the units such a supervisor heads, the one the checklist is for. Stores also call it "Stock & Packing". */
export const namesPacking = (unit: string | null | undefined): boolean => /\bpack(ing|ers?)\b/i.test(unit ?? '');
export const namesHousekeeping = (unit: string | null | undefined): boolean => /\bhouse\s*-?\s*keep(ing|ers?)\b/i.test(unit ?? '');

const list = (set: string, key: string, tasks: DailyTask[]) => tasks.map((t, i) => ({
  // The key stays with its task for good. New tasks go to the end of a list, so that no key moves.
  key: `${key}:daily:${i + 1}`,
  designationTitle: set, timeSlot: t.slot, taskOrder: i + 1, title: t.title, description: t.description, priority: t.high ? 'high' : 'medium',
  requiresEvidence: t.photo ? 1 : 0, evidenceType: t.photo ? 'photo' : null, requiresMetric: t.number ? 1 : 0, metricLabel: t.number?.[0] ?? null, metricUnit: t.number?.[1] ?? null,
}));
export const SUPPLY_DAILY_TASKS = [...list(PACKING_TASK_SET, PACKING_ROLE, PACKING), ...list(HOUSEKEEPING_TASK_SET, HOUSEKEEPING_ROLE, HOUSEKEEPING)];
