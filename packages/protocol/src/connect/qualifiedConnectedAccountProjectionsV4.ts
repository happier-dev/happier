import * as zMini from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { createAnswerReadSchema, createStoredReadSchema, exactAnswerPart } from '../json/storedReadSchema.js';
import { asProtocolZod } from "../plugins/actions/internalProtocolZodAdapter.js";
import { MachineTargetV1Schema } from '../machines/machineAccessV1.js';
import { ConnectedServiceCredentialKindSchema } from './connectedServiceCredentialKind.js';
import { ConnectedAccountAccessModeV1Schema } from './connectedAccountAccessModeV1.js';

import {
  PluginContributionLocalIdSchema,
  type PluginContributionIdentityV1,
} from '../plugins/contributionIdentity.js';
import { TeamCredentialResourceRefV1Schema } from '../teams/credentials/resourceRefV1.js';
import { StoredJsonContentEnvelopeSchema } from '../storage/storedJsonContentEnvelope.js';
import { SealedProviderAccountSubscriptionV1Schema } from './accountSubscription.js';
import { SealedProviderAccountUsageRecoveryCreditDetailsV1Schema } from './providerAccountUsagePrimitives.js';
import {
  ConnectedServiceAuthGroupIdSchema,
  ConnectedServiceAuthGroupMemberStateV1Schema,
  ConnectedServiceAuthGroupPolicyPatchV2Schema,
  ConnectedServiceAuthGroupPolicyV2Schema,
  ConnectedServiceAuthGroupRuntimeStateRevisionV1Schema,
  ConnectedServiceAuthGroupStateV1Schema,
  ConnectedServiceCredentialRevisionV1Schema,
  ConnectedServiceCredentialHealthV1Schema,
  ConnectedServiceCredentialRefreshFailureKindV1Schema,
  isConnectedServiceCredentialHealthStatusUsable,
} from './connectedServiceSchemas.js';
import {
  QualifiedConnectedAccountIdSchema,
  ConnectedAccountServiceIdentityV1Schema,
  QualifiedConnectedAccountRefSchema,
  sameQualifiedConnectedAccountRef,
} from './qualifiedConnectedAccountPersistence.js';
import { ConnectedAccountDirectExportProjectionV1Schema, requiresConnectedAccountConfigurationRevisionV1 } from './pluginConnectedAccountAuthenticationV2.js';
import type { PluginConnectedAccountAuthenticationModeV2, PluginConnectedAccountAuthenticationV2 } from './pluginConnectedAccountAuthenticationV2.js';
import type { QualifiedConnectedAccountPurposeV1 } from './connectedAccountPurposeIdentity.js';
import { readQuotaRefusal } from './connectedServiceComparableQuota.js';
import type { QualifiedConnectedAccountGroupV4, QualifiedConnectedAccountProfileV4 } from './qualifiedConnectedAccountsV4.js';

export const QualifiedConnectedAccountConfigurationRevisionV4Schema = lazyZodSchema(() => z
  .string().check(z.trim(), z.minLength(1), z.maxLength(128)));

export const QualifiedConnectedAccountModeIdV4Schema =
  PluginContributionLocalIdSchema;
const QualifiedConnectedAccountModeIdV4ZodSchema = asProtocolZod(
  QualifiedConnectedAccountModeIdV4Schema,
);

const QualifiedConnectedAccountRevisionedV4Shape = {
  revisionSemantics: z.literal('revisioned'),
  credentialRevision: ConnectedServiceCredentialRevisionV1Schema,
} as const;

const QualifiedConnectedAccountLegacyUnfencedV4Shape = {
  revisionSemantics: z.literal('legacy_unfenced'),
  credentialRevision: z.null(),
} as const;

/**
 * V4 read projections publish the credential revision as a discriminated
 * authority boundary. A legacy stored row remains observable, but it cannot
 * supply a CAS/currentness token to any consumer.
 */
function createQualifiedConnectedAccountRevisionSemanticsV4Schema<
  Shape extends z.core.$ZodShape,
>(shape: Shape) {
  return z.discriminatedUnion('revisionSemantics', [
    z.strictObject({
      ...shape,
      ...QualifiedConnectedAccountRevisionedV4Shape,
    }),
    z.strictObject({
      ...shape,
      ...QualifiedConnectedAccountLegacyUnfencedV4Shape,
    }),
  ]);
}

