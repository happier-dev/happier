import { ReviewListRequestV1Schema, type ReviewListRequestV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { retainKeyedRows, retainShallow } from '@/sync/domains/state/structuralSharing';
import { isAuthoritativeScopedSnapshotRefusalKind } from '@/sync/domains/scope/scopedSnapshotFacts';
import type { OpenedReviewListPage, OpenedReviewListRow } from '@/sync/api/reviews/list';
import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';

export type ReviewListSnapshot = Readonly<{
    items: ReadonlyArray<OpenedReviewListRow> | null;
    openedTitles?: ReadonlyMap<string, string | null>;
    cursor: string | null;
    status: 'idle' | 'loading' | 'refreshing' | 'loading_more' | 'ready' | 'error';
    error: HomeActionFailure | null;
    stale: boolean;
}>;
const EMPTY: ReviewListSnapshot = Object.freeze({ items: null, cursor: null, status: 'idle', error: null, stale: true });
const snapshots = new Map<string, ReviewListSnapshot>();
const listeners = new Map<string, Set<() => void>>();
const requestFields = Object.keys(ReviewListRequestV1Schema.shape).sort() as (keyof ReviewListRequestV1)[];

export function reviewListKey(scope: ServerAccountScope, input: ReviewListRequestV1): string {
    return serverAccountScopedResourceKey(scope, 'reviews.list', JSON.stringify(Object.fromEntries(requestFields.map(field => [field, input[field]])), (_key, value: unknown) =>
        value && typeof value === 'object' && !Array.isArray(value)
            ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))) : value));
}
export function getReviewListSnapshot(key: string): ReviewListSnapshot { return snapshots.get(key) ?? EMPTY; }
export function subscribeReviewList(key: string, listener: () => void): () => void {
    const set = listeners.get(key) ?? new Set<() => void>();
    listeners.set(key, set);
    set.add(listener);
    return () => { set.delete(listener); if (!set.size) listeners.delete(key); };
}
function write(key: string, next: ReviewListSnapshot): void {
    const previous = getReviewListSnapshot(key);
    const retained = retainShallow(previous, next);
    if (retained === previous) return;
    snapshots.set(key, retained);
    for (const listener of listeners.get(key) ?? []) listener();
}
function retainOpenedTitles(previous: ReviewListSnapshot['openedTitles'], next: ReviewListSnapshot['openedTitles']) {
    if (previous === next || !previous || !next || previous.size !== next.size) return next;
    for (const [id, title] of next) {
        if (previous.get(id) !== title) return next;
    }
    return previous;
}
export function applyReviewListPage(key: string, page: OpenedReviewListPage, append = false, current = true,
    openedTitles?: ReviewListSnapshot['openedTitles'], titlesPending = false): void {
    const previous = getReviewListSnapshot(key);
    const incoming = append ? [...new Map([...previous.items ?? [], ...page.items].map(row => [row.reviewId, row])).values()] : page.items;
    const titles = append && previous.openedTitles ? new Map([...previous.openedTitles, ...(openedTitles ?? [])]) : openedTitles;
    write(key, { items: retainKeyedRows(previous.items, incoming, row => row.reviewId),
        openedTitles: retainOpenedTitles(previous.openedTitles, titles),
        // Keep the existing continuation owned by this read until all of its titles settle.
        cursor: titlesPending ? previous.cursor : page.cursor,
        status: titlesPending ? (append ? 'loading_more' : 'refreshing') : 'ready', error: null, stale: !current });
}
export function beginReviewListLoad(key: string, append = false): void {
    const previous = getReviewListSnapshot(key);
    // Keep a settled failure and its safe rows visible during retry.
    if (previous.error) return;
    write(key, { ...previous, status: append ? 'loading_more' : previous.items ? 'refreshing' : 'loading' });
}
export function settleReviewListContinuation(key: string, cursor: string): void {
    const previous = getReviewListSnapshot(key);
    if (previous.status === 'loading_more' && previous.cursor === cursor) {
        write(key, { ...previous, status: 'ready' });
    }
}
export function applyReviewListFailure(key: string, error: HomeActionFailure): void {
    const previous = getReviewListSnapshot(key);
    const withdrawn = isAuthoritativeScopedSnapshotRefusalKind(error.kind);
    write(key, { ...previous, ...(withdrawn ? { items: null, cursor: null, openedTitles: undefined } : {}),
        status: 'error', error: retainShallow(previous.error ?? undefined, error), stale: true });
}
export function invalidateReviewList(key: string): void {
    const previous = getReviewListSnapshot(key);
    if (!previous.stale) write(key, { ...previous, stale: true });
}
export function retireReviewList(key: string): void {
    if (!snapshots.delete(key)) return;
    for (const listener of listeners.get(key) ?? []) listener();
}
