import type { DaemonProviderModelProjectionRowV1 } from '@happier-dev/protocol/rpc/providers';
import type { AgentAcpProviderTurnSourceFactory } from './acpProviderTurns.js';
import type { PluginAgentAcpDefinitionV2 } from '@happier-dev/protocol/plugins/contributions/v2';
import type { PluginAgentAcpTransport, PluginAgentAcpSkillsSessionDeliveryV2 } from '@happier-dev/protocol';

import type { SessionTaskSnapshotEntry } from '../sessions/taskSnapshotPublisher.js';
import type { PluginDiagnosticData } from '../diagnostics.js';
import type { JsonValue, PluginJsonValueV2 } from '../identity.js';
import type { AgentNativeLaunchQualifier } from '../exec.js';
import type {
  AgentAcpMcpInputPolicy,
  AgentAcpStderrRules,
  AgentAcpTimeouts,
  AgentAcpToolNameInference,
  AgentAcpToolNameResolver,
} from './acpTypes.js';
import type {
  AgentPermissionIntent,
  AgentConfigurationScalar,
  AgentSessionInput,
  AgentSessionOpenRequest,
  AgentSessionProviderCheckpoint,
  AgentSessionRuntime,
  AgentSessionRuntimeEvent,
} from './session.js';
import type { AgentSessionConversationRollbackControl, AgentSessionUsageLimitRecoveryResult } from './controls.js';
import type { AgentSessionSubagentObservation } from './context.js';
import type { SessionRollbackMode } from '@happier-dev/protocol/sessions/rollback';
import type {
  AgentExecutionRunConversationRuntimeV1,
  AgentExecutionRunOpenRequest,
} from './executionRun.js';

export type AgentAcpHistorySession = Readonly<{
  getProviderSessionId(): string | null;
  requestExtension(
    methods: readonly [string, ...string[]],
    params: JsonValue,
    options?: Readonly<{
      signal?: AbortSignal;
      timeoutMs?: number;
      /** Reports which method returned a response when the caller supplied aliases. */
      onMethodResolved?: (method: string) => void;
    }>,
  ): Promise<JsonValue>;
}>;

type ManagedSessionHooks = NonNullable<AgentSessionRuntime['managedSessionHooks']>;
type ManagedHookFileScope = Extract<Awaited<ReturnType<ManagedSessionHooks['list']>>, { ok: true }>['hooks'][number]['scope'];
type ManagedAcpHookFileLocation = Readonly<{
  path: string; scope: ManagedHookFileScope;
  /** A settings switch that can disable individually configured hooks. */
  stateScope?: 'all_hooks';
  /** The source can be read but must be edited with the vendor's configuration tooling. */
  readOnly?: true;
}> & (
  | Readonly<{
      kind: 'file';
      /** A read-only legacy source that the vendor uses only if `path` is absent. */
      legacyPath?: string;
    }>
  | Readonly<{ kind: 'directory' }>
);

type ManagedAcpHookFileEntry = Readonly<{
  key: string; name: string; event: string;
  /** Read-only definitions can supply the native state directly, or null when it is unknown. */
  enabled?: boolean | null;
  /** A read-only policy entry can disable its event or restrict hooks to managed sources. */
  policyEffect?: 'disable_event' | 'managed_only';
  /** Writable definitions are references into the parsed JSON document. */
  definition: Record<string, PluginJsonValueV2>;
}>;


type AgentAcpHookOperation<Input, Result> = Readonly<{
  methods: readonly [string, ...string[]];
  buildParams(input: Input): JsonValue;
  readResult(response: JsonValue, input: Input): Result;
}>;

export type AgentAcpRewindDefinition = Readonly<{
  /** First Agent release with the exact native rewind contract when ACP has no capability bit. */
  minimumAgentVersion?: string;
  modes: readonly SessionRollbackMode[];
  prepare(input: Readonly<{
    sessionId: string;
    mode: SessionRollbackMode;
    checkpoint: JsonValue;
    affectedCheckpoints: readonly (JsonValue | undefined)[];
    requestExtension: AgentAcpHistorySession['requestExtension'];
  }>): Promise<Readonly<{ methods: readonly [string, ...string[]]; params: JsonValue }> | 'unsupported' | null>;
  readReceipt(response: JsonValue): Readonly<{ applied: true; workspaceRestored?: boolean }> | Readonly<{ applied: false }> | null;
  readRejection?(error: Readonly<{ code: number; data: unknown }>): 'busy' | 'target_unavailable' | null;
}>;

