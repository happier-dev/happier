import { createHomeAdministrationRead } from '@/sync/engine/home/governance/homeAdministrationReads';
import { getHomeBillingPerson } from '@/sync/ops/home/homeBillingOperations';
import { listHomeAudit } from '@/sync/ops/home/homeGovernanceOperations';

/**
 * A person's billing as a Home owner reads it beside their detail: what `people.get` answers, and the latest
 * administration events about them (the Billing timeline keeps the billing ones). Both keep their last answer
 * through a failed read, so the page can say how old it is instead of going blank.
 */
export const homeBillingPersonRead =
  createHomeAdministrationRead(getHomeBillingPerson);

export const homeBillingPersonEventsRead = createHomeAdministrationRead(
  ({ scope, accountId }) => listHomeAudit({ scope, targetId: accountId }),
);
