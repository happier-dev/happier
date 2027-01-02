import { SCOPED_WORKFLOW_ORIGIN_REPORT_ROUTE } from '../../workflows/workflowOriginReportV1.js';
import { COMPUTER_OWNER_ENCRYPTION_DISABLED_MESSAGE } from './sessionMachineEncryptionCopyV1.js';
import { isBackgroundRunRequestV1, isScopedDetachedRunActionIdV1 } from '../../actions/actionIds.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { WorkspaceSyncSourceExecutionV1Schema, SocketRpcMachineAdmissionContextV1Schema } from '../../rpc/socket.js';
import { RPC_METHODS } from '../../rpc/methods.js';
import { MachineInstallationProofV1Schema } from '../../machines/identity/installationIdentity.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { computeCanonicalDomainSeparatedDigest } from '../../crypto/canonicalDigest.js';
import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import type { ExternalActionExecutionAuthorizationBindingV1, ExternalActionExecutionAuthorizationV1, RequesterRunTeamCredentialSelectionV1 } from '../../actions/externalActionApi.js';
import { SESSION_MODEL_SET_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '../../actions/actionIds.js';
import { isSessionActionChildCreationRootV1 } from './sessionCreationActionIdsV1.js';
import { deriveActionChildRequestIdV1, requiresWorkflowRunBirthV1 } from '../../workflows/workflowInvocationIdentityV1.js';
import { deriveSessionCreationTagV1, deriveWorkflowSessionCreationTag } from './sessionCreationIdentityV1.js';
import { parseSavedSecretRefV1 } from '../../account/settings/savedSecretReferenceV1.js';
import { listSecretReferenceOverlayV1BindingNames, readSecretReferenceOverlayV1Reference, SecretReferenceOverlayV1Schema, type SecretReferenceOverlayV1 } from '../../profiles/secretReferenceOverlayV1.js';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { decodeCanonicalBase64UrlFixedLength } from '../../machines/peer/mediation/strictBase64Url.js';
import { MachineInstallationMlDsa65PublicKeySchema, MachineInstallationXWingPublicKeySchema,
  type MachineInstallationBindingPayloadV1 } from '../../machines/identity/installationKeySchemas.js';
import type { InstallationRecipientV1 } from './sessionRequesterBootstrapV1.js';
import type { SessionDataKeyCipher } from '../../crypto/sessionDataKeyBundleV0.js';
import type { MachineSessionSecretGrantContentV1, SessionSecretGrantRequestV1 } from '../../deployments/machineSessionSecretGrantV1.js';
import type { MachineSessionSecretGrantSubjectV1 } from '../../deployments/machineSecretGrantV1.js';
import { ConnectedServiceBindingsV2IngressSchema, type ConnectedServiceBindingsV2 } from '../../connect/connectedServiceBindings.js';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '../../connect/qualifiedConnectedAccountPersistence.js';
import { findAssignedProviderModelCredentialBinding, readTeamCredentialProviderModelSelection, SessionTeamCredentialBindingIntentsV1Schema, type SessionTeamCredentialBindingIntentListV1, type SessionTeamCredentialBindingIntentV1 } from '../../teams/credentials/sessionBindingIntentV1.js';
import type { SessionModelSelection } from '../../providers/selection/v2.js';
import type { ConnectedServiceCredentialRevisionV1 } from '../../connect/connectedServiceSchemas.js';
import type { QualifiedConnectedAccountCredentialPayloadV1 } from '../../connect/qualifiedConnectedAccountContentEnvelope.js';
import { projectConnectedAccountLendableMaterialV1, readPersonalConnectedAccountSessionRefusalV1, type ConnectedAccountExportDeclarationV1, type ConnectedAccountLendableMaterialV1 } from '../../connect/pluginConnectedAccountAuthenticationV2.js';
import { parseQualifiedPluginContributionKey } from '../../plugins/contributionIdentity.js';
import { readRecord } from '../../inputs/inputRecords.js';
import type { JsonValue } from '../../json/strictJsonValue.js';
import { teamCredentialRefusalCodeV1 } from '../../teams/credentials/sessionBindingRejectionV1.js';
import { isActionOutcomeUnknownErrorCodeV1, projectActionFailureCauseV1, type ActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '../../crypto/pairingProvisioning.js';
import { isPluginError } from '../../plugins/errorPredicate.js';
import { SessionRuntimeTeamCredentialDenialDetailsV1Schema } from '../control/runtimeIssueV1.js';
import type { SessionSentSecretsV1 } from '../metadata/sessionMetadataSchemasV1.js';
import { startsWithoutRequesterAccountKeyV1 } from './enrolledWorkflowRunStepV1.js';

/** Logical GET purpose signed by the placed Session socket. */
export function bindRestrictedSessionSocketSigningPathV1(sessionId: string): string {
  return `/socket.io/restricted-sessions/${encodeURIComponent(sessionId)}`;
}

type RestrictedSessionRuntimeCallV1 = Readonly<{
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  route: string;
  /** A write through a route that carries several tuple modes is admitted for this mode only. */
  bodyMode?: 'shared_editor';
  /**
   * Only for a step Session of the Run a computer is enrolled for, only for an input of that Run, and only
   * while the computer runs it. When a Run ends in any other way, the Home takes back its waiting tasks itself.
   * Every other Session reads here only what became of a question a Discussion asked it.
   */
  enrolledStepInput?: true;
}>;

/**
 * The calls another person's Session process makes to Home for its own Session, with the proof of its live
 * connection (which names that one Session). Home admits that proof for these calls only, acting as the Session's
 * owner, and each route's own Session access check still runs. Writes are listed one by one.
 */
export const RESTRICTED_SESSION_RUNTIME_CALLS_V1 = [
  { method: 'POST', route: SCOPED_WORKFLOW_ORIGIN_REPORT_ROUTE },
  { method: 'GET', route: '/v2/sessions/:sessionId/messages/by-local-id/:localId' },
  { method: 'GET', route: '/v1/sessions/:sessionId/messages' },
  { method: 'GET', route: '/v1/sessions/:sessionId/turns' },
  { method: 'GET', route: '/v2/sessions/:sessionId/pending' },
  { method: 'GET', route: '/v2/sessions/:sessionId/draft-presence' },
  { method: 'POST', route: '/v2/sessions/:sessionId/follows/source-projection' },
  { method: 'GET', route: '/v2/sessions/:sessionId/execution-runs/:runId/pending' },
  { method: 'GET', route: '/v2/sessions/:sessionId/messages/reply-capability' },
  { method: 'GET', route: '/v2/sessions/:sessionId/messages/by-local-id/:localId/reply', enrolledStepInput: true },
  { method: 'POST', route: '/v2/sessions/:sessionId/pending/:localId/discard', enrolledStepInput: true },
  { method: 'GET', route: '/v2/sessions/:sessionId/system-records' },
  { method: 'GET', route: '/v2/sessions/:sessionId/system-records/record' },
  { method: 'GET', route: '/v2/sessions/:sessionId/system-records/latest' },
  { method: 'GET', route: '/v2/sessions/:sessionId/permission-mediation-records' },
  { method: 'GET', route: '/v2/sessions/:sessionId/permission-mediation-records/:turnId/:requestId' },
  // Only a Discussion this Session takes part in when it asks.
  { method: 'GET', route: '/v2/sessions/:sessionId/discussions/:discussionId/messages' },
  { method: 'GET', route: '/v2/sessions/:sessionId/discussions/:discussionId/messages/:messageId/attachments/:blobId' },
  { method: 'PATCH', route: '/v2/sessions/:sessionId', bodyMode: 'shared_editor' },
  { method: 'POST', route: '/v2/sessions/:sessionId/pending/:localId/delivery/block' },
  { method: 'POST', route: '/v2/sessions/:sessionId/pending/:localId/delivery/handled' },
  { method: 'POST', route: '/v2/sessions/:sessionId/pending/materialize-next' },
  { method: 'POST', route: '/v2/sessions/:sessionId/pending/activation/fail' },
  { method: 'POST', route: '/v2/sessions/:sessionId/agent-transition/cutover/route-model' },
  { method: 'POST', route: '/v1/sessions/:sessionId/turns/mutations' },
  // A Session whose Agent never started there is put away, as on the person's own computer.
  { method: 'POST', route: '/v2/sessions/:sessionId/archive' },
  { method: 'PUT', route: '/v2/sessions/:sessionId/system-records' },
  { method: 'DELETE', route: '/v2/sessions/:sessionId/system-records/record' },
  { method: 'PUT', route: '/v2/sessions/:sessionId/permission-mediation-records/:turnId/:requestId' },
  { method: 'DELETE', route: '/v2/sessions/:sessionId/permission-mediation-records/:turnId/:requestId' },
] as const satisfies readonly RestrictedSessionRuntimeCallV1[];

/** Home matches its own route template; a client matches the path it is about to send, without the query. */
export function readRestrictedSessionRuntimeCallV1(method: string, route: string): RestrictedSessionRuntimeCallV1 | undefined {
  return RESTRICTED_SESSION_RUNTIME_CALLS_V1.find(call => call.method === method && call.route === route);
}

/** The Session a concrete call path belongs to, when the path is one of the declared calls. */
export function readRestrictedSessionRuntimeCallSessionIdV1(method: string, path: string): string | undefined {
  const segments = path.split('/');
  for (const call of RESTRICTED_SESSION_RUNTIME_CALLS_V1) {
    const template = call.route.split('/');
    if (call.method !== method || template.length !== segments.length) continue;
    let sessionId: string | undefined;
    const matches = template.every((part, index) => {
      const segment = segments[index]!;
      if (!part.startsWith(':')) return part === segment;
      if (segment.length === 0) return false;
      if (part === ':sessionId') {
        try { sessionId = decodeURIComponent(segment); } catch { return false; }
      }
      return true;
    });
    if (matches && sessionId) return sessionId;
  }
  return undefined;
}

/** The foreign spawn and its first installed reads share one Home-owned Session birth identity. */
export function deriveRestrictedSpawnSessionCreationTagV1(binding: Pick<ExternalActionExecutionAuthorizationBindingV1,
  'serverIdentityId' | 'accountId' | 'machineId' | 'installationId' | 'requestId' | 'requestEnvelopeDigest'>): string {
  return deriveSessionCreationTagV1({
    callerCreationNamespace: JSON.stringify(['restricted-spawn', binding.serverIdentityId, binding.accountId,
      binding.machineId, binding.installationId]),
    creationKey: JSON.stringify([binding.requestId, binding.requestEnvelopeDigest]),
  });
}

/** The one Session a foreign start belongs to: the one it moves, or the one it created. */
export function readRestrictedSpawnSessionIdentityV1(binding: Parameters<typeof deriveRestrictedSpawnSessionCreationTagV1>[0]
  & Pick<ExternalActionExecutionAuthorizationBindingV1, 'movesSession'>): Readonly<{ id: string } | { tag: string }> {
  return binding.movesSession ? { id: binding.movesSession.sessionId } : { tag: deriveRestrictedSpawnSessionCreationTagV1(binding) };
}

type InstallationRecipientInput = Readonly<{
  binding: Pick<ExternalActionExecutionAuthorizationBindingV1, 'custodianAccountId' | 'serverIdentityId' | 'machineId' | 'installationId' | 'enrolledWorkflowRunStep'>;
  installation: NonNullable<ExternalActionExecutionAuthorizationV1['installationRecipient']>;
  managedId?: string;
}>;

/**
 * The keys the Home named for the computer that receives work. Where that computer's Account signed them and its
 * current key is known, the signature must match; nothing is sealed to keys it doesn't name.
 */
export async function verifyInstallationRecipientV1({ binding, installation, managedId }: InstallationRecipientInput) {
  const { custodianRecipient, installationBinding } = installation;
  if (installation.installationId !== binding.installationId) return null;
  const expected: MachineInstallationBindingPayloadV1 = {
    v: 1, homeId: binding.serverIdentityId, accountId: binding.custodianAccountId,
    machineId: binding.machineId, installationId: binding.installationId,
    installationMlDsa65Pk: installation.installationMlDsa65PublicKey, installationXWingPk: installation.installationXWingPublicKey,
  };
  if (!custodianRecipient || !installationBinding) return { expected };
  const { verifyAccountPqCurrentBinding } = await import('../../crypto/accountPqCurrentBinding.js');
  const custodian = await verifyAccountPqCurrentBinding(custodianRecipient.signedXWingRecipient, {
    homeId: expected.homeId, accountId: expected.accountId, ed25519Pk: custodianRecipient.recipientEd25519Pk,
  });
  if (!custodian) return null;
  const { readMachineInstallationDelegationContextV1, verifyMachineInstallationBindingV1 } = await import('../../machines/identity/machineInstallationBindingV1.js');
  const step = binding.enrolledWorkflowRunStep;
  const accountMlDsa65Pk = custodian.binding.mlDsa65Pk;
  const delegated = step && managedId ? readMachineInstallationDelegationContextV1(installationBinding, { runId: step.runId, managedId }) : undefined;
  if (!await verifyMachineInstallationBindingV1({ binding: installationBinding, expected, accountMlDsa65Pk, delegated })) return null;
  return { expected };
}

/** An installation's published keys (base64url) in the form every installation sealer takes. */
export async function loadInstallationKeysV1(keys: Readonly<{
  installationMlDsa65PublicKey: string; installationXWingPublicKey: string;
}>): Promise<InstallationRecipientV1> {
  const { loadXWingDraft11 } = await import('../../crypto/xWingDraft11.js');
  return { installationMlDsa65PublicKey: decodeBase64(keys.installationMlDsa65PublicKey, 'base64url'),
    installationXWing: { publicKey: decodeBase64(keys.installationXWingPublicKey, 'base64url'), kem: await loadXWingDraft11() } };
}

/** Read the published keys from an exact Machine row. */
function readMachineRowRecipientKeysV1(row: Readonly<{
  installationId?: string | null;
  installationMlDsa65PublicKey?: unknown;
  installationXWingPublicKey?: unknown;
}>) {
  const mlDsa = MachineInstallationMlDsa65PublicKeySchema.safeParse(row.installationMlDsa65PublicKey);
  const xWing = MachineInstallationXWingPublicKeySchema.safeParse(row.installationXWingPublicKey);
  if (!row.installationId || !mlDsa.success || !xWing.success) return null;
  return { installationId: row.installationId, installationMlDsa65PublicKey: mlDsa.data, installationXWingPublicKey: xWing.data };
}

/** Convert an exact Machine row into the common installation sealing input. */
export async function loadMachineRowRecipientV1(row: Parameters<typeof readMachineRowRecipientKeysV1>[0]) {
  const keys = readMachineRowRecipientKeysV1(row);
  return keys && { installationId: keys.installationId, installationXWingPublicKey: keys.installationXWingPublicKey,
    ...await loadInstallationKeysV1(keys) };
}

const checkedInstallation = Symbol('checkedInstallation');
type CheckedInstallation = Readonly<{
  expected: MachineInstallationBindingPayloadV1;
  [checkedInstallation]: true;
}>;
export type VerifiedInstallationRecipientV1 = InstallationRecipientV1 & Readonly<{
  [checkedInstallation]: MachineInstallationBindingPayloadV1;
}>;

/** Decode a recipient while retaining the installation and Home checked by the delivery policy. */
export async function loadInstallationRecipientV1({ expected }: CheckedInstallation): Promise<VerifiedInstallationRecipientV1> {
  const keys = await loadInstallationKeysV1({ installationMlDsa65PublicKey: expected.installationMlDsa65Pk,
    installationXWingPublicKey: expected.installationXWingPk });
  return { ...keys, [checkedInstallation]: expected };
}

export function assertVerifiedInstallationRecipientScopeV1(recipient: VerifiedInstallationRecipientV1, scope: Readonly<{
  homeId: string; machineId: string; installationId: string;
}>): void {
  const checked = recipient[checkedInstallation];
  if (checked.homeId !== scope.homeId || checked.machineId !== scope.machineId || checked.installationId !== scope.installationId
    || checked.installationMlDsa65Pk !== encodeBase64(recipient.installationMlDsa65PublicKey, 'base64url')
    || checked.installationXWingPk !== encodeBase64(recipient.installationXWing.publicKey, 'base64url')) {
    throw new Error('verified_installation_recipient_scope_mismatch');
  }
}

async function checkNamedInstallationRecipientV1(input: InstallationRecipientInput): Promise<CheckedInstallation | null> {
  const verified = await verifyInstallationRecipientV1(input);
  return verified && { ...verified, [checkedInstallation]: true };
}

/** The computer the Home named beside this authorization, checked; null when it named none or its keys don't match. */
export async function readAuthorizationRecipientV1({ binding, installationRecipient }:
  Pick<ExternalActionExecutionAuthorizationV1, 'binding' | 'installationRecipient'>): Promise<InstallationRecipientV1 | null> {
  const verified = installationRecipient && await verifyInstallationRecipientV1({ binding, installation: installationRecipient });
  return verified ? await loadInstallationKeysV1({ installationMlDsa65PublicKey: verified.expected.installationMlDsa65Pk,
    installationXWingPublicKey: verified.expected.installationXWingPk }) : null;
}

/**
 * The installation that receives a plain background start, as named by the Home.
 */
export async function readBackgroundStartRecipientV1({ binding, installationRecipient }:
  Pick<ExternalActionExecutionAuthorizationV1, 'binding' | 'installationRecipient'>): Promise<
    { kind: 'available'; recipient: VerifiedInstallationRecipientV1 } | { kind: 'missing' } | { kind: 'invalid' } | ActionExecuteFailure
  > {
  if (!installationRecipient) return { kind: 'missing' };
  if (!MachineInstallationMlDsa65PublicKeySchema.safeParse(installationRecipient.installationMlDsa65PublicKey).success) return { kind: 'invalid' };
  const input = { binding, installation: installationRecipient };
  const guestFull = binding.accountId !== binding.custodianAccountId && installationRecipient.accessClass === 'full';
  const checked = guestFull ? await checkGuestSessionInstallationRecipientV1(input) : undefined;
  if (checked && !checked.ok) return projectGuestInstallationRefusalV1(checked.reason);
  const verified = checked?.verified ?? await checkNamedInstallationRecipientV1(input);
  return verified ? { kind: 'available', recipient: await loadInstallationRecipientV1(verified) } : { kind: 'invalid' };
}

type GuestSessionInstallationRecipientInput = Readonly<{
  binding: InstallationRecipientInput['binding'] & Pick<ExternalActionExecutionAuthorizationBindingV1, 'accountId'>;
  installation: InstallationRecipientInput['installation'];
  managedId?: string;
}>;

export type GuestInstallationRefusalV1 = 'admission_unavailable' | 'machine_key_changed' | 'computer_owner_encryption_disabled';

type CheckedInstallationRecipient =
  | { ok: true; verified: CheckedInstallation }
  | { ok: false; reason: GuestInstallationRefusalV1 };

/** Verifies the exact foreign installation for Session birth and later delivery. */
export async function checkGuestSessionInstallationRecipientV1(
  input: GuestSessionInstallationRecipientInput,
): Promise<CheckedInstallationRecipient> {
  const { binding, installation } = input;
  if (binding.accountId === binding.custodianAccountId) return { ok: false, reason: 'admission_unavailable' };
  if (installation.installationId !== binding.installationId) return { ok: false, reason: 'machine_key_changed' };
  const { custodianRecipient, installationBinding, accessClass } = installation;
  if (accessClass !== 'full' && (!custodianRecipient || !installationBinding)) {
    return { ok: false, reason: 'admission_unavailable' };
  }
  const verified = await checkNamedInstallationRecipientV1(input);
  return verified ? { ok: true, verified } : { ok: false, reason: 'machine_key_changed' };
}

export async function verifyGuestSessionInstallationRecipientV1(input: GuestSessionInstallationRecipientInput) {
  const checked = await checkGuestSessionInstallationRecipientV1(input);
  return checked.ok ? checked.verified : null;
}

/** Delivery on the requester's own computer keeps its existing Account-content pin. */
export async function checkActionDeliveryInstallationRecipientV1(
  { binding, installationRecipient }: Pick<ExternalActionExecutionAuthorizationV1, 'binding' | 'installationRecipient'>,
): Promise<CheckedInstallationRecipient> {
  if (!installationRecipient) return { ok: false, reason: 'admission_unavailable' };
  const input = { binding, installation: installationRecipient };
  if (binding.accountId !== binding.custodianAccountId && installationRecipient.accessClass === 'full') {
    return checkGuestSessionInstallationRecipientV1(input);
  }
  // Other deliveries use the Home-named keys and verify any complete custodian proof.
  const verified = await checkNamedInstallationRecipientV1(input);
  return verified ? { ok: true, verified } : { ok: false, reason: 'admission_unavailable' };
}

/** Whose installation controls the wake, including a custodian distinct from the resumed installation's. */
export function readManagedFiniteWakeControllerOwnerAccountIdV1(authorization: ExternalActionExecutionAuthorizationV1): string {
  const wake = authorization.managedFiniteWake;
  return wake?.controllerUsesInstalledSignIn ? authorization.binding.accountId
    : wake?.requesterCredentialDisclosure?.accountId ?? authorization.binding.custodianAccountId;
}

export async function checkManagedFiniteWakeInstallationRecipientV1(
  authorization: ExternalActionExecutionAuthorizationV1,
): Promise<CheckedInstallationRecipient> {
  const wake = authorization.managedFiniteWake;
  const controller = wake?.target.controller;
  if (!wake || !controller || wake.target.homeId !== authorization.binding.serverIdentityId) {
    return { ok: false, reason: 'admission_unavailable' };
  }
  const { installationMlDsa65PublicKey, installationXWingPublicKey, accessClass, installationBinding,
    custodianRecipient } = wake;
  return checkActionDeliveryInstallationRecipientV1({
    binding: { ...authorization.binding, ...controller, enrolledWorkflowRunStep: undefined,
      custodianAccountId: readManagedFiniteWakeControllerOwnerAccountIdV1(authorization) },
    installationRecipient: { installationId: controller.installationId, installationMlDsa65PublicKey, installationXWingPublicKey,
      accessClass, installationBinding, custodianRecipient },
  });
}

export function projectGuestInstallationRefusalV1(reason: GuestInstallationRefusalV1): ActionExecuteFailure {
  if (reason === 'machine_key_changed') return {
    ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false,
    failureCause: { phase: 'execution_authorization', errorClass: 'Error', httpStatus: null, errorCode: reason },
  };
  if (reason === 'computer_owner_encryption_disabled') return {
    ok: false, errorCode: reason, error: COMPUTER_OWNER_ENCRYPTION_DISABLED_MESSAGE, effectAttempted: false,
  };
  return { ok: false, errorCode: reason, error: reason, effectAttempted: false };
}

type RestrictedSpawnRecipientInput = Readonly<{
  binding: Pick<ExternalActionExecutionAuthorizationBindingV1,
    'actionId' | 'accountEncryptionMode' | 'accountId' | 'custodianAccountId' | 'serverIdentityId' | 'machineId' | 'installationId'
    | 'fullRequesterStart' | 'workflowRequesterConfirmation' | 'enrolledWorkflowRunStep' | 'restrictedWorkflowStart'
    | 'restrictedTarget' | 'restrictedReviewStartCodec'>;
  installation: NonNullable<ExternalActionExecutionAuthorizationV1['installationRecipient']>;
  /** The allocation a cold computer's sign-in was enrolled with; its binding is signed for exactly this one. */
  managedId?: string;
}>;

/**
 * The invocation, the Session or Workflow Run key and a background Run's accounts and Review key all use the same direct installation recipient.
 * Foreign starts use the Session recipient rules. A physically Restricted installation requires a matching binding.
 * The requester's own scoped starts and enrolled steps also require that binding.
 */
export async function checkRestrictedSpawnSessionRecipientV1({ binding, installation, managedId }:
  RestrictedSpawnRecipientInput): Promise<CheckedInstallationRecipient> {
  const sameAccount = binding.accountId === binding.custodianAccountId;
  const step = binding.enrolledWorkflowRunStep;
  // A signed Run birth already identifies the exact start. Check the recipient of its handover.
  const fullGuestRunBirth = !sameAccount && installation.accessClass === 'full' && requiresWorkflowRunBirthV1(binding);
  const scopedRun = binding.restrictedTarget === true && isScopedDetachedRunActionIdV1(binding.actionId);
  const scopedReview = binding.restrictedTarget === true && binding.restrictedReviewStartCodec === true;
  if ((binding.actionId !== 'session.spawn_new' && binding.actionId !== 'review.start' && binding.actionId !== 'workflow.run.start'
    && !isBackgroundRunRequestV1(binding.actionId) && !fullGuestRunBirth
    && !scopedRun && !scopedReview)
    || binding.accountEncryptionMode !== 'e2ee'
    || step && (binding.actionId !== 'session.spawn_new' || !sameAccount && !step.pressed)) return { ok: false, reason: 'admission_unavailable' };
  const recipient = { binding, installation, ...(managedId ? { managedId } : {}) };
  if (!sameAccount) return checkGuestSessionInstallationRecipientV1(recipient);
  const ownScopedStart = binding.restrictedWorkflowStart || step || scopedRun || scopedReview || installation.accessClass === 'restricted';
  if (!ownScopedStart || !installation.custodianRecipient || !installation.installationBinding) {
    return { ok: false, reason: 'admission_unavailable' };
  }
  const verified = await checkNamedInstallationRecipientV1(recipient);
  return verified ? { ok: true, verified } : { ok: false, reason: 'machine_key_changed' };
}

export async function verifyRestrictedSpawnSessionRecipientV1(input: RestrictedSpawnRecipientInput) {
  const checked = await checkRestrictedSpawnSessionRecipientV1(input);
  return checked.ok ? checked.verified : null;
}

export async function sealRestrictedSpawnSessionDataKeyV1(input: RestrictedSpawnRecipientInput & Readonly<{
  dataKey: Uint8Array;
  sessionId: string;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<Uint8Array<ArrayBuffer> | null> {
  const verified = await verifyRestrictedSpawnSessionRecipientV1(input);
  if (!verified) return null;
  const { sealAdmittedMachineInstallationDataKeyEnvelopeV1 } = await import('../../machines/identity/machineInstallationDataKeyV1.js');
  return sealAdmittedMachineInstallationDataKeyEnvelopeV1({
    installation: verified.expected, dataKey: input.dataKey, scope: { purpose: 'session', sessionId: input.sessionId }, randomBytes: input.randomBytes,
  });
}

type SessionGrantCredentialV1 = MachineSessionSecretGrantSubjectV1['credential'];

/**
 * Project only revision-pinned shared Saved Secrets an installed Session can receive, each
 * with the grant credential the writer seals and the Machine reads back.
 */
export function readRestrictedSpawnSavedSecretSelectionV1(overlay: SecretReferenceOverlayV1) {
  const selected: { name: string; ref: string; credential: Extract<SessionGrantCredentialV1, { kind: 'savedSecret' }> }[] = [];
  for (const name of listSecretReferenceOverlayV1BindingNames(overlay)) {
    const reference = readSecretReferenceOverlayV1Reference(overlay, name);
    if (!reference || reference.revision === undefined) return null;
    const parsed = parseSavedSecretRefV1(reference.ref);
    if (parsed.kind !== 'shared_resource') return null;
    // One Session holds one revision of a resource.
    if (selected.some(({ credential }) => credential.resourceId === parsed.resourceId
      && credential.resourceRevision !== reference.revision)) return null;
    selected.push({ name, ref: reference.ref,
      credential: { kind: 'savedSecret', resourceId: parsed.resourceId, resourceRevision: reference.revision } });
  }
  return selected;
}

/** What the person's own devices keep about the computer a start sends account material to. */
export function projectSessionSentSecretsV1(target: Readonly<{
  machineId: string;
  installationId: string;
  installationXWingPublicKey: string;
}>,
  overlay: SecretReferenceOverlayV1 | undefined, providerGrants: readonly Readonly<{ name: string }>[] = []): SessionSentSecretsV1 | undefined {
  const sent = overlay ? readRestrictedSpawnSavedSecretSelectionV1(overlay) : [];
  if (!sent) return undefined;
  const providerNames = new Set(providerGrants.map(({ name }) => name));
  const otherIds = new Set(sent.filter(({ name }) => !providerNames.has(name)).map(({ credential }) => credential.resourceId));
  const resourceIds = [...new Set(sent.map(({ credential }) => credential.resourceId))];
  const providerOnlyResourceIds = resourceIds.filter(id => !otherIds.has(id));
  return { ...target, resourceIds, ...(providerOnlyResourceIds.length ? { providerOnlyResourceIds } : {}) };
}

/** The same selection from a start as it was sent: `undefined` when it names no secret, `null` when one can't be received. */
export function readSentStartSavedSecretSelectionV1(secretReferenceOverlay: unknown) {
  if (secretReferenceOverlay === undefined) return undefined;
  const overlay = SecretReferenceOverlayV1Schema.safeParse(secretReferenceOverlay);
  return overlay.success ? readRestrictedSpawnSavedSecretSelectionV1(overlay.data) : null;
}

/**
 * The one connected account picked per service for a start on another person's Machine.
 * A Pool names several accounts rather than the one for this start, so it refuses.
 */
export function readRestrictedSpawnConnectedServiceSelectionV1(input: Readonly<{
  connectedServices: ConnectedServiceBindingsV2 | null | undefined;
}>) {
  const selected: { serviceId: string; credential: Extract<SessionGrantCredentialV1, { kind: 'connectedService' }> }[] = [];
  for (const [serviceId, binding] of Object.entries(input.connectedServices?.bindingsByServiceId ?? {})) {
    if (binding.source !== 'connected') continue;
    const service = parseQualifiedPluginContributionKey(serviceId);
    if (binding.selection !== 'profile' || !service) return null;
    selected.push({ serviceId, credential: { kind: 'connectedService',
      service: { pluginId: service.pluginId, localId: service.localId }, accountId: binding.profileId } });
  }
  return selected;
}

type TeamPick<TKind extends SessionTeamCredentialBindingIntentV1['slot']['kind']> = Extract<SessionTeamCredentialBindingIntentV1, { resourceId: string }>
  & Readonly<{ slot: Extract<SessionTeamCredentialBindingIntentV1['slot'], { kind: TKind }> }>;
type TeamDirectGrant<TUse> = Readonly<{ credential: Extract<SessionGrantCredentialV1, { kind: 'teamCredential' }>; use: TUse }>;

/**
 * The member's Team picks for a start on another person's Machine. A direct pick comes with the grant credential the
 * writer seals and what it opens, for a purpose the shared account its service selection discloses. A brokered model
 * hands nothing over; the Machine reaches it with the member's sign-in. Brokered purposes and vendor-native models have no route there.
 */
export function readRestrictedSpawnTeamSelectionV1(input: Readonly<{
  connectedServices: ConnectedServiceBindingsV2 | null | undefined;
  teamCredentialBindings: SessionTeamCredentialBindingIntentListV1 | null | undefined;
  modelSelection: SessionModelSelection | null | undefined;
}>) {
  const selected: (
    | Readonly<{ pick: TeamPick<'connected_service_purpose'>;
        direct: TeamDirectGrant<Pick<TeamPick<'connected_service_purpose'>, 'slot'> & Readonly<{ disclosedMember: QualifiedConnectedAccountRef }>> }>
    | Readonly<{ pick: TeamPick<'provider_model'>; direct?: TeamDirectGrant<Pick<TeamPick<'provider_model'>, 'slot'>> }>
  )[] = [];
  const services = Object.values(input.connectedServices?.bindingsByServiceId ?? {});
  for (const pick of input.teamCredentialBindings ?? []) {
    if (pick.resourceId === null || pick.deliveryMode !== 'direct' || pick.slot.kind !== 'connected_service_purpose') continue;
    const members = services.flatMap(binding => binding.source === 'team_resource' && binding.deliveryMode === 'direct'
      && binding.resourceId === pick.resourceId ? [binding.disclosedMember] : []);
    const disclosedMember = members[0];
    if (pick.teamId === undefined || !disclosedMember
      || members.some(member => !sameQualifiedConnectedAccountRef(member, disclosedMember))) return null;
    selected.push({ pick: { ...pick, slot: pick.slot }, direct: { use: { slot: pick.slot, disclosedMember }, credential: { kind: 'teamCredential',
      teamId: pick.teamId, resourceId: pick.resourceId, resourceRevision: pick.expectedResourceRevision } } });
  }
  const model = readTeamCredentialProviderModelSelection({ modelSelection: input.modelSelection,
    ...(input.teamCredentialBindings ? { teamCredentialBindings: input.teamCredentialBindings } : {}) });
  if (model && model.deliveryMode !== 'vendor-native') {
    const { teamId, resourceId, expectedResourceRevision, deliveryMode, agentTargetKey, modelId } = model;
    const slot = { kind: 'provider_model' as const };
    const authored = findAssignedProviderModelCredentialBinding(input.teamCredentialBindings);
    const exactSelection = deliveryMode === 'direct' && authored?.deliveryMode === 'direct'
      && authored.teamId === teamId && authored.resourceId === resourceId
      && authored.expectedResourceRevision === expectedResourceRevision
      && authored.providerModelSelection?.agentTargetKey === agentTargetKey && authored.providerModelSelection.modelId === modelId
      ? authored.providerModelSelection : undefined;
    selected.push({ pick: { v: 1, slot, teamId, resourceId, expectedResourceRevision, deliveryMode,
      providerModelSelection: exactSelection ?? { agentTargetKey, modelId } },
      ...(deliveryMode === 'direct' ? { direct: { use: { slot }, credential: { kind: 'teamCredential', teamId, resourceId, resourceRevision: expectedResourceRevision } } } : {}) });
  }
  return selected;
}

/** An explicit direct Team account in a Run start uses the Session selection. */
export function readRequesterRunTeamCredentialSelectionV1(input: unknown, parentSessionId?: string): RequesterRunTeamCredentialSelectionV1 | null {
  const raw = readRecord(input);
  const connectedServices = ConnectedServiceBindingsV2IngressSchema.safeParse(raw.connectedServices);
  const bindings = SessionTeamCredentialBindingIntentsV1Schema.safeParse(raw.teamCredentialBindings);
  if (!connectedServices.success || !bindings.success) return null;
  const picks = readRestrictedSpawnTeamSelectionV1({
    connectedServices: connectedServices.data, teamCredentialBindings: bindings.data, modelSelection: undefined,
  });
  if (picks?.length !== 1) return null;
  const selected = picks[0]?.direct;
  if (!selected || !('disclosedMember' in selected.use)) return null;
  const { teamId, resourceRevision, resourceId } = selected.credential;
  return { teamId, resourceRevision, use: { resourceId, ...selected.use }, ...(parentSessionId ? { parentSessionId } : {}) };
}

/**
 * A connected account the person just opened, as its Session grant carries it:
 * only what its mode may lend (the export owner), values only, no references.
 */
export function projectConnectedServiceSessionGrantContentV1(input: ConnectedAccountExportDeclarationV1 & Readonly<{
  authenticationModeId: string;
  credentialRevision: ConnectedServiceCredentialRevisionV1;
  credential: QualifiedConnectedAccountCredentialPayloadV1;
  /** The account's own settings, or null where it has none. They travel sealed like the credential, secret ones only with a whole key. */
  configuration: Readonly<{ values: Readonly<Record<string, JsonValue>>; secretValues?: Readonly<Record<string, string>> }> | null;
  nowMs: number;
  /** Whether the requester is also the destination Machine’s custodian. */
  ownMachine?: boolean;
}>): Readonly<{ ok: true; content: Extract<MachineSessionSecretGrantContentV1, { kind: 'connectedService' }> }>
  | Extract<ConnectedAccountLendableMaterialV1, { ok: false }>
  | Readonly<{ ok: false; code: NonNullable<ReturnType<typeof readPersonalConnectedAccountSessionRefusalV1>> }> {
  const refusal = readPersonalConnectedAccountSessionRefusalV1(input, input.ownMachine === true);
  if (refusal) return { ok: false, code: refusal };
  const lendable = projectConnectedAccountLendableMaterialV1(input);
  if (!lendable.ok) return lendable;
  if (lendable.credential.secretRefs !== undefined) return { ok: false, code: 'connected_account_not_lendable' };
  return { ok: true, content: { kind: 'connectedService', authenticationModeId: input.authenticationModeId,
    credentialRevision: input.credentialRevision, payload: { v: 1, values: { ...lendable.credential.values } },
    ...(input.configuration ? { configuration: { values: { ...input.configuration.values }, secretValues: input.accessOnlyExport ? {} : { ...input.configuration.secretValues } } } : {}) } };
}

/** One picked credential and the member's own opener for it; `null` means it can't be handed over. */
export type RestrictedSpawnSelectedGrantV1 = Readonly<{
  credential: SessionGrantCredentialV1;
  open(): Promise<MachineSessionSecretGrantContentV1 | null>;
  optional?: true;
}>;

/** Seal each available credential to the admitted installation for this one Session. */
export async function sealRestrictedSpawnSelectedGrantsV1(input: Readonly<{
  binding: ExternalActionExecutionAuthorizationBindingV1;
  installation: NonNullable<ExternalActionExecutionAuthorizationV1['installationRecipient']>;
  sessionId: string;
  /** The Session's own data key. `null` only for a plain Session. */
  sessionCipher: SessionDataKeyCipher | null;
  selected: readonly RestrictedSpawnSelectedGrantV1[];
  randomBytes: (length: number) => Uint8Array;
}>): Promise<Extract<SessionSecretGrantRequestV1, { operation: 'set' }> | null> {
  const { binding, installation, sessionId, sessionCipher } = input;
  if ((binding.accountEncryptionMode === 'e2ee') !== (sessionCipher !== null)) return null;
  const selection = binding.sessionDirectTeamModel;
  const isStart = binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && startsWithoutRequesterAccountKeyV1(binding);
  const isModelChange = binding.actionId === SESSION_MODEL_SET_ACTION_ID_V1 && binding.sessionDirectTeamModelNeedsGrant === true
    && binding.target.kind === 'session'
    && binding.target.sessionId === sessionId && selection?.deliveryMode === 'direct' && input.selected.length === 1
    && input.selected.every(({ credential }) => credential.kind === 'teamCredential' && credential.teamId === selection.teamId
      && credential.resourceId === selection.resourceId && credential.resourceRevision === selection.expectedResourceRevision);
  if ((!isStart && !isModelChange) || binding.installationId !== installation.installationId) return null;
  const installationXWingPublicKey = decodeCanonicalBase64UrlFixedLength(installation.installationXWingPublicKey,
    XWING_DRAFT11_PUBLIC_KEY_BYTES);
  if (!installationXWingPublicKey) return null;
  const target = { sessionId, machineId: binding.machineId, installationId: binding.installationId };
  const { sealMachineSessionSecretGrantV1 } = await import('../../deployments/machineSessionSecretGrantV1.js');
  const { machineSecretGrantSubjectKey } = await import('../../deployments/machineSecretGrantV1.js');
  const grants = [];
  const sealed = new Set<string>();
  const optionalConnectedAccounts: QualifiedConnectedAccountRef[] = [];
  for (const { credential, open, optional } of input.selected) {
    const subject = { v: 1 as const, kind: 'session' as const, ...target, credential };
    const key = machineSecretGrantSubjectKey(subject);
    if (sealed.has(key)) continue;
    if (optional && (!isStart || credential.kind !== 'connectedService')) return null;
    const content = await open();
    if (content === null) {
      if (optional) continue;
      return null;
    }
    if (optional && credential.kind === 'connectedService') {
      optionalConnectedAccounts.push({ service: credential.service, accountId: credential.accountId });
    }
    grants.push(await sealMachineSessionSecretGrantV1({
      issuer: { homeId: binding.serverIdentityId, accountId: binding.accountId },
      subject, content, installationXWingPublicKey, sessionCipher, randomBytes: input.randomBytes,
    }));
    sealed.add(key);
  }
  return { operation: 'set', ...target, grants, ...(optionalConnectedAccounts.length ? { optionalConnectedAccounts } : {}) };
}

type RestrictedSpawnKeyPublicationInput = Readonly<{
  authorization: Pick<ExternalActionExecutionAuthorizationV1, 'binding'>;
  installation: NonNullable<ExternalActionExecutionAuthorizationV1['installationRecipient']>;
  sessionId: string;
  dataKey: Uint8Array | undefined;
  managedId?: string;
  randomBytes: (length: number) => Uint8Array;
  checkCurrent: () => void | Promise<void>;
  request: (method: 'POST' | 'PUT', path: string, body: unknown, headers?: Readonly<Record<string, string>>)
    => Promise<Readonly<{ status: number; ok: boolean; body: unknown }>>;
}>;

/** The start can't be published any more. A lost or unreadable answer stays an ordinary Error. */
async function refusedSpawnPublication(code: string, message: string): Promise<Error> {
  const { restorePluginErrorFromWire } = await import('../../plugins/errors.js');
  return restorePluginErrorFromWire({ name: 'PluginError', code, message });
}

async function failedAccessKeyPublication(status: number, message: string): Promise<Error> {
  return status === 404 ? refusedSpawnPublication('session_unavailable', message)
    : status === 409 ? refusedSpawnPublication('machine_unavailable', message) : new Error(message);
}

/** Bind the started Session to its Machine, with an encrypted Session's key sealed to that installation. */
export async function publishRestrictedSpawnSessionKeyV1(input: RestrictedSpawnKeyPublicationInput): Promise<void> {
  const { authorization: { binding }, installation, sessionId, dataKey, managedId, randomBytes, checkCurrent, request } = input;
  const path = `/v1/access-keys/${encodeURIComponent(sessionId)}/${encodeURIComponent(binding.machineId)}`;
  const machineEnvelope = dataKey ? await sealRestrictedSpawnSessionDataKeyV1({ binding, installation, sessionId, dataKey, managedId, randomBytes }) : null;
  if (binding.accountEncryptionMode === 'e2ee' && !machineEnvelope) throw await refusedSpawnPublication('machine_unavailable', 'Session Machine recipient unavailable');
  const envelopeFields = machineEnvelope ? { machineEnvelope: encodeBase64(machineEnvelope) } : {};
  await checkCurrent();
  const key = await request('POST', path, { data: `session-machine-control:${encodeBase64(randomBytes(16), 'base64url')}`, ...envelopeFields });
  await checkCurrent();
  const keyBody = readRecord(key.body);
  if (!(key.ok && keyBody.success === true) && !(key.status === 409 && keyBody.error === 'Access key already exists')) {
    throw await failedAccessKeyPublication(key.status, `Session Machine access-key publication failed (${key.status})`);
  }
  if (key.status === 409 && machineEnvelope) {
    const repair = await request('PUT', `${path}/machine-envelope`, envelopeFields);
    await checkCurrent();
    const repairBody = readRecord(repair.body);
    if (!(repair.ok && repairBody.success === true) && !(repair.status === 409 && repairBody.error === 'machine-envelope-already-set')) {
      throw await failedAccessKeyPublication(repair.status, `Session Machine key envelope publication failed (${repair.status})`);
    }
  }
}

/** Publish the grants and Machine binding for an accepted signed Session Start. */
export async function publishRestrictedSpawnSessionV1(input: RestrictedSpawnKeyPublicationInput & Readonly<{
  authorization: Pick<ExternalActionExecutionAuthorizationV1, 'token'>;
  createSessionCipher: (dataKey: Uint8Array) => SessionDataKeyCipher;
  selected: readonly RestrictedSpawnSelectedGrantV1[];
  teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1;
}>): Promise<void> {
  const { authorization: { binding, token }, installation, sessionId, dataKey, randomBytes, checkCurrent, request } = input;
  const { RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER, SessionSecretGrantResultV1Schema } =
    await import('../../deployments/machineSessionSecretGrantV1.js');
  const sealSelected = async () => {
    const grants = await sealRestrictedSpawnSelectedGrantsV1({ binding, installation, sessionId, selected: input.selected, randomBytes,
      sessionCipher: dataKey ? input.createSessionCipher(dataKey) : null });
    if (!grants) throw await refusedSpawnPublication('grant_invalid', 'Selected Session grants are unavailable');
    await checkCurrent();
    return grants;
  };
  const teamCredentialBindings = input.teamCredentialBindings;
  // Direct Team material becomes available to the requester after Home records the Session pick.
  const grants = teamCredentialBindings?.length ? null : await sealSelected();
  await publishRestrictedSpawnSessionKeyV1(input);
  const publishGrants = async (grantRequest: SessionSecretGrantRequestV1) => {
    const published = await request('POST', `/v1/sessions/${encodeURIComponent(sessionId)}/machine-secret-grants`, grantRequest,
      { [RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER]: token });
    await checkCurrent();
    const result = SessionSecretGrantResultV1Schema.safeParse(published.body);
    if (published.ok && result.success && result.data.ok) return;
    const message = `Selected Session grant publication failed (${published.status})`;
    if (!result.success || result.data.ok) throw new Error(message);
    const { error, reason } = result.data;
    // Without a Team credential the refused account is the person's own.
    throw await refusedSpawnPublication(reason && teamCredentialBindings?.length ? teamCredentialRefusalCodeV1(reason) : reason ?? error, message);
  };
  if (teamCredentialBindings?.length) {
    await publishGrants({ operation: 'pick', sessionId, machineId: binding.machineId,
      installationId: binding.installationId, teamCredentialBindings });
  }
  await publishGrants(grants ?? await sealSelected());
}

/** Publication follows the committed birth. A typed refusal leaves that Session in place; only a lost answer is unknown. */
export function projectRestrictedSpawnPublicationFailureV1(error: unknown, sessionId: string): ActionExecuteFailure {
  const failureCause = projectActionFailureCauseV1(error, 'external_action.session_birth.publish');
  const errorCode = 'kind' in failureCause ? null : failureCause.errorCode;
  if (errorCode && !isActionOutcomeUnknownErrorCodeV1(errorCode)
    && (isPluginError(error) || errorCode === PAIRING_CONTENT_RELINK_REQUIRED)) {
    const teamCredential = SessionRuntimeTeamCredentialDenialDetailsV1Schema.safeParse(
      readRecord(readRecord(error).details).teamCredential,
    ).data;
    return { ok: false, errorCode, error: errorCode, effectAttempted: true,
      details: { sessionId, ...(teamCredential?.reasonCode === errorCode ? { teamCredential } : {}) }, failureCause };
  }
  return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', failureCause };
}

/** The admitted root reserves one Prepare child, retaining signed callers' existing creation namespaces. */
export function deriveDeploymentPrepareSessionCreationIdentityV1(binding: ExternalActionExecutionAuthorizationBindingV1): Readonly<{
  requestId: string; creationKey: string; sessionCreationTag: string;
}> | null {
  if (binding.actionId !== 'deployments.prepare') return null;
  const requestId = deriveActionChildRequestIdV1({ parentRequestId: binding.requestId,
    parentActionId: 'deployments.prepare', childActionId: 'session.spawn_new', position: 0 });
  const creationKey = `action-request:${requestId}`;
  const sessionOrigin = binding.sessionActionOrigin;
  const workflowOrigin = binding.workflowActionOrigin;
  const sessionCreationTag = sessionOrigin
    ? deriveSessionCreationTagV1({ callerCreationNamespace: JSON.stringify(['session', binding.serverIdentityId,
      binding.accountId, sessionOrigin.caller.sessionId]), creationKey })
    : workflowOrigin ? deriveWorkflowSessionCreationTag(binding.serverIdentityId, workflowOrigin.runId, creationKey)
    : deriveSessionCreationTagV1({ callerCreationNamespace: JSON.stringify(['deployment-prepare',
      binding.serverIdentityId, binding.accountId]), creationKey });
  return { requestId, creationKey, sessionCreationTag };
}

/** The installed receiver binds its actual birth request to the original reviewed public child. */
export const SessionActionChildCreationProofV1Schema: z.ZodMiniObject<{
    v: z.ZodMiniLiteral<1>;
    machineAdmission: typeof SocketRpcMachineAdmissionContextV1Schema;
    sourceExecution: typeof WorkspaceSyncSourceExecutionV1Schema;
    proof: typeof MachineInstallationProofV1Schema;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  machineAdmission: SocketRpcMachineAdmissionContextV1Schema,
  sourceExecution: WorkspaceSyncSourceExecutionV1Schema,
  proof: MachineInstallationProofV1Schema,
}).check(z.refine(value => isSessionActionChildCreationRootV1(value.sourceExecution.externalActionExecution.authorization.binding.actionId)
  && value.sourceExecution.externalActionExecution.effectActionId === 'session.spawn_new'
  && value.sourceExecution.originalActionEnvelope !== undefined
  && value.sourceExecution.method === `${value.machineAdmission.machineId}:${RPC_METHODS.SESSION_SPAWN_NEW}`)));
export type SessionActionChildCreationProofV1 = z.infer<typeof SessionActionChildCreationProofV1Schema>;

export const DiscussionModelSessionCreationProofV1Schema: typeof SessionActionChildCreationProofV1Schema = lazyZodSchema(() => SessionActionChildCreationProofV1Schema
  .check(z.refine(value => value.sourceExecution.externalActionExecution.authorization.binding.actionId === 'discussion.second_opinion.start')));
export type DiscussionModelSessionCreationProofV1 = z.infer<typeof DiscussionModelSessionCreationProofV1Schema>;

/** Host-private callback; credentials and installation keys never enter Session spawn data. */
export type SessionCreationAuthorizationV1 = Readonly<{
  token: string;
  prepareRequestProof?: (body: Readonly<Record<string, unknown>>) => Promise<SessionActionChildCreationProofV1>;
}>;

export function buildSessionActionChildCreationProofPayloadV1(input: Readonly<{
  machineAdmission: SessionActionChildCreationProofV1['machineAdmission'];
  sourceExecution: SessionActionChildCreationProofV1['sourceExecution'];
  body: Readonly<Record<string, unknown>>;
}>) {
  return {
    version: 1 as const, machineId: input.machineAdmission.machineId,
    installationId: input.machineAdmission.installationId, accountId: input.machineAdmission.custodianAccountId,
    sessionCreation: {
      sourceExecutionDigest: computeCanonicalDomainSeparatedDigest('happier-session-creation-source-v1', [createCanonicalJsonSigningInput(input.sourceExecution)]),
      requestBodyDigest: computeCanonicalDomainSeparatedDigest('happier-session-creation-body-v1', [createCanonicalJsonSigningInput(input.body)]),
    },
  };
}

export const buildDiscussionModelSessionCreationProofPayloadV1 = buildSessionActionChildCreationProofPayloadV1;
