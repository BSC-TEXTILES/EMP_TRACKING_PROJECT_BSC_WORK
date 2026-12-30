/**
 * The Biller: the head of the billing counters (role Billing Supervisor). They work with bills only, so
 * stock and parcels are closed to them, and none of their tasks has a time limit.
 */
export const BILLER_ROLE = 'billing_supervisor';
/** Name of the billers' task set. */
export const BILLER_TASK_SET = 'Billing Supervisor';

/** A head with one of these general roles who looks after billing counters only is a biller too. */
const GENERAL_HEAD_ROLES = new Set(['section_supervisor', 'department_head']);
export const isBillingUnit = (name: string) => /^bill(er|ing)/i.test(name.trim());

export function isBiller(roleSlug: string, unitNames: string[] = []): boolean {
  return roleSlug === BILLER_ROLE || (GENERAL_HEAD_ROLES.has(roleSlug) && unitNames.length > 0 && unitNames.every(isBillingUnit));
}

const STOCK_ROUTES = /^\/api\/(?:department-stock|mall\/stock)(?:\/|\?|$)/;
export const closedToBillers = (url: string): boolean => STOCK_ROUTES.test(url);

/** For a query on tasks `alias`: leaves out what a biller has to do, which has no deadline to miss. */
export const notABillerTask = (alias: string): string =>
  `NOT EXISTS (SELECT 1 FROM task_assignments ba JOIN employees be ON be.id = ba.employee_id JOIN roles br ON br.id = be.role_id AND br.slug = '${BILLER_ROLE}' WHERE ba.task_id = ${alias}.id)`;

/** Proof a task cannot be handed in without: photos of the bills. Heads may leave out every other photo. */
export const BILL_PHOTO = 'bill_photo';
/** For one row of tasks: the photos of the bills are asked for, whoever does the task. */
export const needsBillPhoto = (task: { requires_evidence?: number | null; evidence_type?: string | null }): boolean =>
  Number(task.requires_evidence) === 1 && task.evidence_type === BILL_PHOTO;
/** Photos one task can take at a time. */
export const MAX_TASK_PHOTOS = 10;

interface BillerTask { key: number; order: number; title: string; description: string; number?: [label: string, unit: string]; photo?: boolean }
/**
 * The daily work of a biller. All of it comes back every day and can be done at any time of the day.
 * A key stays with its task for good; tasks with the same order stand in the order of this list.
 */
const DAILY: BillerTask[] = [
  { key: 1, order: 1, title: "Check previous day's pending and unsettled bills", description: 'Look at the bills of yesterday that are still pending or not settled, and settle them.', number: ['Pending bills', 'bills'] },
  { key: 9, order: 1, title: 'Check paid bills pending customer collection', description: 'Check every bill that the customer has paid but whose products are still at the delivery counter. Write how many there are and take photos of the bills or products kept there. If nothing is waiting, write 0 and take a photo of the empty counter.', number: ['Paid bills not collected', 'bills'], photo: true },
  { key: 10, order: 1, title: 'Check cancelled bills', description: 'Check every cancelled bill of the day and that it is recorded correctly in the billing software.' },
  { key: 11, order: 1, title: 'Check exchange bills', description: 'Check every exchange bill of the day, write how many there are and take photos of them. If there were none, write 0 and take a photo of the billing screen that shows zero exchange bills.', number: ['Exchange bills', 'bills'], photo: true },
  { key: 2, order: 2, title: 'Verify hourly billing numbers', description: 'Compare the hourly numbers written here with the billing software.' },
  { key: 3, order: 3, title: 'Update hourly billing numbers manually from the separate billing software', description: 'Write the number of bills so far from the billing software. Change the answer again after every hour.', number: ['Bills so far', 'bills'] },
  { key: 4, order: 4, title: 'Verify bill entries and payment details', description: 'Check that bills and their payment details are entered correctly.' },
  { key: 5, order: 5, title: 'Check cancelled bills and billing corrections', description: 'Check every cancelled bill and every correction, and why it was made.', number: ['Cancelled bills', 'bills'] },
  { key: 6, order: 6, title: 'Verify cash, card and UPI payment entries', description: 'Compare the cash, card and UPI entries with what was received.' },
  { key: 7, order: 7, title: 'Update daily billing totals', description: 'Write the total billing amount of the day from the billing software.', number: ['Total billing', 'rupees'] },
  { key: 8, order: 8, title: 'Complete daily closing billing report', description: 'Finish the closing billing report of the day. Yesterday can still be filled in or changed under Yesterday.' },
];
export const BILLER_DAILY_TASKS = DAILY.map(({ key, order, title, description, number, photo }) => ({
  key: `billing_supervisor:any_time:${key}`,
  designationTitle: BILLER_TASK_SET, timeSlot: 'operations', taskOrder: order, title, description, priority: 'high',
  requiresEvidence: photo ? 1 : 0, evidenceType: photo ? BILL_PHOTO : null, requiresMetric: number ? 1 : 0, metricLabel: number?.[0] ?? null, metricUnit: number?.[1] ?? null,
}));
