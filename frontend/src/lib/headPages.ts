import type { CurrentUser } from './types';

/**
 * Pages of a section or department head. Everything else sends them back to Today; the server
 * refuses the data as well (backend/src/lib/headAccess.ts).
 */
const HEAD_PAGES = [
  '/my-section', '/department-attendance', '/department-stock', '/department-eod', '/department-issues',
  '/tasks', '/store-tasks', '/role-sop', '/mall/grooming', '/mall/checklist', '/mall/audit-issues', '/employee-requests', '/approvals', '/leaving', '/heads-work',
  '/attendance-report', '/health-report', '/support-requests', '/mall/store-directory',
  // Their own things, and what a notification or a call can open.
  '/attendance', '/my', '/leave', '/notifications', '/profile', '/settings', '/chat', '/calls', '/meetings', '/meet', '/issues', '/tickets', '/mailbox',
];

const under = (path: string, pages: string[]) => pages.some((p) => path === p || path.startsWith(`${p}/`));
/** Stock is not the work of a biller. */
const STOCK_PAGES = ['/my-section/stock', '/department-stock', '/mall/stock'];
export const closedToBiller = (user: CurrentUser | null | undefined, path: string): boolean => Boolean(user?.biller) && under(path, STOCK_PAGES);
export const headMayOpen = (path: string): boolean => path === '/' || under(path, HEAD_PAGES);
export const isHeadView = (user: CurrentUser | null | undefined): boolean => Boolean(user?.headView);
