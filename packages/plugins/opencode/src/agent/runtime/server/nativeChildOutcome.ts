import type { OpenCodeServerDialect } from './dialect.js';
import { asRecord, canOpenCodeAssistantFinishSettleExecution, isOpenCodeNativeAbortError, readOpenCodeV2IdleMessage } from './openCodeParsing.js';
import { classifyOpenCodeAssistantCompletion } from './transcript/projection/index.js';

export type OpenCodeNativeChildStatus = 'running' | 'completed' | 'failed' | 'aborted';

/** Released V2 persists Idle.outcome; V1 persists a settled assistant result. */
export function readOpenCodeNativeChildOutcome(messages: readonly unknown[], dialect: OpenCodeServerDialect): Exclude<OpenCodeNativeChildStatus, 'running'> | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const entry = asRecord(messages[index]);
    const info = asRecord(entry?.info) ?? entry;
    if (!info) continue;
    const idle = readOpenCodeV2IdleMessage(info);
    if (idle) {
      if (idle.outcome === 'succeeded') return 'completed';
      if (idle.outcome === 'failed') return 'failed';
      if (idle.outcome === 'interrupted') return 'aborted';
      return null;
    }
    // A new prompt invalidates an earlier execution's outcome.
    if (info.role === 'user' || info.type === 'user') return null;
    if (info.role !== 'assistant' && info.type !== 'assistant') continue;
    if (asRecord(info.time)?.completed === undefined) return null;
    if (info.error) {
      return isOpenCodeNativeAbortError(info.error) ? 'aborted' : 'failed';
    }
    const completion = classifyOpenCodeAssistantCompletion(info);
    return completion.kind === 'terminal_success' && canOpenCodeAssistantFinishSettleExecution(completion.finish, dialect)
      ? 'completed'
      : null;
  }
  return null;
}
