import { exchangeAfterHomeReconnect, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { placementFromManagedCreation } from '@/session/creation/retainedSessionPlacement';
import { normalizeSpawnSessionErrorDetail, SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import { readConnectedServiceMaterializationIdentityV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/connectedServiceMaterializationIdentityV1';
import { normalizeSpawnSessionNonceResolution } from '@happier-dev/protocol/sessions/spawnSessionNonce';
import { buildSpawnedFirstTurnLocalId, buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import { SessionCreationCorrespondenceV1ReadSchema, sessionCreationCorrespondenceMatchesV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { isResolvedSessionProjectFilesV1, type SessionProjectFilesV1 } from '@happier-dev/protocol/machines/machineIsolationV1';
import { withSessionNativeSandbox } from '@/session/shared/sessionCreationCorrespondence';
import { commitPreparedSessionBirthV1 } from '@happier-dev/protocol/sessions/creation/sessionPreparedBirthV1';
import { mergeSessionBirthMemoryV1, migrateRetainedSessionWorkContextV1 } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { prepareSessionMemoryInheritance } from '@/agent/prompting/coding/sessionPromptStack';
import { DEFAULT_SESSION_WEBHOOK_TIMEOUT_MS } from '@happier-dev/protocol/sessions/creation/sessionSpawnBudget';
import { SessionForkFilesNotCopiedV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionAttestedContextV1Schema, type SessionAttestedContextV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { countSessionStructuredInputAttachmentsV1, hasSessionInputContentV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAuthoringV1';
import { SessionRolesV1Schema } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { supportsMachineSessionSpawnProtocolVersionV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import type { BackendTargetRefV2, ExecutionRunStartResponse, MachinePoolSelectionOriginV1, SessionCreationCorrespondenceV1, SessionCreationTagV1, SessionSpawnNewInitialInputDispositionV1, SessionSpawnSourceContextV1, SessionOrganizationPlacementV1, SpawnSessionNonceResolution, PluginSessionInputAttachmentV1, RawIngressStructuredInputV1, SessionForkFilesNotCopiedV1 } from '@happier-dev/protocol';
import { readSessionModelSelectionProviderConnectionId, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import type { SessionSpawnNewInitialInputV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { SessionRetainedCopyFactV1 } from '@happier-dev/protocol/sessions/creation/sessionRetainedCopyV1';
import type { SessionCreationHostContinuationV1 } from '@happier-dev/protocol/actions/executor/types';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError, readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { projectSessionCreationRpcMethodUnavailableReasonV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import { randomUUID } from 'node:crypto';
import { isDefiniteSpawnPreAdmissionRejection, waitsForAgentSignIn } from './spawnPreAdmissionRejection';
import { settleCommittedSessionLaunchFailure } from './settleCommittedSessionLaunchFailure';
import os from 'node:os';
import { pickSessionCreateOriginFields } from '@/session/shared/sessionCreateOrigin';
import { applyInitialSessionCreationFactsToMetadata, buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { resolveAvailableAccountSettingsSnapshot } from '@/settings/accountSettings/resolveAvailableAccountSettings';
import { readForkSessionBirthSettings, type ForkBirthReadContext } from '@/session/creation/readForkSessionBirthSettings';

import { createAuthenticationHttpStatusError, isAuthenticationStatus } from '@/api/client/httpStatusError';
import { validateStoredAuthTokenAgainstActiveServer } from '@/auth/validateStoredAuthTokenAgainstActiveServer';
import type { StoredCredentials } from '@/persistence';
import {
  SpawnDaemonSessionRequestSchema,
  type SpawnDaemonSessionRequest,
} from '@/rpc/handlers/spawnSessionOptionsContract';
import type { SessionMessageCollectBirthV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { readMachineOperationProtocolCapabilitiesV1 } from '@/api/machine/machineOperationProtocolCapabilities';
import {
  fetchSessionById,
  fetchSessionOrganizationPlacement,
  getOrCreateSessionByTag,
  lookupSessionsByTags,
} from '@/session/transport/http/sessionsHttp';
import { readSessionMetadataViews, tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { callExactMachineRpc, readMachineRpcRequestDisposition, withSharedMachineRpcTransport } from '@/session/transport/rpc/machineRpc';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { summarizeSessionRecord, summarizeSessionRowWithMetadata, type SessionSummary } from '@/cli/output/session/sessionSummary';
import { openSessionEventSource } from '@/session/transport/socket/sessionSocketAgentState';
import { logger } from '@/utils/logger';
import { sendSessionMessage } from './sendSessionMessage';
import { ensureSessionMachineAccessKeyBinding } from '@/api/session/ensureSessionMachineAccessKeyBinding';
import { normalizeServerHttpBaseUrl, resolveServerHttpBaseUrl } from '@/session/transport/http/serverHttpBaseUrl';
import type { RequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { submitSpawnInitialInput } from './submitSpawnInitialInput';
import { runWithScopedSessionTransportSeed } from './resolveSessionTransportContext';
import { abandonSpawnedSessionBestEffort, awaitSpawnedSessionId, type SpawnSessionNonceResolver } from './awaitSpawnedSessionId';
import { archiveSessionOnceInactive } from './archiveSessionOnceInactive';
import { requestSessionStop } from './requestSessionStop';
import { createSessionCreationSpawnNonce } from '@/session/shared/spawnNonce';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { measureSessionLaunchPhase, startSessionLaunchPhase } from '@/session/creation/sessionLaunchTiming';
import { seedForkVisualsBestEffort } from '@/session/fork/seedForkVisuals';
import { assertAccountContentKeysAvailable, type ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';
import {
  createConnectedServiceChildLaunchContext,
  type ConnectedServiceChildLaunchContext,
} from '@/session/fork/connectedServiceForkLaunchContext';

/**
 * Host-private local path for an exact daemon's canonical spawn lifecycle.
 * It is intentionally consumed only after the public V2 Action owner has
 * normalized identity and policy; it is never another ingress schema.
 */
export type DirectSpawnedSessionTransport = Readonly<{
  spawn: (
    request: SpawnDaemonSessionRequest,
    options?: Readonly<{ signal?: AbortSignal; localActionContext?: import('@/api/rpc/types').RpcLocalActionContext }> & Pick<SpawnSessionOptions, 'creationAuthorization' | 'callerInputConstraints' | 'requesterSessionBootstrap' | 'multiProviderPoolLaunchAdmission'>,
  ) => Promise<unknown>;
  resolveSpawnSessionByNonce: (
    spawnNonce: string,
    options?: Readonly<{ signal?: AbortSignal; timeoutMs?: number }>,
  ) => Promise<SpawnSessionNonceResolution>;
}>;

/**
 * Immutable source lineage a Replay-seeded child is created from.
 *
 * Reused on the create path (persisted into the child's `forkV1`/`replaySeedV1`)
 * and on the rejoin path (authenticating that a reused creation identity names
 * the same source recipe before any input or navigation).
 */
export type ReplaySeededCreationSourceRecipe = Readonly<{
  sourceSessionId: string;
  cutoffSeqInclusive: number;
}>;

/**
 * Replay-seeded creation mode for the canonical creator.
 *
 * The Session row is committed here, with the canonical creation metadata
 * already composed by `buildReplaySeededSpawnRecipe`, and the launched runner
 * attaches to that exact row. This replaces the retired second Replay row
 * creator so one owner holds row creation, create-or-rejoin settlement, and
 * orphan cleanup for every Replay ingress.
 */
export type ReplaySeededSessionCreationV1 = Readonly<{
  /**
   * Durable per-attempt creation identity supplied by the invoking ingress.
   * Each ingress keeps its own existing retry key: spawn_new passes its
   * `sessionCreationTag`, the replay fork its fork nonce, and the legacy
   * continue-with-replay ingress its existing replay nonce/tag.
   */
  tag: string;
  /** Legacy creation-metadata `flavor` recorded for the child. */
  flavor: string;
  /** Canonical creation metadata from `buildReplaySeededSpawnRecipe`. */
  metadata: Record<string, unknown>;
  sourceRecipe: ReplaySeededCreationSourceRecipe;
}>;

/** The same row commit/attach lifecycle with optional Replay lineage. */
type SeededSessionCreationV1 = Omit<ReplaySeededSessionCreationV1, 'flavor' | 'sourceRecipe'>
  & Partial<Pick<ReplaySeededSessionCreationV1, 'flavor' | 'sourceRecipe'>>;

export type CreateSpawnedSessionParams = Readonly<import('@happier-dev/protocol').SessionCreateOriginFieldsV1 & {
  homeReadConnection?: HomeReadConnection;
  poolWorkerStart?: import('@happier-dev/protocol/machines/pools/v1').MachinePoolWorkerStartV1;
  credentials: StoredCredentials;
  /** Private Account custody established by the receiving Action owner for this bearer and Home. */
  admittedAccount?: Pick<RequesterAccountActionTransportContext, 'credentials' | 'serverHttpBaseUrl' | 'isCurrent'>;
  /** Local launch log correlation, available before the Session ID is settled. */
  launchOperationId?: string;
  /**
   * Host-admitted requester Account fact; never accepted from public spawn input. `null`: this
   * Machine may not read the requester's Account (another person's Restricted start), so nothing
   * reads it here, and above all not with the installed credentials.
   */
  accountEncryptionCurrentness?: AccountEncryptionCurrentnessResponse | null;
  /** Authenticated target Home used by qualified Context preparation; never persisted in spawn input. */
  serverId?: string;
  /** Portable Home identity already observed by the authenticated Action owner. */
  serverIdentityId?: string | null;
  /** Invocation-local Account policy supplied by the authenticated Action owner. */
  accountSettings?: Readonly<Record<string, unknown>>;
  directoryKind?: 'path' | 'managed';
  /**
   * Session creation is always dispatched to this exact machine.
   *
   * Optional only when `directTransport` is supplied: that transport IS the
   * exact target, so an in-process daemon ingress with no machine identity of
   * its own cannot silently fan out to another machine.
   */
  machineId?: string;
  /** Released remote-daemon compatibility projection and configured ACP target. */
  backendTarget?: BackendTargetRefV2;
  sessionCreationTag?: SessionCreationTagV1;
  initialInputAuthorization?: import('@happier-dev/protocol/actions/externalActionApi').ExternalActionExecutionAuthorizationV1;
  sessionCreationCorrespondence?: SessionCreationCorrespondenceV1;
  /** Distinguishes an explicit native choice from the receiver's derived default. */
  authoredNativeSandbox?: 'on' | 'off';
  /** Host-only authored operands; retained creation fills only deferred clone facts. */
  authoredProjectFiles?: SessionProjectFilesV1;
  /** Host policy placement resolves only after the existing creation owner finds no retained Session. */
  prepareSessionIsolation?: () => Promise<Readonly<{
    sessionCreationCorrespondence: SessionCreationCorrespondenceV1;
    directory?: string;
    directoryKind?: 'path' | 'managed';
    managedTargetPlacement?: import('@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2').SessionManagedTargetPlacementV1;
    nativeSandbox?: 'on' | 'off';
  }> | undefined>;
  /** Opens the folder a sandbox copies from; a retry needs it when the first copy failed before recording it. */
  openProjectFilesSource?: (projectFiles: import('@happier-dev/protocol/machines/machineIsolationV1').ResolvedSessionProjectFilesV1 | undefined) =>
    Promise<Pick<import('@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2').SessionManagedTargetPlacementV1, 'projectFilesSourceWorkspace' | 'projectFiles'>>;
  /** Retain only the admitted creator's read capability; never resume launch or input. */
  describeSignIn?: (recipe: SessionCreationCorrespondenceV1['recipe']) => Promise<ExecutionRunStartResponse['signIn']>;
  observeSessionBirth?: NonNullable<import('@happier-dev/protocol/actions').ActionExecutorContext['operationAcceptance']>['observeSessionBirth'];
  /** Informational origin persisted only by the fresh canonical creator. */
  placementOrigin?: MachinePoolSelectionOriginV1;
  /** Run the Agent inside one of the person's managed targets (admitted by the Action approval owner). */
  managedTargetPlacement?: import('@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2').SessionManagedTargetPlacementV1;
  agentAccountSettings?: import('@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1').AdmittedAgentAccountSettingsV1;
  startProvenance?: import('@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1').SessionStartProvenanceV1;
  startSettingsApplied?: import('@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1').SessionStartSettingsV1;
  authoringOrigin?: import('@happier-dev/protocol/plugins/ui').PluginUiNewSessionSeedOriginV1;
  organizationPlacement?: SessionOrganizationPlacementV1;
  initialAccess?: import('@happier-dev/protocol').SessionInitialAccessDraftV1;
  initialTriggers?: readonly import('@happier-dev/protocol').SessionInitialTriggerAdmissionV1[];
  preparedFinalSessionId?: string;
  /** Birth-only preparation; an authenticated creation-key rejoin never re-admits drafts. */
  prepareInitialTriggers?: (preparedFinalSessionId: string) => Promise<readonly import('@happier-dev/protocol').SessionInitialTriggerAdmissionV1[]>;
  manager?: import('@happier-dev/protocol').SessionManagerV1;
  /** Projects the Action owner's choice only when the creation is fresh. */
  readAdmittedHelperQuietInterval?: () => number | null;
  readAdmittedSessionMessageCollect?: () => SessionMessageCollectBirthV1;
  /** Canonical Action host's resolved snapshot; never accepted from raw public Action input. */
  initialSessionRolesV1?: import('@happier-dev/protocol').SessionRolesV1;
  primaryTeamId?: string | null;
  modelSelection?: SessionModelSelection;
  /** Mutable presentation written only through the fresh create envelope. */
  initialTitle?: string;
  identity?: import('@happier-dev/protocol/sessions/identity/sessionBotV1').SessionIdentityAdditions;
  /** Host-admitted birth facts, deliberately absent from raw Machine spawn RPC. */
  attestedContext?: import('@happier-dev/protocol').SessionAttestedContextV1;
  memoryEnabled?: boolean;
  /** Selected at the owner's device for a scoped Crew birth. */
  admittedCrewLeadMemoryEnabled?: boolean;
  approvalProfileId?: string | null;
  /** Creation resolver provenance; never accepted from ordinary Action authoring. */
  approvalProfileTeamOrGroupDerived?: boolean;
  promptStack?: import('@happier-dev/protocol/sessions/context/sessionContextV1').SessionPromptStackV1;
  /** Fresh birth validates required qualified documents before any runner is dispatched. */
  preparePromptStack?: () => Promise<void>;
  /** Host preparation of committed Session content; never carried over spawn RPC. */
  beforeLaunch?: SessionCreationHostContinuationV1['beforeLaunch'];
  /** The admitted host signs exact requester HTTP requests; never serialized to a Machine RPC. */
  authorizeRequest?: Parameters<typeof getOrCreateSessionByTag>[0]['authorizeRequest'];
  /**
   * Private sidecar from a provenance-bounded predecessor approval-artifact
   * replay; never accepted from live Action/RPC ingress or sent as a server
   * Session tag.
   */
  legacyMetadataLabel?: string;
  initialInput?: Readonly<{
    text?: string;
    attachments?: readonly PluginSessionInputAttachmentV1[];
    structuredInput?: RawIngressStructuredInputV1;
    workStartPreferencesV1?: SessionSpawnNewInitialInputV1['workStartPreferencesV1'];
    reviewComments?: SessionSpawnNewInitialInputV1['reviewComments'];
  }>;
  buildInitialInputHandoff?: (localId: string) => Readonly<{
    meta?: Record<string, unknown>;
    inputAdmission: NonNullable<Parameters<typeof sendSessionMessage>[0]['inputAdmission']>;
    executionAuthority?: Parameters<typeof sendSessionMessage>[0]['executionAuthority'];
  }>;
  /** Authenticated target transport required for machine-only input admission. */
  machineAdmissionTransport?: NonNullable<
    Parameters<typeof sendSessionMessage>[0]['machineAdmissionTransport']
  >;
  /** Stable caller-owned identity for one launch attempt. */
  spawnNonce?: string;
  /**
   * Raw source intent retained only for canonical existing-row and
   * settled-child validation. It is host-private creator input, not a
   * machine-RPC field.
   */
  sourceContext?: SessionSpawnSourceContextV1;
  /**
   * Commit the Session row here, seeded from a resolved Replay recipe, and
   * attach the launched runner to it. Host preparation also uses this committed
   * birth owner; other ordinary authoring lets runner bootstrap create the row.
   */
  replaySeededCreation?: ReplaySeededSessionCreationV1;
  /** A local replay fork or continuation owns this fresh choice at row creation. */
  replayForkBirth?: ForkBirthReadContext;
  /** The fork's lazy history lease, for a Replay source written before a recovery-key replacement; never the child. */
  history?: ResourceDataKeyHistory;
  /**
   * A fork-owned projection already minted by the shared child-launch owner.
   * It keeps the committed row and its direct runner attachment on one identity.
   */
  connectedServiceChildLaunch?: ConnectedServiceChildLaunchContext;
  /** Resolve an already-submitted launch attempt without sending another spawn. */
  resumeOnly?: boolean;
  /** Authenticated same-input prior receipt, supplied only by the host's Action operation owner. */
  previousSessionCreationFailure?: Extract<import('@happier-dev/protocol').SessionSpawnNewResultV1, Readonly<{ type: 'error' }>>;
  /** Exact-daemon in-process transport for the closed server-origin bridge. */
  directTransport?: DirectSpawnedSessionTransport;
  /** In-process current-daemon transport; preserves the canonical RPC handlers. */
  machineActionTransport?: (
    method: string,
    request: unknown,
    options?: Readonly<{ signal?: AbortSignal }>,
  ) => Promise<unknown>;
  signal?: AbortSignal;
} & Partial<Pick<
  SpawnSessionOptions,
  | 'permissionMode'
  | 'allowedTools'
  | 'unlistedTools'
  | 'workspaceWrites'
  | 'workflowTriggerAsk'
  | 'nativeSandbox'
  | 'creationAuthorization'
  | 'callerInputConstraints'
  | 'permissionModeUpdatedAt'
  | 'agentModeId'
  | 'agentModeUpdatedAt'
  | 'accountSettingsVersionHint'
  | 'initialTranscriptAfterSeq'
  | 'executionAuthorization'
  | 'sessionConfigOptionOverrides'
  | 'profileId'
  | 'profileRevision'
  | 'secretReferenceOverlay'
  | 'environmentVariables'
  | 'resume'
  | 'approvedNewDirectoryCreation'
  | 'connectedServices'
  | 'connectedServicesUpdatedAt'
  | 'multiProviderPoolLaunchAdmission'
  | 'teamCredentialBindings'
  | 'capabilitySelection'
  | 'transcriptStorage'
  | 'terminal'
  | 'windowsRemoteSessionLaunchMode'
  | 'windowsRemoteSessionConsole'
  | 'windowsTerminalWindowName'
  | 'runtimeDescriptorV1'
  | 'agentSessionStartupInstructionsV1'
  | 'agentTarget'
  | 'agentArgs'
  | 'managedDirectorySeed'
>> & (
  | Readonly<{ deferLaunch?: false; directory: string }>
  /** Host-private birth only; the selected Machine resolves a managed path on Resume. */
  | Readonly<{ deferLaunch: true; directory: string | undefined }>
)>;

function readForkFilesNotCopied(metadata: unknown): SessionForkFilesNotCopiedV1 | undefined {
  if (!metadata || typeof metadata !== 'object' || !('forkV1' in metadata)) return undefined;
  const fork = metadata.forkV1;
  if (!fork || typeof fork !== 'object' || !('filesNotCopied' in fork)) return undefined;
  const parsed = SessionForkFilesNotCopiedV1Schema.safeParse(fork.filesNotCopied);
  return parsed.success ? parsed.data : undefined;
}

const DEFAULT_SPAWNED_SESSION_FETCH_TIMEOUT_MS = 10_000;
const SPAWN_TRANSIENT_ERROR_MARKERS = [
  'Request failed: /spawn-session, The socket connection was closed unexpectedly',
] as const;

function resolvePositiveIntFromEnv(key: string, fallback: number): number {
  const raw = String(sessionProcessEnvironment()[key] ?? '').trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

type SpawnedSessionVisibility =
  | Readonly<{
      type: 'visible';
      session: NonNullable<Awaited<ReturnType<typeof fetchSessionById>>>;
    }>
  | Readonly<{ type: 'unavailable' | 'cancelled' | 'failed' }>;

async function waitForSpawnedSessionVisibility(params: Readonly<{
  token: string;
  sessionId: string;
  timeoutMs: number;
  signal?: AbortSignal;
}>): Promise<SpawnedSessionVisibility> {
  const deadlineMs = Date.now() + params.timeoutMs;
  const correlation = { sessionId: params.sessionId };
  const readSession = () => measureSessionLaunchPhase('spawn_session_visibility_fetch', correlation, () => fetchSessionById({
    reason: 'session-control',
    token: params.token,
    sessionId: params.sessionId,
    ...(params.signal ? { signal: params.signal } : {}),
  }));
  try {
    if (params.signal?.aborted) return { type: 'cancelled' };
    const visible = await readSession();
    if (visible) return { type: 'visible', session: visible };
    if (params.signal?.aborted) return { type: 'cancelled' };
    // Only an absent row needs a subscription. Read again after subscribing to
    // cover a visibility change between the first read and listener setup.
    const events = openSessionEventSource({ ...params, scope: 'user' });
    try {
      while (!params.signal?.aborted) {
        const revision = events.currentRevision();
        const session = await readSession();
        if (session) return { type: 'visible', session };
        if (!(await measureSessionLaunchPhase('spawn_session_visibility_socket_wait', correlation,
          () => events.waitForChange(revision, { deadlineMs, signal: params.signal })))) break;
      }
      return { type: params.signal?.aborted ? 'cancelled' : 'unavailable' };
    } finally {
      await measureSessionLaunchPhase('spawn_session_visibility_socket_dispose', correlation, () => events.close());
    }
  } catch {
    return { type: params.signal?.aborted ? 'cancelled' : 'failed' };
  }
}

async function readKnownSessionAccountEncryptionCurrentness(
  params: Pick<CreateSpawnedSessionParams,
    'credentials' | 'signal' | 'accountEncryptionCurrentness' | 'launchOperationId' | 'homeReadConnection'>,
  sessionId?: string,
  options?: Readonly<{ forWrite?: boolean }>,
): Promise<AccountEncryptionCurrentnessResponse | null> {
  if (params.signal?.aborted) return null;
  const finish = startSessionLaunchPhase('spawn_requester_account_currentness', {
    sessionId, operationId: params.launchOperationId,
  });
  if (params.accountEncryptionCurrentness === null) {
    finish('completed', { source: 'withheld' });
    return null;
  }
  if (params.accountEncryptionCurrentness) {
    finish('completed', { source: 'supplied' });
    return params.accountEncryptionCurrentness;
  }
  try {
    const currentness = await exchangeAfterHomeReconnect(params.homeReadConnection, params.signal, () => options?.forWrite
      ? fetchAccountEncryptionCurrentness({
          token: params.credentials.token,
          credentials: params.credentials,
          ...(params.signal ? { signal: params.signal } : {}),
        })
      : readAccountEncryptionCurrentnessForRead({
          token: params.credentials.token,
          credentials: params.credentials,
          ...(params.signal ? { signal: params.signal } : {}),
        }));
    finish('completed', { source: 'fetched' });
    return currentness;
  } catch {
    finish('failed', { source: 'fetched' });
    if (!params.signal?.aborted) {
      logger.warn(
        '[SESSION SPAWN] Known Session Account currentness read failed',
        { code: 'session_spawn_account_currentness_unavailable' },
      );
    }
    return null;
  }
}

function logRequesterSessionSettlement(
  correlation: Readonly<{ sessionId: string; operationId?: string }>,
  path: 'fresh' | 'seeded' | 'rejoined',
  disposition: 'created' | 'rejoined',
): void {
  startSessionLaunchPhase('spawn_requester_session_settlement', correlation)('completed', { path, disposition });
}

function isDefiniteRunnerStartRefusal(detail: ReturnType<typeof normalizeSpawnSessionErrorDetail>): boolean {
  return detail?.kind === 'launch_error' || detail?.kind === 'waiting_for_capacity';
}

function isTransientSpawnFailure(spawnResponse: unknown): boolean {
  if (!spawnResponse || typeof spawnResponse !== 'object') return false;
  if (
    (spawnResponse as { errorCode?: unknown }).errorCode
    === SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK
  ) {
    return false;
  }
  if (
    (spawnResponse as { status?: unknown }).status === 'pending'
    && (spawnResponse as { errorCode?: unknown }).errorCode === SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT
  ) {
    return true;
  }
  const message = typeof (spawnResponse as { error?: unknown }).error === 'string'
    ? (spawnResponse as { error: string }).error
    : '';
  if (!message) return false;
  return SPAWN_TRANSIENT_ERROR_MARKERS.some((marker) => message.includes(marker));
}

function readSpawnFailureCode(
  response: Readonly<{ errorCode?: unknown; errorDetail?: unknown; errorMessage?: unknown }> | null | undefined,
  fallback: string,
): string {
  // Preserve the typed refusal through retained Action operations, whose
  // failure projection carries a code rather than private spawn details.
  const detail = normalizeSpawnSessionErrorDetail(response?.errorDetail);
  if (detail?.kind === 'requester_home_unavailable') {
    return 'project_requester_home_unavailable';
  }
  const errorCode = typeof response?.errorCode === 'string' && response.errorCode.trim().length > 0
    ? response.errorCode : fallback;
  const failure = projectSessionSpawnFailure({ errorCode,
    errorMessage: response?.errorMessage, errorDetail: response?.errorDetail });
  return failure.code === 'spawn_failed' ? failure.launchError?.code ?? errorCode : failure.code;
}

async function assertStoredAuthTokenValidForSpawn(token: string): Promise<void> {
  const validation = await validateStoredAuthTokenAgainstActiveServer(token);
  if (validation.state !== 'invalid') return;

  const status = isAuthenticationStatus(validation.httpStatus) ? validation.httpStatus : 401;
  throw createAuthenticationHttpStatusError(status, `Authentication failed before spawning session (${status})`);
}

function isAcceptedPendingSpawn(spawnResponse: unknown): boolean {
  if (!spawnResponse || typeof spawnResponse !== 'object') return false;
  if ((spawnResponse as { success?: unknown }).success !== true) return false;
  return (spawnResponse as { status?: unknown }).status === 'pending'
    || (spawnResponse as { sessionIdStatus?: unknown }).sessionIdStatus === 'pending';
}

function readSpawnResponseRecord(spawnResponse: unknown): Readonly<Record<string, unknown>> | null {
  return spawnResponse !== null && typeof spawnResponse === 'object' && !Array.isArray(spawnResponse)
    ? spawnResponse as Readonly<Record<string, unknown>>
    : null;
}

function createCodedError(message: string, code: string, details?: unknown): Error {
  const error = new Error(message);
  (error as { code?: string }).code = code;
  if (details !== undefined) {
    (error as { details?: unknown }).details = details;
  }
  return error;
}

function parseDaemonSpawnRequest(input: unknown): SpawnDaemonSessionRequest {
  const result = SpawnDaemonSessionRequestSchema.safeParse(input);
  if (!result.success) {
    const code = SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST;
    throw createCodedError(code, code);
  }
  return result.data;
}

type LegacyMetadataLabelWriteParams = Readonly<
  Omit<Parameters<typeof updateSessionMetadataWithRetry>[0], 'updater'> & {
    legacyMetadataLabel?: string;
  }
>;

async function writeLegacyMetadataLabelBestEffort(
  params: LegacyMetadataLabelWriteParams,
): Promise<void> {
  const legacyMetadataLabel = typeof params.legacyMetadataLabel === 'string'
    ? params.legacyMetadataLabel.trim()
    : '';
  if (!legacyMetadataLabel) return;

  const { legacyMetadataLabel: _legacyMetadataLabel, ...metadataWrite } = params;
  try {
    await updateSessionMetadataWithRetry({
      ...metadataWrite,
      updater: (metadata) => ({
        ...metadata,
        tag: legacyMetadataLabel,
      }),
    });
  } catch {
    logger.warn(
      '[SESSION SPAWN] Legacy metadata label compatibility write failed',
      { code: 'legacy_metadata_label_write_failed' },
    );
  }
}

function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readNonBlankString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Read the source lineage a Session row was actually created from.
 *
 * `replaySeedV1` is the authoritative record; `forkV1` is consulted only when a
 * predecessor row carries lineage without a seed envelope. Absent lineage is
 * "no evidence", never "matches".
 */
export function readPersistedReplaySeedSourceRecipe(
  ownerMetadata: Readonly<Record<string, unknown>> | null | undefined,
): ReplaySeededCreationSourceRecipe | null {
  if (!ownerMetadata) return null;
  const replaySeed = ownerMetadata.replaySeedV1;
  if (replaySeed && typeof replaySeed === 'object' && !Array.isArray(replaySeed)) {
    const record = replaySeed as Readonly<Record<string, unknown>>;
    const sourceSessionId = readNonBlankString(record.sourceSessionId);
    const cutoffSeqInclusive = readNumber(record.sourceCutoffSeqInclusive);
    if (sourceSessionId !== null && cutoffSeqInclusive !== null) {
      return { sourceSessionId, cutoffSeqInclusive };
    }
  }
  const fork = ownerMetadata.forkV1;
  if (fork && typeof fork === 'object' && !Array.isArray(fork)) {
    const record = fork as Readonly<Record<string, unknown>>;
    const sourceSessionId = readNonBlankString(record.parentSessionId);
    const cutoffSeqInclusive = readNumber(record.parentCutoffSeqInclusive);
    if (sourceSessionId !== null && cutoffSeqInclusive !== null) {
      return { sourceSessionId, cutoffSeqInclusive };
    }
  }
  return null;
}

export function replaySeedSourceRecipeConflicts(
  persisted: ReplaySeededCreationSourceRecipe | null,
  requested?: ReplaySeededCreationSourceRecipe | SessionSpawnSourceContextV1,
): boolean {
  if (!requested) return persisted !== null;
  if (!persisted) return true;
  if ('forkPoint' in requested) {
    if (persisted.sourceSessionId !== requested.sourceSessionId) return true;
    // `latest` is resolved once when the child is first created. A retry must
    // prove the same source but must not reinterpret that original snapshot
    // against a later source head. An explicit seq remains exact.
    return requested.forkPoint.type === 'seq'
      && persisted.cutoffSeqInclusive !== requested.forkPoint.upToSeqInclusive;
  }
  return persisted.sourceSessionId !== requested.sourceSessionId
    || persisted.cutoffSeqInclusive !== requested.cutoffSeqInclusive;
}

type ExistingSessionCreationCandidateValidation =
  | Readonly<{ kind: 'matched' }>
  | Readonly<{ kind: 'correspondence_conflict' }>
  | Readonly<{ kind: 'source_recipe_missing' }>
  | Readonly<{ kind: 'source_recipe_conflict' }>;

/**
 * The canonical existing-row proof shared by preflight rejoin, atomic
 * get-or-create, and post-spawn settlement. Callers retain their ingress
 * error projection, but none may independently decide whether an immutable
 * correspondence or replay source recipe proves the candidate child.
 */
function validateExistingSessionCreationCandidate(params: Readonly<{
  ownerMetadata: Readonly<Record<string, unknown>> | null | undefined;
  correspondence?: SessionCreationCorrespondenceV1;
  sourceRecipe?: ReplaySeededCreationSourceRecipe | SessionSpawnSourceContextV1;
  validateSourceRecipe: boolean;
}>): ExistingSessionCreationCandidateValidation {
  if (
    params.correspondence
    && !sessionCreationCorrespondenceMatchesV1(
      params.ownerMetadata?.sessionCreationCorrespondenceV1,
      params.correspondence,
    )
  ) {
    return { kind: 'correspondence_conflict' };
  }
  if (!params.validateSourceRecipe) return { kind: 'matched' };

  const persistedSourceRecipe = readPersistedReplaySeedSourceRecipe(params.ownerMetadata);
  if (params.sourceRecipe && persistedSourceRecipe === null) {
    return { kind: 'source_recipe_missing' };
  }
  return replaySeedSourceRecipeConflicts(persistedSourceRecipe, params.sourceRecipe)
    ? { kind: 'source_recipe_conflict' }
    : { kind: 'matched' };
}

async function prepareCommittedSessionContent(
  params: Pick<CreateSpawnedSessionParams, 'beforeLaunch'>,
  birth: Parameters<NonNullable<CreateSpawnedSessionParams['beforeLaunch']>>[0],
): Promise<void> {
  try {
    await params.beforeLaunch?.(birth);
  } catch (error) {
    // Content preparation may fail after birth. Keep that committed identity
    // visible to the ordinary operation's partial-result and retry owner.
    if (error instanceof Error) {
      const details = 'details' in error && error.details && typeof error.details === 'object'
        ? error.details : {};
      Object.assign(error, { details: { ...details, sessionId: birth.sessionId } });
      throw error;
    }
    throw createCodedError('Session content preparation failed', SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
      { sessionId: birth.sessionId });
  }
}

/**
 * Dispatch the launch for an already-committed row. Only a fresh row plus a
 * known pre-admission rejection proves this creator can archive it.
 */
async function dispatchCommittedSpawn(args: Readonly<{
  token: string;
  sessionId: string;
  createdHere: boolean;
  spawnNonce: string;
  resolveSpawnSessionByNonce: SpawnSessionNonceResolver;
  signal?: AbortSignal;
  authorizeRequest?: CreateSpawnedSessionParams['authorizeRequest'];
  dispatchSpawnRequest: (request: SpawnDaemonSessionRequest) => Promise<unknown>;
  initialSessionRolesV1?: CreateSpawnedSessionParams['initialSessionRolesV1'];
  spawnRequestInput: Record<string, unknown>;
}>): Promise<Awaited<ReturnType<typeof awaitSpawnedSessionId>>> {
  const {
    placementOrigin: _creationOwnedPlacementOrigin,
    startProvenance: _creationOwnedStartProvenance,
    startSettingsApplied: _creationOwnedStartSettingsApplied,
    authoringOrigin: _creationOwnedAuthoringOrigin,
    initialAccess: _creationOwnedInitialAccess,
    initialTriggers: _creationOwnedInitialTriggers,
    preparedFinalSessionId: _creationOwnedFinalSessionId,
    manager: _creationOwnedManager,
    tellLeadWhenQuietAfterMs: _creationOwnedQuietInterval,
    sessionMessageCollect: _creationOwnedMessageCollect,
    initialWorkCapacityLimit: _creationOwnedWorkCapacity,
    initialSessionRolesV1: _creationOwnedRoles,
    identity: _creationOwnedIdentity,
    memoryEnabled: _creationOwnedMemoryEnabled,
    approvalProfileId: _creationOwnedApprovalProfileId,
    approvalProfileTeamOrGroupDerived: _creationOwnedApprovalProfileTeamOrGroupDerived,
    promptStack: _creationOwnedPromptStack,
    primaryTeamId: _creationOwnedPrimaryTeamId,
    originKind: _originKind,
    originSessionId: _originSessionId,
    originRunId: _originRunId,
    discussionParticipant: _discussionParticipant,
    discussionParticipantLaunch: _discussionParticipantLaunch,
    workDepth: _workDepth,
    ...attachSpawnRequestInput
  } = args.spawnRequestInput;
  try {
    const response = await args.dispatchSpawnRequest(
      parseDaemonSpawnRequest({
        ...attachSpawnRequestInput,
        existingSessionId: args.sessionId,
        freshSessionCreation: args.createdHere,
      }),
    );
    const settled = await awaitSpawnedSessionId({ result: response, spawnNonce: args.spawnNonce,
      resolveSpawnSessionByNonce: args.resolveSpawnSessionByNonce,
      ...(args.signal ? { signal: args.signal } : {}),
    });
    if (settled.type === 'error' && isDefiniteSpawnPreAdmissionRejection(settled.errorCode)) {
      const waitsForConnectedAccount = await settleCommittedSessionLaunchFailure({ token: args.token, sessionId: args.sessionId, failure: settled, lentSignIn: !!args.authorizeRequest,
        ...(args.authorizeRequest ? { authorizeRequest: args.authorizeRequest } : {}),
      });
      if (args.createdHere && !(_creationOwnedManager && waitsForConnectedAccount)
        && !waitsForAgentSignIn(settled.errorCode, args.initialSessionRolesV1)) {
        await archiveSessionOnceInactive({ token: args.token, sessionId: args.sessionId,
          ...(args.authorizeRequest ? { resolveAuthorizationHeaders: args.authorizeRequest } : {}),
        }).catch(() => undefined);
      }
    }
    return settled;
  } catch (error) {
    const code = error && typeof error === 'object'
      ? (error as { code?: unknown }).code
      : undefined;
    if (args.createdHere && isDefiniteSpawnPreAdmissionRejection(code)) {
      await archiveSessionOnceInactive({ token: args.token, sessionId: args.sessionId,
        ...(args.authorizeRequest ? { resolveAuthorizationHeaders: args.authorizeRequest } : {}),
      })
        .catch(() => undefined);
    }
    throw error;
  }
}

/**
 * Seeded-row creation, owned by the canonical creator.
 *
 * The row is committed here from resolved birth metadata, the launched
 * runner attaches to it, and one orphan settlement covers a definite launch
 * failure. Each ingress supplies its canonical creation identity in
 * `seededCreation.tag`; this owner never invents or rewrites one.
 */
async function describeSpawnedSessionSignIn(
  params: CreateSpawnedSessionParams,
  ownerMetadata: Readonly<Record<string, unknown>> | null | undefined,
): Promise<{ signIn?: ExecutionRunStartResponse['signIn'] }> {
  if (!params.describeSignIn) return {};
  const recorded = SessionCreationCorrespondenceV1ReadSchema.safeParse(ownerMetadata?.sessionCreationCorrespondenceV1);
  if (!recorded.success) return {};
  // The Session exists by now: a name that can't be read never turns its start into a failure.
  const signIn = await params.describeSignIn(recorded.data.recipe).catch(() => undefined);
  return signIn ? { signIn } : {};
}

async function createSeededSpawnedSession(args: Readonly<{
  params: CreateSpawnedSessionParams & Pick<SpawnSessionOptions, 'sessionMessageCollect'>;
  seededCreation: SeededSessionCreationV1;
  spawnRequestInput: Readonly<Record<string, unknown>>;
  dispatchSpawnRequest: (request: SpawnDaemonSessionRequest) => Promise<unknown>;
  spawnNonce: string;
  resolveSpawnSessionByNonce: SpawnSessionNonceResolver;
  initialInputLocalId: string;
  initialInputHandoff?: ReturnType<NonNullable<CreateSpawnedSessionParams['buildInitialInputHandoff']>>;
  keepInitialInputForSignIn: (errorCode: unknown, sessionId: unknown) => Promise<void>;
}>): Promise<Readonly<{
  disposition: 'created' | 'rejoined';
  sessionId: string;
  organizationPlacement: SessionOrganizationPlacementV1;
  initialInput: SessionSpawnNewInitialInputDispositionV1;
  session?: SessionSummary;
  filesNotCopied?: SessionForkFilesNotCopiedV1;
  retainedCopy?: SessionRetainedCopyFactV1;
  attestedContext?: SessionAttestedContextV1;
  signIn?: ExecutionRunStartResponse['signIn'];
}>> {
  const { params, seededCreation } = args;
  const tag = seededCreation.tag.trim();
  if (!tag) {
    throw createCodedError(
      'Seeded Session creation requires a creation tag',
      SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
    );
  }
  if (params.resumeOnly === true && !params.deferLaunch) {
    // Resume-only must not submit a new launch. A committed earlier attempt is
    // already answered by the correspondence rejoin above, so reaching here
    // means the attempt is unresolved — report it as retryable with the same
    // creation identity rather than committing a row that nothing will launch.
    throw createCodedError(
      'Seeded creation attempt could not be resolved without submitting a new launch',
      SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
      { tag },
    );
  }
  const forkBirthAccount = {
    credentials: params.credentials, signal: params.signal, birthContext: params.replayForkBirth,
  };
  const settingsRead = params.accountSettings !== undefined
    ? Promise.resolve({ settings: params.accountSettings, rawSettings: params.accountSettings })
    : resolveAvailableAccountSettingsSnapshot({ credentials: params.credentials, publication: 'invocation',
      signal: params.signal, homeConnection: params.homeReadConnection });
  const [accountEncryptionCurrentness, accountSettings, forkBirthSettings] = await Promise.all([
    readKnownSessionAccountEncryptionCurrentness(params, undefined, { forWrite: true }),
    settingsRead,
    params.replayForkBirth ? readForkSessionBirthSettings(forkBirthAccount, () => settingsRead) : undefined,
  ]);
  let connectedServiceChildLaunch = params.connectedServiceChildLaunch
    ?? createConnectedServiceChildLaunchContext({
      spawn: args.spawnRequestInput,
      metadata: seededCreation.metadata,
    });
  // `legacyMetadataLabel` is the predecessor approval-artifact replay's private
  // label and writes the same `tag` metadata field this creation already owns.
  // The two never co-occur: that replay path carries no source recipe.
  const isWorker = Boolean(params.initialSessionRolesV1 || params.manager);
  const replayMetadata = { ...seededCreation.metadata };
  // Workers use their own Profile, including an explicit or implicit no-Profile choice.
  if (isWorker) delete replayMetadata.profileId;
  let filesNotCopied = readForkFilesNotCopied(seededCreation.metadata);
  let retainedCopy: SessionRetainedCopyFactV1 | undefined;
  let organizationPlacement: SessionOrganizationPlacementV1 = params.organizationPlacement
    ?? { folderId: null, tagIds: [] };
  const { birth, initialInput } = await commitPreparedSessionBirthV1({
    commit: async () => {
      const created = await getOrCreateSessionByTag({
        homeReadConnection: params.homeReadConnection,
        ...(params.signal ? { signal: params.signal } : {}),
        ...(params.authorizeRequest ? { authorizeRequest: params.authorizeRequest } : {}),
        ...(params.creationAuthorization ? { creationAuthorizationToken: params.creationAuthorization.token,
          prepareCreationAuthorizationProof: params.creationAuthorization.prepareRequestProof } : {}),
        ...pickSessionCreateOriginFields(params),
        credentials: params.credentials,
        tag,
        launchMachineId: params.machineId,
        launchProfileId: params.profileId ?? undefined,
        metadata: applyInitialSessionCreationFactsToMetadata({
          tag,
          ...(params.directory !== undefined ? { path: params.directory, host: os.hostname() } : {}),
          ...(seededCreation.flavor ? { flavor: seededCreation.flavor } : {}),
          ...(params.placementOrigin ? { placementOrigin: params.placementOrigin } : {}),
          ...replayMetadata,
          ...connectedServiceChildLaunch.metadata,
          ...(params.sessionCreationCorrespondence ? { sessionCreationCorrespondenceV1: params.sessionCreationCorrespondence } : {}),
          ...(typeof params.profileId === 'string' ? { profileId: params.profileId } : {}),
          ...(params.directoryKind === 'managed' ? { sessionDirectoryV1: { v: 1, kind: 'managed' } } : {}),
          ...(isWorker ? { work: {
            ...Object.fromEntries(Object.entries(migrateRetainedSessionWorkContextV1(replayMetadata.work))
              .filter(([key]) => key !== 'promptStack' && key !== 'disabledInheritedEntryIds')),
            ...(params.initialSessionRolesV1 ? { sessionRolesV1: SessionRolesV1Schema.parse(params.initialSessionRolesV1) } : {}),
          } } : {}),
        }, { ...params, ...forkBirthSettings, accountSettings: accountSettings?.settings,
          initialToolCalls: params.sessionCreationCorrespondence?.recipe.initialToolCalls }),
        agentState: null,
        ...(params.initialAccess !== undefined ? { initialAccess: params.initialAccess } : {}),
        ...(params.initialTriggers !== undefined ? { initialTriggers: params.initialTriggers } : {}),
        ...(params.preparedFinalSessionId !== undefined ? { preparedFinalSessionId: params.preparedFinalSessionId } : {}),
        ...(params.manager !== undefined ? { manager: params.manager } : {}),
        ...(params.primaryTeamId !== undefined ? { primaryTeamId: params.primaryTeamId } : {}),
        ...(params.teamCredentialBindings !== undefined ? { teamCredentialBindings: params.teamCredentialBindings } : {}),
        ...(params.organizationPlacement ? { organizationPlacement: params.organizationPlacement } : {}),
        ...(accountEncryptionCurrentness ? { accountEncryptionCurrentness } : {}),
      });
      const sessionId = typeof created.session?.id === 'string' ? created.session.id.trim() : '';
      if (!sessionId) {
        throw createCodedError(
          'Failed to create seeded session (missing id)',
          SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
        );
      }
      const ownerMetadata = accountEncryptionCurrentness
        ? tryDecryptSessionOwnerMetadataView({
          credentials: params.credentials,
          accountEncryptionMode: accountEncryptionCurrentness.mode,
          rawSession: created.session,
        })
        : null;
      return { sessionId, disposition: created.created ? 'created' as const : 'rejoined' as const,
        metadataRevision: created.session.metadataVersion, value: { created, ownerMetadata } };
    },
    authenticateRejoin: async ({ sessionId, value: { ownerMetadata } }) => {
      // A reused creation identity must name the same immutable source recipe.
      // Creation is get-or-create, so a reused tag rejoins an existing row, and a
      // rejoin is exactly the sibling correspondence path's rule: the immutable
      // recipe must be authenticated before this branch attaches a seed or input to
      // it. An unreadable candidate is refused rather than silently attached, so
      // neither a transient currentness read nor an undecryptable row can turn a
      // source conflict into a seeded continuation of another Session. A row this
      // call just created cannot conflict with itself and needs no such evidence.
      if (!accountEncryptionCurrentness) {
        throw createCodedError(
          'Existing Session creation candidate could not be authenticated',
          SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
          { sessionId },
        );
      }
      filesNotCopied = readForkFilesNotCopied(ownerMetadata);
      const candidateValidation = validateExistingSessionCreationCandidate({
        ownerMetadata,
        correspondence: params.sessionCreationCorrespondence,
        sourceRecipe: params.sourceContext ?? seededCreation.sourceRecipe,
        validateSourceRecipe: Boolean(params.sourceContext ?? seededCreation.sourceRecipe),
      });
      if (candidateValidation.kind === 'correspondence_conflict') {
        throw createCodedError(
          'Existing Session creation correspondence conflicts with the admitted immutable recipe',
          'creation_conflict',
          { sessionId },
        );
      }
      // POSITIVE evidence, not merely the absence of a contradiction. A readable
      // row that names a different source is the loud case; the quiet one is a
      // row whose owner metadata will not decrypt, or carries no recipe at all —
      // that row is refused before comparison, so the seed is never attached to
      // a Session this call did not authenticate. Consumption keeps
      // these fields (it blanks `seedText` and spreads the rest), so an exact
      // retry after the child has already run still rejoins.
      if (candidateValidation.kind === 'source_recipe_missing') {
        throw createCodedError(
          'Existing Session creation candidate could not be authenticated',
          SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
          { sessionId },
        );
      }
      if (candidateValidation.kind === 'source_recipe_conflict') {
        throw createCodedError(
          'Existing Session was created from a different source recipe',
          'creation_conflict',
          { sessionId },
        );
      }
      if (connectedServiceChildLaunch.materializationIdentity) {
        const persistedMaterializationIdentity = readConnectedServiceMaterializationIdentityV1FromMetadata(ownerMetadata);
        if (!persistedMaterializationIdentity) {
          throw createCodedError(
            'Existing Session connected-service identity could not be authenticated',
            'creation_conflict',
            { sessionId },
          );
        }
        connectedServiceChildLaunch = {
          ...connectedServiceChildLaunch,
          materializationIdentity: persistedMaterializationIdentity,
          spawn: {
            ...connectedServiceChildLaunch.spawn,
            connectedServiceMaterializationIdentityV1: persistedMaterializationIdentity,
          },
          metadata: {
            ...connectedServiceChildLaunch.metadata,
            connectedServiceMaterializationIdentityV1: persistedMaterializationIdentity,
          },
        };
      }
    },
    bindMachine: async ({ sessionId }) => {
      // A reused tag is trusted only after its immutable recipe is authenticated.
      // Bind before dispatch, since its first Message may race Session socket setup.
      await ensureSessionMachineAccessKeyBinding({
        serverUrl: resolveServerHttpBaseUrl(),
        token: params.credentials.token,
        sessionId,
        machineId: params.machineId,
        ...(params.authorizeRequest ? { authorizeRequest: params.authorizeRequest } : {}),
      });
    },
    beforeLaunch: async ({ sessionId, disposition, metadataRevision }) => {
      await params.beforeLaunch?.({ sessionId, disposition, metadataRevision });
    },
    launch: params.deferLaunch ? undefined : async ({ sessionId, value: { created } }) => {
      const spawnResponse = await dispatchCommittedSpawn({
        token: params.credentials.token,
        sessionId,
        createdHere: created.created === true,
        spawnNonce: args.spawnNonce,
        resolveSpawnSessionByNonce: args.resolveSpawnSessionByNonce,
        ...(params.signal ? { signal: params.signal } : {}),
        ...(params.authorizeRequest ? { authorizeRequest: params.authorizeRequest } : {}),
        initialSessionRolesV1: params.initialSessionRolesV1,
        dispatchSpawnRequest: args.dispatchSpawnRequest,
        spawnRequestInput: {
          ...args.spawnRequestInput,
          ...connectedServiceChildLaunch.spawn,
        },
      });
      if (spawnResponse.type === 'error') {
        await args.keepInitialInputForSignIn(spawnResponse.errorCode, sessionId);
        throw createCodedError(
          spawnResponse.errorMessage,
          readSpawnFailureCode(spawnResponse, spawnResponse.errorCode),
          { sessionId, spawnResponse },
        );
      }
      retainedCopy = spawnResponse.retainedCopy;
    },
    submitInitialInput: async ({ sessionId, value: { created } }) => {
      const correlation = { sessionId, operationId: params.launchOperationId };
      logRequesterSessionSettlement(correlation, 'seeded', created.created ? 'created' : 'rejoined');
      const readOrganizationPlacement = async () => {
        try {
          organizationPlacement = await measureSessionLaunchPhase('spawn_requester_organization_placement', correlation,
            () => fetchSessionOrganizationPlacement({
              token: params.credentials.token,
              sessionId,
              ...(params.authorizeRequest ? { resolveAuthorizationHeaders: params.authorizeRequest } : {}),
              ...(params.signal ? { signal: params.signal } : {}),
            }));
        } catch {
          // The committed Session is already known; a mutable presentation read
          // cannot undo that fact.
        }
      };
      // The committed Session is settled here; the initial input flows through
      // the one Message-owned admission owner so the disposition is the exact
      // admission outcome, never a fabricated acceptance.
      const submitSeededInput = () => submitSpawnInitialInput({
        credentials: params.credentials,
        serverIdentityId: params.serverIdentityId,
        ...(params.serverId ? { serverId: params.serverId } : {}),
        sessionId,
        targetMachineId: params.machineId,
        initialInput: params.initialInput,
        localId: args.initialInputLocalId,
        ...(!created.created ? { rejoinSession: created.session } : {}),
        initialInputHandoff: args.initialInputHandoff,
        callerInputAuthorization: params.initialInputAuthorization,
        machineAdmissionTransport: params.machineAdmissionTransport,
        ...(params.authorizeRequest ? { authorizeRequest: params.authorizeRequest } : {}),
        ...(params.deferLaunch ? { resumeInactiveSession: false as const } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
      });
      const [, initialInput] = await Promise.all([
        readOrganizationPlacement(),
        params.deferLaunch
          ? runWithScopedSessionTransportSeed({
              sessionId,
              token: params.credentials.token,
              rawSession: created.session,
              ...(accountEncryptionCurrentness ? { accountEncryptionCurrentness } : {}),
            }, submitSeededInput)
          : submitSeededInput(),
      ]);
      return initialInput;
    },
  });
  const { sessionId, value: { created, ownerMetadata } } = birth;
  const attestedContext = SessionAttestedContextV1Schema.safeParse(ownerMetadata?.attestedContext);
  return {
    disposition: created.created ? 'created' : 'rejoined',
    sessionId,
    ...(attestedContext.success ? { attestedContext: attestedContext.data } : {}),
    ...await describeSpawnedSessionSignIn(params, ownerMetadata),
    organizationPlacement,
    initialInput,
    ...(filesNotCopied ? { filesNotCopied } : {}),
    ...(retainedCopy ? { retainedCopy } : {}),
    ...(accountEncryptionCurrentness
      ? {
        session: summarizeSessionRecord({
          credentials: params.credentials,
          accountEncryptionMode: accountEncryptionCurrentness.mode,
          session: created.session,
        }),
      }
      : {}),
  };
}

export async function createSpawnedSession(
  params: CreateSpawnedSessionParams,
): Promise<Readonly<{
  disposition: 'created' | 'rejoined';
  sessionId: string;
  organizationPlacement: SessionOrganizationPlacementV1;
  initialInput: SessionSpawnNewInitialInputDispositionV1;
  session?: SessionSummary;
  filesNotCopied?: SessionForkFilesNotCopiedV1;
  retainedCopy?: SessionRetainedCopyFactV1;
  attestedContext?: SessionAttestedContextV1;
  signIn?: ExecutionRunStartResponse['signIn'];
}>> {
  return await withSharedMachineRpcTransport(() => createSpawnedSessionInTransportScope(params));
}

async function createSpawnedSessionInTransportScope(
  params: CreateSpawnedSessionParams,
): Promise<Readonly<{
  disposition: 'created' | 'rejoined';
  sessionId: string;
  organizationPlacement: SessionOrganizationPlacementV1;
  initialInput: SessionSpawnNewInitialInputDispositionV1;
  session?: SessionSummary;
  filesNotCopied?: SessionForkFilesNotCopiedV1;
  retainedCopy?: SessionRetainedCopyFactV1;
  attestedContext?: SessionAttestedContextV1;
  signIn?: ExecutionRunStartResponse['signIn'];
}>> {
  const exactMachineId = typeof params.machineId === 'string'
    ? params.machineId.trim()
    : '';
  if (!exactMachineId && !params.directTransport) {
    throw createCodedError(
      'Session creation requires an exact machine target',
      SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
    );
  }
  const callerOwnedSpawnNonce = typeof params.spawnNonce === 'string' && params.spawnNonce.trim().length > 0
    ? params.spawnNonce.trim()
    : null;
  // Public Action/RPC calls do not carry the host action request id. Their
  // durable creation tag is already the canonical retry identity, so use it
  // for settlement rather than inventing a generated nonce that cleanup could
  // later mistake for an abandoned one-off attempt.
  const creationOwnedSpawnNonce = params.sessionCreationTag
    ? createSessionCreationSpawnNonce(params.sessionCreationTag)
    : null;
  // A public creation key is the durable retry identity. The transport request
  // id only distinguishes otherwise-unkeyed calls and must never change the
  // first-turn local id for a retry of the same creation.
  const spawnNonce = creationOwnedSpawnNonce ?? callerOwnedSpawnNonce ?? randomUUID();
  const hasRetryableSpawnNonce = callerOwnedSpawnNonce !== null || creationOwnedSpawnNonce !== null;
  const initialInputText = typeof params.initialInput?.text === 'string' ? params.initialInput.text : '';
  const initialInputRequested = hasSessionInputContentV1({
    text: initialInputText,
    attachmentCount: (params.initialInput?.attachments?.length ?? 0)
      + countSessionStructuredInputAttachmentsV1(params.initialInput?.structuredInput),
  });
  const initialInputLocalId = params.sessionCreationTag
    ? buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: params.sessionCreationTag })
    : buildSpawnedFirstTurnLocalId(spawnNonce);
  if (!initialInputLocalId) {
    throw createCodedError(
      'Spawn identity did not produce a valid first-turn identity',
      SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
    );
  }
  const initialInputHandoff = initialInputRequested
    ? params.buildInitialInputHandoff?.(initialInputLocalId)
    : undefined;
  if (initialInputRequested && !params.buildInitialInputHandoff) {
    throw createCodedError(
      'Initial input requires Message-owned admission identity',
      SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
    );
  }
  // A Crew member that waits for its Agent's sign-in keeps its first message waiting with it.
  const keepInitialInputForSignIn = async (errorCode: unknown, sessionId: unknown) => {
    if (typeof sessionId !== 'string' || !waitsForAgentSignIn(errorCode, params.initialSessionRolesV1)) return;
    await submitSpawnInitialInput({
      credentials: params.credentials,
      serverIdentityId: params.serverIdentityId,
      ...(params.serverId ? { serverId: params.serverId } : {}),
      sessionId,
      targetMachineId: params.machineId,
      initialInput: params.initialInput,
      localId: initialInputLocalId,
      initialInputHandoff,
      callerInputAuthorization: params.initialInputAuthorization,
      machineAdmissionTransport: params.machineAdmissionTransport,
      ...(params.authorizeRequest ? { authorizeRequest: params.authorizeRequest } : {}),
      resumeInactiveSession: false,
      ...(params.signal ? { signal: params.signal } : {}),
    });
  };
  const { coordinationWorkAtOnce: _capacity, ...nonCapacitySettings } = params.startSettingsApplied ?? {};
  const startSettingsApplied = params.resume || params.replaySeededCreation || params.sourceContext || params.manager
    ? nonCapacitySettings
    : params.startSettingsApplied;
  let spawnRequestInput = {
    ...pickSessionCreateOriginFields(params),
    ...(params.poolWorkerStart ? { poolWorkerStart: params.poolWorkerStart } : {}),
    ...(initialInputRequested ? { workerHasInitialInput: true as const } : {}),
    directory: params.directory,
    ...(params.directoryKind ? { directoryKind: params.directoryKind } : {}),
    ...(params.managedDirectorySeed ? { managedDirectorySeed: params.managedDirectorySeed } : {}),
    ...(params.initialAccess !== undefined ? { initialAccess: params.initialAccess } : {}),
    ...(params.initialTriggers !== undefined ? { initialTriggers: params.initialTriggers } : {}),
    ...(params.preparedFinalSessionId !== undefined ? { preparedFinalSessionId: params.preparedFinalSessionId } : {}),
    ...(params.manager !== undefined ? { manager: params.manager } : {}),
    ...(params.initialSessionRolesV1 !== undefined ? { initialSessionRolesV1: params.initialSessionRolesV1 } : {}),
    ...(params.resumeOnly !== true && params.startProvenance ? { startProvenance: params.startProvenance } : {}),
    ...(params.resumeOnly !== true && params.startSettingsApplied ? { startSettingsApplied } : {}),
    ...(params.authoringOrigin !== undefined ? { authoringOrigin: params.authoringOrigin } : {}),
    ...(params.primaryTeamId !== undefined ? { primaryTeamId: params.primaryTeamId } : {}),
    ...(params.teamCredentialBindings !== undefined ? { teamCredentialBindings: params.teamCredentialBindings } : {}),
    spawnNonce,
    ...(exactMachineId ? { machineId: exactMachineId } : {}),
    ...(params.agentTarget ? { agentTarget: params.agentTarget } : {}),
    ...(params.agentArgs !== undefined ? { agentArgs: params.agentArgs } : {}),
    ...(!params.agentTarget && params.backendTarget ? { backendTarget: params.backendTarget } : {}),
    ...(params.sessionCreationTag ? { sessionCreationTag: params.sessionCreationTag } : {}),
    ...(params.sessionCreationCorrespondence
      ? { sessionCreationCorrespondence: params.sessionCreationCorrespondence }
      : {}),
    ...(params.placementOrigin ? { placementOrigin: params.placementOrigin } : {}),
    ...(params.managedTargetPlacement ? { managedTargetPlacement: params.managedTargetPlacement } : {}),
    ...(params.identity !== undefined ? { identity: params.identity } : {}),
    ...(params.memoryEnabled !== undefined ? { memoryEnabled: params.memoryEnabled } : {}),
    ...(params.approvalProfileId !== undefined ? { approvalProfileId: params.approvalProfileId,
      approvalProfileTeamOrGroupDerived: params.approvalProfileTeamOrGroupDerived ?? false } : {}),
    ...(params.promptStack !== undefined ? { promptStack: params.promptStack } : {}),
    ...(typeof params.initialTitle === 'string' && params.initialTitle.trim().length > 0
      ? { initialTitle: params.initialTitle.trim() }
      : {}),
    ...(params.modelSelection ? { modelSelection: params.modelSelection } : {}),
    ...(params.permissionMode ? { permissionMode: params.permissionMode } : {}),
    ...(params.allowedTools !== undefined ? { allowedTools: [...params.allowedTools] } : {}),
    ...(params.unlistedTools !== undefined ? { unlistedTools: params.unlistedTools } : {}),
    ...(params.workspaceWrites !== undefined ? { workspaceWrites: params.workspaceWrites } : {}),
    ...(params.workflowTriggerAsk ? { workflowTriggerAsk: params.workflowTriggerAsk } : {}),
    ...(params.nativeSandbox !== undefined ? { nativeSandbox: params.nativeSandbox } : {}),
    ...(typeof params.permissionModeUpdatedAt === 'number' && Number.isFinite(params.permissionModeUpdatedAt)
      ? { permissionModeUpdatedAt: params.permissionModeUpdatedAt }
      : {}),
    ...(params.agentModeId ? { agentModeId: params.agentModeId } : {}),
    ...(typeof params.agentModeUpdatedAt === 'number' && Number.isFinite(params.agentModeUpdatedAt)
      ? { agentModeUpdatedAt: params.agentModeUpdatedAt }
      : {}),
    ...(typeof params.accountSettingsVersionHint === 'number' && Number.isFinite(params.accountSettingsVersionHint)
      ? { accountSettingsVersionHint: params.accountSettingsVersionHint }
      : {}),
    ...(typeof params.initialTranscriptAfterSeq === 'number' && Number.isFinite(params.initialTranscriptAfterSeq)
      ? { initialTranscriptAfterSeq: params.initialTranscriptAfterSeq }
      : {}),
    ...(params.executionAuthorization ? { executionAuthorization: params.executionAuthorization } : {}),
    ...(params.sessionConfigOptionOverrides ? { sessionConfigOptionOverrides: params.sessionConfigOptionOverrides } : {}),
    ...(typeof params.profileId === 'string' ? { profileId: params.profileId } : {}),
    ...(params.profileRevision ? { profileRevision: params.profileRevision } : {}),
    ...(params.secretReferenceOverlay ? { secretReferenceOverlay: params.secretReferenceOverlay } : {}),
    ...(params.environmentVariables ? { environmentVariables: params.environmentVariables } : {}),
    ...(params.resume ? { resume: params.resume } : {}),
    ...(typeof params.approvedNewDirectoryCreation === 'boolean'
      ? { approvedNewDirectoryCreation: params.approvedNewDirectoryCreation }
      : {}),
    ...(params.connectedServices ? { connectedServices: params.connectedServices } : {}),
    ...(typeof params.connectedServicesUpdatedAt === 'number' && Number.isFinite(params.connectedServicesUpdatedAt)
      ? { connectedServicesUpdatedAt: params.connectedServicesUpdatedAt }
      : {}),
    ...(params.capabilitySelection ? { capabilitySelection: params.capabilitySelection } : {}),
    ...(params.transcriptStorage ? { transcriptStorage: params.transcriptStorage } : {}),
    ...(params.terminal ? { terminal: params.terminal } : {}),
    ...(params.windowsRemoteSessionLaunchMode ? { windowsRemoteSessionLaunchMode: params.windowsRemoteSessionLaunchMode } : {}),
    ...(params.windowsRemoteSessionConsole ? { windowsRemoteSessionConsole: params.windowsRemoteSessionConsole } : {}),
    ...(params.windowsTerminalWindowName ? { windowsTerminalWindowName: params.windowsTerminalWindowName } : {}),
    ...(params.runtimeDescriptorV1 ? { runtimeDescriptorV1: params.runtimeDescriptorV1 } : {}),
    ...(params.agentSessionStartupInstructionsV1
      ? { agentSessionStartupInstructionsV1: params.agentSessionStartupInstructionsV1 }
      : {}),
  } satisfies Record<string, unknown>;
  // Deferred birth is trusted host input, not a daemon spawn request: an asleep
  // Machine has not resolved its managed directory yet. Actual dispatch still
  // goes through the canonical strict daemon parser.
  let spawnRequest = params.deferLaunch ? spawnRequestInput : parseDaemonSpawnRequest(spawnRequestInput);
  const applyIsolation = (prepared: Awaited<ReturnType<NonNullable<CreateSpawnedSessionParams['prepareSessionIsolation']>>>) => {
    if (!prepared) return;
    params = { ...params, ...prepared };
    spawnRequestInput = { ...spawnRequestInput, ...prepared };
    spawnRequest = params.deferLaunch ? spawnRequestInput : parseDaemonSpawnRequest(spawnRequestInput);
  };
  const isProviderBound = spawnRequest.modelSelection !== undefined
    && readSessionModelSelectionProviderConnectionId(spawnRequest.modelSelection) !== null;
  if (!params.authorizeRequest) {
    const admittedAccount = params.admittedAccount;
    if (admittedAccount?.credentials.token === params.credentials.token
      && normalizeServerHttpBaseUrl(admittedAccount.serverHttpBaseUrl) === normalizeServerHttpBaseUrl(resolveServerHttpBaseUrl())) {
      if (!await exchangeAfterHomeReconnect(params.homeReadConnection, params.signal, () => admittedAccount.isCurrent())) {
        throw createAuthenticationHttpStatusError(401, 'Requester Account admission retired before spawning session');
      }
    } else {
      await exchangeAfterHomeReconnect(params.homeReadConnection, params.signal,
        () => assertStoredAuthTokenValidForSpawn(params.credentials.token));
    }
  }
  params.signal?.throwIfAborted();
  // Preserve a known requester content refusal before either creation path can commit a Session.
  if (initialInputRequested) assertAccountContentKeysAvailable(params.credentials);
  const rejoinExistingCreation = async (afterSpawnFailure = false, observeBirthOnly = false): Promise<Awaited<ReturnType<typeof createSpawnedSession>> | null> => {
    // Restricted birth/rejoin is authenticated by the admitted daemon launch owner.
    if (params.accountEncryptionCurrentness === null || !params.sessionCreationTag || !params.sessionCreationCorrespondence) return null;
    // Passive birth observation outlives the execution whose cancellation it reconciles.
    const signal = observeBirthOnly ? undefined : params.signal;
    const lookup = await lookupSessionsByTags({
      token: params.credentials.token,
      tags: [params.sessionCreationTag],
      homeReadConnection: params.homeReadConnection,
      ...(params.authorizeRequest ? { resolveAuthorizationHeaders: params.authorizeRequest } : {}),
      ...(signal ? { signal } : {}),
    });
    if (lookup.state === 'unavailable') {
      throw createCodedError(
        'Deterministic Session creation requires tag lookup support',
        SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE,
        { incompatibleTarget: { reason: 'creation_lookup_unavailable' } },
      );
    }
    if (lookup.sessions.length > 1) {
      throw createCodedError(
        'Session creation tag matched more than one Session',
        'creation_conflict',
      );
    }
    let existing = lookup.sessions[0];
    // An archived row left by failed launch cleanup is not evidence that the
    // runner survived its refusal. Preserve that refusal and do not attach
    // initial input. Ordinary same-key preflight retains its identity contract.
    if (afterSpawnFailure && existing?.archivedAt !== null && existing?.archivedAt !== undefined) return null;
    if (existing) {
      const accountEncryptionCurrentness = await readKnownSessionAccountEncryptionCurrentness({ credentials: params.credentials,
        accountEncryptionCurrentness: params.accountEncryptionCurrentness, launchOperationId: params.launchOperationId,
        homeReadConnection: params.homeReadConnection, signal }, existing.id);
      // A matching creation tag only finds a candidate. The immutable recipe
      // must be authenticated before this branch can rejoin it or attach input.
      if (!accountEncryptionCurrentness) {
        throw createCodedError(
          'Existing Session creation candidate could not be authenticated',
          SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
          { spawnNonce },
        );
      }
      const ownerMetadata = tryDecryptSessionOwnerMetadataView({
        credentials: params.credentials,
        accountEncryptionMode: accountEncryptionCurrentness.mode,
        rawSession: existing,
      });
      const retained = SessionCreationCorrespondenceV1ReadSchema.safeParse(ownerMetadata?.sessionCreationCorrespondenceV1);
      if (retained.success) {
        const recipe = params.sessionCreationCorrespondence.recipe;
        const restorePlacement = retained.data.recipe.managedCreationOrigin !== undefined
          && recipe.managedCreation === undefined && retained.data.recipe.managedCreation !== undefined;
        const restoreNativeSandbox = retained.data.recipe.nativeSandboxOrigin !== undefined
          && params.authoredNativeSandbox === undefined;
        const authoredProjectFiles = params.authoredProjectFiles;
        const retainedProjectFiles = retained.data.recipe.projectFiles;
        const inheritedProjectFiles = authoredProjectFiles?.kind === 'git_clone'
          && !isResolvedSessionProjectFilesV1(authoredProjectFiles) && retainedProjectFiles?.kind === 'git_clone'
          ? { ...authoredProjectFiles, source: authoredProjectFiles.source ?? retainedProjectFiles.source,
            branch: authoredProjectFiles.branch ?? retainedProjectFiles.branch } : undefined;
        if (restorePlacement || restoreNativeSandbox || inheritedProjectFiles) {
          const managedCreation = retained.data.recipe.managedCreation;
          const nativeSandbox = retained.data.recipe.configuration?.nativeSandbox;
          const projectFilesSource = recipe.projectFilesSource ?? retained.data.recipe.projectFilesSource;
          const projectFilesOrigin = retained.data.recipe.projectFilesOrigin;
          const projectFiles = inheritedProjectFiles ?? recipe.projectFiles ?? retained.data.recipe.projectFiles;
          const restoredPlacement = restorePlacement && managedCreation && params.directory !== undefined ? placementFromManagedCreation(
            { managedCreation, projectFilesSource, projectFilesOrigin, projectFiles }, params.directory) : undefined;
          const reopenedSource = restoredPlacement?.projectFilesSource && !projectFilesOrigin && projectFiles?.kind !== 'git_clone'
            ? await params.openProjectFilesSource?.(restoredPlacement.projectFiles) : undefined;
          applyIsolation({
            sessionCreationCorrespondence: { ...params.sessionCreationCorrespondence, recipe: {
              ...recipe,
              ...(restorePlacement ? { managedCreation, managedCreationOrigin: retained.data.recipe.managedCreationOrigin,
                ...(projectFilesSource ? { projectFilesSource } : {}),
                ...(projectFilesOrigin ? { projectFilesOrigin } : {}),
                ...(projectFiles ? { projectFiles } : {}) } : {}),
              ...(inheritedProjectFiles ? { projectFiles: inheritedProjectFiles } : {}),
              ...(restoreNativeSandbox ? { nativeSandboxOrigin: retained.data.recipe.nativeSandboxOrigin,
                configuration: withSessionNativeSandbox(recipe.configuration, nativeSandbox) ?? null } : {}),
            } },
            ...(restoredPlacement ? { managedTargetPlacement: { ...restoredPlacement, ...reopenedSource } } : {}),
            ...(restoreNativeSandbox && nativeSandbox !== undefined ? { nativeSandbox } : {}),
          });
        }
      }
      const attestedContext = SessionAttestedContextV1Schema.safeParse(ownerMetadata?.attestedContext);
      const candidateValidation = validateExistingSessionCreationCandidate({
        ownerMetadata,
        correspondence: params.sessionCreationCorrespondence,
        sourceRecipe: params.sourceContext ?? params.replaySeededCreation?.sourceRecipe,
        validateSourceRecipe: true,
      });
      if (candidateValidation.kind === 'correspondence_conflict') {
        throw createCodedError(
          'Existing Session creation correspondence conflicts with the admitted immutable recipe',
          'creation_conflict',
          { sessionId: existing.id },
        );
      }
      // Strict SessionCreationCorrespondenceV1 does not carry the source
      // recipe, so a rejoin additionally authenticates the persisted Replay
      // lineage against the requested source before input or navigation.
      if (candidateValidation.kind === 'source_recipe_missing' || candidateValidation.kind === 'source_recipe_conflict') {
        throw createCodedError(
          'Existing Session was created from a different source recipe',
          'creation_conflict',
          { sessionId: existing.id },
        );
      }
      if (observeBirthOnly) {
        return { disposition: 'rejoined', sessionId: existing.id,
          organizationPlacement: params.sessionCreationCorrespondence.recipe.organization,
          initialInput: initialInputRequested
            ? { status: 'outcomeUnknown', localId: initialInputLocalId, code: 'outcome_unknown' }
            : { status: 'notRequested' },
          ...(attestedContext.success ? { attestedContext: attestedContext.data } : {}),
        };
      }
      // Only the exact unstarted baseline authorizes automatic launch. A
      // retained same-input refusal prevents runnerless input admission, but
      // cannot establish that a separate Resume has never since succeeded.
      const previousLaunchFailure = params.previousSessionCreationFailure?.code === 'spawn_failed'
        ? params.previousSessionCreationFailure.launchError : undefined;
      const needsInitialRunner = existing.active === false
        && existing.runtimeActivityRevision === 0
        && ownerMetadata?.hostPid === undefined;
      if (existing.active === false && previousLaunchFailure && !needsInitialRunner) {
        // Activity/process identity may precede native startup or survive a
        // later Stop. Preserve the refusal without launching or admitting input.
        throw createCodedError(previousLaunchFailure.message, SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
          { sessionId: existing.id, errorDetail: previousLaunchFailure });
      }
      if (afterSpawnFailure && needsInitialRunner) return null;
      if ((existing.archivedAt !== null && existing.archivedAt !== undefined)
        || params.discussionParticipant || params.sessionCreationCorrespondence.recipe.discussionParticipant) {
        // Authentication proves identity, not a usable carrier or current
        // Discussion membership. Ordinary tag rejoin owns same-id restoration
        // and live-slot validation before input can attach.
        const current = await getOrCreateSessionByTag({
          homeReadConnection: params.homeReadConnection,
          ...(params.signal ? { signal: params.signal } : {}),
          ...(params.authorizeRequest ? { authorizeRequest: params.authorizeRequest } : {}),
          ...pickSessionCreateOriginFields(params),
          credentials: params.credentials,
          tag: params.sessionCreationTag,
          retainedSessionId: existing.id,
          retainedSessionE2ee: existing.encryptionMode !== 'plain',
          metadata: buildCommittedLaunchMetadata({ options: spawnRequest, directory: params.directory,
            ...(params.accountSettings ? { accountSettings: params.accountSettings } : {}),
          }),
          agentState: null,
          accountEncryptionCurrentness,
          ...(params.creationAuthorization ? { creationAuthorizationToken: params.creationAuthorization.token,
            prepareCreationAuthorizationProof: params.creationAuthorization.prepareRequestProof } : {}),
        });
        existing = current.session;
      }
      if (params.beforeLaunch) {
        await ensureSessionMachineAccessKeyBinding({
          serverUrl: resolveServerHttpBaseUrl(), token: params.credentials.token,
          sessionId: existing.id, machineId: params.machineId,
          ...(params.authorizeRequest ? { authorizeRequest: params.authorizeRequest } : {}),
        });
      }
      await prepareCommittedSessionContent(params, {
        sessionId: existing.id, disposition: 'rejoined', metadataRevision: existing.metadataVersion,
      });
      let retainedCopy: SessionRetainedCopyFactV1 | undefined;
      if (needsInitialRunner && params.resumeOnly !== true && !params.deferLaunch) {
        if (!params.beforeLaunch) {
          await ensureSessionMachineAccessKeyBinding({
            serverUrl: resolveServerHttpBaseUrl(), token: params.credentials.token,
            sessionId: existing.id, machineId: params.machineId,
            ...(params.authorizeRequest ? { authorizeRequest: params.authorizeRequest } : {}),
          });
        }
        // Attach through the same launch owner as seeded creation. Its daemon
        // pre-gate also owns any already-pending runner; rejoin adds no launcher.
        const spawnResponse = await dispatchCommittedSpawn({
          token: params.credentials.token, sessionId: existing.id, createdHere: false,
          spawnRequestInput, dispatchSpawnRequest,
          spawnNonce, resolveSpawnSessionByNonce,
          ...(params.signal ? { signal: params.signal } : {}),
          ...(params.authorizeRequest ? { authorizeRequest: params.authorizeRequest } : {}),
        });
        const settled = spawnResponse;
        if (settled.type === 'error') {
          throw createCodedError(settled.errorMessage, readSpawnFailureCode(settled, settled.errorCode), {
            sessionId: existing.id, spawnResponse,
            ...(settled.agentId ? { agentId: settled.agentId } : {}),
            ...(settled.errorDetail ? { errorDetail: settled.errorDetail } : {}),
          });
        }
        if (settled.sessionId !== existing.id) {
          throw createCodedError('Session retry changed its committed Session', 'creation_conflict',
            { sessionId: existing.id });
        }
        retainedCopy = settled.retainedCopy;
        const current = await fetchSessionById({ reason: 'session-control', token: params.credentials.token, sessionId: existing.id,
          ...(params.authorizeRequest ? { resolveAuthorizationHeaders: params.authorizeRequest } : {}),
          ...(params.signal ? { signal: params.signal } : {}) });
        if (current) existing = current;
      }
      if (params.resumeOnly === true && existing.active === false && initialInputRequested) {
        // Re-entry of an unconfirmed launch observes its existing operation;
        // finding the committed row cannot confirm a runner or admit its input.
        throw createCodedError('Session startup has not been confirmed', SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
          { sessionId: existing.id, spawnNonce });
      }
      let organizationPlacement = params.sessionCreationCorrespondence.recipe.organization;
      const readOrganizationPlacement = async () => {
        try {
          organizationPlacement = await fetchSessionOrganizationPlacement({
            token: params.credentials.token,
            sessionId: existing.id,
            ...(params.authorizeRequest ? { resolveAuthorizationHeaders: params.authorizeRequest } : {}),
            ...(params.signal ? { signal: params.signal } : {}),
          });
        } catch {
          // The committed Session and its authenticated correspondence are
          // already known. A mutable presentation read cannot undo that fact.
        }
      };
      logRequesterSessionSettlement({ sessionId: existing.id, operationId: params.launchOperationId }, 'rejoined', 'rejoined');
      const [, initialInput] = await Promise.all([
        readOrganizationPlacement(),
        (async () => {
          await writeLegacyMetadataLabelBestEffort({
            token: params.credentials.token,
            credentials: params.credentials,
            accountEncryptionCurrentness,
            sessionId: existing.id,
            rawSession: existing,
            legacyMetadataLabel: params.legacyMetadataLabel,
          });
          return runWithScopedSessionTransportSeed({
            sessionId: existing.id,
            token: params.credentials.token,
            rawSession: existing,
            accountEncryptionCurrentness,
          }, () => submitSpawnInitialInput({
            credentials: params.credentials,
            serverIdentityId: params.serverIdentityId,
            ...(params.serverId ? { serverId: params.serverId } : {}),
            sessionId: existing.id,
            targetMachineId: params.machineId,
            initialInput: params.initialInput,
            localId: initialInputLocalId,
            rejoinSession: existing,
            initialInputHandoff,
            callerInputAuthorization: params.initialInputAuthorization,
            machineAdmissionTransport: params.machineAdmissionTransport,
            ...(params.authorizeRequest ? { authorizeRequest: params.authorizeRequest } : {}),
            ...(params.signal ? { signal: params.signal } : {}),
          }));
        })(),
      ]);
      const filesNotCopied = readForkFilesNotCopied(ownerMetadata);
      if (params.replaySeededCreation?.sourceRecipe) await seedForkVisualsBestEffort({
        credentials: params.credentials, sourceSessionId: params.replaySeededCreation.sourceRecipe.sourceSessionId,
        childSessionId: existing.id,
        ...(params.history ? { history: params.history } : {}),
      });
      return {
        disposition: 'rejoined',
        sessionId: existing.id,
        ...(attestedContext.success ? { attestedContext: attestedContext.data } : {}),
        ...await describeSpawnedSessionSignIn(params, ownerMetadata),
        organizationPlacement,
        initialInput,
        ...(filesNotCopied ? { filesNotCopied } : {}),
        ...(retainedCopy ? { retainedCopy } : {}),
        session: summarizeSessionRecord({
          credentials: params.credentials,
          accountEncryptionMode: accountEncryptionCurrentness.mode,
          session: existing,
        }),
      };
    }
    return null;
  };
  const observationServerId = params.serverId;
  if (observationServerId && params.sessionCreationTag && params.sessionCreationCorrespondence) {
    params.observeSessionBirth?.(async (launchEndTimeoutMs = 0) => {
      // The Session's row exists before its launch ends, so the launch answers first.
      // This only reads the existing nonce authority: no launch, restoration or input.
      const nonce = await resolveSpawnSessionByNonce(spawnNonce, launchEndTimeoutMs);
      if (nonce.status === 'error') return projectSessionSpawnFailure(nonce);
      if (nonce.status === 'pending') return null;
      // An absent row is not a negative.
      const existing = await rejoinExistingCreation(false, true);
      return existing ? { type: 'success', ...existing,
        executionTarget: { serverId: observationServerId, machineId: exactMachineId } } : null;
    });
  }
  const existingCreation = await rejoinExistingCreation();
  if (existingCreation) return existingCreation;
  const tellLeadWhenQuietAfterMs = params.resumeOnly === true ? undefined : params.readAdmittedHelperQuietInterval?.();
  const sessionMessageCollect = params.resumeOnly === true ? undefined : params.readAdmittedSessionMessageCollect?.();
  if (params.resumeOnly !== true && params.prepareSessionIsolation) applyIsolation(await params.prepareSessionIsolation());
  // Rejoined and nonce-resumed Sessions retain their birth context. Only a
  // genuinely fresh worker captures its lead's current memory attachments.
  let inheritedMemory: Awaited<ReturnType<typeof prepareSessionMemoryInheritance>> | undefined;
  const leadSessionId = readSessionManagerSessionIdV1(params)
    ?? params.initialSessionRolesV1?.inheritedFrom
    ?? (params.originKind === 'run_step' ? params.originSessionId : undefined);
  // A held Step's reporting relationship carries no permission to fetch the requester's Session or its memory.
  const heldOrigin = params.originKind === 'run_step' && params.credentials.heldWorkflowRun && leadSessionId === params.originSessionId;
  if (params.resumeOnly !== true && leadSessionId && !heldOrigin && params.admittedCrewLeadMemoryEnabled === undefined) {
    const lead = await fetchSessionById({ reason: 'session-control', token: params.credentials.token, sessionId: leadSessionId,
      ...(params.authorizeRequest ? { resolveAuthorizationHeaders: params.authorizeRequest } : {}),
      waitForRateLimit: params.signal });
    if (!lead || lead.id !== leadSessionId) throw createCodedError('Lead Context is unavailable', 'context_source_unavailable');
    // Reporting membership does not grant access to another Account's Context.
    const leadAccess = readSessionAccessProjectionRoleV1(lead);
    if (leadAccess === 'unavailable') throw createCodedError('Lead Context ownership is unavailable', 'context_source_unavailable');
    if (leadAccess === 'owner') {
      const { credentials } = params;
      const heldSessionReader = credentials.heldWorkflowRun
        ? await import('@/daemon/workflows/heldWorkflowStepSession')
        : undefined;
      let metadata: Record<string, unknown> | null;
      if (heldSessionReader?.isSessionNamedByHeldWorkflowStart(credentials, lead.id)) {
        metadata = await heldSessionReader.readSessionOwnerMetadata({
          credentials, sessionId: lead.id, accountEncryptionMode: 'e2ee', rawSession: lead,
        });
      } else {
        const currentness = await readKnownSessionAccountEncryptionCurrentness(params, lead.id);
        metadata = currentness ? tryDecryptSessionOwnerMetadataView({ credentials,
          accountEncryptionMode: currentness.mode, rawSession: lead }) : null;
      }
      if (!metadata) throw createCodedError('Lead Context is unavailable', 'context_source_unavailable');
      inheritedMemory = await prepareSessionMemoryInheritance({ credentials: params.credentials, metadata, serverId: params.serverId,
        ...(params.signal ? { signal: params.signal } : {}) });
    }
  }
  const birthContext = {
    ...(inheritedMemory ? mergeSessionBirthMemoryV1(inheritedMemory, params)
      : params.admittedCrewLeadMemoryEnabled === undefined ? {}
      : { memoryEnabled: params.admittedCrewLeadMemoryEnabled }),
    ...(tellLeadWhenQuietAfterMs === undefined ? {} : { tellLeadWhenQuietAfterMs }),
    ...(sessionMessageCollect === undefined ? {} : { sessionMessageCollect }),
  };
  const hasSessionToolPolicy = params.allowedTools !== undefined || params.unlistedTools !== undefined
    || params.workspaceWrites !== undefined;
  const prefetchedCapabilities = params.resumeOnly !== true
    && !params.directTransport && !params.machineActionTransport
    && Boolean(params.initialSessionRolesV1 || inheritedMemory || hasSessionToolPolicy
      || params.approvalProfileId !== undefined || (params.initialTriggers?.length ?? 0) > 0)
    ? readMachineOperationProtocolCapabilitiesV1({
        credentials: params.credentials, machineId: exactMachineId,
        ...(params.signal ? { signal: params.signal } : {}),
      }).then(
        value => ({ status: 'fulfilled' as const, value }),
        reason => ({ status: 'rejected' as const, reason }),
      )
    : null;
  if (params.resumeOnly !== true) await params.preparePromptStack?.();
  const preparedFinalSessionId = params.preparedFinalSessionId ?? (params.resumeOnly !== true && params.prepareInitialTriggers ? randomUUID() : undefined);
  const preparedInitialTriggers = preparedFinalSessionId && params.prepareInitialTriggers
    ? await params.prepareInitialTriggers(preparedFinalSessionId)
    : params.initialTriggers;
  const hasInitialTriggers = (preparedInitialTriggers?.length ?? 0) > 0;
  if (params.resumeOnly !== true && (params.initialSessionRolesV1 || hasInitialTriggers || inheritedMemory || hasSessionToolPolicy || params.approvalProfileId !== undefined)
    && !params.directTransport && !params.machineActionTransport) {
    // The moving 0.2 predecessor strips these unknown birth fields. The current
    // spawn protocol is required before dispatch or Replay persistence, but not rejoin.
    let target: Awaited<ReturnType<typeof readMachineOperationProtocolCapabilitiesV1>>;
    if (prefetchedCapabilities) {
      const settled = await prefetchedCapabilities;
      if (settled.status === 'rejected') throw settled.reason;
      target = settled.value;
    } else {
      target = await readMachineOperationProtocolCapabilitiesV1({
        credentials: params.credentials, machineId: exactMachineId,
        ...(params.signal ? { signal: params.signal } : {}),
      });
    }
    if (!supportsMachineSessionSpawnProtocolVersionV1(target?.capabilities, 2)) {
      if (hasSessionToolPolicy) throw createCodedError('The selected daemon requires an update to preserve Session tool policy',
        SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, {
          kind: 'update_required', operation: 'session.spawn_new', component: 'daemon',
          reason: 'session_tool_policy_update_required',
        });
      if (hasInitialTriggers) {
        throw createCodedError('The selected daemon requires an update to create a Session with initial triggers',
          SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE, { incompatibleTarget: { reason: 'initial_trigger_protocol_unavailable' } });
      }
      if (inheritedMemory && !params.initialSessionRolesV1) throw createCodedError('The selected daemon requires an update to inherit Session Context memory',
        SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE, { incompatibleTarget: { reason: 'context_memory_protocol_unavailable' } });
      throw createCodedError('The selected daemon requires an update to create a Session with inherited roles',
        SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, {
          kind: 'update_required', operation: 'session.spawn_new', component: 'daemon',
          reason: 'session_roles_snapshot_update_required',
        });
    }
  }
  const birthSpawnRequestInput = { ...spawnRequestInput, ...birthContext,
    ...(params.agentAccountSettings ? { agentAccountSettings: params.agentAccountSettings } : {}),
    ...(preparedFinalSessionId ? { preparedFinalSessionId } : {}),
    ...(preparedInitialTriggers !== undefined ? { initialTriggers: preparedInitialTriggers } : {}) };
  const birthSpawnRequest = params.deferLaunch ? birthSpawnRequestInput : parseDaemonSpawnRequest(birthSpawnRequestInput);
  async function dispatchSpawnRequest(request: SpawnDaemonSessionRequest): Promise<unknown> {
    try {
      if ((params.creationAuthorization || params.callerInputConstraints || params.multiProviderPoolLaunchAdmission) && !params.directTransport) {
        throw new Error('Caller launch authority requires the exact host-private daemon transport');
      }
      return params.directTransport
        ? await params.directTransport.spawn(
          // Released cli-v0.2.1 daemons do not read agentTarget. Keep the
          // caller-supplied exact backend projection only at this version-skew
          // transport seam; remove when those remote readers are unreachable.
          (params.agentTarget && params.backendTarget
            ? { ...request, backendTarget: params.backendTarget }
            : request),
          {
            ...(params.signal ? { signal: params.signal } : {}),
            ...(params.creationAuthorization ? { creationAuthorization: params.creationAuthorization } : {}),
            ...(params.callerInputConstraints ? { callerInputConstraints: params.callerInputConstraints } : {}),
            ...(params.multiProviderPoolLaunchAdmission
              ? { multiProviderPoolLaunchAdmission: params.multiProviderPoolLaunchAdmission } : {}),
          },
        )
        : params.machineActionTransport
          ? await params.machineActionTransport(
            isProviderBound
              ? RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE
              : RPC_METHODS.SPAWN_HAPPY_SESSION,
            request,
            params.signal ? { signal: params.signal } : undefined,
          )
          : await callExactMachineRpc({
          credentials: params.credentials,
          machineId: exactMachineId,
          method: isProviderBound
            ? RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE
            : RPC_METHODS.SPAWN_HAPPY_SESSION,
          request,
          timeoutMs: DEFAULT_SESSION_WEBHOOK_TIMEOUT_MS,
          ...(params.signal ? { signal: params.signal } : {}),
        });
    } catch (error) {
      const reason = projectSessionCreationRpcMethodUnavailableReasonV1(readRpcErrorCode(error), 'spawn_rpc_unavailable');
      if (reason) {
        const creation = isProviderBound ? 'Provider-bound session creation' : 'Exact-machine session creation';
        throw createCodedError(
          reason === 'daemon_rpc_unavailable'
            ? `${creation} is temporarily unavailable on the selected machine`
            : `${creation} is unavailable because the selected machine does not support this request`,
          SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE,
          { incompatibleTarget: { reason } },
        );
      }
      const requestDisposition = readMachineRpcRequestDisposition(error);
      if (params.signal?.aborted && requestDisposition !== 'notSent') {
        throw createCodedError(
          'Session-spawn submission may have been accepted before caller cancellation',
          SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
          { spawnNonce },
        );
      }
      if (error && typeof error === 'object' && (
        requestDisposition === 'outcomeUnknown'
        || requestDisposition === null && (error as { code?: unknown }).code === 'MACHINE_RPC_TIMEOUT'
      )) {
        const details = (error as { details?: unknown }).details;
        (error as { details?: unknown }).details = {
          ...(details && typeof details === 'object' && !Array.isArray(details) ? details : {}),
          spawnNonce,
        };
      }
      throw error;
    }
  }

  let seededCreation: SeededSessionCreationV1 | undefined = params.replaySeededCreation;
  // The computer commits a scoped start itself, with the place its person's device reserved in the Discussion.
  const seedsDiscussionBirth = params.discussionParticipant && params.accountEncryptionCurrentness !== null;
  if ((params.deferLaunch || params.attestedContext || seedsDiscussionBirth || params.beforeLaunch) && !seededCreation) {
    const tag = params.sessionCreationTag;
    if (!tag) throw createCodedError('Session birth provenance requires its canonical creation tag', SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST);
    seededCreation = { tag, metadata: buildCommittedLaunchMetadata({
      options: birthSpawnRequest, directory: params.directory,
      ...(params.agentModeId ? { agentModeId: params.agentModeId, agentModeUpdatedAt: Date.now() } : {}),
      ...(params.accountSettings ? { accountSettings: params.accountSettings } : {}),
    }) };
  }
  if (seededCreation) {
    const result = await createSeededSpawnedSession({
      params: { ...params, ...birthContext,
        ...(preparedFinalSessionId !== undefined ? { preparedFinalSessionId } : {}),
        ...(preparedInitialTriggers !== undefined ? { initialTriggers: preparedInitialTriggers } : {}) },
      seededCreation,
      spawnRequestInput: birthSpawnRequestInput,
      dispatchSpawnRequest,
      spawnNonce,
      resolveSpawnSessionByNonce,
      initialInputLocalId,
      ...(initialInputHandoff ? { initialInputHandoff } : {}),
      keepInitialInputForSignIn,
    });
    if (seededCreation.sourceRecipe) await seedForkVisualsBestEffort({
      credentials: params.credentials, sourceSessionId: seededCreation.sourceRecipe.sourceSessionId,
      childSessionId: result.sessionId,
      ...(params.history ? { history: params.history } : {}),
    });
    return result;
  }

  let spawnResponse: unknown;
  if (params.resumeOnly === true) {
    spawnResponse = { success: true as const, status: 'pending' as const, sessionIdStatus: 'pending' as const, spawnNonce };
  } else {
    spawnResponse = await dispatchSpawnRequest(parseDaemonSpawnRequest(birthSpawnRequest));
  }
  async function resolveSpawnSessionByNonce(
    nonce: string,
    timeoutMs?: number,
    observation?: Parameters<SpawnSessionNonceResolver>[2],
  ): Promise<SpawnSessionNonceResolution> {
    const signal = observation?.signal;
    try {
      if (params.directTransport) {
        return normalizeSpawnSessionNonceResolution(
          await params.directTransport.resolveSpawnSessionByNonce(nonce, { signal, ...(timeoutMs !== undefined ? { timeoutMs } : {}) }),
        );
      }
      const resolved = params.machineActionTransport
        ? await params.machineActionTransport(
          RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE,
          { spawnNonce: nonce, ...(timeoutMs !== undefined ? { timeoutMs } : {}) },
          signal ? { signal } : undefined,
        )
        : await callExactMachineRpc({
          credentials: params.credentials,
          machineId: exactMachineId,
          method: RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE,
          request: { spawnNonce: nonce, ...(timeoutMs !== undefined ? { timeoutMs } : {}) },
          timeoutMs: null,
          reattachOnReconnect: {
            readRequest: () => ({ spawnNonce: nonce,
              timeoutMs: observation?.readRemainingTimeoutMs() ?? timeoutMs }),
          },
          ...(signal ? { signal } : {}),
        });
      return normalizeSpawnSessionNonceResolution(resolved);
    } catch (error) {
      if (isRpcMethodNotAvailableError(error) || isRpcMethodNotFoundError(error)) {
        return { status: 'unsupported' };
      }
      throw error;
    }
  }
  // A person stopped this start. Its Session is new, so nobody continues it.
  const archiveCancelledCreation = async (cancelledSessionId: string | undefined): Promise<void> => {
    if (!cancelledSessionId || params.resumeOnly === true) return;
    await archiveSessionOnceInactive({ token: params.credentials.token, sessionId: cancelledSessionId,
      ...(params.authorizeRequest ? { resolveAuthorizationHeaders: params.authorizeRequest } : {}),
    }).catch(() => logger.warn('[SESSION SPAWN] Could not archive the cancelled Session', { sessionId: cancelledSessionId }));
  };
  const spawnResponseRecord = readSpawnResponseRecord(spawnResponse);
  const directSessionId = typeof spawnResponseRecord?.sessionId === 'string'
    ? spawnResponseRecord.sessionId.trim()
    : '';
  if (spawnResponseRecord?.type === 'error'
    && spawnResponseRecord.errorCode === SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT && directSessionId) {
    // The launcher has already confirmed birth and the ready wait has ended.
    // First input belongs to this caller and has not been submitted yet.
    const settled = await awaitSpawnedSessionId({ result: spawnResponse, spawnNonce, resolveSpawnSessionByNonce });
    if (settled.type === 'error') {
      throw createCodedError(settled.errorMessage, settled.errorCode,
        { sessionId: directSessionId, spawnResponse: settled });
    }
  }
  const acceptedWithoutSessionId = isAcceptedPendingSpawn(spawnResponse)
    || isTransientSpawnFailure(spawnResponse)
    || (spawnResponseRecord?.type === 'success' && !directSessionId);
  const hasDirectSessionId = (spawnResponseRecord?.success === true || spawnResponseRecord?.type === 'success')
    && directSessionId.length > 0;
  if (!acceptedWithoutSessionId && !hasDirectSessionId) {
    // Runtime readiness can fail after the Home committed the Session. Reuse
    // the authenticated creation proof; row existence does not admit a runner.
    // A typed launch refusal is terminal even when the physical launch nonce
    // and committed row succeeded before native startup failed.
    if (spawnResponseRecord?.errorCode === SPAWN_SESSION_ERROR_CODES.CANCELLED) {
      await archiveCancelledCreation(directSessionId);
    } else if (!isDefiniteRunnerStartRefusal(normalizeSpawnSessionErrorDetail(spawnResponseRecord?.errorDetail))) {
      const existingCreation = await rejoinExistingCreation(true);
      if (existingCreation) return existingCreation;
    }
    await keepInitialInputForSignIn(spawnResponseRecord?.errorCode, spawnResponseRecord?.sessionId);
    const responseError = typeof spawnResponseRecord?.errorMessage === 'string' && spawnResponseRecord.errorMessage.trim().length > 0
      ? spawnResponseRecord.errorMessage
      : typeof spawnResponseRecord?.error === 'string' && spawnResponseRecord.error.trim().length > 0
        ? spawnResponseRecord.error
        : 'Failed to spawn session';
    // The daemon asks for folder-creation consent only when the folder is absent at
    // launch. Creation callers decide consent from target preparation first, so this
    // reply means the folder is missing now: name that cause instead of `conflict`.
    if (spawnResponseRecord?.type === 'requestToApproveDirectoryCreation') {
      throw createCodedError('The Session folder does not exist on the Machine. Choose another folder.',
        SPAWN_SESSION_ERROR_CODES.SESSION_DIRECTORY_MISSING, spawnResponse ?? null);
    }
    throw createCodedError(
      responseError,
      spawnResponseRecord?.requiresUserApproval === true
        ? 'conflict'
        : readSpawnFailureCode(spawnResponseRecord, 'unknown_error'),
      spawnResponse ?? null,
    );
  }
  const settledSpawn = await awaitSpawnedSessionId({
    result: acceptedWithoutSessionId
      ? { type: 'success', spawnNonce, sessionIdStatus: 'pending', retainedCopy: spawnResponseRecord?.retainedCopy }
      : spawnResponse,
    spawnNonce,
    resolveSpawnSessionByNonce,
    ...(params.signal ? { signal: params.signal } : {}),
  });
  if (settledSpawn.type === 'error') {
    if (settledSpawn.errorCode === SPAWN_SESSION_ERROR_CODES.CANCELLED) {
      await archiveCancelledCreation(settledSpawn.sessionId);
    } else if (!isDefiniteRunnerStartRefusal(settledSpawn.errorDetail)) {
      const existingCreation = await rejoinExistingCreation(true);
      if (existingCreation) return existingCreation;
    }
    if (
      acceptedWithoutSessionId
      && !hasRetryableSpawnNonce
      && params.resumeOnly !== true
      && settledSpawn.errorCode !== SPAWN_SESSION_ERROR_CODES.UNEXPECTED
    ) {
      abandonSpawnedSessionBestEffort({
        spawnNonce,
        reason: settledSpawn.errorMessage,
        resolveSpawnSessionByNonce,
        stopSession: async (sessionId) => {
          const stopped = await requestSessionStop({ credentials: params.credentials, idOrPrefix: sessionId,
            stopIntent: 'lifecycle_control' });
          return stopped.ok && stopped.stopped;
        },
        archiveSession: async (sessionId) => {
          await archiveSessionOnceInactive({ token: params.credentials.token, sessionId,
            ...(params.authorizeRequest ? { resolveAuthorizationHeaders: params.authorizeRequest } : {}) });
        },
      });
    }
    await keepInitialInputForSignIn(settledSpawn.errorCode, settledSpawn.sessionId);
    const error = new Error(
      settledSpawn.errorMessage
      || (typeof spawnResponseRecord?.error === 'string' && spawnResponseRecord.error.trim().length > 0
        ? spawnResponseRecord.error
        : 'Failed to spawn session'),
    );
    (error as { code?: string }).code = readSpawnFailureCode(settledSpawn, settledSpawn.errorCode);
    (error as { details?: unknown }).details = {
      spawnResponse: spawnResponse ?? null,
      ...(settledSpawn.sessionId ? { sessionId: settledSpawn.sessionId } : {}),
      ...(settledSpawn.agentId ? { agentId: settledSpawn.agentId } : {}),
      ...(settledSpawn.errorDetail ? { errorDetail: settledSpawn.errorDetail } : {}),
      ...(acceptedWithoutSessionId ? { spawnNonce } : {}),
    };
    throw error;
  }
  const sessionId = settledSpawn.sessionId;
  const sessionCreationOutcome = settledSpawn.sessionCreationOutcome;
  if (!sessionCreationOutcome) {
    throw createCodedError(
      'Spawn settlement did not include the authoritative create-or-rejoin outcome',
      SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE,
      { sessionId, incompatibleTarget: { reason: 'creation_settlement_unavailable' } },
    );
  }
  logRequesterSessionSettlement({ sessionId, operationId: params.launchOperationId },
    sessionCreationOutcome.disposition === 'created' ? 'fresh' : 'rejoined', sessionCreationOutcome.disposition);
  // The Session row is committed and settled here; initial input is submitted
  // through the one Message-owned admission owner only after the settled
  // candidate is authenticated, so the returned disposition is the exact
  // admission outcome, never a fabricated acceptance.
  const submitInitialInput = (rejoinSession?: import('@/session/transport/http/sessionsHttp').RawSessionRecord, restrictedStart?: 'created' | 'rejoined') => submitSpawnInitialInput({
    credentials: params.credentials,
    serverIdentityId: params.serverIdentityId,
    ...(params.serverId ? { serverId: params.serverId } : {}),
    sessionId,
    targetMachineId: params.machineId,
    initialInput: params.initialInput,
    localId: initialInputLocalId,
    ...(rejoinSession ? { rejoinSession } : {}),
    ...(restrictedStart ? { restrictedStart } : {}),
    initialInputHandoff,
    callerInputAuthorization: params.initialInputAuthorization,
    machineAdmissionTransport: params.machineAdmissionTransport,
    ...(params.authorizeRequest ? { authorizeRequest: params.authorizeRequest } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  });
  // Another person's Restricted start has already settled through the daemon's
  // signed birth and attach path. Consume that result without reading their Account
  // or re-authenticating its creation recipe with the installed custodian's keys.
  if (params.accountEncryptionCurrentness === null) {
    return { disposition: sessionCreationOutcome.disposition, sessionId,
      organizationPlacement: sessionCreationOutcome.organizationPlacement,
      ...(settledSpawn.retainedCopy ? { retainedCopy: settledSpawn.retainedCopy } : {}),
      initialInput: await submitInitialInput(undefined, sessionCreationOutcome.disposition) };
  }
  const fetchTimeoutMs = resolvePositiveIntFromEnv('HAPPIER_SESSION_SPAWN_FETCH_TIMEOUT_MS', DEFAULT_SPAWNED_SESSION_FETCH_TIMEOUT_MS);
  const [visibility, accountEncryptionCurrentness] = await Promise.all([
    waitForSpawnedSessionVisibility({
      token: params.credentials.token,
      sessionId,
      timeoutMs: fetchTimeoutMs,
      ...(params.signal ? { signal: params.signal } : {}),
    }),
    readKnownSessionAccountEncryptionCurrentness(
      params,
      sessionId,
      { forWrite: Boolean(params.legacyMetadataLabel) },
    ),
  ]);
  if (visibility.type === 'failed') {
    logger.warn(
      '[SESSION SPAWN] Settled Session visibility read failed',
      { code: 'session_spawn_visibility_unavailable' },
    );
  }
  const rawSession = visibility.type === 'visible' ? visibility.session : null;
  if (!rawSession) {
    if (
      params.sourceContext
      || (sessionCreationOutcome.disposition === 'rejoined' && params.sessionCreationCorrespondence)
    ) {
      throw createCodedError(
        'Settled Session creation candidate could not be authenticated before visibility settled',
        SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
        { sessionId },
      );
    }
    const initialInput = await submitInitialInput();
    return {
      disposition: sessionCreationOutcome.disposition,
      sessionId,
      organizationPlacement: sessionCreationOutcome.organizationPlacement,
      ...(settledSpawn.retainedCopy ? { retainedCopy: settledSpawn.retainedCopy } : {}),
      initialInput,
    };
  }
  if (
    !accountEncryptionCurrentness
    && (
      params.sourceContext
      || (sessionCreationOutcome.disposition === 'rejoined' && params.sessionCreationCorrespondence)
    )
  ) {
    throw createCodedError(
      'Rejoined Session creation candidate could not be authenticated',
      SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
      { sessionId },
    );
  }
  const metadataViews = accountEncryptionCurrentness
    ? readSessionMetadataViews({
        credentials: params.credentials,
        accountEncryptionMode: accountEncryptionCurrentness.mode,
        rawSession,
      })
    : null;
  const ownerMetadata = (params.sessionCreationCorrespondence || params.sourceContext)
    ? metadataViews?.ownerMetadata ?? null
    : null;
  const attestedContext = SessionAttestedContextV1Schema.safeParse(ownerMetadata?.attestedContext);
  const candidateValidation = validateExistingSessionCreationCandidate({
    ownerMetadata,
    // The Machine's authenticated fresh creation settles metadata-only requests.
    // A rejoin must still authenticate its retained recipe with requester custody.
    correspondence: accountEncryptionCurrentness
      && (sessionCreationOutcome.disposition === 'rejoined' || !params.credentials.encryptionUnavailable)
      ? params.sessionCreationCorrespondence : undefined,
    sourceRecipe: params.sourceContext,
    validateSourceRecipe: Boolean(params.sourceContext),
  });
  if (candidateValidation.kind === 'correspondence_conflict') {
    throw createCodedError(
      'Spawned Session correspondence does not match the admitted immutable recipe',
      'creation_conflict',
      { sessionId },
    );
  }
  if (candidateValidation.kind === 'source_recipe_missing' || candidateValidation.kind === 'source_recipe_conflict') {
    throw createCodedError(
      'Settled Session was created from a different source recipe',
      'creation_conflict',
      { sessionId },
    );
  }
  if (accountEncryptionCurrentness) {
    await writeLegacyMetadataLabelBestEffort({
      token: params.credentials.token,
      credentials: params.credentials,
      accountEncryptionCurrentness,
      sessionId,
      rawSession,
      legacyMetadataLabel: params.legacyMetadataLabel,
    });
  }
  const initialInput = await runWithScopedSessionTransportSeed({
    sessionId,
    token: params.credentials.token,
    rawSession,
    ...(accountEncryptionCurrentness ? { accountEncryptionCurrentness } : {}),
  }, () => submitInitialInput(sessionCreationOutcome.disposition === 'rejoined' ? rawSession : undefined));
  const filesNotCopied = readForkFilesNotCopied(ownerMetadata);

  return {
    disposition: sessionCreationOutcome.disposition,
    sessionId,
    ...(attestedContext.success ? { attestedContext: attestedContext.data } : {}),
    ...await describeSpawnedSessionSignIn(params, ownerMetadata),
    organizationPlacement: sessionCreationOutcome.organizationPlacement,
    ...(settledSpawn.retainedCopy ? { retainedCopy: settledSpawn.retainedCopy } : {}),
    initialInput,
    ...(filesNotCopied ? { filesNotCopied } : {}),
    ...(metadataViews
      ? {
          session: summarizeSessionRowWithMetadata({
            credentials: params.credentials,
            row: rawSession,
            metadata: metadataViews.presentation.metadata,
          }),
        }
      : {}),
  };
}
