import { ContentPublicKeyFingerprintSchema } from '../machines/identity/contentPublicKeyFingerprint.js';
import * as zMini from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ArtifactSavedByV1Schema, type ArtifactSavedByV1 } from './artifactSavedByV1.js';
import { ArtifactReturnedV1Schema, ReturnedCheckV1Schema, type ReturnedCheckV1 } from './artifactReturnedV1.js';
import { ArtifactCreateIdV1Schema } from './artifactIdV1.js';
import { ArtifactRecipientKeyEnvelopesV1Schema } from './artifactAccessV1.js';
import { createAnswerReadSchema, createStoredReadSchema } from '../json/storedReadSchema.js';
import { preservedBoundedNfcString } from '../strings/preservedBoundedNfcString.js';
import type { ActionExecutorContext } from '../actions/executor/types.js';
import { readInitiatingActionCallerV1 } from '../actions/invocationAuthority.js';
import { ArtifactStoredKindV1Schema } from './artifactKindV1.js';
import { ArtifactOwnerV1Schema } from './artifactOwnerV1.js';
import { BinaryBlobAccountEncryptionStageV1Schema, BinaryBlobContentKindV1Schema, BinaryBlobReferenceV1Schema, BinaryBlobStoredContentV1Schema } from '../storage/binaryBlobV1.js';
import { CanvasEditAcceptTransportInputV1Schema, CanvasEditPreparationV1Schema } from './artifactCollaborationV1.js';

export {
  ArtifactSavedByPersonV1Schema,
  ArtifactSavedByV1Schema,
  type ArtifactSavedByPersonV1,
  type ArtifactSavedByV1,
} from './artifactSavedByV1.js';

/** Sensitive file metadata stays inside the ordinary Artifact body envelope. */
export const ArtifactBlobReferenceV1Schema = BinaryBlobReferenceV1Schema;
export type ArtifactBlobReferenceV1 = z.infer<typeof ArtifactBlobReferenceV1Schema>;
export const ArtifactBodyV1Schema = lazyZodSchema(() => z.union([z.string(), ArtifactBlobReferenceV1Schema]));
export type ArtifactBodyV1 = z.infer<typeof ArtifactBodyV1Schema>;

/** Host-admitted workspace identity belongs to private revision custody, not public preview content. */
const workspaceSourceFile = {
  machineId: preservedBoundedNfcString(191, 'Machine ids'),
  path: z.string().check(z.minLength(1)),
  sha: z.string().check(z.regex(/^[a-f0-9]{64}$/)),
};
export const ArtifactWorkspaceSourceV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...workspaceSourceFile,
    sessionId: preservedBoundedNfcString(191, 'Session ids'),
    runId: zMini.optional(preservedBoundedNfcString(191, 'Run ids')) }),
  z.strictObject({ ...workspaceSourceFile, rootPath: z.string().check(z.minLength(1)) }),
]));
export type ArtifactWorkspaceSourceV1 = z.infer<typeof ArtifactWorkspaceSourceV1Schema>;
/**
 * What an Agent reads beside `artifact_source_forbidden` when the file, not the request, is the reason.
 * The same code also answers a wrong Session or an Action that isn't offered; those keep the bare code.
 */