export type AgentAcpCompletionEvidenceOutcome =
  | Readonly<{ kind: 'completed' }>
  | Readonly<{ kind: 'cancelled' }>
  | Readonly<{ kind: 'failed'; message?: string; diagnostic?: PluginDiagnosticData }>;

/** One native child of the correlated ACP tool call. */
type AgentAcpToolChildObservation = Readonly<{
  child: Readonly<{ id: string; providerSessionId?: string }>;
  status: AgentSessionSubagentObservation['status'];
  label?: string;
  output?: Readonly<{ id: string; text: string }>;
}>;

export type AgentAcpExtensionContext = Readonly<{
  method: string;
  requestId?: string;
  signal: AbortSignal;
  providerSessionId?: string;
  currentTurn?: Readonly<{
    turnId: string;
    submitCompletionEvidence(evidence: Readonly<{
      providerSessionId: string;
      promptId: string;
      outcome: AgentAcpCompletionEvidenceOutcome;
    }>): boolean;
    /** Report a native retry or clear it for this Session's current turn. */
    submitRetryEvidence?(evidence: Readonly<{
      providerSessionId: string;
      retry: NonNullable<Extract<AgentSessionRuntimeEvent, { kind: 'turn-progress' }>['retry']> | null;
    }>): boolean;
  }>;
}>;

export type AgentAcpRequestExtension = (
  params: JsonValue,
  context: AgentAcpExtensionContext,
) => JsonValue | Promise<JsonValue>;

export type AgentAcpNotificationExtension = (
  params: JsonValue,
  context: AgentAcpExtensionContext,
) => void | Promise<void>;

export type AgentAcpRuntimeExtensions = Readonly<{
  /** Publish the standard ACP plan through the Agent’s existing checklist owner. */
  publishPlan?: (items: readonly SessionTaskSnapshotEntry[], signal?: AbortSignal) => Promise<void>;
  /** This connection carries secrets in request results. Raw ACP diagnostics must omit its transport bytes. */
  requestResultsContainSecrets?: true;
  requests?: Readonly<Record<string, AgentAcpRequestExtension>>;
  /** Registered requests that await a person and can be presented again after ACP runner adoption. */
  interactiveRequestMethods?: readonly string[];
  notifications?: Readonly<Record<string, AgentAcpNotificationExtension>>;
}>;

export type AgentAcpRuntimeOptions = Readonly<{
  transport: PluginAgentAcpTransport;
  /** Native argv flag whose following operand is the admitted skills plugin directory. */
  skillsPluginDirectoryFlag?: string;
  /** The selected model is supplied by the native launch. Only the peer's readback confirms it. */
  launchModel?: Readonly<{
    id: string;
    prepareReadback(launch: Readonly<{
      environment: Readonly<Record<string, string | undefined>>;
      resumeProviderSessionId?: string;
      signal: AbortSignal;
    }>): Promise<(providerSessionId: string) => Promise<string | null>>;
  }>;
  /** Project the native transcript address from the exact process launch, before publishing its native ID. */
  prepareExternalTranscriptSource?: (launch: Readonly<{
    cwd: string;
    environment: Readonly<Record<string, string | undefined>>;
  }>) => ((
    identity: Parameters<NonNullable<AgentSessionRuntime['describeExternalTranscriptSource']>>[0],
    negotiatedAgentVersion: string | undefined,
  ) => ReturnType<NonNullable<AgentSessionRuntime['describeExternalTranscriptSource']>>) | undefined;
  /** Files required by this native launch; checked by the exec materialization owner. */
  requiredFiles?: readonly string[];
  /** Names in the transport's environment whose whole value this Agent generated itself, never from inherited or Provider input. */
  hostPolicyEnvKeys?: readonly string[];
  definition?: AgentAcpRuntimeDefinition;
  extensions?: AgentAcpRuntimeExtensions;
  providerTurnSource?: AgentAcpProviderTurnSourceFactory;
  /** Refresh the admitted Session account on open, after a settled turn, or on Check now. */
  refreshSessionAccountUsage?: (signal: AbortSignal) => Promise<AgentSessionUsageLimitRecoveryResult>;
  initialSessionModeId?: string;
  disableSessionModeUpdates?: boolean;
  /**
   * Reopen a Session with `session/resume` (no history replay) when the Agent advertises it, instead
   * of `session/load`. Opt-in: an Agent may advertise resume yet set the reopened Session up differently.
   */
  preferSessionResume?: boolean;
  /** Expose only advertised modes in this provider's negotiated workflow. An empty list disables controls. */
  resolveSessionModeIds?: (agentVersion: string | undefined) => readonly string[];
  /** A known peer implements session/set_mode but omits the standard modes catalog. */
  sessionModesWhenOmitted?: Readonly<{
    buildModeId: string;
    availableModes: ReadonlyArray<Readonly<{ id: string; name: string; description?: string }>>;
    supports: (initializeMetadata: JsonValue) => boolean;
  }>;
}>;

