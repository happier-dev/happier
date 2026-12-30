import type { Message } from '@happier-dev/session-core/messages';
import { findTranscriptExecutionRunState } from '@/sync/domains/session/subagents/executionRuns/deriveTranscriptExecutionRunStateIndex';
import { mapExecutionRunStatusToSubagentStatus, readExecutionRunResultStatus } from '@/sync/domains/session/subagents/executionRuns/executionRunSubagentStatus';

export function readDecisionRunTranscript(messages: readonly Message[], runId: string) {
    const state = findTranscriptExecutionRunState(messages, runId);
    const toolMessage = state && messages.find(message => message.id === state.toolMessageRouteId);
    if (!state || toolMessage?.kind !== 'tool-call') return null;
    const recorded = readExecutionRunResultStatus(toolMessage.tool.result);
    const status = state.status === 'cancelled' || state.status === 'running'
        ? state.status : recorded ? mapExecutionRunStatusToSubagentStatus(recorded) : 'unknown';
    const terminal = status === 'succeeded' || status === 'cancelled' || status === 'failed' || status === 'timedOut';
    return { status, terminal, messages: toolMessage.children,
        at: status === 'running' ? state.updatedAtMs : state.finishedAtMs };
}
