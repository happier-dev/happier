import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import tweetnacl from 'tweetnacl';

import { DiscussionParticipantLaunchReservationV1Schema, type DiscussionParticipantLaunchReservationV1 } from '../discussions/modelParticipantLaunch.js';
import { ServiceDatabaseFindingStartV1Schema, type ServiceDatabaseFindingStartV1 } from '../automations/serviceDatabaseFindingEvidenceV1.js';
import { isServiceDatabaseFindingStartActionIdV1 } from '../local/services/actionIdsV1.js';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, LOCAL_SERVICE_DATABASE_FINDING_REPLACE_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from './actionIds.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { projectExternalActionBrowserSessionIdV1 } from './executor/browser.js';
import { projectWorkspaceSyncAdmissionInputV1, projectSessionStartCopyAdmissionInputV1 } from '../workspaces/workspaceSyncAdmissionV1.js';
import { MachineServiceLogsResourceContinuationV1Schema, MachineServiceLogsGenerationV1Schema } from '../daemon/machineServiceLogsResource.js';
import { z } from '../zodRuntimePolicy.js';

import { accountApiTokenCanonicalBytesSchema, ApiTokenChildStatementStringV1Schema } from '../auth/accountApiTokenCredentialV1.js';
import { EncryptedAccountApiTokenCredentialV1Schema } from '../auth/accountApiTokens.js';
import { isApiTokenChildGrantWithinOwnersV1, readUnverifiedApiTokenChildStatementAboutV1, readUnverifiedApiTokenChildStatementV1, verifyApiTokenChildStatementV1, withApiTokenApprovalSettingsV1 } from '../auth/apiTokenChildStatementV1.js';
import { readApiTokenKeylessSessionStatusTargetV1 } from '../auth/apiTokenGrant.js';
import { SESSION_STATUS_GET_ACTION_ID_V1 } from './actionIds.js';
import type { ApiTokenGrantV1 } from '../auth/apiTokenGrantSchemaV1.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { deriveApiTokenCallProofKeyV1, deriveChildApiTokenSecretV1, deriveLimitedApiTokenSecretV1 } from '../crypto/keyDerivation.js';
import { EmbedSessionRecipientBindingSchema } from '../embed/embedSessionRecipientBindingSchemasV1.js';
import { isSameApiTokenGrantV1, readUnverifiedEmbedSessionRecipientBindingV2, verifyEmbedSessionRecipientBindingV2 } from '../embed/embedSessionRecipientBindingV2.js';
import { sealAdmittedMachineInstallationDataKeyEnvelopeV1 } from '../machines/identity/machineInstallationDataKeyV1.js';
import {
  admitAccountWritePolicy, assertAccountScopedLegacyWriteMaterial, openAccountScopedBlobCiphertext, resolveAccountContentSecretKey, sealExternalActionTransportCiphertext,
  type AccountScopedContentCryptoMaterial, type AccountScopedWriteRule, type AdmittedAccountWritePolicy,
} from '../crypto/accountScopedCipher.js';
import {
  ACCOUNT_SCOPED_BLOB_V1_PREFIX_BYTES, ACCOUNT_SCOPED_BLOB_V2_PREFIX, ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES, ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES,
  getAccountScopedBlobKindByte, readAccountScopedCiphertextKindByte,
} from '../crypto/accountScopedCipherEnvelope.js';
import { decodeBase64, encodeBase64, readCanonicalPaddedBase64DecodedLength } from '../crypto/base64.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { projectNativeJsonValueForTransport, StrictJsonValueSchema, sameStrictJsonValue } from '../json/strictJsonValue.js';
import { measurePluginJsonUtf8Bytes, measureSerializedValidatedStrictPluginJsonUtf8Bytes } from '../plugins/contributions/strictJsonValue.js';
import { RequestPluginChangesV1Schema, type RequestPluginChangesV1 } from '../plugins/data/requestPluginDataV1.js';
import { PrivateMountedSelectedActionInputV1Schema } from '../plugins/ui/selectedActionInput.js';
import type { ExternalActionRequesterInvocationV1 } from '../sessions/creation/sessionRequesterBootstrapV1.js';
import type { ActionExecuteResult } from './actionExecutionResult.js';
import { projectDeploymentReadAdmissionV1 } from '../deployments/deploymentReadAdmissionV1.js';
import { projectDeploymentPreparationAdmissionV1 } from '../deployments/deploymentPreparationAdmissionV1.js';
import { projectDeploymentNativeAdmissionV1 } from '../deployments/deploymentCandidatePublicationV1.js';
import { projectRegistryAppUpdateAdmissionV1 } from '../registries/registryAppUpdateAdmissionV1.js';
import {
  ExternalActionWorkflowPreparationV1Schema, projectExternalActionWorkflowPreparationTargetV1,
  ExternalActionTargetV1Schema,
  projectExternalActionPresetPreparationEnvelopeAdmissionV1, projectExternalSessionCloudActionScopeV1,
  ExternalActionExecutionResultV1Schema, ExternalActionRequestEnvelopeV1Schema, ExternalActionRequestEnvelopeV2Schema,
  ExternalActionResponseEnvelopeV2Schema, EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES,
  EXTERNAL_ACTION_ENCRYPTED_REQUEST_PLAINTEXT_MAX_BYTES_V2,
  EXTERNAL_ACTION_ENCRYPTED_RESPONSE_PLAINTEXT_MAX_BYTES_V2,
  EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
  prepareExternalActionResponseEnvelopeV1, readExternalActionResponseExecutionV1, isExternalActionRequestWithinLimit,
  externalActionTargetsEqualV1,
  projectExternalActionPendingResetStartAdmissionV1,
  projectExternalActionPendingResetStartSessionDigestV1,
  projectExternalActionRunNowIdempotencyKeyV1,
  projectExternalActionApprovalDecisionAdmissionV1,
  projectExternalActionManagedAdmissionV1,
  projectExternalActionDiscussionEnvelopeOperandsV1,
  projectExternalActionTeamQuotaEnvelopeResourceIdV1,
  projectExternalActionTeamQuotaResourceIdV1,
  projectExternalActionSessionDirectTeamModelV1,
  projectExternalActionDiscussionOperandsV1,
  projectExternalActionReviewApplyReviewIdV1,
  projectExternalActionRunNowAutomationIdV1,
  projectExternalActionSessionBatchEnvelopeOperandsV1,
  projectExternalActionSessionBatchOperandsV1,
  projectExternalActionDeploymentLinkEnvironmentIdV1,
  projectExternalActionDeploymentLinkReplacementV1,
  projectExternalActionDeploymentMetadataEnvironmentIdV1,
  projectExternalActionDeploymentMetadataReceiptIdV1, projectExternalActionDeploymentStopReceiptV1,
  projectExternalActionProjectSessionDefaultsAdmissionV1,
  projectExternalActionQuietReportHomeReadV1,
  projectExternalActionProjectSourceCheckoutIdV1,
  projectExternalActionProjectSourceSetupReadV1,
  projectExternalActionReviewDocumentSubjectV1,
  projectExternalActionInPlaceWorkspaceIdV1,
  projectExternalActionGitHubAppCloneSelectionV1,
  projectExternalActionTerminalSessionEnvelopeIdV1,
  projectExternalActionContributedActionV1,
  projectExternalActionDesignBuildArtifactIdV1,
  projectExternalActionReviewCommentPublicationSelectionV1,
  type ExternalActionRequestEnvelopeV2, type ExternalActionResponseEnvelopeV2, type ExternalActionTargetV1,
  type PreparedExternalActionResponseEnvelope,
} from './externalActionApi.js';

import { AccountBindingSchema, ApiTokenBindingSchema, type ExternalActionEncryptionBindingV2 } from './externalActionRetainedWorkflow.js';
export {
  ExternalActionRetainedWorkflowRootV1Schema, projectExternalActionEncryptionBindingV2,
  type ExternalActionEncryptionBindingV2, type ExternalActionRetainedWorkflowRootV1,
} from './externalActionRetainedWorkflow.js';

