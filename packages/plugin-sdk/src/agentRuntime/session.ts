import { type RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import type {
  AgentSessionCapabilitySupportLevel,
  AttachSessionMetadataV1,
  RuntimeCapabilities,
  TerminalHostHandle,
} from '@happier-dev/agents';
import type { AgentTerminalLaunchPlan, AgentTerminalLaunchRequest } from './surfaces.js';
import type { ProviderModelDescriptorV1 } from '@happier-dev/protocol/models/descriptor';
import type { NativeSubagentControlRequestV1, NativeSubagentControlResultV1 } from '@happier-dev/protocol/sessions/subagents';
import type { SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol/teams';
import type { MANAGED_SESSION_HOOKS_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { PluginDevLoopActionInputById, PluginDevLoopActionResultById } from '../actions/dtos/pluginDevLoopActionDtos.generated.js';
import type { AgentSessionCatalogChangedEventV1, AgentSessionIdleCompactionPreferenceV1, AgentUsageObservedPayloadV1, AssistantMessagePhaseV1 } from './sessionProtocolTypes.js';
export type { AgentSessionIdleCompactionPreferenceV1 } from './sessionProtocolTypes.js';

import type { AgentSessionRuntimeEventV1 as ProtocolAgentSessionRuntimeEventV1, AgentSessionRuntimeRetryV1 } from '@happier-dev/protocol/runtime/agentSessionV1';
import type { AgentPermissionIntentV1 } from '../services/sessions.js';
import type { JsonValue, PluginJsonSchema } from '../identity.js';
import type { Disposable } from '../lifecycle.js';
import type { PluginDiagnosticData } from '../diagnostics.js';
import type { AgentSessionConversationRollbackControl, AgentSessionGoalControl, AgentSessionUsageLimitRecoveryControl } from './controls.js';
import type { AgentExecutionRunConversationSendOptionsV1 } from './executionRun.js';
import type { AgentSessionModelOption } from './context.js';
import type { AgentExternalSessionSource } from '../externalSessions.js';

export type {
  AgentSessionCompactionCapability,
  AgentSessionCompactionIdleCapability,
  PluginAgentSessionCompactionCapabilityV2,
} from './sessionProtocolTypes.js';

type ManagedSessionHookActionInput = PluginDevLoopActionInputById[typeof MANAGED_SESSION_HOOKS_ACTION_ID_V1];
type ManagedSessionHookActionResult = PluginDevLoopActionResultById[typeof MANAGED_SESSION_HOOKS_ACTION_ID_V1];
type ManagedSessionHookFailure = Extract<ManagedSessionHookActionResult, { ok: false }>;
type ManagedSessionHookInventoryRow = Extract<ManagedSessionHookActionResult, { operation: 'list' }>['hooks'][number];
type ManagedSessionHookToggleInput = Omit<Extract<ManagedSessionHookActionInput, { operation: 'set_enabled' }>, 'sessionId'>;

/** Agent-owned runtime identity carried across host-owned session lifecycle. */
export type RuntimeDescriptorV1 = Readonly<{
  v: 1;
  agentId: string;
  agent: Readonly<Record<string, unknown>>;
} & Record<string, unknown>>;

export type AgentSessionConnectedAccountSelection = Readonly<{
  purpose: string;
  /** Credential-free service classification from successful admitted materialization. */
  usageAccountScope?: 'personal' | 'workspace' | 'unknown';
  /**
   * Host admission's consent to read the selected account's provider status for
   * a service that declares `accountStatusConsent`. Absent means no consent.
   */
  accountStatusConsented?: true;
  account: Readonly<{
    service: Readonly<{
      pluginId: string;
      localId: string;
    }>;
    accountId: string;
  }>;
}>;

export type TimestampedAgentValue<T> = Readonly<{
  value: T;
  updatedAtMs: number;
}>;

export type AgentLaunchEnvironment = Readonly<{
  values: Readonly<Record<string, string>>;
  unset: readonly string[];
}>;

/** Names the Agent's own Session to a `happier` command in the Agent's shell. A path, never a key. */
export const AGENT_SESSION_MCP_CONTEXT_FILE_ENV = 'HAPPIER_SESSION_MCP_CONTEXT_FILE';

/** Private launch data is excluded from MCP configs serialized for other Agent transports. */
export const agentSessionMcpStreamableHttp = Symbol.for('happier.agentSessionMcpStreamableHttp');

export type AgentSessionMcpLaunchConfig = Readonly<{
  /** Put this header only in private launch configuration. Never log or persist the credential. */
  [agentSessionMcpStreamableHttp]?: Readonly<{ url: string; authorization: string }>;
  command: string;
  /** Host-filtered real tool catalog; an empty list exposes no tools. */
  enabledTools?: readonly string[];
  args?: readonly string[];
  env?: Readonly<Record<string, string>>;
}>;

/**
 * Public structural projection of the Protocol-owned Provider binding.
 * Validation, materialization, and Provider lifecycle remain Protocol/host
 * responsibilities through the canonical schema binding.
 */
/**
 * The authorized upstream this binding points the Agent at, and whether the
 * binding supplies its own runtime credential. An Agent runtime uses both to
 * decide whether its inherited on-disk identity would otherwise answer for a
 * route the user selected as a model source. `normalizedUrl` is null only for
 * a managed-local deployment, which always mints its own runtime credential.
 */
export type AgentSessionProviderBindingUpstream = Readonly<{
  /**
   * The wire protocol the upstream speaks. Protocol keeps a bundled literal
   * union purely for editor completion; the contract is deliberately open,
   * because an installed Provider or Agent plugin contributes its own
   * identifier, so the declaration-neutral projection is the string it admits.
   */
  protocol: string;
  normalizedUrl: string | null;
  credential: 'none' | 'apiKey';
}>;

/**
 * Declaration-neutral structural projection of the Account's resolved provider
 * sharing policy. `packages/protocol` remains the settings owner and validator;
 * `projections.ts` republishes this exact shape under the canonical name and
 * the projection test holds the two declarations equal.
 */
export type AgentConnectedServicesProviderStateSharingPolicy = Readonly<{
  configMode: 'linked' | 'copied' | 'isolated';
  stateMode: 'isolated' | 'shared';
}>;

export type AgentSessionProviderBinding = Readonly<{
  upstream: AgentSessionProviderBindingUpstream;
  model: ProviderModelDescriptorV1;
  materialization:
    | Readonly<{ v: 1; kind: 'spawnEnv'; nativeSignInStandInEnvKeys?: readonly string[] }>
    | Readonly<{
        v: 1;
        kind: 'engineConfig';
        engineConfig: Readonly<Record<string, JsonValue>>;
      }>
    | Readonly<{
        v: 1;
        kind: 'configFile';
        rootPath: string;
        relativePaths: readonly string[];
      }>;
}> & (
  | Readonly<{ connectionId: string; source?: never }>
  | Readonly<{
      connectionId?: never;
      source: Readonly<{
        kind: 'team_resource';
        resourceId: string;
        resourceRevision: number;
        /** Default supplied by the admitted broker for an omitted Agent option. */
        reasoningEffortDefault?: string;
        /** Effective effort for the first native configuration of an admitted Direct binding. */
        reasoningEffortAtAdmission?: string;
      }> | Readonly<{ kind: 'connected_account';
        purpose: Readonly<{ consumer: Readonly<{ pluginId: string; localId: string }>; purpose: string }>;
        account: Readonly<{ service: Readonly<{ pluginId: string; localId: string }>; accountId: string }>;
      }>;
    }>
);

export type AgentSessionProviderCheckpoint = JsonValue;

export type AgentSessionRuntimeCapabilitySupportLevel = AgentSessionCapabilitySupportLevel;

/**
 * Live, Agent-authored capability facts for the concrete runtime opened for a
 * Session. The host publishes these facts through its canonical runtime
 * capability channel so later lifecycle decisions do not infer them from an
 * Agent id.
 */
export type AgentSessionRuntimeCapabilities = RuntimeCapabilities;

/**
 * Public declaration projection of the Protocol-owned runtime event union.
 * The Protocol schema remains the sole validation and semantic owner; this
 * structural SDK declaration keeps external author closures independent from
 * the host-private Protocol package.
 */
export type AgentSessionRuntimeEvent =
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'connected-account-identity-observed';
      service: Readonly<{ pluginId: string; localId: string }>;
      nativeSessionId: string;
      providerOrganizationId: string | null;
      observedAtMs: number;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'config-options';
      configOptions: readonly AgentSessionModelOption[];
      modelConfigOptionId?: string;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'input-accepted';
      inputIds: [string, ...string[]];
      delivery:
        | Readonly<{ kind: 'newTurn'; turnId: string }>
        | Readonly<{ kind: 'followUp'; turnId: string }>
        | Readonly<{ kind: 'steer'; turnId: string }>;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'input-rejected';
      inputIds: [string, ...string[]];
      diagnostic: PluginDiagnosticData;
      retryable: boolean;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'input-custody-unknown';
      inputIds: [string, ...string[]];
      issue: PluginDiagnosticData;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'input-delivery-failed';
      inputIds: [string, ...string[]];
      delivery:
        | Readonly<{ kind: 'newTurn'; turnId: string }>
        | Readonly<{ kind: 'followUp'; turnId: string }>;
      issue: PluginDiagnosticData;
      duplicateRisk: 'possible' | 'likely' | 'unknown';
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'provider-session-id';
      providerSessionId: string;
      /** The resumed conversation that went on under the new id when this Session opened. */
      replacesProviderSessionId?: string;
      nativeSessionLogPath?: string;
    }>
  | Readonly<AgentSessionCatalogChangedEventV1>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'available-commands';
      commands: Array<Readonly<{
        name: string;
        description?: string;
      }>>;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'provider-continuation-registered';
      continuationId: string;
      parentTurnId: string;
      parentToolCallId: string;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'provider-continuation-released';
      continuationId: string;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'provider-tool-contexts-released';
      parentTurnId: string;
      toolCallIds: string[];
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      turnId: string;
      agentTurnId?: string;
      kind: 'turn-start';
      startedBy: 'host' | 'provider';
      /** A provider-observed autonomous wake, such as a completed background task. */
      providerWake?: true;
      causedByTurnId?: string;
      /** Host-stamped Queue localId; native Agent declarations cannot supply this proof. */
      startingInputId?: string;
      continuationId?: string;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      turnId: string;
      agentTurnId?: string;
      kind: 'turn-permission-observed';
      runningPermissionMode: AgentPermissionIntentV1;
      selectedPermissionMode: AgentPermissionIntentV1;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      turnId: string;
      agentTurnId?: string;
      kind: 'turn-progress';
      /** Correlated nonterminal retry evidence; omission denotes real progress. */
      retry?: Readonly<AgentSessionRuntimeRetryV1>;
      /** Set once the Agent has proof that text a person typed in its own terminal started this turn. Never for text the host put there. */
      typedInTerminal?: true;
    }>
  | (Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      turnId: string;
      agentTurnId?: string;
    }> & Readonly<{
      kind: 'turn-agent-id-observed';
      agentTurnId: string;
    }>)
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      turnId: string;
      agentTurnId?: string;
      kind: 'turn-complete';
      /** Exact foreground answers left open when the provider accepted another input. */
      interruptedAnswerMessageIds?: string[];
      /** Native terminal evidence that generation reached the provider's limit. */
      lengthStop?: PluginDiagnosticData;
    } & Pick<Extract<ProtocolAgentSessionRuntimeEventV1, { kind: 'turn-complete' }>, 'effectiveSpeed'>>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      turnId: string;
      agentTurnId?: string;
      kind: 'turn-failed';
      diagnostic: PluginDiagnosticData;
    } & Pick<Extract<ProtocolAgentSessionRuntimeEventV1, { kind: 'turn-failed' }>, 'effectiveSpeed'>>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      turnId: string;
      agentTurnId?: string;
      kind: 'turn-cancelled';
      cause:
        | 'user'
        | 'hostShutdown'
        | 'sessionDispose'
        | 'runtimeRecovery'
        | 'providerCancelled'
        | 'providerInterrupted'
        | 'unknown';
      diagnostic?: PluginDiagnosticData;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'runtime-ended';
      cause: 'providerEnded' | 'connectionLost' | 'processExited' | 'protocolError' | 'unknown';
      retryable: boolean;
      diagnostic?: PluginDiagnosticData;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      turnId: string;
      agentTurnId?: string;
      kind: 'mcp-tool-usage';
      /** Native final-result queue count; null/absent means unobserved. */
      queuedTurnCount?: number | null;
      window: Readonly<{ startMs: number; endMs: number }>;
      coverage: 'complete' | 'partial';
      servers: Array<Readonly<{
        serverName: string;
        toolCallCount: number;
        schemaBytes: number | null;
      }>>;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      turnId: string;
      agentTurnId?: string;
      kind: 'skill-usage';
      skills: Array<Readonly<{ name: string; path?: string }>>;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      /**
       * The host-admitted turn proven to own this output. Omit for Session-scoped,
       * historical, replayed or late output; never infer it from the current turn.
       * Without this identity, the output cannot become foreground Run output.
       */
      turnId?: string;
      agentTurnId?: string;
      kind: 'message-delta';
      /** Stable transcript identity, shared with the committed message when the Agent supplies it. */
      messageId?: string;
      channel: 'assistant' | 'reasoning';
      text: string;
      /** Agent-provided assistant message phase. Settlement is reported by the turn lifecycle. */
      phase?: AssistantMessagePhaseV1;
      /** Sidechain output is Session scoped, even when an originating host turn is known. */
      sidechainId?: string;
    } & Pick<Extract<ProtocolAgentSessionRuntimeEventV1, { kind: 'message-delta' }>, 'streamMessageId'>>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'transcript-message-retracted';
      turnId: string;
      agentTurnId?: string;
      /** The native messages the Agent explicitly withdrew from this turn. */
      messageIds: string[];
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      /** Omit for Session output that does not belong to a foreground host turn. */
      turnId?: string;
      agentTurnId?: string;
      kind: 'tool-call';
      toolCallId: string;
      toolName: string;
      input: JsonValue;
      sidechainId?: string;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      /** Omit for Session output that does not belong to a foreground host turn. */
      turnId?: string;
      agentTurnId?: string;
      kind: 'tool-progress';
      toolCallId: string;
      progress: JsonValue;
      sidechainId?: string;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      /** Omit for Session output that does not belong to a foreground host turn. */
      turnId?: string;
      agentTurnId?: string;
      kind: 'tool-result';
      toolCallId: string;
      output: JsonValue;
      isError?: boolean;
      sidechainId?: string;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'transcript-message-committed';
      messageId: string;
      role: 'user' | 'assistant' | 'reasoning';
      text: string;
      phase?: AssistantMessagePhaseV1;
      /** User-only opaque native content. Retained as data, never host authority or rendered markup. */
      nativeContent?: JsonValue[];
      /**
       * The host-admitted turn proven to own this output. Omit for Session-scoped,
       * historical, replayed or late output; never infer it from the current turn.
       * Without this identity, the output cannot become a foreground Run snapshot.
       */
      turnId?: string;
      /** Sidechain output is Session scoped, even when an originating host turn is known. */
      sidechainId?: string;
      /**
       * Session-scoped assistant-channel text another agent delivered into this conversation
       * (a teammate message or a subagent hand-back). It is never the Agent's own reply.
       */
      peer?: Readonly<{ name: string | null; handback: boolean }>;
    } & Pick<Extract<ProtocolAgentSessionRuntimeEventV1, { kind: 'transcript-message-committed' }>, 'streamMessageId'>>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      /** Omit for Session output that does not belong to a foreground host turn. */
      turnId?: string;
      agentTurnId?: string;
      kind: 'file-edit';
      editId: string;
      path: string;
      description?: string;
      diff?: string;
      oldContent?: string;
      newContent?: string;
      sidechainId?: string;
    }>
  | Readonly<AgentUsageObservedPayloadV1 & {
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
    }>
  | Readonly<Extract<ProtocolAgentSessionRuntimeEventV1, { kind: 'turn-rollback-boundary' }>>
  | Readonly<Extract<ProtocolAgentSessionRuntimeEventV1, { kind: 'runtime-activity-snapshot' }>>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'context-compaction';
      compactionId: string;
      turnId?: string;
      trigger: 'manual' | 'idle' | 'automatic' | 'threshold' | 'overflow' | 'unknown';
      retryAttempt?: number;
      phase: 'started';
      tokenCountBefore?: number;
      tokenCountSource?: 'providerReported' | 'providerEstimated' | 'derivedEstimate';
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'context-compaction';
      compactionId: string;
      turnId?: string;
      trigger: 'manual' | 'idle' | 'automatic' | 'threshold' | 'overflow' | 'unknown';
      retryAttempt?: number;
      phase: 'progress';
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'context-compaction';
      compactionId: string;
      turnId?: string;
      trigger: 'manual' | 'idle' | 'automatic' | 'threshold' | 'overflow' | 'unknown';
      retryAttempt?: number;
      phase: 'completed';
      tokenCountBefore?: number;
      tokenCountAfter?: number;
      tokenCountSource?: 'providerReported' | 'providerEstimated' | 'derivedEstimate';
      continuation?: 'paused';
      pauseReason?: 'agentIdleAfterCompaction';
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'context-compaction';
      compactionId: string;
      turnId?: string;
      trigger: 'manual' | 'idle' | 'automatic' | 'threshold' | 'overflow' | 'unknown';
      retryAttempt?: number;
      phase: 'failed';
      diagnostic: PluginDiagnosticData;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'context-compaction';
      compactionId: string;
      turnId?: string;
      trigger: 'manual' | 'idle' | 'automatic' | 'threshold' | 'overflow' | 'unknown';
      retryAttempt?: number;
      phase: 'cancelled';
      diagnostic?: PluginDiagnosticData;
    }>
  | Readonly<{
      sequence: number;
      sessionId: string;
      emittedAtMs: number;
      kind: 'context-compaction';
      compactionId: string;
      turnId?: string;
      trigger: 'manual' | 'idle' | 'automatic' | 'threshold' | 'overflow' | 'unknown';
      retryAttempt?: number;
      phase: 'outcomeUnknown';
      diagnostic: PluginDiagnosticData;
    }>;