export const ARTIFACT_SOURCE_OUTSIDE_FOLDER_ERROR_V1 = 'Only files inside the working folder can be saved, and not through a link. Copy the file into that folder and save it from there.';
export const ArtifactRevisionProvenanceV1Schema = lazyZodSchema(() => z.strictObject({
  savedBy: z.optional(ArtifactSavedByV1Schema),
  skillCreator: z.optional(ArtifactSavedByV1Schema),
  source: z.optional(ArtifactWorkspaceSourceV1Schema),
  returned: z.optional(ArtifactReturnedV1Schema),
  projectKey: z.optional(z.string().check(z.minLength(1))),
  projectSourceId: z.optional(z.string().check(z.minLength(1))),
  /** The previous picture may still be embedded in the binary contents of this version. */
  previousPictureMayRemain: z.optional(z.literal(true)),
  restoredFromBodyVersion: z.optional(z.number().check(z.int(), z.positive(), z.int())),
  /** What this version's maker checked, in their words. Naming checks again for the same version replaces all of them. */
  checks: z.optional(z.strictObject({
    by: ArtifactSavedByV1Schema,
    at: z.int().check(z.nonnegative()),
    items: z.array(ReturnedCheckV1Schema),
  })),
}));
export type ArtifactRevisionProvenanceV1 = z.infer<typeof ArtifactRevisionProvenanceV1Schema>;
/** `by` is the admitted caller, never something the input says. */
export function recordArtifactVersionChecksV1(provenance: ArtifactRevisionProvenanceV1, checks: readonly ReturnedCheckV1[] | undefined,
  by: ArtifactSavedByV1 | null | undefined, at: number): ArtifactRevisionProvenanceV1 {
  if (checks === undefined || !by) return provenance;
  const { checks: _earlier, ...version } = provenance;
  return checks.length ? { ...version, checks: { by, at, items: [...checks] } } : version;
}
/** Separate owner/grant envelope, bound to the exact Artifact body revision. */
export const ArtifactPrivateRevisionMetadataV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), artifactId: preservedBoundedNfcString(191, 'Artifact ids'),
  bodyVersion: z.number().check(z.int(), z.nonnegative(), z.int()),
  provenance: ArtifactRevisionProvenanceV1Schema,
}));
export type ArtifactPrivateRevisionMetadataV1 = z.infer<typeof ArtifactPrivateRevisionMetadataV1Schema>;
export const ArtifactPrivateRevisionMetadataV1StoredSchema = createStoredReadSchema(ArtifactPrivateRevisionMetadataV1Schema);

export const ArtifactBodyEnvelopeV1Schema = lazyZodSchema(() => z.strictObject({
  body: z.nullable(ArtifactBodyV1Schema),
}));
export type ArtifactBodyEnvelopeV1 = z.infer<typeof ArtifactBodyEnvelopeV1Schema>;
export const ArtifactBodyEnvelopeV1StoredSchema = createStoredReadSchema(ArtifactBodyEnvelopeV1Schema);

export type ArtifactBodyEditionFactsV1 = Pick<ArtifactRevisionProvenanceV1, 'previousPictureMayRemain'>;

export function readArtifactBodyEditionFactsV1(edition?: ArtifactBodyEditionFactsV1 | null): ArtifactBodyEditionFactsV1 {
  return edition?.previousPictureMayRemain ? { previousPictureMayRemain: true } : {};
}

export function createArtifactBodyEnvelopeV1(body: ArtifactBodyV1 | null): ArtifactBodyEnvelopeV1 {
  return { body };
}

/** Host-admitted caller context, never caller-authored document metadata, supplies new attribution. */
export function artifactSavedByFromActionContextV1(caller?: ActionExecutorContext): ArtifactSavedByV1 | undefined {
  return artifactWriteAttributionFromActionContextV1(caller).savedBy;
}

