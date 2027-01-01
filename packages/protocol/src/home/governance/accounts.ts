import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { ReviewedTeamArtifactIdsV1Schema } from '../../auth/accountErasureReviewBindingV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { ManagedResourceDispositionV1Schema } from '../../machines/managed/managedDependencyV1.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { PluginContributionIdentityV1Schema } from '../../plugins/contributionIdentity.js';

import { AccountDisplayProfileV1Schema } from '../../account/accountDisplayProfileV1.js';
import { AccountPlanQuotaV1Schema, AccountPlanRenewalTargetV1Schema, BillingPlanChangeSourceV1Schema, PlanIntervalV1Schema } from '../../plans/accountPlanV1.js';
import { TeamRoleV1Schema } from '../../teams/team.js';
import { TeamArtifactCustodyLossV1Schema } from '../../artifacts/artifactOwnerV1.js';
import { HomeAdministrationEventV1Schema, HomeBillingRefundRefusalReasonV1Schema } from './audit.js';
import { AccountStatusV1Schema, HomeRoleV1Schema } from './roles.js';

/** Explicit identity reclaim: reason is audited and notice is disclosed to the target Account. */
export const HomePublicProfileHandleReclaimInputV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
  username: z.string().check(z.minLength(1)),
  reason: z.string().check(z.trim(), z.minLength(1)),
  notice: z.string().check(z.trim(), z.minLength(1)),
}));
export type HomePublicProfileHandleReclaimInputV1 = z.infer<typeof HomePublicProfileHandleReclaimInputV1Schema>;

export const HomePublicProfileHandleReclaimResultV1Schema = lazyZodSchema(() => z.strictObject({
  username: z.null(),
  reclaimed: z.boolean(),
}));
export type HomePublicProfileHandleReclaimResultV1 = z.infer<typeof HomePublicProfileHandleReclaimResultV1Schema>;

export const HomeAccountMutationUnavailableReasonV1Schema = lazyZodSchema(() => z.enum([
  'not_authorized',
  'last_active_owner',
  'target_inactive',
  'target_not_active',
  'target_not_suspended',
  'target_retired',
  'team_owner_transfer_required',
  'unchanged',
]));

export type HomeAccountMutationUnavailableReasonV1 = z.infer<
  typeof HomeAccountMutationUnavailableReasonV1Schema
>;

export const HomeAccountMutationCapabilityV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('available') }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: HomeAccountMutationUnavailableReasonV1Schema,
  }),
]));

export type HomeAccountMutationCapabilityV1 = z.infer<typeof HomeAccountMutationCapabilityV1Schema>;

export const HomeAccountMutationCapabilitiesV1Schema = lazyZodSchema(() => z.strictObject({
  setRole: z.strictObject({
    member: HomeAccountMutationCapabilityV1Schema,
    admin: HomeAccountMutationCapabilityV1Schema,
    owner: HomeAccountMutationCapabilityV1Schema,
  }),
  disable: HomeAccountMutationCapabilityV1Schema,
  reenable: HomeAccountMutationCapabilityV1Schema,
  delete: HomeAccountMutationCapabilityV1Schema,
  /** End every signed-in session of the Account (D-9). Needs an active target; no role changes. */
  signOutEverywhere: HomeAccountMutationCapabilityV1Schema,
}));

export type HomeAccountMutationCapabilitiesV1 = z.infer<
  typeof HomeAccountMutationCapabilitiesV1Schema
>;

/** Privacy-safe authentication facts projected by the authentication owner. */
export const HomeAccountAuthenticationV1Schema = lazyZodSchema(() => z.strictObject({
  signInEmail: z.nullable(z.string().check(z.minLength(1))),
  usableMethodIds: z.array(z.string().check(z.minLength(1))),
}));

export type HomeAccountAuthenticationV1 = z.infer<typeof HomeAccountAuthenticationV1Schema>;

/**
 * One Account row in the Home Administration People list.
 *
 * Authentication facts come from Lane 02's canonical Account-login decision;
 * this governance contract never reconstructs them from credential rows. This
 * row is never reused as the Team picker projection.
 */
export const HomeAccountRowV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
  homeRole: HomeRoleV1Schema,
  status: AccountStatusV1Schema,
  profile: AccountDisplayProfileV1Schema,
  createdAt: z.number().check(z.int(), z.minimum(0)),
  authentication: HomeAccountAuthenticationV1Schema,
  mutationCapabilities: HomeAccountMutationCapabilitiesV1Schema,
}));