export const QualifiedConnectedAccountServiceRefSchema: typeof ConnectedAccountServiceIdentityV1Schema = ConnectedAccountServiceIdentityV1Schema;
export const QualifiedConnectedServiceUsageSourceV4Schema = lazyZodSchema(() => z.discriminatedUnion('bindingKind', [
  z.strictObject({ ref: asProtocolZod(QualifiedConnectedAccountRefSchema), bindingKind: z.literal('account') }),
  z.strictObject({ ref: asProtocolZod(QualifiedConnectedAccountRefSchema), bindingKind: z.literal('group_member'), groupId: ConnectedServiceAuthGroupIdSchema, groupGeneration: z.optional(z.number().check(z.int(), z.nonnegative())) }),
]));
export const ProviderAccountUsageEncryptedContentV4Schema = lazyZodSchema(() => z.strictObject({ t: z.literal('encrypted'), c: z.string().check(z.minLength(1)), subscription: zMini.optional(SealedProviderAccountSubscriptionV1Schema), recoveryCreditDetails: zMini.optional(SealedProviderAccountUsageRecoveryCreditDetailsV1Schema) }));
export const QualifiedProviderAccountUsageRecordResponseV4Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  content: z.discriminatedUnion('t', [StoredJsonContentEnvelopeSchema._zod.def.options[0], ProviderAccountUsageEncryptedContentV4Schema]),
  metadata: z.strictObject({ fetchedAt: z.number().check(z.int(), z.nonnegative()), staleAfterMs: z.number().check(z.int(), z.nonnegative()), status: z.enum(['ok', 'unavailable', 'estimated', 'error']), refreshRequestedAt: z.optional(z.number().check(z.int(), z.nonnegative())) }),
  sources: z.array(QualifiedConnectedServiceUsageSourceV4Schema),
})));
const QualifiedConnectedAccountServiceRefZodSchema = asProtocolZod(
  QualifiedConnectedAccountServiceRefSchema,
);
export const QualifiedConnectedAccountServiceListV4Schema = lazyZodSchema(() => z.array(
  QualifiedConnectedAccountServiceRefZodSchema,
));
export const QualifiedConnectedAccountRefListV4Schema = lazyZodSchema(() => z.array(
  asProtocolZod(QualifiedConnectedAccountRefSchema),
));

export const QualifiedConnectedAccountGroupRefSchema = lazyZodSchema(() => z.strictObject({
  service: QualifiedConnectedAccountServiceRefZodSchema,
  groupId: ConnectedServiceAuthGroupIdSchema,
}));
export type QualifiedConnectedAccountGroupRef = z.infer<
  typeof QualifiedConnectedAccountGroupRefSchema
>;

/** Canonical equality for the complete qualified group identity. */
export function sameQualifiedConnectedAccountGroupRef(
  left: QualifiedConnectedAccountGroupRef,
  right: QualifiedConnectedAccountGroupRef,
): boolean {
  return left.service.pluginId === right.service.pluginId
    && left.service.localId === right.service.localId
    && left.groupId === right.groupId;
}

/**
 * Opaque identity of one persisted group lifetime. Unlike generation and
 * runtime-state revision, it does not reset when a logical group id is
 * deleted and recreated.
 */
export const QualifiedConnectedAccountGroupIncarnationV4Schema = lazyZodSchema(() => z
  .string().check(z.trim(), z.minLength(1), z.maxLength(128)));

export const QualifiedConnectedAccountProviderIdentityV4Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1), z.maxLength(256)))),
  email: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1), z.maxLength(512)))),
  organizationId: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1), z.maxLength(256)))),
}));

const QualifiedConnectedAccountScopesV4Schema = lazyZodSchema(() => z._default(z
  .array(z.string().check(z.trim(), z.minLength(1), z.maxLength(256))).check(z.maxLength(128), z.refine((scopes) => new Set(scopes).size === scopes.length, 'Qualified Connected Account scopes must be unique')), []));

