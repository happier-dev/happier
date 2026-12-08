import type { Message } from '@happier-dev/session-core/messages';
import type { SessionMessages } from '@/sync/store/domains/messages';
import { readPromotedTranscriptExecutionRunId, readTranscriptSideQuestionRefs } from '../executionRuns/deriveTranscriptExecutionRunStateIndex';
import type { SessionSideQuestionRunRef } from './sessionSideQuestionUiState';

/** Resolve one saved chip through the transcript's existing tool-call index. */
export function hasSessionSideQuestionPromotion(
    transcript: SessionMessages | undefined,
    run: SessionSideQuestionRunRef,
): boolean {
    const messageId = transcript?.reducerState.toolIdToMessageId.get(run.sidechainId);
    const message = messageId ? transcript?.messagesById[messageId] : undefined;
    return message?.kind === 'tool-call' && readPromotedTranscriptExecutionRunId(message.tool) === run.runId;
}

export function deriveLastSessionSideQuestion(
    messages: Iterable<Message | undefined>,
    sidechains: ReadonlyMap<string, readonly Readonly<{ meta?: unknown }>[]>,
    accountId: string,
): SessionSideQuestionRunRef | null {
    const promoted = new Set<string>();
    for (const message of messages) {
        if (message?.kind !== 'tool-call') continue;
        const runId = readPromotedTranscriptExecutionRunId(message.tool);
        if (runId) promoted.add(runId);
    }
    let latest: SessionSideQuestionRunRef | null = null;
    let latestStartedAtMs = -1;
    for (const run of readTranscriptSideQuestionRefs(sidechains)) {
        if (run.askerAccountId !== accountId || promoted.has(run.runId) || run.startedAtMs < latestStartedAtMs) continue;
        latestStartedAtMs = run.startedAtMs;
        latest = { runId: run.runId, sidechainId: run.sidechainId, question: run.question };
    }
    return latest;
}