export type HomeAccountRowV1 = z.infer<typeof HomeAccountRowV1Schema>;

/**
 * Canonical Home Account directory bounds consumed by Account-derived pickers.
 * A narrower authorized projection may change row eligibility, but must not
 * invent different text/page/cursor resource limits.
 */
export const HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1 = 50;
export const HOME_ACCOUNT_PAGE_LIMIT_MAX_V1 = 100;
export const HOME_ACCOUNT_PAGE_CURSOR_MAX_LENGTH_V1 = 512;
export const HOME_ACCOUNT_SEARCH_QUERY_MAX_LENGTH_V1 = 256;

/** Keyset page over captured role/unnamed/label/id keys; the cursor is opaque to clients. */
export const HomeAccountListInputV1Schema = lazyZodSchema(() => z.strictObject({
  cursor: z.optional(z.nullable(z.string().check(z.minLength(1), z.maxLength(HOME_ACCOUNT_PAGE_CURSOR_MAX_LENGTH_V1)))),
  limit: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(HOME_ACCOUNT_PAGE_LIMIT_MAX_V1))),
}));

export type HomeAccountListInputV1 = z.infer<typeof HomeAccountListInputV1Schema>;

export const HomeAccountListResultV1Schema = lazyZodSchema(() => z.strictObject({
  items: z.array(HomeAccountRowV1Schema),
  nextCursor: z.nullable(z.string().check(z.minLength(1), z.maxLength(HOME_ACCOUNT_PAGE_CURSOR_MAX_LENGTH_V1))),
  /** All Home Accounts, including inactive Accounts, before pagination. */
  total: z.optional(z.number().check(z.int(), z.minimum(0))),
}));

export type HomeAccountListResultV1 = z.infer<typeof HomeAccountListResultV1Schema>;

const homeBillingPeopleSelectionShape = () => ({
  planId: z.optional(z.string().check(z.minLength(1))),
  source: z.optional(z.string().check(z.minLength(1))),
  nearLimit: z.optional(z.boolean()),
});

/** Owner-only Billing People projection over reconciled Account plan columns. */
export const HomeBillingPeopleListInputV1Schema = lazyZodSchema(() => z.strictObject({
  filter: z.strictObject({
    ...homeBillingPeopleSelectionShape(),
    /** One page of the People list, projected in one read: only these people, still under the other filters. */
    accountIds: z.optional(z.array(z.string().check(z.minLength(1))).check(z.minLength(1), z.maxLength(HOME_ACCOUNT_PAGE_LIMIT_MAX_V1))),
  }),
  cursor: z.optional(z.nullable(z.string().check(z.minLength(1), z.maxLength(HOME_ACCOUNT_PAGE_CURSOR_MAX_LENGTH_V1)))),
  limit: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(HOME_ACCOUNT_PAGE_LIMIT_MAX_V1))),
}));
export type HomeBillingPeopleListInputV1 = z.infer<typeof HomeBillingPeopleListInputV1Schema>;

export const HomeBillingPeopleListResultV1Schema = lazyZodSchema(() => z.strictObject({
  items: z.array(z.strictObject({
    accountId: z.string().check(z.minLength(1)),
    homeRole: HomeRoleV1Schema,
    status: AccountStatusV1Schema,
    profile: AccountDisplayProfileV1Schema,
    planId: z.nullable(z.string().check(z.minLength(1))),
    source: z.nullable(z.string()),
    planEndsAt: z.nullable(z.number().check(z.int(), z.minimum(0))),
  })),
  nextCursor: z.nullable(z.string().check(z.minLength(1), z.maxLength(HOME_ACCOUNT_PAGE_CURSOR_MAX_LENGTH_V1))),
}));
export type HomeBillingPeopleListResultV1 = z.infer<typeof HomeBillingPeopleListResultV1Schema>;

