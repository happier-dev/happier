import { useMemo, useRef } from 'react';

import { isWorkStatusFailure, isWorkStatusNeedsYou } from '@/components/work/status/resolveWorkStatusTone';
import { compareNewestFirst, isAnswerable, orderNeedsYou } from '@/components/work/status/waitingWorkOrder';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { retainShallow } from '@/sync/domains/state/structuralSharing';

import { useSessionWorkSources } from '../../work/sessionWorkSources';
import type { WorkItem, WorkProjection } from '../../work/workProjection';

export type SessionOverviewGroups = Readonly<{
    needsYou: readonly WorkItem[];
    didntWork: readonly WorkItem[];
    ongoing: readonly WorkItem[];
}>;

const EMPTY_ITEMS: readonly WorkItem[] = Object.freeze([]);
const EMPTY_GROUPS: SessionOverviewGroups = Object.freeze({
    needsYou: EMPTY_ITEMS,
    didntWork: EMPTY_ITEMS,
    ongoing: EMPTY_ITEMS,
});

export function projectSessionOverviewGroups({ projection }: Readonly<{ projection: WorkProjection | null }>): SessionOverviewGroups {
    if (!projection) return EMPTY_GROUPS;
    const needsYou: WorkItem[] = [];
    const didntWork: WorkItem[] = [];
    const ongoing: WorkItem[] = [];
    const seen = new Set<string>();

    function visit(item: WorkItem) {
        if (seen.has(item.key)) return;
        seen.add(item.key);
        const { status } = item;
        const failed = isWorkStatusFailure(status);
        if (isWorkStatusNeedsYou(status) && (!failed || status.hasCurrentRequest || status.attentionType === 'approval')) {
            needsYou.push(item);
        } else if (failed) {
            didntWork.push(item);
        } else if (status.bucket === 'working' || status.bucket === 'offline') {
            ongoing.push(item);
        }
        for (const command of item.projectCommands ?? EMPTY_ITEMS) visit(command);
    }

    for (const items of [projection.sessions, projection.workflows, projection.backgroundRuns, projection.agents, projection.projectCommands]) {
        for (const item of items) visit(item);
    }
    // Undated outcomes follow dated ones. Equal dates retain projection order.
    didntWork.sort((left, right) => compareNewestFirst(left.outcomeAtMs ?? left.atMs, right.outcomeAtMs ?? right.atMs));
    return {
        needsYou: needsYou.length
            ? orderNeedsYou(needsYou.map(item => ({ row: item, answerable: isAnswerable(item.status), at: item.atMs }))) : EMPTY_ITEMS,
        didntWork: didntWork.length ? didntWork : EMPTY_ITEMS,
        ongoing: ongoing.length ? ongoing : EMPTY_ITEMS,
    };
}

export function useSessionOverviewGroups(address: SessionAddress | null): SessionOverviewGroups {
    const sources = useSessionWorkSources();
    const projection = address && sources?.serverId === address.serverId && sources.sessionId === address.sessionId
        ? sources.projection : null;
    const previous = useRef(EMPTY_GROUPS);
    return useMemo(() => {
        const next = projectSessionOverviewGroups({ projection });
        const retained = retainShallow(previous.current, {
            needsYou: retainShallow(previous.current.needsYou, next.needsYou),
            didntWork: retainShallow(previous.current.didntWork, next.didntWork),
            ongoing: retainShallow(previous.current.ongoing, next.ongoing),
        });
        previous.current = retained;
        return retained;
    }, [projection]);
}
