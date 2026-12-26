import { fetchHomePlans, type HomePlans } from '@/sync/api/home/apiHomePlans';
import { createHomeAdministrationRead } from '@/sync/engine/home/governance/homeAdministrationReads';
import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';
import { getHomeBillingPerson } from '@/sync/ops/home/homeBillingOperations';

/** The owner’s read of the person’s plan, usage and billing facts. */
export const homeBillingPersonRead =
  createHomeAdministrationRead(getHomeBillingPerson);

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
