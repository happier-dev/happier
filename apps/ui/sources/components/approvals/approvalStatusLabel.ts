import { readActionApprovalDeclineDisposition } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readToolResultDeclinedApproval, type DeclinedApprovalDisposition } from '@happier-dev/session-core/tools';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { readApprovalExecutionFailure } from '@happier-dev/protocol/approvals/approvalExecutionFailure';
import { ApprovalRequestV2StatusSchema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { isRequesterAppSecondOpinionV1, isTargetApproval } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { SESSION_PENDING_RESET_START_CANCEL_ACTION_ID_V1, SESSION_PENDING_WITHDRAW_ACTION_ID_V1,
    SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SessionPendingWithdrawResultV1Schema } from '@happier-dev/protocol/sessions/control/pendingWithdrawV1';
import { SessionSpawnNewResultV1AnswerSchema, projectSessionSpawnedEffectV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { ToolCall } from '@happier-dev/session-core/messages';

import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { t } from '@/text';
import { isRefusingPermissionChoice, presentNativePermissionChoiceLabels } from '@/sync/ops/sessionPermissionChoices';
import { readConfidentialFillSettlement } from './confidentialSecretApprovalModel';

/** The request lifecycle uses the same words in its detail and retained tab. */
export function formatApprovalStatusLabel(status: string): string {
    switch (status) {
        case 'open': return t('approvals.status.open');
        case 'approved': return t('approvals.status.approved');
        case 'executing': return t('approvals.status.executing');
        case 'rejected': return t('approvals.status.rejected');
        case 'executed': return t('approvals.status.executed');
        case 'failed': return t('approvals.status.failed');
        case 'outcome_unknown': return t('automations.detail.runMeta.dispatchState.outcomeUnknown');
        case 'canceled': return t('approvals.status.canceled');
        case 'not_entered': return t('approvals.status.notEntered');
        case 'not_run': return t('approvals.status.notRun');
        default: return status;
    }
}

/** What an approved request that waits for a press says. A second opinion may have got partway before it was interrupted. */
export function formatApprovedWaitingNote(request: ApprovalRequest | TargetActionApprovalRequestV1): string {
    return !isTargetApproval(request) && request.v === 2 && isRequesterAppSecondOpinionV1(request)
        ? t('errors.scmOutcomeUnknown') : t('approvals.approvedNotStarted');
}

/** A person's decision keeps the request's vocabulary when projected into an Action result. */
export function formatApprovalDecisionFailureLabel(code: string): string | null {
    const disposition = readActionApprovalDeclineDisposition(code);
    return disposition ? formatApprovalStatusLabel(disposition) : null;
}

/** Use the matched request or the decision retained by the Action result for a blocked tool. */
export function formatToolApprovalDecisionLabel(tool: ToolCall, matchedApproval?: DeclinedApprovalDisposition | null): string | null {
    const disposition = matchedApproval ?? readToolResultDeclinedApproval(tool);
    return disposition ? formatApprovalStatusLabel(disposition) : null;
}

/** Shell permissions retain the same decision vocabulary as Action approvals. */
export function formatToolPermissionDecisionLabel(permission: ToolCall['permission']): string | null {
    if (permission?.status === 'canceled') return formatApprovalStatusLabel('canceled');
    if (permission?.status !== 'denied') return null;
    const actor = permission.decisionActor?.kind;
    // A reloaded transcript keeps which offered answer was given, but not by whom.
    if (actor ? actor !== 'accountUser' && actor !== 'externalHuman' : !permission.nativeChoice) return null;
    return formatApprovalStatusLabel(permission.decision === 'abort' ? 'canceled' : 'rejected');
}

/** A native answer reads as the offered choice that was applied, in the words its button had, never a normalized decision word. */
export function resolveNativePermissionAnswer(permission: ToolCall['permission']): Readonly<{ label: string; refused: boolean }> | null {
    const chosen = permission?.nativeChoice;
    if (!chosen || permission.status === 'pending' || permission.status === 'canceled') return null;
    const choices = permission.nativeChoices?.choices ?? [];
    const index = choices.findIndex(candidate => candidate.id === chosen.choiceId);
    const choice = choices[index];
    if (!choice) return null;
    return { label: presentNativePermissionChoiceLabels(choices)[index]!, refused: isRefusingPermissionChoice(choice) };
}

/** A new Session was asked for and nobody confirmed that it exists. One the computer accepted is under way. */
export function isSessionStartUnconfirmed(actionId: string, result: unknown): boolean {
    if (actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1) return false;
    const start = SessionSpawnNewResultV1AnswerSchema.safeParse(result);
    return start.success && start.data.type === 'pending' && projectSessionSpawnedEffectV1(start.data) === 'unknown';
}

/**
 * The status a request reads as: an executed receipt whose Action refused its effect is Failed,
 * and a confidential entry reads as what became of the entry. The detail page and the retained tab
 * both read it, so they cannot disagree. Pass a failure the caller already read to avoid reading it twice.
 */
export function resolveApprovalDisplayStatus(
    request: ApprovalRequest,
    failure: ReturnType<typeof readApprovalExecutionFailure> = readApprovalExecutionFailure(request),
): string {
    if (request.status === 'outcome_unknown') return request.status;
    if (request.execution?.ok && (request.actionId === SESSION_PENDING_RESET_START_CANCEL_ACTION_ID_V1
        || request.actionId === SESSION_PENDING_WITHDRAW_ACTION_ID_V1)) {
        const withdrawal = SessionPendingWithdrawResultV1Schema.safeParse(request.execution.result);
        if (withdrawal.success && withdrawal.data.outcome === 'delivery_unknown') return 'outcome_unknown';
    }
    if (request.execution?.ok && isSessionStartUnconfirmed(request.actionId, request.execution.result)) return 'outcome_unknown';
    const fill = readConfidentialFillSettlement(request);
    if (fill && fill.status !== 'filled') {
        return fill.status === 'refused' ? 'not_entered' : fill.status === 'unknown' ? 'outcome_unknown' : 'canceled';
    }
    // A request refused before its effect was attempted did not fail: nothing ran.
    return failure ? failure.effectAttempted === false ? 'not_run' : 'failed' : request.status;
}

/** A contributed Action whose receipt proves that nothing started did not fail. */
export function resolveTargetApprovalDisplayStatus(request: Pick<TargetActionApprovalRequestV1, 'status' | 'execution'>): string {
    return request.status === 'failed' && request.execution?.effectAttempted === false ? 'not_run' : request.status;
}

/**
 * Lifecycle statuses whose outcome only the request body decides: {@link resolveApprovalDisplayStatus}
 * reads an execution as Failed, Not run, Not entered or Outcome unknown, and the header has no execution.
 */
const BODY_DECIDED_APPROVAL_STATUSES: ReadonlySet<string> = new Set(['executed', 'failed']);

/**
 * The tab's status: from the loaded request, of any approval family, when this device holds its body.
 * The stored header carries only the lifecycle, so without the body it names no outcome the body
 * could contradict.
 */
export function readApprovalArtifactDisplayStatus(artifact: Pick<DecryptedArtifact, 'header' | 'body'>): string | null {
    const parsed = typeof artifact.body === 'string'
        ? approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body) : null;
    if (parsed) return parsed.family === 'built_in' ? resolveApprovalDisplayStatus(parsed.request) : resolveTargetApprovalDisplayStatus(parsed.request);
    const status = ApprovalRequestV2StatusSchema.safeParse(artifact.header?.approvalStatus);
    return status.success && !BODY_DECIDED_APPROVAL_STATUSES.has(status.data) ? status.data : null;
}
