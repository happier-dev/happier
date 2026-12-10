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

function applyRowChange(rows: readonly Row[], { sessionId, row }: RowChange): readonly Row[] {
    const index = rows.findIndex(existing => existing.sessionId === sessionId);
    if (index >= 0) return row ? rows : [...rows.slice(0, index), ...rows.slice(index + 1)];
    if (!row) return rows;
    const insertion = rows.findIndex(existing => row.createdAt > existing.createdAt
        || (row.createdAt === existing.createdAt && row.sessionId > existing.sessionId));
    return insertion < 0 ? [...rows, row] : [...rows.slice(0, insertion), row, ...rows.slice(insertion)];
}

/** The keyed Switcher mount owns the page and its scoped live subscription. */
export function useSideChatRecordHistory(scope: ServerAccountScope, record: SessionRecordRefV1) {
    const { serverId, accountId } = scope;
    const { kind, id } = record;
    const [state, setState] = React.useState<State>({ rows: [], nextCursor: null, loading: true, failed: false });
    const load = React.useRef<(cursor?: SessionRecordHistoryRowV1) => void>(() => {});
    React.useEffect(() => {
        const lifetime = new AbortController();
        let associationKey: string | undefined;
        // Reconcile only the pushes delivered during the in-flight response.
        let pending: Map<string, RowChange> | null = null;
        let cursor: SessionRecordHistoryRowV1 | undefined;
        async function read(next?: SessionRecordHistoryRowV1) {
            if (pending) return;
            pending = new Map();
            cursor = next;
            setState(current => (current.loading && !current.failed ? current : { ...current, loading: true, failed: false }));
            try {
                const page = await loadRecordSessionHistory({
                    scope: { serverId, accountId }, record: { kind, id }, cursor: next,
                    signal: lifetime.signal, onAssociationKeyCaptured: key => { associationKey = key; },
                });
                if (lifetime.signal.aborted) return;
                const changes = Array.from(pending.values());
                setState(current => {
                    const known = next ? new Set(current.rows.map(row => row.sessionId)) : null;
                    const rows = known ? [...current.rows, ...page.sessions.filter(row => !known.has(row.sessionId))] : page.sessions;
                    const nextRows = changes.reduce<readonly Row[]>(applyRowChange, rows);
                    const retainedRows = sameRows(current.rows, nextRows) ? current.rows : nextRows;
                    return { rows: retainedRows, nextCursor: page.nextCursor, loading: false, failed: false };
                });
            } catch {
                if (!lifetime.signal.aborted) setState(current => ({ ...current, loading: false, failed: true }));
            } finally {
                pending = null;
            }
        }
        const unsubscribe = subscribeHomeAccountChange(event => {
            if (event.source === 'connected' || event.source === 'snapshot') {
                void read();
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
        load.current = next => { void read(next ?? cursor); };
        void read();
        return () => {
            lifetime.abort();
            unsubscribe();
            load.current = () => {};
        };
    }, [accountId, id, kind, serverId]);
    const nextCursorRef = React.useRef(state.nextCursor);
    nextCursorRef.current = state.nextCursor;
    const loadNext = React.useCallback(() => {
        const next = nextCursorRef.current;
        if (next) load.current(next);
    }, []);
    const retry = React.useCallback(() => { load.current(); }, []);
    return React.useMemo(() => ({ ...state, loadNext, retry }), [loadNext, retry, state]);
}
