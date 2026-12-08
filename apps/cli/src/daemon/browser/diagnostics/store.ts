import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { BrowserDiagnosticEventV1Schema, isBrowserDiagnosticLifecycleEvent } from '@happier-dev/protocol/browser/diagnostics/v1';
import type { BrowserDiagnosticEventV1, BrowserDiagnosticsSnapshotV1 } from '@happier-dev/protocol';
import type { BrowserDiagnosticsCookieExtraInfoV1 } from '@happier-dev/protocol/browser/diagnostics/v1';

export type BrowserDiagnosticsPrivateNetworkRequest = Readonly<{
    requestId: string;
    requestExtraInfo?: readonly BrowserDiagnosticsCookieExtraInfoV1[];
    responseExtraInfo?: readonly BrowserDiagnosticsCookieExtraInfoV1[];
}>;

const DEFAULT_MAX_EVENTS_PER_VIEW = 1_000;
const DEFAULT_MAX_SNAPSHOT_EVENTS = 5_000;

type BrowserDiagnosticsRetainedEvent = Readonly<{
    event: BrowserDiagnosticEventV1;
    revision: number;
}>;

type BrowserDiagnosticsDaemonViewState = {
    readonly browserSessionId: string;
    readonly viewId: string;
    readonly navigationGeneration: number;
    readonly events: BrowserDiagnosticsRetainedEvent[];
    readonly eventsByRevision: BrowserDiagnosticsRetainedEvent[];
    readonly byEventId: Map<string, BrowserDiagnosticsRetainedEvent>;
    readonly lifecycleByFamily: Map<string, BrowserDiagnosticsRetainedEvent>;
    readonly networkByRequestId: Map<string, BrowserDiagnosticsRetainedEvent>;
    contentCount: number;
    revision: number;
    evictedEventCount: number;
};

type BrowserDiagnosticsDaemonDiagnostic = {
    code: 'invalid_event' | 'stale_navigation';
    status: 'rejected';
    capturedAtMs: number;
};

export type BrowserDiagnosticsDaemonPublishResult =
    | Readonly<{ status: 'accepted' }>
    | Readonly<{ status: 'rejected'; reason: 'invalid_event' | 'stale_navigation' }>;

export type BrowserDiagnosticsDaemonStore = Readonly<{
    /** Accepts a mapper-produced event, already parsed by `BrowserDiagnosticEventV1Schema`
     * (egress refusal included); external input uses `publishRawEvent`. */
    publishEvent(event: BrowserDiagnosticEventV1, privateRequest?: BrowserDiagnosticsPrivateNetworkRequest): BrowserDiagnosticsDaemonPublishResult;
    publishRawEvent(event: unknown): BrowserDiagnosticsDaemonPublishResult;
    clearView(input: Readonly<{ browserSessionId: string; viewId: string }>): void;
    clearSession(input: Readonly<{ browserSessionId: string }>): void;
    getSnapshot(): BrowserDiagnosticsSnapshotV1;
    getViewSnapshot(input: Readonly<{ browserSessionId: string; viewId: string; sinceRevision?: number }>): BrowserDiagnosticsSnapshotV1;
    getViewRevision(input: Readonly<{ browserSessionId: string; viewId: string; navigationGeneration: number }>): number;
    subscribeView(input: Readonly<{ browserSessionId: string; viewId: string }>, listener: () => void): () => void;
    getNetworkRequest(input: Readonly<{ browserSessionId: string; viewId: string; navigationGeneration: number; requestId: string }>): BrowserDiagnosticEventV1 | undefined;
    getPrivateNetworkRequest(input: Readonly<{ browserSessionId: string; viewId: string; navigationGeneration: number; requestId: string }>): Readonly<{ event: BrowserDiagnosticEventV1; privateRequest: BrowserDiagnosticsPrivateNetworkRequest }> | undefined;
}>;

function sortEvents(events: readonly BrowserDiagnosticEventV1[]): readonly BrowserDiagnosticEventV1[] {
    return [...events].sort(compareEvents);
}

function compareEvents(a: BrowserDiagnosticEventV1, b: BrowserDiagnosticEventV1): number {
    return a.capturedAtMs - b.capturedAtMs || a.eventId.localeCompare(b.eventId);
}

function createViewState(event: BrowserDiagnosticEventV1): BrowserDiagnosticsDaemonViewState {
    return {
        browserSessionId: event.browserSessionId,
        viewId: event.viewId,
        navigationGeneration: event.navigationGeneration,
        events: [],
        eventsByRevision: [],
        byEventId: new Map(),
        lifecycleByFamily: new Map(),
        networkByRequestId: new Map(),
        contentCount: 0,
        revision: 0,
        evictedEventCount: 0,
    };
}

