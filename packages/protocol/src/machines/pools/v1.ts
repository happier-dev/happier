import { createAnswerReadSchema, exactAnswerPart } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import type { TeamErrorCodeV1 } from '../../teams/errors.js';
import { z } from '../../zodRuntimePolicy.js';
import { MachinePoolIdV1Schema } from './idV1.js';
import {
  MachinePoolCountV1Schema,
  MachinePoolPercentageV1Schema, MachinePoolStartOriginV1Schema, MachinePoolWorkerStartV1Schema,
} from './capacityV1.js';
import { hasMachinePoolCapacityWaitReasonV1, machinePoolCapacityWaitFieldsV1, MachinePoolCapacityWaitV1Schema } from './capacityWaitV1.js';
import { ResourceTeamShareScopeV1Schema } from '../../teams/resourceGrantAccessV1.js';
import { WorkspaceExecutionConfigAddressV1Schema } from '../../workspaces/projectWorkerPreferencesV1.js';
import { ProjectMemoryDemandV1Schema } from '../../workspaces/projectSetup/projectMemoryDemandV1.js';
import { ManagedControllerV1Schema, ManagedControllerAccessV1Schema, ReusableRetentionV1Schema } from '../managed/managedMachineV1.js';
import { ManagedRefusalCodeV1Schema } from '../managed/providerFactsV1.js';
import { AccountEncryptionModeSchema } from '../../features/payload/capabilities/encryptionCapabilities.js';
import { ScmHostingRepositoryIdentityV1Schema } from '../../scm/hostingRepositoryIdentity.js';
import {
  PrivateLabelReadV1Schema,
  PrivateLabelStoredV1Schema,
  type PrivateLabelStoredV1,
} from '../../crypto/privateLabelSchemaV1.js';

export { MachinePoolIdV1Schema, type MachinePoolIdV1 } from './idV1.js';
export { MachinePoolCapacityWaitCodeV1Schema, MachinePoolCapacityWaitV1Schema, type MachinePoolCapacityWaitV1, type MachinePoolCapacityBlockerV1 } from './capacityWaitV1.js';
export {
  MACHINE_POOL_PRESSURE_CHANGE_EVENT_V1, MACHINE_POOL_PRESSURE_WATCH_EVENT_V1,
  MachinePoolPressureChangeV1Schema, MachinePoolPressureReplyV1Schema,
  MachinePoolPressureWatchV1Schema, MachinePoolWorkerStartV1Schema, machinePoolPressurePolicyKeyV1,
  type MachinePoolPressureChangeV1,
  type MachinePoolPressureReplyV1, type MachinePoolPressureWatchV1, type MachinePoolStartOriginV1, type MachinePoolWorkerStartV1,
} from './capacityV1.js';

/** Closed purpose model: automation and Boards remain own-Machine destinations. */
export const MachineDestinationPurposeV1Schema = lazyZodSchema(() => z.enum([
  'session', 'finite', 'service-start', 'workflow', 'trigger', 'background', 'boards',
]));
export type MachineDestinationPurposeV1 = z.infer<typeof MachineDestinationPurposeV1Schema>;

export const MachinePoolPlacementPurposeV1Schema = lazyZodSchema(() => z.enum(['session', 'finite', 'service-start']));
export type MachinePoolPlacementPurposeV1 = z.infer<typeof MachinePoolPlacementPurposeV1Schema>;

/**
 * Machine Pool wire model.
 *
 * A pool is a reusable named set of its custodian's persistent Machines on one Home. It confers
 * no Session, Machine or credential authority: sharing exposes metadata to its Team. Membership
 * is a saved preference that later exact dispatch revalidates at its own canonical owners.
 * Creation derives custody from the authenticated Account, never a caller-supplied owner field.
 * No candidate list, request key, score or selection result is part of the persisted definition.
 */

/** Sharing permits preset discovery; it never grants access to a controller Machine. */
export const MachinePoolAudienceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('private') }),
  z.strictObject({ kind: z.literal('team'), teamId: z.string().check(z.minLength(1)) }),
]));
export type MachinePoolAudienceV1 = z.infer<typeof MachinePoolAudienceV1Schema>;

