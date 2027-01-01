import type { CurrentUser } from './types';

/**
 * Who may open Billing and Pending Bills. The same rule as `billing.view` on the server
 * (hasBillingPerm in backend/src/services/BillingService.ts), so nobody is shown a page that answers 403.
 */
export const mayViewBilling = (user: CurrentUser | null | undefined): boolean =>
  Boolean(
    user &&
      (['super_admin', 'admin', 'store_manager', 'billing_supervisor'].includes(user.roleSlug) ||
        (user.roleLevel ?? 0) >= 80 ||
        user.biller ||
        user.permissions.includes('*') ||
        user.permissions.includes('billing.view')),
  );
