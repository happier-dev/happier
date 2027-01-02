import { exactAnswerPart, createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { canonicalBoundedRecordKeySchema } from '../../common/canonicalRecordKey.js';
import { ConnectedAccountPurposeIdSchema } from '../../connect/connectedAccountPurposes.js';
import { PluginContributionIdentityV1Schema } from '../contributionIdentity.js';
import { PluginMachineMaterializationRefV1Schema } from '../availability/materializationRefV1.js';
import { PluginPermissionCapabilityV1Schema } from './capabilityV1.js';
import { asProtocolZod } from "../actions/internalProtocolZodAdapter.js";

const LowercaseSha256DigestSchema = lazyZodSchema(() => z.string().check(z.regex(/^[a-f0-9]{64}$/u)));

export const PluginCredentialAccessSlotIdSchema = canonicalBoundedRecordKeySchema(128).check(z.regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u))
  .brand<'PluginCredentialAccessSlotId'>();
export type PluginCredentialAccessSlotId = z.infer<typeof PluginCredentialAccessSlotIdSchema>;

export const CredentialAccessDeclarationDigestSchema = lazyZodSchema(() => LowercaseSha256DigestSchema
  .brand<'CredentialAccessDeclarationDigest'>());
export type CredentialAccessDeclarationDigest = z.infer<typeof CredentialAccessDeclarationDigestSchema>;

/**
 * Domain-separated digest of the Account Settings authority selected for one
 * raw credential disclosure. It never carries secret or token material.
 */
export const CredentialAccessSelectedAuthorityDigestSchema = lazyZodSchema(() => LowercaseSha256DigestSchema
  .brand<'CredentialAccessSelectedAuthorityDigest'>());
export type CredentialAccessSelectedAuthorityDigest = z.infer<
  typeof CredentialAccessSelectedAuthorityDigestSchema
>;

/** Domain-separated digest of one exact raw realm/phase/request tuple. */
export const CredentialAccessSelectedRawAccessDigestSchema = lazyZodSchema(() => LowercaseSha256DigestSchema
  .brand<'CredentialAccessSelectedRawAccessDigest'>());
export type CredentialAccessSelectedRawAccessDigest = z.infer<
  typeof CredentialAccessSelectedRawAccessDigestSchema
>;

export const PluginInstallReviewPrincipalDigestSchema = lazyZodSchema(() => LowercaseSha256DigestSchema
  .brand<'PluginInstallReviewPrincipalDigest'>());
export type PluginInstallReviewPrincipalDigest = z.infer<typeof PluginInstallReviewPrincipalDigestSchema>;

/**
 * Exact authorization principal reviewed for one plugin installation: the
 * plugin/package identity plus the trusted distribution identity owned by the
 * current installation channel. Unverified catalog publisher labels and npm
 * registry signature keys stay installation-review evidence on the review
 * record only — a signing key authenticates the registry response rather than
 * the publisher — so neither participates in this principal, its digest, or any
 * raw-credential permission subject identity.
 */
export const PluginInstallReviewPrincipalPresentationV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  packageIdentity: z.strictObject({
    pluginId: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
    packageName: z.nullable(z.string().check(z.trim(), z.minLength(1), z.maxLength(512))),
  }),
  distributionIdentity: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('path'),
      development: z.boolean(),
    }),
    z.strictObject({ kind: z.literal('archive') }),
    z.strictObject({ kind: z.literal('git') }),
    z.strictObject({
      kind: z.literal('npm'),
      packageName: z.string().check(z.trim(), z.minLength(1), z.maxLength(512)),
      registryOrigin: z.string().check(z.url(), z.maxLength(2_048)),
      registryProfileId: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(256))),
    }),
  ]),
}));
export type PluginInstallReviewPrincipalPresentationV1 = z.infer<
  typeof PluginInstallReviewPrincipalPresentationV1Schema
>;