/** The pool owner projects these permissions once; consumers do not infer them from audience. */
export const MachinePoolAccessV1Schema = lazyZodSchema(() => z.strictObject({
  canManage: z.boolean(),
  canResolve: z.boolean(),
  canViewMembers: z.boolean(),
}));
export type MachinePoolAccessV1 = z.infer<typeof MachinePoolAccessV1Schema>;

/** Informational provenance retained after a pool has resolved to an exact Machine. */
import { MachinePoolSelectionOriginV1Schema } from './selectionOriginV1.js';
export { MachinePoolSelectionOriginV1Schema, type MachinePoolSelectionOriginV1 } from './selectionOriginV1.js';

/** Client-side plaintext validation before a private Pool label is sealed. */
export const MachinePoolNameV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));

/** Client-side plaintext validation before an optional private Pool label is sealed. */
export const MachinePoolDescriptionV1Schema = lazyZodSchema(() => z.string().check(z.trim()));

/** Opaque label storage supplied to the server; no Pool label plaintext crosses this boundary. */
export const MachinePoolPrivateLabelStoredV1Schema = PrivateLabelStoredV1Schema;
export type MachinePoolPrivateLabelStoredV1 = PrivateLabelStoredV1;

/**
 * A recipient-only private-label projection. Invalid historical/foreign rows deliberately carry
 * no content arm, so structural Pool routing remains available without reinterpreting old text.
 */
export const MachinePoolPrivateLabelProjectionV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('available'), label: PrivateLabelReadV1Schema }),
  z.strictObject({ kind: z.literal('unavailable') }),
]));
export type MachinePoolPrivateLabelProjectionV1 = z.infer<typeof MachinePoolPrivateLabelProjectionV1Schema>;

/**
 * A nonnegative ordinal compared by numeric order. The editor serializes contiguous ordinals; the
 * server accepts valid sparse ones. Equal-tier membership is unordered.
 */
export const MachinePoolPriorityTierV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(2_147_483_647)));

/** How computers in one tier share Sessions once repository locality has been considered. */
export const MachinePoolRoutingV1Schema = lazyZodSchema(() => z.enum(['least_busy', 'fill_first']));
export type MachinePoolRoutingV1 = z.infer<typeof MachinePoolRoutingV1Schema>;

const MachinePoolLoadLimitsV1Schema = lazyZodSchema(() => z.strictObject({
  maximumCpuBusyPercent: z.optional(z.nullable(MachinePoolPercentageV1Schema)),
  minimumFreeMemoryPercent: z.optional(z.nullable(MachinePoolPercentageV1Schema)),
}));

export const MachinePoolMachineMemberInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: z.string().check(z.minLength(1)),
  priorityTier: MachinePoolPriorityTierV1Schema,
  enabled: z.boolean(),
}));
export type MachinePoolMachineMemberInputV1 = z.infer<typeof MachinePoolMachineMemberInputV1Schema>;

/** A saved computer setup (Machine preset) the Pool may start computers from. */
export const MachinePoolPresetMemberInputV1Schema = lazyZodSchema(() => z.strictObject({
  presetId: z.string().check(z.minLength(1)),
  priorityTier: MachinePoolPriorityTierV1Schema,
  enabled: z.boolean(),
  /** Sessions one started computer takes before the Pool uses another. */
  sessionsPerMachine: MachinePoolCountV1Schema,
  /** Computers this Pool may have started from the setup at the same time. The setup's own limit still applies. */
  maximumMachines: MachinePoolCountV1Schema,
  /** Computers the Home leaves on, even when they are quiet. Absent means none. */
  keepReadyMachines: z.optional(MachinePoolCountV1Schema),
}));
export type MachinePoolPresetMemberInputV1 = z.infer<typeof MachinePoolPresetMemberInputV1Schema>;

