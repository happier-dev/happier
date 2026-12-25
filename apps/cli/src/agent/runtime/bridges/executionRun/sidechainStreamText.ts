import type { ExecutionRunIntentProfile } from '@/agent/executionRuns/profiles/ExecutionRunIntentProfile';
import type { ExecutionRunProfileResultContract } from '@happier-dev/protocol/execution/runs/resultContract';
import type { ACPMessageData } from '@/api/session/sessionMessageTypes';
import type { ExecutionRunState } from './executionRunTypes';

export type ExecutionRunSidechainStreamText = (fullText: string, appendedFrom?: number,
  resultContract?: ExecutionRunProfileResultContract) => string | null;

/** What an open page shows of an answer while it is written. A completion profile's structured answer shows once it is read. */
export function createExecutionRunSidechainStreamText(profile: ExecutionRunIntentProfile): ExecutionRunSidechainStreamText {
  return profile.createSidechainStreamText?.() ?? ((fullText, _appendedFrom, resultContract) =>
    profile.transcriptMaterialization === 'completion' && resultContract && resultContract.kind !== 'text' ? null
      : profile.computeSidechainStreamText?.({ fullText }) ?? fullText);
}

/**
 * A kept Run is a conversation a person follows on its page, so its answer grows there however the caller reads it.
 * A one-off Run that only owes its caller a reply writes it once.
 */
export function streamsExecutionRunAnswer(profile: ExecutionRunIntentProfile,
  run: Pick<ExecutionRunState, 'sessionId' | 'runClass' | 'ioMode'>): boolean {
  return run.sessionId !== null && profile.transcriptMaterialization !== 'none'
    && (run.runClass === 'long_lived' || run.ioMode === 'streaming');
}

/** Native durable messages use the same intent projection as legacy streamed text. */
export function projectExecutionRunTranscriptBody(profile: ExecutionRunIntentProfile, body: ACPMessageData): ACPMessageData {
  if (body.type !== 'message' || !profile.computeSidechainStreamText) return body;
  const message = profile.computeSidechainStreamText({ fullText: body.message });
  if (message === body.message) return body;
  if (message.trim().length > 0) return { ...body, message };
  // Preserve durable source identity without introducing an empty assistant row.
  return { type: 'output', data: { type: 'progress', marker: 'source_fact_consumed', reason: 'host_structured_output' },
    ...(body.sidechainId ? { sidechainId: body.sidechainId } : {}) };
}
