import { CHANGED_PLAN_OPENING, DECLINED_PLAN_OPENING, isNativePlanRevisionFeedback } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { selectOldestPendingRequest, type SessionPendingRequest } from '@happier-dev/session-core/pending';
import { buildSessionPermissionChoiceActionAnswer, getSessionPermissionChoiceKind, type SessionPermissionChoice } from '@/sync/ops/sessionPermissionChoices';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { formatApprovalStatusLabel } from '@/components/approvals/approvalStatusLabel';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';
import type { PendingNativeAnswerContent } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { isChangedPlan } from './changedPlanText';

export function readPlanChangeOwnerOnly(error: unknown): HappyError | undefined {
    return error instanceof HappyError && error.code === 'permission_response_invalid'
        && error.failureCause?.phase === 'rpc.handler.permission.native_choice'
        && error.failureCause.errorCode === 'policy_denied_field' ? error : undefined;
}

/**
 * What the Agent reads when the person changed its plan: the plan's own fields after plain words. Providers mark every
 * answer but Start as an error, and a real Claude then repeated the change in the chat and never offered the plan again.
 */
export function changedPlanAnswer(toolName: string, plan: Readonly<Record<string, unknown>>): string {
    return `${CHANGED_PLAN_OPENING} This is not an error, and no work has started. The changed plan follows. `
        + `Take over the changes, also in the plan's file if it has one, and call ${toolName} again now with the whole changed plan. `
        + `Repeating it in the chat doesn't show it to the person as a plan.\n\n${JSON.stringify(plan)}`;
}

/** What the Agent reads after "Don't do this". On a bare refusal a real Claude told the person their plan was still waiting for approval. */
export function declinedPlanAnswer(offer?: Readonly<{ summary: string; key: string }>): string {
    return `${DECLINED_PLAN_OPENING} This is their answer, not an error, and no work has started. `
        + "Stop here: don't start the work, and don't offer this plan again unless they ask for it. If they want something else, they will write to you."
        + (offer ? `\n\nRefused offer: ${offer.key}\nPlan: ${offer.summary}` : '');
}

export function isDeclinedPlanAnswer(text: string | undefined): boolean {
    return text?.startsWith(DECLINED_PLAN_OPENING) ?? false;
}

/** Whether an answer's words were written for the Agent. The call's own row already says what the person answered. */
export function isPlanAnswerForAgent(answer: string): boolean {
    return isDeclinedPlanAnswer(answer) || isChangedPlan(answer);
}

/** Select the foreground plan from the Session's unanswered permissions. */
export function selectWaitingPlanRequest(requests: readonly SessionPendingRequest[]): SessionPendingRequest | null {
    return selectOldestPendingRequest(requests.filter(request => !request.inSidechain && normalizeToolNameForView(request.tool) === 'ExitPlanMode'));
}

/** The same decline with feedback serves the card and the Session message field. */
export function buildOfferedPlanRevisionAnswer(choice: SessionPermissionChoice | undefined, feedback: string) {
    if (!choice) return { approved: false as const, reason: feedback };
    const { nativeChoice } = buildSessionPermissionChoiceActionAnswer(choice, feedback);
    return { ...choice.response, ...(nativeChoice ? { nativeChoice } : {}) };
}

export function selectOfferedPlanDecline(choices: readonly SessionPermissionChoice[]): SessionPermissionChoice | undefined {
    return choices.find(choice => getSessionPermissionChoiceKind(choice) === 'deny');
}

/**
 * A kept plan answer uses the Agent's choice ID when present. The permission footer's `presentGivenPermissionAnswer`
 * reads `approved` when it can't match the choice ID to an offered choice.
 */
export function readWaitingPlanAnswer(given: PendingNativeAnswerContent, start: SessionPermissionChoice | undefined): 'start' | 'change' | 'decline' {
    const choice = given.nativeChoice;
    if (choice ? choice.choiceId === start?.response.nativeChoice?.choiceId : given.approved) return 'start';
    const words = choice?.feedback ?? given.reason;
    return isNativePlanRevisionFeedback(words) ? 'change' : 'decline';
}

/** Read the person's words from the settled answer, including a legacy reply. */
export function readOfferedPlanRevisionText(tool: Pick<ToolCall, 'name' | 'permission'>): string | undefined {
    if (normalizeToolNameForView(tool.name) !== 'ExitPlanMode' || tool.permission?.status !== 'denied') return;
    const text = tool.permission.nativeChoice?.feedback ?? tool.permission.reason;
    return isNativePlanRevisionFeedback(text) && !isChangedPlan(text) ? text ?? undefined : undefined;
}

export type OfferedPlanAnswer = Readonly<{
    label: string;
    glyph: 'check' | 'pencil-simple' | 'minus-circle';
    /** What the answered card says to the person who answered. */
    own?: string;
}>;

/** What the person answered to a plan an Agent offered. Legacy replies can be recovered from the call's result. */
export function readOfferedPlanAnswer(tool: Pick<ToolCall, 'name' | 'permission' | 'result'>): OfferedPlanAnswer | null {
    if (normalizeToolNameForView(tool.name) !== 'ExitPlanMode') return null;
    const { permission } = tool;
    if (permission?.status === 'approved') return { label: t('session.planOutput.youStarted'), glyph: 'check', own: t('session.planOutput.startedByYou') };
    // The Agent's turn ended before anybody answered, for example because the computer restarted.
    if (permission?.status === 'canceled') return { label: t('session.planOutput.closed'), glyph: 'minus-circle' };
    if (permission?.status !== 'denied') return null;
    return readOfferedPlanRevisionText(tool) || [permission.nativeChoice?.feedback, permission.reason, tool.result].some(isChangedPlan)
        ? { label: t('session.planOutput.changed'), glyph: 'pencil-simple', own: t('session.planOutput.changedBelow') }
        : { label: formatApprovalStatusLabel('rejected'), glyph: 'minus-circle' };
}
