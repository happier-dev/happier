import type { DaemonProviderModelProjectionRowV1 } from '@happier-dev/protocol/rpc/providers';
import type { AgentRuntimeFactoryContext, PluginInvocationContext } from '../invocation.js';
import type { AgentNativeLaunchQualifier } from '../exec.js';
import type {
  StructuredImageInputV1,
  SessionAuthService,
  SessionPermissionsService,
  SessionPermissionDecisionResult,
  SubagentSummary,
  WorkStateService,
} from '../services/sessions.js';
import type {
  AgentModelDescriptor,
  TerminalControlPort,
  TerminalHostHandle,
  TerminalHostKind,
  TerminalHostLivenessV1,
  TerminalHostPreference,
  TerminalInputInjectionResult,
  TerminalInputState,
  TerminalPromptInput,
} from '@happier-dev/agents';
import type { AgentRuntimeProtocolComposers } from './acp.js';
import type { Disposable } from '../lifecycle.js';
import type { JsonValue } from '../identity.js';
import type { AgentPermissionIntent, AgentSessionMcpLaunchConfig } from './session.js';
import type { SessionRuntimeWorkStatusV1 } from '@happier-dev/protocol/sessions/awareness/projectionV1';
import type {
  AgentModelOptionOverrideRule,
  AgentSessionAuthRefreshClassificationV1,
  AgentSessionAuthRefreshErrorV1,
  AgentSessionAuthRefreshPayloadV1,
  AgentSessionAuthRefreshRecoveryV1,
  AgentSessionAuthRefreshSelectionV1,
  TranscriptRawAgentEventV1,
} from '@happier-dev/protocol';
import type {
  AgentAccountUsageRecordKey,
  AgentAccountUsageSnapshot,
} from './accountUsage.js';

export type { AgentRuntimeFactoryContext } from '../invocation.js';
export type {
  SessionRuntimeAuthRefreshResultV1 as AgentSessionAuthRefreshResult,
  TerminalControlPort,
  TerminalHostHandle,
  TerminalHostKind,
  TerminalHostLivenessV1 as TerminalHostLiveness,
  TerminalHostPreference,
  TerminalInputInjectionResult,
  TerminalInputState,
  TerminalPromptInput,
} from '@happier-dev/agents';

type PluginInteractions = PluginInvocationContext['services']['interactions'];
type AgentRuntimeRequestApproval = (
  ...args: Parameters<PluginInteractions['requestApproval']>
) => Promise<
  Awaited<ReturnType<PluginInteractions['requestApproval']>>
  & Pick<SessionPermissionDecisionResult, 'permissionModeAfterPlan'>
>;

export type AgentRuntimeContext = Omit<PluginInvocationContext, 'services'> & Readonly<{
  agent: Readonly<{ id: string }>;
  protocols: AgentRuntimeProtocolComposers;
  services: Omit<PluginInvocationContext['services'], 'interactions'> & Readonly<{
    interactions: Omit<PluginInteractions, 'requestApproval'> & Readonly<{
      requestApproval: AgentRuntimeRequestApproval;
      /** Bind approval to the admitted turn that the provider identifies as this helper's launcher. */
      bindNativeChildApproval?(
        turnId: string,
      ): AgentRuntimeRequestApproval | undefined;
    }>;
  }>;
}>;

export type AgentSessionHookProviderPayload = Readonly<Record<string, unknown>>;

export type AgentSessionHookServerStartRequest = Readonly<{
  /** Ephemeral resources for one execution; omission preserves the host's Session retention. */
  lifetime?: 'invocation';
  onSessionHook?: (
    providerSessionId: string,
    data: AgentSessionHookProviderPayload,
    authenticatedHook?: Readonly<{
      /** Admit this authenticated hook's path only if it resolves to the physical primary file located by the Agent. */
      admitRetainedTranscriptPath(expectedPrimaryPath: string): Promise<string | null>;
    }>,
  ) => void | Promise<void>;
  /** The signal withdraws this hook's permission wait when its HTTP transport retires. */
  onPermissionHook?: (
    data: AgentSessionHookProviderPayload,
    options?: Readonly<{ signal?: AbortSignal }>,
  ) => unknown | Promise<unknown>;
  onStatuslineUpdate?: (data: AgentSessionHookProviderPayload) => void | Promise<void>;
  defaultPermissionHookResponse?: (
    data: AgentSessionHookProviderPayload,
  ) => unknown | Promise<unknown>;
  permissionRequestTimeoutMs?: number | null;
  permissionRequestTimeoutMsForTool?: (
    toolName: string | null,
  ) => number | null | undefined | Promise<number | null | undefined>;
}>;