/** Display evidence of an observed authentication, never inferred from import or refresh time. */
export const QualifiedConnectedAccountAuthenticationProvenanceV4Schema = lazyZodSchema(() => z.strictObject({
  authenticatedAt: z.number().check(z.int(), z.nonnegative()),
  /** serverId carries the portable Home server identity, not a device-local profile alias. */
  machine: MachineTargetV1Schema,
}));

export const QualifiedConnectedAccountPresentationMetadataV4Schema = lazyZodSchema(() => z.strictObject({
  providerIdentity: z.optional(QualifiedConnectedAccountProviderIdentityV4Schema),
  /** Produced from the service's actual mode; omission is unknown. */
  accessMode: z.optional(ConnectedAccountAccessModeV1Schema),
  /** Authentication actually created an additional API key; absence is unknown. */
  includesApiKey: z.optional(z.literal(true)),
  displayName: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(512))),
  scopes: QualifiedConnectedAccountScopesV4Schema,
  secretLocation: z.optional(z.literal('broker')),
  /** Provider resources discovered by this credential during Account setup. */
  scopeSelection: z.optional(z.strictObject({
    scopes: z.array(z.strictObject({ id: z.string().check(z.minLength(1)),
      label: z.string().check(z.minLength(1)), detail: z.optional(z.string()) })),
    selectedScopeId: z.string().check(z.minLength(1)),
  })),
  authenticationProvenance: z.optional(QualifiedConnectedAccountAuthenticationProvenanceV4Schema),
}));

/** Opaque Saved Secret resource identities in Connected Account custody. */
export const ConnectedAccountSavedSecretResourceIdsV4Schema = lazyZodSchema(() =>
  z.array(z.string().check(z.minLength(1), z.maxLength(128))).check(z.minLength(1), z.maxLength(64)));

const QualifiedConnectedAccountProfileV4Shape = {
  ref: asProtocolZod(QualifiedConnectedAccountRefSchema),
  /** Present only when the account's key is held by its Saved Secret record(s): the one credential record to show and edit. */
  savedSecretResourceIds: z.optional(ConnectedAccountSavedSecretResourceIdsV4Schema),
  status: z.enum([
    'connected',
    'refreshing',
    'needs_reauth',
    'refresh_failed_retryable',
  ]),
  /** Observed credential-health failure while reauthentication is required; absent when unknown. */
  statusReason: z.optional(ConnectedServiceCredentialRefreshFailureKindV1Schema),
  /** Stored health observations; omitted when no observation is available. */
  lastRefreshFailureAt: z.optional(z.number().check(z.int(), z.nonnegative())),
  providerHttpStatus: z.optional(z.number().check(z.int(), z.minimum(100), z.maximum(599))),
  authenticationModeId: zMini.nullable(QualifiedConnectedAccountModeIdV4ZodSchema),
  configurationReady: z.boolean(),
  configurationRevision:
    z.nullable(QualifiedConnectedAccountConfigurationRevisionV4Schema),
  kind: z.optional(z.nullable(z.enum(['oauth', 'token']))),
  expiresAt: z.optional(z.nullable(z.number().check(z.int(), z.nonnegative()))),
  lastUsedAt: z.optional(z.nullable(z.number().check(z.int(), z.nonnegative()))),
  lastRefreshSuccessAt: z.optional(z.number().check(z.int(), z.nonnegative())),
  ...QualifiedConnectedAccountPresentationMetadataV4Schema.shape,
} as const;

export const QualifiedConnectedAccountProfileV4Schema =
  createQualifiedConnectedAccountRevisionSemanticsV4Schema(
    QualifiedConnectedAccountProfileV4Shape,
  );

/** Every account the Account holds for the service. */
export const QualifiedConnectedAccountListResponseV4Schema = lazyZodSchema(() => z.strictObject({
  service: QualifiedConnectedAccountServiceRefZodSchema,
  accounts: z.array(QualifiedConnectedAccountProfileV4Schema),
}));
export type QualifiedConnectedAccountListResponseV4 = z.infer<typeof QualifiedConnectedAccountListResponseV4Schema>;

/** Every account the Account holds for the explicitly requested services. */
export const QualifiedConnectedAccountMultiServiceListResponseV4Schema = lazyZodSchema(() => z.strictObject({
  services: QualifiedConnectedAccountServiceListV4Schema,
  accounts: z.array(QualifiedConnectedAccountProfileV4Schema),
}));