const BILLING_EVIDENCE_ISSUES = ['provider_recovery', 'duplicate_subscriptions', 'past_due', 'cancelling', 'vault_lapsed'] as const;
const BILLING_ENTITLEMENT_ISSUES = ['grace', 'near_limit', 'quota_unavailable'] as const;
export const HomeBillingQueueIssueV1Schema = z.enum([...BILLING_EVIDENCE_ISSUES, ...BILLING_ENTITLEMENT_ISSUES]);
export type HomeBillingQueueIssueV1 = z.infer<typeof HomeBillingQueueIssueV1Schema>;
export type HomeBillingEntitlementIssueV1 = (typeof BILLING_ENTITLEMENT_ISSUES)[number];
export type HomeBillingEvidenceIssueV1 = (typeof BILLING_EVIDENCE_ISSUES)[number];
export function isHomeBillingEvidenceIssue(issue: HomeBillingQueueIssueV1): issue is HomeBillingEvidenceIssueV1 {
  return BILLING_EVIDENCE_ISSUES.some(candidate => candidate === issue);
}

/** These Queue issues may be resolved by refreshing the Account's provider facts. */
export function homeBillingIssueResyncs(issue: HomeBillingQueueIssueV1): boolean {
  return issue === 'provider_recovery' || issue === 'duplicate_subscriptions' || issue === 'past_due' || issue === 'cancelling';
}

export const HomeBillingQueueListInputV1Schema = lazyZodSchema(() => z.strictObject({
  cursor: z.optional(z.nullable(z.string().check(z.minLength(1), z.maxLength(HOME_ACCOUNT_PAGE_CURSOR_MAX_LENGTH_V1)))),
  limit: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(HOME_ACCOUNT_PAGE_LIMIT_MAX_V1))),
  issuesOnly: z.optional(z.boolean()),
  issue: z.optional(HomeBillingQueueIssueV1Schema),
  includeCounts: z.optional(z.boolean()),
}));
const homeBillingQueueCount = () => z.int().check(z.minimum(0));
const HomeBillingQueueCountsV1Schema = lazyZodSchema(() => z.strictObject({
  all: homeBillingQueueCount(),
  byIssue: z.record(HomeBillingQueueIssueV1Schema, homeBillingQueueCount()),
  resyncable: homeBillingQueueCount(),
}));
export type HomeBillingQueueCountsV1 = z.infer<typeof HomeBillingQueueCountsV1Schema>;
const HomeBillingQueueProviderHealthV1Schema = lazyZodSchema(() => z.strictObject({
  lastVerifiedAt: z.string(), statuses: z.nullable(z.array(z.string())),
  livePlanSubscriptionCount: z.nullable(z.number().check(z.int(), z.minimum(0))),
  pastDue: z.nullable(z.boolean()), cancelling: z.nullable(z.boolean()),
  cancelAt: z.nullable(z.string()),
}));
export const HomeBillingQueueListResultV1Schema = lazyZodSchema(() => z.strictObject({
  items: z.array(z.strictObject({
    accountId: z.string().check(z.minLength(1)),
    homeRole: HomeRoleV1Schema,
    status: AccountStatusV1Schema,
    profile: AccountDisplayProfileV1Schema,
    planId: z.nullable(z.string()), source: z.nullable(z.string()),
    provider: z.strictObject({
      state: z.enum(['verified', 'unobserved', 'recovery_needed']),
      polar: z.nullable(HomeBillingQueueProviderHealthV1Schema),
      revenueCat: z.nullable(HomeBillingQueueProviderHealthV1Schema),
    }),
    vault: z.strictObject({ state: z.enum(['none', 'lapsed', 'unknown']), lapsedAt: z.nullable(z.string()) }),
    graceEndsAt: z.nullable(z.number().check(z.int(), z.minimum(0))),
    issueReasons: z.array(HomeBillingQueueIssueV1Schema),
  })),
  nextCursor: z.nullable(z.string().check(z.minLength(1), z.maxLength(HOME_ACCOUNT_PAGE_CURSOR_MAX_LENGTH_V1))),
  counts: z.optional(HomeBillingQueueCountsV1Schema),
}));

