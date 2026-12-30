export interface SessionHookData {
    session_id?: string;
    sessionId?: string;
    transcript_path?: string;
    transcriptPath?: string;
    cwd?: string;
    hook_event_name?: string;
    hookEventName?: string;
    source?: string;
    [key: string]: unknown;
}

export interface PermissionHookData {
    session_id?: string;
    sessionId?: string;
    transcript_path?: string;
    transcriptPath?: string;
    cwd?: string;
    hook_event_name?: string;
    hookEventName?: string;
    permission_mode?: string;
    permissionMode?: string;
    tool_name?: string;
    toolName?: string;
    tool_input?: unknown;
    toolInput?: unknown;
    tool_use_id?: string;
    toolUseId?: string;
    [key: string]: unknown;
}

export interface PermissionHookResponse {
    continue: boolean;
    suppressOutput?: boolean;
    stopReason?: string;
    systemMessage?: string;
    hookSpecificOutput?: {
        hookEventName?: 'PermissionRequest' | 'PreToolUse';
        decision?: {
            behavior: 'allow' | 'deny';
            message?: string;
            interrupt?: boolean;
            updatedInput?: unknown;
            updatedPermissions?: unknown;
        };
        permissionDecision?: 'allow' | 'ask' | 'deny';
        permissionDecisionReason?: string;
        updatedInput?: unknown;
        [key: string]: unknown;
    };
    [key: string]: unknown;
}

export function readPermissionHookEventName(data: PermissionHookData): 'PermissionRequest' | 'PreToolUse' {
    const hookEventName = data.hook_event_name || data.hookEventName;
    return hookEventName === 'PreToolUse' ? 'PreToolUse' : 'PermissionRequest';
}

export function readPermissionHookMode(data: PermissionHookData): string | null {
    for (const value of [data.permission_mode, data.permissionMode]) {
        if (typeof value === 'string' && value.trim().length > 0) return value.trim();
    }
    return null;
}

export function buildPreToolUseAskResponse(permissionDecisionReason?: string): PermissionHookResponse {
    return {
        continue: true,
        suppressOutput: true,
        hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'ask',
            ...(permissionDecisionReason === undefined ? {} : { permissionDecisionReason }),
        },
    };
}

export function buildDefaultPermissionHookResponse(
    data: PermissionHookData = {},
    unlistedTools?: 'ask' | 'deny',
): PermissionHookResponse {
    return {
        continue: true,
        suppressOutput: true,
        hookSpecificOutput: {
            hookEventName: readPermissionHookEventName(data),
            ...(unlistedTools === 'deny' ? {
                permissionDecision: 'deny',
                decision: { behavior: 'deny', message: 'Happier permission authority is unavailable.' },
            } : {}),
        },
    };
}

