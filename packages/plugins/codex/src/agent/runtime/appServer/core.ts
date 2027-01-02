import { type RoleWorkspaceWritesV1 } from '@happier-dev/plugin-sdk/protocol';
import type {
  AgentSessionCompactRequest,
  AgentSessionCompactResult,
  AgentSessionConversationRollbackRequest,
  AgentSessionConversationRollbackResult,
  AgentSessionConversationRollbackReconciliationResult,
  AgentSessionRuntimeAuthControl,
  AgentSessionRuntimeEvent,
  AgentSessionRuntime,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentPermissionIntentV1, SessionRuntimeIssueV1 } from '@happier-dev/plugin-sdk/sessions';
import type { ProviderErrorV1 } from '@happier-dev/plugin-sdk/providers';
import type { JsonRpcApplicationRejectionDetails } from '@happier-dev/plugin-sdk/exec/protocol-clients';
import type { sanitizeCodexAppServerRuntimeAuthClassification } from './turns/failure.js';

export type CodexAppServerRuntimeIssue = SessionRuntimeIssueV1;
export type CodexAppServerTurnCancelReason = Parameters<NonNullable<AgentSessionRuntime['cancel']>>[0]['reason'];

export type CodexAppServerRollbackTarget =
  | Readonly<{ type: 'latest_turn' }>
  | Readonly<{ type: 'before_user_message'; userMessageSeq: number }>;

type CodexAppServerEventTarget =
  | Readonly<{ sessionId: string; executionRunId?: never }>
  | Readonly<{ sessionId?: never; executionRunId: string }>;

type CodexAppServerEventBase = CodexAppServerEventTarget & Readonly<{
  emittedAtMs: number;
  sidechainId?: string;
}>;

type CodexAppServerTurnEventBase = CodexAppServerEventBase & Readonly<{
  turnId: string;
  agentTurnId?: string;
}>;

type NativeProviderCheckpoint = Extract<
  AgentSessionRuntimeEvent,
  { kind: 'turn-rollback-boundary' }
>['providerCheckpoint'];

type NativeUsageObservation = Omit<
  Extract<AgentSessionRuntimeEvent, { kind: 'usage-observed' }>,
  'sequence' | 'sessionId' | 'emittedAtMs'
>;

type NativeCompactionObservation = Extract<AgentSessionRuntimeEvent, { kind: 'context-compaction' }> extends infer Event
  ? Event extends { kind: 'context-compaction' }
    ? Omit<Event, 'sequence' | 'sessionId' | 'emittedAtMs'>
    : never
  : never;

export type CodexAppServerTurnFailureDetails = Readonly<{
  issue: CodexAppServerRuntimeIssue;
  providerError?: ProviderErrorV1;
  runtimeAuthClassification?: ReturnType<typeof sanitizeCodexAppServerRuntimeAuthClassification>;
}>;