/** One saved member: an own Machine or a saved setup. A duplicate is invalid, never silently deduplicated. */
export const MachinePoolMemberInputV1Schema = lazyZodSchema(() => z.union([
  MachinePoolMachineMemberInputV1Schema, MachinePoolPresetMemberInputV1Schema,
]));
export type MachinePoolMemberInputV1 = z.infer<typeof MachinePoolMemberInputV1Schema>;

/** The identifying field is the discriminator; every member reader narrows through this. */
export function isMachinePoolPresetMemberV1<T extends object>(member: T): member is Extract<T, { presetId: string }> {
  return 'presetId' in member;
}

const MachinePoolMembersInputV1Schema = lazyZodSchema(() => z.array(MachinePoolMemberInputV1Schema).check(z.superRefine((members, context) => {
  const seen = new Set<string>();
  members.forEach((member, index) => {
    const preset = isMachinePoolPresetMemberV1(member);
    const key = preset ? `preset:${member.presetId}` : `machine:${member.machineId}`;
    if (seen.has(key)) {
      context.addIssue({
        code: "custom",
        path: [index, preset ? 'presetId' : 'machineId'],
        message: preset ? 'A Machine preset can appear only once in a pool.' : 'A Machine can appear only once in a pool.',
      });
      return;
    }
    seen.add(key);
    if (preset && (member.keepReadyMachines ?? 0) > member.maximumMachines) {
      context.addIssue({
        code: 'custom',
        path: [index, 'keepReadyMachines'],
        message: 'A pool cannot keep more machines ready than it may start.',
      });
    }
  });
})));

/**
 * Observed current state of one member, as actually determined. `unknown` is used when the socket
 * inventory could not be observed; it is never reported as `offline`, which would falsely assert
 * that the Machine is disconnected.
 */
export const MachinePoolMemberStateV1Schema = lazyZodSchema(() => z.enum([
  'connected',
  'offline',
  'revoked',
  'replaced',
  'temporary',
  'unknown',
]));
export type MachinePoolMemberStateV1 = z.infer<typeof MachinePoolMemberStateV1Schema>;

/** A member projection: saved definition plus its safe current state. No Machine metadata leaks. */
export const MachinePoolMachineMemberV1Schema = lazyZodSchema(() => z.strictObject({
  ...MachinePoolMachineMemberInputV1Schema.shape,
  state: MachinePoolMemberStateV1Schema,
}));
export type MachinePoolMachineMemberV1 = z.infer<typeof MachinePoolMachineMemberV1Schema>;

/** A saved setup with the computers this Pool currently has from it. */
export const MachinePoolPresetMemberV1Schema = lazyZodSchema(() => z.strictObject({
  ...MachinePoolPresetMemberInputV1Schema.shape,
  machines: z.array(z.strictObject({
    machineId: z.string().check(z.minLength(1)),
    state: MachinePoolMemberStateV1Schema,
  })),
}));
export type MachinePoolPresetMemberV1 = z.infer<typeof MachinePoolPresetMemberV1Schema>;

export const MachinePoolMemberV1Schema = lazyZodSchema(() => z.union([
  MachinePoolMachineMemberV1Schema, MachinePoolPresetMemberV1Schema,
]));
export type MachinePoolMemberV1 = z.infer<typeof MachinePoolMemberV1Schema>;

/** The locally opened definition a client renders after its recipient projection is decrypted. */
export const MachinePoolSummaryV1Schema = lazyZodSchema(() => z.strictObject({
  id: MachinePoolIdV1Schema,
  name: MachinePoolNameV1Schema,
  description: z.nullable(z.string()),
  revision: z.number().check(z.int(), z.nonnegative()),
  createdAt: z.number().check(z.int(), z.nonnegative()),
  updatedAt: z.number().check(z.int(), z.nonnegative()),
  audience: z.optional(MachinePoolAudienceV1Schema),
  /** Omitted: least busy. */
  routing: z.optional(MachinePoolRoutingV1Schema),
  ...MachinePoolLoadLimitsV1Schema.shape,
  members: z.array(MachinePoolMemberV1Schema),
}));
export type MachinePoolSummaryV1 = z.infer<typeof MachinePoolSummaryV1Schema>;

