import { createAnswerReadSchema, exactAnswerPart } from '../json/storedReadSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { PrincipalRefV1Schema } from './principal.js';
import { TeamGroupNameProjectionV1Schema } from './groupLabel.js';
import { ContentPublicKeyFingerprintSchema } from '../machines/identity/contentPublicKeyFingerprint.js';
import { SessionDataKeyEnvelopeBytesV1Schema, SessionDataKeyRecipientContentKeyV1Schema } from '../sessions/encryption/sessionDataKeyEnvelopes.js';
import { AccountPqCurrentBindingProofSchema } from '../crypto/accountPqCurrentBindingSchema.js';
import { AccountPqEnrollmentFactsV1Schema } from '../crypto/accountPqEnrollmentSchemasV1.js';
import { AccountEncryptionModeSchema } from '../features/payload/capabilities/encryptionCapabilities.js';
import { MachineInstallationStoredBindingSchema } from '../machines/identity/installationKeySchemas.js';

/** Shared grant/envelope vocabulary. Resource addresses and mutations stay resource-owned. */
export const ResourceAccessLevelV1Schema = lazyZodSchema(() => z.enum(['view', 'edit', 'admin']));
export type ResourceAccessLevelV1 = z.infer<typeof ResourceAccessLevelV1Schema>;
export const ResourceContributedAccessLevelV1Schema = lazyZodSchema(() => z.enum(['view', 'comment', 'edit', 'admin']));
export type ResourceContributedAccessLevelV1 = z.infer<typeof ResourceContributedAccessLevelV1Schema>;
export const ResourceCallerAccessV1Schema = lazyZodSchema(() => z.enum(['owner', ...ResourceContributedAccessLevelV1Schema.options]));
export type ResourceCallerAccessV1 = z.infer<typeof ResourceCallerAccessV1Schema>;

const accessRank = { view: 1, comment: 2, edit: 3, admin: 4, owner: 5 } as const;
type RankedAccessLevel = keyof typeof accessRank;

/** Compare effective permissions without widening a resource's grant input schema. */
export function hasResourceAccessLevelV1(level: RankedAccessLevel | null, minimum: RankedAccessLevel): boolean {
  return level !== null && accessRank[level] >= accessRank[minimum];
}
/** Selected-Team page provenance, without disclosing private Group identities. */
export const ResourceTeamShareScopeV1Schema = z.enum(['team', 'group', 'team_and_group']);
export type ResourceTeamShareScopeV1 = z.infer<typeof ResourceTeamShareScopeV1Schema>;
export function resourceTeamShareScopeV1(input: Readonly<{ team: boolean; group: boolean }>): ResourceTeamShareScopeV1 | undefined {
  return input.team ? input.group ? 'team_and_group' : 'team' : input.group ? 'group' : undefined;
}
/** Readiness for the audience of one admitted grant. */
export const ResourceRecipientReadinessSummaryV1Schema = lazyZodSchema(() => {
  const count = z.number().check(z.int(), z.nonnegative());
  return z.strictObject({
    readyCount: count,
    pendingCount: count,
    unavailableCounts: z.strictObject({
      plain_account: count,
      encryption_setup_required: count,
      encryption_inconsistent: count,
    }),
  });
});
export type ResourceRecipientReadinessSummaryV1 = z.infer<typeof ResourceRecipientReadinessSummaryV1Schema>;

export const ResourceAccessGrantRowV1Schema = lazyZodSchema(() => z.strictObject({
  principal: PrincipalRefV1Schema,
  accessLevel: ResourceAccessLevelV1Schema,
  createdByAccountId: z.string().check(z.minLength(1)),
  createdAt: z.number().check(z.int(), z.nonnegative()),
  display: z.strictObject({ name: z.nullable(z.string()), username: z.optional(z.nullable(z.string())) }),
  /** Present only for Group principals; server text stays sealed in this projection. */
  groupName: z.optional(TeamGroupNameProjectionV1Schema),
  readiness: z.optional(ResourceRecipientReadinessSummaryV1Schema),
}));
export type ResourceAccessGrantRowV1 = z.infer<typeof ResourceAccessGrantRowV1Schema>;
export const ResourceRecipientKeyEnvelopeInputV1Schema = lazyZodSchema(() => z.strictObject({
  recipientAccountId: z.string().check(z.minLength(1)),
  encryptedDataKey: SessionDataKeyEnvelopeBytesV1Schema,
  recipientContentPublicKeyFingerprint: ContentPublicKeyFingerprintSchema,
}));
export type ResourceRecipientKeyEnvelopeInputV1 = z.infer<typeof ResourceRecipientKeyEnvelopeInputV1Schema>;
export function resourceRecipientAccountIdsAreUnique(items: readonly Readonly<{ recipientAccountId: string }>[]): boolean {
  return new Set(items.map(item => item.recipientAccountId)).size === items.length;
}
export const ResourceRecipientKeyEnvelopesV1Schema = lazyZodSchema(() => z.array(ResourceRecipientKeyEnvelopeInputV1Schema)
  .check(z.refine(resourceRecipientAccountIdsAreUnique, { message: 'Duplicate recipientAccountId' })));
