import type { AgentExternalSessionSource } from '../externalSessions.js';
import type { AgentAcpCompletionEvidenceOutcome } from './acp.js';
import type { AgentTranscriptFileFollowInput, AgentTranscriptFileFollowHandle } from './context.js';

/** Provider evidence only. The host retains and decides the originating input authority. */
export type AgentAcpProviderTurnSink = Readonly<{
  update(update: Readonly<Record<string, unknown>>): Promise<void>;
  finish(outcome: AgentAcpCompletionEvidenceOutcome, options?: Readonly<{ retainToolCallIds?: readonly string[] }>): Promise<void>;
}>;

export type AgentAcpProviderTurnAdmission = Readonly<{ id?: string; turnId: string }>;

export type AgentAcpProviderTurnSourceHost = Readonly<{
  sessionId: string;
  cwd: string;
  agentVersion?: string;
  /** Composed launch settings for this ACP process, before runner-private credential substitution.
   * Inheritance, explicit overrides and removals are already applied; managed credential slots retain their markers. */
  env: Readonly<Record<string, string | undefined>>;
  /** One native journal validated by the adapter, scoped to this source lifetime. */
  followJournal(input: Omit<AgentTranscriptFileFollowInput, 'signal'>): Promise<AgentTranscriptFileFollowHandle>;
  /** Files from the admitted member's native home, including point-in-time journal bootstrap reads. */
  memberJournal?: Readonly<{
    home: string;
    /** Visit the current file snapshot. Returning false ends the read. */
    read(input: Readonly<{ path: string; onLine(line: string): boolean | void }>): Promise<void>;
  }>;
  signal: AbortSignal;
  registerContinuation(input: Readonly<{ id: string; parentToolCallId: string }>): boolean;
  /** A missing id can only begin work after this source registered a witnessed continuation. */
  beginContinuation(input: AgentAcpProviderTurnAdmission): AgentAcpProviderTurnSink | null;
  releaseClaimedUpdates(updates: readonly Readonly<Record<string, unknown>>[]): Promise<void>;
  releaseToolCalls(toolCallIds: readonly string[]): void;
  /** Settle the original ACP launch when the native journal reports the detached helper's outcome. */
  settleRetainedChild?(toolCallId: string, status: 'completed' | 'failed' | 'cancelled'): void;
  fail(error: Error): void;
}>;

export type AgentAcpProviderTurnSource = Readonly<{
  /** The exact local journal that the opened peer exposes to this Agent's reader. */
  nativeExternalTranscriptSource?: AgentExternalSessionSource;
  /** Read retained updates for a terminal child on the supplied foreground launch. The adapter verifies its native witness. */
  readRetainedChildUpdates?(child: Readonly<{ launchToolCallId: string; childId: string }>,
    update: (value: Readonly<Record<string, unknown>>) => void): Promise<void>;
  /** After the peer answers a foreground prompt, the journal owns subsequent turn output. */
  foregroundUpdatesEndAtPromptResponse?: boolean;
  /** Claim a current session's live ACP update before the normal prompt-turn fence. */
  claimLiveUpdate?(update: Readonly<Record<string, unknown>>, context: Readonly<{
    foregroundActive: boolean;
    /** Identity and arguments already admitted from the original tool call. */
    tool?: Readonly<{ name: string; input: unknown }>;
  }>): boolean | Promise<boolean>;
  /** This peer has produced autonomous work without attributing subsequent requests to inputs. */
  hasUnattributedWork?(): boolean;
  /** Capture the current native hold, if supported. A recognized pre-effect refusal
   * can wait for that hold to release before the host submits its existing input. */
  capturePromptRefusalRecovery?(): (signal: AbortSignal) => Promise<Readonly<{ ready: Promise<boolean> }> | null>;
  /** The model the provider's own records say ran the latest turn, for usage reports that name none. */
  readExecutedModelId?(): string | null;
  /** Active tool calls witnessed on a completed foreground turn that the peer will finish asynchronously. */
  onForegroundTurnFinished?(outcome: AgentAcpCompletionEvidenceOutcome): readonly string[];
  catchUp(input?: Readonly<{
    permissionToolCallId?: string;
    /** Report absent native turn ownership to a host that can handle an explicit approval. */
    allowUnattributedPermission?: true;
    foregroundActive?: boolean;
    signal?: AbortSignal;
  }>): Promise<void | 'unattributed'>;
  dispose(): void | Promise<void>;
}>;

export type AgentAcpProviderTurnSourceFactory = (
  host: AgentAcpProviderTurnSourceHost,
) => Promise<AgentAcpProviderTurnSource>;
