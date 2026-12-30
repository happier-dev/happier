import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { SessionSystemRecordStored, SessionSystemRecordStoredPageResponse } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { linearBackoffDelay } from '@/utils/timing/time';
import {
    createSessionSystemRecordTransport,
    isTransientSessionSystemRecordFailure,
    type HostSessionSystemRecordAddress,
    type HostSessionSystemRecordListQuery,
    type SessionSystemRecordFetchResult,
    type SessionSystemRecordTransportOptions,
} from './transport';
import { readLegacyWorkflowSystemRecord, type LegacyWorkflowRecordProjection } from './compatibility/legacyHostTransport';
import type { SessionSystemRecordCompatibilityOpenInput } from './codec';
import { openSessionSurfaceItemRecord } from './codec';
import type { SessionStoredContentContext } from '@happier-dev/sync-client';
import type { SessionSystemRecordObservationBase } from './observation';

export type SessionSystemRecordQuery =
    | Readonly<{ type: 'read'; address: HostSessionSystemRecordAddress }>
    | (Readonly<{ type: 'list' }> & HostSessionSystemRecordListQuery)
    | Readonly<{ type: 'legacy_workflow'; localId: string }>;
export type SessionSystemRecordQueryValue<Q extends SessionSystemRecordQuery> = Q extends { type: 'read' } ? SessionSystemRecordStored : Q extends { type: 'legacy_workflow' } ? LegacyWorkflowRecordProjection : SessionSystemRecordStoredPageResponse;
type RecordValue = SessionSystemRecordStored | SessionSystemRecordStoredPageResponse | SessionSystemRecordCompatibilityOpenInput;
type FetchError = Exclude<SessionSystemRecordFetchResult<never>, { status: 'ok' }>;
export type SessionSystemRecordRepositoryEntry<T> = Readonly<{
    data: T | null;
    freshness: 'fresh' | 'stale';
    reachability: 'reachable' | 'offline' | 'unknown';
    loading: 'idle' | 'initial' | 'refreshing';
    lastError: FetchError | null;
}>;
type Entry = {
    session: SessionAddress;
    query: SessionSystemRecordQuery;
    snapshot: SessionSystemRecordRepositoryEntry<RecordValue>;
    listeners: Set<() => void>;
    pending?: Promise<void>;
    controller?: AbortController;
    ownerLifetime?: ServerAccountScopeLifetime;
    invalidatedWhileLoading: boolean;
    /** Consecutive transient failures of this query; reset by any answer. */
    transientFailures: number;
    retryTimer?: ReturnType<typeof setTimeout>;
    measurements?: Partial<Record<'reply' | `intrinsic:${string}`, number>>;
};
type SessionEntries = {
    queries: Map<string, Entry>;
    /** Selector membership shares the lifetime of the retained queries, including hidden ones. */
    lists: Map<string, Set<Entry>>;
    legacyWorkflows: Set<Entry>;
    authority?: Pick<SessionSystemRecordObservationBase, 'readCapabilities' | 'readContentContext' | 'isCurrent'>;
};

function queryKey(query: SessionSystemRecordQuery): string {
    if (query.type === 'legacy_workflow') return JSON.stringify(['legacy_workflow', query.localId]);
    return query.type === 'read'
        ? JSON.stringify(['read', query.address.namespace, query.address.kind, query.address.localId])
        : JSON.stringify(['list', query.namespace, query.kind ?? null, query.localId ?? null, query.limit ?? 100, query.cursor ?? null]);
}

function listSelectorKey(namespace: HostSessionSystemRecordListQuery['namespace'], kind?: string, localId?: string): string {
    return JSON.stringify([namespace, kind ?? null, localId ?? null]);
}

function retainRecord(previous: SessionSystemRecordStored | undefined, next: SessionSystemRecordStored) {
    return previous?.id === next.id && previous.revision === next.revision
        && previous.contentWrittenByViewer === next.contentWrittenByViewer ? previous : next;
}
function retainValue(previous: RecordValue | null, next: RecordValue): RecordValue {
    if ('source' in next) return previous && 'source' in previous && (previous === next || sameStrictJsonValue(previous, next, { omitUndefinedObjectMembers: true })) ? previous : next;
    if (!('records' in next)) return retainRecord(previous && !('records' in previous) && !('source' in previous) ? previous : undefined, next);
    if (!previous || !('records' in previous)) return next;
    const byId = new Map(previous.records.map((record) => [record.id, record]));
    const records = next.records.map((record) => retainRecord(byId.get(record.id), record));
    if (records.length === previous.records.length && records.every((record, index) => record === previous.records[index]) && next.nextCursor === previous.nextCursor && next.hasNext === previous.hasNext) return previous;
    return { ...next, records };
}