/** The server wire definition: labels stay recipient-scoped until the client opens them. */
export const MachinePoolPrivateSummaryV1Schema = lazyZodSchema(() => z.strictObject({
  id: MachinePoolIdV1Schema,
  name: MachinePoolPrivateLabelProjectionV1Schema,
  description: z.nullable(MachinePoolPrivateLabelProjectionV1Schema),
  revision: z.number().check(z.int(), z.nonnegative()),
  createdAt: z.number().check(z.int(), z.nonnegative()),
  updatedAt: z.number().check(z.int(), z.nonnegative()),
  audience: z.optional(MachinePoolAudienceV1Schema),
  /** Omitted: least busy. */
  routing: z.optional(MachinePoolRoutingV1Schema),
  ...MachinePoolLoadLimitsV1Schema.shape,
  members: z.array(MachinePoolMemberV1Schema),
}));
export type MachinePoolPrivateSummaryV1 = z.infer<typeof MachinePoolPrivateSummaryV1Schema>;

/**
 * Reachability is an observation, not stored state. `connectedCount` counts enabled, current,
 * generically eligible own Machines and started computers with an exact live socket; it never promises Agent, provider, path
 * or broker readiness, and no `full`, `busy` or `draining` count is synthesized.
 */
export const MachinePoolAvailabilityV1Schema = lazyZodSchema(() => z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('known'),
    connectedCount: z.number().check(z.int(), z.nonnegative()),
    enabledCount: z.number().check(z.int(), z.nonnegative()),
  }),
  z.strictObject({ state: z.literal('unknown') }),
]));
export type MachinePoolAvailabilityV1 = z.infer<typeof MachinePoolAvailabilityV1Schema>;

/** What a client renders after opening Pool labels: one definition and its observed availability. */
export const MachinePoolViewV1Schema = lazyZodSchema(() => z.strictObject({
  sharedWithTeamScope: z.optional(ResourceTeamShareScopeV1Schema),
  pool: MachinePoolSummaryV1Schema,
  availability: MachinePoolAvailabilityV1Schema,
  access: z.optional(MachinePoolAccessV1Schema),
}));
export type MachinePoolViewV1 = z.infer<typeof MachinePoolViewV1Schema>;

/** The opaque server response, deliberately distinct from the client-rendered Pool view. */
export const MachinePoolPrivateViewV1Schema = lazyZodSchema(() => z.strictObject({
  sharedWithTeamScope: z.optional(ResourceTeamShareScopeV1Schema),
  pool: MachinePoolPrivateSummaryV1Schema,
  availability: MachinePoolAvailabilityV1Schema,
  access: z.optional(MachinePoolAccessV1Schema),
}));
export type MachinePoolPrivateViewV1 = z.infer<typeof MachinePoolPrivateViewV1Schema>;

/**
 * The placement executor needs only persistent membership and current reachability. Derive this
 * from the private wire owner and strip labels so routing never reads, retains, or validates them.
 */
export const MachinePoolRoutingViewV1Schema = lazyZodSchema(() => z.object({
  pool: z.object(z.pick(MachinePoolPrivateSummaryV1Schema, { id: true, routing: true, members: true }).shape),
  availability: MachinePoolAvailabilityV1Schema,
}));
export type MachinePoolRoutingViewV1 = z.infer<typeof MachinePoolRoutingViewV1Schema>;

/**
 * A resolved Pool carries only the Preset facts needed to bind its structural controller route.
 * Preset content, provisioner selection, setup, and reviewed configuration remain in the
 * admission/context carrier and never pass through this server-readable Pool projection.
 */
export const MachinePoolManagedPresetProjectionV1Schema = lazyZodSchema(() => z.strictObject({
  preset: z.strictObject({
    id: z.string().check(z.trim(), z.minLength(1)),
    revision: z.number().check(z.int(), z.nonnegative()),
    contentEncryptionMode: AccountEncryptionModeSchema,
  }),
  controller: ManagedControllerV1Schema,
  controllerAccess: ManagedControllerAccessV1Schema,
  retention: z.optional(ReusableRetentionV1Schema),
  wakeOnAcceptedMessage: z.optional(z.boolean()),
}));
export type MachinePoolManagedPresetProjectionV1 = z.infer<typeof MachinePoolManagedPresetProjectionV1Schema>;

