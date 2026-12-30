import { isDeepStrictEqual } from 'node:util';
import type { RuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import { runFirstTransitionLaunch, type TransitionConnectedServiceAdmission } from './failedFirstLaunch';
import type { admitConnectedServiceAuthForSpawn } from '@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn';
import { buildTrustedHostSessionInputAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { assertNonEscalatingPermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import { isPermissionModeGrantedV1, isModelRefGrantedV1, type CallerInputConstraintsV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { parseSessionPermissionModeAlias } from '@happier-dev/protocol/sessions/metadata/permission-modes';
import { beginSessionAgentTransitionEffects, rejectUndispatchedSessionAgentTransition } from '@happier-dev/protocol/sessions/agentTransitionEffectStage';
import { buildSessionAgentTransitionDividerLocalId, matchesSessionAgentTransitionDividerAgentsV1, readSessionAgentTransitionDividerFromStoredRecordV1 } from '@happier-dev/protocol/sessions/agentTransitionDivider';
import { isSessionStopConfirmed } from '@happier-dev/protocol/sessions/control/contract';
import { readSessionExplicitStopV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { readSessionRuntimeFailureCause, readSessionStartupFailurePreview } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { resolveLinkedExternalSessionAuthorityV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { SessionAgentTransitionCurrentViewCommitted, SessionAgentTransitionRejectedCodeV1, SessionAgentTransitionRequestV1, SessionAgentTransitionResultV1, SessionAgentTransitionSelectionV1, SessionAgentTransitionSourceUntouched, AgentNativeResumeIdentityV1 } from '@happier-dev/protocol';
import { parsePermissionIntentAlias, normalizePermissionModeForAgent } from '@happier-dev/agents/permissions';
import { projectCurrentAgentSessionView } from '@happier-dev/agents/session/state/metadataWriters';
import { resolveAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import { resolvePermissionIntentFromSessionMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import type { AgentId, PermissionMode } from '@happier-dev/agents';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES, isBundledAgentId } from '@happier-dev/agents/agent-ids';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import {
  applyAcpConfigOptionIntentSessionMetadata,
  applyAcpSessionModeIntentSessionMetadata,
  applyModelIntentSessionMetadata,
  applyPermissionModeIntentSessionMetadata,
  createModelIntentV2MetadataCasCandidate,
} from '@happier-dev/agents/session/state/metadataWriters';
import type { MultiProviderPoolLegOutcomeV1, MultiProviderPoolPinV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { sessionModelSelectionV2TeamBindingIntent, type SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { SessionTeamCredentialBindingIntentListV1 } from '@happier-dev/protocol/teams';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { ConnectedServiceMaterializationIdentityV1 } from '@happier-dev/protocol';

import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import type { CatalogAgentId } from '@/agent/catalog/ids';
import { buildProviderInputGenerationEpochId } from '@/agent/runtime/session/input/providerInputGenerationAdmission';
import { findTranscriptEncryptedMessageByLocalIdV2 } from '@/api/session/transcriptMessageLookup';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { isAuthenticationError } from '@/api/client/httpStatusError';
import { fetchForkTranscriptSegments } from '@/session/replay/fetchForkTranscriptSegments';
import { DEFAULT_REPLAY_FORK_CHAIN_MAX_DEPTH } from '@/session/replay/hydrateReplayDialogFromForkChain';
import { createExternalActionAuthorizedRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import type { callSessionRpc } from '@/session/transport/rpc/sessionRpc';
import { callSessionProviderInputAdmission } from '@/daemon/startup/providerInputAdmissionRuntime';
import { parseConnectedServiceBindingSelections } from '@/daemon/connectedServices/parseConnectedServicesBindings';
import { readPinnedTeamPoolRecoverySelection, type PinnedTeamPoolRecoverySelection } from '@/daemon/connectedServices/runtimeAuth/resolveConnectedServiceRuntimeAuthRecoverySelection';
import { resolveCliFeatureDecisionForServer } from '@/features/featureDecisionService';
import {
  generateConnectedServiceMaterializationIdentityV1,
} from '@/daemon/connectedServices/materialization/identity';
import { CliAccountModeDowngradeUnverifiedError, projectAccountModeRefusalLaunchError } from '@/api/client/accountModeAdmission';
import type { StoredCredentials } from '@/persistence';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import {
  ConnectedServicesDefaultUnavailableError,
  createCredentialsSpawnConnectedServicesTeamResourceCatalogResolver,
  resolveSessionSpawnConnectedServicesDefaultsPayload,
} from '@/session/services/spawnConnectedServicesDefaults';
import { mergeSessionTeamCredentialBindingIntents } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { requestInactiveSessionResume } from '@/session/services/requestInactiveSessionResume';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { requestSessionStop } from '@/session/services/requestSessionStop';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { resolveSessionUserMessageRequestedAction } from '@/session/services/resolveSessionUserMessageRequestedAction';
import { sendSessionMessage } from '@/session/services/sendSessionMessage';
import { waitForSessionIdle } from '@/session/services/waitForSessionIdle';
import {
  decryptStoredSessionPayload,
  tryDecryptSessionOwnerMetadataView,
  type SessionStoredContentCryptoContext,
} from '@/session/transport/encryption/sessionEncryptionContext';
import { applySessionAgentTransitionCutover, validateSessionAgentTransitionTeamBindings } from '@/session/transport/http/sessionsHttp';
import type { ReplaySeedV1 } from '@/agent/runtime/replaySeed/replaySeedV1';
import {
  resolveSessionControlStopTimeoutMs,
  resolveSessionMessageAdmissionTimeoutMs,
} from '@/session/transport/shared/sessionTimeouts';

import {
  buildBoundedActivationBrief,
  type BuildSessionAgentTransitionActivationBrief,
  type SessionAgentTransitionActivationBriefV1,
} from './buildSessionAgentTransitionActivationBrief';
import {
  projectAgentNativeReturnRuntimeDescriptor,
  captureDepartingAgentNativeResumeRecord,
  createLocalAgentNativeResumeRecordStore,
  readAgentNativeReturnAccountSettings,
  resolveAgentNativeReturnIdentity,
  resolveAgentNativeReturnPlan,
  type LocalAgentNativeResumeRecordStore,
} from './agentNativeReturn';
import {
  buildSessionAgentTransitionDividerPayload,
  sealSessionAgentTransitionCurrentView,
} from './sessionAgentTransitionCutoverPayload';
import { readLegacyConfiguredAcpBackendId } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import { buildAcpConfiguredBackendV1, type AcpConfiguredBackendV1 } from '@happier-dev/protocol/sessions/metadata/acpConfiguredBackendV1';
import { resolveSessionContinuationTargetAgent, resolveSessionContinuationCurrentAgentId } from './sessionContinuationInspection';
import { prepareContinuationProviderCatalog, resolveCurrentProviderSpawnDefinitiveRejection } from '@/providers/spawn/currentDefinitiveRejection';
import { logger } from '@/ui/logger';
import { readManualMultiProviderPoolTransitionSelection, type createMultiProviderPoolTransitionSelection } from './multiProviderPoolTransitionSelection';
import { prepareTransitionConnectedServiceAdmission } from './sessionAgentTransitionConnectedServiceAdmission';

/**
 * The invocation-local same-Session Agent transition (contract section 7).
 *
 * This is a composition, not a persisted state machine. It owns no slot, held
 * carrier, transition row, cursor, lease, timer, or phase enum: the submitted
 * input `localId` (or the admitted Action request id without input) is the whole
 * correlation identity, and the daemon holds any input snapshot only for this invocation.
 *
 * Every existing owner keeps its authority — transport/encryption resolution,
 * the Agent catalog, strict idle, the local provider-input admission seam,
 * confirmed stop, the server cutover command, ordinary inactive activation, and
 * canonical message admission. What this module adds is the ORDER and the one
 * public result mapping, whose central invariant is:
 *
 *   no code reachable after a confirmed stop is ever carried by `rejected`.
 *
 * That invariant is no longer this module's to remember. Result arms are built
 * only through the effect-stage handle threaded down the flow
 * (`beginSessionAgentTransitionEffects`, in the Protocol package beside the
 * result union): the handle in scope IS the proof of the depth reached, and a
 * `rejected` after the confirmed stop does not compile.
 */

/** Admission-seam identity for the transition's own generation fence. */
const SESSION_AGENT_TRANSITION_ADMISSION_SERVICE_ID = 'session.agentTransition';

export type SessionAgentTransitionDeps = Readonly<{
  resolveSessionTransportContext: typeof resolveSessionTransportContext;
  decryptOwnerMetadataView: typeof tryDecryptSessionOwnerMetadataView;
  readAgentCatalogSnapshot: typeof readAgentCatalogSnapshot;
  /**
   * The provider spawn owner's cold, definitive-rejection phase.  This is an
   * injected system-read boundary so inspection and mutation share one answer
   * without the coordinator acquiring, activating, or caching plugin state.
   */
  resolveCurrentProviderSpawnDefinitiveRejection:
    typeof resolveCurrentProviderSpawnDefinitiveRejection;
  waitForSessionIdle: typeof waitForSessionIdle;
  callSessionProviderInputAdmission: typeof callSessionProviderInputAdmission;
  requestSessionStop: typeof requestSessionStop;
  applySessionAgentTransitionCutover: typeof applySessionAgentTransitionCutover;
  validateSessionAgentTransitionTeamBindings: typeof validateSessionAgentTransitionTeamBindings;
  requestInactiveSessionResume: typeof requestInactiveSessionResume;
  sendSessionMessage: typeof sendSessionMessage;
  findTranscriptMessageByLocalId: typeof findTranscriptEncryptedMessageByLocalIdV2;
  resolveServerHttpBaseUrl: typeof resolveServerHttpBaseUrl;
  /**
   * THE server-owned feature decision for this operation. It rides `deps` for
   * the same reason every other server call does: the coordinator is a daemon
   * component, and a decision it reaches for directly is a network call no
   * caller can substitute. The default is the one canonical resolver, so this
   * is an injection seam, not a second decision-maker.
   */
  resolveCliFeatureDecisionForServer: typeof resolveCliFeatureDecisionForServer;
  buildActivationBrief: BuildSessionAgentTransitionActivationBrief;
  /** Machine-local inactive-Agent native records (section 6.5). Dev-only depth. */
  localAgentNativeResumeRecordStore: LocalAgentNativeResumeRecordStore;
  /**
   * Account settings for the native-return decision: they carry each Agent's
   * selected launch mode and its account-level enablement, so the record this
   * transition writes and the one it consumes are judged against the launch mode
   * this machine will actually use.
   */
  readAccountSettings: () => Record<string, unknown> | null;
  /**
   * THE spawn-defaulting owner (`QA2-F02`). The projector clears the source
   * Agent's connected-service binding because it names a service only that
   * Agent's catalog declares; the target's own binding comes from the account's
   * stored per-Agent default through the SAME owner a new Session uses, so the
   * transition never becomes a second place a Session's binding is decided.
   */
  resolveSpawnConnectedServicesDefaults: typeof resolveSessionSpawnConnectedServicesDefaultsPayload;
  /**
   * The Home's recipient Team catalog read the defaulting owner needs to decide
   * whether a durable Team default still resolves — the same read every other
   * consumer of that owner supplies. A network boundary, so it rides `deps`.
   */
  createTeamCredentialResourceCatalogResolver: typeof createCredentialsSpawnConnectedServicesTeamResourceCatalogResolver;
  nowMs: () => number;
}>;

export type SessionAgentTransitionParams = Readonly<{
  credentials: StoredCredentials;
  /** Retain the admitted requester's Account custody through target defaulting. */
  operationContext?: SavedSecretOperationContextV1;
  request: SessionAgentTransitionRequestV1;
  /** Daemon launch ports bound to the authenticated requester. */
  connectedServiceAdmission?: Omit<Parameters<typeof admitConnectedServiceAuthForSpawn>[0],
    'agentId' | 'modelId' | 'connectedServicesBindingsRaw' | 'materializationKey' |
    'credentials' | 'sessionId' | 'resolveQualifiedPurposeBindingSnapshot' | 'signal'>;
  /** Existing Action invocation identity, used for settings-only cutover. */
  actionRequestId?: string;
  /** Automatic recovery restarts existing work using the exact Machine launch owner. */
  runtimeRecovery?: Readonly<{
    resumeAfterTransition: true;
    spawnSession?: (options: Parameters<NonNullable<Parameters<typeof requestInactiveSessionResume>[0]['spawnSession']>>[0], signal?: AbortSignal) => ReturnType<NonNullable<Parameters<typeof requestInactiveSessionResume>[0]['spawnSession']>>;
    localOwningMachineStop?: Parameters<typeof requestSessionStop>[0]['localOwningMachineStop'];
    sourcePool?: Readonly<{
      pin: MultiProviderPoolPinV1;
      /** Original owner metadata view. Parsing may normalize nested record prototypes. */
      sourceMetadataPin: unknown;
      pinnedTeamSelection?: PinnedTeamPoolRecoverySelection;
      exhaustion: MultiProviderPoolLegOutcomeV1;
      selectTarget: ReturnType<typeof createMultiProviderPoolTransitionSelection>;
      permission: Readonly<{ mode: PermissionMode; requestedPermissionCeiling: PermissionMode }>;
    }>;
  }>;
  signal?: AbortSignal;
  /** Host-private authenticated input provenance and permission ceiling. */
  inputAdmission?: Parameters<typeof sendSessionMessage>[0]['inputAdmission'];
  callerInputAuthorization?: Parameters<typeof sendSessionMessage>[0]['callerInputAuthorization'];
  serverIdentityId?: Parameters<typeof sendSessionMessage>[0]['serverIdentityId'];
  callerInputConstraints?: CallerInputConstraintsV1;
  credentialInputConstraints?: CallerInputConstraintsV1;
  /** Same admitted invocation and installed signer retained through every material effect. */
  externalAction?: Parameters<typeof callSessionRpc>[0]['externalAction'];
  /** Admitted invocation authority for reopening the target Session. */
  executionAuthority?: Parameters<typeof requestInactiveSessionResume>[0]['executionAuthority'];
  /** Required for protected E2EE input admission; absent means plain-only. */
  machineAdmissionTransport?: Parameters<typeof sendSessionMessage>[0]['machineAdmissionTransport'];
  strictIdleTimeoutMs?: number;
  inputAdmissionTimeoutMs?: number;
  deps?: Partial<SessionAgentTransitionDeps>;
}>;

function resolveDeps(overrides: Partial<SessionAgentTransitionDeps> | undefined): SessionAgentTransitionDeps {
  return {
    resolveSessionTransportContext,
    decryptOwnerMetadataView: tryDecryptSessionOwnerMetadataView,
    readAgentCatalogSnapshot,
    resolveCurrentProviderSpawnDefinitiveRejection,
    waitForSessionIdle,
    callSessionProviderInputAdmission,
    requestSessionStop,
    applySessionAgentTransitionCutover,
    validateSessionAgentTransitionTeamBindings,
    requestInactiveSessionResume,
    sendSessionMessage,
    findTranscriptMessageByLocalId: findTranscriptEncryptedMessageByLocalIdV2,
    resolveServerHttpBaseUrl,
    resolveCliFeatureDecisionForServer,
    buildActivationBrief: buildBoundedActivationBrief,
    localAgentNativeResumeRecordStore: createLocalAgentNativeResumeRecordStore(),
    readAccountSettings: readAgentNativeReturnAccountSettings,
    resolveSpawnConnectedServicesDefaults: resolveSessionSpawnConnectedServicesDefaultsPayload,
    createTeamCredentialResourceCatalogResolver:
      createCredentialsSpawnConnectedServicesTeamResourceCatalogResolver,
    nowMs: () => Date.now(),
    ...overrides,
  };
}

type TransportContext = Extract<
  Awaited<ReturnType<typeof resolveSessionTransportContext>>,
  { ok: true }
>;

function readCryptoContext(transport: TransportContext): SessionStoredContentCryptoContext {
  return transport.mode === 'plain'
    ? { mode: 'plain', ctx: null }
    : { mode: 'e2ee', ctx: transport.ctx };
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readTranscriptHeadSeq(rawSession: Readonly<{ seq?: unknown }>): number {
  return typeof rawSession.seq === 'number' && Number.isFinite(rawSession.seq)
    ? Math.max(0, Math.trunc(rawSession.seq))
    : 0;
}

/**
 * Resolution failures BEFORE any stop attempt. Each keeps the source running,
 * so each may truthfully ride `rejected` with `sourceEffect: 'none'`.
 */
function mapTransportResolutionFailure(
  code: Extract<Awaited<ReturnType<typeof resolveSessionTransportContext>>, { ok: false }>['code'],
): SessionAgentTransitionRejectedCodeV1 {
  return code === 'encryption_material_unavailable' ? 'forbidden' : 'unsupported_operation';
}

type TransitionConnectedServiceBinding = Readonly<{
  connectedServices: ConnectedServiceBindingsV2;
  connectedServicesUpdatedAt: number;
  materializationIdentity: ConnectedServiceMaterializationIdentityV1;
}>;

/**
 * The projector owns identity and state disposition; the canonical intent
 * writers own the selected target intents. An omitted model/mode/override means
 * "target default", which is exactly the cleared state the projector produces —
 * so nothing is written for it and no second intent owner appears here.
 */
function buildTargetCurrentViewProjection(params: Readonly<{
  targetAgentId: AgentId;
  configuredBackend: AcpConfiguredBackendV1 | null;
  selection: SessionAgentTransitionSelectionV1;
  modelSelectionRef: SessionModelRef | null;
  nativeResumeIdentity: AgentNativeResumeIdentityV1 | null;
  nativeResumeRuntimeDescriptor: RuntimeDescriptorV1 | null;
  activationSeed: ReplaySeedV1 | null;
  /**
   * The TARGET Agent's connected-service binding, already resolved from the
   * account default, or `null` for a target that runs on its native CLI auth.
   * Resolved once by the caller and passed as a value so this projector stays
   * pure and a cutover retry re-derives byte-identical bytes.
   */
  connectedServices: Omit<TransitionConnectedServiceBinding, 'materializationIdentity'> | null;
  materializationIdentity?: ConnectedServiceMaterializationIdentityV1;
  poolLeg?: Readonly<{ pin: MultiProviderPoolPinV1; permission: PermissionMode }>;
  updatedAtMs: number;
}>): (metadata: Record<string, unknown>) => Record<string, unknown> {
  return (metadata) => {
    let next = projectCurrentAgentSessionView(metadata, {
      // The target's OWN matched pair, recovered from this machine's record of
      // its previous departure (section 6.5), or `null` for a target that has
      // never run here or cannot prove its native session. Clear the departing
      // Agent's state before restoring the returning Agent's own descriptor.
      agentId: params.targetAgentId,
      configuredBackend: params.configuredBackend,
      nativeResumeIdentity: params.nativeResumeIdentity,
      runtimeDescriptor: params.nativeResumeRuntimeDescriptor,
      agentScopedCurrentState: 'clear',
    }) as Record<string, unknown>;

    next = params.modelSelectionRef && 'source' in params.modelSelectionRef
      ? createModelIntentV2MetadataCasCandidate({ selection: { v: 2, ref: params.modelSelectionRef,
        updatedAt: params.updatedAtMs }, nowMs: () => params.updatedAtMs }).update(next)
      : applyModelIntentSessionMetadata(next, {
      v: 1,
      // An omitted model means "the target's own default". The projector's
      // cleared state expresses that, but only by DELETING the key — and a
      // deleted key is indistinguishable from "never set" to every reader that
      // arbitrates a client-local pending selection against this intent's
      // timestamp. So the source Agent's model id stayed the newest surviving
      // opinion after the cutover: the composer chip kept naming it and the
      // target's resume was handed it, and the target then refused every
      // message. Writing the canonical CLEARED intent at the cutover timestamp
      // states the same fact where those readers can see it, through the same
      // single intent writer the chosen-model branch uses.
      selection: params.modelSelectionRef,
      updatedAt: params.updatedAtMs,
    }) as Record<string, unknown>;

    const acpSessionModeId = readNonEmptyString(params.selection.acpSessionModeId);
    if (acpSessionModeId) {
      next = applyAcpSessionModeIntentSessionMetadata(next, {
        v: 1,
        modeId: acpSessionModeId,
        updatedAt: params.updatedAtMs,
      }) as Record<string, unknown>;
    }

    for (const [configId, override] of Object.entries(
      params.selection.sessionConfigOptionOverrides?.overrides ?? {},
    )) {
      next = applyAcpConfigOptionIntentSessionMetadata(next, {
        v: 1,
        configId,
        value: override.value,
        updatedAt: params.updatedAtMs,
      }) as Record<string, unknown>;
    }

    // The current-view projector cleared the source Agent's bindings and home.
    // The target may have a recorded home even without Connected Accounts.
    if (params.connectedServices) {
      next = {
        ...next,
        connectedServices: params.connectedServices.connectedServices,
        connectedServicesUpdatedAt: params.connectedServices.connectedServicesUpdatedAt,
      };
    }
    if (params.materializationIdentity) {
      next = { ...next, connectedServiceMaterializationIdentityV1: params.materializationIdentity };
    }

    if (params.poolLeg) {
      next = applyPermissionModeIntentSessionMetadata({ ...next, multiProviderPoolPinV1: params.poolLeg.pin }, {
        v: 1,
        permissionMode: params.poolLeg.permission,
        updatedAt: params.updatedAtMs,
      });
    }

    // This projection is authoritative over the seed slot, not additive. An
    // unconsumed `replaySeedV1` left by an earlier operation is addressed to a
    // runtime that no longer exists, and leaving it in place lets the incoming
    // Agent's first turn be prefixed with an unrelated operation's replay
    // context. Either this operation's brief occupies the slot or nothing does.
    if (params.activationSeed) return { ...next, replaySeedV1: params.activationSeed };
    const withoutStaleSeed = { ...next };
    delete withoutStaleSeed.replaySeedV1;
    return withoutStaleSeed;
  };
}

/**
 * Resolves the TARGET Agent's connected-service binding for the cutover,
 * through the one spawn-defaulting owner a new Session uses.
 *
 * Runs in preflight, before the source is touched: the owner answers native
 * (`null`) for an Account with no default or unreadable settings, and refuses
 * typed for a durable Team default that no longer resolves — which must never
 * become a silent native launch (lane 10 child 02 §11.6), so it surfaces as
 * `unavailable` while the source still runs. The materialized-home identity is
 * minted here, once, alongside the binding it belongs to.
 */
async function resolveTargetConnectedServiceBinding(params: Readonly<{
  credentials: StoredCredentials;
  operationContext?: SavedSecretOperationContextV1;
  targetAgentId: AgentId;
  explicitBindings?: SessionAgentTransitionRequestV1['selection']['connectedServices'];
  signal?: AbortSignal;
  deps: Pick<
    SessionAgentTransitionDeps,
    'resolveSpawnConnectedServicesDefaults' | 'createTeamCredentialResourceCatalogResolver'
  >;
}>): Promise<
  | Readonly<{
    ok: true;
    connectedServices: TransitionConnectedServiceBinding | null;
    /**
     * The Session Team slot bindings the target's Team defaults need, resolved
     * by the same owner against the same catalog read. The cutover carries them
     * so the Home writes the witness with the target view.
     */
    teamCredentialBindings: SessionTeamCredentialBindingIntentListV1 | undefined;
  }>
  | Readonly<{ ok: false; cause: ConnectedServicesDefaultUnavailableError | CliAccountModeDowngradeUnverifiedError }>
> {
  let resolved: Awaited<ReturnType<SessionAgentTransitionDeps['resolveSpawnConnectedServicesDefaults']>>;
  try {
    const resolveTeamCredentialResourceCatalog =
      params.deps.createTeamCredentialResourceCatalogResolver(params.credentials);
    resolved = await params.deps.resolveSpawnConnectedServicesDefaults({
      agentId: params.targetAgentId,
      credentials: params.credentials,
      explicitBindings: params.explicitBindings,
      ...(params.operationContext ? { operationContext: params.operationContext } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
      ...(resolveTeamCredentialResourceCatalog ? { resolveTeamCredentialResourceCatalog } : {}),
    });
  } catch (error) {
    if (error instanceof ConnectedServicesDefaultUnavailableError || error instanceof CliAccountModeDowngradeUnverifiedError) {
      return { ok: false, cause: error };
    }
    throw error;
  }
  if (!resolved) return { ok: true, connectedServices: null, teamCredentialBindings: undefined };
  return {
    ok: true,
    connectedServices: {
      connectedServices: resolved.connectedServices,
      connectedServicesUpdatedAt: resolved.connectedServicesUpdatedAt,
      materializationIdentity: generateConnectedServiceMaterializationIdentityV1(),
    },
    teamCredentialBindings: resolved.teamCredentialBindings,
  };
}

type DividerEvidence =
  | Readonly<{ status: 'present'; matches: boolean }>
  | Readonly<{ status: 'absent' }>
  | Readonly<{ status: 'unknown' }>;

async function readDividerEvidence(params: Readonly<{
  deps: SessionAgentTransitionDeps;
  token: string;
  sessionId: string;
  dividerLocalId: string;
  crypto: SessionStoredContentCryptoContext;
  resolveAuthorizationHeaders?: Parameters<typeof sendSessionMessage>[0]['resolveAuthorizationHeaders'];
  expected: Readonly<{
    fromAgentId: string;
    toAgentId: string;
  }>;
}>): Promise<DividerEvidence> {
  const outcome = await params.deps.findTranscriptMessageByLocalId({
    token: params.token,
    serverUrl: params.deps.resolveServerHttpBaseUrl(),
    sessionId: params.sessionId,
    localId: params.dividerLocalId,
    ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
  }).catch(() => ({ type: 'protocol_error' as const, error: null }));

  if (outcome.type === 'not_found') return { status: 'absent' };
  if (outcome.type !== 'found') return { status: 'unknown' };

  const content = outcome.message.content as Readonly<{ t?: unknown; c?: unknown; v?: unknown }>;
  let record: unknown;
  try {
    record = content.t === 'encrypted'
      ? decryptStoredSessionPayload({ ...params.crypto, value: String(content.c ?? '') })
      : content.v;
  } catch {
    return { status: 'unknown' };
  }
  // The row was fetched BY the reserved divider localId, so the canonical reader
  // gets the full divider identity — reserved outer localId plus sidecar —
  // rather than trusting the sidecar alone.
  const divider = readSessionAgentTransitionDividerFromStoredRecordV1({
    localId: params.dividerLocalId,
    record,
  });
  if (!divider) return { status: 'unknown' };
  return {
    status: 'present',
    matches: matchesSessionAgentTransitionDividerAgentsV1(divider, params.expected),
  };
}

/**
 * The single divider-evidence projection, from a committed current view.
 *
 * The already-target reconciliation needs this projection. Returning `null`
 * means the divider is this operation's own and the caller may continue;
 * anything else is the terminal result.
 */
function projectDividerEvidenceArm(
  evidence: DividerEvidence,
  committed: SessionAgentTransitionCurrentViewCommitted,
): SessionAgentTransitionResultV1 | null {
  // The public contract deliberately does not reveal whether the unavailable
  // divider was absent, mismatched, or unreadable. All three leave a committed
  // target view whose boundary cannot be trusted, so none may admit input or
  // activate the target.
  if (evidence.status !== 'present' || !evidence.matches) {
    return committed.committed('divider_unavailable');
  }
  return null;
}

type ExactInputAdmission = Readonly<{
  result: SessionAgentTransitionResultV1;
  terminal: boolean;
}>;

async function admitExactInput(params: Readonly<{
  deps: SessionAgentTransitionDeps;
  credentials: StoredCredentials;
  sessionId: string;
  input: NonNullable<SessionAgentTransitionRequestV1['input']>;
  machineAdmissionTransport: SessionAgentTransitionParams['machineAdmissionTransport'];
  inputAdmission: SessionAgentTransitionParams['inputAdmission'];
  callerInputAuthorization: SessionAgentTransitionParams['callerInputAuthorization'];
  serverIdentityId: SessionAgentTransitionParams['serverIdentityId'];
  resolveAuthorizationHeaders?: Parameters<typeof sendSessionMessage>[0]['resolveAuthorizationHeaders'];
  timeoutMs: number;
  /** Proof that the target current view is committed; the source of every arm here. */
  committed: SessionAgentTransitionCurrentViewCommitted;
}>): Promise<ExactInputAdmission> {
  const localId = params.input.localId;
  const send = await params.deps.sendSessionMessage({
    credentials: params.credentials,
    serverIdentityId: params.serverIdentityId,
    idOrPrefix: params.sessionId,
    message: params.input.text,
    localId,
    wait: false,
    // Custody only. The message owner activates an inactive Session itself
    // after a successful enqueue, so leaving this on would make it a SECOND
    // activation decision-maker beside the explicit step below: it spawns the
    // target, then the caller spawns it again because
    // `requestInactiveSessionResume` returns on the spawn acknowledgement,
    // before the row's `active` flag flips. It would also mislabel the public
    // result — an activation failure would come back as `ok: false` from the
    // ADMISSION call and map to `input_admission_failed`, telling the client to
    // re-admit a message that is already in durable custody instead of starting
    // the target. Opting out keeps one owner per concept and keeps
    // `input_admission_failed` meaning exactly that.
    resumeInactiveSession: false,
    requestedAction: resolveSessionUserMessageRequestedAction({ deliveryIntent: 'runtime_bootstrap' }),
    timeoutMs: params.timeoutMs,
    ...(params.input.meta ? { messageMeta: params.input.meta } : {}),
    inputAdmission: params.inputAdmission ?? buildTrustedHostSessionInputAdmissionV1('ui'),
    ...(params.callerInputAuthorization ? { callerInputAuthorization: params.callerInputAuthorization } : {}),
    ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    ...(params.machineAdmissionTransport
      ? { machineAdmissionTransport: params.machineAdmissionTransport }
      : {}),
  }).catch(() => null);

  if (send?.ok === true && send.localId === localId) {
    // The message owner alone knows whether this exact localId remains in
    // Pending. A terminal replay has already settled the input, but must not
    // wake an inactive target with no work to consume.
    return {
      result: params.committed.accepted(),
      terminal: send.terminal === true,
    };
  }
  if (send?.ok === false && send.admissionResult?.status === 'rejected') {
    return { result: params.committed.committed('input_rejected'), terminal: false };
  }
  // An unknown admission outcome still has a KNOWN depth: the current view is
  // committed. Section 7.5's safe action for both "input absent" and "input
  // unknown" is the same idempotent re-admission by localId, so reporting the
  // known depth is more truthful than the codeless arm. It is also what the
  // admission budget's expiry means — see `resolveSessionMessageAdmissionTimeoutMs`.
  return { result: params.committed.committed('input_admission_failed'), terminal: false };
}

/**
 * Section 7.4, from a committed target current view onward. Shared by the first
 * pass and by a retry that finds the cutover already committed, so activation
 * and admission have exactly one implementation.
 *
 * INPUT CUSTODY IS TAKEN BEFORE ACTIVATION, inverting section 7.4's written
 * order. `sendSessionMessage`'s invariant is enqueue-then-resume: starting a
 * runtime with no durable Pending row behind it creates unrecoverable work if
 * anything fails in that window.
 *
 * This does not reintroduce the held carrier that section 1.3 removed. That
 * carrier was cut because a durable row existing BEFORE cutover could be claimed
 * by the source. Here the source is already confirmed stopped and the Session
 * already IS the target, so a row created now can only ever be claimed by the
 * target; the ordinary materializer delivers it when the target comes up. The
 * daemon therefore holds the invocation-local snapshot only from RPC receipt to
 * this enqueue, a strictly shorter window than the plan's order implies.
 */
async function completeCommittedTransition(params: Readonly<{
  deps: SessionAgentTransitionDeps;
  credentials: StoredCredentials;
  request: SessionAgentTransitionRequestV1;
  localId: string;
  machineAdmissionTransport: SessionAgentTransitionParams['machineAdmissionTransport'];
  inputAdmission: SessionAgentTransitionParams['inputAdmission'];
  callerInputAuthorization: SessionAgentTransitionParams['callerInputAuthorization'];
  serverIdentityId: SessionAgentTransitionParams['serverIdentityId'];
  externalAction: SessionAgentTransitionParams['externalAction'];
  executionAuthority?: SessionAgentTransitionParams['executionAuthority'];
  resolveAuthorizationHeaders?: Parameters<typeof sendSessionMessage>[0]['resolveAuthorizationHeaders'];
  admissionFence: Readonly<{ serviceId: string; groupId: string; epochId: string }> | null;
  inputAdmissionTimeoutMs: number;
  runtimeRecovery?: SessionAgentTransitionParams['runtimeRecovery'];
  signal?: AbortSignal;
  activatePinnedLeg?: boolean;
  firstLaunch?: Readonly<{
    recoveryEligible: boolean;
    accountAdmission?: TransitionConnectedServiceAdmission;
    agentId: string;
    seed: ReplaySeedV1 | null;
    resolveCurrentAgentId: (metadata: Record<string, unknown>) => string | null;
  }>;
  /** Proof that the target current view is committed; the source of every arm here. */
  committed: SessionAgentTransitionCurrentViewCommitted;
}>): Promise<SessionAgentTransitionResultV1> {
  const { committed, deps, credentials, request } = params;
  const sessionId = request.sessionId;

  if (params.admissionFence) {
    // Reopening is scoped to the transition's exact epoch. The fence lived in the
    // retired source runner, so `not_matched` against a fresh target consumer is
    // the expected no-op rather than a failure. It happens before admission so the
    // target's ordinary consumer is never started against a closed seam.
    await deps.callSessionProviderInputAdmission({
      credentials,
      sessionId,
      action: 'clear',
      serviceId: params.admissionFence.serviceId,
      groupId: params.admissionFence.groupId,
      epochId: params.admissionFence.epochId,
      applicationSettled: true,
      ...(params.externalAction ? { externalAction: params.externalAction } : {}),
      ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    }).catch(() => undefined);
  }

  if (!request.input && !params.runtimeRecovery?.resumeAfterTransition && !params.activatePinnedLeg) {
    return committed.accepted();
  }
  const { localId } = params;

  const admitted = request.input ? await admitExactInput({
    deps,
    credentials,
    sessionId,
    input: request.input,
    machineAdmissionTransport: params.machineAdmissionTransport,
    inputAdmission: params.inputAdmission,
    callerInputAuthorization: params.callerInputAuthorization,
    serverIdentityId: params.serverIdentityId,
    ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    timeoutMs: params.inputAdmissionTimeoutMs,
    committed,
  }) : null;
  if (admitted && (admitted.result.type !== 'accepted' || admitted.terminal)) return admitted.result;

  const targetSession = await deps.resolveSessionTransportContext({
    reason: 'session-control',
    credentials,
    idOrPrefix: sessionId,
    ...(params.signal ? { signal: params.signal } : {}),
    ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
  }).catch(() => null);
  if (!targetSession?.ok) return committed.committed('target_start_failed');

  const targetMetadata = deps.decryptOwnerMetadataView({
    credentials,
    rawSession: targetSession.rawSession,
    accountEncryptionMode: targetSession.accountEncryptionCurrentness.mode,
  });
  if (!targetMetadata) return committed.committed('target_start_failed');

  if (targetSession.rawSession.active !== true) {
    const spawnSession = params.runtimeRecovery?.spawnSession;
    const launch = (transitionLaunchNonce?: string) => deps.requestInactiveSessionResume({
      ...(transitionLaunchNonce ? { transitionLaunchNonce } : {}),
      credentials,
      sessionId,
      localId,
      rawSession: targetSession.rawSession,
      sessionEncryptionMode: targetSession.mode,
      metadata: targetMetadata,
      ...(params.signal ? { signal: params.signal } : {}),
      ...(params.activatePinnedLeg && !params.runtimeRecovery?.resumeAfterTransition ? { crossesStopHold: true } : {}),
      ...(spawnSession ? {
        spawnSession: (options) => spawnSession(options, params.signal),
      } : {}),
      ...(params.externalAction ? { externalAction: params.externalAction,
        executionAuthority: params.externalAction.context.authority }
        : params.executionAuthority ? { executionAuthority: params.executionAuthority } : {}),
    }).catch(() => null);
    const firstLaunch = params.firstLaunch;
    const resumed = firstLaunch && targetSession.rawSession.active === false
      && typeof targetSession.rawSession.pendingVersion === 'number'
      && firstLaunch.resolveCurrentAgentId(targetMetadata) === firstLaunch.agentId
      && isDeepStrictEqual(targetMetadata.replaySeedV1, firstLaunch.seed ?? undefined)
      ? await runFirstTransitionLaunch({
          sessionId, localId,
          agentId: firstLaunch.agentId,
          metadataVersion: targetSession.rawSession.metadataVersion,
          pendingVersion: targetSession.rawSession.pendingVersion,
        }, launch, firstLaunch)
      : await launch();
    if (!resumed?.ok) {
      const failure = resumed?.errorDetail ? projectSessionSpawnFailure({
        errorCode: resumed.spawnErrorCode ?? resumed.code,
        errorMessage: resumed.message, errorDetail: resumed.errorDetail, requestId: localId,
      }) : undefined;
      return committed.committed('target_start_failed',
        failure && 'launchError' in failure ? failure.launchError : undefined);
    }
  }

  // With input, `accepted` means the current view and divider committed and
  // this localId received canonical admission. It does NOT
  // say the target came up. Activation here is an acknowledged spawn — no
  // readiness wait — so a target that dies seconds later still produced this
  // arm, and the client reads the runtime's absence from canonical Session state
  // rather than from this result (`resolveAwaitingRuntime` in
  // `continueSessionWithArmedAgent.ts`).
  return admitted?.result ?? committed.accepted();
}

/**
 * Section 7.5, rows 3 to 7: the Session already names the target Agent, so a
 * repeated invocation is a reconciliation, not a second switch. The divider and
 * the submitted localId are sufficient evidence; no marker or receipt exists.
 */
async function reconcileAlreadyTargetedSession(params: Readonly<{
  deps: SessionAgentTransitionDeps;
  credentials: StoredCredentials;
  request: SessionAgentTransitionRequestV1;
  localId: string;
  transport: TransportContext;
  machineAdmissionTransport: SessionAgentTransitionParams['machineAdmissionTransport'];
  inputAdmission: SessionAgentTransitionParams['inputAdmission'];
  callerInputAuthorization: SessionAgentTransitionParams['callerInputAuthorization'];
  serverIdentityId: SessionAgentTransitionParams['serverIdentityId'];
  externalAction: SessionAgentTransitionParams['externalAction'];
  executionAuthority?: SessionAgentTransitionParams['executionAuthority'];
  resolveAuthorizationHeaders?: Parameters<typeof sendSessionMessage>[0]['resolveAuthorizationHeaders'];
  admissionFence: Readonly<{ serviceId: string; groupId: string; epochId: string }>;
  inputAdmissionTimeoutMs: number;
  effects: SessionAgentTransitionSourceUntouched;
}>): Promise<SessionAgentTransitionResultV1> {
  // The Session already NAMES the target, which is this operation's own cutover
  // seen again — so the depth advances on that observation before any arm is
  // built here. A rejection from this branch would promise an untouched source
  // in front of an already-committed Session.
  const committed = params.effects.cutoverObservedCommitted();
  const divider = await readDividerEvidence({
    deps: params.deps,
    token: params.credentials.token,
    sessionId: params.request.sessionId,
    dividerLocalId: buildSessionAgentTransitionDividerLocalId(params.localId),
    crypto: readCryptoContext(params.transport),
    ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    expected: {
      fromAgentId: params.request.expectedCurrentAgentId,
      toAgentId: params.request.selection.agentId,
    },
  });

  const arm = projectDividerEvidenceArm(divider, committed);
  if (arm) return arm;

  return await completeCommittedTransition({
    deps: params.deps,
    credentials: params.credentials,
    request: params.request,
    localId: params.localId,
    machineAdmissionTransport: params.machineAdmissionTransport,
    inputAdmission: params.inputAdmission,
    callerInputAuthorization: params.callerInputAuthorization,
    serverIdentityId: params.serverIdentityId,
    externalAction: params.externalAction,
    ...(params.executionAuthority ? { executionAuthority: params.executionAuthority } : {}),
    ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    admissionFence: params.admissionFence,
    inputAdmissionTimeoutMs: params.inputAdmissionTimeoutMs,
    committed,
  });
}

export async function runSessionAgentTransition(
  params: SessionAgentTransitionParams,
): Promise<SessionAgentTransitionResultV1> {
  const deps = resolveDeps(params.deps);
  const { credentials } = params;
  let request = params.request;
  const externalAction = params.externalAction;
  const root = externalAction?.context.externalActionExecutionAuthorization;
  const effectTarget = externalAction?.context.externalActionTarget;
  const resolveAuthorizationHeaders: Parameters<typeof sendSessionMessage>[0]['resolveAuthorizationHeaders'] = root && effectTarget && externalAction
    ? request => createExternalActionAuthorizedRequestHeaders({ authorization: root, effectActionId: externalAction.effectActionId,
      target: effectTarget, installationId: externalAction.installationId, privateKey: externalAction.privateKey, ...request })
    : undefined;
  const recoverySignal = params.runtimeRecovery ? params.signal : undefined;
  const resolveTransport = (signal?: AbortSignal) => deps.resolveSessionTransportContext({
    reason: 'session-control', credentials, idOrPrefix: request.sessionId,
    ...(signal ? { signal } : {}),
    ...(resolveAuthorizationHeaders ? { resolveAuthorizationHeaders } : {}),
  });
  const localId = request.input?.localId ?? params.actionRequestId;
  // The Action executor owns request identity. A raw invocation without input
  // or that admitted identity cannot correlate a cutover and must stay effect-free.
  if (!localId) return rejectUndispatchedSessionAgentTransition('unsupported_operation');
  const sessionId = request.sessionId;
  // Both windows are operator-tunable through the canonical session-timeout
  // owner. The idle wait is part of the stop sequence — it exists only to make
  // the stop safe — so it rides the session-control stop budget, matching the
  // predecessor tree; canonical message admission is a different boundary with
  // its own budget. A hard-coded window here ignored a raised
  // HAPPIER_SESSION_STOP_TIMEOUT_MS on exactly the slow machines it is set for.
  const inputAdmissionTimeoutMs = params.inputAdmissionTimeoutMs
    ?? resolveSessionMessageAdmissionTimeoutMs();

  // One effect ledger per invocation. The handle in scope is the proof of how
  // far the transition got, and it is the ONLY source of result arms.
  const effects = beginSessionAgentTransitionEffects({ localId });
  const sourceRecoveryPin = params.runtimeRecovery?.sourcePool?.pin;
  const constraints = [params.callerInputConstraints, params.credentialInputConstraints,
    sourceRecoveryPin?.callerInputConstraints, sourceRecoveryPin?.credentialInputConstraints]
    .filter((value): value is CallerInputConstraintsV1 => value !== undefined);

  // Trusted input preserves the authored metadata at admission. Validate an
  // explicit permission through the canonical intent owner before stopping
  // the source; absent permission keeps the existing trusted-input semantics.
  if (request.input && Object.prototype.hasOwnProperty.call(request.input.meta, 'permissionMode')) {
    const permissionMode = request.input.meta.permissionMode;
    if (typeof permissionMode !== 'string' || !parsePermissionIntentAlias(permissionMode)) {
      return effects.rejected('unsupported_operation');
    }
    const ceiling = params.inputAdmission?.request?.permission.requestedPermissionCeiling;
    if (ceiling !== undefined && !assertNonEscalatingPermissionMode({ requestedMode: permissionMode, callerMode: ceiling }).ok) {
      return effects.rejected('forbidden');
    }
    const mode = parseSessionPermissionModeAlias(permissionMode);
    if (!mode || constraints.some(value => !isPermissionModeGrantedV1(value, mode))) return effects.rejected('forbidden');
  }

  // The server-owned feature decision is the admission boundary for this
  // optional operation. Its resolver owns snapshot parsing, dependencies,
  // timeout, and fail-closed semantics; this coordinator only declines before
  // it can touch the source runtime.
  const featureDecision = await deps.resolveCliFeatureDecisionForServer({
    featureId: 'sessions.agentSwitching',
    serverUrl: deps.resolveServerHttpBaseUrl(),
  }).catch(() => null);
  if (featureDecision?.decision.state !== 'enabled') {
    return effects.rejected('unsupported_operation');
  }

  const admissionFence = {
    serviceId: SESSION_AGENT_TRANSITION_ADMISSION_SERVICE_ID,
    groupId: sessionId,
    epochId: buildProviderInputGenerationEpochId({
      runtimeIdentityKey: `${SESSION_AGENT_TRANSITION_ADMISSION_SERVICE_ID}:${localId}`,
      targetRevision: 1,
      serviceId: SESSION_AGENT_TRANSITION_ADMISSION_SERVICE_ID,
      groupId: sessionId,
    }),
  } as const;

  /* --------------------------------------------------------------------- *
   * 7.1 Preflight. Nothing below this block may touch the source runtime.
   * --------------------------------------------------------------------- */

  const transport = await resolveTransport(recoverySignal).catch(() => null);
  recoverySignal?.throwIfAborted();
  if (!transport) return effects.rejected('unsupported_operation');
  if (!transport.ok) return effects.rejected(mapTransportResolutionFailure(transport.code));
  if (transport.sessionId !== sessionId) return effects.rejected('unsupported_operation');

  const archivedAt = (transport.rawSession as { archivedAt?: unknown }).archivedAt;
  if (archivedAt !== null && archivedAt !== undefined) return effects.rejected('unsupported_operation');

  const sourceMetadata = deps.decryptOwnerMetadataView({
    credentials,
    rawSession: transport.rawSession,
    accountEncryptionMode: transport.accountEncryptionCurrentness.mode,
  });
  if (!sourceMetadata) return effects.rejected('forbidden');

  const targetLegIndex = request.selection.multiProviderPoolLegIndex;
  const sourcePool = params.runtimeRecovery?.sourcePool;
  const manual = targetLegIndex !== undefined && !sourcePool
    ? readManualMultiProviderPoolTransitionSelection(sourceMetadata) : null;
  const pin = sourcePool?.pin ?? manual?.pin;
  if (targetLegIndex !== undefined && (!pin || (sourcePool && !isDeepStrictEqual(sourceMetadata.multiProviderPoolPinV1, sourcePool.sourceMetadataPin)))) {
    return effects.rejected('stale_selection');
  }
  if (sourcePool) {
    if (readSessionExplicitStopV1FromMetadata(sourceMetadata)) return effects.rejected('stale_selection');
    const sourceGroup = sourcePool.pin.pool.legs[sourcePool.pin.activeLegIndex]?.group;
    const sourceServiceId = sourceGroup && buildQualifiedPluginContributionKey(sourceGroup.service);
    const matchesSource = sourceGroup && sourceServiceId && (sourcePool.pinnedTeamSelection
      ? isDeepStrictEqual(readPinnedTeamPoolRecoverySelection(sourceMetadata, sourceServiceId), sourcePool.pinnedTeamSelection)
      : parseConnectedServiceBindingSelections(sourceMetadata.connectedServices).some(binding =>
        binding.kind === 'group' && binding.serviceId === sourceServiceId && binding.groupId === sourceGroup.groupId));
    if (!matchesSource) {
      return effects.rejected('stale_selection');
    }
  }
  if (pin && pin.activeLegIndex === targetLegIndex) return effects.rejected('same_target');
  const candidate = pin && targetLegIndex !== undefined
    ? (sourcePool?.selectTarget ?? manual?.selectTarget)?.(targetLegIndex, deps.nowMs())
    : null;
  if (targetLegIndex !== undefined && !candidate) {
    return effects.rejected('target_unavailable', { kind: 'launch_error', code: 'multi_provider_pool_mapping_missing',
      message: 'Add a model mapping or fallback for this leg in the provider pool settings.' });
  }
  if (candidate) request = { ...request, selection: candidate.selection };
  const currentSourcePermission = pin ? resolvePermissionIntentFromSessionMetadata(sourceMetadata)?.intent ?? 'default' : null;
  const sourcePermission = sourcePool?.permission.mode ?? currentSourcePermission;
  if (sourcePermission !== currentSourcePermission) return effects.rejected('stale_selection');
  // Replay can use the requester's admitted settings snapshot for native return.
  // Without that snapshot, the ordinary replay works from the Session alone.
  const readTransitionAccountSettings = pin
    ? () => params.operationContext?.readSnapshot()?.settings ?? null
    : deps.readAccountSettings;

  // Direct/external transcript Sessions are excluded: the target cannot consume
  // their storage canonically (section 2.3). Read through the discriminated
  // authority owner, and require `persisted` POSITIVELY: this is the last gate
  // before the source runtime is quiesced and stopped, and a link that exists
  // but cannot be trusted must not read as "hosted here".
  const sourceTranscriptAuthority = resolveLinkedExternalSessionAuthorityV1(sourceMetadata);
  if (
    !sourceTranscriptAuthority.ok
    || sourceTranscriptAuthority.transcriptStorage !== 'persisted'
  ) {
    return effects.rejected('unsupported_operation');
  }

  // Deliberately NOT gated on the Session's recorded machine. Every failure such
  // a gate claimed to prevent is already detected by the component that actually
  // knows: the stop owner finds no local process for a Session that is not here
  // and reports it, the DEVICE-LOCAL native-return record is simply absent and
  // already degrades to a full replay, the cutover is server-side and
  // machine-agnostic, and activating the target on this host succeeds or fails
  // loudly. A machine-id comparison is only a PROXY for continuability, and it
  // was wrong in both directions — refusing a Session a user had legitimately
  // moved here while still admitting one whose vendor conversation was gone.

  // One owner, shared with the inspection, so a target can never be reported
  // switchable there and then refused here — least of all at activation, after
  // the source is already stopped. It answers Sessions capability as well as
  // catalog identity and representability.
  const target = await resolveSessionContinuationTargetAgent({
    readAgentCatalogSnapshot: deps.readAgentCatalogSnapshot,
    agentId: request.selection.agentId,
    ...(params.operationContext ? { operationContext: params.operationContext } : {}),
  });
  const catalog = deps.readAgentCatalogSnapshot().agentDefinitionsById;
  const resolveCurrentAgentId = (metadata: Record<string, unknown>) => {
    const recorded = resolveSessionContinuationCurrentAgentId(metadata);
    return recorded === null ? null : resolveAgentRoutingId(recorded, catalog.values()) ?? recorded;
  };
  const currentAgentId = resolveCurrentAgentId(sourceMetadata);
  // The committed current view remains identity evidence after its runtime is
  // unloaded. Resolve an exact qualified address against that view too, so a
  // retry can reconcile its existing divider without requiring launchability.
  const currentAgent = currentAgentId === null ? [] : [{
    id: currentAgentId,
    identity: isBundledAgentId(currentAgentId)
      ? BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[currentAgentId]
      : parseQualifiedPluginContributionKey(currentAgentId),
  }];
  request = {
    ...request,
    expectedCurrentAgentId: resolveAgentRoutingId(request.expectedCurrentAgentId, currentAgent)
      ?? resolveAgentRoutingId(request.expectedCurrentAgentId, catalog.values())
      ?? request.expectedCurrentAgentId,
    selection: {
      ...request.selection,
      agentId: resolveAgentRoutingId(request.selection.agentId, currentAgent)
        ?? target?.agentId ?? request.selection.agentId,
    },
  };

  // Whether the Session already IS the requested target is a fact about the
  // committed current view, so it is decided against the identity-addressed selection,
  // not against what this daemon can currently launch. Gating it on catalog
  // resolution would send a retry whose target Agent has since been unloaded
  // back through `stale_selection` — promising an untouched source although the
  // cutover already committed. The reconcile below never needs the resolved
  // target: it matches the divider against the requested selection.
  if (!candidate && currentAgentId !== null && currentAgentId === request.selection.agentId) {
    // Already the target. Only a request that also EXPECTED the target is a
    // genuine no-op; otherwise this repeats an operation whose cutover already
    // committed, and section 7.5 owns the answer.
    if (request.expectedCurrentAgentId === currentAgentId) return effects.rejected('same_target');
    return await reconcileAlreadyTargetedSession({
      deps,
      credentials,
      request,
      localId,
      transport,
      machineAdmissionTransport: params.machineAdmissionTransport,
      inputAdmission: params.inputAdmission,
      callerInputAuthorization: params.callerInputAuthorization,
      serverIdentityId: params.serverIdentityId,
      externalAction: params.externalAction,
      ...(params.executionAuthority ? { executionAuthority: params.executionAuthority } : {}),
      ...(resolveAuthorizationHeaders ? { resolveAuthorizationHeaders } : {}),
      admissionFence,
      inputAdmissionTimeoutMs,
      effects,
    });
  }

  // A stale client view invalidates the request whatever the target turns out to
  // be, and it is the more actionable answer, so it is decided before catalog
  // resolution can shadow it with `target_unavailable`.
  if (currentAgentId === null || currentAgentId !== request.expectedCurrentAgentId) {
    return effects.rejected('stale_selection');
  }
  if (!target) return effects.rejected('target_unavailable');
  if (sourcePermission !== null) {
    const targetPermission = normalizePermissionModeForAgent({ agentId: target.agentId, mode: sourcePermission });
    const callerCeiling = sourcePool?.permission.requestedPermissionCeiling
      ?? params.inputAdmission?.request?.permission.requestedPermissionCeiling ?? sourcePermission;
    if (targetPermission !== sourcePermission
      || !assertNonEscalatingPermissionMode({ requestedMode: targetPermission, callerMode: sourcePermission }).ok
      || !assertNonEscalatingPermissionMode({ requestedMode: targetPermission, callerMode: callerCeiling }).ok
      || constraints.some(value => !isPermissionModeGrantedV1(value, targetPermission))) {
      return effects.rejected('forbidden', { kind: 'launch_error', code: 'permission_mode_not_granted',
        message: 'The target permission mode is outside the admitted permission grant.' });
    }
  }
  if (candidate && !params.connectedServiceAdmission) return effects.rejected('target_unavailable', {
    kind: 'launch_error', code: 'requester_session_not_current', message: 'The Session requester must reconnect to switch provider pool accounts.',
  });
  params.signal?.throwIfAborted();
  if (params.operationContext) {
    await prepareContinuationProviderCatalog({
      selections: [request.selection],
      operationContext: params.operationContext,
      ...(params.signal ? { signal: params.signal } : {}),
    });
  }
  const providerPreflight = await deps.resolveCurrentProviderSpawnDefinitiveRejection({
    agentTargetKey: target.backendTargetKey,
    agentId: target.agentId,
    selection: request.selection,
    ...(params.operationContext ? { operationContext: params.operationContext } : {}),
  });
  params.signal?.throwIfAborted();
  if (!providerPreflight.ok) return effects.rejected('target_unavailable');
  const modelSelectionRef = providerPreflight.ref;
  if (constraints.some(value => !isModelRefGrantedV1(value, modelSelectionRef ?? 'automatic'))) {
    return effects.rejected('forbidden', candidate ? { kind: 'launch_error', code: 'model_not_granted',
      message: 'The target model is outside the admitted model grant.' } : undefined);
  }
  const sourceAgentId = currentAgentId;
  const targetConnectedServices = await resolveTargetConnectedServiceBinding({
    credentials,
    ...(params.operationContext ? { operationContext: params.operationContext } : {}),
    targetAgentId: target.agentId,
    explicitBindings: request.selection.connectedServices,
    ...(params.signal ? { signal: params.signal } : {}),
    deps,
  });
  if (!targetConnectedServices.ok) {
    const { cause } = targetConnectedServices;
    if (cause instanceof CliAccountModeDowngradeUnverifiedError) {
      return effects.rejected('target_unavailable', projectAccountModeRefusalLaunchError(cause));
    }
    const detail = candidate || cause.details.source === 'team_credential' ? {
      kind: 'launch_error' as const,
      code: cause.code,
      message: readSessionStartupFailurePreview(cause.code, null, cause.failureCause) ?? 'The target Connected Account is unavailable.',
      failureCause: cause.failureCause,
    } : undefined;
    return effects.rejected('target_unavailable', detail);
  }
  let targetTeamCredentialBindings = modelSelectionRef && 'source' in modelSelectionRef
    ? mergeSessionTeamCredentialBindingIntents({
      explicit: [sessionModelSelectionV2TeamBindingIntent({ v: 2, ref: modelSelectionRef, updatedAt: 0 })],
      admitted: targetConnectedServices.teamCredentialBindings ?? null })
    : targetConnectedServices.teamCredentialBindings;

  let targetBinding = targetConnectedServices.connectedServices;
  let admittedAuth: Awaited<ReturnType<typeof admitConnectedServiceAuthForSpawn>> = null;
  if (targetBinding && request.selection.connectedServices) {
    const { admitConnectedServiceAuthForSpawn, ConnectedServiceSpawnNoEligibleMemberError } = await import('@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn');
    try {
      const originalBinding = targetBinding;
      const admission = await prepareTransitionConnectedServiceAdmission({
        agentId: target.agentId, connectedServices: originalBinding.connectedServices,
        teamCredentialBindings: targetTeamCredentialBindings, credentials, sessionId, signal: params.signal,
        createTeamCredentialResourceCatalogResolver: deps.createTeamCredentialResourceCatalogResolver,
        validateTeamBindings: deps.validateSessionAgentTransitionTeamBindings, externalAction: params.externalAction,
      });
      const ports = params.connectedServiceAdmission
        ?? { api: await (await import('@/api/api')).ApiClient.create(credentials) };
      admittedAuth = await admitConnectedServiceAuthForSpawn({
        ...ports,
        agentId: target.agentId,
        credentials,
        sessionId,
        signal: params.signal,
        modelId: modelSelectionRef?.modelId,
        materializationKey: originalBinding.materializationIdentity.id,
        connectedServicesBindingsRaw: originalBinding.connectedServices,
        resolveQualifiedPurposeBindingSnapshot: admission.resolveQualifiedPurposeBindingSnapshot,
        ...(candidate ? { admitTeamGroupMember: async input => {
          const admitted = await admission.admitTeamGroupMember(input);
          targetTeamCredentialBindings = admitted.teamCredentialBindings;
          targetBinding = { ...originalBinding, connectedServices: admitted.connectedServices };
          return admitted;
        } } : {}),
      });
    } catch (error) {
      params.signal?.throwIfAborted();
      if (sourcePool && error instanceof ConnectedServiceSpawnNoEligibleMemberError) throw error;
      if (error instanceof ConnectedServicesDefaultUnavailableError) {
        return effects.rejected('target_unavailable', {
          kind: 'launch_error', code: error.code, failureCause: error.failureCause,
          message: readSessionStartupFailurePreview(error.code, null, error.failureCause) ?? 'The target Connected Account is unavailable.',
        });
      }
      const teamRefusal = candidate ? parseActionExecuteFailure(error) : null;
      if (teamRefusal) {
        if (sourcePool) throw error;
        return effects.rejected('target_unavailable', {
          kind: 'launch_error', code: teamRefusal.errorCode, message: teamRefusal.error,
        });
      }
      const { buildConnectedServiceCredentialSpawnErrorResult } =
        await import('@/daemon/connectedServices/diagnostics/buildConnectedServiceDiagnosticSpawnErrorResult');
      const spawnFailure = buildConnectedServiceCredentialSpawnErrorResult({ agentId: target.agentId, error });
      const failure = spawnFailure && projectSessionSpawnFailure({ ...spawnFailure, agentId: target.agentId, requestId: localId });
      if (failure && 'launchError' in failure) return effects.rejected('target_unavailable', failure.launchError);
      const cause = candidate ? readSessionRuntimeFailureCause(error, 'client_start') : null;
      return effects.rejected('target_unavailable', cause?.code ? {
        kind: 'launch_error', code: cause.code, failureCause: cause,
        message: readSessionStartupFailurePreview(cause.code, null, cause) ?? 'The target Connected Account is unavailable.',
      } : undefined);
    }
  }
  if (candidate && !admittedAuth) return effects.rejected('target_unavailable');
  if (params.runtimeRecovery) params.signal?.throwIfAborted();

  // A scoped caller must be able to acquire the replay lineage before any
  // source effect. Use the replay reader itself, including its native-return
  // boundary, rather than borrowing the child's grant for a fork ancestor.
  if (params.callerInputAuthorization && 'grant' in params.callerInputAuthorization.binding) {
    const nativeReturn = target.configuredBackend ? null : await resolveAgentNativeReturnIdentity({
      store: deps.localAgentNativeResumeRecordStore, sessionId, targetAgentId: target.agentId,
      sourceMetadata, targetBindings: targetBinding?.connectedServices,
      admittedCredentials: admittedAuth?.credentialBindings,
      accountSettings: readTransitionAccountSettings(),
    });
    const lineage = await fetchForkTranscriptSegments({ credentials, startingSessionId: sessionId,
      accountEncryptionMode: transport.accountEncryptionCurrentness.mode,
      startingRawSession: transport.rawSession, startingMetadata: sourceMetadata,
      afterSeqExclusive: nativeReturn?.departureSeqInclusive ?? null, maxDepth: DEFAULT_REPLAY_FORK_CHAIN_MAX_DEPTH,
      ...(resolveAuthorizationHeaders ? { resolveAuthorizationHeaders } : {}),
    });
    if (isAuthenticationError(lineage.acquisitionError)) return effects.rejected('forbidden');
  }

  const idle = await deps.waitForSessionIdle({
    credentials,
    idOrPrefix: sessionId,
    timeoutMs: params.strictIdleTimeoutMs ?? resolveSessionControlStopTimeoutMs(),
    ...(recoverySignal ? { signal: recoverySignal } : {}),
    ...(resolveAuthorizationHeaders ? { resolveAuthorizationHeaders } : {}),
  }).catch((error: unknown) => {
    const failure = parseActionExecuteFailure(error);
    if (!failure) throw error;
    throw createActionExecuteFailureError({ ...failure, effectAttempted: false });
  });
  recoverySignal?.throwIfAborted();
  // The wait ran out while the Session still worked. Every other refusal keeps its own cause.
  if (!idle.ok && idle.code === 'timeout') return effects.rejected('source_not_idle');
  if (!idle.ok) {
    throw createActionExecuteFailureError({
      ok: false,
      errorCode: idle.code,
      error: idle.code,
      effectAttempted: false,
      ...(idle.candidates ? { details: { candidates: idle.candidates } } : {}),
    });
  }

  /* --------------------------------------------------------------------- *
   * 7.2 Quiesce and stop.
   * --------------------------------------------------------------------- */

  // A stopped Session has no runner to fence. The stop owner still confirms its state.
  const sourceFence = transport.rawSession.active === false ? null : admissionFence;
  let sourceEffects: typeof effects | ReturnType<typeof effects.withInputFence> = effects;
  if (sourceFence) {
    // The depth advances BEFORE the fence is requested, not after its answer is
    // inspected. A request that throws or times out proves only that no ANSWER
    // arrived — the session RPC may have delivered and applied it — so from here
    // on every pre-stop exit reopens this exact epoch, and the stage owns that
    // reopen so no exit site can forget it.
    const fenced = effects.withInputFence(async () => {
      await deps.callSessionProviderInputAdmission({
        credentials,
        sessionId,
        action: 'clear',
        serviceId: sourceFence.serviceId,
        groupId: sourceFence.groupId,
        epochId: sourceFence.epochId,
        ...(externalAction ? { externalAction } : {}),
        ...(resolveAuthorizationHeaders ? { resolveAuthorizationHeaders } : {}),
      }).catch(() => undefined);
    });

    const enforced = await deps.callSessionProviderInputAdmission({
      credentials,
      sessionId,
      action: 'enforce',
      reason: 'generation_pending',
      serviceId: sourceFence.serviceId,
      groupId: sourceFence.groupId,
      epochId: sourceFence.epochId,
      ...(externalAction ? { externalAction } : {}),
      ...(resolveAuthorizationHeaders ? { resolveAuthorizationHeaders } : {}),
    }).catch(() => null);
    // `enforce` returns only once in-flight provider dispatches and pending
    // materialization turns have quiesced. Anything else is a missing ANSWER, not
    // proof of a missing fence: the call reaches the session runtime over a
    // session RPC, and `requestSessionProviderInputAdmission` throws for every
    // non-`enforced` outcome — including a transport failure raised after the
    // request was delivered and applied. Returning `rejected` on that evidence
    // would promise `sourceEffect: 'none'`, which the UI turns into Keep editing,
    // while the source may be silently refusing local provider input. So this
    // exit reopens the exact epoch first, exactly like every other post-fence
    // pre-stop exit; `not_matched` against a source that was never fenced is the
    // expected no-op.
    if (enforced?.status !== 'enforced') {
      return await fenced.rejected('source_not_idle');
    }
    sourceEffects = fenced;
  }

  // Recheck currentness immediately before stop: the drain above may have taken
  // arbitrary time, and a concurrent transition or metadata write invalidates
  // the expected source.
  const preStop = await resolveTransport(recoverySignal).catch(() => null);
  if (!preStop?.ok || recoverySignal?.aborted) {
    const result = await sourceEffects.rejected('stale_selection');
    recoverySignal?.throwIfAborted();
    return result;
  }
  const preStopMetadata = deps.decryptOwnerMetadataView({
    credentials,
    rawSession: preStop.rawSession,
    accountEncryptionMode: preStop.accountEncryptionCurrentness.mode,
  });
  const matchesPoolSource = (metadata: Record<string, unknown>) => !pin || (
    isDeepStrictEqual(metadata.multiProviderPoolPinV1, sourceMetadata.multiProviderPoolPinV1)
    && isDeepStrictEqual(metadata.connectedServices, sourceMetadata.connectedServices)
    && (resolvePermissionIntentFromSessionMetadata(metadata)?.intent ?? 'default') === sourcePermission
    && (!sourcePool || !readSessionExplicitStopV1FromMetadata(metadata))
  );
  if (
    !preStopMetadata
    || resolveCurrentAgentId(preStopMetadata) !== sourceAgentId
    || !matchesPoolSource(preStopMetadata)
    || ((preStop.rawSession as { archivedAt?: unknown }).archivedAt ?? null) !== null
  ) {
    return await sourceEffects.rejected('stale_selection');
  }
  if (!sourceFence && preStop.rawSession.active !== false) {
    return effects.rejected('source_not_idle');
  }
  // 7.2 step 4. The departing Agent's matched native pair is only both current
  // and committed at this instant, so this is where a later return to it becomes
  // possible. It never gates the transition and never takes an exit, so the
  // fence contract above is untouched: the record decides only whether a FUTURE
  // return is native.
  if (sourceAgentId && readLegacyConfiguredAcpBackendId(sourceAgentId) === null) {
    await captureDepartingAgentNativeResumeRecord({
      store: deps.localAgentNativeResumeRecordStore,
      sessionId,
      sourceAgentId,
      sourceMetadata: preStopMetadata,
      // No Account settings: the capture records a STRUCTURALLY valid identity,
      // and whether this machine may resume it is decided on the way back
      // (`resolveAgentNativeReturnIdentity`). Deciding it here deleted the
      // record of an Agent the user had temporarily disabled.
      // The head as it stands HERE, before the stop — the boundary the departing
      // Agent's own conversation covers (`AM-26`). Deliberately not the
      // post-stop head the divider records: a row that lands between this
      // instant and the confirmed stop may never have reached the departing
      // Agent, and over-estimating the boundary skips it PERMANENTLY, while
      // under-estimating costs one re-replayed turn.
      departureSeqInclusive: readTranscriptHeadSeq(preStop.rawSession),
    });
  }

  if (params.runtimeRecovery && params.signal?.aborted) {
    await sourceEffects.rejected('stale_selection');
    params.signal.throwIfAborted();
  }
  const stop = await deps.requestSessionStop({ credentials, idOrPrefix: sessionId,
    stopIntent: 'lifecycle_control',
    ...(params.runtimeRecovery?.localOwningMachineStop ? { localOwningMachineStop: params.runtimeRecovery.localOwningMachineStop } : {}),
    ...(params.runtimeRecovery && params.signal ? { signal: params.signal } : {}),
    ...(externalAction ? { externalAction } : {}), ...(resolveAuthorizationHeaders ? { resolveAuthorizationHeaders } : {}) })
    .catch(() => null);
  if (stop === null) {
    // The stop call itself failed in a way that proves nothing. The source may
    // already be gone, so `sourceEffect: 'none'` would be a lie.
    return await sourceEffects.outcomeUnknown();
  }
  if (stop.ok === false) {
    // The stop owner's `ok: false` arm is returned only by its identity
    // resolver, before it can address a runner. That leaves the source both
    // untouched. The rejected arm clears the fence if quiescence requested one.
    return await sourceEffects.rejected('source_stop_failed');
  }
  if (!isSessionStopConfirmed(stop)) {
    // physical_stop_unconfirmed / stopped_projection_unconfirmed /
    // stopped_cleanup_incomplete all leave the source possibly gone.
    //
    // `already_stopped` does not, and is why this asks the stop owner's own
    // predicate instead of reading `stop.stopped`: the owner found no runtime to
    // signal and read the canonical Session row back inactive, which is a
    // confirmed stop. Liveness stays one fact owned by one component.
    return await sourceEffects.outcomeUnknown();
  }

  /* --------------------------------------------------------------------- *
   * 7.3 Context and cutover. The stop is confirmed, so the effect stage
   * advances: `rejected` no longer exists on the handle in scope.
   * --------------------------------------------------------------------- */

  const stopped = sourceEffects.stopConfirmed();

  const stoppedSession = await resolveTransport()
    .catch(() => null);
  // Section 6.1 partitions this depth by CAUSE, not by convenience: a bounded
  // source read/decryption failure is `context_unavailable`; `cutover_conflict`
  // is reserved for current-view active/archive/version loss, which this read
  // never observed. Both ride `source_stopped`, so the arm guarantee is
  // unaffected — only the reported reason was wrong.
  if (!stoppedSession?.ok) return stopped.sourceStopped('context_unavailable');

  const stoppedMetadata = deps.decryptOwnerMetadataView({
    credentials,
    rawSession: stoppedSession.rawSession,
    accountEncryptionMode: stoppedSession.accountEncryptionCurrentness.mode,
  });
  if (!stoppedMetadata) return stopped.sourceStopped('context_unavailable');
  if (resolveCurrentAgentId(stoppedMetadata) !== sourceAgentId || !matchesPoolSource(stoppedMetadata)) {
    return stopped.sourceStopped('cutover_conflict');
  }
  if (((stoppedSession.rawSession as { archivedAt?: unknown }).archivedAt ?? null) !== null) {
    return stopped.sourceStopped('cutover_conflict');
  }

  const restoreDefiniteSource = async () => {
    if (!params.runtimeRecovery?.resumeAfterTransition || !sourceFence) return;
    const source = await resolveTransport().catch(() => null);
    if (!source?.ok || source.rawSession.active !== false) return;
    const metadata = deps.decryptOwnerMetadataView({ credentials, rawSession: source.rawSession,
      accountEncryptionMode: source.accountEncryptionCurrentness.mode });
    if (!metadata || resolveCurrentAgentId(metadata) !== sourceAgentId || !matchesPoolSource(metadata)) return;
    const restored = await deps.requestInactiveSessionResume({
      credentials, sessionId, requestId: localId, rawSession: source.rawSession, sessionEncryptionMode: source.mode, metadata,
      ...(params.runtimeRecovery.spawnSession ? { spawnSession: params.runtimeRecovery.spawnSession } : {}),
    }).catch(() => null);
    if (!restored?.ok) logger.debug('[SessionAgentTransition] Could not restore the source after cutover refusal');
  };

  // 7.3 step 1: native eligibility FIRST, before any context decision. Section
  // 10.1 risk spot 3 is exactly the inversion — choosing a narrower context
  // bound and only then discovering that native return is unavailable omits
  // history the fresh target needs, and nothing in the result would say so.
  const returnPlan = target.configuredBackend ? null : await resolveAgentNativeReturnPlan({
    store: deps.localAgentNativeResumeRecordStore,
    sessionId,
    targetAgentId: target.agentId,
    sourceMetadata: stoppedMetadata,
    targetBindings: targetBinding?.connectedServices,
    admittedCredentials: admittedAuth?.credentialBindings,
    accountSettings: readTransitionAccountSettings(),
  });

  const nativeReturn = returnPlan?.record;
  const materializationIdentity = nativeReturn?.auth?.materializationIdentity ?? targetBinding?.materializationIdentity;
  const accountAdmission: TransitionConnectedServiceAdmission | undefined = admittedAuth && targetBinding && materializationIdentity
    ? { agentId: target.agentId, bindings: targetBinding.connectedServices, materializationId: materializationIdentity.id,
        auth: admittedAuth, retainAdmittedAccount: Boolean(nativeReturn || candidate) }
    : undefined;

  // Capture U once from the post-stop row. A no-dialog result means no prompt
  // text crossed the boundary; it does not erase the canonical transcript head
  // the bounded pass observed.
  const transcriptHeadSeq = readTranscriptHeadSeq(stoppedSession.rawSession);

  const brief = await Promise.resolve(deps.buildActivationBrief({
    credentials,
    sessionId,
    accountSettings: readTransitionAccountSettings(),
    ...(resolveAuthorizationHeaders ? { resolveAuthorizationHeaders } : {}),
    // Head U is captured AFTER the confirmed stop. Later rows remain canonical
    // history even when they were too late for the already-built brief.
    transcriptHeadSeqInclusive: transcriptHeadSeq,
    sourceMetadata: stoppedMetadata,
    // The same bytes in both roles here, and only here: the Session is stopped
    // on the source Agent, so its current view IS the departing Agent's. That
    // stops being true one statement later — the cutover projection below clears
    // the source Agent's own keys, and the next Agent republishes into them — so
    // this is the last instant its tracked work and native log can be read at
    // all. The read-only rebuild that runs afterwards passes `null` and omits
    // them rather than reading whatever now sits in the same keys.
    departingAgentCurrentView: stoppedMetadata,
    // Only on a native return, and only from the resolved record: the target is
    // resuming the conversation it left, so the replay carries the delta since
    // that departure instead of restating history the target already holds
    // (`AM-26`). A target with no usable record hands `null` here and gets the
    // FULL replay — a fresh target can never be starved to an away-delta,
    // because there is no bound to starve it with.
    returningAgentLastSeenSeq: nativeReturn?.departureSeqInclusive ?? null,
    // Section 9's retrieval pointer needs both ends of the switch: the target
    // decides which tool channel the seed may name, and the source names the
    // native log the seed may point at.
    targetAgentId: target.agentId,
    targetAgentCatalogEntry: target.catalogEntry,
    sourceAgentId,
  })).catch((): SessionAgentTransitionActivationBriefV1 => ({ status: 'unavailable' }));
  if (brief.status !== 'available') {
    await restoreDefiniteSource();
    return stopped.sourceStopped('context_unavailable');
  }
  const refuseCancelledCutover = async () => {
    await restoreDefiniteSource();
    throw createActionExecuteFailureError({ ok: false, errorCode: 'cancelled', error: 'cancelled',
      details: { partialResult: stopped.sourceStopped('context_unavailable') } });
  };

  const updatedAtMs = deps.nowMs();
  const projectTargetView = buildTargetCurrentViewProjection({
    targetAgentId: target.agentId,
    configuredBackend: target.configuredBackend
      ? buildAcpConfiguredBackendV1({ ...target.configuredBackend, updatedAt: updatedAtMs }) : null,
    selection: request.selection,
    modelSelectionRef,
    nativeResumeIdentity: nativeReturn?.identity ?? null,
    nativeResumeRuntimeDescriptor: projectAgentNativeReturnRuntimeDescriptor(nativeReturn ?? null),
    activationSeed: brief.seed,
    connectedServices: targetBinding,
    ...(materializationIdentity ? { materializationIdentity } : {}),
    ...(pin && targetLegIndex !== undefined && sourcePermission !== null
      ? { poolLeg: { pin: { ...pin, activeLegIndex: targetLegIndex }, permission: sourcePermission } } : {}),
    updatedAtMs,
  });

  const divider = buildSessionAgentTransitionDividerPayload({
    sessionId,
    ...readCryptoContext(stoppedSession),
    submittedLocalId: localId,
    fromAgentId: sourceAgentId,
    toAgentId: target.agentId,
    // The exact post-stop upper bound U that this pass observed. A no-dialog
    // brief leaves the seed absent, but its divider still records U rather than
    // rewriting a non-empty transcript head as zero.
    sourceCutoffSeqInclusive: brief.seed?.sourceCutoffSeqInclusive ?? transcriptHeadSeq,
    // The brief's OTHER bound, from the same resolved record that produced it.
    // A native return handed over only the away-delta, and the departure record
    // that bounded it is overwritten by the next departure — so unless the
    // boundary records it here, nothing can ever say what this Agent was
    // actually sent, and the read-only rebuild silently shows the full prefix
    // instead. `null` is the fresh target, which had no lower bound at all.
    returningAgentLastSeenSeqInclusive: nativeReturn?.departureSeqInclusive ?? null,
    ...(pin && candidate ? { poolSwitch: {
      v: 1,
      poolId: pin.pool.id,
      poolLabel: pin.pool.label,
      sourceLegIndex: pin.activeLegIndex,
      sourceServiceId: buildQualifiedPluginContributionKey(pin.pool.legs[pin.activeLegIndex]!.group.service),
      targetServiceId: candidate.serviceId,
      modelId: candidate.model.modelId,
      ...(candidate.model.effort ? { effort: candidate.model.effort } : {}),
      quotaExhaustedCount: sourcePool?.exhaustion.quotaExhaustedCount ?? 0,
      exclusionReasons: sourcePool?.exhaustion.exclusionReasons ?? [],
    } } : {}),
  });

  const commitCutover = async (
    source: TransportContext,
  ): Promise<Awaited<ReturnType<typeof applySessionAgentTransitionCutover>>> => {
    const sealed = await sealSessionAgentTransitionCurrentView({
      ...readCryptoContext(source),
      credentials,
      accountEncryptionCurrentness: source.accountEncryptionCurrentness,
      rawSession: source.rawSession,
      projectTargetView,
    });
    if (params.runtimeRecovery && params.signal?.aborted) return await refuseCancelledCutover();
    if (!sealed.ok) {
      // Sealing decrypts the source tuple; a failure here is a bounded source
      // read failure, not a currentness conflict.
      return { ok: false, effect: 'none', error: 'internal' };
    }
    return await deps.applySessionAgentTransitionCutover({
      token: credentials.token,
      sessionId,
      currentView: sealed.currentView,
      divider,
      ...(externalAction ? { externalAction } : {}),
      ...(targetTeamCredentialBindings
        ? { teamCredentialBindings: targetTeamCredentialBindings }
        : {}),
    });
  };

  let cutover = await commitCutover(stoppedSession);
  if (cutover.ok === false && cutover.effect === 'none' && cutover.error === 'version-mismatch') {
    // Exactly one refetch-and-rebuild. A second loss is a conflict, not a loop.
    const refreshed = await resolveTransport()
      .catch(() => null);
    const refreshedMetadata = refreshed?.ok
      ? deps.decryptOwnerMetadataView({
          credentials,
          rawSession: refreshed.rawSession,
          accountEncryptionMode: refreshed.accountEncryptionCurrentness.mode,
        })
      : null;
    if (
      !refreshed?.ok
      || !refreshedMetadata
      || resolveCurrentAgentId(refreshedMetadata) !== sourceAgentId
      || !matchesPoolSource(refreshedMetadata)
      || ((refreshed.rawSession as { archivedAt?: unknown }).archivedAt ?? null) !== null
    ) {
      if (params.runtimeRecovery && params.signal?.aborted) return await refuseCancelledCutover();
      return stopped.sourceStopped('cutover_conflict');
    }
    cutover = await commitCutover(refreshed);
  }

  if (cutover.ok === false) {
    if (cutover.effect === 'none') {
      const partialResult = cutover.error === 'internal'
        ? stopped.sourceStopped('context_unavailable')
        : stopped.sourceStopped('cutover_conflict');
      await restoreDefiniteSource();
      if (cutover.error === 'session_team_credential_binding_rejected') {
        throw createActionExecuteFailureError({
          ok: false,
          errorCode: cutover.error,
          error: cutover.error,
          details: { reason: cutover.reason, partialResult },
        });
      }
      if (cutover.failure) {
        throw createActionExecuteFailureError({ ...cutover.failure.failure,
          details: { refusal: cutover.failure.failure.details, partialResult } });
      }
      return partialResult;
    }
    if (cutover.effect === 'current_view_committed') {
      return stopped.cutoverCommitted().committed('divider_unavailable');
    }
    return stopped.outcomeUnknown();
  }

  /* --------------------------------------------------------------------- *
   * 7.4 Target activation and exact input admission.
   * --------------------------------------------------------------------- */

  return await completeCommittedTransition({
    deps,
    credentials,
    request,
    localId,
    machineAdmissionTransport: params.machineAdmissionTransport,
    inputAdmission: params.inputAdmission,
    callerInputAuthorization: params.callerInputAuthorization,
    serverIdentityId: params.serverIdentityId,
    externalAction: params.externalAction,
    ...(params.executionAuthority ? { executionAuthority: params.executionAuthority } : {}),
    ...(resolveAuthorizationHeaders ? { resolveAuthorizationHeaders } : {}),
    admissionFence: sourceFence,
    inputAdmissionTimeoutMs,
    runtimeRecovery: params.runtimeRecovery,
    signal: params.signal,
    activatePinnedLeg: Boolean(candidate),
    committed: stopped.cutoverCommitted(),
    ...(returnPlan?.noNativeReturnRecord || accountAdmission
      ? { firstLaunch: { agentId: target.agentId, seed: brief.seed, resolveCurrentAgentId,
          recoveryEligible: returnPlan?.noNativeReturnRecord ?? false, accountAdmission } }
      : {}),
  });
}
