import type { PieceGroupInput } from '@happier-dev/plugin-ui/presentation';

import { isWorkStatusFailure, isWorkStatusNeedsYou } from '@/components/work/status/resolveWorkStatusTone';
import type { WorkItem } from './workProjection';

/** Adapt the Work owner's observed state. Presentation tone is not evidence that an attempt succeeded. */
export function readWorkItemGroupInput(item: Pick<WorkItem, 'kind' | 'status' | 'cause'>): PieceGroupInput {
    const { state, bucket, hasCurrentRequest } = item.status;
    if (hasCurrentRequest === true) return { questionWaiting: true };
    // Its turn ended, but only the person can end what stopped it: a missing sign-in.
    if (isWorkStatusFailure(item.status)) return { lastAttempt: 'failed', ...(item.cause?.waits ? { questionWaiting: true } : {}) };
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
        // A Session at rest came back, whether or not anybody has read it yet.
        case 'unread':
        case 'finished_unseen':
        case 'ready':
            return item.kind === 'session' && !isWorkStatusNeedsYou(item.status) ? { state: 'completed' } : {};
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
