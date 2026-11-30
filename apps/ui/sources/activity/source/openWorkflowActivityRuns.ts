import { useEffect, useSyncExternalStore } from 'react';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ActivityNonSessionSource } from './activityAttentionSourceTypes';
import type { ActivityWorkflowRunRow } from './buildWorkflowActivityItem';

const openRuns = new Set<ActivityNonSessionSource>();
const subscribers = new Set<() => void>();
let snapshot: readonly ActivityNonSessionSource[] = [];
const empty: readonly ActivityNonSessionSource[] = [];

function publish() {
    snapshot = [...openRuns];
    for (const subscriber of subscribers) subscriber();
}

function subscribe(subscriber: () => void) {
    subscribers.add(subscriber);
    return () => { subscribers.delete(subscriber); };
}

const read = () => snapshot;
const readEmpty = () => empty;
const subscribeInactive = () => () => {};

/** Receives only the exact row the visible Run screen already owns. */
export function usePublishOpenWorkflowActivityRun(
    row: ActivityWorkflowRunRow | undefined | null,
    lifetime: ServerAccountScopeLifetime | null | undefined,
) {
    useEffect(() => {
        if (!row?.summary || !lifetime?.isCurrent()) return;
        const source = { scope: lifetime.scope, workflowRuns: [row] };
        openRuns.add(source);
        publish();
        const remove = () => { if (openRuns.delete(source)) publish(); };
        const retirement = lifetime.onRetire(remove);
        return () => {
            retirement.dispose();
            remove();
        };
    }, [row, lifetime]);
}

export function useOpenWorkflowActivityRuns(enabled: boolean) {
    const get = enabled ? read : readEmpty;
    return useSyncExternalStore(enabled ? subscribe : subscribeInactive, get, get);
}