export type AgentAcpAuthenticationContext = Readonly<{
  advertisedMethodIds: readonly string[];
  initializeMetadata: Readonly<Record<string, JsonValue>> | null;
  /** `initialize` agentInfo.version; selection runs before any Session is created or loaded. */
  agentVersion?: string | null;
}>;

export type AgentAcpAuthenticationSelection = Readonly<{
  methodId: string;
  metadata?: Readonly<Record<string, JsonValue>>;
}>;

export type AgentAcpAuthenticationDefinition = Readonly<{
  /** Exact provider declaration; the host exposes only the fixed setup-failure boolean. */
  setupFailure?: Readonly<{ requestErrorCode: number; dataReason: string }>;
}> & (
  | Readonly<{ methodId: string }>
  | Readonly<{
      selectMethod(
        context: AgentAcpAuthenticationContext,
      ): AgentAcpAuthenticationSelection | null | Promise<AgentAcpAuthenticationSelection | null>;
    }>
);

export type AgentAcpToolUpdateContentSanitizer = <T extends { content?: unknown }>(update: T) => T;

export type AgentAcpToolUpdatePolicy = Readonly<{
  /** Minimum interval between admitted `in_progress` updates for one provider tool-call id. */
  minInProgressIntervalMs?: number;
  /** Maximum retained characters per provider-authored string, preserving the newest tail. */
  maxStringChars?: number;
}>;

/**
 * Deliberately has no `overridesWhenOn`, unlike the runtime mirror `AgentSessionModelOption` in
 * `./context.ts`. The asymmetry is honest, not an oversight: nothing in the ACP corridor beneath
 * this type models the rule — the host's own `SessionConfigOption`
 * (`apps/cli/src/agent/acp/sessionSettings/sessionSettingsState.ts`) hand-enumerates its fields and
 * does not carry it — so declaring it here would advertise an SDK field that is dropped before
 * publication. No ACP producer emits the rule today; align the two only alongside the corridor that
 * would actually carry it.
 */
export type AgentAcpModelOption = Readonly<{
  id: string;
  name: string;
  description?: string;
  category?: string;
  type: string;
  currentValue: string;
  options?: readonly Readonly<{ value: string; name: string; description?: string }>[];
  groups?: readonly Readonly<{ id: string; name: string; options: readonly Readonly<{ value: string; name: string; description?: string }>[] }>[];
}>;

export type AgentAcpModel = Readonly<{
  id: string;
  name: string;
  description?: string;
  contextWindowTokens?: number;
  modelOptions?: readonly AgentAcpModelOption[];
}>;

export type AgentAcpModelState = Readonly<{
  currentModelId: string;
  availableModels: readonly AgentAcpModel[];
}>;