type SourceDerivedRuntimeEvent = Extract<AgentSessionRuntimeEvent,
  { kind: 'tool-result' | 'transcript-message-committed' } | { kind: 'context-compaction'; phase: 'completed' }>;

/** A native historical fact with its original source timestamp and no live Turn ownership. */
export type AgentHistoricalSourceTranscriptEvent = {
  [Event in SourceDerivedRuntimeEvent as Event['kind']]: Omit<Event, 'sessionId' | 'sequence' | 'turnId' | 'agentTurnId'>;
}[SourceDerivedRuntimeEvent['kind']];

export type AgentSourceTranscriptObservation = Readonly<{
  providerSessionId: string;
  sourceId: string;
  row: JsonValue;
  phase?: 'initial_replay';
  /** Resolves once the host has taken durable custody of a derived historical fact. */
  publishHistorical?: (event: AgentHistoricalSourceTranscriptEvent) => Promise<void>;
}>;

export type AgentSessionRuntimeAuthApplyRequest = Readonly<{
  serviceId: string;
  reason?:
    | 'usage_limit'
    | 'same_provider_account_exhausted'
    | 'soft_threshold'
    | 'manual'
    | 'diagnostic';
  expected?: Readonly<{
    profileId?: string;
    groupId?: string;
    generation?: string | number;
    credentialRevision?: string;
  }>;
  authGeneration: Readonly<Record<string, JsonValue>>;
}>;