export type SessionSystemRecordRepositoryOptions = SessionSystemRecordTransportOptions & Readonly<{
    /**
     * The app's existing sync backoff (`SyncTuning.invalidateSyncBackoff*`).
     * When given, an observed query that failed transiently re-reads on that
     * schedule until it answers or loses its last observer.
     */
    retryBackoff?: Readonly<{ minDelayMs: number; maxDelayMs: number }>;
}>;

/** Runtime projection retained for one captured Server/Account lifetime. */
export function createSessionSystemRecordRepository(options: SessionSystemRecordRepositoryOptions) {
    const transport = createSessionSystemRecordTransport(options);
    const sessions = new Map<string, SessionEntries>();
    // Opening follows retained record identity, never a separate content store.
    // Weak keys release decoded bytes with their retained record. Unmounting
    // stops observation work, not the data needed for a scroll/panel remount.
    const surfaceItemOpenings = new WeakMap<SessionSystemRecordStored, {
        context: SessionStoredContentContext | null;
        result: ReturnType<typeof openSessionSurfaceItemRecord>;
        settled?: Awaited<ReturnType<typeof openSessionSurfaceItemRecord>>;
    }>();
    const sameContext = (left: SessionStoredContentContext | null, right: SessionStoredContentContext | null) => left === right
        || (left?.mode === right?.mode && (right?.mode !== 'e2ee' || (left?.mode === 'e2ee' && left.encryption === right.encryption)));
    let retired = false;
    // A surface may address an identity-bearing Home by its device-local profile id
    // while this scope names it by its published identity; both are the same Home.
    const isScopeHome = (session: SessionAddress) => areServerProfileIdentifiersEquivalent(session.serverId, options.scope.serverId);
    const empty: SessionSystemRecordRepositoryEntry<never> = { data: null, freshness: 'stale', reachability: 'unknown', loading: 'idle', lastError: null };
    const forbidden: SessionSystemRecordRepositoryEntry<never> = { ...empty, lastError: { status: 'forbidden' } };
    function sessionEntries(session: SessionAddress, create: boolean): SessionEntries | null {
        if (retired || !isScopeHome(session)) return null;
        let retained = sessions.get(session.sessionId);
        if (!retained && create) {
            retained = { queries: new Map(), lists: new Map(), legacyWorkflows: new Set() };
            sessions.set(session.sessionId, retained);
        }
        return retained ?? null;
    }
    function lookup(session: SessionAddress, query: SessionSystemRecordQuery, create: boolean): Entry | null {
        const retained = sessionEntries(session, create);
        if (!retained) return null;
        const queries = retained.queries;
        const key = queryKey(query);
        let entry = queries.get(key);
        if (!entry && create) {
            entry = { session, query, snapshot: empty, listeners: new Set(), invalidatedWhileLoading: false, transientFailures: 0 };
            queries.set(key, entry);
            if (query.type === 'list') {
                const selector = listSelectorKey(query.namespace, query.kind, query.localId);
                let pages = retained.lists.get(selector);
                if (!pages) { pages = new Set(); retained.lists.set(selector, pages); }
                pages.add(entry);
            } else if (query.type === 'legacy_workflow') retained.legacyWorkflows.add(entry);
        }
        return entry ?? null;
    }
    function publish(entry: Entry, snapshot: Entry['snapshot']) {
        entry.snapshot = snapshot;
        for (const listener of entry.listeners) {
            try {
                listener();
            } catch {
                // Projection observers are optional. One consumer must not abort
                // sibling delivery or the AccountChange cursor that invalidated it.
            }
        }
    }
    function retainObservedValue(entry: Entry, next: RecordValue): RecordValue {
        if ('source' in next) return retainValue(entry.snapshot.data, next);
        // The addressed query is the identity owner for list and direct replies.
        // Admit only the returned records; unrelated retained queries are untouched.
        const retain = (record: SessionSystemRecordStored) => {
            if (record.address.owner !== 'host') return record;
            const addressed = lookup(entry.session, { type: 'read', address: record.address }, true);
            if (!addressed) return record;
            const previous = addressed.snapshot.data;
            const retained = retainRecord(previous && !('records' in previous) && !('source' in previous) ? previous : undefined, record);
            // A list answer can arrive after a newer direct answer. Seed an
            // unanswered query's identity without advancing its observation state;
            // different admitted revisions retain their own query's order.
            if (addressed !== entry && previous === null && addressed.snapshot.lastError === null) {
                publish(addressed, { ...addressed.snapshot, data: retained });
            }
            return retained;
        };
        return retainValue(entry.snapshot.data, 'records' in next
            ? { ...next, records: next.records.map(retain) }
            : retain(next));
    }
    function clearRetry(entry: Entry) {
        if (entry.retryTimer === undefined) return;
        clearTimeout(entry.retryTimer);
        entry.retryTimer = undefined;
    }
    function abortRefresh(entry: Entry) {
        entry.controller?.abort();
        entry.controller = undefined;
        entry.pending = undefined;
        entry.invalidatedWhileLoading = false;
    }
    function scheduleRetry(entry: Entry): boolean {
        const backoff = options.retryBackoff;
        if (!backoff || retired || entry.listeners.size === 0 || entry.retryTimer !== undefined) return false;
        const delayMs = linearBackoffDelay(entry.transientFailures, backoff.minDelayMs, Math.max(backoff.minDelayMs, backoff.maxDelayMs), 50);
        entry.retryTimer = setTimeout(() => {
            entry.retryTimer = undefined;
            if (!retired && entry.listeners.size > 0) void refresh(entry.session, entry.query);
        }, delayMs);
        return true;
    }
    function refresh(session: SessionAddress, query: SessionSystemRecordQuery): Promise<void> {
        const entry = lookup(session, query, true);
        if (!entry || entry.ownerLifetime?.isCurrent() === false) return Promise.resolve();
        if (entry.pending) return entry.pending;
        clearRetry(entry);
        publish(entry, { ...entry.snapshot, loading: entry.snapshot.data === null ? 'initial' : 'refreshing' });
        const controller = new AbortController();
        entry.controller = controller;
        const operation = query.type === 'read' ? transport.read(session, query.address, controller.signal)
            : query.type === 'legacy_workflow' ? readLegacyWorkflowSystemRecord(options, session, query.localId, controller.signal)
                : transport.list(session, query, controller.signal);
        entry.pending = operation.then((result) => {
            if (retired || controller.signal.aborted || entry.controller !== controller || entry.ownerLifetime?.isCurrent() === false) return;
            if (result.status === 'ok') {
                entry.transientFailures = 0;
                publish(entry, { data: retainObservedValue(entry, result.value), loading: 'idle', freshness: entry.invalidatedWhileLoading ? 'stale' : 'fresh', reachability: 'reachable', lastError: null });
            } else if (isTransientSessionSystemRecordFailure(result)) {
                // A failed read never proves absence. The last record stays, its freshness is
                // whatever invalidation made it (a failure does not stale it), and reachability
                // is not demoted: no request answered "unreachable", one simply did not finish.
                entry.transientFailures += 1;
                const retrying = scheduleRetry(entry);
                const previous = entry.snapshot;
                publish(entry, {
                    data: previous.data,
                    loading: !retrying ? 'idle' : previous.data === null ? 'initial' : 'refreshing',
                    freshness: previous.data === null || entry.invalidatedWhileLoading ? 'stale' : previous.freshness,
                    reachability: previous.data === null && result.status === 'offline' ? 'unknown' : 'reachable',
                    lastError: result,
                });
            } else {
                entry.transientFailures = 0;
                // "There is no such record" is a current answer, like a record: its own change, reported by
                // the Home, is what makes it out of date. Any other refusal is asked again when next observed.
                const freshness = result.status === 'not_found' && !entry.invalidatedWhileLoading ? 'fresh' : 'stale';
                publish(entry, { ...entry.snapshot, data: result.status === 'forbidden' || result.status === 'not_found' ? null : entry.snapshot.data, loading: 'idle', freshness, reachability: 'reachable', lastError: result });
            }
        }).finally(() => {
            if (entry.controller !== controller) return;
            entry.controller = undefined;
            entry.pending = undefined;
            const refreshAgain = entry.invalidatedWhileLoading;
            entry.invalidatedWhileLoading = false;
            if (!retired && refreshAgain && entry.listeners.size > 0) void refresh(session, query);
        });
        return entry.pending;
    }
    function invalidateEntry(entry: Entry, force = false) {
        if (force && entry.pending) abortRefresh(entry);
        entry.invalidatedWhileLoading = Boolean(entry.pending);
        if (entry.snapshot.freshness !== 'stale') publish(entry, { ...entry.snapshot, freshness: 'stale' });
        if (entry.listeners.size > 0 && !entry.pending) void refresh(entry.session, entry.query);
    }
    function invalidate(session: SessionAddress, addresses?: readonly HostSessionSystemRecordAddress[], options?: Readonly<{
        force?: boolean;
        namespace?: HostSessionSystemRecordAddress['namespace'];
    }>) {
        if (retired || !isScopeHome(session)) return;
        const retained = sessions.get(session.sessionId);
        if (!retained) return;
        if (!addresses) {
            for (const entry of retained.queries.values()) {
                const { query } = entry;
                const namespace = query.type === 'read' ? query.address.namespace
                    : query.type === 'legacy_workflow' ? 'activity' : query.namespace;
                if (options?.namespace === undefined || options.namespace === namespace) invalidateEntry(entry, options?.force);
            }
            return;
        }
        const affected = new Set<Entry>();
        for (const address of addresses) {
            const direct = retained.queries.get(queryKey({ type: 'read', address }));
            if (direct) affected.add(direct);
            if (address.namespace === 'activity' && address.kind === 'workflow_run.v1') {
                const legacy = retained.queries.get(queryKey({ type: 'legacy_workflow', localId: address.localId }));
                if (legacy) affected.add(legacy);
            }
            // A list selects namespace plus optional kind/localId. Cursor and limit
            // distinguish its retained pages, not which addressed changes affect it.
            for (const kind of [undefined, address.kind]) for (const localId of [undefined, address.localId]) {
                for (const entry of retained.lists.get(listSelectorKey(address.namespace, kind, localId)) ?? []) affected.add(entry);
            }
        }
        for (const entry of affected) invalidateEntry(entry, options?.force);
    }
    return {
        scope: options.scope,
        openSurfaceItem(record: SessionSystemRecordStored, context: SessionStoredContentContext | null) {
            const opening = surfaceItemOpenings.get(record);
            if (opening && sameContext(opening.context, context)) return opening.result;
            const result = openSessionSurfaceItemRecord(record, context);
            const next: NonNullable<ReturnType<typeof surfaceItemOpenings.get>> = { context, result };
            surfaceItemOpenings.set(record, next);
            void result.then(value => { if (!retired) next.settled = value; });
            return result;
        },
        readOpenedSurfaceItem(record: SessionSystemRecordStored, context: SessionStoredContentContext | null) {
            if (retired) return undefined;
            const opening = surfaceItemOpenings.get(record);
            return opening && sameContext(opening.context, context) ? opening.settled : undefined;
        },
        /** Readers survive request release, but never credential/repository retirement. */
        retainObservationAuthority(session: SessionAddress, authority: NonNullable<SessionEntries['authority']>) {
            const retained = sessionEntries(session, true);
            if (retained) retained.authority = authority;
        },
        readObservationAuthority(session: SessionAddress) {
            const authority = !retired && isScopeHome(session) ? sessions.get(session.sessionId)?.authority : undefined;
            return authority?.isCurrent() ? authority : null;
        },
        readSurfaceItemMeasurements(session: SessionAddress, itemId: string) {
            return lookup(session, { type: 'read', address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: itemId } }, false)?.measurements;
        },
        reportSurfaceItemMeasurement(session: SessionAddress, itemId: string, kind: 'reply' | `intrinsic:${string}`, height: number) {
            if (!Number.isFinite(height) || height <= 0) return;
            const entry = lookup(session, { type: 'read', address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: itemId } }, false);
            if (!entry?.snapshot.data) return;
            entry.measurements ??= {};
            entry.measurements[kind] = height;
        },
        /** Credential/reset owners retire this exact qualified projection. */
        isCurrent(): boolean {
            return !retired;
        },
        getSnapshot<Q extends SessionSystemRecordQuery>(session: SessionAddress, query: Q): SessionSystemRecordRepositoryEntry<SessionSystemRecordQueryValue<Q>> {
            // Query identity fixes the value type at creation and every refresh.
            if (retired || !isScopeHome(session)) {
                return forbidden as SessionSystemRecordRepositoryEntry<SessionSystemRecordQueryValue<Q>>;
            }
            const entry = lookup(session, query, false);
            return (entry?.ownerLifetime?.isCurrent() === false ? empty : entry?.snapshot ?? empty) as SessionSystemRecordRepositoryEntry<SessionSystemRecordQueryValue<Q>>;
        },
        refresh,
        subscribe(session: SessionAddress, query: SessionSystemRecordQuery, listener: () => void, options?: Readonly<{
            cancelOnUnsubscribe?: boolean;
            /** A focused presentation keeps its cached answer within the lifetime that admitted it. */
            ownerLifetime?: ServerAccountScopeLifetime | null;
        }>) {
            const entry = lookup(session, query, true);
            if (!entry || options?.ownerLifetime?.isCurrent() === false) return () => undefined;
            if (options?.ownerLifetime !== undefined && entry.ownerLifetime !== (options.ownerLifetime ?? undefined)) {
                abortRefresh(entry);
                clearRetry(entry);
                entry.transientFailures = 0;
                entry.ownerLifetime = options.ownerLifetime ?? undefined;
                publish(entry, empty);
            }
            entry.listeners.add(listener);
            if (entry.snapshot.freshness === 'stale') void refresh(session, query);
            return () => {
                if (!entry.listeners.delete(listener) || entry.listeners.size > 0) return;
                clearRetry(entry);
                if (options?.cancelOnUnsubscribe) {
                    abortRefresh(entry);
                    if (entry.snapshot.loading !== 'idle') publish(entry, { ...entry.snapshot, loading: 'idle' });
                }
            };
        },
        invalidate,
        /** Released Homes without addressed publications wake their revisionless workflow reader through Session changes. */
        invalidateLegacyWorkflows(session: SessionAddress) {
            if (retired || !isScopeHome(session)) return;
            for (const entry of sessions.get(session.sessionId)?.legacyWorkflows ?? []) invalidateEntry(entry);
        },
        /** A content-free Home wake withdraws freshness, not retained bytes or access authority. */
        invalidateAll() {
            for (const sessionId of sessions.keys()) invalidate({ serverId: options.scope.serverId, sessionId });
        },
        refreshObserved(options?: Readonly<{ force?: boolean; session?: SessionAddress }>) {
            if (retired) return;
            const session = options?.session;
            if (session && !isScopeHome(session)) return;
            const targeted = session ? sessions.get(session.sessionId) : undefined;
            const observedSessions = session ? (targeted ? [targeted] : []) : sessions.values();
            for (const retained of observedSessions) for (const entry of retained.queries.values()) {
                if (entry.listeners.size === 0) continue;
                // Ordinary refresh demand joins the read already serving this
                // observation; only a real invalidation or force needs a newer read.
                if (options?.force !== true && (entry.pending || entry.snapshot.freshness !== 'stale')) continue;
                invalidateEntry(entry, options?.force);
            }
        },
        notifyContentContextChanged(session: SessionAddress) {
            if (retired || !isScopeHome(session)) return;
            for (const entry of sessions.get(session.sessionId)?.queries.values() ?? []) publish(entry, { ...entry.snapshot });
        },
        retire() {
            retired = true;
            for (const retained of sessions.values()) for (const entry of retained.queries.values()) {
                entry.controller?.abort();
                clearRetry(entry);
                publish(entry, forbidden);
                entry.listeners.clear();
            }
            sessions.clear();
        },
    };
}
export type SessionSystemRecordRepository = ReturnType<typeof createSessionSystemRecordRepository>;
