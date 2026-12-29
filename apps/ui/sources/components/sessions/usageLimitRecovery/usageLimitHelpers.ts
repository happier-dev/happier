import { formatAgentNameListFolded } from '@/components/capabilities/identity/agentNameList';
import type { WorkItem, WorkProjection } from '@/components/sessions/work/workProjection';
import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import { t } from '@/text';

const SHOWN_NAMES = 4;

/** At its provider's limit, with or without a reset time the projection waits for. */
export function isUsageLimitedWorkItem(item: WorkItem): boolean {
    return item.waitingUntilMs !== undefined || item.status.state === 'usage_limited';
}

/**
 * Who a limit holds up and who works on beside it, from the Session's one Work projection. The lead stands
 * still by definition: only its own limit card asks. Null without a helper on either side, so an ordinary
 * chat's card reads as it always did.
 */
export function describeUsageLimitHelpers(projection: WorkProjection, leadAgentId: string | null): string | null {
    const helpers = [...projection.sessions, ...projection.backgroundRuns, ...projection.workflows];
    const held = helpers.filter(isUsageLimitedWorkItem);
    const working = helpers.filter(item => item.status.bucket === 'working' && !isUsageLimitedWorkItem(item));
    if (held.length === 0 && working.length === 0) return null;
    const still = [...(leadAgentId ? [formatAgentLikeIdForDisplay(leadAgentId)] : []), ...held.map(item => item.title)];
    const agents = new Set(working.map(item => item.agentId));
    const agentId = agents.size === 1 ? working[0]!.agentId : null;
    const on = { names: formatAgentNameListFolded(working.map(item => item.title), SHOWN_NAMES), count: working.length };
    return [
        still.length > 0 ? t('stayInCharge.standsStill', { names: formatAgentNameListFolded(still, SHOWN_NAMES), count: still.length }) : null,
        working.length === 0 ? null
            : agentId ? t('stayInCharge.goesOnWith', { ...on, agent: formatAgentLikeIdForDisplay(agentId) })
                : t('stayInCharge.goesOn', on),
    ].filter(Boolean).join(' ');
}