/** Nonsecret profiles for the exact requested refs held by the authenticated Account. */
export const QualifiedConnectedAccountSummaryListResponseV4Schema = lazyZodSchema(() => z.strictObject({
  accounts: z.array(QualifiedConnectedAccountProfileV4Schema),
}));
export const QualifiedConnectedAccountSummaryListResponseV4AnswerSchema: typeof QualifiedConnectedAccountSummaryListResponseV4Schema =
  createAnswerReadSchema(QualifiedConnectedAccountSummaryListResponseV4Schema);

export const QualifiedConnectedAccountConfigurationTargetV4Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('account'),
  ref: asProtocolZod(QualifiedConnectedAccountRefSchema),
}));

export const QualifiedConnectedAccountCredentialMetadataV4Schema =
  lazyZodSchema(() => z.strictObject({
    ...QualifiedConnectedAccountPresentationMetadataV4Schema.shape,
    /** Actual credential category observed by the authenticating provider; omission remains unknown. */
    kind: z.optional(ConnectedServiceCredentialKindSchema),
  }));

export const QualifiedConnectedAccountConfigurationSnapshotV4Schema =
  createQualifiedConnectedAccountRevisionSemanticsV4Schema({
    target: QualifiedConnectedAccountConfigurationTargetV4Schema,
    authenticationModeId: zMini.nullable(QualifiedConnectedAccountModeIdV4ZodSchema),
    configurationRevision:
      QualifiedConnectedAccountConfigurationRevisionV4Schema,
    configurationContent: StoredJsonContentEnvelopeSchema,
  });
export const QualifiedConnectedAccountConfigurationSnapshotV4AnswerSchema: typeof QualifiedConnectedAccountConfigurationSnapshotV4Schema =
  createAnswerReadSchema(QualifiedConnectedAccountConfigurationSnapshotV4Schema);

export const QualifiedConnectedAccountCredentialSnapshotV4Schema =
  createQualifiedConnectedAccountRevisionSemanticsV4Schema({
    ref: asProtocolZod(QualifiedConnectedAccountRefSchema),
    authenticationModeId: zMini.nullable(QualifiedConnectedAccountModeIdV4ZodSchema),
    configurationRevision:
      z.nullable(QualifiedConnectedAccountConfigurationRevisionV4Schema),
    content: StoredJsonContentEnvelopeSchema,
    /** Identity-only provenance from the Home-owned promotion transaction. */
    createdSavedSecretResourceIds: z.optional(ConnectedAccountSavedSecretResourceIdsV4Schema),
    // Health is server-owned and read-only here. Credential replacement metadata
    // contains descriptive credential facts; health mutations use the fenced health endpoint.
    metadata: QualifiedConnectedAccountCredentialMetadataV4Schema,
    health: z.optional(ConnectedServiceCredentialHealthV1Schema),
    exportProjection: z.optional(ConnectedAccountDirectExportProjectionV1Schema),
  });
export const QualifiedConnectedAccountCredentialSnapshotV4AnswerSchema: typeof QualifiedConnectedAccountCredentialSnapshotV4Schema =
  createAnswerReadSchema(QualifiedConnectedAccountCredentialSnapshotV4Schema);

// A borrowed member has its own identity, even when an owned Account id has the
// same string value. Callers must select it through the memberKey arm.
const groupMemberOwnedSelector = () => ({
  connectedAccountId: asProtocolZod(QualifiedConnectedAccountIdSchema),
});
const groupMemberBorrowedSelector = () => ({
  memberKey: z.string().check(z.minLength(1)),
});

const TeamCredentialPoolMemberRefV1Schema = lazyZodSchema(() => z.extend(TeamCredentialResourceRefV1Schema, {
  teamId: TeamCredentialResourceRefV1Schema.shape.teamId._zod.def.innerType,
}));

export const QualifiedConnectedAccountGroupBorrowedMemberSelectorV4Schema = lazyZodSchema(() => z.strictObject(groupMemberBorrowedSelector()));

export const QualifiedConnectedAccountGroupMemberSelectorV4Schema = lazyZodSchema(() => z.union([
  z.strictObject(groupMemberOwnedSelector()),
  QualifiedConnectedAccountGroupBorrowedMemberSelectorV4Schema,
]));