export const ResourceRecipientKeyEnvelopeCommitInputV1Schema = lazyZodSchema(() => z.strictObject({
  expectedDataEncryptionKey: SessionDataKeyEnvelopeBytesV1Schema,
  recipientKeyEnvelopes: ResourceRecipientKeyEnvelopesV1Schema,
}));
export type ResourceRecipientKeyEnvelopeCommitInputV1 = z.infer<typeof ResourceRecipientKeyEnvelopeCommitInputV1Schema>;
/** The recipient proof and the locator obtained from the independently addressed Account. */
export const ResourceCurrentAccountRecipientV1Schema = lazyZodSchema(() => z.strictObject({
  signedXWingRecipient: AccountPqCurrentBindingProofSchema,
  recipientEd25519Pk: AccountPqEnrollmentFactsV1Schema.shape.ed25519Pk,
  installation: z.optional(MachineInstallationStoredBindingSchema),
}));
export type ResourceCurrentAccountRecipientV1 = z.infer<typeof ResourceCurrentAccountRecipientV1Schema>;

export const ResourceRecipientCensusRowV1Schema = lazyZodSchema(() => z.strictObject({
  recipientAccountId: z.string().check(z.minLength(1)),
  contentKey: SessionDataKeyRecipientContentKeyV1Schema,
  signedXWingRecipient: z.optional(ResourceCurrentAccountRecipientV1Schema.shape.signedXWingRecipient),
  recipientEd25519Pk: z.optional(ResourceCurrentAccountRecipientV1Schema.shape.recipientEd25519Pk),
  contentPublicKeyFingerprint: z.nullable(ContentPublicKeyFingerprintSchema),
  encryptedDataKey: z.nullable(SessionDataKeyEnvelopeBytesV1Schema),
  recipientContentPublicKeyFingerprint: z.nullable(ContentPublicKeyFingerprintSchema),
}));
export type ResourceRecipientCensusRowV1 = z.infer<typeof ResourceRecipientCensusRowV1Schema>;
export const ResourceAccessRecipientCensusV1Schema = lazyZodSchema(() => z.strictObject({
  ownerAccountId: z.string().check(z.minLength(1)),
  encryptionMode: AccountEncryptionModeSchema,
  access: ResourceCallerAccessV1Schema,
  dataEncryptionKey: z.nullable(SessionDataKeyEnvelopeBytesV1Schema),
  callerDataEncryptionKey: z.nullable(SessionDataKeyEnvelopeBytesV1Schema),
  recipients: exactAnswerPart(z.array(ResourceRecipientCensusRowV1Schema)),
}));
export type ResourceAccessRecipientCensusV1 = z.infer<typeof ResourceAccessRecipientCensusV1Schema>;

export const ResourceRecipientCensusWithProvenanceRowV1Schema = lazyZodSchema(() => z.extend(ResourceRecipientCensusRowV1Schema, {
  encryptedProvenanceDataKey: z.optional(z.nullable(SessionDataKeyEnvelopeBytesV1Schema)),
}));
export const ResourceAccessRecipientCensusWithProvenanceV1Schema = lazyZodSchema(() => z.extend(ResourceAccessRecipientCensusV1Schema, {
  provenanceDataEncryptionKey: z.optional(z.nullable(SessionDataKeyEnvelopeBytesV1Schema)),
  callerProvenanceDataEncryptionKey: z.optional(z.nullable(SessionDataKeyEnvelopeBytesV1Schema)),
  recipients: z.array(ResourceRecipientCensusWithProvenanceRowV1Schema),
}));
/** Owed census pages resume after the last candidate the server walked; the cursor is opaque to clients. */
export const ResourceOwedRecipientCensusQueryV1Schema = lazyZodSchema(() => z.strictObject({
  cursor: z.optional(z.string().check(z.minLength(1))),
}));
export const ResourceRecipientKeyEnvelopeCommitResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  appliedRecipientAccountIds: z.array(z.string().check(z.minLength(1))),
  skippedRecipientAccountIds: z.array(z.string().check(z.minLength(1))),
})));
export type ResourceRecipientKeyEnvelopeCommitResponseV1 = z.infer<typeof ResourceRecipientKeyEnvelopeCommitResponseV1Schema>;