/** Resolve write authority and provenance from the same admitted effect. */
export function artifactWriteAttributionFromActionContextV1(caller?: ActionExecutorContext, contentUpdate = false): Readonly<{
  authorityCeiling?: 'account_automation';
  savedBy?: ArtifactSavedByV1;
}> {
  if (!caller) return {};
  const authorityCeiling = artifactWriteAuthorityCeilingFromActionContextV1(caller, contentUpdate);
  // Approved replay runs on the deciding surface, but the admitted proposal remains its author.
  const origin = caller.approvedActionReplay?.origin;
  const accountId = origin?.accountId ?? caller.runtimeAccountId;
  if (!accountId) return { authorityCeiling };
  const author = origin?.caller ?? caller.actionCaller;
  const sessionId = author?.kind === 'session' ? author.sessionId : origin?.sessionId ?? caller.defaultSessionId;
  const surface = origin?.surface ?? caller.surface;
  if (contentUpdate && caller.presentUserArtifactUpdate && !origin) {
    return { authorityCeiling, savedBy: ArtifactSavedByV1Schema.parse({ kind: 'person', accountId }) };
  }
  if (authorityCeiling) {
    return { authorityCeiling, savedBy: ArtifactSavedByV1Schema.parse({ kind: 'agent', accountId, ...(sessionId ? { sessionId } : {}) }) };
  }
  // An automation context with no ceiling is the admitted person’s mounted content update.
  if (caller.authority === 'account_automation' || (caller.authority === 'present_user'
    && (!author || author.kind === 'host') && (surface === 'ui' || surface === 'cli' || surface === 'voice'))) {
    return { savedBy: ArtifactSavedByV1Schema.parse({ kind: 'person', accountId }) };
  }
  return {};
}

/** Preserve the admitted automation ceiling when the effect travels on an Account bearer. */
export function artifactWriteAuthorityCeilingFromActionContextV1(
  caller: ActionExecutorContext,
  contentUpdate = false,
): 'account_automation' | undefined {
  const origin = caller.approvedActionReplay?.origin;
  const author = origin?.caller ?? caller.actionCaller;
  const surface = origin?.surface ?? caller.surface;
  if (surface === 'agent' || surface === 'mcp'
    || author?.kind === 'session' || author?.kind === 'workflowRun' || author?.kind === 'automationRun'
    || caller.sessionInputSource || caller.causalPermissionAuthority || caller.rpcSessionAuthorization) {
    return 'account_automation';
  }
  if (caller.authority !== 'account_automation') return;
  const pluginCaller = caller.actionCaller;
  if (contentUpdate && caller.mountedHostedUiEffect && caller.surface === 'plugin' && pluginCaller?.kind === 'plugin'
    && !caller.approvedActionReplay && !caller.foreignPage && !caller.callerSurface
    && (pluginCaller.originSurface === undefined || pluginCaller.originSurface === 'ui')) {
    const initiator = readInitiatingActionCallerV1(pluginCaller);
    if (initiator?.kind === 'host' || initiator?.kind === 'plugin') {
      // The active mount admitted this content update. Home still verifies the actual credential and Edit grant.
      return;
    }
  }
  return 'account_automation';
}

/** Mode is explicit before any binary opening or disclosure. Payloads use standard base64. */
export const ArtifactBlobStoredContentV1Schema = BinaryBlobStoredContentV1Schema;
export type ArtifactBlobStoredContentV1 = z.infer<typeof ArtifactBlobStoredContentV1Schema>;
/** Signed conversion directives identify staged bytes rather than carrying them inline. */
export const ArtifactBlobAccountEncryptionStageV1Schema = BinaryBlobAccountEncryptionStageV1Schema;
export type ArtifactBlobAccountEncryptionStageV1 = z.infer<typeof ArtifactBlobAccountEncryptionStageV1Schema>;
export const DesignCoverBodyVersionV1Schema = z.number().check(z.int(), z.positive(), z.maximum(Number.MAX_SAFE_INTEGER));
const designCoverAddress = {
  artifactId: z.string().check(z.minLength(1)),
  bodyVersion: DesignCoverBodyVersionV1Schema,
};
export const DesignCoverAddressV1Schema = lazyZodSchema(() => z.strictObject(designCoverAddress));
export const DesignCoverPictureV1Schema = lazyZodSchema(() => z.strictObject({
  ...designCoverAddress,
  jpeg: z.base64().check(z.minLength(1)),
  aspects: z.array(z.number().check(z.positive())).check(z.minLength(1)),
  frameCount: z.number().check(z.int(), z.nonnegative()),
}));
export type DesignCoverAddressV1 = z.infer<typeof DesignCoverAddressV1Schema>;
export type DesignCoverPictureV1 = z.infer<typeof DesignCoverPictureV1Schema>;