export type QualifiedConnectedAccountGroupMemberSelectorV4 =
  z.infer<typeof QualifiedConnectedAccountGroupMemberSelectorV4Schema>;

export function qualifiedConnectedAccountGroupMemberSelectorKeyV4(member: QualifiedConnectedAccountGroupMemberSelectorV4): string {
  return 'memberKey' in member ? `team:${member.memberKey}` : `owned:${member.connectedAccountId}`;
}

/** Daemon selection and Usage membership must use the same collision-free member IDs. */
export function projectQualifiedConnectedAccountGroupSelectorMembersV4(members: readonly QualifiedConnectedAccountGroupMemberV4[]) {
  const usedIds = new Set(members.flatMap(member => isOwnedQualifiedConnectedAccountGroupMemberV4(member) ? [member.connectedAccountId] : []));
  return members.map(member => {
    if (isOwnedQualifiedConnectedAccountGroupMemberV4(member)) {
      return { kind: 'owned' as const, profileId: member.connectedAccountId, member };
    }
    let profileId = qualifiedConnectedAccountGroupMemberSelectorKeyV4(member);
    while (usedIds.has(profileId)) profileId += ':';
    usedIds.add(profileId);
    return { kind: 'borrowed' as const, profileId, member };
  });
}

export function readQualifiedConnectedAccountGroupMemberSelectorV4(
  member: z.infer<typeof QualifiedConnectedAccountGroupMemberV4Schema>,
): QualifiedConnectedAccountGroupMemberSelectorV4 {
  return 'memberKey' in member ? { memberKey: member.memberKey } : { connectedAccountId: member.connectedAccountId };
}

export const QualifiedConnectedAccountGroupMemberV4Schema = lazyZodSchema(() => {
  const shape = {
    v: z.literal(1),
    priority: z._default(z.number().check(z.int()), 100),
    enabled: z._default(z.boolean(), true),
    state: ConnectedServiceAuthGroupMemberStateV1Schema,
    createdAt: z.number().check(z.int(), z.nonnegative()),
    updatedAt: z.number().check(z.int(), z.nonnegative()),
  };
  return z.union([
    z.strictObject({ ...shape, ...groupMemberOwnedSelector() }),
    z.strictObject({
      ...shape,
      ...groupMemberBorrowedSelector(),
      teamCredential: TeamCredentialPoolMemberRefV1Schema,
    }),
  ]);
});

export type QualifiedConnectedAccountGroupMemberV4 = z.infer<typeof QualifiedConnectedAccountGroupMemberV4Schema>;

export function isOwnedQualifiedConnectedAccountGroupMemberV4(
  member: QualifiedConnectedAccountGroupMemberV4,
): member is Extract<QualifiedConnectedAccountGroupMemberV4, { connectedAccountId: string }> {
  return 'connectedAccountId' in member;
}

/** Until when the vendor refuses the pool's own accounts, from each member's state. */
export function readQualifiedConnectedAccountGroupQuotaRefusalsV4(members: readonly QualifiedConnectedAccountGroupMemberV4[]) {
  return members.flatMap(member => {
    if (!isOwnedQualifiedConnectedAccountGroupMemberV4(member)) return [];
    const refusal = readQuotaRefusal(member.state);
    return refusal ? [{ accountId: member.connectedAccountId, ...refusal }] : [];
  });
}

export const QualifiedConnectedAccountGroupStateV4Schema = lazyZodSchema(() => z._default(
  z.extend(ConnectedServiceAuthGroupStateV1Schema._zod.def.innerType, {
    activeSince: z.optional(z.nullable(z.union([
      z.strictObject({
        accountId: z.string().check(z.trim(), z.minLength(1)),
        atMs: z.number().check(z.int(), z.nonnegative()),
      }),
      z.strictObject({
        ...groupMemberBorrowedSelector(),
        atMs: z.number().check(z.int(), z.nonnegative()),
      }),
    ]))),
  }), {}));