export type AgentSessionRuntimeAuthApplyResult =
  | Readonly<{
      ok: true;
      appliedVia: string;
      activeAccountId?: string;
      verification?: Readonly<{
        activeAccountId?: string;
        providerAccountId?: string;
        proofStrength?: 'exact' | 'diagnostic' | 'none' | 'unknown';
        source?: string;
        generationApplication?: Readonly<{
          serviceId: string;
          groupId: string;
          profileId: string;
          generation: string | number;
          credentialRevision?: string;
          credentialFingerprint?: string;
        }>;
      }>;
      durability?: Readonly<{
        persisted: boolean;
        errorCode?: string;
      }>;
    }>
  | Readonly<{
      ok: false;
      error: string;
      errorCode?: string;
      appliedVia?: string;
      activeAccountId?: string;
      recovery?: string;
      verification?: Readonly<{
        activeAccountId?: string;
        providerAccountId?: string;
        proofStrength?: 'exact' | 'diagnostic' | 'none' | 'unknown';
        source?: string;
        generationApplication?: Readonly<{
          serviceId: string;
          groupId: string;
          profileId: string;
          generation: string | number;
          credentialRevision?: string;
          credentialFingerprint?: string;
        }>;
      }>;
      durability?: Readonly<{
        persisted: boolean;
        errorCode?: string;
      }>;
    }>;