/** Same-token encryption-only material; never a bearer or a Home-readable projection. */
const ApiTokenContentAccessSchema = lazyZodSchema(() => z.strictObject({
  contentPublicKey: EncryptedAccountApiTokenCredentialV1Schema.shape.contentPublicKey,
  wrappingSecret: EncryptedAccountApiTokenCredentialV1Schema.shape.wrappingSecret,
}));
export type ExternalActionApiTokenContentAccessV2 = Readonly<z.infer<typeof ApiTokenContentAccessSchema>>;

/** A limited token's own proof: what the owner lets it do, the Session key it holds, and its keyed hash over the call. */
const LimitedApiTokenProofSchema = lazyZodSchema(() => z.strictObject({
  binding: EmbedSessionRecipientBindingSchema,
  /** Only on a token made by another token: what its maker stated about it. `binding` is then about the maker. */
  child: z.optional(ApiTokenChildStatementStringV1Schema),
  sessionDataKey: z.optional(accountApiTokenCanonicalBytesSchema(32, 'base64url')),
  signedAt: z.iso.datetime(),
  mac: accountApiTokenCanonicalBytesSchema(32, 'base64url'),
}));
/** Over the whole call without `mac` itself. */
function computeLimitedApiTokenMac(payload: Readonly<Record<string, unknown>>, tokenSecret: Uint8Array): Uint8Array {
  const key = deriveApiTokenCallProofKeyV1(tokenSecret);
  try {
    return hmac(sha256, key, new TextEncoder().encode(
      createCanonicalJsonSigningInput({ domain: 'happier:limited-api-token-request:v1', payload })));
  } finally { key.fill(0); }
}

/** Content that belongs to a call but not to its input. An own encrypted call seals it with the input. */
const InvocationContentSchema = lazyZodSchema(() => z.strictObject({
  selectedActionInput: z.optional(PrivateMountedSelectedActionInputV1Schema),
  reviewedDeploymentInput: z.optional(StrictJsonValueSchema),
}));
export type ExternalActionInvocationContentV1 = Readonly<z.infer<typeof InvocationContentSchema>>;

/** The facts of a call, and its content if it has any. */
export function splitExternalActionInvocationContentV1(source: ExternalActionRequesterInvocationV1):
  Readonly<{ invocation: ExternalActionRequesterInvocationV1; content?: ExternalActionInvocationContentV1 }> {
  const { selectedActionInput, ...invocation } = source;
  const { reviewedDeploymentInput, ...presentUserConfirmation } = source.presentUserConfirmation ?? {};
  if (selectedActionInput === undefined && reviewedDeploymentInput === undefined) return { invocation: source };
  return {
    invocation: { ...invocation, ...(source.presentUserConfirmation
      ? { presentUserConfirmation: presentUserConfirmation as typeof source.presentUserConfirmation } : {}) },
    content: { ...(selectedActionInput === undefined ? {} : { selectedActionInput }),
      ...(reviewedDeploymentInput === undefined ? {} : { reviewedDeploymentInput }) },
  };
}

/** Null when the call has no confirmation that the reviewed input could belong to. */
export function joinExternalActionInvocationContentV1(
  invocation: ExternalActionRequesterInvocationV1, content: ExternalActionInvocationContentV1,
): ExternalActionRequesterInvocationV1 | null {
  const { selectedActionInput, reviewedDeploymentInput } = content;
  const { presentUserConfirmation } = invocation;
  if (reviewedDeploymentInput !== undefined && !presentUserConfirmation) return null;
  return { ...invocation, ...(selectedActionInput === undefined ? {} : { selectedActionInput }),
    ...(reviewedDeploymentInput === undefined || !presentUserConfirmation ? {}
      : { presentUserConfirmation: { ...presentUserConfirmation, reviewedDeploymentInput } }) };
}

const requestShape = () => ({
  v: z.literal(2), direction: z.literal('request'), input: StrictJsonValueSchema,
  workflowPreparation: z.optional(ExternalActionWorkflowPreparationV1Schema),
  resourceContinuation: z.optional(MachineServiceLogsResourceContinuationV1Schema),
  machineServiceLogsGeneration: z.optional(MachineServiceLogsGenerationV1Schema),
  registryThemeContent: ExternalActionRequestEnvelopeV1Schema.shape.registryThemeContent,
  selectedActionInputDigest: ExternalActionRequestEnvelopeV1Schema.shape.selectedActionInputDigest,
  invocationContent: z.optional(InvocationContentSchema),
  reservedDiscussionParticipantLaunch: z.optional(DiscussionParticipantLaunchReservationV1Schema),
  serviceDatabaseFinding: z.optional(ServiceDatabaseFindingStartV1Schema),
});
const RequestSchema = lazyZodSchema(() => z.union([
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ApiTokenBindingSchema, { ...requestShape(), apiTokenContentAccess: z.optional(ApiTokenContentAccessSchema), limitedApiToken: z.optional(LimitedApiTokenProofSchema) })), (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AccountBindingSchema, requestShape())),
]).check(z.superRefine((value, context) => {
  if (value.reservedDiscussionParticipantLaunch && (value.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1
    || value.target.kind !== 'machine' || 'credentialId' in value)) {
    context.addIssue({ code: 'custom', path: ['reservedDiscussionParticipantLaunch'], message: 'Discussion reservation requires an Account Session Start on a Machine' });
  }
  if (value.serviceDatabaseFinding && (value.target.kind !== 'machine' || 'credentialId' in value
    || (!isServiceDatabaseFindingStartActionIdV1(value.actionId)
      && value.actionId !== LOCAL_SERVICE_DATABASE_FINDING_REPLACE_ACTION_ID_V1 && (value.actionId !== APPROVAL_REQUEST_DECIDE_ACTION_ID_V1
      || !value.input || typeof value.input !== 'object' || !('openedAsk' in value.input)
      || !('decision' in value.input) || value.input.decision !== 'approve')))) {
    context.addIssue({ code: 'custom', path: ['serviceDatabaseFinding'], message: 'Finding material requires a machine Service Start' });
  }
  if (!value.workflowPreparation) return;
  const expected = projectExternalActionWorkflowPreparationTargetV1(value.workflowPreparation);
  if (!expected || !externalActionTargetsEqualV1(expected, value.target)) {
    context.addIssue({ code: 'custom', path: ['workflowPreparation'], message: 'Workflow preparation target mismatch' });
  }
})));
const responseShape = () => ({
  v: z.literal(2), direction: z.literal('response'),
  executedMachineId: ExternalActionTargetV1Schema._zod.def.options[0].shape.machineId,
  requestPayloadDigest: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u), z.refine((value) => (
    encodeBase64(decodeBase64(value, 'base64url'), 'base64url') === value
  ))),
  execution: ExternalActionExecutionResultV1Schema,
  /** What plugins changed there of the person's saved data; their App saves it, also after a failure. */
  pluginChanges: z.optional(z.array(RequestPluginChangesV1Schema)),
});
const ResponseSchema = lazyZodSchema(() => z.union([
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ApiTokenBindingSchema, responseShape())), (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AccountBindingSchema, responseShape())),
]));

/** The predecessor frame needs the Account data key; the current frame needs the Account content root. */
export type ExternalActionEncryptionMaterialV2 = Extract<AccountScopedContentCryptoMaterial, Readonly<{ type: 'dataKey' | 'contentRoot' }>>;
type Material = ExternalActionEncryptionMaterialV2;

export type ExternalActionInvocationMaterialV2 = Readonly<{ type: 'dataKey'; machineKey: Uint8Array }>;

/**
 * Another person's installation gets an encrypted Action under a one-request key, never under an Account key. This
 * doesn't ask whether the Account is enrolled: that answer comes from the Home.
 */
export function usesRecipientSealedExternalActionTransportV2(input: Readonly<{
  foreignCustodian: boolean;
  accountEncryptionMode: 'plain' | 'e2ee';
}>): boolean {
  return input.foreignCustodian && input.accountEncryptionMode === 'e2ee';
}