function findSortedInsertIndex(
    events: readonly BrowserDiagnosticsRetainedEvent[],
    event: BrowserDiagnosticEventV1,
): number {
    let low = 0;
    let high = events.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (compareEvents(events[mid]!.event, event) <= 0) low = mid + 1;
        else high = mid;
    }
    return low;
}

function findExactEventIndex(
    events: readonly BrowserDiagnosticsRetainedEvent[],
    target: BrowserDiagnosticsRetainedEvent,
): number {
    let low = 0;
    let high = events.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        const cmp = compareEvents(events[mid]!.event, target.event);
        if (cmp < 0) low = mid + 1;
        else high = mid;
    }
    for (let index = low; index < events.length; index += 1) {
        if (events[index] === target) return index;
        if (compareEvents(events[index]!.event, target.event) !== 0) break;
    }
    return events.indexOf(target);
}

function findExactRevisionIndex(
    eventsByRevision: readonly BrowserDiagnosticsRetainedEvent[],
    target: BrowserDiagnosticsRetainedEvent,
): number {
    let low = 0;
    let high = eventsByRevision.length - 1;
    while (low <= high) {
        const mid = (low + high) >>> 1;
        const rev = eventsByRevision[mid]!.revision;
        if (rev === target.revision) return mid;
        if (rev < target.revision) low = mid + 1;
        else high = mid - 1;
    }
    return -1;
}

function readNetworkRequestId(event: BrowserDiagnosticEventV1): string | null {
    if (event.family !== 'network') return null;
    const requestId = event.data.requestId;
    return typeof requestId === 'string' && requestId.length > 0 ? requestId : null;
}

function removeRetainedEntry(
    view: BrowserDiagnosticsDaemonViewState,
    entry: BrowserDiagnosticsRetainedEvent,
): void {
    const eventIdx = findExactEventIndex(view.events, entry);
    if (eventIdx >= 0) view.events.splice(eventIdx, 1);
    const revIdx = findExactRevisionIndex(view.eventsByRevision, entry);
    if (revIdx >= 0) view.eventsByRevision.splice(revIdx, 1);
    if (view.byEventId.get(entry.event.eventId) === entry) {
        view.byEventId.delete(entry.event.eventId);
    }
    if (isBrowserDiagnosticLifecycleEvent(entry.event)) {
        if (view.lifecycleByFamily.get(entry.event.family) === entry) {
            view.lifecycleByFamily.delete(entry.event.family);
        }
    } else {
        view.contentCount -= 1;
    }
    const requestId = readNetworkRequestId(entry.event);
    if (requestId && view.networkByRequestId.get(requestId) === entry) {
        view.networkByRequestId.delete(requestId);
        // Preserve earliest remaining event for this requestId if another exists.
        for (const candidate of view.events) {
            if (readNetworkRequestId(candidate.event) === requestId) {
                view.networkByRequestId.set(requestId, candidate);
                break;
            }
        }
    }
}

function appendBoundedEvent(
    existing: BrowserDiagnosticsDaemonViewState | undefined,
    event: BrowserDiagnosticEventV1,
    maxEventsPerView: number,
    revision: number,
): BrowserDiagnosticsDaemonViewState {
    const view = existing && event.navigationGeneration === existing.navigationGeneration
        ? existing
        : createViewState(event);

    const previousById = view.byEventId.get(event.eventId);
    if (previousById) removeRetainedEntry(view, previousById);

    const isLifecycle = isBrowserDiagnosticLifecycleEvent(event);
    if (isLifecycle) {
        const previousLifecycle = view.lifecycleByFamily.get(event.family);
        if (previousLifecycle && previousLifecycle !== previousById) {
            removeRetainedEntry(view, previousLifecycle);
        }
    }

    const published: BrowserDiagnosticsRetainedEvent = { event, revision };
    const len = view.events.length;
    if (len === 0 || compareEvents(view.events[len - 1]!.event, event) <= 0) {
        view.events.push(published);
    } else {
        const insertIdx = findSortedInsertIndex(view.events, event);
        view.events.splice(insertIdx, 0, published);
    }
    view.eventsByRevision.push(published);
    view.byEventId.set(event.eventId, published);
    if (isLifecycle) {
        view.lifecycleByFamily.set(event.family, published);
    } else {
        view.contentCount += 1;
    }
    const requestId = readNetworkRequestId(event);
    if (requestId) {
        const currentNetwork = view.networkByRequestId.get(requestId);
        if (!currentNetwork || compareEvents(event, currentNetwork.event) < 0) {
            view.networkByRequestId.set(requestId, published);
        }
    }

    while (view.contentCount > maxEventsPerView) {
        // Evict the oldest non-lifecycle event (at index 0 or right after the few lifecycle records).
        let oldestContent: BrowserDiagnosticsRetainedEvent | undefined;
        for (let index = 0; index < view.events.length; index += 1) {
            const candidate = view.events[index]!;
            if (!isBrowserDiagnosticLifecycleEvent(candidate.event)) {
                oldestContent = candidate;
                break;
            }
        }
        if (!oldestContent) break;
        removeRetainedEntry(view, oldestContent);
        view.evictedEventCount += 1;
    }

    view.revision = revision;
    return view;
}

