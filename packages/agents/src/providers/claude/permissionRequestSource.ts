export const CLAUDE_LOCAL_PERMISSION_BRIDGE_REQUEST_SOURCE = 'claude_local_permission_bridge' as const;
export const CLAUDE_LOCAL_PERMISSION_BRIDGE_STOPPED_REASON = 'Local permission bridge stopped' as const;
export const CLAUDE_UNIFIED_TERMINAL_DIALOG_CHOICE_REQUEST_SOURCE = 'claude_unified_terminal_dialog_choice' as const;
/**
 * Completion reason of a dialog-choice request the CLI withdrew because the dialog is no
 * longer open in Claude's terminal. The request is recorded as `canceled`, but the CLI only
 * observed that the dialog is gone: whether and how it was answered there is unknown.
 * Released CLIs emit this exact value, so it must not change.
 */
export const CLAUDE_DIALOG_RESOLVED_IN_TERMINAL_REASON = 'claude_dialog_resolved_in_terminal' as const;
/** The same outcome for the startup resume dialog, which has its own released reason value. */
export const CLAUDE_RESUME_DIALOG_RESOLVED_IN_TERMINAL_REASON = 'resume_dialog_resolved_in_terminal' as const;

export function isClaudeDialogResolvedInTerminalReason(reason: unknown): boolean {
    return reason === CLAUDE_DIALOG_RESOLVED_IN_TERMINAL_REASON
        || reason === CLAUDE_RESUME_DIALOG_RESOLVED_IN_TERMINAL_REASON;
}

type ClaudeLocalPermissionBridgeAgentStateRequest = Readonly<{
    source: typeof CLAUDE_LOCAL_PERMISSION_BRIDGE_REQUEST_SOURCE;
}>;

type ClaudeUnifiedTerminalDialogChoiceAgentStateRequest = Readonly<{
    source: typeof CLAUDE_UNIFIED_TERMINAL_DIALOG_CHOICE_REQUEST_SOURCE;
}>;

export function isClaudeLocalPermissionBridgeAgentStateRequest(
    request: unknown,
): request is ClaudeLocalPermissionBridgeAgentStateRequest {
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
        return false;
    }

    return (request as { source?: unknown }).source === CLAUDE_LOCAL_PERMISSION_BRIDGE_REQUEST_SOURCE;
}

export function isClaudeUnifiedTerminalDialogChoiceAgentStateRequest(
    request: unknown,
): request is ClaudeUnifiedTerminalDialogChoiceAgentStateRequest {
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
        return false;
    }

    return (request as { source?: unknown }).source === CLAUDE_UNIFIED_TERMINAL_DIALOG_CHOICE_REQUEST_SOURCE;
}