export type AgentSessionRuntimeAuthIdentityRequest = Readonly<{
  serviceId: string;
  reason?:
    | 'same_provider_account_exhausted'
    | 'soft_threshold'
    | 'diagnostic'
    | 'usage_limit'
    | 'manual';
  requireExactProof?: boolean;
  expected?: Readonly<{
    profileId?: string;
    groupId?: string;
    generation?: string | number;
    credentialRevision?: string;
  }>;
}>;

export type AgentSessionRuntimeAuthIdentityResult =
  | Readonly<{
      ok: true;
      serviceId: string;
      identity: Readonly<{
        strategy: 'provider_account_id' | 'shared_group_auth_surface' | 'none';
        proofStrength: 'exact' | 'diagnostic' | 'none' | 'unknown';
        providerAccountId?: string;
        sharedAuthSurfaceId?: string;
        accountLabel?: string;
        source?: string;
      }>;
      runtime?: Readonly<{
        safeToProbe?: boolean;
        safeToApply?: boolean;
        inProviderTurn?: boolean;
        profileId?: string;
        groupId?: string;
        generation?: string | number;
        credentialRevision?: string;
      }>;
    }>
  | Readonly<{
      ok: false;
      error: string;
      errorCode?: string;
    }>;

export type AgentSessionRuntimeAuthControl = Readonly<{
  apply(request: AgentSessionRuntimeAuthApplyRequest): Promise<AgentSessionRuntimeAuthApplyResult>;
  readIdentity(
    request: AgentSessionRuntimeAuthIdentityRequest,
  ): Promise<AgentSessionRuntimeAuthIdentityResult>;
}>;