export const HomeBillingPersonGetInputV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
}));
export const HomeBillingPersonGetResultV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
  effective: z.strictObject({
    planId: z.nullable(z.string()), source: z.nullable(z.string()),
    endsAt: z.nullable(z.number().check(z.int(), z.minimum(0))),
  }),
  manualGrant: z.optional(z.nullable(z.strictObject({
    grantId: z.optional(z.string().check(z.minLength(1))),
    planId: z.string(),
    endsAt: z.nullable(z.number().check(z.int(), z.minimum(0))),
  }))),
  providerPlanAfterGrantEnds: z.optional(z.string()),
  /** Verified continuation after removing Polar. Null means no remaining paid plan. */
  polarCancellationPlans: z.optional(z.strictObject({
    now: z.nullable(z.string()),
    periodEnd: z.optional(z.nullable(z.string())),
  })),
  /** The Polar subscription behind the plan shown here. Canceling it names this id. */
  polarSubscriptionId: z.optional(z.string()),
  polarRefundRetrySubscriptionId: z.optional(z.string()),
  providerFactsVerified: z.boolean(),
  providerPlans: z.array(z.strictObject({
    planId: z.string(), source: z.string(),
    interval: z.optional(PlanIntervalV1Schema),
    nextInterval: z.optional(PlanIntervalV1Schema),
    nextPlan: z.optional(AccountPlanRenewalTargetV1Schema),
    endsAt: z.nullable(z.number().check(z.int(), z.minimum(0))),
    renews: z.boolean(),
  })),
  quota: z.nullable(AccountPlanQuotaV1Schema),
}));

/** A Home grant supplies endsAt; a confirmed paid change supplies effectiveAt and the payer shown. */
export const HomeBillingPlanSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
  planId: z.string().check(z.minLength(1)),
  effectiveAt: z.optional(z.enum(['now', 'renewal'])),
  reviewedSource: z.optional(BillingPlanChangeSourceV1Schema),
  reason: z.optional(z.string().check(z.trim(), z.minLength(1))),
  endsAt: z.optional(z.nullable(z.number().check(z.int(), z.minimum(0)))),
}));
export const HomeBillingPlanSetResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('grant'), grantId: z.string().check(z.minLength(1)), providerRecoveryNeeded: z.boolean() }),
  z.strictObject({ kind: z.literal('polar'), subscriptionId: z.string().check(z.minLength(1)), providerRecoveryNeeded: z.boolean() }),
]));
export type HomeBillingPlanSetResultV1 = z.infer<typeof HomeBillingPlanSetResultV1Schema>;
export type HomeBillingPlanSetInputV1 = z.infer<typeof HomeBillingPlanSetInputV1Schema>;
export type HomeBillingPersonGetResultV1 = z.infer<typeof HomeBillingPersonGetResultV1Schema>;
export type HomeBillingQueueListResultV1 = z.infer<typeof HomeBillingQueueListResultV1Schema>;
export type HomeBillingQueueListInputV1 = z.infer<typeof HomeBillingQueueListInputV1Schema>;

export const HomeBillingPlanCancelInputV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
  target: z.optional(z.enum(['grant', 'polar'])),
  /** The reviewed Home grant to end, when its ID was available on the read. */
  grantId: z.optional(z.string().check(z.minLength(1))),
  /** Required to cancel a Polar subscription. Another one is never canceled in its place. */
  subscriptionId: z.optional(z.string().check(z.minLength(1))),
  reason: z.optional(z.string().check(z.trim(), z.minLength(1))),
  timing: z.optional(z.enum(['now', 'period_end'])),
  refundLastOrder: z.optional(z.boolean()),
  retryRefundForSubscriptionId: z.optional(z.string().check(z.minLength(1))),
}));
export const HomeBillingPlanCancelResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('grant'), revoked: z.number().check(z.int(), z.minimum(0)), providerRecoveryNeeded: z.boolean() }),
  z.strictObject({ kind: z.literal('polar'), subscriptionId: z.string().check(z.minLength(1)), providerRecoveryNeeded: z.boolean(),
    refund: z.discriminatedUnion('status', [
      z.strictObject({ status: z.literal('not_requested') }),
      z.strictObject({ status: z.literal('submitted'), orderId: z.string(), refundId: z.string(),
        amountCents: z.number().check(z.int(), z.positive()), currency: z.optional(z.string().check(z.regex(/^[a-z]{3}$/))),
        providerStatus: z.enum(['pending', 'succeeded']) }),
      z.strictObject({ status: z.literal('refused'), reason: HomeBillingRefundRefusalReasonV1Schema,
        providerStatus: z.optional(z.number().check(z.int(), z.minimum(400), z.maximum(499))) }),
      z.strictObject({ status: z.literal('outcome_unknown'), orderId: z.string() }),
    ]),
  }),
]));
export type HomeBillingPlanCancelResultV1 = z.infer<typeof HomeBillingPlanCancelResultV1Schema>;
export type HomeBillingPlanCancelInputV1 = z.infer<typeof HomeBillingPlanCancelInputV1Schema>;

