/** Claude uses one safetyCheck kind for several distinct safeguards. */
const REMOVAL_SAFETY_CHECK_REASON = /^(?:Dangerous rm(?:dir)? operation\b|This command could not be (?:fully )?checked for dangerous rm operations\b|Checking this command took too long, and it may remove files\b)/;

export type ClaudeNativePermissionFacts = Readonly<{
    requireExplicitApproval?: true;
    removalSafetyCheck?: true;
}>;

/** Read the provider-owned origin before interpreting its human-readable reason. */
export function readClaudeNativePermissionFacts(request: Readonly<{
    tool_name?: unknown;
    decision_reason?: unknown;
    decision_reason_type?: unknown;
    decision_reason_hook_event?: unknown;
    requires_user_interaction?: unknown;
    suppress_always_allow_rule?: unknown;
}>): ClaudeNativePermissionFacts {
    const source = request.decision_reason_type;
    const requiresUser = request.requires_user_interaction === true;
    const requireExplicitApproval = requiresUser || request.suppress_always_allow_rule === true
        || source === 'rule' || source === 'safetyCheck'
        || (source === 'hook' && request.decision_reason_hook_event === 'PreToolUse');
    const removalSafetyCheck = source === 'safetyCheck' && !requiresUser && request.tool_name === 'Bash'
        && typeof request.decision_reason === 'string'
        && REMOVAL_SAFETY_CHECK_REASON.test(request.decision_reason.trim());
    return {
        ...(requireExplicitApproval ? { requireExplicitApproval: true } : {}),
        ...(removalSafetyCheck ? { removalSafetyCheck: true } : {}),
    };
}