export const QualifiedConnectedAccountGroupV4Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  ref: QualifiedConnectedAccountGroupRefSchema,
  incarnation: QualifiedConnectedAccountGroupIncarnationV4Schema,
  displayName: z.nullable(z.string().check(z.trim(), z.minLength(1))),
  // Older Home snapshots retain retired policy fields; only this stored-data read drops them.
  policy: createStoredReadSchema(ConnectedServiceAuthGroupPolicyV2Schema),
  activeConnectedAccountId: zMini.nullable(asProtocolZod(QualifiedConnectedAccountIdSchema)),
  activeTeamCredentialMemberKey: z.optional(groupMemberBorrowedSelector().memberKey),
  generation: z.number().check(z.int(), z.nonnegative()),
  runtimeStateRevision: ConnectedServiceAuthGroupRuntimeStateRevisionV1Schema,
  state: QualifiedConnectedAccountGroupStateV4Schema,
  createdAt: z.number().check(z.int(), z.nonnegative()),
  updatedAt: z.number().check(z.int(), z.nonnegative()),
  members: z._default(z.array(QualifiedConnectedAccountGroupMemberV4Schema), []),
}));

export const QualifiedConnectedAccountGroupListQueryV4Schema = lazyZodSchema(() => z.strictObject({
  service: QualifiedConnectedAccountServiceRefZodSchema,
}));

export const QualifiedConnectedAccountGroupCreateV4Schema = lazyZodSchema(() => z.strictObject({
  service: QualifiedConnectedAccountServiceRefZodSchema,
  group: z.strictObject({
    groupId: ConnectedServiceAuthGroupIdSchema,
    displayName: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1), z.maxLength(512)))),
    state: zMini.optional(QualifiedConnectedAccountGroupStateV4Schema),
    // Only creation defaults an omitted autoSwitch to enabled.
    policy: z.prefault(z.extend(ConnectedServiceAuthGroupPolicyV2Schema, {
      autoSwitch: z._default(z.boolean(), true),
    }), {}),
  }),
}));

export const QualifiedConnectedAccountGroupQueryV4Schema = lazyZodSchema(() => z.strictObject({
  service: QualifiedConnectedAccountServiceRefZodSchema,
  groupId: ConnectedServiceAuthGroupIdSchema,
  expectedRuntimeStateRevision: zMini.optional(ConnectedServiceAuthGroupRuntimeStateRevisionV1Schema),
}));

export const QualifiedConnectedAccountGroupPatchV4Schema = lazyZodSchema(() => z.strictObject({
  service: QualifiedConnectedAccountServiceRefZodSchema,
  groupId: ConnectedServiceAuthGroupIdSchema,
  expectedGeneration: z.number().check(z.int(), z.nonnegative()),
  expectedIncarnation:
    z.optional(QualifiedConnectedAccountGroupIncarnationV4Schema),
  displayName: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1), z.maxLength(512)))),
  state: zMini.optional(QualifiedConnectedAccountGroupStateV4Schema._zod.def.innerType),
  policy: zMini.optional(ConnectedServiceAuthGroupPolicyPatchV2Schema),
  expectedRuntimeStateRevision: zMini.optional(ConnectedServiceAuthGroupRuntimeStateRevisionV1Schema),
  overrideRuntimeCooldown: z.optional(z.boolean()),
}));

export const QualifiedConnectedAccountGroupRuntimeStatePatchV4Schema = lazyZodSchema(() => z.strictObject({
  service: QualifiedConnectedAccountServiceRefZodSchema,
  groupId: ConnectedServiceAuthGroupIdSchema,
  expectedGeneration: z.number().check(z.int(), z.nonnegative()),
  expectedIncarnation:
    z.optional(QualifiedConnectedAccountGroupIncarnationV4Schema),
  expectedRuntimeStateRevision: ConnectedServiceAuthGroupRuntimeStateRevisionV1Schema,
  runtimeState: z.strictObject({
    state: zMini.optional(QualifiedConnectedAccountGroupStateV4Schema._zod.def.innerType),
    memberStates: z._default(z.array(z.union([
      z.strictObject({ ...groupMemberOwnedSelector(), state: ConnectedServiceAuthGroupMemberStateV1Schema }),
      z.strictObject({ ...groupMemberBorrowedSelector(), state: ConnectedServiceAuthGroupMemberStateV1Schema }),
    ])), []),
  }),
}));