export type AgentConfigurationScalar = string | number | boolean | null;
export type AgentPermissionIntent = 'default' | 'read-only' | 'safe-yolo' | 'yolo' | 'plan';

export type AgentSessionConfigurationSnapshot = Readonly<{
  allowedTools?: readonly string[];
  unlistedTools?: 'ask' | 'deny';
  mode: TimestampedAgentValue<string | null>;
  model: TimestampedAgentValue<string | null> & Readonly<{
    /** Omission is unqualified inherited state, never evidence of an explicit choice. */
    selectionSource?: 'explicit' | 'inherited';
  }>;
  permissionIntent: TimestampedAgentValue<AgentPermissionIntent | null>;
  /** Host-resolved role restriction. An Agent that cannot enforce deny must refuse before effects. */
  workspaceWrites?: RoleWorkspaceWritesV1;
  /** Resolved native sandbox choice, independent of permission intent and approval policy. */
  nativeSandbox?: 'on' | 'off';
  options: Readonly<Record<string, TimestampedAgentValue<AgentConfigurationScalar>>>;
}>;

export type AgentSessionStartupInstructions = Readonly<{
  // Unsupported installed native transports reject before effects with PluginError
  // code 'agent_session_startup_instructions_unsupported'; the host owns prefix fallback.
  v: 1;
  id: string;
  revision: number;
  instructions: string;
}>;

export type AgentSessionSkillDelivery = Readonly<{
  /** Host-owned, read-only to the Agent; the host deletes this root at runner exit.
   * .claude-plugin/plugin.json declares name "happier"; skills/<source folder>/SKILL.md includes supporting files. */
  pluginRoot: string;
  /** The skills directory inside pluginRoot. */
  skillsRoot: string;
  /** directory is the materializer-admitted absolute skill folder; never derive it from name. */
  items: readonly Readonly<{ name: string; skillId: string; digest: string; directory: string }>[];
  /** Native SKILL.md paths, supplied only when nativeDisable is supported. */
  nativeDisables: readonly Readonly<{ name: string; path: string }>[];
}>;

export type AgentSessionMcpToolPolicy = Readonly<{
  unlisted: 'allow' | 'ask' | 'deny';
  tools: Readonly<Record<string, 'off' | 'allow' | 'ask' | 'deny'>>;
}>;