/**
 * The Home-local selection result. `machineId` alone is returned; the caller binds its own captured
 * `serverId`, because a server cannot manufacture the client's configured Home identity.
 */
export const MachinePoolResolveResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('resolved'),
    poolId: MachinePoolIdV1Schema,
    machineId: z.string().check(z.minLength(1)),
    priorityTier: MachinePoolPriorityTierV1Schema,
    managedPreset: z.optional(exactAnswerPart(MachinePoolManagedPresetProjectionV1Schema)),
    poolWorkerStart: z.optional(exactAnswerPart(MachinePoolWorkerStartV1Schema)),
    repositoryLocality: z.optional(z.enum(['matched', 'none', 'not_found', 'unavailable'])),
    /** The press fell back to the running computer with the fewest active Sessions. */
    overfull: z.optional(z.literal(true)),
  }),
  /**
   * No computer has room, so the caller starts one from this setup through ordinary preset acquisition,
   * naming the Pool in that request. Acquisition enforces both maximums.
   */
  z.strictObject({
    kind: z.literal('start_preset'),
    poolId: MachinePoolIdV1Schema,
    priorityTier: MachinePoolPriorityTierV1Schema,
    preset: z.strictObject({
      homeId: z.string().check(z.minLength(1)),
      id: z.string().check(z.minLength(1)),
      revision: z.number().check(z.int(), z.nonnegative()),
    }),
  }),
  MachinePoolCapacityWaitV1Schema,
  z.strictObject({
    kind: z.literal('unavailable'),
    poolId: MachinePoolIdV1Schema,
    reason: z.enum(['empty', 'no_available_machine', 'maximum_reached', 'presence_unavailable', 'worker_status_unavailable', 'managed_preset_unavailable']),
    code: z.optional(ManagedRefusalCodeV1Schema),
  }),
])));
export type MachinePoolResolveResultV1 = z.infer<typeof MachinePoolResolveResultV1Schema>;

/**
 * Stable domain errors. `pool_not_found` is deliberately non-disclosing: a nonexistent pool and
 * another Account's pool are indistinguishable. The two `not_eligible` codes echo only IDs the
 * authorized owner already supplied, never hidden foreign metadata.
 */
export const MachinePoolErrorV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('code', [
  z.strictObject({ code: z.enum(['invalid_request', 'unsupported_action']), message: z.string().check(z.minLength(1)) }),
  z.strictObject({ code: z.literal('pool_not_found') }),
  z.strictObject({ code: z.literal('team_seat_required') }),
  z.strictObject({ code: z.literal('pool_changed'), current: z.optional(MachinePoolPrivateViewV1Schema) }),
  z.strictObject({
    code: z.literal('member_machine_not_eligible'),
    machineIds: z.array(z.string().check(z.minLength(1))).check(z.minLength(1)),
  }),
  z.strictObject({
    code: z.literal('member_preset_not_eligible'),
    presetIds: z.array(z.string().check(z.minLength(1))).check(z.minLength(1)),
  }),
])));
export type MachinePoolErrorV1 = z.infer<typeof MachinePoolErrorV1Schema>;

/** New-reference admission only; saved unavailable references retain their edit semantics. */
export const MachinePoolMemberEligibilityV1Schema = lazyZodSchema(() => z.discriminatedUnion('eligible', [
  z.strictObject({ machineId: z.string(), eligible: z.literal(true) }),
  z.strictObject({
    machineId: z.string(),
    eligible: z.literal(false),
    reason: z.enum(['not_owned_or_missing', 'temporary', 'revoked', 'replaced']),
  }),
]));
export type MachinePoolMemberEligibilityV1 = z.infer<typeof MachinePoolMemberEligibilityV1Schema>;

