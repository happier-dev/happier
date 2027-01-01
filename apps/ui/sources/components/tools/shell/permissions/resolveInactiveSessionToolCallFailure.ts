import { isGenericSubAgentToolName } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import { didToolCallStartInEndedOwnWork, isOwnWorkToolCallOpen } from '@happier-dev/session-core/transcript';
import { deriveAgentTeamSpawnedTeammateFromTaskToolResult } from '@/sync/domains/session/providers/agent/team/participants';
import type { ToolCall } from "@happier-dev/session-core/messages";
import { isQuestionAnsweredAfterResume, type TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';

type SessionReach = Readonly<{
    tool: ToolCall;
}> & Pick<TranscriptInteraction, 'permissionDisabledReason' | 'machineOffline' | 'processLost' | 'ownWorkEnd'>;

/**
 * An open call whose Session reads as inactive only because its Machine is offline. Nobody knows yet how it ends;
 * one that waits for permission still waits, and an answer to it is kept until the Machine is back.
 */
export function isToolCallOnOfflineMachine(params: Pick<SessionReach, 'tool' | 'machineOffline'>): boolean {
    return params.machineOffline === true && params.tool.state === 'running';
}

export function resolveInactiveSessionToolCallFailure(params: SessionReach): ToolCall {
    if (params.tool.endedWithSession) return params.tool;
    const ended = didToolCallStartInEndedOwnWork(params.tool, params.ownWorkEnd)
        && (isOwnWorkToolCallOpen(params.tool) || (params.tool.state === 'completed'
            && isGenericSubAgentToolName(params.tool.name)
            && deriveAgentTeamSpawnedTeammateFromTaskToolResult(params.tool.result) !== null));
    if (!ended && (params.permissionDisabledReason !== 'inactive' || params.tool.state !== 'running'
        || isToolCallOnOfflineMachine(params))) return params.tool;
    // The question reads as still open. Its own card says whether an answer waits for the resume, which one for a secret can't.
    if (params.tool.permission?.status === 'pending' && isQuestionAnsweredAfterResume(params, { kind: 'user_action', tool: params.tool.name,
        turnId: params.tool.permission.turnId, createdAt: params.tool.permission.requestCreatedAt ?? params.tool.createdAt })) return params.tool;

    // Unsettled calls on a stopped Session read as stopped, like the Session itself, without
    // changing their retained result or approval.
    const permission = params.tool.permission;
    return {
        ...params.tool,
        state: 'error',
        endedWithSession: true,
        ...(permission?.status === 'pending' ? {
            permission: { ...permission, status: 'canceled' as const },
        } : {}),
    };
}