export type AgentAcpModelControls = Readonly<{
  /** Native catalog provenance; this does not alter private active-model controls. */
  catalogConfidence?: DaemonProviderModelProjectionRowV1['confidence'];
  projectModel(rawModel: JsonValue, normalizedModel: AgentAcpModel): AgentAcpModel;
  projectModelState?(input: Readonly<{
    normalizedModelState: AgentAcpModelState;
  }>): AgentAcpModelState;
  projectModelId?(input: Readonly<{
    modelId: string;
    modelState: AgentAcpModelState | null;
  }>): string;
  resolveModelUpdate?(input: Readonly<{
    modelId: string;
    modelState: AgentAcpModelState | null;
  }>):
    | Readonly<{
        modelId: string;
        requestMeta?: Readonly<Record<string, JsonValue>>;
        /**
         * Advertised ACP config options the host applies after selecting `modelId`
         * through `session/set_config_option`, for a retired id that also encoded
         * one (for example an effort suffix). Admits that id as `modelId`.
         */
        configOptions?: Readonly<Record<string, string>>;
      }>
    | null
    | undefined;
  projectUpdate?(input: Readonly<{
    configId: string;
    value: AgentConfigurationScalar;
    currentModel: AgentAcpModel;
  }>):
    | Readonly<{
        modelId: string;
        requestMeta?: Readonly<Record<string, JsonValue>>;
      }>
    | null
    | undefined;
  projectSetModelResponse?(input: Readonly<{
    response: JsonValue;
    requestedModelId: string;
    requestMeta: Readonly<Record<string, JsonValue>> | null;
    targetModel: AgentAcpModel;
  }>): AgentAcpModel | null;
}>;

export type AgentAcpInFlightSteerDefinition = Readonly<{
  method: string;
  /** Optional native capability negotiation; false refuses delivery before a transport write. */
  isSupported?(agentCapabilities: JsonValue, initializeMetadata?: JsonValue): boolean;
  /** Return null when the native steer cannot represent this input; the host retains custody. */
  buildParams(input: Readonly<{
    providerSessionId: string;
    inputIds: readonly [string, ...string[]];
    input: AgentSessionInput;
    /** ACP text/image blocks projected and verified by the host before dispatch. */
    content: readonly JsonValue[];
  }>): JsonValue;
  /** Confirm the successful RPC reply. A dialect with delivery updates still needs a matching receipt. */
  isAccepted(response: JsonValue): boolean;
  /** A definite native refusal, safe for the host's existing retry/resend contract. */
  isRejected?(response: JsonValue): boolean;
  /** When declared, a successful RPC only queues the input. Project the exact input's final receipt from a Session update. */
  projectDeliveryUpdate?(request: JsonValue, update: JsonValue): 'accepted' | 'rejected' | null;
}>;

export type AgentAcpPromptUsageDefinition = Readonly<{
  projectPromptUsage(input: Readonly<{
    usage: JsonValue;
    promptResponse: JsonValue;
    /** Native completion evidence; present when the host settles a prompt response. */
    completion?: Readonly<{
      providerSessionId: string;
      env: Readonly<Record<string, string | undefined>>;
      signal: AbortSignal;
    }>;
  }>): JsonValue | null | Promise<JsonValue | null>;
}>;

/**
 * Native terminal evidence the ACP host would otherwise discard: a JSON-RPC request error before
 * the peer strips its `data`, or a prompt response's stop reason and `_meta` (null when absent) when
 * the turn ends (completed or refused). The projection returns only bounded facts; nothing else of
 * the payload is kept.
 */
export type AgentAcpTerminalEvidence =
  | Readonly<{ kind: 'request_error'; code: number | string | null; message: string; data: JsonValue | null }>
  | Readonly<{ kind: 'prompt_response'; stopReason: string; meta: JsonValue | null }>;

type AgentAcpElicitationPlanReview = Readonly<{
  plan: string;
  fieldId: string;
  startValue: string;
  reviseValue: string;
  incomplete?: Readonly<{ fullPlanLocation: 'agent_session_plan_file' }>;
}>;

