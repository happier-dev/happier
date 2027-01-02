import * as React from 'react';
import type { SessionRecordHistoryRowV1, SessionRecordRefV1 } from '@happier-dev/protocol/sessions/listing/recordHistory';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { loadRecordSessionHistory } from '@/sync/domains/session/listing/recordHistory';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

type Row = SessionRecordHistoryRowV1 & Readonly<{ serverId: string }>;
type RowChange = Readonly<{ sessionId: string; row: Row | null }>;
type State = Readonly<{
    rows: readonly Row[];
    nextCursor: SessionRecordHistoryRowV1 | null;
    loading: boolean;
    failed: boolean;
}>;

const INITIAL_HISTORY: State = { rows: [], nextCursor: null, loading: true, failed: false };

function sameRows(left: readonly Row[], right: readonly Row[]): boolean {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
        const a = left[i]!;
        const b = right[i]!;
        if (a.sessionId !== b.sessionId || a.createdAt !== b.createdAt || a.serverId !== b.serverId) {
            return false;
        }
    }
    return true;
}

function sameCursor(
    left: SessionRecordHistoryRowV1 | null,
    right: SessionRecordHistoryRowV1 | null,
): boolean {
    if (left === right) return true;
    if (!left || !right) return false;
    return left.sessionId === right.sessionId && left.createdAt === right.createdAt;
}

function applyRowChange(rows: readonly Row[], { sessionId, row }: RowChange): readonly Row[] {
    const index = rows.findIndex(existing => existing.sessionId === sessionId);
    if (index >= 0) return row ? rows : [...rows.slice(0, index), ...rows.slice(index + 1)];
    if (!row) return rows;
    const insertion = rows.findIndex(existing => row.createdAt > existing.createdAt
        || (row.createdAt === existing.createdAt && row.sessionId > existing.sessionId));
    return insertion < 0 ? [...rows, row] : [...rows.slice(0, insertion), row, ...rows.slice(insertion)];
}