export type CodexAppServerEvent =
  | (CodexAppServerTurnEventBase & Readonly<{
      kind: 'skill-usage';
      skills: Extract<AgentSessionRuntimeEvent, { kind: 'skill-usage' }>['skills'];
    }>)
  | (CodexAppServerEventBase & NativeCompactionObservation)
  | (CodexAppServerEventBase & Omit<
      Extract<AgentSessionRuntimeEvent, { kind: 'runtime-activity-snapshot' }>,
      'sequence' | 'sessionId' | 'emittedAtMs'
    >)
  | (CodexAppServerEventBase & Readonly<{
      kind: 'message-delta';
      turnId?: string;
      messageId?: string;
      phase?: Extract<AgentSessionRuntimeEvent, { kind: 'message-delta' }>['phase'];
      delta: unknown;
    }>)
  | (CodexAppServerEventBase & Readonly<{
      kind: 'tool-call';
      turnId?: string;
      toolCallId: string;
      toolName: string;
      toolInput: unknown;
    }>)
  | (CodexAppServerEventBase & Readonly<{
      kind: 'tool-progress';
      turnId?: string;
      toolCallId: string;
      progress: unknown;
    }>)
  | (CodexAppServerEventBase & Readonly<{
      kind: 'tool-result';
      turnId?: string;
      toolCallId: string;
      output: unknown;
      isError?: boolean;
    }>)
  | (CodexAppServerTurnEventBase & Readonly<{
      kind: 'turn-start';
      startedBy?: string;
    }>)
  | (CodexAppServerTurnEventBase & Pick<Extract<AgentSessionRuntimeEvent, { kind: 'turn-permission-observed' }>,
      'kind' | 'runningPermissionMode' | 'selectedPermissionMode'>)
  | (CodexAppServerTurnEventBase & Readonly<{
      kind: 'turn-progress';
      retry?: Extract<AgentSessionRuntimeEvent, { kind: 'turn-progress' }>['retry'];
      typedInTerminal?: true;
    }>)
  | (CodexAppServerTurnEventBase & Readonly<{
      kind: 'turn-complete';
      lengthStop?: Extract<AgentSessionRuntimeEvent, { kind: 'turn-complete' }>['lengthStop'];
      interruptedAnswerMessageIds?: string[];
    }>)
  | (CodexAppServerTurnEventBase & CodexAppServerTurnFailureDetails & Readonly<{ kind: 'turn-failed' }>)
  | (CodexAppServerTurnEventBase & Readonly<{
      kind: 'turn-cancelled';
      reason?: CodexAppServerTurnCancelReason;
      refusal?: CodexAppServerTurnFailureDetails;
    }>)
  | (CodexAppServerEventBase & Readonly<{
      kind: 'turn-agent-id-observed';
      turnId: string;
      agentTurnId: string;
    }>)
  | (CodexAppServerTurnEventBase & Readonly<{
      kind: 'turn-input-appended';
      localInputId?: string;
      userMessageSeq?: number;
    }>)
  | (CodexAppServerEventBase & Readonly<{
      kind: 'transcript-agent-message-committed';
      agentId: string;
      localId: string;
      turnId?: string;
      body: unknown;
      meta?: Readonly<Record<string, unknown>>;
    }>)
  | (CodexAppServerEventBase & Readonly<{
      kind: 'transcript-user-message-committed';
      localId: string;
      text: string;
      nativeContent?: Extract<AgentSessionRuntimeEvent, { kind: 'transcript-message-committed' }>['nativeContent'];
      turnId?: string;
    }>)
  | (CodexAppServerEventBase & NativeUsageObservation)
  | (CodexAppServerTurnEventBase & Readonly<{
      kind: 'turn-rollback-boundary-observed';
      startUserMessageSeq?: number;
      startSeqInclusive?: number;
      endSeqInclusive?: number | null;
      agentRollbackOrdinal?: number;
      providerCheckpoint?: NativeProviderCheckpoint;
    }>)
  | (CodexAppServerTurnEventBase & Readonly<{
      kind: 'turn-rollback-applied';
      restoredToTurnId: string;
      agentRollbackOrdinal?: number;
    }>)
  | (CodexAppServerEventBase & Readonly<{
      kind: 'session-ended';
      reason?: string;
    }>)
  | (CodexAppServerEventBase & Readonly<{
      kind: 'session-id-publish';
      publishedSessionId: string;
      source: string;
    }>);

export type CodexAppServerEventInput = CodexAppServerEvent extends infer Event
  ? Event extends CodexAppServerEvent
    ? Omit<Event, 'sessionId' | 'executionRunId' | 'emittedAtMs'>
    : never
  : never;

export type CodexAppServerInput = Readonly<{
  text: string;
  structuredInput?: unknown;
  outputSchema?: Parameters<AgentSessionRuntime['send']>[0]['input']['outputSchema'];
}>;

