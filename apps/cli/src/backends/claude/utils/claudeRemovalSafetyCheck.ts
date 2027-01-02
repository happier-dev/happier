/** Claude uses one safetyCheck kind for several distinct safeguards. */
const REMOVAL_SAFETY_CHECK_REASON = /^(?:Dangerous rm(?:dir)? operation\b|This command could not be (?:fully )?checked for dangerous rm operations\b|Checking this command took too long, and it may remove files\b)/;

export type ClaudeNativePermissionFacts = Readonly<{
    requireExplicitApproval?: true;
    removalSafetyCheck?: true;
    /** An ask rule or hook also applies, or Claude cannot say whether one does. */
    removalNeedsOtherApproval?: true;
}>;

/** Read the provider-owned origin before interpreting its human-readable reason. */
export function readClaudeNativePermissionFacts(request: Readonly<{
    tool_name?: unknown;
    decision_reason?: unknown;
    decision_reason_type?: unknown;
    decision_reason_hook_event?: unknown;
    requires_user_interaction?: unknown;
    suppress_always_allow_rule?: unknown;
    classifier_approvable?: unknown;
    matched_ask_rule?: unknown;
    hook_asked?: unknown;
}>): ClaudeNativePermissionFacts {
    const source = request.decision_reason_type;
    const requiresUser = request.requires_user_interaction === true;
    const requireExplicitApproval = requiresUser || request.suppress_always_allow_rule === true
        || source === 'rule' || source === 'safetyCheck'
        || (source === 'hook' && request.decision_reason_hook_event === 'PreToolUse');
    // A compound command reports its subcommand results as the origin. Claude sets
    // classifier_approvable to false there only when one of them is a manual safety check.
    const compoundSafetyCheck = source === 'subcommandResults' && request.classifier_approvable === false;
    const removalSafetyCheck = (source === 'safetyCheck' || compoundSafetyCheck) && !requiresUser && request.tool_name === 'Bash'
        && typeof request.decision_reason === 'string'
        && REMOVAL_SAFETY_CHECK_REASON.test(request.decision_reason.trim());
    // Claude omits an ask rule that another subcommand matched, so a compound result never rules one out.
    const removalNeedsOtherApproval = removalSafetyCheck
        && (compoundSafetyCheck || request.matched_ask_rule != null || request.hook_asked === true);
    return {
        ...(requireExplicitApproval ? { requireExplicitApproval: true } : {}),
        ...(removalSafetyCheck ? { removalSafetyCheck: true } : {}),
        ...(removalNeedsOtherApproval ? { removalNeedsOtherApproval: true } : {}),
    };
}