/** Read and subscribe to one record's history. A new scope starts with unknown history. */
export function useSideChatRecordHistory(scope: ServerAccountScope | null, record: SessionRecordRefV1 | null) {
    const serverId = scope?.serverId;
    const accountId = scope?.accountId;
    const kind = record?.kind;
    const id = record?.id;
    const key = React.useMemo(() => ({ serverId, accountId, kind, id }), [serverId, accountId, kind, id]);
    const [snapshot, setSnapshot] = React.useState({ key, state: INITIAL_HISTORY });
    const state = snapshot.key === key ? snapshot.state : INITIAL_HISTORY;
    const load = React.useRef<(cursor?: SessionRecordHistoryRowV1) => void>(() => {});
    React.useEffect(() => {
        if (serverId === undefined || accountId === undefined || kind === undefined || id === undefined) return;
        const historyScope = { serverId, accountId };
        const historyRecord = { kind, id };
        function setState(update: (state: State) => State) {
            setSnapshot(current => {
                const state = update(current.key === key ? current.state : INITIAL_HISTORY);
                return current.key === key && current.state === state ? current : { key, state };
            });
        }
        const lifetime = new AbortController();
        let associationKey: string | undefined;
        // undefined: no successful page yet. null: the requested range reached the end.
        let loadedCursor: SessionRecordHistoryRowV1 | null | undefined;
        // Reconcile only the pushes delivered during the in-flight response.
        let pending: Map<string, RowChange> | null = null;
        let refreshPending = false;
        // What the last reads left undone. A next page may only follow rows that are up to date with the Home.
        let refreshFailed = false;
        let moreFailed = false;
        async function read(next?: SessionRecordHistoryRowV1, backgroundRefresh = false) {
            if (pending) {
                if (backgroundRefresh) refreshPending = true;
                return;
            }
            pending = new Map();
            setState(current => {
                const failed = backgroundRefresh && current.failed;
                return current.loading && current.failed === failed ? current : { ...current, loading: true, failed };
            });
            try {
                const tail = backgroundRefresh ? loadedCursor : undefined;
                let page = await loadRecordSessionHistory({
                    scope: historyScope, record: historyRecord, cursor: next,
                    signal: lifetime.signal, onAssociationKeyCaptured: key => { associationKey = key; },
                });
                if (lifetime.signal.aborted) return;
                if (tail !== undefined) {
                    const sessions = [...page.sessions];
                    // Reconcile exactly the already requested range, including a removed tail.
                    // An exhausted cursor means the person had requested the whole history.
                    while (page.nextCursor && (!tail || page.nextCursor.createdAt > tail.createdAt
                        || (page.nextCursor.createdAt === tail.createdAt && page.nextCursor.sessionId > tail.sessionId))) {
                        page = await loadRecordSessionHistory({ scope: historyScope, record: historyRecord,
                            cursor: page.nextCursor, signal: lifetime.signal });
                        if (lifetime.signal.aborted) return;
                        sessions.push(...page.sessions);
                    }
                    page = { sessions, nextCursor: page.nextCursor };
                }
                loadedCursor = page.nextCursor;
                if (!next) refreshFailed = false;
                // Refresh covers only the loaded range. A failed More stays failed, now from the
                // refreshed tail, until pagination succeeds or reaches the end.
                moreFailed = backgroundRefresh && moreFailed && page.nextCursor !== null;
                const failed = refreshFailed || moreFailed;
                const changes = Array.from(pending.values());
                setState(current => {
                    const known = next ? new Set(current.rows.map(row => row.sessionId)) : null;
                    const rows = known ? [...current.rows, ...page.sessions.filter(row => !known.has(row.sessionId))] : page.sessions;
                    const nextRows = changes.reduce<readonly Row[]>(applyRowChange, rows);
                    const retainedRows = sameRows(current.rows, nextRows) ? current.rows : nextRows;
                    const retainedCursor = sameCursor(current.nextCursor, page.nextCursor) ? current.nextCursor : page.nextCursor;
                    if (
                        retainedRows === current.rows
                        && retainedCursor === current.nextCursor
                        && !current.loading
                        && current.failed === failed
                    ) {
                        return current;
                    }
                    return { rows: retainedRows, nextCursor: retainedCursor, loading: false, failed };
                });
            } catch {
                if (backgroundRefresh) refreshFailed = true;
                else if (next) moreFailed = true;
                if (!lifetime.signal.aborted) setState(current => ({ ...current, loading: false, failed: true }));
            } finally {
                pending = null;
                if (refreshPending && !lifetime.signal.aborted) {
                    refreshPending = false;
                    void read(undefined, true);
                }
            }
        }
        async function retry() {
            if (pending) return;
            const more = moreFailed;
            if (refreshFailed) {
                await read(undefined, true);
                if (!more || !moreFailed || refreshFailed || lifetime.signal.aborted) return;
            }
            await read(more && loadedCursor ? loadedCursor : undefined);
        }
        const unsubscribe = subscribeHomeAccountChange(event => {
            if (event.source === 'connected' || event.source === 'snapshot') {
                void read(undefined, true);
                return;
            }
            const history = event.sessionRecordHistory;
            if (!history || history.accountId !== accountId || !associationKey) return;
            const change = history.change;
            if (change.kind === 'created' && change.associationKey !== associationKey) return;
            const row = change.kind === 'created' ? { sessionId: change.sessionId, createdAt: change.createdAt, serverId } : null;
            const update = { sessionId: change.sessionId, row };
            pending?.set(change.sessionId, update);
            setState(current => {
                const rows = applyRowChange(current.rows, update);
                return rows === current.rows ? current : { ...current, rows };
            });
        }, { serverIds: [serverId], sessionRecordHistory: true, reconnect: 'refresh' });
        load.current = next => { void (next ? read(next) : retry()); };
        void read();
        return () => {
            lifetime.abort();
            unsubscribe();
            load.current = () => {};
        };
    }, [accountId, id, key, kind, serverId]);
    const nextCursorRef = React.useRef(state.nextCursor);
    nextCursorRef.current = state.nextCursor;
    const loadNext = React.useCallback(() => {
        const next = nextCursorRef.current;
        if (next) load.current(next);
    }, []);
    const retry = React.useCallback(() => { load.current(); }, []);
    return React.useMemo(() => ({ ...state, loadNext, retry }), [loadNext, retry, state]);
}