export const PluginPermissionSubjectV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('general') }),
  z.strictObject({
    kind: z.literal('credential_access_disclosure'),
    contribution: asProtocolZod(PluginContributionIdentityV1Schema),
    credentialSlotId: PluginCredentialAccessSlotIdSchema,
    purpose: ConnectedAccountPurposeIdSchema,
    accessDeclarationDigest: CredentialAccessDeclarationDigestSchema,
    selectedAuthorityDigest: CredentialAccessSelectedAuthorityDigestSchema,
    selectedRawAccessDigest: CredentialAccessSelectedRawAccessDigestSchema,
  }),
]));
export type PluginPermissionSubjectV1 = z.infer<typeof PluginPermissionSubjectV1Schema>;

/** Compares the complete identity of two admitted plugin permission subjects. */
export function pluginPermissionSubjectsEqualV1(
  left: PluginPermissionSubjectV1,
  right: PluginPermissionSubjectV1,
): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'general' && right.kind === 'general') return true;
  if (left.kind !== 'credential_access_disclosure' || right.kind !== 'credential_access_disclosure') {
    return false;
  }
  return left.contribution.pluginId === right.contribution.pluginId
    && left.contribution.localId === right.contribution.localId
    && left.credentialSlotId === right.credentialSlotId
    && left.purpose === right.purpose
    && left.accessDeclarationDigest === right.accessDeclarationDigest
    && left.selectedAuthorityDigest === right.selectedAuthorityDigest
    && left.selectedRawAccessDigest === right.selectedRawAccessDigest;
}

export const GENERAL_PLUGIN_PERMISSION_SUBJECT_V1 = Object.freeze({
  kind: 'general',
} satisfies PluginPermissionSubjectV1);

export const PluginPermissionGrantPluginIdV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
export type PluginPermissionGrantPluginIdV1 = z.infer<typeof PluginPermissionGrantPluginIdV1Schema>;

export const PluginPermissionGrantTargetScopeV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('account'),
  }),
  z.strictObject({
    kind: z.literal('project'),
    projectId: z.string().check(z.trim(), z.minLength(1)),
  }),
  z.strictObject({
    kind: z.literal('workspace'),
    workspaceId: z.string().check(z.trim(), z.minLength(1)),
  }),
]));
export type PluginPermissionGrantTargetScopeV1 = z.infer<typeof PluginPermissionGrantTargetScopeV1Schema>;

export const PluginPermissionGrantStatusV1Schema = lazyZodSchema(() => z.enum(['active', 'revoked']));
export type PluginPermissionGrantStatusV1 = z.infer<typeof PluginPermissionGrantStatusV1Schema>;

export const PluginPermissionGrantRequestStatusV1Schema = lazyZodSchema(() => z.enum(['pending', 'granted', 'dismissed']));
export type PluginPermissionGrantRequestStatusV1 = z.infer<typeof PluginPermissionGrantRequestStatusV1Schema>;

export const PluginPermissionGrantActorV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('user'),
    userId: z.string().check(z.trim(), z.minLength(1)),
  }),
  z.strictObject({
    kind: z.literal('plugin'),
    pluginId: PluginPermissionGrantPluginIdV1Schema,
    sessionId: z.optional(z.string().check(z.trim(), z.minLength(1))),
    requestId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  }),
  z.strictObject({
    kind: z.literal('host'),
    label: z.optional(z.string().check(z.trim(), z.minLength(1))),
  }),
]));
export type PluginPermissionGrantActorV1 = z.infer<typeof PluginPermissionGrantActorV1Schema>;

export const PluginPermissionGrantAuthoritySourceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('bundled'),
  }),
  z.strictObject({
    kind: z.literal('machine_installation'),
    machineId: z.string().check(z.trim(), z.minLength(1)),
    installationId: z.string().check(z.trim(), z.minLength(1)),
  }),
]));
export type PluginPermissionGrantAuthoritySourceV1 = z.infer<typeof PluginPermissionGrantAuthoritySourceV1Schema>;

const PluginPermissionGrantAuthoritySourceWithDefaultV1Schema =
  lazyZodSchema(() => z._default(PluginPermissionGrantAuthoritySourceV1Schema, { kind: 'bundled' }));

