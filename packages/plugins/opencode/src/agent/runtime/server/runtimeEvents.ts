import type { SessionRuntimeIssueV1 } from '@happier-dev/plugin-sdk/sessions';
import type { AgentSessionRuntimeEvent, AgentSessionSendRequest } from '@happier-dev/plugin-sdk/agents/runtime';

export type OpenCodeRuntimeIssue = Readonly<{
  v: 1;
  code: string;
  source: string;
  occurredAt: number;
  agentId: 'opencode';
  sanitizedPreview: string | null;
  usageLimit?: SessionRuntimeIssueV1['usageLimit'];
  usageLimitEvidence?: 'terminal_text';
  nativeProviderFailure?: Readonly<{ providerId: string; httpStatus?: number }>;
  failureCause?: NonNullable<SessionRuntimeIssueV1['failureCause']>;
}>;

export type OpenCodeRuntimeScope =
  | Readonly<{ kind: 'session'; sessionId: string }>
  | Readonly<{ kind: 'execution_run'; executionRunId: string }>;

export type OpenCodeHostRuntimeIdentity =
  | Readonly<{ happierSessionId: string; executionRunId?: never }>
  | Readonly<{ executionRunId: string; happierSessionId?: never }>;

export function resolveOpenCodeRuntimeScope(
  identity: OpenCodeHostRuntimeIdentity,
): OpenCodeRuntimeScope {
  return identity.executionRunId === undefined
    ? { kind: 'session', sessionId: identity.happierSessionId }
    : { kind: 'execution_run', executionRunId: identity.executionRunId };
}

type EventBase = Readonly<{ emittedAtMs: number }> & (
  | Readonly<{ sessionId: string; executionRunId?: never }>
  | Readonly<{ executionRunId: string; sessionId?: never }>
);

type TurnEventBase = EventBase & Readonly<{ turnId: string }>;

export type OpenCodeRuntimeActivitySnapshot = Pick<Extract<AgentSessionRuntimeEvent, { kind: 'runtime-activity-snapshot' }>,
  'kind' | 'state' | 'activeCount'>;

export type OpenCodeRuntimeEvent =
  | (EventBase & OpenCodeRuntimeActivitySnapshot)
  | (EventBase & Omit<Extract<AgentSessionRuntimeEvent, { kind: 'usage-observed' }>, 'sequence' | 'sessionId' | 'emittedAtMs'>)
  | (EventBase & Readonly<{ kind: 'model-catalog-observed' }>)
  | (EventBase & Readonly<{ kind: 'mode-catalog-observed' }>)
  | (EventBase & Readonly<{ kind: 'available-commands'; commands: Array<Readonly<{ name: string; description?: string }>> }>)
  | (TurnEventBase & Readonly<{ kind: 'turn-start'; startedBy?: 'host' | 'provider' }>
    & Pick<Extract<AgentSessionRuntimeEvent, { kind: 'turn-start' }>, 'providerWake'>)
  | (TurnEventBase & Pick<Extract<AgentSessionRuntimeEvent, { kind: 'turn-progress' }>, 'kind' | 'retry'>)
  | (TurnEventBase & Pick<Extract<AgentSessionRuntimeEvent, { kind: 'transcript-message-retracted' }>, 'kind' | 'messageIds'>)
  | (TurnEventBase & Readonly<{ kind: 'message-delta'; channel: 'assistant' | 'reasoning'; text: string; messageId?: string }>)
  | (TurnEventBase & Readonly<{ kind: 'turn-complete'; outputLimitReached?: true }>)
  | (EventBase & Readonly<{ kind: 'runtime-ended'; issue: OpenCodeRuntimeIssue }>)
  | (TurnEventBase & Readonly<{ kind: 'turn-cancelled'; reason?: string }>)
  | (TurnEventBase & Readonly<{
      kind: 'turn-failed';
      issue: OpenCodeRuntimeIssue;
      unresolvedInputIds?: AgentSessionSendRequest['inputIds'];
      inputRefused?: true;
      /** OpenCode's own record of the message this turn failed on: the message arrived. */
      providerUserMessageId?: string;
    }>)
  | (EventBase & Readonly<{
      turnId?: string;
      kind: 'tool-call';
      sidechainId?: string;
      toolCallId: string;
      toolName: string;
      toolInput: unknown;
    }>)
  | (EventBase & Readonly<{
      turnId?: string;
      kind: 'tool-result';
      sidechainId?: string;
      toolCallId: string;
      output: unknown;
      isError?: boolean;
    }>)
  | (EventBase & Pick<Extract<AgentSessionRuntimeEvent, { kind: 'file-edit' }>,
      'kind' | 'turnId' | 'sidechainId' | 'editId' | 'path' | 'diff' | 'oldContent' | 'newContent'>)
  | (EventBase & Readonly<{
      kind: 'transcript-user-text';
      localId: string;
      text: string;
      meta?: unknown;
    }>)
  | (EventBase & Readonly<{
      kind: 'transcript-agent-message-committed';
      turnId?: string;
      agentId: 'opencode';
      localId: string;
      body: unknown;
      meta?: unknown;
    }>)
  | (EventBase & Readonly<{
      kind: 'context-compaction';
      compactionId: string;
      phase: 'started' | 'progress' | 'completed' | 'failed' | 'cancelled';
      trigger: Extract<AgentSessionRuntimeEvent, { kind: 'context-compaction' }>['trigger'];
      diagnostic?: Readonly<{
        code: string;
        severity: 'error';
        message?: string;
      }>;
    }>);
