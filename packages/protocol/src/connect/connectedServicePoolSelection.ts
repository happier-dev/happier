import * as zMini from '../zodRuntimePolicy.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { QualifiedConnectedAccountIdSchema, QualifiedConnectedAccountRefSchema } from './qualifiedConnectedAccountPersistence.js';
import { QualifiedConnectedAccountGroupRefSchema } from './qualifiedConnectedAccountProjectionsV4.js';
import { ConnectedServiceAuthGroupPolicyV2Schema, ConnectedServiceAuthGroupStateV1Schema } from './connectedServiceSchemas.js';
import { RPC_METHODS } from '../rpc/methods.js';
import { TeamCredentialQuotaWindowV4Schema } from '../teams/credentials/quotaWindowV4.js';
import type { ConnectedServiceQuotaMeterV1 } from './connectedServiceSchemas.js';

export const CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD = RPC_METHODS.DAEMON_CONNECTED_SERVICE_POOL_SELECTION_GET;
export const CONNECTED_SERVICE_POOL_SELECTION_BATCH_RPC_METHOD = RPC_METHODS.DAEMON_CONNECTED_SERVICE_POOL_SELECTION_GET_BATCH_V1;

const ProfileIdSchema = asProtocolZod(QualifiedConnectedAccountIdSchema);
const FiniteNumberSchema = lazyZodSchema(() => z.number());
const SelectionReasonSchema = lazyZodSchema(() => z.enum(['selected', 'manual_strategy', 'no_eligible_members']));
export const ConnectedServicePoolSelectionExclusionReasonSchema = lazyZodSchema(() => z.enum([
  'current_active', 'disabled', 'cooldown', 'quota_exhausted', 'capacity_limited',
  'auth_invalid', 'credential_unavailable', 'plan_unavailable', 'validation_blocked', 'policy_wait_until_reset',
  'quota_probe_deferred', 'quota_evidence_unavailable', 'not_meaningfully_better',
]));
const CandidateSchema = lazyZodSchema(() => z.strictObject({
  profileId: ProfileIdSchema,
  priority: FiniteNumberSchema,
  createdAtMs: FiniteNumberSchema,
  enabled: z.boolean(),
  leastLimitedScore: z.nullable(FiniteNumberSchema),
  preferenceDeadlineMs: z.optional(z.nullable(FiniteNumberSchema)),
}));
const CandidateEvidenceSchema = lazyZodSchema(() => z.strictObject({
  profileId: ProfileIdSchema,
  decision: z.enum(['selected', 'eligible', 'excluded']),
  exclusionReason: z.optional(ConnectedServicePoolSelectionExclusionReasonSchema),
  retryAtMs: z.optional(z.nullable(FiniteNumberSchema)),
  quotaEvidence: z.strictObject({
    status: z.enum(['fresh', 'stale_or_missing']),
    remainingPercent: z.optional(z.nullable(FiniteNumberSchema)),
    capturedAtMs: z.optional(FiniteNumberSchema),
    exhausted: z.optional(z.boolean()),
  }),
}));

/** Read evidence only: ordered preference remains independent of a sticky selected member. */
export const ConnectedServicePoolSelectionV1Schema = lazyZodSchema(() => z.strictObject({
  selected: z.nullable(CandidateSchema),
  reason: SelectionReasonSchema,
  excluded: z.array(z.strictObject({
    profileId: ProfileIdSchema, reason: ConnectedServicePoolSelectionExclusionReasonSchema,
    retryAtMs: z.optional(z.nullable(FiniteNumberSchema)),
  })),
  /** Earliest known future retry for a pool whose members are all quota-exhausted. */
  nextQuotaRetry: z.optional(z.strictObject({
    profileId: ProfileIdSchema,
    retryAtMs: FiniteNumberSchema,
  })),
  decisionTrace: z.strictObject({
    activeProfileId: zMini.nullable(ProfileIdSchema),
    reason: SelectionReasonSchema,
    strategy: ConnectedServiceAuthGroupPolicyV2Schema.shape.strategy,
    selectionBasis: z.enum(['manual_strategy', 'no_eligible_members', 'preference', 'primary_restore', 'active_stickiness', 'soft_switch']),
    sticky: z.boolean(),
    orderedEligibleCandidates: z.array(CandidateSchema),
    candidates: z.array(CandidateEvidenceSchema),
  }),
}));

export const ConnectedServicePoolSelectionGetRequestV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: z.string().check(z.trim(), z.minLength(1)),
  group: QualifiedConnectedAccountGroupRefSchema,
  modelId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  providerLimitId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  includeBorrowedQuota: z.optional(z.literal(true)),
  /** Evaluates retained facts only; it neither switches accounts nor predicts a refreshed quota. */
  hypothetical: z.optional(z.strictObject({
    strategy: zMini.optional(ConnectedServiceAuthGroupPolicyV2Schema.shape.strategy),
    atMs: z.optional(z.number().check(z.nonnegative())),
  })),
}));