const groupMemberGeneration = () => ({
  group: QualifiedConnectedAccountGroupRefSchema,
  expectedGeneration: z.number().check(z.int(), z.nonnegative()),
  expectedIncarnation: z.optional(QualifiedConnectedAccountGroupIncarnationV4Schema),
  expectedRuntimeStateRevision: zMini.optional(ConnectedServiceAuthGroupRuntimeStateRevisionV1Schema),
});

const groupMemberMutationFields = (includeState: boolean) => ({
  ...groupMemberGeneration(),
  priority: z.optional(z.number().check(z.int())),
  enabled: z.optional(z.boolean()),
  ...(includeState ? { state: zMini.optional(ConnectedServiceAuthGroupMemberStateV1Schema._zod.def.innerType) } : {}),
});

function groupMemberAddSchema(includeState: boolean) {
  const fields = groupMemberMutationFields(includeState);
  return z.union([
    z.strictObject({ ...fields, ...groupMemberOwnedSelector() }),
    z.strictObject({ ...fields, teamCredential: TeamCredentialPoolMemberRefV1Schema }),
  ]);
}

function groupMemberPatchSchema(includeState: boolean) {
  const fields = groupMemberMutationFields(includeState);
  return z.union([
    z.strictObject({ ...fields, ...groupMemberOwnedSelector() }),
    z.strictObject({ ...fields, ...groupMemberBorrowedSelector() }),
  ]);
}

export const QualifiedConnectedAccountGroupMemberAddV4Schema = lazyZodSchema(() => groupMemberAddSchema(true));
export const QualifiedConnectedAccountGroupMemberMutationV4Schema = lazyZodSchema(() => groupMemberPatchSchema(true));
export const QualifiedConnectedAccountGroupMemberAddActionV1Schema = lazyZodSchema(() => groupMemberAddSchema(false));
export const QualifiedConnectedAccountGroupMemberPatchActionV1Schema = lazyZodSchema(() => groupMemberPatchSchema(false));

export const QualifiedConnectedAccountGroupMemberDeleteV4Schema = lazyZodSchema(() => {
  const fields = groupMemberGeneration();
  return z.union([
    z.strictObject({ ...fields, ...groupMemberOwnedSelector() }),
    z.strictObject({ ...fields, ...groupMemberBorrowedSelector() }),
  ]);
});

export const QualifiedConnectedAccountGroupActiveAccountV4Schema = lazyZodSchema(() => {
  const fields = {
    ...groupMemberGeneration(),
    expectedSource: z.optional(z.strictObject({
      connectedAccountId: asProtocolZod(QualifiedConnectedAccountIdSchema),
      credentialRevision: ConnectedServiceCredentialRevisionV1Schema,
      configurationRevision: z.nullable(QualifiedConnectedAccountConfigurationRevisionV4Schema),
    })),
    overrideRuntimeCooldown: z.optional(z.boolean()),
    switchReason: z.optional(z.string().check(z.trim(), z.minLength(1))),
  };
  return z.union([
    z.strictObject({ ...fields, ...groupMemberOwnedSelector() }),
    z.strictObject({ ...fields, ...groupMemberBorrowedSelector() }),
  ]);
});

export const QualifiedConnectedAccountGroupDeleteV4Schema = lazyZodSchema(() => z.strictObject({
  group: QualifiedConnectedAccountGroupRefSchema,
  expectedGeneration: z.number().check(z.int(), z.nonnegative()),
  expectedIncarnation: QualifiedConnectedAccountGroupIncarnationV4Schema,
  expectedRuntimeStateRevision:
    zMini.optional(ConnectedServiceAuthGroupRuntimeStateRevisionV1Schema),
}));

/** Every group the Account holds. */
export const QualifiedConnectedAccountGroupListResponseV4Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  groups: z.array(QualifiedConnectedAccountGroupV4Schema),
})));

export const QualifiedConnectedAccountGroupResponseV4Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  group: exactAnswerPart(QualifiedConnectedAccountGroupV4Schema),
})));

/**
 * A V4 account is eligible to authorize a current purpose only while its
 * revision-fenced credential is usable. Home-held credentials must be
 * unexpired. The Broker decides access expiry for credentials it holds.
 */