export function prepareRecipientSealedExternalActionTransportV2(
  input: Parameters<typeof usesRecipientSealedExternalActionTransportV2>[0],
  randomBytes: (length: number) => Uint8Array,
): Readonly<{ material: ExternalActionInvocationMaterialV2; writePolicy: 'invocation' }> | undefined {
  if (!usesRecipientSealedExternalActionTransportV2(input)) return undefined;
  return { material: { type: 'dataKey', machineKey: randomBytes(32) }, writePolicy: 'invocation' };
}

/** Projects admitted Account material onto the transport: a legacy credential seals with its Account data key. */
export function projectExternalActionAccountMaterialV2(material: AccountScopedContentCryptoMaterial): ExternalActionEncryptionMaterialV2 {
  if (material.type !== 'legacy') return material;
  return { type: 'dataKey', machineKey: resolveAccountContentSecretKey(material),
    ...(material.contentRoot ? { contentRoot: material.contentRoot } : {}),
    ...(material.legacyContentKey ? { predecessorReadOnly: true as const } : {}) };
}
type RequestSealOptions = Readonly<{
  material: Material;
  writePolicy: AdmittedAccountWritePolicy | 'invocation' | Readonly<{ requestCiphertext: string }>;
  randomBytes: (length: number) => Uint8Array;
}>;
type ResponseSealOptions = Readonly<{ material: Material; randomBytes: (length: number) => Uint8Array }>;
type MachineRuntimeDemandProjector = (actionId: string, input: unknown, target: ExternalActionTargetV1) => 'required' | undefined;
const kind = 'external_action_transport' as const;

function matches(actual: ExternalActionEncryptionBindingV2, expected: ExternalActionEncryptionBindingV2): boolean {
  return actual.serverIdentityId === expected.serverIdentityId
    && actual.accountId === expected.accountId
    && ('authentication' in actual
      ? 'authentication' in expected && actual.authentication.kind === expected.authentication.kind
        && actual.authentication.tokenEpoch === expected.authentication.tokenEpoch
      : 'credentialId' in expected && actual.credentialId === expected.credentialId)
    && actual.actionId === expected.actionId && actual.requestId === expected.requestId
    && externalActionTargetsEqualV1(actual.target, expected.target);
}

function frameOf(ciphertext: string): AccountScopedWriteRule {
  return ciphertext.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX) ? 'current' : 'predecessor';
}

export function isExternalActionInvocationTransportFrameV2(
  ciphertext: string, writeRule: AccountScopedWriteRule = 'predecessor',
): boolean {
  return frameOf(ciphertext) === writeRule
    && readAccountScopedCiphertextKindByte(ciphertext, 'canonical') === getAccountScopedBlobKindByte(kind);
}

/** A reply keeps the frame of its request, also when the Account switches its write rule in between. */
export function isExternalActionResponseInRequestFrameV2(requestCiphertext: string, responseCiphertext: string): boolean {
  return isExternalActionInvocationTransportFrameV2(responseCiphertext, frameOf(requestCiphertext));
}

/** After a successful request open, check that its authenticated frame can also carry a reply. */
export function assertExternalActionResponseSealMaterialV2(request: ExternalActionRequestEnvelopeV2, material: Material): void {
  if (frameOf(request.payload.c) === 'predecessor') assertAccountScopedLegacyWriteMaterial(material);
}

function open(ciphertext: string, material: Material, maximumPlaintextBytes: number): unknown {
  const frame = frameOf(ciphertext);
  if (frame === 'predecessor' && (material.type !== 'dataKey' || material.machineKey.length !== 32)) return null;
  const bytes = readCanonicalPaddedBase64DecodedLength(frame === 'current' ? ciphertext.slice(ACCOUNT_SCOPED_BLOB_V2_PREFIX.length) : ciphertext);
  if (bytes === null || bytes > maximumPlaintextBytes
    + ACCOUNT_SCOPED_BLOB_V1_PREFIX_BYTES + ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES + ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES) return null;
  const opened = openAccountScopedBlobCiphertext({ kind, material, ciphertext });
  return opened?.format === (frame === 'current' ? 'account_scoped_v2' : 'account_scoped_v1') && opened.kindTag === 'canonical' ? opened.value : null;
}

/** An Action's already authenticated, invocation-only material carries its finite callbacks. */
export function createExternalActionContinuationCipherV2(
  request: ExternalActionRequestEnvelopeV2, material: ExternalActionInvocationMaterialV2, randomBytes: (length: number) => Uint8Array,
) {
  const shape = z.strictObject({ direction: z.literal('continuation'), payload: StrictJsonValueSchema });
  return {
    encryptRaw: async (value: unknown) => sealExternalActionTransportCiphertext({
      material, payload: { direction: 'continuation', payload: projectNativeJsonValueForTransport(value) }, randomBytes,
      framing: { requestCiphertext: request.payload.c },
    }),
    decryptRaw: async (ciphertext: string) => {
      if (!isExternalActionResponseInRequestFrameV2(request.payload.c, ciphertext)) return null;
      const decoded = shape.safeParse(open(ciphertext, material, EXTERNAL_ACTION_ENCRYPTED_RESPONSE_PLAINTEXT_MAX_BYTES_V2));
      return decoded.success ? decoded.data.payload : null;
    },
  };
}

/** Retain key evidence in the request frame without projecting it as executable operands. */
export function sealExternalActionApprovalKeyEvidenceV2(params: RequestSealOptions & Readonly<{
  binding: ExternalActionEncryptionBindingV2;
  evidence: unknown;
}>): ExternalActionRequestEnvelopeV2 {
  const payload = RequestSchema.parse({ ...params.binding, v: 2, direction: 'request',
    input: projectNativeJsonValueForTransport(params.evidence) });
  return ExternalActionRequestEnvelopeV2Schema.parse({ v: 2, requestId: payload.requestId, target: payload.target,
    payload: { t: 'encrypted', c: sealExternalActionTransportCiphertext({
      material: params.material, framing: params.writePolicy, payload, randomBytes: params.randomBytes,
    }) } });
}

/** Read private key evidence against the root. The approval owner checks the expected evidence value. */
export function openExternalActionApprovalKeyEvidenceV2(params: Readonly<{
  envelope: ExternalActionRequestEnvelopeV2;
  binding: ExternalActionEncryptionBindingV2;
  material: Material;
}>): Readonly<{ input: z.infer<typeof StrictJsonValueSchema> }> | null {
  const { envelope, binding, material } = params;
  if (envelope.requestId !== binding.requestId || !envelope.target
    || !externalActionTargetsEqualV1(envelope.target, binding.target)) return null;
  const decoded = RequestSchema.safeParse(open(envelope.payload.c, material, EXTERNAL_ACTION_ENCRYPTED_REQUEST_PLAINTEXT_MAX_BYTES_V2));
  if (!decoded.success || !matches(decoded.data, binding)
    || 'limitedApiToken' in decoded.data && decoded.data.limitedApiToken) return null;
  return { input: decoded.data.input };
}