export const MachinePoolListInputV1Schema = lazyZodSchema(() => z.strictObject({
  sharedWithTeamId: z.optional(z.string().check(z.minLength(1))),
  memberMachineIds: z.optional(z.array(z.string().check(z.minLength(1)))),
  projection: z.optional(z.literal('eligibility')),
}));
export type MachinePoolListInputV1 = z.infer<typeof MachinePoolListInputV1Schema>;

/** A current member's Team authentication refusal can accompany their own Pool rows. */
const machinePoolTeamUnavailableCodes = [
  'team_authentication_required', 'team_authentication_unavailable',
  'team_seat_required',
] as const satisfies ReadonlyArray<TeamErrorCodeV1>;
export const MachinePoolListOutputV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  pools: z.array(MachinePoolPrivateViewV1Schema),
  /** Present on an opted-in definition list, including an empty collection. */
  loadLimitsSupported: z.optional(z.literal(true)),
  memberEligibility: z.optional(z.array(MachinePoolMemberEligibilityV1Schema)),
  teamUnavailable: z.optional(z.enum(machinePoolTeamUnavailableCodes)),
})));
export type MachinePoolListOutputV1 = z.infer<typeof MachinePoolListOutputV1Schema>;

/** Client Action results use the same list contract after the label owner opens each Pool. */
export const MachinePoolOpenedListOutputV1Schema = lazyZodSchema(() => z.extend(MachinePoolListOutputV1Schema, {
  pools: z.array(MachinePoolViewV1Schema),
}));
export type MachinePoolOpenedListOutputV1 = z.infer<typeof MachinePoolOpenedListOutputV1Schema>;

export const MachinePoolGetInputV1Schema = lazyZodSchema(() => z.strictObject({
  poolId: MachinePoolIdV1Schema,
}));
export type MachinePoolGetInputV1 = z.infer<typeof MachinePoolGetInputV1Schema>;

export const MachinePoolBrokerAssignmentConsequenceV1Schema = lazyZodSchema(() => z.strictObject({
  assignmentCount: z.number().check(z.int(), z.positive()),
  visibleTeamNames: z.array(z.string()),
}));
export type MachinePoolBrokerAssignmentConsequenceV1 = z.infer<typeof MachinePoolBrokerAssignmentConsequenceV1Schema>;

/**
 * The authoring host supplies the pool ID so a lost response can be reconciled by replaying the
 * same submission: an identical normalized aggregate at that ID returns unchanged, a different one
 * conflicts, and another owner's ID answers with the same nondisclosing conflict without current data.
 */
export const MachinePoolCreateInputV1Schema = lazyZodSchema(() => z.strictObject({
  poolId: MachinePoolIdV1Schema,
  name: MachinePoolPrivateLabelStoredV1Schema,
  description: z.optional(z.nullable(MachinePoolPrivateLabelStoredV1Schema)),
  audience: z.optional(MachinePoolAudienceV1Schema),
  /** Omitted: least busy. */
  routing: z.optional(MachinePoolRoutingV1Schema),
  /** Omitted: keep the saved limit on update. Null clears it. */
  ...MachinePoolLoadLimitsV1Schema.shape,
  members: MachinePoolMembersInputV1Schema,
}));
export type MachinePoolCreateInputV1 = z.infer<typeof MachinePoolCreateInputV1Schema>;

/** One complete replacement of the definition; there is no per-member Action. */
export const MachinePoolUpdateInputV1Schema = lazyZodSchema(() => z.strictObject({
  poolId: MachinePoolIdV1Schema,
  expectedRevision: z.number().check(z.int(), z.nonnegative()),
  name: MachinePoolPrivateLabelStoredV1Schema,
  description: z.optional(z.nullable(MachinePoolPrivateLabelStoredV1Schema)),
  audience: z.optional(MachinePoolAudienceV1Schema),
  /** Omitted: keep the saved choice. */
  routing: z.optional(MachinePoolRoutingV1Schema),
  /** Omitted: keep the saved limit on update. Null clears it. */
  ...MachinePoolLoadLimitsV1Schema.shape,
  members: MachinePoolMembersInputV1Schema,
}));
export type MachinePoolUpdateInputV1 = z.infer<typeof MachinePoolUpdateInputV1Schema>;