export type AgentSessionOpenRequest =
  Readonly<{
    sessionId: string;
    cwd: string;
    /** Informational host directory classification; absence means path, not filesystem authority. */
    sessionDirectoryKind?: 'path' | 'managed';
    /** Conversation carriers omit project instructions and automatic skill catalogs.
     * Advisory prompt delivery only; omission preserves the Agent's coding defaults. */
    promptProfile?: 'conversation';
    /** The host's own text task. The empty tool list requests plain text. Without the mark,
     * providers must enforce the requested tool limit. True marks a short task whose native thread
     * may be ephemeral; 'retained' keeps the normal conversation lifetime and continuation. */
    backgroundTask?: true | 'retained';
    /** Machine-local arguments authored for this Session's native CLI. Treat values as private launch data. */
    nativeArgs?: readonly string[];
    launchEnvironment?: AgentLaunchEnvironment;
    /** Agent-owned runtime identity, interpreted only by the target Agent. */
    runtimeDescriptorV1?: RuntimeDescriptorV1;
    configuration?: AgentSessionConfigurationSnapshot;
    /** The host is restoring the saved model of an existing conversation. */
    restoreSavedModel?: true;
    /** Host-admitted Machine policy for native mode selection at launch, when supplied by the host. */
    machineAllowedPermissionIntents?: readonly AgentPermissionIntent[];
    /** Immutable host preference, supplied only to a runtime declaring native idle compaction. */
    idleCompaction?: AgentSessionIdleCompactionPreferenceV1;
    connectedAccounts?: readonly AgentSessionConnectedAccountSelection[];
    /** Host-applied model-source selection for a Run opened as a native Session conversation. */
    runnerConnectedAccountPurposes?: readonly string[];
    mcpServers?: Readonly<Record<string, AgentSessionMcpLaunchConfig>>;
    /** Host-resolved startup failure policy; optional servers may be skipped. */
    mcpServersStrictMode?: boolean;
    mcpToolPolicy?: Readonly<Record<string, AgentSessionMcpToolPolicy>>;
    /** In-process host functions; transport delivery grants no Action admission or authority. */
    functionTools?: readonly Readonly<{
      name: string;
      description: string;
      inputSchema: JsonValue;
      call(input: JsonValue, context?: Readonly<{ callId: string }>): Promise<JsonValue>;
    }>[];
    skills?: AgentSessionSkillDelivery;
    providerBinding?: AgentSessionProviderBinding;
    /** Admitted delivery for the selected Team binding of this in-process launch. */
    providerBindingDeliveryMode?: Extract<SessionTeamCredentialBindingIntentV1, { resourceId: string }>['deliveryMode'];
    /**
     * The account's resolved provider state-sharing policy for this Agent, as
     * decided by the canonical settings owner
     * (`resolveConnectedServicesProviderStateSharingPolicyV1`). An Agent that
     * materializes its own launch-time home reads the user's choice here
     * instead of deciding sharing for itself; the host resolves it, the
     * Agent's `ConnectedServiceStateSharingDescriptor` says which entries the
     * mode governs.
     */
    stateSharing?: AgentConnectedServicesProviderStateSharingPolicy;
  }> & (
    | Readonly<{
        kind: 'create';
        startupInstructions?: AgentSessionStartupInstructions;
      }>
    | Readonly<{
        kind: 'resume';
        providerSessionId: string;
        /**
         * The host found the exact machine-local cross-agent return record.
         * The provider must not publish an alternate resumed identity.
         */
        strictNativeResumeIdentity?: boolean;
        /** The exact machine-local transcript source retained by the host for this native identity.
         * An Agent may use it to qualify an eager missing-state refusal. */
        retainedNativeTranscriptSource?: AgentExternalSessionSource;
        startupInstructions?: AgentSessionStartupInstructions;
      }>
    | Readonly<{
        kind: 'fork';
        source: Readonly<{
          sessionId: string;
          providerSessionId: string;
          cwd: string;
          target?: Readonly<{
            turnId: string;
            providerCheckpoint: AgentSessionProviderCheckpoint;
          }>;
        }>;
      }>
  );

export type AgentSessionInput = Readonly<{
  text: string;
  structuredInput?: JsonValue;
  /** Optional native response shaping; unsupported transports retain prompt-based output. */
  outputSchema?: PluginJsonSchema;
}>;

export type AgentSessionSendRequest = {
  inputIds: [string, ...string[]];
  input: {
    text: string;
    structuredInput?: JsonValue;
    outputSchema?: PluginJsonSchema;
  };
  delivery:
    | { kind: 'newTurn'; turnId: string }
    | { kind: 'steer'; turnId: string }
    | { kind: 'followUp'; turnId: string; afterTurnId: string };
  /** Explicit Session steer. Omit to use the Agent's ordinary tool boundary. */
  steerTiming?: 'immediate';
  /** Host-verified present Session owner for this exact native Pending input. */
  verifiedPresentOwner?: true;
  causalPermissionAuthority?: {
    kind: 'admittedSessionInputV1';
    admittedPermissionCeiling: AgentPermissionIntent;
    sourceAuthority?: {
      kind: 'mediatedExternal';
      mediatorPluginId: string;
      sourceRef: string;
      sourceRevisionOrEpoch: string;
      admittedPermissionCeiling: AgentPermissionIntent;
      remoteApprovalMaxScope: 'off' | 'request' | 'session';
    };
  };
};

export type AgentSessionSendResult =
  | Readonly<{ status: 'admitted' }>
  | Readonly<{
      status: 'rejected' | 'unavailable' | 'unsupported';
      diagnostic: PluginDiagnosticData;
      retryable: boolean;
    }>;

export type AgentSessionCancelResult =
  | Readonly<{
      status: 'requested';
      turnId: string;
      /** The vendor acknowledged the Stop for this turn. Its final outcome may still be pending. */
      providerStopAccepted?: true;
      /** This adapter will publish the terminal outcome itself, including if observation ends without a vendor result. */
      outcomeReportedByRuntime?: true;
    }>
  | Readonly<{
      status: 'notRunning' | 'unavailable' | 'unsupported';
      diagnostic?: PluginDiagnosticData;
    }>;

export type AgentSessionConfigurationUpdate = AgentSessionConfigurationSnapshot & Readonly<{
  providerBinding?: AgentSessionProviderBinding;
  mcpToolPolicy?: Readonly<Record<string, AgentSessionMcpToolPolicy>>;
}>;