export function sealExternalActionRequestV2(params: RequestSealOptions & Readonly<{
  binding: ExternalActionEncryptionBindingV2; input: unknown;
  workflowPreparation?: z.infer<typeof ExternalActionWorkflowPreparationV1Schema>;
  projectMachineRuntimeDemand: MachineRuntimeDemandProjector;
  resourceContinuation?: z.infer<typeof MachineServiceLogsResourceContinuationV1Schema>;
  machineServiceLogsGeneration?: z.infer<typeof MachineServiceLogsGenerationV1Schema>;
  registryThemeContent?: z.infer<typeof ExternalActionRequestEnvelopeV1Schema>['registryThemeContent'];
  apiTokenContentAccess?: ExternalActionApiTokenContentAccessV2;
  sessionSpawnAdmission?: ExternalActionRequestEnvelopeV2['sessionSpawnAdmission'];
  sessionSpawnFirstInputCreationTag?: ExternalActionRequestEnvelopeV2['sessionSpawnFirstInputCreationTag'];
  pluginInvocation?: ExternalActionRequestEnvelopeV2['pluginInvocation'];
  selectedActionInputDigest?: z.infer<typeof ExternalActionRequestEnvelopeV1Schema>['selectedActionInputDigest'];
  invocationContent?: ExternalActionInvocationContentV1;
  reservedDiscussionParticipantLaunch?: DiscussionParticipantLaunchReservationV1;
  serviceDatabaseFinding?: ServiceDatabaseFindingStartV1;
  limitedApiToken?: Omit<z.infer<typeof LimitedApiTokenProofSchema>, 'mac'> & Readonly<{ tokenSecret: Uint8Array }>;
  invocationKeys?: ExternalActionRequestEnvelopeV2['invocationKeys'];
  /** Sender knows the target Machine is another Account's: only then can a terminal session root exist. */
  terminalSession?: true;
  sessionStartCopy?: true;
}>): ExternalActionRequestEnvelopeV2 {
  const operands = { ...(params.workflowPreparation ? { workflowPreparation: params.workflowPreparation } : {}),
    ...(params.resourceContinuation ? { resourceContinuation: params.resourceContinuation } : {}),
    ...(params.machineServiceLogsGeneration ? { machineServiceLogsGeneration: params.machineServiceLogsGeneration } : {}),
    ...(params.registryThemeContent ? { registryThemeContent: params.registryThemeContent } : {}),
    ...(params.selectedActionInputDigest ? { selectedActionInputDigest: params.selectedActionInputDigest } : {}),
    ...(params.serviceDatabaseFinding ? { serviceDatabaseFinding: params.serviceDatabaseFinding } : {}) };
  const content = RequestSchema.parse({ ...params.binding, v: 2, direction: 'request',
    input: projectNativeJsonValueForTransport(params.input), ...operands,
    ...(params.invocationContent ? { invocationContent: params.invocationContent } : {}),
    ...(params.reservedDiscussionParticipantLaunch ? { reservedDiscussionParticipantLaunch: params.reservedDiscussionParticipantLaunch } : {}),
    ...(params.apiTokenContentAccess ? { apiTokenContentAccess: params.apiTokenContentAccess } : {}) });
  const { tokenSecret, ...limitedApiToken } = params.limitedApiToken ?? {};
  const payload = tokenSecret ? RequestSchema.parse({ ...content, limitedApiToken: { ...limitedApiToken,
    mac: encodeBase64(computeLimitedApiTokenMac({ ...content, limitedApiToken }, tokenSecret), 'base64url') } }) : content;
  // Independently keyed invocations use their existing transport frame.
  const framing = params.writePolicy;
  const writeRule = framing === 'invocation' ? 'predecessor'
    : 'requestCiphertext' in framing ? frameOf(framing.requestCiphertext) : framing.writeRule;
  if (writeRule === 'predecessor' && (params.material.type !== 'dataKey' || params.material.machineKey.length !== 32)) {
    throw new TypeError('Invalid external Action material');
  }
  if (!isExternalActionRequestWithinLimit({ v: 1, requestId: payload.requestId, target: payload.target, input: payload.input, ...operands })) {
    throw new RangeError('External Action request exceeds its decoded limit');
  }
  const idempotencyKey = projectExternalActionRunNowIdempotencyKeyV1(payload.actionId, payload.input);
  // Every encrypted producer needs the same Home-readable compute projection.
  // Agent instructions remain exclusively inside the sealed Action input.
  const managedAdmission = projectExternalActionManagedAdmissionV1(payload.actionId, payload.input);
  const workspaceSyncAdmission = projectWorkspaceSyncAdmissionInputV1(payload.actionId, payload.input)
    ?? (params.sessionStartCopy ? projectSessionStartCopyAdmissionInputV1(payload.actionId, payload.input, payload.requestId, payload.target) : undefined);
  const deploymentReadAdmission = projectDeploymentReadAdmissionV1(payload.actionId, payload.input);
  const deploymentLinkEnvironmentId = projectExternalActionDeploymentLinkEnvironmentIdV1(payload.actionId, payload.input);
  const deploymentLinkReplacement = projectExternalActionDeploymentLinkReplacementV1(payload.actionId, payload.input);
  const deploymentMetadataEnvironmentId = projectExternalActionDeploymentMetadataEnvironmentIdV1(payload.actionId, payload.input);
  const deploymentMetadataReceiptId = projectExternalActionDeploymentMetadataReceiptIdV1(payload.actionId, payload.input);
  const deploymentStopReceipt = projectExternalActionDeploymentStopReceiptV1(payload.actionId, payload.input);
  const deploymentPreparationAdmission = projectDeploymentPreparationAdmissionV1(payload.actionId, payload.input);
  const presetPreparationAdmission = projectExternalActionPresetPreparationEnvelopeAdmissionV1({ actionId: payload.actionId,
    envelope: { v: 1, requestId: payload.requestId, target: payload.target, input: payload.input } });
  const deploymentNativeAdmission = projectDeploymentNativeAdmissionV1(payload.actionId, payload.input);
  const registryAppUpdateAdmission = projectRegistryAppUpdateAdmissionV1(payload.actionId, payload.input);
  const projectSessionDefaultsAdmission = projectExternalActionProjectSessionDefaultsAdmissionV1(payload.actionId, payload.input);
  const quietReportHomeRead = projectExternalActionQuietReportHomeReadV1(payload.actionId, payload.input);
  const projectSourceSetupRead = projectExternalActionProjectSourceSetupReadV1(payload.actionId, payload.input);
  const reviewDocumentSubject = projectExternalActionReviewDocumentSubjectV1(payload.actionId, payload.input);
  const projectSourceCheckoutId = projectExternalActionProjectSourceCheckoutIdV1(payload.actionId, payload.input);
  const inPlaceWorkspaceId = 'credentialId' in params.binding && payload.target.kind === 'machine'
    ? projectExternalActionInPlaceWorkspaceIdV1(payload.actionId, payload.input) : undefined;
  const gitHubAppCloneSelection = projectExternalActionGitHubAppCloneSelectionV1(payload.actionId, payload.input);
  const teamCredentialResourceId = projectExternalActionTeamQuotaResourceIdV1(payload.actionId, payload.input);
  const sessionDirectTeamModel = projectExternalActionSessionDirectTeamModelV1(payload.actionId, payload.input);
  const reviewApplyReviewId = projectExternalActionReviewApplyReviewIdV1(payload.actionId, payload.input);
  const discussionOperands = projectExternalActionDiscussionOperandsV1(payload.actionId, payload.input);
  const sessionBatchOperands = projectExternalActionSessionBatchOperandsV1(payload.actionId, payload.input);
  const contributedAction = projectExternalActionContributedActionV1(payload.actionId, payload.input);
  const designBuildArtifactId = projectExternalActionDesignBuildArtifactIdV1(contributedAction, payload.input);
  const reviewCommentPublicationSelection = 'credentialId' in params.binding
    ? projectExternalActionReviewCommentPublicationSelectionV1(payload.actionId, payload.input) : undefined;
  const machineRuntimeDemand = params.projectMachineRuntimeDemand(payload.actionId, payload.input, payload.target);
  const browserSessionId = projectExternalActionBrowserSessionIdV1(payload.actionId, payload.input);
  const externalSessionCloud = projectExternalSessionCloudActionScopeV1(payload.actionId, payload.input);
  // Opt-in keeps every other envelope byte-identical, so receivers that predate this operand still accept it.
  const automationId = projectExternalActionRunNowAutomationIdV1({ actionId: payload.actionId,
    envelope: { v: 1, requestId: payload.requestId, target: payload.target, input: payload.input } });
  const terminalId = params.terminalSession ? projectExternalActionTerminalSessionEnvelopeIdV1({ actionId: payload.actionId,
    envelope: { v: 1, requestId: payload.requestId, target: payload.target, input: payload.input } }) : undefined;
  const envelope: ExternalActionRequestEnvelopeV2 = { v: 2, requestId: payload.requestId, target: payload.target,
    ...(browserSessionId === undefined ? {} : { browserSessionId }),
    ...(externalSessionCloud ? { externalSessionCloud } : {}),
    ...(terminalId === undefined ? {} : { terminalId }),
    ...(automationId === undefined ? {} : { automationId }),
    ...(machineRuntimeDemand ? { machineRuntimeDemand } : {}),
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    ...discussionOperands,
    ...(reviewApplyReviewId === undefined ? {} : { reviewApplyReviewId }),
    ...sessionBatchOperands,
    ...(teamCredentialResourceId === undefined ? {} : { teamCredentialResourceId }),
    ...(sessionDirectTeamModel === undefined ? {} : { sessionDirectTeamModel }),
    payload: { t: 'encrypted', c: sealExternalActionTransportCiphertext({ material: params.material, randomBytes: params.randomBytes,
      framing, payload }) },
    ...(managedAdmission ? { managedAdmission } : {}),
    ...(workspaceSyncAdmission ? { workspaceSyncAdmission } : {}),
    ...(params.sessionSpawnAdmission ? { sessionSpawnAdmission: params.sessionSpawnAdmission } : {}),
    ...(params.sessionSpawnFirstInputCreationTag ? { sessionSpawnFirstInputCreationTag: params.sessionSpawnFirstInputCreationTag } : {}),
    ...(params.pluginInvocation ? { pluginInvocation: params.pluginInvocation } : {}),
    ...(params.invocationKeys ? { invocationKeys: params.invocationKeys } : {}),
    ...(contributedAction ? { contributedAction } : {}),
    ...(designBuildArtifactId === undefined ? {} : { designBuildArtifactId }),
    ...(reviewCommentPublicationSelection ? { reviewCommentPublicationSelection } : {}),
    ...(deploymentReadAdmission ? { deploymentReadAdmission } : {}),
    ...(deploymentLinkEnvironmentId === undefined ? {} : { deploymentLinkEnvironmentId }),
    ...(deploymentLinkReplacement === undefined ? {} : { deploymentLinkReplacement }),
    ...(deploymentMetadataEnvironmentId === undefined ? {} : { deploymentMetadataEnvironmentId }),
    ...(deploymentMetadataReceiptId === undefined ? {} : { deploymentMetadataReceiptId }),
    ...(deploymentStopReceipt === undefined ? {} : { deploymentStopReceipt }),
    ...(deploymentPreparationAdmission ? { deploymentPreparationAdmission } : {}),
    ...(presetPreparationAdmission ? { presetPreparationAdmission } : {}),
    ...(deploymentNativeAdmission ? { deploymentNativeAdmission } : {}),
    ...(registryAppUpdateAdmission ? { registryAppUpdateAdmission } : {}),
    ...(projectSessionDefaultsAdmission ? { projectSessionDefaultsAdmission } : {}),
    ...(quietReportHomeRead ? { quietReportHomeRead } : {}),
    ...(projectSourceCheckoutId === undefined ? {} : { projectSourceCheckoutId }),
    ...(projectSourceSetupRead === undefined ? {} : { projectSourceSetupRead }),
    ...(reviewDocumentSubject === undefined ? {} : { reviewDocumentSubject }),
    ...(inPlaceWorkspaceId === undefined ? {} : { inPlaceWorkspaceId }),
    ...(gitHubAppCloneSelection === undefined ? {} : { gitHubAppCloneSelection }),
    ...(payload.actionId === 'approval.request.decide'
      ? { approvalDecisionAdmission: projectExternalActionApprovalDecisionAdmissionV1(payload.input) } : {}),
    ...(payload.actionId === 'session.pending.resetStart.set'
      ? { pendingResetStartAdmission: projectExternalActionPendingResetStartAdmissionV1(payload.input) } : {}) };
  if (envelope.pendingResetStartAdmission && payload.target.kind === 'session'
    && projectExternalActionPendingResetStartSessionDigestV1(payload.target.sessionId) !== envelope.pendingResetStartAdmission.sessionDigest) throw new TypeError('Reset admission target mismatch');
  if (!isExternalActionRequestWithinLimit(envelope)) {
    throw new RangeError('External Action request exceeds its protected wire limit');
  }
  return ExternalActionRequestEnvelopeV2Schema.parse(envelope);
}