export const HomeBillingCreditsAdjustInputV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
  meter: z.enum(['voice_seconds', 'sandbox_credits']),
  amount: z.number().check(z.int(), z.refine((value) => value !== 0)),
  key: z.string().check(z.minLength(1)),
  reason: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export const HomeBillingCreditsAdjustResultV1Schema = lazyZodSchema(() => z.strictObject({
  balance: z.number().check(z.int()),
}));

export const HomeBillingResyncInputV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
}));
export const HomeBillingResyncResultV1Schema = lazyZodSchema(() => z.strictObject({
  changed: z.boolean(),
}));
export const HomeBillingQueueResyncResultV1Schema = lazyZodSchema(() => z.strictObject({
  attempted: homeBillingQueueCount(),
  changed: homeBillingQueueCount(),
  failed: homeBillingQueueCount(),
  recoveryNeeded: homeBillingQueueCount(),
}));
export type HomeBillingQueueResyncResultV1 = z.infer<typeof HomeBillingQueueResyncResultV1Schema>;
export const HomeBillingResyncActionInputV1Schema = lazyZodSchema(() => z.union([
  HomeBillingResyncInputV1Schema,
  z.strictObject({ queue: z.literal(true) }),
]));
export const HomeBillingResyncActionResultV1Schema = lazyZodSchema(() => z.union([
  HomeBillingResyncResultV1Schema,
  HomeBillingQueueResyncResultV1Schema,
]));

export const HomeBillingResetGrantInputV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
  meter: z.string().check(z.minLength(1)),
  amount: z.number().check(z.int(), z.positive()),
  key: z.optional(z.string().check(z.minLength(1))),
  reason: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export const HomeBillingResetGrantResultV1Schema = lazyZodSchema(() => z.strictObject({
  grantId: z.string().check(z.minLength(1)),
  expiresAt: z.number().check(z.int(), z.minimum(0)),
}));

export const HomeBillingResetTokenIssueInputV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
  meter: z.string().check(z.minLength(1)),
  amount: z.number().check(z.int(), z.positive()),
  key: z.optional(z.string().check(z.minLength(1))),
  reason: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export const HomeBillingResetTokenIssueResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    token: z.string().check(z.minLength(1)),
    grantId: z.string().check(z.minLength(1)),
    claimExpiresAt: z.number().check(z.int(), z.minimum(0)),
  }),
  z.strictObject({
    grantId: z.string().check(z.minLength(1)),
    status: z.literal('redeemed'),
    redeemedAt: z.number().check(z.int(), z.minimum(0)),
  }),
]));

export const HomeBillingBulkInputV1Schema = lazyZodSchema(() => z.strictObject({
  filter: z.strictObject(homeBillingPeopleSelectionShape()),
  grant: z.strictObject({
    meter: z.string().check(z.minLength(1)),
    amount: z.number().check(z.int(), z.positive()),
  }),
  note: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export const HomeBillingBulkApplyInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...HomeBillingBulkInputV1Schema.shape,
  /** Caller-generated identity survives a dropped response and resumes the same batch. */
  batchId: z.string().check(z.minLength(1)),
}));
export const HomeBillingBulkPreviewResultV1Schema = lazyZodSchema(() => z.strictObject({
  matchCount: z.number().check(z.int(), z.minimum(0)),
  unfinished: z.optional(z.strictObject({
    batchId: HomeBillingBulkApplyInputV1Schema.shape.batchId,
    amount: HomeBillingBulkInputV1Schema.shape.grant.shape.amount,
    note: HomeBillingBulkInputV1Schema.shape.note,
  })),
}));
export const HomeBillingBulkApplyResultV1Schema = lazyZodSchema(() => z.strictObject({
  batchId: z.string().check(z.minLength(1)),
  affectedCount: z.number().check(z.int(), z.minimum(0)),
}));

/**
 * Search is authorized against one exact scope. Team scope is authorized by
 * current management authority on that exact active Team, so managing one Team
 * can never enumerate another Team or the Home People projection.
 */