export function isQualifiedConnectedAccountProfileActiveV4(
  account: QualifiedConnectedAccountProfileV4,
  now: number,
): boolean {
  return isConnectedServiceCredentialHealthStatusUsable(account.status)
    && account.revisionSemantics === 'revisioned'
    && (account.secretLocation === 'broker' || typeof account.expiresAt !== 'number' || account.expiresAt > now);
}

/**
 * Whether the account may hold an upstream OAuth grant that Account erasure must
 * see revoked. A known token or API-key account holds none, so it is never
 * revoked or warned about. An account whose kind is unknown stays a grant:
 * omission is unknown, and a real unconfirmed revocation must still warn.
 */
export function qualifiedConnectedAccountMayHoldOauthGrantV4(
  account: Pick<QualifiedConnectedAccountProfileV4, 'kind' | 'accessMode'>,
): boolean {
  return account.kind !== 'token' && account.accessMode !== 'apiKey';
}

/** A service-only chooser offers modes available for general-purpose use. */
export function readQualifiedConnectedAccountPurposeModeRefusal(input: Readonly<{
  profile: QualifiedConnectedAccountProfileV4;
  authentication: PluginConnectedAccountAuthenticationV2;
  purpose: QualifiedConnectedAccountPurposeV1 | null;
}>) {
  const mode = input.authentication.modes.find(candidate => candidate.id === input.profile.authenticationModeId);
  return mode ? readConnectedAccountAuthenticationModePurposeRefusal({
    mode, service: input.profile.ref.service, purpose: input.purpose,
  }) : null;
}

/** Credential setup and existing-account admission use the same mode rule. */
export function readConnectedAccountAuthenticationModePurposeRefusal(input: Readonly<{
  mode: PluginConnectedAccountAuthenticationModeV2;
  service: PluginContributionIdentityV1;
  purpose: QualifiedConnectedAccountPurposeV1 | null;
}>) {
  if (input.mode.kind !== 'manual' || !input.mode.purposeUse) return null;
  const { purpose, actions, refusal } = input.mode.purposeUse;
  return input.purpose?.purpose === purpose && input.purpose.consumer.pluginId === input.service.pluginId
    && actions.includes(input.purpose.consumer.localId) ? null : refusal;
}

/**
 * Determines whether a current V4 credential can be used for a purpose under
 * the exact descriptor mode that created it. `configurationReady` reports the
 * presence of a stored configuration revision.
 */
export function isQualifiedConnectedAccountProfileUsableV4(input: Readonly<{
  profile: QualifiedConnectedAccountProfileV4;
  authentication: PluginConnectedAccountAuthenticationV2;
  now: number;
}>): boolean {
  if (!isQualifiedConnectedAccountProfileActiveV4(input.profile, input.now)) {
    return false;
  }
  const authenticationModeId = input.profile.authenticationModeId;
  if (authenticationModeId === null) return false;
  const mode = input.authentication.modes.find((candidate) => (
    candidate.id === authenticationModeId
  ));
  if (!mode) return false;
  return !requiresConnectedAccountConfigurationRevisionV1(mode)
    || input.profile.configurationReady;
}

/**
 * Resolve the one account that makes a qualified group passively usable.
 * Group runtime status is diagnostic state; authority comes from the active,
 * enabled member and a current usable revisioned account projection.
 */
export function resolveQualifiedConnectedAccountGroupActiveAccountV4(input: Readonly<{
  group: QualifiedConnectedAccountGroupV4;
  accounts: readonly QualifiedConnectedAccountProfileV4[];
  authentication: PluginConnectedAccountAuthenticationV2;
  now: number;
}>): QualifiedConnectedAccountProfileV4 | null {
  const activeAccountId = input.group.activeConnectedAccountId;
  if (!activeAccountId) return null;
  if (!input.group.members.some((member) => (
    'connectedAccountId' in member && member.connectedAccountId === activeAccountId
    && member.enabled !== false
  ))) return null;
  const activeAccountRef = {
    service: input.group.ref.service,
    accountId: activeAccountId,
  };
  return input.accounts.find((account) => (
    sameQualifiedConnectedAccountRef(account.ref, activeAccountRef)
    && isQualifiedConnectedAccountProfileUsableV4({
      profile: account,
      authentication: input.authentication,
      now: input.now,
    })
  )) ?? null;
}
