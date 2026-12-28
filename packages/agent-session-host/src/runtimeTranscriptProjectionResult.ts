import type { SessionPersonalFollowCommit, TranscriptMessageCommitResult } from './runtimeTranscriptCommit.js';

export type RuntimeTranscriptProjectionResult =
  | Readonly<{
    projected: true;
    /** Exact foreground assistant custody, independent of notification previews. */
    finalAssistantMessageSeq?: number;
    withdrawnAssistantMessageSeqs?: readonly number[];
    terminalSourceMessage?: Readonly<{ localId: string; committedSequence?: number;
      personalFollow?: TranscriptMessageCommitResult['personalFollow']; whenCommitted?: Promise<SessionPersonalFollowCommit | null> }>;
    kind:
      | 'message-delta'
      | 'tool-progress'
      | 'tool-call'
      | 'mcp-tool-usage'
      | 'skill-usage'
      | 'context-compaction'
      | 'usage-observed'
      | 'input-accepted'
      | 'tool-result'
      | 'file-edit'
      | 'turn-complete'
      | 'turn-failed'
      | 'turn-cancelled'
      | 'transcript-message-committed'
      | 'transcript-message-retracted';
  }>
  | Readonly<{
    projected: false;
    reason: 'unsupported_event' | 'session_mismatch' | 'ephemeral_not_accepted';
  }>;
