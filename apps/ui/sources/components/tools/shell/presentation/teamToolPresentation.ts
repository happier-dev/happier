import * as React from 'react';
import { isGenericSubAgentToolName } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import type { ToolCall, ToolCallMessage } from '@happier-dev/session-core/messages';

import { useOptionalSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { deriveAgentTeamSpawnedTeammateFromTaskToolResult } from '@/sync/domains/session/providers/agent/team/participants';
import type { SessionSubagentStatus } from '@/sync/domains/session/subagents/types';

export function isAgentTeamSpawnToolCall(tool: ToolCall): boolean {
    return isGenericSubAgentToolName(tool.name)
        && deriveAgentTeamSpawnedTeammateFromTaskToolResult(tool.result) !== null;
}

function readTeamToolId(tool: ToolCall): string | null {
    return tool.state === 'completed' && isAgentTeamSpawnToolCall(tool) ? tool.id?.trim() || null : null;
}

function presentTeamToolCall(tool: ToolCall, status: SessionSubagentStatus | undefined, machineOffline?: boolean): ToolCall {
    if (tool.state !== 'completed' || !isAgentTeamSpawnToolCall(tool)) return tool;
    if (status === 'terminated') return tool;
    if (status === 'cancelled') return { ...tool, state: 'error', endedWithSession: true };
    if (status === 'unknown' && machineOffline) return { ...tool, state: 'running' };
    // Roster membership and a spawn acknowledgement say nothing about current work.
    return { ...tool, state: 'unavailable' };
}

export function useTeamToolForPresentation(tool: ToolCall, machineOffline?: boolean): ToolCall {
    const source = useOptionalSessionTranscriptSource();
    const toolIds = React.useMemo(() => [readTeamToolId(tool)], [tool]);
    const status = source?.useTeamToolStatuses?.(toolIds)[0];
    return React.useMemo(() => presentTeamToolCall(tool, status, machineOffline), [machineOffline, status, tool]);
}

export function useTeamToolMessagesForPresentation(messages: readonly ToolCallMessage[], machineOffline?: boolean): readonly ToolCallMessage[] {
    const source = useOptionalSessionTranscriptSource();
    const toolIds = React.useMemo(() => messages.map(({ tool }) => readTeamToolId(tool)), [messages]);
    const statuses = source?.useTeamToolStatuses?.(toolIds);
    return React.useMemo(() => messages.map((message, index) => {
        const tool = presentTeamToolCall(message.tool, statuses?.[index], machineOffline);
        return tool === message.tool ? message : { ...message, tool };
    }), [machineOffline, messages, statuses]);
}
