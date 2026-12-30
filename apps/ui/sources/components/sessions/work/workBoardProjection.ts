import { resolvePieceGroup, type PieceGroup, type PieceGroupInput } from '@happier-dev/plugin-ui/presentation';

import { isWorkStatusFailure, isWorkStatusNeedsYou } from '@/components/work/status/resolveWorkStatusTone';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import type { WorkItem, WorkProjection } from './workProjection';

export type WorkBoardEntry = Readonly<{ key: string; item: WorkItem; group: PieceGroup }>;

const EMPTY_BOARD: readonly WorkBoardEntry[] = Object.freeze([]);

/** Adapt the Work owner's observed state. Presentation tone is not evidence that an attempt succeeded. */
export function readWorkItemGroupInput(item: WorkItem): PieceGroupInput {
    const { state, bucket, hasCurrentRequest } = item.status;
    if (hasCurrentRequest === true) return { questionWaiting: true };
    if (isWorkStatusFailure(item.status)) return { lastAttempt: 'failed' };
    switch (state) {
        // Work that was ended early is "Stopped" wherever it is shown; only a Task is canceled.
        case 'cancelled':
        case 'canceled':
        case 'stopped':
        case 'expired':
        case 'interrupted':
        case 'skipped':
        case 'not_set_up': return { lastAttempt: 'stopped' };
        case 'waiting_for_review':
        case 'ready_for_review': return { state: 'ready_for_review' };
        case 'succeeded':
        case 'completed': return { state: 'completed' };
        case 'finished_unseen':
        case 'ready':
            return item.kind === 'session' && bucket === 'finished' ? { state: 'completed' } : {};
        case 'waiting':
        case 'blocked':
        case 'usage_limited':
        case 'queued':
        case 'waiting_for_capacity':
        case 'waiting_for_startup_lock':
        case 'paused':
            return { questionWaiting: isWorkStatusNeedsYou(item.status) };
        default:
            return { questionWaiting: isWorkStatusNeedsYou(item.status), running: bucket === 'working' };
    }
}

/** The flat Board list uses the same admitted rows as Work and keeps the references of unchanged cards. */
export function groupWorkForBoard(projection: WorkProjection, previous?: readonly WorkBoardEntry[]): readonly WorkBoardEntry[] {
    const previousByKey = new Map(previous?.map(entry => [entry.key, entry]));
    const rows: WorkBoardEntry[] = [];
    for (const section of [projection.sessions, projection.workflows, projection.backgroundRuns, projection.agents, projection.projectCommands]) {
        for (const item of section) {
            const old = previousByKey.get(item.key);
            if (old?.item === item) {
                rows.push(old);
                continue;
            }
            const group = resolvePieceGroup(readWorkItemGroupInput(item));
            if (group !== null) rows.push({ key: item.key, item, group });
        }
    }
    return rows.length === 0 ? EMPTY_BOARD : retainShallow(previous, rows);
}