export const PluginPermissionGrantV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  id: z.string().check(z.trim(), z.minLength(1)),
  accountId: z.string().check(z.trim(), z.minLength(1)),
  pluginId: PluginPermissionGrantPluginIdV1Schema,
  capability: PluginPermissionCapabilityV1Schema,
  targetScope: PluginPermissionGrantTargetScopeV1Schema,
  subject: PluginPermissionSubjectV1Schema,
  authoritySource: PluginPermissionGrantAuthoritySourceWithDefaultV1Schema,
  status: PluginPermissionGrantStatusV1Schema,
  requestId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  grantedByUserId: z.string().check(z.trim(), z.minLength(1)),
  grantedAt: z.number().check(z.int(), z.nonnegative()),
  revokedByUserId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  revokedAt: z.optional(z.number().check(z.int(), z.nonnegative())),
  createdAt: z.number().check(z.int(), z.nonnegative()),
  updatedAt: z.number().check(z.int(), z.nonnegative()),
}));
export type PluginPermissionGrantV1 = z.infer<typeof PluginPermissionGrantV1Schema>;

export const PluginPermissionGrantRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  id: z.string().check(z.trim(), z.minLength(1)),
  accountId: z.string().check(z.trim(), z.minLength(1)),
  pluginId: PluginPermissionGrantPluginIdV1Schema,
  capability: PluginPermissionCapabilityV1Schema,
  targetScope: PluginPermissionGrantTargetScopeV1Schema,
  subject: PluginPermissionSubjectV1Schema,
  authoritySource: PluginPermissionGrantAuthoritySourceWithDefaultV1Schema,
  requester: PluginPermissionGrantActorV1Schema,
  reason: z.string().check(z.trim(), z.minLength(1)),
  status: PluginPermissionGrantRequestStatusV1Schema,
  grantId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  createdByUserId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  decidedByUserId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  decidedAt: z.optional(z.number().check(z.int(), z.nonnegative())),
  createdAt: z.number().check(z.int(), z.nonnegative()),
  updatedAt: z.number().check(z.int(), z.nonnegative()),
}));
export type PluginPermissionGrantRequestV1 = z.infer<typeof PluginPermissionGrantRequestV1Schema>;

export const PluginPermissionGrantAuditEventKindV1Schema = lazyZodSchema(() => z.enum([
  'requested',
  'granted',
  'revoked',
  'dismissed',
]));
export type PluginPermissionGrantAuditEventKindV1 = z.infer<typeof PluginPermissionGrantAuditEventKindV1Schema>;

export const PluginPermissionGrantAuditEventV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  eventId: z.string().check(z.trim(), z.minLength(1)),
  accountId: z.string().check(z.trim(), z.minLength(1)),
  pluginId: PluginPermissionGrantPluginIdV1Schema,
  capability: PluginPermissionCapabilityV1Schema,
  targetScope: PluginPermissionGrantTargetScopeV1Schema,
  subject: PluginPermissionSubjectV1Schema,
  authoritySource: PluginPermissionGrantAuthoritySourceWithDefaultV1Schema,
  eventKind: PluginPermissionGrantAuditEventKindV1Schema,
  actor: PluginPermissionGrantActorV1Schema,
  requestId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  grantId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  previousState: z.optional(z.unknown()),
  nextState: z.optional(z.unknown()),
  reason: z.optional(z.string().check(z.trim(), z.minLength(1))),
  createdAt: z.number().check(z.int(), z.nonnegative()),
}));
export type PluginPermissionGrantAuditEventV1 = z.infer<typeof PluginPermissionGrantAuditEventV1Schema>;

