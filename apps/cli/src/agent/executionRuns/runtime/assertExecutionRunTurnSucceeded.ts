import type { AgentBackend, AgentTurnOutcome } from '@/agent/core/AgentBackend';
import { createExecutionRunTimeoutError } from '@/agent/executionRuns/runtime/executionRunErrors';

/**
 * Validate a completed execution-run turn across bounded, long-lived and one-shot paths.
 * Backends like `agy acp` report turn failures as assistant text (`\n⚠ <error>\n`) or
 * `stopReason: 'refusal'` while resolving `waitForResponseComplete()`.
 */
export async function assertExecutionRunTurnSucceeded(params: Readonly<{
  backend: Pick<AgentBackend, 'classifyAssistantTurnFailure'>;
  outcome: AgentTurnOutcome | void;
  text: string;
  lastMessageText?: string;
  turnText?: string;
  providerSessionId?: string | null;
}>): Promise<void> {
  const { outcome } = params;
  if (outcome?.kind === 'failed') {
    throw outcome.error;
  }
  if (outcome?.kind === 'timed_out') {
    throw createExecutionRunTimeoutError({
      timeoutMs: outcome.capMs,
      errorCode: 'provider_inactivity_timeout',
      livenessProbe: null,
    });
  }
  if (outcome?.kind === 'aborted') {
    const error = new Error('Execution run turn aborted');
    error.name = 'AbortError';
    throw error;
  }
  const stopReason = outcome && (outcome.kind === 'completed' || outcome.kind === 'refused')
    ? outcome.stopReason
    : null;
  const failure = await params.backend.classifyAssistantTurnFailure?.({
    text: params.text,
    lastMessageText: params.lastMessageText,
    turnText: params.turnText,
    stopReason,
    providerSessionId: params.providerSessionId ?? null,
  });
  if (failure) {
    throw failure;
  }
  if (outcome?.kind === 'refused') {
    throw new Error('Provider refused the turn.');
  }
}
