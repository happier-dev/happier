import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import { formatAgentNameListFolded } from '@/components/capabilities/identity/agentNameList';
import type { WorkTimeLine, WorkTimeLineSegment, WorkTimeMark } from '@/components/sessions/stayInCharge/WorkTimeLines';
import type { WorkItem, WorkProjection } from '@/components/sessions/work/workProjection';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';

import { isUsageLimitedWorkItem } from './usageLimitHelpers';

/** Where now and the reset stand in the picture. It shows the order of things, not a scale: a reset can be hours or days away. */
const NOW_AT = 0.185;
const RESET_AT = 0.765;
const GAP = 0.01;

type Picture = Readonly<{ lines: readonly WorkTimeLine[]; marks: readonly WorkTimeMark[]; accessibilityLabel: string }>;

/** The lead and its helpers that stand still, then those that go on: the same order as the card's sentence. */
export function readUsageLimitCrew(projection: WorkProjection, leadAgentId: string | null) {
    const helpers = [...projection.sessions, ...projection.backgroundRuns, ...projection.workflows];
    return {
        held: helpers.filter(isUsageLimitedWorkItem),
        working: helpers.filter(item => item.status.bucket === 'working' && !isUsageLimitedWorkItem(item)),
        lead: leadAgentId ? { key: 'lead', title: formatAgentLikeIdForDisplay(leadAgentId), agentId: leadAgentId } : null,
    };
}

/** Both ways as lines through time: dark happened, grey goes on, dots stand still. */
export function buildUsageLimitWayPictures(input: Readonly<{
    projection: WorkProjection; leadAgentId: string | null; nowMs: number; resetAtMs: number | null;
}>): Readonly<{ another: Picture; wait: Picture }> {
    const { lead, held, working } = readUsageLimitCrew(input.projection, input.leadAgentId);
    const starts = [...held, ...working].flatMap(item => typeof item.timelineStartedAtMs === 'number' ? [item.timelineStartedAtMs] : []);
    const firstStart = Math.min(...starts, input.nowMs);
    // Who joined later starts later in the picture, and always leaves something dark to see.
    const startsAt = (item: Pick<WorkItem, 'timelineStartedAtMs'>) => typeof item.timelineStartedAtMs !== 'number' || input.nowMs <= firstStart ? 0
        : Math.min(0.6, (item.timelineStartedAtMs - firstStart) / (input.nowMs - firstStart)) * NOW_AT;
    const line = (item: Readonly<{ key: string; title: string; agentId: string | null; timelineStartedAtMs?: number | null }>, waits: boolean): WorkTimeLine => {
        const resumes: WorkTimeLineSegment[] = input.resetAtMs === null ? [{ kind: 'still', from: NOW_AT + GAP, to: 1 }]
            : [{ kind: 'still', from: NOW_AT + GAP, to: RESET_AT - GAP }, { kind: 'goes_on', from: RESET_AT + GAP, to: 1 }];
        return { key: item.key, title: item.title, agentId: item.agentId, segments: [
            { kind: 'done', from: item.key === 'lead' ? 0 : startsAt(item), to: NOW_AT - GAP },
            ...(waits ? resumes : [{ kind: 'goes_on', from: NOW_AT + GAP, to: 1 } as const]),
        ] };
    };
    const marks: WorkTimeMark[] = [
        { key: 'now', at: NOW_AT, label: formatMoment(input.nowMs, input.nowMs), current: true },
        ...(input.resetAtMs === null ? [] : [{ key: 'reset', at: RESET_AT, label: formatMoment(input.resetAtMs, input.nowMs) }]),
    ];
    const still = [...(lead ? [lead] : []), ...held];
    const picture = (waits: boolean, accessibilityLabel: string): Picture => ({
        lines: [...still.map(item => line(item, waits)), ...working.map(item => ({ ...line(item, false), apart: true }))], marks, accessibilityLabel,
    });
    return {
        another: picture(false, t('stayInCharge.anotherPicture')),
        wait: picture(true, t('stayInCharge.waitPicture', { names: formatAgentNameListFolded(still.map(item => item.title), 4), count: still.length })),
    };
}
