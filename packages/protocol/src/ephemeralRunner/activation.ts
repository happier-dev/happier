import { exactAnswerPart } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { HomeConnectionDescriptorV1Schema } from '../auth/accountDirectory.js';
import { isValidEd25519PublicKey } from '../crypto/ed25519.js';
import { MachineInstallationMlDsa65PublicKeySchema, MachineInstallationStatementSignatureSchema } from '../machines/identity/installationKeySchemas.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { ResourceCurrentAccountRecipientV1Schema } from '../teams/resourceGrantAccessV1.js';
import { RunnerArtifactIdentityV1Schema } from './runnerArtifact.js';
import { TemporaryComputerWorkspaceV1Schema } from '../sessions/authoring/temporaryComputerWorkspaceV1.js';

function encodedBytes(length: number) {
  return z.string().check(z.length(Math.ceil(length * 8 / 6)), z.refine((value) => decodeCanonicalBase64UrlFixedLength(value, length) !== null, 'Expected canonical unpadded base64url bytes'));
}

/** An Ed25519 key that only names an Account or a computer here; nothing is checked with it. */
export const RunnerPublicKeySchema = encodedBytes(32).check(z.refine((value) => {
  const bytes = decodeCanonicalBase64UrlFixedLength(value, 32);
  return bytes !== null && isValidEd25519PublicKey(bytes);
}, 'Invalid Ed25519 public key'));
export const RunnerSha256CommitmentSchema = encodedBytes(32);
/** The activation key. It signs the claim and the creator's two statements; runnerStatements.ts signs and checks them. */
export const RunnerActivationSigningPublicKeySchema = MachineInstallationMlDsa65PublicKeySchema;
export const RunnerActivationSignatureSchema = MachineInstallationStatementSignatureSchema;
/** What the package and the creator's device keep of that key: its 32-byte seed. */
export const RunnerActivationSigningPrivateKeySchema = encodedBytes(32);

// Activation bindings carry existing persisted Account/Session/Machine ids;
// the supported MySQL string identity columns are bounded to 191 characters.
export const RunnerResourceIdSchema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(191), z.refine((value) => value.trim() === value)));

export const RunnerEndpointFactsRecipientV1Schema = exactAnswerPart(lazyZodSchema(() => z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('plain'), creatorAccountId: RunnerResourceIdSchema }),
  z.strictObject({
    mode: z.literal('e2ee'),
    creatorAccountId: RunnerResourceIdSchema,
    accountSigningPublicKey: RunnerPublicKeySchema,
    /** The Account's signed current X-Wing key; each side verifies it against its own Home and Account pins. */
    accountRecipient: ResourceCurrentAccountRecipientV1Schema,
  }),
])));
export type RunnerEndpointFactsRecipientV1 = z.infer<typeof RunnerEndpointFactsRecipientV1Schema>;

const CanonicalHomeIdentitySchema = lazyZodSchema(() => z.string().check(z.refine((value) => {
  const parsed = HomeConnectionDescriptorV1Schema.shape.homeServerIdentityId.safeParse(value);
  return parsed.success && parsed.data === value;
})));

const RunnerActivationBindingFieldsV1Schema = lazyZodSchema(() => z.strictObject({
  activationId: z.string().check(z.uuid()),
  homeServerIdentityId: CanonicalHomeIdentitySchema,
  creatorAccountId: RunnerResourceIdSchema,
  creatorTokenEpoch: z.number().check(z.int(), z.nonnegative(), z.int()),
  activationExpiresAt: z.nullable(z.number().check(z.int(), z.nonnegative(), z.int())),
  workspace: TemporaryComputerWorkspaceV1Schema,
  sessionId: RunnerResourceIdSchema,
  machineId: RunnerResourceIdSchema,
  activationSigningPublicKey: RunnerActivationSigningPublicKeySchema,
  authoringCommitment: RunnerSha256CommitmentSchema,
  artifact: RunnerArtifactIdentityV1Schema,
  endpointFactsRecipient: RunnerEndpointFactsRecipientV1Schema,
}));

export const RunnerActivationBindingV1Schema = lazyZodSchema(() => RunnerActivationBindingFieldsV1Schema.check(z.refine((binding) => binding.creatorAccountId === binding.endpointFactsRecipient.creatorAccountId, 'Recipient must belong to the authenticated creator')));
export type RunnerActivationBindingV1 = z.infer<typeof RunnerActivationBindingV1Schema>;

export const RunnerActivationCreateRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  activationId: z.string().check(z.uuid()),
  draftId: RunnerResourceIdSchema,
  /** Explicit creator consent for this exact activation to retain current Team-authentication evidence. */
  authorizeUnattendedTeamAccess: z.optional(z.literal(true)),
  homeServerIdentityId: CanonicalHomeIdentitySchema,
  activationSigningPublicKey: RunnerActivationSigningPublicKeySchema,
  activationExpiresAt: z.nullable(z.number().check(z.int(), z.nonnegative(), z.int())),
  workspace: TemporaryComputerWorkspaceV1Schema,
  authoringCommitment: RunnerSha256CommitmentSchema,
  artifact: RunnerArtifactIdentityV1Schema,
  endpointFactsRecipient: RunnerEndpointFactsRecipientV1Schema,
}));
export type RunnerActivationCreateRequestV1 = z.infer<typeof RunnerActivationCreateRequestV1Schema>;

export const RunnerActivationStateV1Schema = lazyZodSchema(() => z.enum(['pending', 'claimed', 'consented', 'materialized', 'closed']));

export const RunnerActivationCloseReasonV1Schema = lazyZodSchema(() => z.enum(['canceled', 'declined', 'expired', 'revoked', 'failed']));