type OpenedExternalActionRequestV2 = Readonly<{ input: z.infer<typeof StrictJsonValueSchema>;
  workflowPreparation?: z.infer<typeof ExternalActionWorkflowPreparationV1Schema>;
  resourceContinuation?: z.infer<typeof MachineServiceLogsResourceContinuationV1Schema>;
  machineServiceLogsGeneration?: z.infer<typeof MachineServiceLogsGenerationV1Schema>;
  registryThemeContent?: z.infer<typeof ExternalActionRequestEnvelopeV1Schema>['registryThemeContent'];
  selectedActionInputDigest?: z.infer<typeof ExternalActionRequestEnvelopeV1Schema>['selectedActionInputDigest'];
  invocationContent?: ExternalActionInvocationContentV1;
  reservedDiscussionParticipantLaunch?: DiscussionParticipantLaunchReservationV1;
  serviceDatabaseFinding?: ServiceDatabaseFindingStartV1;
  apiTokenContentAccess?: ExternalActionApiTokenContentAccessV2 }>;

/** No error details from unauthenticated plaintext may cross this boundary. */
export function openExternalActionRequestV2(params: Readonly<{
  envelope: unknown; binding: ExternalActionEncryptionBindingV2; material: Material;
  projectMachineRuntimeDemand: MachineRuntimeDemandProjector;
  /** Host-local phase witness; never part of the transport response or opened content. */
  onFailure?: (failure: Readonly<{
    phase: 'envelope_parse' | 'envelope_binding' | 'ciphertext_open' | 'plaintext_parse'
      | 'plaintext_binding' | 'limited_api_token' | 'contributed_action_admission' | 'external_session_cloud_binding' | 'browser_session_admission' | 'terminal_session_admission' | 'machine_runtime_demand' | 'reset_admission' | 'approval_decision_admission' | 'deployment_read_admission' | 'deployment_link_admission' | 'deployment_metadata_admission' | 'deployment_preparation_admission'
      | 'deployment_native_admission' | 'registry_app_update_admission' | 'project_session_defaults_admission' | 'in_place_workspace_admission' | 'quiet_report_home_read'
      | 'managed_admission' | 'discussion_admission' | 'session_batch_admission' | 'plaintext_limit';
    error?: unknown;
  }>) => void;
  /** The one limited-token entry supplies this check; every other opener refuses such a request. */
  admitLimitedApiToken?: (proof: z.infer<typeof LimitedApiTokenProofSchema>, isMadeWith: (tokenSecret: Uint8Array) => boolean) => boolean;
}>): OpenedExternalActionRequestV2 | null {
  let phase: Parameters<NonNullable<typeof params.onFailure>>[0]['phase'] = 'envelope_parse';
  const refused = (error?: unknown): null => {
    // Observability must not change cryptographic admission, even if a host's
    // diagnostic sink itself fails. No decoded value is sent to the witness.
    try { params.onFailure?.({ phase, ...(error === undefined ? {} : { error }) }); } catch { /* Best-effort witness. */ }
    return null;
  };
  try {
    const envelope = ExternalActionRequestEnvelopeV2Schema.parse(params.envelope);
    phase = 'envelope_binding';
    if (envelope.requestId !== params.binding.requestId || !envelope.target
      || !externalActionTargetsEqualV1(envelope.target, params.binding.target) || !isExternalActionRequestWithinLimit(envelope)) return refused();
    phase = 'ciphertext_open';
    const plaintext = open(
      envelope.payload.c,
      params.material,
      EXTERNAL_ACTION_ENCRYPTED_REQUEST_PLAINTEXT_MAX_BYTES_V2,
    );
    if (plaintext === null) return refused();
    phase = 'plaintext_parse';
    const decoded = RequestSchema.safeParse(plaintext);
    if (!decoded.success) return refused(decoded.error);
    phase = 'plaintext_binding';
    if (!matches(decoded.data, params.binding)) return refused();
    phase = 'limited_api_token';
    const proof = 'limitedApiToken' in decoded.data ? decoded.data.limitedApiToken : undefined;
    if (!proof !== !params.admitLimitedApiToken) return refused();
    if (proof && !params.admitLimitedApiToken?.(proof, tokenSecret => {
      const { mac, ...limitedApiToken } = proof;
      return tweetnacl.verify(computeLimitedApiTokenMac({ ...decoded.data, limitedApiToken }, tokenSecret), decodeBase64(mac, 'base64url'));
    })) return refused();
    phase = 'contributed_action_admission';
    const contributedAction = projectExternalActionContributedActionV1(decoded.data.actionId, decoded.data.input);
    if (!sameStrictJsonValue(contributedAction, envelope.contributedAction)
      || projectExternalActionDesignBuildArtifactIdV1(contributedAction, decoded.data.input) !== envelope.designBuildArtifactId) return refused();
    if (envelope.reviewCommentPublicationSelection !== undefined && envelope.reviewCommentPublicationSelection
      !== projectExternalActionReviewCommentPublicationSelectionV1(decoded.data.actionId, decoded.data.input)) return refused();
    phase = 'external_session_cloud_binding';
    if (projectExternalSessionCloudActionScopeV1(decoded.data.actionId, decoded.data.input) !== envelope.externalSessionCloud) return refused();
    phase = 'browser_session_admission';
    if (projectExternalActionBrowserSessionIdV1(decoded.data.actionId, decoded.data.input) !== envelope.browserSessionId) return refused();
    phase = 'terminal_session_admission';
    // Absent: an ordinary per-request read that can never bind or use a terminal session root.
    if (envelope.terminalId !== undefined && projectExternalActionTerminalSessionEnvelopeIdV1({ actionId: decoded.data.actionId,
      envelope: { v: 1, requestId: decoded.data.requestId, target: decoded.data.target, input: decoded.data.input } })
      !== envelope.terminalId) return refused();
    phase = 'machine_runtime_demand';
    if (params.projectMachineRuntimeDemand(decoded.data.actionId, decoded.data.input, decoded.data.target)
      !== envelope.machineRuntimeDemand) return refused();
    // Predecessor envelopes had no Home grant publication operand.
    if (envelope.sessionDirectTeamModel && !sameStrictJsonValue(envelope.sessionDirectTeamModel,
      projectExternalActionSessionDirectTeamModelV1(decoded.data.actionId, decoded.data.input))) return refused();
    if (projectExternalActionTeamQuotaResourceIdV1(decoded.data.actionId, decoded.data.input)
      !== projectExternalActionTeamQuotaEnvelopeResourceIdV1({ actionId: decoded.data.actionId, envelope })) return refused();
    phase = 'discussion_admission';
    if (!sameStrictJsonValue(projectExternalActionDiscussionOperandsV1(decoded.data.actionId, decoded.data.input),
      projectExternalActionDiscussionEnvelopeOperandsV1({ actionId: decoded.data.actionId, envelope }))) return refused();
    if (envelope.reviewApplyReviewId !== undefined && envelope.reviewApplyReviewId
      !== projectExternalActionReviewApplyReviewIdV1(decoded.data.actionId, decoded.data.input)) return refused();
    phase = 'session_batch_admission';
    if (!sameStrictJsonValue(projectExternalActionSessionBatchOperandsV1(decoded.data.actionId, decoded.data.input),
      projectExternalActionSessionBatchEnvelopeOperandsV1({ actionId: decoded.data.actionId, envelope }))) return refused();
    const syncAdmission = projectWorkspaceSyncAdmissionInputV1(decoded.data.actionId, decoded.data.input)
      ?? (envelope.workspaceSyncAdmission ? projectSessionStartCopyAdmissionInputV1(decoded.data.actionId,
        decoded.data.input, decoded.data.requestId, decoded.data.target) : undefined);
    if (!sameStrictJsonValue(syncAdmission, envelope.workspaceSyncAdmission)) return refused();
    phase = 'managed_admission';
    const managedAdmission = projectExternalActionManagedAdmissionV1(decoded.data.actionId, decoded.data.input);
    if ((managedAdmission && managedAdmission.actionId !== 'machines.managed.acquire'
      || envelope.managedAdmission && envelope.managedAdmission.actionId !== 'machines.managed.acquire')
      && !sameStrictJsonValue(managedAdmission, envelope.managedAdmission)) return refused();
    phase = 'reset_admission';
    if (decoded.data.actionId === 'session.pending.resetStart.set') {
      const admission = projectExternalActionPendingResetStartAdmissionV1(decoded.data.input);
      if (!envelope.pendingResetStartAdmission || decoded.data.target.kind === 'session'
        && projectExternalActionPendingResetStartSessionDigestV1(decoded.data.target.sessionId) !== admission.sessionDigest
        || !sameStrictJsonValue(admission, envelope.pendingResetStartAdmission)) return refused();
    } else if (envelope.pendingResetStartAdmission) return refused();
    phase = 'approval_decision_admission';
    if (envelope.approvalDecisionAdmission && (decoded.data.actionId !== 'approval.request.decide'
      || !sameStrictJsonValue(projectExternalActionApprovalDecisionAdmissionV1(decoded.data.input), envelope.approvalDecisionAdmission))) return refused();
    phase = 'deployment_read_admission';
    if (!sameStrictJsonValue(projectDeploymentReadAdmissionV1(decoded.data.actionId, decoded.data.input),
      envelope.deploymentReadAdmission)) return refused();
    phase = 'deployment_link_admission';
    if (projectExternalActionDeploymentLinkEnvironmentIdV1(decoded.data.actionId, decoded.data.input)
      !== envelope.deploymentLinkEnvironmentId
      || !sameStrictJsonValue(projectExternalActionDeploymentLinkReplacementV1(decoded.data.actionId, decoded.data.input),
        envelope.deploymentLinkReplacement)) return refused();
    phase = 'deployment_metadata_admission';
    if (projectExternalActionDeploymentMetadataEnvironmentIdV1(decoded.data.actionId, decoded.data.input)
      !== envelope.deploymentMetadataEnvironmentId
      || projectExternalActionDeploymentMetadataReceiptIdV1(decoded.data.actionId, decoded.data.input)
        !== envelope.deploymentMetadataReceiptId
      || !sameStrictJsonValue(projectExternalActionDeploymentStopReceiptV1(decoded.data.actionId, decoded.data.input),
        envelope.deploymentStopReceipt)) return refused();
    phase = 'deployment_preparation_admission';
    if (!sameStrictJsonValue(projectExternalActionPresetPreparationEnvelopeAdmissionV1({ actionId: decoded.data.actionId,
      envelope: { v: 1, requestId: decoded.data.requestId, target: decoded.data.target, input: decoded.data.input } }),
      envelope.presetPreparationAdmission)) return refused();
    if (!sameStrictJsonValue(projectDeploymentPreparationAdmissionV1(decoded.data.actionId, decoded.data.input),
      envelope.deploymentPreparationAdmission)) return refused();
    phase = 'deployment_native_admission';
    if (!sameStrictJsonValue(projectDeploymentNativeAdmissionV1(decoded.data.actionId, decoded.data.input),
      envelope.deploymentNativeAdmission)) return refused();
    phase = 'registry_app_update_admission';
    if (!sameStrictJsonValue(projectRegistryAppUpdateAdmissionV1(decoded.data.actionId, decoded.data.input),
      envelope.registryAppUpdateAdmission)) return refused();
    phase = 'project_session_defaults_admission';
    const sessionDefaults = projectExternalActionProjectSessionDefaultsAdmissionV1(decoded.data.actionId, decoded.data.input);
    if (!sameStrictJsonValue(sessionDefaults, envelope.projectSessionDefaultsAdmission)) return refused();
    phase = 'quiet_report_home_read';
    if (!sameStrictJsonValue(projectExternalActionQuietReportHomeReadV1(decoded.data.actionId, decoded.data.input),
      envelope.quietReportHomeRead)) return refused();
    if (projectExternalActionProjectSourceCheckoutIdV1(decoded.data.actionId, decoded.data.input)
      !== envelope.projectSourceCheckoutId) return refused();
    if (!sameStrictJsonValue(projectExternalActionReviewDocumentSubjectV1(decoded.data.actionId, decoded.data.input),
      envelope.reviewDocumentSubject)) return refused();
    if (!sameStrictJsonValue(projectExternalActionProjectSourceSetupReadV1(decoded.data.actionId, decoded.data.input),
      envelope.projectSourceSetupRead)) return refused();
    phase = 'in_place_workspace_admission';
    if (envelope.inPlaceWorkspaceId !== undefined && (!('credentialId' in params.binding) || decoded.data.target.kind !== 'machine'
      || projectExternalActionInPlaceWorkspaceIdV1(decoded.data.actionId, decoded.data.input) !== envelope.inPlaceWorkspaceId)) return refused();
    if (!sameStrictJsonValue(projectExternalActionGitHubAppCloneSelectionV1(decoded.data.actionId, decoded.data.input),
      envelope.gitHubAppCloneSelection)) return refused();
    phase = 'plaintext_limit';
    const operands = { ...(decoded.data.workflowPreparation ? { workflowPreparation: decoded.data.workflowPreparation } : {}),
      ...(decoded.data.resourceContinuation ? { resourceContinuation: decoded.data.resourceContinuation } : {}),
      ...(decoded.data.machineServiceLogsGeneration ? { machineServiceLogsGeneration: decoded.data.machineServiceLogsGeneration } : {}),
      ...(decoded.data.registryThemeContent ? { registryThemeContent: decoded.data.registryThemeContent } : {}),
      ...(decoded.data.selectedActionInputDigest ? { selectedActionInputDigest: decoded.data.selectedActionInputDigest } : {}),
      ...(decoded.data.serviceDatabaseFinding ? { serviceDatabaseFinding: decoded.data.serviceDatabaseFinding } : {}) };
    return isExternalActionRequestWithinLimit({ v: 1, requestId: decoded.data.requestId,
      target: decoded.data.target, input: decoded.data.input, ...operands }) ? { input: decoded.data.input, ...operands,
        ...(decoded.data.invocationContent ? { invocationContent: decoded.data.invocationContent } : {}),
        ...(decoded.data.reservedDiscussionParticipantLaunch ? { reservedDiscussionParticipantLaunch: decoded.data.reservedDiscussionParticipantLaunch } : {}),
        ...('apiTokenContentAccess' in decoded.data && decoded.data.apiTokenContentAccess
          ? { apiTokenContentAccess: decoded.data.apiTokenContentAccess } : {}) } : refused();
  } catch (error) { return refused(error); }
}