/**
 * Authored Action intent. A name or description may be plain text, which the captured Account host
 * seals for the Account mode and Pool audience before the strict HTTP write, or an already sealed label.
 */
const MachinePoolAuthoredLabelV1Schema = lazyZodSchema(() => z.union([MachinePoolPrivateLabelStoredV1Schema, MachinePoolDescriptionV1Schema]));
export const MachinePoolCreateActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...MachinePoolCreateInputV1Schema.shape,
  name: z.union([MachinePoolPrivateLabelStoredV1Schema, MachinePoolNameV1Schema]),
  description: z.optional(z.nullable(MachinePoolAuthoredLabelV1Schema)),
}));
export type MachinePoolCreateActionInputV1 = z.infer<typeof MachinePoolCreateActionInputV1Schema>;
export const MachinePoolUpdateActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...MachinePoolUpdateInputV1Schema.shape,
  name: z.union([MachinePoolPrivateLabelStoredV1Schema, MachinePoolNameV1Schema]),
  description: z.optional(z.nullable(MachinePoolAuthoredLabelV1Schema)),
}));
export type MachinePoolUpdateActionInputV1 = z.infer<typeof MachinePoolUpdateActionInputV1Schema>;

export const MachinePoolDeleteInputV1Schema = lazyZodSchema(() => z.strictObject({
  poolId: MachinePoolIdV1Schema,
  expectedRevision: z.number().check(z.int(), z.nonnegative()),
  expectedBrokerReferencesWitness: z.optional(z.string().check(z.minLength(1))),
}));
export type MachinePoolDeleteInputV1 = z.infer<typeof MachinePoolDeleteInputV1Schema>;

export const MachinePoolDeletePreparationInputV1Schema = lazyZodSchema(() => z.strictObject({
  poolId: MachinePoolIdV1Schema,
  prepareDelete: z.literal(true),
}));
export const MachinePoolDeleteWireInputV1Schema = lazyZodSchema(() => z.union([
  MachinePoolDeleteInputV1Schema, MachinePoolDeletePreparationInputV1Schema,
]));

export const MachinePoolDeleteReviewV1Schema = lazyZodSchema(() => z.strictObject({
  witness: z.string().check(z.minLength(1)),
  teamCredentialBrokerAssignments: z.optional(MachinePoolBrokerAssignmentConsequenceV1Schema),
}));
export type MachinePoolDeleteReviewV1 = z.infer<typeof MachinePoolDeleteReviewV1Schema>;

export const MachinePoolDeleteOutputV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  poolId: MachinePoolIdV1Schema,
  deleted: z.literal(true),
})));
export type MachinePoolDeleteOutputV1 = z.infer<typeof MachinePoolDeleteOutputV1Schema>;

export const MachinePoolDeleteWireOutputV1Schema = lazyZodSchema(() => z.union([
  MachinePoolDeleteOutputV1Schema, MachinePoolDeleteReviewV1Schema,
]));

const MachinePoolManagedPresetResolveInputV1Schema = lazyZodSchema(() => z.strictObject({
    poolId: MachinePoolIdV1Schema,
    requestKey: z.string().check(z.minLength(1)),
    purpose: z.literal('managed-preset'),
    preset: z.strictObject({ homeId: z.string().check(z.minLength(1)), id: z.string().check(z.minLength(1)),
      revision: z.number().check(z.int(), z.nonnegative()) }),
    repository: z.optional(ScmHostingRepositoryIdentityV1Schema),
}));

/** The requester places one press on an eligible Computer, without taking Pool custody. */
export const MachinePoolPressPurposeV1Schema = lazyZodSchema(() => z.enum(['workflow', 'run', 'review']));
export type MachinePoolPressPurposeV1 = z.infer<typeof MachinePoolPressPurposeV1Schema>;

