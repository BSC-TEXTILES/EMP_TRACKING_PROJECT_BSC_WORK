/**
 * The Biller: the head of the billing counters (role Billing Supervisor). They work with bills only, so
 * stock and parcels are closed to them, and none of their tasks has a time limit.
 */
export const BILLER_ROLE = 'billing_supervisor';
/** Name of the billers' task set. */
export const BILLER_TASK_SET = 'Billing Supervisor';

/** A head with one of these general roles who looks after billing counters only is a biller too. */
const GENERAL_HEAD_ROLES = new Set(['section_supervisor', 'department_head']);
const isBillingUnit = (name: string) => /^bill(er|ing)/i.test(name.trim());

export function isBiller(roleSlug: string, unitNames: string[] = []): boolean {
  return roleSlug === BILLER_ROLE || (GENERAL_HEAD_ROLES.has(roleSlug) && unitNames.length > 0 && unitNames.every(isBillingUnit));
}

const STOCK_ROUTES = /^\/api\/(?:department-stock|mall\/stock)(?:\/|\?|$)/;
export const closedToBillers = (url: string): boolean => STOCK_ROUTES.test(url);

/** For a query on tasks `alias`: leaves out what a biller has to do, which has no deadline to miss. */
export const notABillerTask = (alias: string): string =>
  `NOT EXISTS (SELECT 1 FROM task_assignments ba JOIN employees be ON be.id = ba.employee_id JOIN roles br ON br.id = be.role_id AND br.slug = '${BILLER_ROLE}' WHERE ba.task_id = ${alias}.id)`;

/** The daily work of a biller, in order. All of it can be done at any time of the day. */
const DAILY: [title: string, description: string, number?: [label: string, unit: string]][] = [
  ["Check previous day's pending and unsettled bills", 'Look at the bills of yesterday that are still pending or not settled, and settle them.', ['Pending bills', 'bills']],
  ['Verify hourly billing numbers', 'Compare the hourly numbers written here with the billing software.'],
  ['Update hourly billing numbers manually from the separate billing software', 'Write the number of bills so far from the billing software. Change the answer again after every hour.', ['Bills so far', 'bills']],
  ['Verify bill entries and payment details', 'Check that bills and their payment details are entered correctly.'],
  ['Check cancelled bills and billing corrections', 'Check every cancelled bill and every correction, and why it was made.', ['Cancelled bills', 'bills']],
  ['Verify cash, card and UPI payment entries', 'Compare the cash, card and UPI entries with what was received.'],
  ['Update daily billing totals', 'Write the total billing amount of the day from the billing software.', ['Total billing', 'rupees']],
  ['Complete daily closing billing report', 'Finish the closing billing report of the day. Yesterday can still be filled in or changed under Yesterday.'],
];
export const BILLER_DAILY_TASKS = DAILY.map(([title, description, number], i) => ({
  key: `billing_supervisor:any_time:${i + 1}`,
  designationTitle: BILLER_TASK_SET, timeSlot: 'operations', taskOrder: i + 1, title, description, priority: 'high',
  requiresEvidence: 0, evidenceType: null, requiresMetric: number ? 1 : 0, metricLabel: number?.[0] ?? null, metricUnit: number?.[1] ?? null,
}));
