import { maybeParseJson } from '@happier-dev/protocol/activity/parseJson';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { formatApprovalStatusLabel } from '@/components/approvals/approvalStatusLabel';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';
import { t } from '@/text';

/** Whether an answer is the person's changed plan, which goes to the Agent as the plan's own fields. */
function isChangedPlan(answer: unknown): boolean {
    const { plan } = readRecord(maybeParseJson(answer));
    return typeof plan === 'string' && plan.trim().length > 0;
}

export type OfferedPlanAnswer = Readonly<{ label: string; glyph: 'check' | 'pencil-simple' | 'minus-circle' }>;

/** What the person answered to a plan an Agent offered. The stored answer names no text, so a reloaded change is read from the call's result. */
export function readOfferedPlanAnswer(tool: Pick<ToolCall, 'name' | 'permission' | 'result'>): OfferedPlanAnswer | null {
    if (normalizeToolNameForView(tool.name) !== 'ExitPlanMode') return null;
    const { permission } = tool;
    if (permission?.status === 'approved') return { label: t('session.planOutput.youStarted'), glyph: 'check' };
    if (permission?.status !== 'denied') return null;
    return [permission.nativeChoice?.feedback, permission.reason, tool.result].some(isChangedPlan)
        ? { label: t('session.planOutput.changed'), glyph: 'pencil-simple' }
        : { label: formatApprovalStatusLabel('rejected'), glyph: 'minus-circle' };
}