export type AgentSessionHookServerHandle = Readonly<{
  port: number;
  /** Host-generated secrets (the host owns them; every hook route refuses callers without them). */
  sessionHookSecretFile?: string;
  permissionHookSecretFile?: string;
  stop(): void;
  dispose(): Promise<void>;
}>;

export type AgentSessionHookForwarderAssets = Readonly<{
  nodeExecutable: string;
  sessionForwarderScript: string;
  permissionForwarderScript: string;
  statuslineForwarderScript?: string;
}>;

export type AgentSessionHookPluginFile =
  | Readonly<{ path: string; json: unknown; contents?: never }>
  | Readonly<{ path: string; contents: string; json?: never }>;

export type AgentSessionHookPluginDirCreateRequest = Readonly<{
  lifetime?: 'invocation';
  files: readonly AgentSessionHookPluginFile[];
}>;

export type AgentSessionProviderTranscriptPublishRequest = Readonly<{
  providerSessionId?: string;
  kind: string;
  turnId?: string;
  text?: string;
  stopReason?: string;
  providerPayload?: Readonly<Record<string, unknown>>;
}>;

export interface AgentSessionHooksService {
  /** Observe lifecycle evidence delivered by the Agent's owned in-process transport. */
  observeSessionHook(request: Readonly<{
    providerSessionId: string;
    payload: AgentSessionHookProviderPayload;
  }>): Promise<void>;
  startServer(request: AgentSessionHookServerStartRequest): Promise<AgentSessionHookServerHandle>;
  resolveForwarderAssets(): Promise<AgentSessionHookForwarderAssets>;
  createPluginDir(request: AgentSessionHookPluginDirCreateRequest): Promise<string>;
  disposePluginDir(pluginDir: string): Promise<void>;
  publishProviderTranscript(
    request: AgentSessionProviderTranscriptPublishRequest,
  ): Promise<void>;
}

/** Hook assets and local hook-server lifecycle that do not publish Session transcript rows. */
export type AgentExecutionRunHooksServiceV1 = Omit<
  AgentSessionHooksService,
  'publishProviderTranscript'
>;

export type AgentTranscriptFileFollowLine = Readonly<{
  line: string;
  sourcePath: string;
  sequence: number;
}>;

export type AgentTranscriptFileFollowInput = Readonly<{
  path: string;
  startAt: 'beginning' | 'end';
  strategy?: 'poll';
  policy?: Readonly<{
    pollIntervalMs?: number;
    missingFileRetryIntervalMs?: number;
    maxDrainRowsPerTick?: number;
    maxDrainBytesPerTick?: number;
  }>;
  signal?: AbortSignal;
  onLine(line: AgentTranscriptFileFollowLine): void | Promise<void>;
  onReset?(event: Readonly<{ reason: 'missing' | 'replaced' | 'truncated' }>): void | Promise<void>;
  onError?(error: unknown): void | Promise<void>;
}>;

export type AgentTranscriptFileFollowHandle = Readonly<{
  id: string;
  drainNow(options?: Readonly<{ timeoutMs?: number }>): Promise<void>;
  close(options?: Readonly<{
    finalDrain?: boolean;
    drainTimeoutMs?: number;
    /** For a confirmed ended writer, report whether the reader consumed the full file without a gap. */
    onEndedDrain?: (complete: boolean) => void;
  }>): Promise<void>;
}>;

export interface AgentTranscriptFileFollowService {
  follow(input: AgentTranscriptFileFollowInput): Promise<AgentTranscriptFileFollowHandle>;
  /** Available on member Sessions. Acquire the baseline before acknowledging an owned native submit hook. */
  followOwnedPrompt?(input: Pick<AgentTranscriptFileFollowInput, 'path' | 'onLine' | 'onReset'>
    & Readonly<{ signal: AbortSignal }>): Promise<AgentTranscriptFileFollowHandle>;
}

export type AgentTranscriptSessionEventPublicationResult = Readonly<{
  status: 'custodied';
}>;

/** Exact source identities only; no transcript text or general metadata authority. */
export type AgentTranscriptSourceIdentityRequest = Readonly<{
  providerSessionId: string;
  facts: readonly Readonly<{
    sourceMessageId: string;
    role: 'user' | 'assistant';
    localId: string;
    /** The Agent's own record says Happier sent this native user message. */
    hostAuthored?: true;
  }>[];
}>;

export type AgentTranscriptSourceIdentityResult = Readonly<{
  committedSourceMessageIds: readonly string[];
  hostAuthoredUserMessageIds: readonly string[];
  coverage: Readonly<{ complete: boolean; unmappedUsers: number; unmappedAgents: number }>;
}>;