export const PluginPermissionGrantListActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: z.optional(PluginPermissionGrantPluginIdV1Schema),
  grantId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  capability: z.optional(PluginPermissionCapabilityV1Schema),
  targetScope: z.optional(PluginPermissionGrantTargetScopeV1Schema),
  subject: z.optional(PluginPermissionSubjectV1Schema),
  /** Exact caller provenance for the signed plugin branch; scoped server-side. */
  caller: z.optional(PluginMachineMaterializationRefV1Schema),
  includeRevoked: z._default(z.boolean(), false),
  includeResolvedRequests: z._default(z.boolean(), false),
  limit: z._default(z.number().check(z.int(), z.positive(), z.maximum(200)), 50),
}));
export type PluginPermissionGrantListActionInputV1 = z.infer<typeof PluginPermissionGrantListActionInputV1Schema>;

export const PluginPermissionGrantRequestActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: PluginPermissionGrantPluginIdV1Schema,
  capability: PluginPermissionCapabilityV1Schema,
  targetScope: PluginPermissionGrantTargetScopeV1Schema,
  subject: PluginPermissionSubjectV1Schema,
  requester: PluginPermissionGrantActorV1Schema,
  reason: z.string().check(z.trim(), z.minLength(1)),
  /** Exact caller provenance; server-verified against the signed publisher proof. */
  caller: z.optional(PluginMachineMaterializationRefV1Schema),
}));
export type PluginPermissionGrantRequestActionInputV1 = z.infer<typeof PluginPermissionGrantRequestActionInputV1Schema>;

export const PluginPermissionGrantGrantActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  requestId: z.string().check(z.trim(), z.minLength(1)),
  reason: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export type PluginPermissionGrantGrantActionInputV1 = z.infer<typeof PluginPermissionGrantGrantActionInputV1Schema>;

export const PluginPermissionGrantRevokeActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  grantId: z.string().check(z.trim(), z.minLength(1)),
  reason: z.optional(z.string().check(z.trim(), z.minLength(1))),
  /** Exact caller provenance for plugin self-revocation; server-verified and atomically ownership-bound. */
  caller: z.optional(PluginMachineMaterializationRefV1Schema),
}));
export type PluginPermissionGrantRevokeActionInputV1 = z.infer<typeof PluginPermissionGrantRevokeActionInputV1Schema>;

export const PluginPermissionGrantDismissRequestActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  requestId: z.string().check(z.trim(), z.minLength(1)),
  reason: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export type PluginPermissionGrantDismissRequestActionInputV1 = z.infer<typeof PluginPermissionGrantDismissRequestActionInputV1Schema>;

export const PluginPermissionGrantListActionOutputV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  grants: z.array(exactAnswerPart(PluginPermissionGrantV1Schema)),
  pendingRequests: z.array(PluginPermissionGrantRequestV1Schema),
})));
export type PluginPermissionGrantListActionOutputV1 = z.infer<typeof PluginPermissionGrantListActionOutputV1Schema>;

export const PluginPermissionGrantRequestActionOutputV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  pendingRequest: PluginPermissionGrantRequestV1Schema,
})));
export type PluginPermissionGrantRequestActionOutputV1 = z.infer<typeof PluginPermissionGrantRequestActionOutputV1Schema>;

export const PluginPermissionGrantGrantActionOutputV1Schema = lazyZodSchema(() => z.strictObject({
  grant: PluginPermissionGrantV1Schema,
  pendingRequest: PluginPermissionGrantRequestV1Schema,
}));
export type PluginPermissionGrantGrantActionOutputV1 = z.infer<typeof PluginPermissionGrantGrantActionOutputV1Schema>;

export const PluginPermissionGrantRevokeActionOutputV1Schema = lazyZodSchema(() => z.strictObject({
  grant: PluginPermissionGrantV1Schema,
}));
export type PluginPermissionGrantRevokeActionOutputV1 = z.infer<typeof PluginPermissionGrantRevokeActionOutputV1Schema>;

export const PluginPermissionGrantDismissRequestActionOutputV1Schema = lazyZodSchema(() => z.strictObject({
  pendingRequest: PluginPermissionGrantRequestV1Schema,
}));
export type PluginPermissionGrantDismissRequestActionOutputV1 = z.infer<typeof PluginPermissionGrantDismissRequestActionOutputV1Schema>;