/**
 * Opens a limited API token's call and checks its own evidence: the owner's statement for exactly this token, end date,
 * this computer, the rules Home applies, and the token's keyed hash over everything it sealed. The computer derives the
 * token's secret from the Account's content root. A token made by another token also brings its maker's statement; its
 * secret comes from the maker's, and the owner's statement is then about the maker and must still allow the token's rules.
 * The Actions, targets and other rules are then enforced by the ordinary grant evaluation, on this input.
 */
export async function openLimitedApiTokenRequestV1(params: Omit<Parameters<typeof openExternalActionRequestV2>[0], 'material' | 'binding' | 'admitLimitedApiToken' | 'onFailure'> & Readonly<{
  binding: Extract<ExternalActionEncryptionBindingV2, { credentialId: string }>;
  invocationKey: Uint8Array;
  contentRoot: Uint8Array;
  computer: Readonly<{ machineId: string; installationId: string }>;
  homeGrant: ApiTokenGrantV1;
  nowMs: number;
}>): Promise<Readonly<{ request: OpenedExternalActionRequestV2; sessionDataKey?: Uint8Array; verifiedChild?: true }> & LimitedApiTokenRecipientV1 | 'rules_changed' | 'maker_rules_changed' | null> {
  let admitted: LimitedApiTokenRecipientV1 & Readonly<{ sessionDataKey?: Uint8Array; verifiedChild?: true }> | undefined;
  let rulesChanged: 'rules_changed' | 'maker_rules_changed' | undefined;
  let ownerStatement: Pick<Parameters<typeof verifyEmbedSessionRecipientBindingV2>[0], 'binding' | 'expected'> | undefined;
  const { binding, computer } = params;
  const ended = (expiresAt: string | null) => expiresAt !== null && Date.parse(expiresAt) <= params.nowMs;
  const request = openExternalActionRequestV2({ ...params, material: { type: 'contentRoot', contentRoot: params.invocationKey },
    admitLimitedApiToken: (proof, isMadeWith) => {
      const makerTokenId = proof.child === undefined ? undefined : readUnverifiedApiTokenChildStatementV1(proof.child)?.parentTokenId;
      if (proof.child !== undefined && makerTokenId === undefined) return false;
      const expected = { homeId: binding.serverIdentityId, accountId: binding.accountId, tokenId: makerTokenId ?? binding.credentialId };
      // Its signature is checked below, before this function answers anything that depends on it.
      const allowed = readUnverifiedEmbedSessionRecipientBindingV2(proof.binding);
      if (!allowed) return false;
      ownerStatement = { binding: proof.binding, expected };
      const ownersSecret = deriveLimitedApiTokenSecretV1(params.contentRoot, expected);
      const tokenSecret = proof.child === undefined ? ownersSecret : deriveChildApiTokenSecretV1(ownersSecret, binding.credentialId);
      let child: ReturnType<typeof verifyApiTokenChildStatementV1> | undefined;
      try {
        child = proof.child === undefined ? undefined : verifyApiTokenChildStatementV1({ statement: proof.child,
          tokenId: binding.credentialId, parent: expected, makerSecret: ownersSecret });
        if (child === null || !isMadeWith(tokenSecret)) return false;
      } finally {
        ownersSecret.fill(0);
        tokenSecret.fill(0);
      }
      if (ended(allowed.expiresAt) || (child && ended(child.expiresAt))
        || !allowed.computers.some(entry => entry.machineId === computer.machineId && entry.installationId === computer.installationId)
        || (binding.target.kind === 'machine' && binding.target.machineId !== computer.machineId)) return false;
      if (child) {
        if (!isSameApiTokenGrantV1(withApiTokenApprovalSettingsV1(child.grant), params.homeGrant)
          || !isApiTokenChildGrantWithinOwnersV1(child.grant, allowed.grant, computer.machineId)) rulesChanged = 'maker_rules_changed';
      } else if (!isSameApiTokenGrantV1(allowed.grant, params.homeGrant)) rulesChanged = 'rules_changed';
      if (rulesChanged) return false;
      admitted = { ...(child?.recipientPublicKey ? { recipientTokenId: child.tokenId, recipientPublicKey: child.recipientPublicKey }
        : { recipientTokenId: allowed.tokenId, recipientPublicKey: allowed.recipientPublicKey }),
        ...(child ? { verifiedChild: true } : {}),
        ...(proof.sessionDataKey ? { sessionDataKey: decodeBase64(proof.sessionDataKey, 'base64url') } : {}) };
      return true;
    } });
  if (!ownerStatement || !rulesChanged && !(request && admitted)
    || !await verifyEmbedSessionRecipientBindingV2({ ...ownerStatement, contentRoot: params.contentRoot })) return null;
  return rulesChanged ?? (request && admitted ? { request, ...admitted } : null);
}