export type CodexAppServerSendOptions = Readonly<{
  signal?: AbortSignal;
  localInputId?: string;
  localInputIds?: readonly string[];
  turnId?: string;
  deliverAs?: 'steer' | 'followUp';
  followsSessionPolicy?: true;
  admittedPermissionCeiling?: AgentPermissionIntentV1;
  modelId?: string;
  userMessageSeq?: number | null;
  userMessageSeqs?: readonly number[];
}>;

export type CodexAppServerSendResult = Readonly<{
  status: 'accepted' | 'unsupported' | 'unavailable' | 'rejected';
  turnId?: string;
  agentTurnId?: string;
  diagnostic?: string;
  /** A known refusal resolved before native input dispatch. */
  diagnosticCode?: string;
  failureCause?: NonNullable<CodexAppServerRuntimeIssue['failureCause']>;
  /** Content-free provider response identity for a semantic input refusal. */
  rejection?: JsonRpcApplicationRejectionDetails;
  retryable?: boolean;
}>;

export type CodexAppServerCancelResult = Readonly<{
  status: 'cancelled' | 'not_running' | 'unsupported' | 'unavailable';
  diagnostic?: string;
}>;

export type CodexAppServerSession = Readonly<{
  identity: Readonly<{
    read(): Readonly<{ providerSessionId: string | null }>;
  }>;
  events: Readonly<{
    subscribe(handler: (event: CodexAppServerEvent) => void): () => void;
  }>;
  send(
    input: CodexAppServerInput,
    options?: CodexAppServerSendOptions,
  ): Promise<CodexAppServerSendResult>;
  cancel?(expectedTurnId?: string, reason?: CodexAppServerTurnCancelReason): Promise<CodexAppServerCancelResult>;
  managedSessionHooks?: AgentSessionRuntime['managedSessionHooks'];
  controlNativeSubagent?: AgentSessionRuntime['controlNativeSubagent'];
  compact(request: AgentSessionCompactRequest): Promise<AgentSessionCompactResult>;
  permissions?: Readonly<{ capability: 'inline' }>;
  updateConfig?(update: Readonly<{
    modelId?: string;
    permissionMode?: string;
    workspaceWrites?: RoleWorkspaceWritesV1;
    activeSessionPolicyTurnId?: string;
    collaborationModeId?: string;
    configOption?: Readonly<Record<string, unknown>>;
  }>): Promise<void>;
  runtimeAuth?: AgentSessionRuntimeAuthControl;
  skillsDelivered?: AgentSessionRuntime['skillsDelivered'];
  refreshSkills?: AgentSessionRuntime['refreshSkills'];
  dispose(reason?: 'session_closed' | 'plugin_deactivated' | 'host_shutdown' | 'runtime_recovery'): Promise<void>;
  rollbackNativeConversation(
    request: AgentSessionConversationRollbackRequest,
  ): Promise<AgentSessionConversationRollbackResult>;
  reconcileNativeConversationRollback(
    request: AgentSessionConversationRollbackRequest,
  ): Promise<AgentSessionConversationRollbackReconciliationResult>;
}>;

export type CodexAppServerSessionTurn = Readonly<{
  turnId: string;
  agentId?: string;
  agentTurnId?: string;
  status: 'in_progress' | 'completed' | 'failed' | 'cancelled';
  startedAt: number;
  updatedAt: number;
  terminalAt?: number;
  lastRuntimeIssue?: CodexAppServerRuntimeIssue | null;
  transcriptAnchors?: Readonly<{
    startUserMessageSeq?: number;
    userMessageSeqs?: readonly number[];
    startSeqInclusive?: number;
    endSeqInclusive?: number | null;
  }>;
  rollback?: Readonly<{
    state: 'eligible' | 'rolled_back';
    reason?: string;
    agentRollbackOrdinal?: number;
    providerCheckpoint?: NativeProviderCheckpoint;
    updatedAt: number;
  }>;
}>;
