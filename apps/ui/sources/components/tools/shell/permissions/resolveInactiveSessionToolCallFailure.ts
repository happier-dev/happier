import type { ToolCall } from "@happier-dev/session-core/messages";
import type { TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';

type SessionReach = Readonly<{
    tool: ToolCall;
    permissionDisabledReason?: TranscriptPermissionDisabledReason;
    machineOffline?: boolean;
}>;

/**
 * An open call whose Session reads as inactive only because its Machine is offline. Nobody knows yet how it ends;
 * one that waits for permission still waits, and an answer to it is kept until the Machine is back.
 */
export function isToolCallOnOfflineMachine(params: Pick<SessionReach, 'tool' | 'machineOffline'>): boolean {
    return params.machineOffline === true && params.tool.state === 'running';
}

export function resolveInactiveSessionToolCallFailure(params: SessionReach): ToolCall {
    if (params.permissionDisabledReason !== 'inactive') return params.tool;
    if (params.tool.state !== 'running') return params.tool;
    if (isToolCallOnOfflineMachine(params)) return params.tool;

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