/** Who receives the key of a Session this call starts: the calling token, or the Embed that made it. */
export type LimitedApiTokenRecipientV1 = Readonly<{ recipientTokenId: string; recipientPublicKey: string }>;

type LimitedApiTokenRequestBinding = Extract<ExternalActionEncryptionBindingV2, { credentialId: string }>;

/** The caller's half: one fresh key, sealed to the computers from the owner's statement. */
export async function sealLimitedApiTokenRequestV1(params: Omit<Parameters<typeof sealExternalActionRequestV2>[0],
  'material' | 'writePolicy' | 'binding' | 'limitedApiToken' | 'invocationKeys'> & Readonly<{
  binding: Omit<LimitedApiTokenRequestBinding, 'target'> & Partial<Pick<LimitedApiTokenRequestBinding, 'target'>>;
  recipientBinding: string;
  /** What the maker stated, for a token made by another token. `recipientBinding` is then about the maker. */
  childStatement?: string;
  permissionKeyHash: string;
  tokenSecret: Uint8Array;
  sessionDataKey?: Uint8Array;
  /** Client custody lookup; verified exact Status without Transcript does not need it. */
  readExactSessionDataKey?: (sessionId: string) => Promise<Uint8Array>;
  nowMs: number;
}>): Promise<Readonly<{
  envelope: ExternalActionRequestEnvelopeV2;
  material: ExternalActionEncryptionMaterialV2;
  binding: LimitedApiTokenRequestBinding;
}> | null> {
  const { binding: requestedBinding, randomBytes, childStatement } = params;
  const stated = childStatement === undefined ? undefined : readUnverifiedApiTokenChildStatementV1(childStatement);
  if (stated === null) return null;
  const allowed = await verifyEmbedSessionRecipientBindingV2({ binding: params.recipientBinding, permissionKeyHash: params.permissionKeyHash,
    expected: { homeId: requestedBinding.serverIdentityId, accountId: requestedBinding.accountId,
      tokenId: stated?.parentTokenId ?? requestedBinding.credentialId } });
  if (!allowed) return null;
  const [soleComputer] = allowed.computers.length === 1 ? allowed.computers : [];
  const target = requestedBinding.target ?? (soleComputer && { kind: 'machine' as const, machineId: soleComputer.machineId });
  if (!target) return null;
  const binding = { ...requestedBinding, target };
  // A Session doesn't say which computer runs it, so any of the owner's listed computers can open its request.
  const computers = allowed.computers.filter(entry => target.kind === 'session' || entry.machineId === target.machineId);
  if (computers.length === 0) return null;
  let keylessStatus = false;
  if (target.kind === 'session' && binding.actionId === SESSION_STATUS_GET_ACTION_ID_V1) {
    // The token can't check its maker's hash. This only decides whether it sends its Session key; the computer checks the
    // hash and refuses the call when the statement isn't the maker's.
    const child = childStatement === undefined ? undefined
      : readUnverifiedApiTokenChildStatementAboutV1({ statement: childStatement, tokenId: binding.credentialId, parent: allowed });
    const ended = (expiresAt: string | null) => expiresAt !== null && Date.parse(expiresAt) <= params.nowMs;
    if (child === null || ended(allowed.expiresAt) || (child && ended(child.expiresAt))) return null;
    const grant = child ? withApiTokenApprovalSettingsV1(child.grant) : allowed.grant;
    keylessStatus = readApiTokenKeylessSessionStatusTargetV1({ ...binding, grant }) !== undefined;
  }
  const sessionDataKey = keylessStatus ? undefined : params.sessionDataKey
    ?? (target.kind === 'session' ? await params.readExactSessionDataKey?.(target.sessionId) : undefined);
  const invocationKey = randomBytes(32);
  const invocationKeys = await Promise.all(computers.map(async computer => {
    const sealed = await sealAdmittedMachineInstallationDataKeyEnvelopeV1({ dataKey: invocationKey, randomBytes,
      scope: { purpose: 'external-action-request', requestId: binding.requestId },
      installation: { homeId: binding.serverIdentityId, accountId: binding.accountId, machineId: computer.machineId,
        installationId: computer.installationId, installationXWingPk: computer.installationXWingPublicKey } });
    if (!sealed) throw new TypeError('Invalid installation key');
    return { installationId: computer.installationId, encryptedKey: encodeBase64(sealed) };
  }));
  const material = { type: 'contentRoot' as const, contentRoot: invocationKey };
  return { material, binding, envelope: sealExternalActionRequestV2({ ...params, binding, material, invocationKeys,
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 0 }),
    limitedApiToken: { binding: params.recipientBinding, ...(childStatement === undefined ? {} : { child: childStatement }), signedAt: new Date(params.nowMs).toISOString(), tokenSecret: params.tokenSecret,
      ...(sessionDataKey ? { sessionDataKey: encodeBase64(sessionDataKey, 'base64url') } : {}) } }) };
}

