import {
  HOME_BILLING_PLAN_CANCEL_ACTION_ID_V1,
  HOME_BILLING_QUEUE_LIST_ACTION_ID_V1,
  HOME_BILLING_RESYNC_ACTION_ID_V1,
  HomeBillingBulkApplyResultV1Schema,
  HomeBillingBulkPreviewResultV1Schema,
  HomeBillingCreditsAdjustResultV1Schema,
  HomeBillingPeopleListResultV1Schema,
  HomeBillingPersonGetResultV1Schema,
  HomeBillingPlanCancelResultV1Schema,
  HomeBillingPlanSetResultV1Schema,
  HomeBillingQueueListResultV1Schema,
  HomeBillingQueueResyncResultV1Schema,
  HomeBillingResetGrantResultV1Schema,
  HomeBillingResetTokenIssueResultV1Schema,
  HomeBillingResyncResultV1Schema,
  type HomeBillingBulkApplyResultV1,
  type HomeBillingBulkInputV1,
  type HomeBillingBulkPreviewResultV1,
  type HomeBillingCreditsAdjustInputV1,
  type HomeBillingCreditsAdjustResultV1,
  type HomeBillingPeopleListInputV1,
  type HomeBillingPeopleListResultV1,
  type HomeBillingPersonGetResultV1,
  type HomeBillingPlanCancelInputV1,
  type HomeBillingPlanCancelResultV1,
  type HomeBillingPlanSetInputV1,
  type HomeBillingPlanSetResultV1,
  type HomeBillingQueueListResultV1,
  type HomeBillingQueueListInputV1,
  type HomeBillingQueueResyncResultV1,
  type HomeBillingResetGrantInputV1,
  type HomeBillingResetGrantResultV1,
  type HomeBillingResetTokenIssueInputV1,
  type HomeBillingResetTokenIssueResultV1,
  type HomeBillingResyncResultV1,
} from '@happier-dev/protocol/home/governance';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import {
  queryHomeGovernanceAction as query,
  type HomeGovernanceQueryOutcome,
} from './homeGovernanceActionExecution';
import {
  mutateHomeGovernanceForValue as mutate,
  type HomeGovernanceValueMutationOutcome,
} from './homeGovernanceOperations';

/**
 * Happier Cloud's billing administration, addressed to one explicit Home. The Home decides everything
 * here: only an owner of a Home that sells plans is answered, and a refusal comes back typed. Writes
 * answer with what they did; the screen that asked reads again, nothing here holds billing state.
 * A write asked from a person's billing sheet is confirmed by that sheet's primary, which names the effect, so it
 * carries `surface_confirmed` instead of asking a second time.
 */

type Scoped = Readonly<{ scope: ServerAccountScope; signal?: AbortSignal }>;

const signalOf = (params: Scoped) =>
  params.signal ? { signal: params.signal } : {};

/** People and their plans: one page of the People list (`accountIds`), or everyone a filter matches. */
export function listHomeBillingPeople(
  params: Scoped &
    Readonly<{
      filter: HomeBillingPeopleListInputV1['filter'];
      cursor?: string | null;
      limit?: number;
    }>,
): Promise<HomeGovernanceQueryOutcome<HomeBillingPeopleListResultV1>> {
  return query({
    scope: params.scope,
    ...signalOf(params),
    actionId: 'home.billing.people.list',
    input: {
      filter: params.filter,
      ...(params.cursor ? { cursor: params.cursor } : {}),
      ...(params.limit ? { limit: params.limit } : {}),
    },
    parse: (value) => HomeBillingPeopleListResultV1Schema.safeParse(value),
  });
}

/** One person's effective plan, the payer facts the Home verified, and their quota this period. */
export function getHomeBillingPerson(
  params: Scoped &
    Readonly<{
      accountId: string;
    }>,
): Promise<HomeGovernanceQueryOutcome<HomeBillingPersonGetResultV1>> {
  return query({
    scope: params.scope,
    ...signalOf(params),
    actionId: 'home.billing.people.get',
    input: { accountId: params.accountId },
    parse: (value) => HomeBillingPersonGetResultV1Schema.safeParse(value),
  });
}

/** People whose billing needs a look, with why. */
export function listHomeBillingQueue(
  params: Scoped & Omit<HomeBillingQueueListInputV1, 'issuesOnly'>,
): Promise<HomeGovernanceQueryOutcome<HomeBillingQueueListResultV1>> {
  const { scope, signal: _signal, cursor, limit, ...input } = params;
  return query({
    scope,
    ...signalOf(params),
    actionId: HOME_BILLING_QUEUE_LIST_ACTION_ID_V1,
    input: { ...input, issuesOnly: true, ...(cursor ? { cursor } : {}), ...(limit ? { limit } : {}) },
    parse: (value) => HomeBillingQueueListResultV1Schema.safeParse(value),
  });
}

