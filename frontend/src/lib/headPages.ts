import type { CurrentUser } from './types';

/**
 * Pages of a section or department head. Everything else sends them back to Today; the server
 * refuses the data as well (backend/src/lib/headAccess.ts).
 */
const HEAD_PAGES = [
  '/my-section', '/department-attendance', '/department-eod', '/department-issues',
  '/tasks', '/daily-figures', '/store-tasks', '/role-sop', '/mall/grooming', '/mall/checklist', '/mall/audit-issues', '/employee-requests', '/approvals', '/leaving', '/heads-work',
  '/attendance-report', '/health-report', '/support-requests', '/carry-bags', '/mall/store-directory',
  // Only for billers; RequireBilling sends every other head back.
  '/billing', '/pending-bills',
  // Their own things, and what a notification or a call can open.
  '/attendance', '/my', '/leave', '/notifications', '/profile', '/settings', '/chat', '/calls', '/meetings', '/meet', '/issues', '/tickets', '/mailbox',
];

const under = (path: string, pages: string[]) => pages.some((p) => path === p || path.startsWith(`${p}/`));
export const headMayOpen = (path: string): boolean => path === '/' || under(path, HEAD_PAGES);
export const isHeadView = (user: CurrentUser | null | undefined): boolean => Boolean(user?.headView);