export const HomeAccountSearchScopeV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('home') }),
  z.strictObject({ kind: z.literal('team'), teamId: z.string().check(z.minLength(1)) }),
]));
export type HomeBillingBulkApplyResultV1 = z.infer<typeof HomeBillingBulkApplyResultV1Schema>;
export type HomeBillingBulkPreviewResultV1 = z.infer<typeof HomeBillingBulkPreviewResultV1Schema>;
export type HomeBillingBulkApplyInputV1 = z.infer<typeof HomeBillingBulkApplyInputV1Schema>;
export type HomeBillingBulkInputV1 = z.infer<typeof HomeBillingBulkInputV1Schema>;
export type HomeBillingResetTokenIssueResultV1 = z.infer<typeof HomeBillingResetTokenIssueResultV1Schema>;
export type HomeBillingResetTokenIssueInputV1 = z.infer<typeof HomeBillingResetTokenIssueInputV1Schema>;
export type HomeBillingResetGrantResultV1 = z.infer<typeof HomeBillingResetGrantResultV1Schema>;
export type HomeBillingResetGrantInputV1 = z.infer<typeof HomeBillingResetGrantInputV1Schema>;
export type HomeBillingResyncResultV1 = z.infer<typeof HomeBillingResyncResultV1Schema>;
export type HomeBillingCreditsAdjustResultV1 = z.infer<typeof HomeBillingCreditsAdjustResultV1Schema>;
export type HomeBillingCreditsAdjustInputV1 = z.infer<typeof HomeBillingCreditsAdjustInputV1Schema>;

export type HomeAccountSearchScopeV1 = z.infer<typeof HomeAccountSearchScopeV1Schema>;

export const HomeAccountSearchInputV1Schema = lazyZodSchema(() => z.strictObject({
  query: z.string().check(z.minLength(1), z.maxLength(HOME_ACCOUNT_SEARCH_QUERY_MAX_LENGTH_V1)),
  scope: HomeAccountSearchScopeV1Schema,
}));

export type HomeAccountSearchInputV1 = z.infer<typeof HomeAccountSearchInputV1Schema>;

/**
 * The minimal picker row. It carries no Home role, lifecycle status,
 * relationship, provider identity, directory link, or authentication metadata,
 * so a Team manager can resolve a person without reading Home administration.
 */
export const HomeAccountPickerRowV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
  profile: AccountDisplayProfileV1Schema,
  eligible: z.boolean(),
}));

export type HomeAccountPickerRowV1 = z.infer<typeof HomeAccountPickerRowV1Schema>;

export const HomeAccountSearchResultV1Schema = lazyZodSchema(() => z.strictObject({
  accounts: z.array(HomeAccountPickerRowV1Schema),
}));

export type HomeAccountSearchResultV1 = z.infer<typeof HomeAccountSearchResultV1Schema>;

export const HomeAccountRoleSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
  homeRole: HomeRoleV1Schema,
}));

export type HomeAccountRoleSetInputV1 = z.infer<typeof HomeAccountRoleSetInputV1Schema>;

/** Disable, Re-enable, and Delete all address one explicit Account. */
export const HomeAccountTargetInputV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
}));

export type HomeAccountTargetInputV1 = z.infer<typeof HomeAccountTargetInputV1Schema>;
export const HomeAccountGetInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...HomeAccountTargetInputV1Schema.shape,
  includeDisableImpact: z.optional(z.literal(true)),
}));
export type HomeAccountGetInputV1 = z.infer<typeof HomeAccountGetInputV1Schema>;

export const HomeAccountDeleteInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(HomeAccountTargetInputV1Schema, {
  managedResourceDispositions: z.optional(z.array(ManagedResourceDispositionV1Schema)),
  reviewedTeamArtifactIds: z.optional(ReviewedTeamArtifactIdsV1Schema),
})));
export type HomeAccountDeleteInputV1 = z.infer<typeof HomeAccountDeleteInputV1Schema>;

export const AccountErasureExternalStepV1Schema = lazyZodSchema(() => z.enum([
  'billing', 'backup_vault', 'hosted_analytics', 'cloud_machines', 'deployment_access',
]));
export type AccountErasureExternalStepV1 = z.infer<typeof AccountErasureExternalStepV1Schema>;

