import { loadSyncTuning } from '@/sync/runtime/syncTuning';

/**
 * How many hidden retained Session layers stay mounted. A mounted Session layer registers a transcript
 * retention consumer (`useSessionSurfaceActivation`), which protects its transcript from eviction, so the
 * bound is the transcript retention keep count itself rather than a second limit.
 */
export function readRetainedSessionLayerKeepCount(): number {
    return loadSyncTuning().sessionTranscriptRetentionRecentKeepCount;
}

/**
 * The hidden Session layers to unmount: every hidden layer except the `keepCount` most recently presented.
 * A layer that was never presented has no order and is not mounted, so it is never selected. A revisit
 * remounts from the persisted draft and viewport. Used by the workspace tab host (`WorkspaceShell`) and the
 * phone Session stack (`PhoneRetainedSessionViews`).
 */
export function selectUnmountedHiddenSessionLayers<K>(
    hiddenKeys: Iterable<K>,
    presentedOrder: ReadonlyMap<K, number>,
    keepCount: number,
): ReadonlySet<K> {
    const presented: Array<Readonly<{ key: K; order: number }>> = [];
    for (const key of hiddenKeys) {
        const order = presentedOrder.get(key);
        if (order !== undefined) presented.push({ key, order });
    }
    const keep = Math.max(0, Math.trunc(keepCount));
    if (presented.length <= keep) return EMPTY_KEYS as ReadonlySet<K>;
    presented.sort((left, right) => right.order - left.order);
    return new Set(presented.slice(keep).map(entry => entry.key));
}

const EMPTY_KEYS: ReadonlySet<never> = new Set();