export type AgentAcpRuntimeDefinition = Readonly<{
  /** Vendor wire codecs for this ACP connection's managed Session hooks. */
  managedHooks?: Readonly<{
    list: AgentAcpHookOperation<Readonly<{ providerSessionId: string }>, Awaited<ReturnType<ManagedSessionHooks['list']>>>;
    setEnabled?: AgentAcpHookOperation<
      Readonly<{ providerSessionId: string; hookId: string; enabled: boolean }>,
      Awaited<ReturnType<NonNullable<ManagedSessionHooks['setEnabled']>>>
    >;
  }>;
  /** Vendor hook configuration read through the Session's guarded file host. */
  managedHookFiles?: Readonly<{
    /** Workspace locations can require a Git worktree. User and managed locations still resolve without one. */
    workspaceRoot?: 'git_worktree' | 'git_worktree_or_cwd';
    /** Defaults to true for vendors that load hooks at startup. */
    restartRequired?: boolean;
    /** Cascading vendors return locations in highest-to-lowest precedence order. */
    booleanState?: Readonly<{ key: string; enabledValue: boolean; cascading?: true }>;
    /** `cwd` is the resolved workspace when requested. `launchCwd` is the Agent's actual launch directory. */
    locations(input: Readonly<{
      cwd: string; launchCwd?: string; env: Readonly<Record<string, string | undefined>>;
    }>): readonly ManagedAcpHookFileLocation[];
  }> & (
    | Readonly<{
        readDocument(document: PluginJsonValueV2, path: string): readonly ManagedAcpHookFileEntry[] | null;
        readTextDocument?: never;
      }>
    | Readonly<{
        readDocument?: never;
        /** An immutable inventory for a vendor-native text format such as TOML. */
        readTextDocument(text: string, path: string): readonly ManagedAcpHookFileEntry[] | null;
      }>
  );
  permissions?: Readonly<{
    /** Native child requests use the root session; the provider settles the requesting tool. */
    scope?: 'session';
    /** The root native Session can send a late child approval without a child identifier. */
    unattributedLateApproval?: true;
    /** Add provider-specific ACP response metadata when the host declines a tool without a person's refusal. */
    projectAutomaticRefusalMeta?(): Readonly<Record<string, string>>;
    /** Identify a native plan review and project its plan and explicit exit choice, if any. */
    projectPlanReview?(request: Readonly<{
      toolCall: Readonly<{
        toolCallId?: string | null;
        kind?: string | null;
        title?: string | null;
        content?: readonly unknown[] | null;
      }>;
      options: readonly Readonly<{ optionId: string; kind: string }>[];
    }>): Readonly<{ plan?: string; exitChoiceId?: string }> | null;
    /** Project an Agent form into its current plan review. Null preserves ordinary elicitation. */
    projectElicitationPlanReview?(form: Readonly<{
      message: string;
      requestedSchema: unknown;
      session?: Readonly<{
        providerSessionId: string;
        source: NonNullable<ReturnType<NonNullable<AgentSessionRuntime['describeExternalTranscriptSource']>>>;
      }>;
    }>): AgentAcpElicitationPlanReview | null | Promise<AgentAcpElicitationPlanReview | null>;
  }>;
  auth?: AgentAcpAuthenticationDefinition;
  parameterizedModelPicker?: boolean;
  modelConfigOptionId?: string;
  /** Native child wire declaration compiled by the host's shared ACP Session owner. */
  nativeChildActivity?: NonNullable<PluginAgentAcpDefinitionV2['nativeChildActivity']>;
  /** Forward explicit unlisted choices for native acceptance/refusal; inherited choices still use the advertised catalog. */
  allowExplicitUnlistedModels?: boolean;
  /**
   * Recognizes a model that only a Provider binding offers, or one the Agent took because the conversation's own is
   * gone. When the Agent reopens a conversation with one while neither a Provider nor a model is chosen, the host
   * selects the model the Agent gives a new conversation.
   */
  isProviderBindingModel?(modelId: string): boolean;
  /** That model, when the Agent names it as it starts. Without it the host opens an empty conversation to learn it. */
  readNewConversationModelId?(initializationMetadata: JsonValue): string | null;
  /** Ordered candidates require an advertised Session mode; no match refuses configuration, except that `default` keeps the Agent's own mode. */
  permissionModeMapping?: Readonly<Partial<Record<
    AgentPermissionIntent,
    string | readonly string[] | null
  >>>;
  /** A Plan mode that restores its previous mode on approval. Supply a fallback when the saved permission selects Plan itself. */
  planModeEntry?: Readonly<{ modeId: string; restoreFallbackModeId: string }>;
  /** Native approval mode when workspace writes require asking under Default. */
  workspaceAskModeId?: string;
  permissionModeArgv?: Readonly<{
    flag: string;
    map: Readonly<Partial<Record<AgentPermissionIntent, string | null>>>;
  }>;
  models?: AgentAcpModelControls;
  acceptsVerifiedImageInput?: true;
  timeouts?: AgentAcpTimeouts;
  toolNameInference?: AgentAcpToolNameInference;
  stderrRules?: AgentAcpStderrRules;
  toolNameResolver?: AgentAcpToolNameResolver;
  /** Native subagents whose tool activity the Agent streams into the parent Session. */
  subagentActivity?: Readonly<{
    /**
     * Called once per opened Session. The attribution sees every tool call and result; it returns the
     * subagent owning a call (and the parent call that launched it, when known), or null for the
     * parent's own calls. Attributed activity becomes that subagent's sidechain and never splits the
     * parent's reply; its native call ids must be unique across the parent and every subagent.
     */
    createToolCallAttribution(): (call: Readonly<{
      toolCallId: string;
      toolName: string;
      input: JsonValue | undefined;
      providerSessionId: string | null;
    }>) => Readonly<{ subagentId: string; launchToolCallId: string | null }> | null;
  }>;
  sanitizeToolUpdateContent?: AgentAcpToolUpdateContentSanitizer;
  toolUpdates?: AgentAcpToolUpdatePolicy;
  /** Native update codecs; the host owns tool accumulation, transcript replay and session lifecycle. */
  sessionUpdates?: Readonly<{
    /**
     * Interpret terminal assistant output and the peer's stop reason once per answer.
     * `providerSessionId` names the native session, for an Agent whose own store records the failure;
     * `turnText` is the whole turn's assistant output, across steers and tool calls. `stopReason`
     * is the normalized ACP reason when the peer answered. A failure whose
     * `details.turnFailureContinuation` is `true` is transient after the model had already answered:
     * the host continues the turn once with a continuation prompt (showing its retry state) instead of
     * failing it, and fails it normally if the continuation fails too.
     */
    projectOutputDiagnostic?(text: string, turn?: Readonly<{
      providerSessionId: string | null;
      turnText?: string;
      stopReason?: string;
      /** At least one chunk in the final segment carried a native message identifier. */
      hasNativeMessageId?: boolean;
      /** The host attributed a successful native tool result to this turn. */
      hasCompletedTool?: boolean;
      /** The host is running this turn on an Execution Run and owns its empty-answer decision. */
      isExecutionRun?: boolean;
    }>): PluginDiagnosticData | null;
    /**
     * Recognize one assistant chunk without a native message identifier as the Agent program's own notice.
     * The host keeps it out of the answer and shows it as a separate message in a Session.
     */
    isOutputNotice?(text: string): boolean;
    /** Recognize a native assistant update that belongs to the program's private bookkeeping. */
    isInternalAssistantUpdate?(update: unknown): boolean;
    /**
     * Recognize an interruption of the current assistant draft. The host passes either an untagged output notice
     * or an empty string with a live session_info_update. The next answer replaces the draft in the same segment.
     * For tagged answers with text notices, replacement starts with a different native message ID.
     */
    isInterruptedOutputNotice?(text: string, sessionUpdate?: unknown): boolean;
    /** Recognize one native error chunk that the host consumes as a failure when it is the final chunk of an end_turn answer. */
    projectOutputFailureNotice?(text: string, chunk?: Readonly<{
      providerSessionId: string | null;
      hasNativeMessageId: boolean;
      /** The host has accumulated no assistant text in the current segment before this chunk. */
      startsAssistantSegment?: boolean;
    }>): PluginDiagnosticData | null;
    /**
     * Interpret native terminal evidence (request error data, a prompt response's stop reason and
     * `_meta`); null keeps the host default. `providerSessionId` as for `projectOutputDiagnostic`.
     */
    projectTerminalEvidence?(evidence: AgentAcpTerminalEvidence, turn?: Readonly<{ providerSessionId: string | null }>): PluginDiagnosticData | null;
    /** Translate an Agent extension to ACP v1; null leaves an unknown reason unclassified. */
    projectStopReason?(stopReason: string): 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled' | null;
    /** Stop a native tool-launched child through the peer's own task identities. */
    nativeChildStop?: Readonly<{
      minimumAgentVersion: string;
      request(input: Readonly<{
        sessionId: string;
        launchToolCallId: string;
        requestExtension: AgentAcpHistorySession['requestExtension'];
        signal?: AbortSignal;
      }>): ReturnType<NonNullable<AgentSessionRuntime['controlNativeSubagent']>>;
    }>;
    /** Extract an ACP message chunk's vendor-native launch ID, if any. */
    readMessageLaunchToolCallId?(update: unknown): string | null;
    /** Identify a native background reply in the notification envelope for session-scoped publication. */
    readBackgroundReplyId?(notification: unknown, context?: Readonly<{ betweenPrompts: boolean }>): string | null;
    /** Identify the end of a reply named by `readBackgroundReplyId`, independently of the prompt RPC. */
    backgroundReplyCompletion?: Readonly<{
      methods: readonly string[];
      project(notification: JsonValue): Readonly<{ providerSessionId: string; messageId: string }> | null;
    }>;
    /** Decode native notifications that open or settle a distinct ACP child conversation. */
    childLifecycle?: Readonly<{
      methods: readonly string[];
      project(notification: JsonValue): Readonly<{
        parentSessionId: string;
        childSessionId: string;
      } & ({ status: 'running'; label: string; parentPromptId?: string } | { status: 'completed' | 'failed' | 'cancelled' })> | null;
    }>;
    /** Require a registered launch when the chunk's vendor ID can differ from its launch tool-call ID. */
    requireRegisteredMessageLaunch?: true;
    /** Decode a completed native launch's child text and, if exposed, the session ID for detached replay. */
    readCompletedChildReplay?(result: JsonValue): Readonly<{ providerSessionId?: string; text: string }> | null;
    /** Decode a tool update for an exact native delegation. Null leaves the tool alone. An empty array recognizes the delegation without observing a child yet. */
    projectToolChildObservations?(
      update: JsonValue,
      tool: Readonly<{ name: string; input: JsonValue | undefined }>,
    ): readonly AgentAcpToolChildObservation[] | null;
    project(update: JsonValue): Readonly<{
      toolMetadata?: Readonly<{
        internal?: boolean;
        /** Provider evidence for a native delegation tool or a tool executed by that child. */
        nativeSubagent?: Readonly<{ kind: 'launch' } | { kind: 'childTool'; launchToolCallId: string }>;
        /**
         * The Agent's own automatic review of this tool call: approved without asking, or escalated to
         * the user, with the review mode and the reason (`trigger`) when it names one. The host keeps it
         * on the tool call across later updates.
         */
        autoReview?: Readonly<{ decision: 'approved' | 'escalated'; mode?: string; trigger?: string }>;
        mcp?: Readonly<{ server: string; tool: string }>;
      }>;
      diagnostic?: PluginDiagnosticData;
      /** Correlated response retry evidence; null denotes observed recovery or an explicit clear. */
      retry?: Extract<AgentSessionRuntimeEvent, { kind: 'turn-progress' }>['retry'] | null;
    }> | null;
  }>;
  generatedMedia?: Readonly<{
    projectTerminalOutput(input: Readonly<{
      rawOutput: unknown;
      toolCallId: string;
      toolName: string;
    }>): readonly Readonly<{ rootPath: string; path: string }>[] | null;
  }>;
  delivery?: Readonly<
    | { steer?: AgentAcpInFlightSteerDefinition; steerByPrompt?: never }
    /** The vendor consumes a concurrent session/prompt as input to its running turn. */
    | { steer?: never; steerByPrompt: true }
  >;
  usage?: AgentAcpPromptUsageDefinition;
  history?: Readonly<{
    projectUserMessageProviderCheckpoint?(input: JsonValue): AgentSessionProviderCheckpoint | null;
    /** Project the native message ID from a live assistant update. The last assistant anchor wins within its turn. */
    projectAssistantMessageProviderCheckpoint?(input: JsonValue): AgentSessionProviderCheckpoint | null;
    projectPromptResponseProviderCheckpoint?(input: JsonValue): AgentSessionProviderCheckpoint | null;
    /** Project an exact turn anchor from a live ACP session_info_update. */
    projectSessionInfoProviderCheckpoint?(input: JsonValue): AgentSessionProviderCheckpoint | null;
    rewind?: AgentAcpRewindDefinition;
    fork?: Readonly<{
      kind?: never;
      methods: readonly [string, ...string[]];
      /** The peer requires the source to be resumed on this connection before forking. */
      resumeSource?: true;
      /** Omit to keep the historical support of an existing fork codec. */
      fromMessage?: false;
      /** Standard fork/load codec with an additional vendor capability for selected-turn targets. */
      supportsNegotiatedTarget?(agentCapabilities: JsonValue): boolean;
      /** Minimum version for an extension to honor a selected checkpoint. Tip forks are independent. */
      minimumTargetAgentVersion?: string;
      readRejection?(error: Readonly<{ code: number; data: unknown }>): 'source_unavailable' | 'target_unavailable' | null;
      buildParams(input: Readonly<{
        sourceProviderSessionId: string;
        sourceCwd: string;
        newCwd: string;
        providerCheckpoint?: AgentSessionProviderCheckpoint;
      }>): JsonValue;
      readProviderSessionId(response: JsonValue): string | null;
    } | {
      /** The standard ACP fork opens the child, using vendor metadata for a selected target. */
      kind: 'standardMetadata';
      minimumAgentVersion: string;
      buildTargetMetadata(checkpoint: AgentSessionProviderCheckpoint): Readonly<Record<string, JsonValue>> | null;
      readRejection?(error: Readonly<{ code: number; data: unknown }>): 'source_unavailable' | 'target_unavailable' | null;
    } | {
      /** A vendor operation returns a child ID for the composer to load over ACP. Latest uses ordinary ACP fork. */
      kind: 'selectedOperation';
      minimumAgentVersion: string;
      /** Native store selectors copied from the finalized ACP launch for this operation. */
      launchEnvironmentKeys: readonly string[];
      requestSelected(input: Readonly<{
        sourceProviderSessionId: string;
        sourceCwd: string;
        newCwd: string;
        providerCheckpoint: AgentSessionProviderCheckpoint;
        environment: Readonly<Record<string, string>>;
        signal: AbortSignal;
        nativeLaunch?: AgentNativeLaunchQualifier;
      }>): Promise<string>;
    }>;
    /** Fork through a vendor process, then open the returned child over ACP. */
    forkCommand?: Readonly<{
      childSessionMethod: 'load' | 'resume';
      buildArgs(sourceProviderSessionId: string): readonly string[];
      readProviderSessionId(response: JsonValue, sourceProviderSessionId: string): string | null;
    } & (
      | { kind: 'jsonOutput'; isSourceUnavailable?(response: JsonValue): boolean }
      | {
          kind: 'jsonStream';
          request: Readonly<Record<string, JsonValue>>;
          isSourceUnavailable?(stderr: string, sourceProviderSessionId: string): boolean;
        }
      | {
          kind: 'contentLengthJsonRpc';
          method: string;
          buildParams(sourceProviderSessionId: string): JsonValue;
          isSourceUnavailable?(error: unknown, sourceProviderSessionId: string): boolean;
          /** Resolve an exact checkpoint in the native store. Null refuses before the command starts. */
          selectedTarget?: Readonly<{
            minimumAgentVersion: string;
            launchEnvironmentKeys: readonly string[];
            prepare(input: Readonly<{
              sourceProviderSessionId: string;
              providerCheckpoint: AgentSessionProviderCheckpoint;
              environment: Readonly<Record<string, string>>;
              signal: AbortSignal;
            }>): Promise<Readonly<{
              params: Readonly<Record<string, JsonValue>>;
              isUnavailable?(error: unknown): boolean;
            }> | null>;
          }>;
        }
    )>;
    createConversationRollback?(
      session: AgentAcpHistorySession,
    ): AgentSessionConversationRollbackControl;
  }>;
  mcp: AgentAcpMcpInputPolicy;
  skills?: Readonly<{ sessionDelivery: PluginAgentAcpSkillsSessionDeliveryV2 }>;
}>;

export interface AgentAcpRuntimeComposer {
  open(
    request: AgentSessionOpenRequest,
    options: AgentAcpRuntimeOptions,
  ): Promise<AgentSessionRuntime>;
  /** Versioned ACP conversation for a truthful detached Run; the host submits input after watch. */
  openExecutionRunConversationV1?(
    request: AgentExecutionRunOpenRequest,
    options: AgentAcpRuntimeOptions,
  ): Promise<AgentExecutionRunConversationRuntimeV1>;
}

export interface AgentRuntimeProtocolComposers {
  readonly acp: AgentAcpRuntimeComposer;
}