export const AccountErasureUnconfirmedMachineV1Schema = lazyZodSchema(() => z.strictObject({
  managedId: z.string().check(z.minLength(1)),
  name: z.optional(z.string().check(z.minLength(1))),
  provider: z.optional(asProtocolZod(PluginContributionIdentityV1Schema)),
  providerName: z.optional(z.string().check(z.minLength(1))),
}));
export type AccountErasureUnconfirmedMachineV1 = z.infer<typeof AccountErasureUnconfirmedMachineV1Schema>;

export const AccountErasureDeletedV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.literal('deleted'),
  unconfirmedExternalSteps: z.array(AccountErasureExternalStepV1Schema),
  unconfirmedMachines: z.optional(z.array(AccountErasureUnconfirmedMachineV1Schema)),
  /** Deployed apps Happier could not confirm as removed; nothing retries them. */
  deploymentsMayRemain: z.optional(z.literal(true)),
}));

export const AccountErasureDisabledPendingV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.literal('disabled_pending_completion'),
  unconfirmedMachines: z.optional(z.array(AccountErasureUnconfirmedMachineV1Schema)),
  /** Deployed apps Happier could not confirm as removed; nothing retries them. */
  deploymentsMayRemain: z.optional(z.literal(true)),
}));

/** Both self-erasure and Home administration distinguish retirement from physical deletion. */
export const HomeAccountDeleteResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  AccountErasureDeletedV1Schema,
  AccountErasureDisabledPendingV1Schema,
]));
export const HomeAccountDeleteResultV1AnswerSchema: typeof HomeAccountDeleteResultV1Schema =
  createAnswerReadSchema(HomeAccountDeleteResultV1Schema);

export type HomeAccountDeleteResultV1 = z.infer<typeof HomeAccountDeleteResultV1Schema>;

/** One Team the Account belongs to, as Home administration may see it: name and role only. */
export const HomeAccountTeamMembershipV1Schema = lazyZodSchema(() => z.strictObject({
  teamId: z.string().check(z.minLength(1)),
  name: z.string(),
  role: TeamRoleV1Schema,
  /** A suspended membership is still listed, flagged. */
  status: z.enum(['active', 'suspended']),
  archived: z.boolean(),
}));

export type HomeAccountTeamMembershipV1 = z.infer<typeof HomeAccountTeamMembershipV1Schema>;

export const HOME_ACCOUNT_DETAIL_RECENT_EVENTS_LIMIT_V1 = 10;

/**
 * One person as Home administration sees them (plan `2026-09-26-home-owner-console` §3.12).
 *
 * The row half is exactly the People row. Everything added is a fact an owner already has: linked
 * provider ids (never the provider's user id), Team names and roles, and counts — never token
 * labels or prefixes, Group membership or Session facts. There is no per-device session model, so
 * no device list (D-8).
 */
export const HomeAccountDetailV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(HomeAccountRowV1Schema, {
  /** Absent on Homes predating the operator presentation; absence grants no management authority. */
  publicProfile: z.optional(z.strictObject({
    managementCapability: HomeAccountMutationCapabilityV1Schema,
    restricted: z.boolean(),
  })),
  authentication: (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(HomeAccountAuthenticationV1Schema, {
    linkedProviderIds: z.array(z.string().check(z.minLength(1))),
  })),
  teams: z.array(HomeAccountTeamMembershipV1Schema),
  /** Returned for an explicit suspension preview when the viewer may suspend this Account. */
  teamArtifactCustodyLoss: z.optional(z.array(TeamArtifactCustodyLossV1Schema)),
  machines: z.strictObject({ count: z.number().check(z.int(), z.minimum(0)) }),
  apiTokens: z.strictObject({
    count: z.number().check(z.int(), z.minimum(0)),
    /** Milliseconds since the epoch; null when no token was ever used. */
    lastUsedAt: z.nullable(z.number().check(z.int(), z.minimum(0))),
  }),
  /** Newest first, at most `HOME_ACCOUNT_DETAIL_RECENT_EVENTS_LIMIT_V1`. */
  recentEvents: z.array(HomeAdministrationEventV1Schema),
})));
export const HomeAccountDetailV1AnswerSchema: typeof HomeAccountDetailV1Schema =
  createAnswerReadSchema(HomeAccountDetailV1Schema);

export type HomeAccountDetailV1 = z.infer<typeof HomeAccountDetailV1Schema>;
