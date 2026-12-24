import * as React from 'react';
import type { ToolCall, ToolCallMessage } from '@happier-dev/session-core/messages';

import { useOptionalSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useSessionWaitingRunIds } from '@/hooks/session/useSessionRunningExecutionRuns';
import { readExecutionRunIdFromToolPayload } from '@/sync/domains/session/participants/deriveExecutionRunPollingRefreshKey';

/** The kept Run whose call is still open. Its call only closes when the Run ends, not when its Agent has answered. */
function readOpenKeptRunId(tool: ToolCall): string | null {
    if (tool.name !== 'SubAgentRun' || tool.state !== 'running') return null;
    const input: unknown = tool.input;
    return input && typeof input === 'object' && 'runClass' in input && input.runClass === 'long_lived'
        ? readExecutionRunIdFromToolPayload(tool) : null;
}

function useWaitingRunIds(runIds: readonly string[]): readonly string[] {
    const source = useOptionalSessionTranscriptSource();
    const waiting = useSessionWaitingRunIds({ sessionId: source?.sessionId ?? '', serverId: source?.serverId, runIds,
        enabled: source?.kind === 'app' && runIds.length > 0 });
    return React.useMemo(() => waiting.split(' '), [waiting]);
}

/** Whether this call belongs to a kept Run that only waits for the next message, so nothing on it should move. */
export function useToolCallWaitsForMessage(tool: ToolCall): boolean {
    const runId = readOpenKeptRunId(tool);
    const waiting = useWaitingRunIds(React.useMemo(() => runId ? [runId] : [], [runId]));
    return runId !== null && waiting.includes(runId);
}

/** The group's calls with a waiting Run's call at rest, so the group's own line rests with its rows. */
export function useToolMessagesInFlight(messages: readonly ToolCallMessage[]): readonly ToolCallMessage[] {
    const waiting = useWaitingRunIds(React.useMemo(
        () => messages.flatMap((message) => readOpenKeptRunId(message.tool) ?? []), [messages]));
    return React.useMemo(() => {
        const waits = ({ tool }: ToolCallMessage) => { const runId = readOpenKeptRunId(tool); return runId !== null && waiting.includes(runId); };
        return messages.some(waits)
            ? messages.map((message) => waits(message) ? { ...message, tool: { ...message.tool, state: 'completed' as const } } : message)
            : messages;
    }, [messages, waiting]);
}