/** Applies the result limit once and seals the outcome in the frame of its authenticated request. */
export function prepareExternalActionResponseV2(params: ResponseSealOptions & Readonly<{
  binding: ExternalActionEncryptionBindingV2; request: ExternalActionRequestEnvelopeV2;
  executedMachineId: string; execution: unknown; pluginChanges?: readonly RequestPluginChangesV1[];
}>): PreparedExternalActionResponseEnvelope & Readonly<{ response: ExternalActionResponseEnvelopeV2 }> {
  const projected = prepareExternalActionResponseEnvelopeV1({ v: 1, actionId: params.binding.actionId,
    requestId: params.binding.requestId, execution: params.execution });
  const payload = ResponseSchema.parse({ ...params.binding, v: 2, direction: 'response',
    executedMachineId: params.executedMachineId,
    requestPayloadDigest: computeCanonicalDomainSeparatedDigest('happier:external_action_request:v2', [params.request.payload.c]),
    execution: projected.response.execution, ...(params.pluginChanges?.length ? { pluginChanges: params.pluginChanges } : {}) });
  const response: ExternalActionResponseEnvelopeV2 = { v: 2, actionId: payload.actionId, requestId: payload.requestId,
    payload: { t: 'encrypted', c: sealExternalActionTransportCiphertext({ material: params.material, randomBytes: params.randomBytes,
      framing: { requestCiphertext: params.request.payload.c }, payload }) } };
  const body = JSON.stringify(response);
  return { response, body, byteLength: measurePluginJsonUtf8Bytes(body, 'externalActionResponse') };
}

export function openExternalActionResponseV2(params: Readonly<{
  envelope: unknown; binding: ExternalActionEncryptionBindingV2;
  request: ExternalActionRequestEnvelopeV2; material: Material;
  onPluginChanges?(changes: readonly RequestPluginChangesV1[]): void;
}>): ActionExecuteResult | null {
  try {
    const envelope = ExternalActionResponseEnvelopeV2Schema.parse(params.envelope);
    if (envelope.actionId !== params.binding.actionId || envelope.requestId !== params.binding.requestId
      || frameOf(envelope.payload.c) !== frameOf(params.request.payload.c)) return null;
    const decoded = ResponseSchema.safeParse(open(
      envelope.payload.c,
      params.material,
      EXTERNAL_ACTION_ENCRYPTED_RESPONSE_PLAINTEXT_MAX_BYTES_V2,
    ));
    if (!decoded.success || !matches(decoded.data, params.binding)
      || !StrictJsonValueSchema.safeParse(decoded.data).success
      || decoded.data.requestPayloadDigest !== computeCanonicalDomainSeparatedDigest('happier:external_action_request:v2', [params.request.payload.c])
      || (params.binding.target.kind === 'machine' && decoded.data.executedMachineId !== params.binding.target.machineId)) return null;
    if (measureSerializedValidatedStrictPluginJsonUtf8Bytes({ v: 1, actionId: decoded.data.actionId,
      requestId: decoded.data.requestId, execution: decoded.data.execution }, 'externalActionResponse',
      EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES) > EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES) return null;
    if (decoded.data.pluginChanges) params.onPluginChanges?.(decoded.data.pluginChanges);
    return readExternalActionResponseExecutionV1(decoded.data);
  } catch { return null; }
}