/** Provider-owned predecessor correlation, invoked by the bound host transcript reader. */
export interface AgentTranscriptIdentityCodec {
  readonly metadataFields: readonly string[];
  readonly messageMetadataFields: readonly string[];
  reconcile(input: AgentTranscriptSourceIdentityRequest & Readonly<{
    metadata: Readonly<Record<string, unknown>>;
    baseline: Readonly<{
      complete: boolean;
      rows: readonly Readonly<{ localId: string | null; role: 'user' | 'agent'; meta: Readonly<Record<string, unknown>> }>[];
    }>;
  }>): AgentTranscriptSourceIdentityResult;
}

export interface AgentTranscriptSessionEventPublisher {
  /** Existing native-fork history belongs to the parent transcript. Null for other Sessions. */
  readNativeForkCopiedHistoryBeforeMs?(): number | null;
  /** Reads committed semantic identities for this exact native Session; unsupported rejects. */
  reconcileSourceIdentities(request: AgentTranscriptSourceIdentityRequest): Promise<AgentTranscriptSourceIdentityResult>;
  /** Bind the Agent's exact native Session to the host's ordered durable source importer. */
  followSource?(
    request: Readonly<{
      providerSessionId: string;
      replay: 'historical' | 'fresh';
      /** The runtime publishes live tool calls and results with their runtime turn. */
      runtimeOwnsLiveToolEvents?: true;
    }>,
  ): Promise<Readonly<{
    /** Unexpected source loss after admission; disposal leaves this pending. */
    failure?: Promise<Error>;
    dispose(): Promise<void>;
  }>>;
  /**
   * Publishes one protocol-validated Session event into the host-owned durable
   * transcript. Resolution means the canonical outbox accepted durable custody;
   * failures reject so callers can preserve retry semantics.
   */
  publishSessionEvent(
    event: TranscriptRawAgentEventV1,
  ): Promise<AgentTranscriptSessionEventPublicationResult>;
  /**
   * Reserves an exact provider-fact identity already represented by a host-owned
   * transcript row. This prevents later source catch-up from duplicating the echo.
   */
  markSourceFactConsumed?(
    request: Readonly<{
      localId: string;
      reason: 'host_prompt_echo';
    }>,
  ): Promise<AgentTranscriptSessionEventPublicationResult>;
}

export type AgentAccountUsageSourceContextInput = Readonly<{
  serviceId: string;
  env?: Readonly<Record<string, string | undefined>>;
  /** Exact Connected Account used to acquire the observation, when fixed by the native process. */
  expectedProfileId?: string;
}>;

export type AgentAccountUsageSourceContext = Readonly<{
  serviceId: string;
  profileId: string;
  bindingKind: 'profile' | 'group_member';
  groupId?: string;
}>;

export type AgentAccountUsageRecordSnapshotInput = Readonly<{
  snapshot: AgentAccountUsageSnapshot;
  /** The provider's explicit ordinary-usage decision for this observation, when available. */
  ordinaryUsageAllowed?: boolean;
  /** Observed native credential material; the host verifies it against the current source. */
  credentialProof?: Readonly<{ providerAccountId: string; credentialFingerprint: string }>;
  /**
   * Evidence read after an already-surfaced hard failure. The host records it but must not
   * start predictive switching; the runtime-auth failure owner already owns recovery.
   */
  policyDisposition?: 'evidence_only';
  /**
   * Semantic address of the service/account source. The host resolves its current binding
   * and private currentness witnesses again when recording the observation.
   */
  source?: AgentAccountUsageSourceContextInput | null;
}>;

export type AgentAccountUsageRecordSnapshotResult =
  | Readonly<{ status: 'recorded' }>
  | Readonly<{ status: 'unavailable'; reason: 'session_scope_unavailable' | 'daemon_unavailable' }>
  | Readonly<{ status: 'rejected'; reason: 'invalid_snapshot' | 'session_mismatch' | 'daemon_rejected' }>;

export type AgentAccountUsageAdoptionProof =
  | Readonly<{ kind: 'id_token_account_id'; issuer?: string }>
  | Readonly<{ kind: 'provider_account_id_match' }>
  | Readonly<{ kind: 'provider_owned_subject_proof'; detail?: string }>;

export type AgentAccountUsageAdoptProvisionalRecordInput = Readonly<{
  adoption: Readonly<{
    fromRecordId: string;
    toRecordId: string;
    stableRecordKey: AgentAccountUsageRecordKey;
    proof: AgentAccountUsageAdoptionProof;
    observedAtMs: number;
  }>;
}>;