const designCoverStoredReadSchema = createStoredReadSchema(DesignCoverPictureV1Schema);

export function readBoundDesignCoverV1(value: unknown, address: DesignCoverAddressV1): DesignCoverPictureV1 | null {
  const picture = designCoverStoredReadSchema.safeParse(value);
  return picture.success && picture.data.artifactId === address.artifactId && picture.data.bodyVersion === address.bodyVersion
    ? picture.data : null;
}
export const DesignCoverReadResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  content: ArtifactBlobStoredContentV1Schema,
  dataEncryptionKey: z.string(),
})));
const uploadIdentity = {
  artifactId: z.string().check(z.minLength(1)), blobId: z.string().check(z.uuid()), t: BinaryBlobContentKindV1Schema,
  sizeBytes: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
};
/** Destination metadata stays small; file bytes use the finite-transfer chunk owner. */
export const ArtifactBlobUploadInitV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('create'), ...uploadIdentity, artifactId: ArtifactCreateIdV1Schema,
    /** Omitted keeps the authenticated Account as the owner. */
    owner: z.optional(ArtifactOwnerV1Schema),
    recipientKeyEnvelopes: z.optional(ArtifactRecipientKeyEnvelopesV1Schema),
    artifactKind: z.optional(ArtifactStoredKindV1Schema),
    header: z.string(), body: z.string(), dataEncryptionKey: z.string(),
    provenance: z.optional(z.nullable(z.string())), provenanceDataEncryptionKey: z.optional(z.nullable(z.string())),
    expectedOwnerContentPublicKeyFingerprint: z.optional(ContentPublicKeyFingerprintSchema) }),
  z.strictObject({ kind: z.literal('update'), ...uploadIdentity,
    updateOperationId: z.optional(z.string().check(z.uuid())),
    artifactKind: z.optional(ArtifactStoredKindV1Schema),
    header: z.optional(z.string()), expectedHeaderVersion: z.optional(z.number().check(z.int(), z.nonnegative())),
    body: z.string(), expectedBodyVersion: z.number().check(z.int(), z.nonnegative()),
    provenance: z.optional(z.nullable(z.string())), provenanceDataEncryptionKey: z.optional(z.nullable(z.string())),
    expectedOwnerContentPublicKeyFingerprint: z.optional(ContentPublicKeyFingerprintSchema) }),
  z.strictObject({ kind: z.literal('design-cover'), ...uploadIdentity, bodyVersion: DesignCoverBodyVersionV1Schema }),
  z.strictObject({ kind: z.literal('encryption-conversion'), ...uploadIdentity, artifactId: ArtifactCreateIdV1Schema }),
  z.strictObject({ ...CanvasEditAcceptTransportInputV1Schema.shape, kind: z.literal('canvas-proposal-accept'), ...uploadIdentity,
    preparation: CanvasEditPreparationV1Schema }).check(z.refine(
    input => input.artifactId === input.preparation.canvas.ref.artifactId, 'Blob destination must match the proposal preparation')),
]));
export type ArtifactBlobUploadInitV1 = z.infer<typeof ArtifactBlobUploadInitV1Schema>;
export const ArtifactBlobWriteV1Schema = lazyZodSchema(() => z.strictObject({
  blobId: z.string().check(z.uuid()), content: z.optional(ArtifactBlobStoredContentV1Schema),
}));
export type ArtifactBlobWriteV1 = z.infer<typeof ArtifactBlobWriteV1Schema>;
export const ArtifactBlobReadResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.required(ArtifactBlobWriteV1Schema, { content: true })));
export type ArtifactBlobReadResponseV1 = z.infer<typeof ArtifactBlobReadResponseV1Schema>;
