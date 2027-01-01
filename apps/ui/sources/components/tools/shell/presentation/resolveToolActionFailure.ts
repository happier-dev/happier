import { EXECUTION_RUN_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { WORKFLOW_OPERATION_PROBLEM_COPY_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { readHappierActionToolFailure } from '@happier-dev/protocol/actions/happierActionToolResult';
import type { ActionFailurePresentationV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionCurrentSessionScopeFailureDetailsV1 } from '@happier-dev/protocol/actions/executor/sessionListAccess';

import { isMachineAgentStartRefusalCode } from '@/components/machines/agents/machineAgentStartRefusalCode';
import { presentExecutionRunResultFailure } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { readHappierActionCallId } from '@/components/sessions/transcript/references/happierActionToolResult';
import { resolveMachineAccessWithdrawalCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { describeFileOutsideSessionFolder, describeQuestionAnswerRefusal, resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { formatApprovalDecisionFailureLabel } from '@/components/approvals/approvalStatusLabel';

export type ToolActionOutcome = 'refused' | 'failed';

export type ToolActionFailurePresentation = Readonly<{
    messageTrust?: ActionFailurePresentationV1['messageTrust'];
    outcome: ToolActionOutcome;
    /** The typed failure code, kept for the open row; never shown as the cause line. */
    code: string;
    cause: string | null;
    /** A short human cause when the typed result names one the product can say in words. */
    summary: string | null;
    /** The executor's own words for the failure ("Timed out after 120000ms"), when it gave any. */
    message: string | null;
}>;

/** The Action vocabulary's policy, permission and authority denials: the call was not allowed, it did not break. */
const REFUSAL_CODES: ReadonlySet<string> = new Set([
    'unsupported_action', 'permission_denied', 'credential_scope_denied', 'action_disabled', 'feature_disabled', 'present_user_required',
    'subtree_denied', 'action_scope_restricted', 'policy_denied_field', 'target_declined', 'denied', 'workspace_write_denied',
    'run_access_denied', 'review_comment_permission_denied', 'review_comment_account_custody_denied',
    'codex_tool_restriction_unsupported_auth', 'permission_exceeds_ceiling',
]);
const REFUSAL_CAUSES: ReadonlySet<string> = new Set(['external_authorization_refused']);

type ScopeCause = ActionCurrentSessionScopeFailureDetailsV1['cause'];
const SCOPE_CAUSE_KIND: Readonly<Record<ScopeCause, 'outside' | 'unverified'>> = {
    target_outside_led_subtree: 'outside',
    current_session_only: 'outside',
    action_scope_restricted: 'outside',
    default_session_unavailable: 'unverified',
    session_scope_unavailable: 'unverified',
    caller_context_unavailable: 'unverified',
    caller_identity_mismatch: 'unverified',
    subtree_observation_unavailable: 'unverified',
};

function resolveCauseSummary(cause: string | null): string | null {
    if (cause === null) return null;
    if (cause === 'unsupported_surface') return t('voice.readiness.short.unavailableHere');
    if (cause === 'machine_manage_required') return t('toolView.actionOutcome.cause.machineManageRequired');
    const questionRefusal = describeQuestionAnswerRefusal(cause);
    if (questionRefusal) return questionRefusal;
    const withdrawal = resolveMachineAccessWithdrawalCopy(cause);
    if (withdrawal) return withdrawal;
    if (cause === 'external_authorization_refused') return t('toolView.actionOutcome.cause.authorizationRefused');
    const scope = Object.hasOwn(SCOPE_CAUSE_KIND, cause) ? SCOPE_CAUSE_KIND[cause as ScopeCause] : null;
    if (scope === 'outside') return t('toolView.actionOutcome.cause.outsideAgentSessions');
    if (scope === 'unverified') return t('toolView.actionOutcome.cause.unverifiedAgentAccess');
    return null;
}

export function toolActionOutcomeLabel(outcome: ToolActionOutcome, code?: string): string {
    const decision = code ? formatApprovalDecisionFailureLabel(code) : null;
    if (decision) return decision;
    return outcome === 'refused' ? t('toolView.actionOutcome.refused') : t('toolView.actionOutcome.failed');
}

function resolveTypedFailureSummary(code: string | null): string | null {
    if (!code) return null;
    return resolveActionExecutionFailureMessage({ ok: false, errorCode: code, error: code }, '', { closedCodesOnly: true }) || null;
}

/**
 * How a first-party Happier Action call that returned a typed failure reads in the transcript:
 * refused (policy, permission or authority said no) or failed (it could not be done), with the
 * cause in words when the typed result names one. Null for every other call.
 */
export function resolveToolActionFailure(tool: ToolCall): ToolActionFailurePresentation | null {
    const failure = readHappierActionToolFailure(tool.name, tool.input, tool.result);
    if (!failure) return null;
    const refused = failure.outcome === 'refused' || isActionApprovalDeclinedErrorCode(failure.code) || REFUSAL_CODES.has(failure.code) || (failure.cause !== null && REFUSAL_CAUSES.has(failure.cause));
    const featureSummary = failure.code === 'feature_disabled' && failure.featureId === 'workflows'
        ? t(WORKFLOW_OPERATION_PROBLEM_COPY_V1.feature_disabled.key) : null;
    // A Run whose Agent couldn't start says itself what was missing; the general sentence would contradict it.
    const runGivesReason = isMachineAgentStartRefusalCode(failure.code) && presentExecutionRunResultFailure(tool.result) !== null;
    // This refusal tells the Agent in words what works instead. The bare code is the one that needs an update.
    const agentToldWhatInstead = failure.code === 'session_input_target_update_required' && failure.message !== null
        && readHappierActionCallId(tool.name, tool.input) === EXECUTION_RUN_SEND_ACTION_ID_V1;
    return {
        outcome: refused ? 'refused' : 'failed',
        code: failure.code,
        cause: failure.cause,
        message: failure.code === 'action_disabled' && failure.cause === 'unsupported_surface'
            ? t('actionConfirmations.turnedOffShortMessage') : failure.message,
        ...(failure.messageTrust ? { messageTrust: failure.messageTrust } : {}),
        summary: runGivesReason ? null : featureSummary ?? formatApprovalDecisionFailureLabel(failure.code) ?? (failure.code === 'codex_tool_restriction_unsupported_auth'
            ? t('toolView.actionOutcome.cause.toolPolicyUnsupportedAuth')
            // The general sentence tells a person to choose a lower mode; here an Agent asked, for example while its plan waits.
            : failure.code === 'permission_exceeds_ceiling' ? t('toolView.actionOutcome.cause.beyondAgentMode')
            : agentToldWhatInstead ? t('toolView.actionOutcome.cause.agentToldWhatInstead') : resolveCauseSummary(failure.cause))
            ?? describeFileOutsideSessionFolder(failure.code, failure.message) ?? resolveTypedFailureSummary(failure.code) ?? resolveTypedFailureSummary(failure.cause),
    };
}