export type AgentSessionConfigurationResult =
  | Readonly<{ status: 'applied' | 'deferred'; changed: readonly string[] }>
  | Readonly<{
      status: 'rejected' | 'unavailable' | 'unsupported';
      diagnostic: PluginDiagnosticData;
    }>;

export type AgentSessionCompactRequest = {
  compactionId: string;
  trigger: 'manual' | 'idle';
  instructions?: string;
};

export type AgentSessionCompactResult =
  | Readonly<{ status: 'admitted' }>
  | Readonly<{
      status: 'rejected' | 'unavailable' | 'unsupported';
      diagnostic: PluginDiagnosticData;
      retryable: boolean;
    }>;

export type AgentSessionDisposeReason =
  | 'session_closed'
  | 'plugin_deactivated'
  | 'host_shutdown'
  | 'runtime_recovery';

export interface AgentSessionRuntime extends Disposable {
  dispose(reason?: AgentSessionDisposeReason): void | Promise<void>;
  /** The saved model was absent from the opened Agent's catalog. */
  readonly unavailableSavedModel?: Readonly<{ requestedModelId: string; activeModelId: string }>;
  /** Settles a launch already started by open. The host awaits it before admitting a replacement. */
  awaitEagerStartup?(): Promise<void>;
  /** Confirms that this resume failed because the Agent's persisted conversation is missing. */
  confirmsMissingNativeState?(): Promise<boolean>;
  /**
   * Bounded Agent-owned runtime identity resolved while this Session opened.
   * The host publishes it through its canonical Session identity owner before
   * exposing the runtime to consumers.
   */
  readonly runtimeDescriptorV1?: RuntimeDescriptorV1;
  /** Address for this runtime's native conversation in its External Sessions reader. Undefined before the address is known. */
  describeExternalTranscriptSource?(identity: Readonly<{
    providerSessionId: string;
    nativeSessionLogPath: string | null;
  }>): AgentExternalSessionSource | null | undefined;
  /** Offer a title from this resumed conversation. Message-derived titles are subject to the host's transcript policy. */
  readResumedConversationTitle?(signal: AbortSignal): Promise<Readonly<{
    title: string;
    source: 'saved' | 'message';
  }> | null>;
  readonly runtimeCapabilities?: AgentSessionRuntimeCapabilities;
  /** This opened runtime delivers steer through send(). When present, the host owns availability from turn events. */
  readonly inFlightSteerSupported?: boolean;
  /** False withdraws manifest-declared explicit turn cancellation for this opened runtime. */
  readonly explicitTurnCancellationSupported?: false;
  /** Cloud cancellation targets only its current run, so a new run may start before cancellation settles. */
  readonly cloudStopTargetsRun?: true;
  /** Per-open active goal support; false suppresses manifest-declared live goal controls. */
  readonly nativeGoalControlsSupported?: boolean;
  /** Declared live Goals use this opened runtime's native connection before factory controls. */
  readonly goals?: AgentSessionGoalControl;
  /** Declared live usage recovery uses this opened runtime's native connection before factory controls. */
  readonly usageLimitRecovery?: AgentSessionUsageLimitRecoveryControl;
  /** False when this opened launch path cannot honor the requested skills. */
  readonly skillsDelivered?: boolean;
  /** True only when this opened runtime delivered the requested host functions to its native tool catalog. */
  readonly functionToolsDelivered?: boolean;
  /** Invoked by the host only for declared liveReload support. */
  refreshSkills?(
    request: Readonly<{ skills: AgentSessionSkillDelivery }>,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<Readonly<{ kind: 'applied' }> | Readonly<{ kind: 'restart_required'; reason: 'launch_path_unsupported' }>>;
  readonly conversationRollback?: AgentSessionConversationRollbackControl;
  readonly runtimeAuth?: AgentSessionRuntimeAuthControl;
  /**
   * Prepares presentation of this opened Session, preserving its selected
   * runtime and native identity. A managed terminal is already owned by this
   * runtime; the host must not launch it again or enter an exclusive switch
   * loop. Provider attach metadata is transient, not an identity publication.
   * Developer Preview source-cut: hosts must fail operation-scoped unsupported
   * when absent, rather than launching a bare terminal for a selected Session.
   */
  prepareTerminalPresentation?(
    request?: Readonly<Partial<Pick<AgentTerminalLaunchRequest, 'configuration' | 'modelSelection'>> & {
      /** Ends after the host-owned provider attachment has returned, including after a failed launch. */
      providerAttachLifetime?: AbortSignal;
    }>,
  ): Promise<
    | Readonly<{
        kind: 'provider_attach';
        metadata: AttachSessionMetadataV1;
        /** Private inputs for the host-owned launch. Never publish these as attach metadata. */
        launchInputs?: Pick<AgentTerminalLaunchPlan, 'environment' | 'requiredFiles'>;
        /** May refuse takeover or replacement while the presentation owns the native writer. */
        checkRemoteHandoff?(reason?: 'runtime_replacement'): Promise<Readonly<{ code: string; message: string }> | null>;
      }>
    | Readonly<{ kind: 'terminal_launch'; plan: AgentTerminalLaunchPlan }>
    | Readonly<{ kind: 'managed_terminal'; handle: TerminalHostHandle }>
  >;
  /** Observes this prepared terminal's actual host-owned execution; grants no process control. */
  observeTerminalExecution?(input:
    | Readonly<{ kind: 'started' | 'observation_lost' | 'launch_failed'; plan: AgentTerminalLaunchPlan }>
    | Readonly<{ kind: 'provider_stopped'; plan: AgentTerminalLaunchPlan; exitCode: number | null; signal: string | null }>
  ): void | Promise<void>;
  /**
   * Receives ordered native source evidence after preceding output has durable
   * custody. Initial replay establishes provider correlation and may publish
   * historical derived facts. It must not admit historical rows as fresh work.
   * Omitted phase retains live semantics for the observed row.
   */
  observeSourceTranscript?(input: AgentSourceTranscriptObservation): Promise<void>;
  /** Fetch catch-up history for this admitted Cloud Session on current user demand. */
  readCloudTranscript?(input: Readonly<{
    after: string | null;
    /** The latest unfinished host Turn and the vendor ID it was accepted under, for a runtime opened after it. */
    retainedTurn?: Readonly<{ turnId: string; agentTurnId: string }>;
    signal: AbortSignal;
  }>): Promise<
    | Readonly<{
        status: 'replay';
        /** Set an assistant message's turnId only when vendor evidence ties that reply to the exact accepted host Turn. */
        events: readonly Extract<AgentSessionRuntimeEvent, { kind: 'transcript-message-committed' | 'tool-call' | 'tool-result' }>[];
        nextCursor: string | null;
        /** Exact active Host Turn outcome, published by the host after durable transcript replay. */
        terminalTurn?: Extract<AgentSessionRuntimeEvent, { kind: 'turn-complete' | 'turn-failed' | 'turn-cancelled' }>;
      }>
    | Readonly<{
        status: 'unavailable' | 'unsupported';
        diagnostic: PluginDiagnosticData;
        /** The vendor asked to wait: its Retry-After, or null when it limited the account without one. Holds every Session on that account. */
        retryAfterMs?: number | null;
      }>
  >;
  /**
   * Go on with a Turn that still ran at the vendor when the process that sent it ended: make it this runtime's
   * running Turn and emit its `turn-start` with the same IDs. Sends and reads nothing.
   */
  takeUpCloudTurn?(turn: Readonly<{
    turnId: string;
    agentTurnId: string;
    providerStopAccepted?: true;
    /** Durable foreground transcript already held by the host. Replayed text and tools must not open new rows. */
    transcriptCheckpoint?: Readonly<{
      /** Assistant text in the writer's still-open row. */
      assistant?: string;
      /** Assistant text in closed writer rows, in transcript order. */
      closedAssistant?: string;
      reasoning?: string;
      tools?: readonly Readonly<{ callId: string; status: 'running' | 'completed' }>[];
    }>;
  }>): void;
  /**
   * Set only when the vendor offers no live path: the interval its own documentation reads at.
   * While a Turn runs, the host then calls `readCloudTranscript` by itself, less often while nothing new comes.
   */
  readonly cloudTranscriptReadingIntervalMs?: number;
  /** The least time between two readings on one account. Set only where the vendor documents a number of requests a minute. */
  readonly cloudTranscriptReadingSpacingMs?: number;
  connectedServiceApplicationSettled?(request: Readonly<{
    serviceId: string;
    groupId: string;
  }>): Promise<void>;
  send(
    request: AgentSessionSendRequest,
    options?: Pick<AgentExecutionRunConversationSendOptionsV1, 'signal' | 'permissionIntent'>
      & Readonly<{ followsSessionPolicy?: true }>,
  ): Promise<AgentSessionSendResult>;
  /** Targets an observed child tool invocation of this live Session. */
  controlNativeSubagent?(
    request: NativeSubagentControlRequestV1,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<NativeSubagentControlResultV1>;
  /** Vendor hook configuration effective for this runtime instance. */
  managedSessionHooks?: Readonly<{
    list(options?: Readonly<{ signal?: AbortSignal }>): Promise<ManagedSessionHookFailure | Readonly<{
      ok: true;
      hooks: readonly ManagedSessionHookInventoryRow[];
    }>>;
    /** Omit where the vendor only exposes inventory. */
    setEnabled?(
      request: ManagedSessionHookToggleInput,
      options?: Readonly<{ signal?: AbortSignal }>,
    ): Promise<ManagedSessionHookFailure | Readonly<{
      ok: true;
      enabled: boolean;
      restartRequired: boolean;
    }>>;
  }>;
  cancel?(
    request: Readonly<{
      turnId: string;
      reason: 'user' | 'hostShutdown' | 'sessionDispose' | 'runtimeRecovery';
    }>,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AgentSessionCancelResult>;
  updateConfiguration?(
    request: AgentSessionConfigurationUpdate,
    options?: Readonly<{
      signal?: AbortSignal;
      /** A live permission change may affect this admitted session-policy turn. */
      activeSessionPolicyTurnId?: string;
    }>,
  ): Promise<AgentSessionConfigurationResult>;
  compact?(
    request: AgentSessionCompactRequest,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AgentSessionCompactResult>;
  watch(listener: (event: AgentSessionRuntimeEvent) => void): Disposable;
}
