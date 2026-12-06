import { fetchHomePlans, type HomePlans } from '@/sync/api/home/apiHomePlans';
import { createHomeAdministrationRead } from '@/sync/engine/home/governance/homeAdministrationReads';
import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';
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

const HOME_PLANS_FAILURE = {
  unavailable: { kind: 'unsupported', retryable: false, code: null },
  unreachable: { kind: 'unreachable', retryable: true, code: null },
  failed: { kind: 'unknown', retryable: true, code: null },
} as const satisfies Record<string, HomeActionFailure>;

/**
 * The plans this Home has configured, with its own limits and prices: what its owner picks from and compares, and how
 * its plan names read. Read from the addressed Home's public plans, kept through a failed read and read again on a
 * Home administration change, like the reads above.
 */
export const homePlansRead = createHomeAdministrationRead<HomePlans>(
  async ({ scope, signal }) => {
    const read = await fetchHomePlans({ scope, signal });
    return read.kind === 'ready'
      ? { kind: 'succeeded', value: read.plans }
      : { kind: 'failed', failure: HOME_PLANS_FAILURE[read.kind] };
  },
);
