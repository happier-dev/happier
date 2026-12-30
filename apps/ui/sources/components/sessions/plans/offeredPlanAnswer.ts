import { maybeParseJson } from '@happier-dev/protocol/activity/parseJson';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { formatApprovalStatusLabel } from '@/components/approvals/approvalStatusLabel';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';
import { t } from '@/text';

const CHANGED_PLAN_OPENING = 'The person changed your plan.';
const DECLINED_PLAN_OPENING = 'The person decided against this plan.';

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
export function declinedPlanAnswer(): string {
    return `${DECLINED_PLAN_OPENING} This is their answer, not an error, and no work has started. `
        + "Stop here: don't start the work, and don't offer this plan again unless they ask for it. If they want something else, they will write to you.";
}

/** Whether an answer's words were written for the Agent. The call's own row already says what the person answered. */
export function isPlanAnswerForAgent(answer: string): boolean {
    return answer.startsWith(DECLINED_PLAN_OPENING) || isChangedPlan(answer);
}

/** Whether an answer is the person's changed plan. Earlier answers are the plan's fields without words. */
function isChangedPlan(answer: unknown): boolean {
    const fields = typeof answer === 'string' && answer.startsWith(CHANGED_PLAN_OPENING) ? answer.slice(answer.indexOf('{')) : answer;
    const { plan } = readRecord(maybeParseJson(fields));
    return typeof plan === 'string' && plan.trim().length > 0;
}

export type OfferedPlanAnswer = Readonly<{
    label: string;
    glyph: 'check' | 'pencil-simple' | 'minus-circle';
    /** What the answered card says to the person who answered. */
    own?: string;
}>;

/** What the person answered to a plan an Agent offered. The stored answer names no text, so a reloaded change is read from the call's result. */
export function readOfferedPlanAnswer(tool: Pick<ToolCall, 'name' | 'permission' | 'result'>): OfferedPlanAnswer | null {
    if (normalizeToolNameForView(tool.name) !== 'ExitPlanMode') return null;
    const { permission } = tool;
    if (permission?.status === 'approved') return { label: t('session.planOutput.youStarted'), glyph: 'check', own: t('session.planOutput.startedByYou') };
    // The Agent's turn ended before anybody answered, for example because the computer restarted.
    if (permission?.status === 'canceled') return { label: t('session.planOutput.closed'), glyph: 'minus-circle' };
    if (permission?.status !== 'denied') return null;
    return [permission.nativeChoice?.feedback, permission.reason, tool.result].some(isChangedPlan)
        ? { label: t('session.planOutput.changed'), glyph: 'pencil-simple', own: t('session.planOutput.changedBelow') }
        : { label: formatApprovalStatusLabel('rejected'), glyph: 'minus-circle' };
}