export function createBrowserDiagnosticsDaemonStore(input: Readonly<{
    machineId: string;
    now?: () => number;
    maxEventsPerView?: number;
    maxSnapshotEvents?: number;
}>): BrowserDiagnosticsDaemonStore {
    const now = input.now ?? (() => Date.now());
    const maxEventsPerView = Math.max(1, Math.floor(input.maxEventsPerView ?? DEFAULT_MAX_EVENTS_PER_VIEW));
    const maxSnapshotEvents = Math.max(1, Math.floor(input.maxSnapshotEvents ?? DEFAULT_MAX_SNAPSHOT_EVENTS));
    const viewsByKey = new Map<string, BrowserDiagnosticsDaemonViewState>();
    // Private CDP bindings/ExtraInfo live exactly as long as their existing ring event. They are
    // never serialized by snapshots; eviction/navigation/clear releases the sole strong event key.
    const privateRequests = new WeakMap<BrowserDiagnosticEventV1, BrowserDiagnosticsPrivateNetworkRequest>();
    let diagnostics: BrowserDiagnosticsDaemonDiagnostic[] = [];
    let revision = 0;
    const listeners = new Set<Readonly<{ key: string; notify: () => void }>>();
    function notifyView(key: string): void {
        for (const listener of listeners) if (listener.key === key) listener.notify();
    }

    function appendDiagnostic(code: BrowserDiagnosticsDaemonDiagnostic['code']): void {
        diagnostics = [
            ...diagnostics.filter(diagnostic => diagnostic.code !== code),
            {
                code,
                status: 'rejected' as const,
                capturedAtMs: now(),
            },
        ];
    }

    function publishRawEvent(rawEvent: unknown, privateRequest?: BrowserDiagnosticsPrivateNetworkRequest): BrowserDiagnosticsDaemonPublishResult {
        const parsed = BrowserDiagnosticEventV1Schema.safeParse(rawEvent);
        if (!parsed.success) {
            appendDiagnostic('invalid_event');
            return { status: 'rejected', reason: 'invalid_event' };
        }
        return publishEvent(parsed.data, privateRequest);
    }

    function publishEvent(event: BrowserDiagnosticEventV1, privateRequest?: BrowserDiagnosticsPrivateNetworkRequest): BrowserDiagnosticsDaemonPublishResult {
        const key = browserViewKey(event);
        const existing = viewsByKey.get(key);
        if (existing && event.navigationGeneration < existing.navigationGeneration) {
            appendDiagnostic('stale_navigation');
            return { status: 'rejected', reason: 'stale_navigation' };
        }

        const previous = existing && existing.navigationGeneration === event.navigationGeneration
            ? existing.byEventId.get(event.eventId)?.event
            : undefined;
        const previousPrivate = previous ? privateRequests.get(previous) : undefined;
        if (privateRequest) privateRequests.set(event, { ...previousPrivate, ...privateRequest,
            requestExtraInfo: [...previousPrivate?.requestExtraInfo ?? [], ...privateRequest.requestExtraInfo ?? []],
            responseExtraInfo: [...previousPrivate?.responseExtraInfo ?? [], ...privateRequest.responseExtraInfo ?? []],
        });
        else if (previousPrivate) privateRequests.set(event, previousPrivate);
        if (previous && sameStrictJsonValue(previous, event)) {
            const updatedPrivate = privateRequests.get(event);
            if (updatedPrivate) privateRequests.set(previous, updatedPrivate);
            return { status: 'accepted' };
        }
        viewsByKey.set(key, appendBoundedEvent(existing, event, maxEventsPerView, ++revision));
        notifyView(key);
        return { status: 'accepted' };
    }

    function retentionDiagnostics(view: BrowserDiagnosticsDaemonViewState | undefined, omittedEventCount = 0) {
        if (!view) return [];
        const identity = { browserSessionId: view.browserSessionId, viewId: view.viewId, navigationGeneration: view.navigationGeneration };
        return [
            ...(view.evictedEventCount > 0 ? [{ ...identity, code: 'events_evicted', count: view.evictedEventCount }] : []),
            ...(omittedEventCount > 0 ? [{ ...identity, code: 'snapshot_events_omitted', count: omittedEventCount }] : []),
        ];
    }

    return {
        publishEvent,
        publishRawEvent,
        getNetworkRequest(request) {
            const view = viewsByKey.get(browserViewKey(request));
            return view?.navigationGeneration === request.navigationGeneration
                ? view.networkByRequestId.get(request.requestId)?.event : undefined;
        },
        getPrivateNetworkRequest(request) {
            const view = viewsByKey.get(browserViewKey(request));
            const event = view?.navigationGeneration === request.navigationGeneration
                ? view.networkByRequestId.get(request.requestId)?.event : undefined;
            const privateRequest = event ? privateRequests.get(event) : undefined;
            return event && privateRequest ? { event, privateRequest } : undefined;
        },
        clearView(input) {
            const key = browserViewKey(input);
            if (viewsByKey.delete(key)) notifyView(key);
        },
        clearSession(input) {
            for (const [key, view] of viewsByKey.entries()) {
                if (view.browserSessionId === input.browserSessionId) {
                    viewsByKey.delete(key);
                    notifyView(key);
                }
            }
        },
        getSnapshot: () => {
            const allEvents = sortEvents([...viewsByKey.values()].flatMap(view => view.events.map(({ event }) => event)));
            const events = allEvents.slice(-maxSnapshotEvents);
            const omitted = allEvents.slice(0, Math.max(0, allEvents.length - maxSnapshotEvents));
            const omittedByView = new Map<string, number>();
            for (const event of omitted) {
                const key = browserViewKey(event);
                omittedByView.set(key, (omittedByView.get(key) ?? 0) + 1);
            }
            return {
            v: 1,
            machineId: input.machineId,
            generatedAt: now(),
            refreshState: 'idle',
            events,
            diagnostics: [...diagnostics.map((diagnostic) => ({ ...diagnostic })),
                ...[...viewsByKey.values()].flatMap(view => retentionDiagnostics(view, omittedByView.get(browserViewKey(view)) ?? 0))],
            };
        },
        getViewSnapshot(viewInput) {
            const view = viewsByKey.get(browserViewKey(viewInput));
            const events: BrowserDiagnosticEventV1[] = [];
            if (view) {
                const snapshotStart = Math.max(0, view.events.length - maxSnapshotEvents);
                if (viewInput.sinceRevision === undefined) {
                    for (let index = snapshotStart; index < view.events.length; index++) {
                        events.push(view.events[index]!.event);
                    }
                } else {
                    const revisionIndex = view.eventsByRevision;
                    let start = 0;
                    let end = revisionIndex.length;
                    while (start < end) {
                        const middle = Math.floor((start + end) / 2);
                        if (revisionIndex[middle]!.revision <= viewInput.sinceRevision) start = middle + 1;
                        else end = middle;
                    }
                    // Preserve the existing capture-ordered snapshot window, then return
                    // only its changed records in the same order as a complete snapshot.
                    const firstSnapshotEvent = view.events[snapshotStart];
                    for (let index = start; index < revisionIndex.length; index++) {
                        const event = revisionIndex[index]!.event;
                        if (firstSnapshotEvent && compareEvents(event, firstSnapshotEvent.event) >= 0) events.push(event);
                    }
                    events.sort(compareEvents);
                }
            }
            return {
                v: 1,
                machineId: input.machineId,
                generatedAt: now(),
                refreshState: 'idle',
                events,
                // The runtime-action snapshot is view scoped. Store-level diagnostics do not
                // currently carry view identity, so exposing them here would reintroduce
                // cross-view metadata leakage. The internal machine RPC keeps `getSnapshot()`.
                diagnostics: retentionDiagnostics(view, Math.max(0, (view?.events.length ?? 0) - maxSnapshotEvents)),
            };
        },
        getViewRevision(viewInput) {
            const view = viewsByKey.get(browserViewKey(viewInput));
            return view?.navigationGeneration === viewInput.navigationGeneration ? view.revision : 0;
        },
        subscribeView(viewInput, notify) {
            const listener = { key: browserViewKey(viewInput), notify };
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    };
}
