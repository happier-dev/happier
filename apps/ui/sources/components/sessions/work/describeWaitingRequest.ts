import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { normalizeToolNameForView } from '@happier-dev/session-core/tools';
import type { SessionPendingRequest } from '@happier-dev/session-core/pending';

import { summarizeQuestion } from '@/activity/presentation/questionSummary';
import { readExitPlanInput, type ExitPlanInput } from '@/components/sessions/plans/exitPlanApproval';
import { formatPermissionRequestDisplayHeadline, formatPermissionRequestDisplaySummary } from '@/components/tools/shell/permissions/presentation/permissionRequestDisplaySummary';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { stripMarkdown } from '@/utils/sessions/messageUtils';

/** A plan in one line: its opening words, or the Tasks it names. */
function describeWaitingPlan(text: string | null, tasks: ExitPlanInput['tasks']): string {
    const title = t('session.planOutput.title');
    const opening = (text ?? '').split(/\r?\n/).map(line => stripMarkdown(line).trim())
        .find(line => line.length > 0 && line.toLowerCase() !== title.toLowerCase());
    return joinHappierFacts(title, opening ?? tasks?.map(task => task.title).join(', '));
}

/** What a Session waits for, in words, for a card that leads to its chat: the plan, the permission or the question. */
export function describeWaitingRequest(session: Session | null, request: SessionPendingRequest | undefined): string | null {
    if (!request) {
        const plan = session?.agentState?.waitingSessionPlanOfferV1?.offer.plan;
        return plan ? describeWaitingPlan(plan.summary, plan.tasks ?? null) : null;
    }
    if (normalizeToolNameForView(request.tool) === 'ExitPlanMode') {
        const { plan, tasks } = readExitPlanInput(request.arguments);
        return describeWaitingPlan(plan, tasks);
    }
    if (request.kind !== 'permission') return summarizeQuestion(request).prompt || null;
    const tool = { toolName: request.tool, toolInput: request.arguments };
    return formatPermissionRequestDisplayHeadline({ ...tool, metadata: session?.metadata ?? null }) ?? formatPermissionRequestDisplaySummary(tool);
}