export type AgentAccountUsageAdoptProvisionalRecordResult =
  | Readonly<{ status: 'adopted' | 'already_adopted' }>
  | Readonly<{ status: 'unavailable'; reason: 'session_scope_unavailable' | 'daemon_unavailable' }>
  | Readonly<{ status: 'rejected'; reason: 'invalid_adoption' | 'session_mismatch' | 'daemon_rejected' }>;

export interface AgentAccountUsageService {
  resolveSourceContext(
    input: AgentAccountUsageSourceContextInput,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AgentAccountUsageSourceContext | null>;
  recordSnapshot(
    input: AgentAccountUsageRecordSnapshotInput,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AgentAccountUsageRecordSnapshotResult>;
  adoptProvisionalRecord(
    input: AgentAccountUsageAdoptProvisionalRecordInput,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AgentAccountUsageAdoptProvisionalRecordResult>;
}

export type AgentSessionAuthRefreshSelection = AgentSessionAuthRefreshSelectionV1;
export type AgentSessionAuthRefreshClassification = AgentSessionAuthRefreshClassificationV1;
export type AgentSessionAuthRefreshPayload = AgentSessionAuthRefreshPayloadV1;
export type AgentSessionAuthRefreshRecovery = AgentSessionAuthRefreshRecoveryV1;
export type AgentSessionAuthRefreshError = AgentSessionAuthRefreshErrorV1;

export type AgentSessionAuthRefreshRequest = Readonly<{
  serviceId: string;
  refreshAttemptId?: string;
  targetId?: string | null;
  selection?: AgentSessionAuthRefreshSelection;
  planType?: string | null;
  classification?: AgentSessionAuthRefreshClassification;
  failingAccessTokenFingerprint?: string | null;
  expectedCredentialRevision?: string | null;
  reason?: string | null;
}>;

export type AgentSessionMcpTransport =
  | Readonly<{ kind: 'http' | 'sse'; url: string }>
  | Readonly<{ kind: 'hosted' | 'stdio' }>;

export type AgentSessionMcpServer = Readonly<{
  id: string;
  name: string;
  transport: AgentSessionMcpTransport;
}>;

/**
 * Resolves launch-ready MCP server descriptors for this exact native Agent
 * session. This is distinct from the generic invocation MCP registry/client
 * service and from Session-handle MCP elicitation.
 */
export interface AgentSessionMcpService {
  /** Projects only this transport's names; the canonical inventory and tool authority stay host-owned.
   * Each read observes the current inventory. Missing/removed aliases supply no canonical identity. */
  resolveToolNaming?(
    request: Readonly<{ serverName: string; toolNameMaxLength: number }>,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<Readonly<{
    launchConfig: AgentSessionMcpLaunchConfig;
    /** Reserved marker owned by the transport projection; ordinary names never start with it. */
    aliasPrefix: string;
    tools: readonly Readonly<{ originalName: string; projectedName: string }>[];
  }> | null>;

  resolveServers(options?: Readonly<{ signal?: AbortSignal }>): Promise<readonly AgentSessionMcpServer[]>;
}

export type AgentFeatureDecisionService = Readonly<{
  isEnabled(featureId: string): boolean;
}>;

export type AgentTerminalHostResolutionReason =
  | 'tmux_available'
  | 'tmux_forced'
  | 'tmux_unavailable'
  | 'tmux_unsupported_on_windows'
  | 'zellij_forced'
  | 'zellij_unavailable'
  | 'zellij_unavailable_tmux_fallback'
  | 'external_terminal_unsupported_on_managed_target'
  | 'agent_manager_forced'
  | 'agent_manager_unavailable'
  | 'agent_manager_unsupported_on_windows'
  | 'herdr_forced'
  | 'herdr_unavailable'
  | 'herdr_attach_unsupported_on_windows'
  | 'herdr_core_forced'
  | 'herdr_core_unavailable'
  | 'herdr_core_unsupported_on_windows'
  | 'windows_console_available'
  | 'windows_console_forced'
  | 'windows_console_unavailable'
  | 'windows_zellij_unvalidated'
  | 'windows_arm64_unsupported'
  | 'no_host_available';

export type AgentTerminalHostResolveRequest = Readonly<{
  preference: TerminalHostPreference;
}>;

export type AgentTerminalHostResolveResult =
  | Readonly<{
      status: 'resolved';
      hostKind: TerminalHostKind;
      reason: AgentTerminalHostResolutionReason;
    }>
  | Readonly<{
      status: 'disabled';
      reason: AgentTerminalHostResolutionReason;
      message: string;
    }>;

export type AgentTerminalHostLaunchInput = Readonly<{
  kind: 'agent-cli';
  agentId: string;
  args?: readonly string[];
  /** Host-side launch dependencies selected into the native Agent identity. */
  requiredFiles?: readonly string[];
  cwd?: string;
  env?: Readonly<Record<string, string>>;
  unsetEnvKeys?: readonly string[];
  stdin?: string | Uint8Array;
}>;

export type AgentTerminalHostCreateOrAttachRequest = Readonly<{
  preference: TerminalHostPreference;
  sessionName: string;
  /** Optional pane label, independent of the terminal host's server namespace. */
  label?: string;
  workingDirectory: string;
  launch: AgentTerminalHostLaunchInput;
  isolatedEnv: boolean;
}>;

export type AgentTerminalHostDisposeIntent =
  | Readonly<{
      kind: 'preserve_host';
      reason: 'plugin_deactivated' | 'host_shutdown' | 'runtime_recovery' | 'unspecified';
    }>
  | Readonly<{
      kind: 'destroy_owned_host';
      reason: 'session_closed';
    }>;

export type AgentTerminalHostService = Readonly<{
  resolve(request: AgentTerminalHostResolveRequest): Promise<AgentTerminalHostResolveResult>;
  createOrAttachHost(request: AgentTerminalHostCreateOrAttachRequest): Promise<TerminalHostHandle>;
  /**
   * Admit the Session's exact, live, owned host without launching another Agent.
   * The host verifies current runner custody and persisted binding; unknown or
   * replaced evidence rejects. Null means there is no owned recovery candidate.
   * Inherited foreground terminals remain borrowed through createOrAttachHost.
   */
  adoptExistingHost?(): Promise<TerminalHostHandle | null>;
  injectUserPrompt(handle: TerminalHostHandle, input: TerminalPromptInput): Promise<TerminalInputInjectionResult>;
  interruptTurn(handle: TerminalHostHandle): Promise<void>;
  /**
   * Whether this host's `interruptTurn` delivers exactly one Escape key to the live Agent.
   * Agent features built on that native key (such as interrupting to run a queued input) read
   * this declaration, never the host kind; false keeps the feature unavailable.
   */
  interruptSendsEscape(handle: TerminalHostHandle): boolean;
  evaluateLiveness(handle: TerminalHostHandle): Promise<TerminalHostLivenessV1>;
  /** Observe the owned child once it exits; null means this host has no exit source.
   * Wrapper exit alone does not prove native provider closure. */
  subscribeExit?(
    handle: TerminalHostHandle,
    listener: (exit: Readonly<{
      code: number | null;
      signal: string | null;
      nativeExited?: true;
      /** The host confirmed its held Agent's exit for a planned replacement and awaits settlement. */
      plannedReplacement?: true;
    }>) => void | Promise<void>,
  ): Promise<Disposable | null>;
  captureInputState(handle: TerminalHostHandle): Promise<TerminalInputState | null>;
  controlPort(handle: TerminalHostHandle): Promise<TerminalControlPort | null>;
  dispose(handle: TerminalHostHandle, intent: AgentTerminalHostDisposeIntent): Promise<void>;
}>;

export type AgentSessionModelOptionChoice = Readonly<{
  value: string | number | boolean | null;
  name: string;
  description?: string;
}>;

export type AgentSessionModelOption = Readonly<{
  id: string;
  name: string;
  description?: string;
  category?: string;
  type: string;
  currentValue: string | number | boolean | null;
  options?: readonly AgentSessionModelOptionChoice[];
  groups?: readonly Readonly<{ id: string; name: string; options: readonly AgentSessionModelOptionChoice[] }>[];
  /**
   * Producer-declared override rule (see {@link AgentModelOptionOverrideRule}). This runtime
   * mirror widens `currentValue` but must otherwise carry the same producer facts as the
   * catalog descriptor, or a runtime republication silently narrows what was published.
   */
  overridesWhenOn?: AgentModelOptionOverrideRule;
}>;

export type AgentSessionModel = Readonly<
  Omit<AgentModelDescriptor, 'modelOptions'> & {
    modelOptions?: readonly AgentSessionModelOption[];
    /**
     * Runtime-owned negative facts. The session-model publisher must omit these option ids even
     * when a persisted Provider/catalog descriptor contains richer facts for the same model.
     * This marker controls publication only and is never persisted as part of the model descriptor.
     */
    suppressedModelOptionIds?: readonly string[];
  }
>;

export type AgentSessionModelsSnapshot = Readonly<{
  /** Provenance of the offered catalog, independent of the active model. */
  catalogConfidence?: DaemonProviderModelProjectionRowV1['confidence'];
  /** Last catalog observation time; zero identifies static or current-only model facts. */
  observedAt?: number;
  models: readonly AgentSessionModel[] | null;
  currentModelId?: string | null;
  /** Descriptor for the observed current model, independent of offered membership. */
  currentModel?: AgentSessionModel;
  /** Applied effort from the running Agent. Null marks a bound model whose effort is still unknown. */
  currentReasoningEffort?: Readonly<{ modelId: string; providerConnectionId: string; value: string | null }>;
  /** A committed native Session selection can supersede an earlier unbound local apply. */
  currentModelEvidence?: 'provider_observed' | 'request_ack' | 'provider_selection_committed';
}>;

/** Forward the runtime's model facts without deriving evidence from catalog membership. */
export function projectAgentSessionModelsSnapshot(snapshot: AgentSessionModelsSnapshot): AgentSessionModelsSnapshot {
  return Object.freeze({
    models: snapshot.models,
    ...(snapshot.catalogConfidence === undefined ? {} : { catalogConfidence: snapshot.catalogConfidence }),
    ...(snapshot.observedAt === undefined ? {} : { observedAt: snapshot.observedAt }),
    ...(snapshot.currentModelId === undefined ? {} : { currentModelId: snapshot.currentModelId }),
    ...(snapshot.currentModel === undefined ? {} : { currentModel: snapshot.currentModel }),
    ...(snapshot.currentModelEvidence === undefined ? {} : { currentModelEvidence: snapshot.currentModelEvidence }),
    ...(snapshot.currentReasoningEffort === undefined ? {} : { currentReasoningEffort: snapshot.currentReasoningEffort }),
  });
}

export type AgentSessionModelsSource = Readonly<{
  read(): AgentSessionModelsSnapshot;
  subscribe(listener: (snapshot: AgentSessionModelsSnapshot) => void): Disposable;
}>;

export type AgentSessionModelsService = Readonly<{
  bind(source: AgentSessionModelsSource): Disposable;
}>;

/** Native mode inventory and accepted current facts, never a desired configuration intent. */
export type AgentSessionModesSnapshot = Readonly<{
  observedAt?: number;
  /** null means unobserved or unbound; [] is an observed withdrawal. */
  modes: readonly Readonly<{ id: string; name: string; description?: string }>[] | null;
  currentModeId?: string | null;
}>;

export type AgentSessionModesSource = Readonly<{
  read(): AgentSessionModesSnapshot;
  subscribe(listener: (snapshot: AgentSessionModesSnapshot) => void): Disposable;
}>;

export type AgentSessionModesService = Readonly<{
  bind(source: AgentSessionModesSource): Disposable;
  /** Snapshot the saved choices before reading the native mode. */
  prepareObservation?(): (observation: Readonly<{
    modeId: string | null;
    observedAt: number;
    /** Clear only this previously observed mode. */
    clearIfModeId?: string;
  }>) => Promise<void>;
  /** Accepted native completion clears only the matching saved mode selection. Catalog binding remains observational. */
  complete?(request: Readonly<{ modeId: string; consumedUpdatedAtMs?: number }>): Promise<void>;
}>;

export type AgentSessionInFlightConfigurationOutcome = Readonly<
  | { status: 'applied' }
  | { status: 'scheduled_in_turn' }
  | { status: 'unsupported'; reason?: string }
  | { status: 'failed'; reason?: string }
>;

export type AgentSessionTerminalComposerClearOutcome =
  | Readonly<{ ok: true; status: 'cleared' | 'already_empty' }>
  | Readonly<{
      ok: false;
      status:
        | 'unsupported'
        | 'no_live_terminal'
        | 'not_safe'
        | 'generating'
        | 'dialog_open'
        | 'capture_unavailable'
        | 'clear_failed'
        | 'host_dead'
        | 'stale_state'
        | 'failed';
      errorCode?: string;
      error?: string;
    }>;

export type AgentSessionActiveInputBinding = Readonly<{
  isTurnInFlight(): boolean;
  /**
   * Passively resolve when native input is usable, immediately when idle and
   * after turn-neutral controls settle, including failed controls. Rejection
   * refuses this admission before effect. The host owns custody and cancellation.
   */
  waitForInputReady?(): Promise<void>;
  canSteer(): boolean;
  canInterruptForPendingInput?(): boolean;
  onPromptQueued(): void;
  /** Host Pending truth retired this exact input's delivery custody; neither acceptance nor cancellation. */
  onInputRetired?(inputId: string): void;
  applyPermissionIntentDuringTurn(
    permissionIntent: AgentPermissionIntent,
  ): AgentSessionInFlightConfigurationOutcome | Promise<AgentSessionInFlightConfigurationOutcome>;
  clearTerminalComposer(
    request: Readonly<{ expectedStateAtMs?: number }>,
  ): AgentSessionTerminalComposerClearOutcome | Promise<AgentSessionTerminalComposerClearOutcome>;
  interruptPendingInputAndRun(
    request: Readonly<{ localId: string; expectedStateAtMs?: number }>,
  ): Promise<unknown> | unknown;
}>;

export type AgentSessionActiveInputStatus = Readonly<{
  steerAvailable: boolean;
  steerUnavailableReason: 'unsafe_window' | 'user_terminal_draft' | 'turn_settling' | null;
  stateUpdatedAtMs: number;
  terminalComposerDraftPresent: boolean;
  terminalComposerClearSupported: boolean;
  inFlightConfigurationApplySupported: boolean;
  pendingInputInterruptAndRunLocalId: string | null;
  pendingInputInterruptAndRunStateAt: number | null;
}>;

export type AgentSessionActiveInputService = Readonly<{
  bind(binding: AgentSessionActiveInputBinding): Disposable;
  publishStatus(status: AgentSessionActiveInputStatus): void;
  /** Await this accepted input's Home publication before a brokered provider effect.
   * Present only when admitted input requires a Home witness before provider effects. */
  awaitTurnPublication?(
    request: Readonly<{ turnId: string }>,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<void>;
}>;

export type AgentSessionWorkflowActivityService = Readonly<{
  /** Saved headline values from the original Session resume snapshot. The runtime validates them before reconciliation. */
  initialHeadlines?: Readonly<{ workflow?: unknown; agentActivity?: unknown }>;
  /**
   * Publishes the canonical compact session-activity headlines; invalid JSON fails closed.
   *
   * ONE call carrying BOTH keys (`SessionActivityHeadlineBundleV1`), because they describe the same
   * committed run snapshots in two vocabularies. Two calls would mean two session-metadata
   * mutations per drain — double the write traffic on every progress tick, and a window in which
   * the two keys describe different worlds.
   */
  publishHeadlines(bundle: JsonValue): Promise<void>;
}>;

export type AgentToolExecutionBeforeRequest = Readonly<{
  turnId?: string;
  callId: string;
  name: string;
  input: JsonValue;
}>;

export type AgentToolExecutionBeforeResult = Readonly<
  | { status: 'continue'; input: JsonValue }
  | { status: 'rejected'; code?: string; message?: string }
  | { status: 'failed'; code: string }
>;

export type AgentToolExecutionService = Readonly<{
  before(
    request: AgentToolExecutionBeforeRequest,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AgentToolExecutionBeforeResult>;
}>;

export type AgentSessionNativeToolDescriptor = Readonly<{
  name: string;
  title: string;
  description: string;
  inputSchema: JsonValue;
}>;

export type AgentSessionNativeToolBridgeConfig = Readonly<{
  v: 1;
  sessionId: string;
  directory: string;
  systemPrompt: string;
  tools: readonly AgentSessionNativeToolDescriptor[];
  launch: Readonly<{
    executablePath: string;
    argsPrefix: readonly string[];
    /** Opaque host-owned bridge context. Forward only to this child; never log or put it in argv. */
    env?: Readonly<Record<string, string>>;
  }>;
}>;

export type AgentSessionHappierToolsService = Readonly<{
  /** Resolves this live Session's authenticated tool launch; no Account credential discovery is needed. */
  resolveNativeBridge(
    request: Readonly<{ systemPrompt?: string | null }>,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AgentSessionNativeToolBridgeConfig>;
}>;

/**
 * Read-only view of the Agent's host-resolved native home. The host owns path
 * resolution and filesystem access; the Agent owns the declared file codecs.
 */
export type AgentSessionNativeHomeService = Readonly<{
  readFiles(fileIds: readonly string[]): Promise<Readonly<Record<string, Uint8Array>>>;
}>;

export type AgentSessionVerifiedImageInput = Readonly<{
  url: string;
  mimeType: string;
  filename?: string;
}>;

/** Host-owned byte verification for one admitted Session image input. */
export type AgentSessionInputFilesService = Readonly<{
  readVerifiedImage(
    input: StructuredImageInputV1,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AgentSessionVerifiedImageInput | null>;
}>;

export type AgentSessionSubagentObservation = Readonly<{
  observationId: string;
  groupId?: string;
  status: SubagentSummary['status'];
  /** Provider evidence only. The host supplies the owning Agent and parent Session. */
  nativeChild?: Readonly<{
    vendorSessionId?: string;
    agentKind?: string;
    sidechainId?: string;
    label?: string;
  }>;
  detail?: JsonValue;
}>;

/** Agent-only publication of provider-native child-agent evidence. */
export type AgentSessionSubagentObservationPublisher = Readonly<{
  observe(
    input: AgentSessionSubagentObservation,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<SubagentSummary>;
}>;

/**
 * Host capabilities bound to one live native Agent session. The host creates
 * this bag once for that session and retires it with the session or its
 * generation. It complements the operation-scoped `AgentRuntimeContext.services`
 * bag rather than duplicating it.
 */
export type AgentSessionHostServices = Readonly<{
  /** Host-supplied native launch override for the admitted job. */
  readNativeUsageLimitWaiting?: () => false | undefined;
  /** Local storage for this Session's active Happier Home, when the host owns it. */
  activeServerDir?: string;
  /** Optional, content-free Session progress detail through the existing awareness publication. */
  publishWorkStatus?(status: SessionRuntimeWorkStatusV1 | null): void;
  /** The host consumes turn usage observations for this Session. */
  observesTurnUsage?: true;
  /** Called on run acceptance so a later usage read retains the sender's admission. */
  bindTurnUsage?(read: () => Promise<void>): (() => Promise<void>) | undefined;
  nativeLaunch?: AgentNativeLaunchQualifier;
  /**
   * Present when the host starts this new Session under remote control: its first
   * prompt arrives through the host, after the host's own startup. A runtime whose
   * Agent boots before it reads a prompt may start that Agent at session open, so
   * its boot overlaps the host's startup instead of following the first prompt.
   */
  startsRemote?: true;
  /**
   * Present when this runner was respawned to adopt the Agent its crashed
   * predecessor left running in the Session holder. The Session's first Agent
   * launch attaches to that Agent, which may still be answering the turn the
   * predecessor admitted: a runtime that declared `adoptsHeldAgentTurns` opens
   * its Agent at session open and surfaces output that arrives before any turn
   * it started as a provider-started turn.
   */
  adoptsHeldAgent?: true;
  features: AgentFeatureDecisionService;
  /** Host-bound native authentication; it grants no general Session capability. */
  auth?: SessionAuthService;
  terminalHost?: AgentTerminalHostService;
  models: AgentSessionModelsService;
  modes: AgentSessionModesService;
  activeInput: AgentSessionActiveInputService;
  sessionHooks: AgentSessionHooksService;
  transcripts: AgentTranscriptSessionEventPublisher & Readonly<{
    fileFollow: AgentTranscriptFileFollowService;
  }>;
  accountUsage: AgentAccountUsageService;
  mcp: AgentSessionMcpService;
  workflowActivity: AgentSessionWorkflowActivityService;
  toolExecution: AgentToolExecutionService;
  /** Correlated provider-native child evidence; the host owns canonical child lifecycle and custody. */
  subagents: AgentSessionSubagentObservationPublisher;
  inputFiles?: AgentSessionInputFilesService;
  nativeHome?: AgentSessionNativeHomeService;
  happierTools?: AgentSessionHappierToolsService;
}>;

/**
 * Host services whose authority is meaningful without a Happier Session.
 * Session transcript, work-state, Account usage, terminal, and subagent
 * projections deliberately remain absent.
 */
export type AgentExecutionRunHostServicesV1 = Readonly<{
  /** Host-supplied native launch override for the admitted job. */
  readNativeUsageLimitWaiting?: () => false | undefined;
  nativeLaunch?: AgentNativeLaunchQualifier;
  /** Publishes a typed event to this Run's own transcript. */
  publishRunNotice?: AgentTranscriptSessionEventPublisher['publishSessionEvent'];
  /** Bound to this Run's existing interaction owner without projecting a Session. */
  permissions?: SessionPermissionsService;
  /** Verifies selected files in the Run's admitted directory without Session authority. */
  inputFiles?: AgentSessionInputFilesService;
  features: AgentFeatureDecisionService;
  hooks: AgentExecutionRunHooksServiceV1;
  fileFollow: AgentTranscriptFileFollowService;
  mcp: AgentSessionMcpService;
  toolExecution: AgentToolExecutionService;
  nativeHome?: AgentSessionNativeHomeService;
  /** Host-bound Run authentication; it grants no Session identity or projection. */
  auth?: SessionAuthService;
}>;

export type AgentSessionRuntimeContext = AgentRuntimeContext & Readonly<{
  session: Readonly<{
    id: string;
    /** Host-owned Run using this native Session; absent for interactive Sessions.
     * Retains Session event identity and grants no additional host authority. */
    executionRunId?: string;
    services: AgentSessionHostServices;
  }>;
  workState: WorkStateService;
  /** Lends an opening Agent its transport until an already running turn has handled the person's Stop. */
  registerOpeningStop?(interrupt: () => Promise<unknown> | undefined): () => void;
}>;