const machinePoolSessionResolveFields = () => ({
    poolId: MachinePoolIdV1Schema,
    requestKey: z.string().check(z.minLength(1)),
    purpose: z.optional(z.union([z.literal('session'), MachinePoolPressPurposeV1Schema])),
    /** Omitted Session starts keep press behavior. */
    startOrigin: z.optional(MachinePoolStartOriginV1Schema),
    repository: z.optional(ScmHostingRepositoryIdentityV1Schema),
    localRepositoryMachineIds: z.optional(z.array(z.string())),
});

const MachinePoolWorkerResolveInputV1Schema = lazyZodSchema(() => z.strictObject({
    poolId: MachinePoolIdV1Schema,
    requestKey: z.string().check(z.minLength(1)),
    purpose: z.enum(['finite', 'service-start']),
    workspace: WorkspaceExecutionConfigAddressV1Schema,
    memoryDemand: z.optional(ProjectMemoryDemandV1Schema),
}));

/** `requestKey` keeps transport retries deterministic across equally ranked Machines. It is never persisted. */
export const MachinePoolResolveActionInputV1Schema = lazyZodSchema(() => z.union([
  MachinePoolManagedPresetResolveInputV1Schema,
  z.strictObject(machinePoolSessionResolveFields()),
  z.strictObject({
    ...machinePoolSessionResolveFields(),
    purpose: z.literal('workflow'),
    /** Place on a connected, eligible Computer in this list. An empty list admits none. */
    allowedMachineIds: z.array(z.string().check(z.minLength(1))),
  }),
  MachinePoolWorkerResolveInputV1Schema,
]));

export const MACHINE_POOL_WORKFLOW_PLACEMENT_PATH_V1 = '/v1/machines/pools/workflow-placement';

const workflowPoolPlacementFields = () => ({
    runId: z.string().check(z.minLength(1)),
    publisherMachineId: z.string().check(z.minLength(1)),
    poolId: MachinePoolIdV1Schema,
    allowedMachineIds: z.optional(z.array(z.string().check(z.minLength(1)))),
    /** Targets that definitively refused this startup while going offline. */
    unavailableMachineIds: z.optional(z.array(z.string().check(z.minLength(1)))),
});

export const MachinePoolWorkflowPlacementInputV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
    z.strictObject({
        operation: z.literal('select'), ...workflowPoolPlacementFields(),
        requestKeys: z.array(z.string().check(z.minLength(1))).check(z.minLength(1)),
    }),
    z.strictObject({
        operation: z.literal('wait'), ...workflowPoolPlacementFields(),
        /** The recorded Session target cannot be replaced by another Pool member. */
        committed: z.optional(z.literal(true)),
        ...machinePoolCapacityWaitFieldsV1(),
    }).check(z.refine(hasMachinePoolCapacityWaitReasonV1)),
]));
export type MachinePoolWorkflowPlacementInputV1 = z.infer<typeof MachinePoolWorkflowPlacementInputV1Schema>;

const MachinePoolWorkflowPlacementChoiceV1Schema = lazyZodSchema(() => z.union([
    MachinePoolResolveResultV1Schema,
    /** The computer this step had rented could not be set up. Its provider names the code. */
    z.strictObject({
        kind: z.literal('unavailable'),
        poolId: MachinePoolIdV1Schema,
        reason: z.literal('managed_setup_failed'),
        code: z.string().check(z.minLength(1)),
    }),
]));
export type MachinePoolWorkflowPlacementChoiceV1 = z.infer<typeof MachinePoolWorkflowPlacementChoiceV1Schema>;

export const MachinePoolWorkflowPlacementResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('selected'), results: z.array(MachinePoolWorkflowPlacementChoiceV1Schema).check(z.minLength(1)) }),
    z.strictObject({ kind: z.literal('changed') }),
    z.strictObject({ kind: z.literal('server_shutdown') }),
])));

export const MachinePoolResolveInputV1Schema = MachinePoolResolveActionInputV1Schema;
export type MachinePoolResolveInputV1 = z.infer<typeof MachinePoolResolveInputV1Schema>;
