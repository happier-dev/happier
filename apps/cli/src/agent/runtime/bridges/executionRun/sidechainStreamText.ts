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
 * What a Run's page shows of its work. A kept Run is a conversation a person follows there, so its answer grows and
 * its steps appear however the caller reads it. A one-off Run streams its answer only to a caller that asked for it,
 * and writes its steps only when its profile does.
 */
export function resolveExecutionRunPageOutput(profile: ExecutionRunIntentProfile,
  run: Pick<ExecutionRunState, 'sessionId' | 'runClass' | 'ioMode'>): Readonly<{
    streamsAnswer: boolean; writesSteps: boolean; journalsDetached: boolean;
  }> {
  const shown = profile.transcriptMaterialization !== 'none';
  const attached = run.sessionId !== null;
  const kept = run.runClass === 'long_lived';
  return {
    streamsAnswer: attached && shown && (kept || run.ioMode === 'streaming'),
    writesSteps: attached && shown && (kept || profile.transcriptMaterialization === 'full'),
    journalsDetached: !attached && shown,
  };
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