const BorrowedPoolMemberQuotaSchema = lazyZodSchema(() => z.strictObject({
  profileId: ProfileIdSchema,
  windows: z.array(TeamCredentialQuotaWindowV4Schema),
  freshness: z.optional(z.strictObject({
    capturedAtMs: z.number().check(z.int(), z.positive()),
    staleAfterMs: z.number().check(z.int(), z.positive()),
  })),
}));
export type BorrowedPoolMemberQuota = z.infer<typeof BorrowedPoolMemberQuotaSchema>;

/** A share discloses a fraction and a window, without the provider's absolute cap. */
export function projectBorrowedPoolQuotaMeter(window: BorrowedPoolMemberQuota['windows'][number]): ConnectedServiceQuotaMeterV1 {
  return {
    meterId: window.meterId, label: window.label, remainingPct: window.remainingPct,
    ...(window.providerLimitId ? { providerLimitId: window.providerLimitId } : {}),
    used: null, limit: null, utilizationPct: null, unit: 'unknown', status: 'ok', details: {},
    resetsAt: window.resetsAt,
    ...(window.windowDurationMs === null ? {} : { windowDurationMs: window.windowDurationMs }),
  };
}

const ConnectedServicePoolSelectionUnavailableSchema = lazyZodSchema(() => z.strictObject({ status: z.literal('unavailable'), code: z.enum([
  'connected_account_daemon_owner_unavailable', 'connected_account_daemon_runtime_unavailable',
  'connected_account_daemon_response_invalid', 'unsupported',
]) }));

export const ConnectedServicePoolSelectionGetResponseV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    group: QualifiedConnectedAccountGroupRefSchema,
    observedAtMs: FiniteNumberSchema,
    selection: ConnectedServicePoolSelectionV1Schema,
    borrowedQuota: z.optional(z.array(BorrowedPoolMemberQuotaSchema)),
    hypothetical: z.optional(z.strictObject({
      strategy: ConnectedServiceAuthGroupPolicyV2Schema.shape.strategy,
      atMs: z.number().check(z.nonnegative()),
    })),
    activeAccountRef: z.optional(z.nullable(asProtocolZod(QualifiedConnectedAccountRefSchema))),
    activeSince: ConnectedServiceAuthGroupStateV1Schema._zod.def.innerType.shape.activeSince,
  }),
  ConnectedServicePoolSelectionUnavailableSchema,
]));

/** A roster read on one Machine. Model-specific and hypothetical reads keep their singleton operation. */
export const ConnectedServicePoolSelectionBatchRequestV1Schema = lazyZodSchema(() => {
  const { machineId, group, includeBorrowedQuota } = ConnectedServicePoolSelectionGetRequestV1Schema.shape;
  return z.strictObject({ machineId, groups: z.array(z.strictObject({ group, includeBorrowedQuota })).check(z.minLength(2)) });
});

/** Request index identifies the group even when its owner returns a typed refusal. */
export const ConnectedServicePoolSelectionBatchResultV1Schema = lazyZodSchema(() => z.strictObject({
  index: z.number().check(z.int(), z.nonnegative()),
  result: ConnectedServicePoolSelectionGetResponseV1Schema,
}));

/** The last result settles the operation. Earlier results arrive on its acknowledged continuation. */
export const ConnectedServicePoolSelectionBatchResponseV1Schema = lazyZodSchema(() => z.union([
  ConnectedServicePoolSelectionBatchResultV1Schema,
  ConnectedServicePoolSelectionUnavailableSchema,
]));

export type ConnectedServicePoolSelectionV1 = z.infer<typeof ConnectedServicePoolSelectionV1Schema>;
export type ConnectedServicePoolSelectionGetRequestV1 = z.infer<typeof ConnectedServicePoolSelectionGetRequestV1Schema>;
export type ConnectedServicePoolSelectionGetResponseV1 = z.infer<typeof ConnectedServicePoolSelectionGetResponseV1Schema>;
export type ConnectedServicePoolSelectionBatchRequestV1 = z.infer<typeof ConnectedServicePoolSelectionBatchRequestV1Schema>;
export type ConnectedServicePoolSelectionBatchResultV1 = z.infer<typeof ConnectedServicePoolSelectionBatchResultV1Schema>;
export type ConnectedServicePoolSelectionBatchResponseV1 = z.infer<typeof ConnectedServicePoolSelectionBatchResponseV1Schema>;