/** Changes the plan through its payer (a Polar subscription) or a Home grant; the Home picks which. */
export function setHomeBillingPlan(
  params: Scoped & HomeBillingPlanSetInputV1,
): Promise<HomeGovernanceValueMutationOutcome<HomeBillingPlanSetResultV1>> {
  const { scope, signal: _signal, ...input } = params;
  return mutate({
    scope,
    actionId: 'home.billing.plan.set',
    input,
    approval: 'surface_confirmed',
    parse: (value) => HomeBillingPlanSetResultV1Schema.safeParse(value),
  });
}

/** Cancels the Polar subscription (with an optional refund of the last order) or revokes a Home grant. */
export function cancelHomeBillingPlan(
  params: Scoped & HomeBillingPlanCancelInputV1,
): Promise<HomeGovernanceValueMutationOutcome<HomeBillingPlanCancelResultV1>> {
  const { scope, signal: _signal, ...input } = params;
  return mutate({
    scope,
    actionId: HOME_BILLING_PLAN_CANCEL_ACTION_ID_V1,
    input,
    approval: 'surface_confirmed',
    parse: (value) => HomeBillingPlanCancelResultV1Schema.safeParse(value),
  });
}

/** Corrects a purchased Voice or Sandbox balance; `key` makes a retried correction land once. */
export function adjustHomeBillingCredits(
  params: Scoped & HomeBillingCreditsAdjustInputV1,
): Promise<
  HomeGovernanceValueMutationOutcome<HomeBillingCreditsAdjustResultV1>
> {
  const { scope, signal: _signal, ...input } = params;
  return mutate({
    scope,
    actionId: 'home.billing.credits.adjust',
    input,
    approval: 'surface_confirmed',
    parse: (value) => HomeBillingCreditsAdjustResultV1Schema.safeParse(value),
  });
}

/** Reads the person's plan again from the billing providers. */
export function resyncHomeBilling(
  params: Scoped & Readonly<{ accountId: string }>,
): Promise<HomeGovernanceValueMutationOutcome<HomeBillingResyncResultV1>> {
  return mutate({
    scope: params.scope,
    actionId: HOME_BILLING_RESYNC_ACTION_ID_V1,
    input: { accountId: params.accountId },
    parse: (value) => HomeBillingResyncResultV1Schema.safeParse(value),
  });
}

/** Refreshes the provider-backed issues in the Home Queue after confirmation. */
export function resyncHomeBillingQueue(
  params: Scoped,
): Promise<HomeGovernanceValueMutationOutcome<HomeBillingQueueResyncResultV1>> {
  return mutate({
    scope: params.scope,
    actionId: HOME_BILLING_RESYNC_ACTION_ID_V1,
    input: { queue: true },
    parse: (value) => HomeBillingQueueResyncResultV1Schema.safeParse(value),
  });
}

/** Adds allowance to one meter until the period ends. */
export function grantHomeBillingReset(
  params: Scoped & HomeBillingResetGrantInputV1,
): Promise<HomeGovernanceValueMutationOutcome<HomeBillingResetGrantResultV1>> {
  const { scope, signal: _signal, ...input } = params;
  return mutate({
    scope,
    actionId: 'home.billing.reset.grant',
    input,
    approval: 'surface_confirmed',
    parse: (value) => HomeBillingResetGrantResultV1Schema.safeParse(value),
  });
}

/** Issues a reset the person redeems themselves when they reach that limit. */
export function issueHomeBillingResetToken(
  params: Scoped & HomeBillingResetTokenIssueInputV1,
): Promise<
  HomeGovernanceValueMutationOutcome<HomeBillingResetTokenIssueResultV1>
> {
  const { scope, signal: _signal, ...input } = params;
  return mutate({
    scope,
    actionId: 'home.billing.reset.token.issue',
    input,
    approval: 'surface_confirmed',
    parse: (value) => HomeBillingResetTokenIssueResultV1Schema.safeParse(value),
  });
}

/** How many people a bulk grant would reach. */
export function previewHomeBillingBulk(
  params: Scoped & HomeBillingBulkInputV1,
): Promise<HomeGovernanceQueryOutcome<HomeBillingBulkPreviewResultV1>> {
  const { scope, signal: _signal, ...input } = params;
  return query({
    scope,
    ...signalOf(params),
    actionId: 'home.billing.bulk.preview',
    input,
    parse: (value) => HomeBillingBulkPreviewResultV1Schema.safeParse(value),
  });
}

/** Grants the allowance to everyone the filter matches; the caller's `batchId` resumes a dropped answer. */
export function applyHomeBillingBulk(
  params: Scoped & HomeBillingBulkInputV1 & Readonly<{ batchId: string }>,
): Promise<HomeGovernanceValueMutationOutcome<HomeBillingBulkApplyResultV1>> {
  const { scope, signal: _signal, ...input } = params;
  return mutate({
    scope,
    actionId: 'home.billing.bulk.apply',
    input,
    approval: 'surface_confirmed',
    parse: (value) => HomeBillingBulkApplyResultV1Schema.safeParse(value),
  });
}
