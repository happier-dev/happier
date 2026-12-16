export type ConsoleHistoryEntry = Readonly<{ sql: string; finishedAt?: number; rowCount?: string; failed?: true }>;
export type ConsoleState = Readonly<{ sql: string; history: readonly ConsoleHistoryEntry[] }>;
export function projectConsoleHistoryEntry({ sql, finishedAt, rowCount, failed }: ConsoleHistoryEntry): ConsoleHistoryEntry {
    return { sql,
        ...(finishedAt === undefined ? {} : { finishedAt }),
        ...(rowCount === undefined ? {} : { rowCount }),
        ...(failed === true ? { failed } : {}),
    };
}
type ConsoleEdit = Readonly<{ sql?: string; entries?: readonly ConsoleHistoryEntry[] }>;
export type ConsoleStorageEdit = ConsoleEdit & Readonly<{ clearHistory?: true }>;
export const emptyConsoleState: ConsoleState = { sql: '', history: [] };

/** Host-provided device storage, already scoped to Home/Account/Machine/target. */
export interface ConsoleDeviceStorage { read(): Promise<ConsoleState | null>; write(edit: ConsoleStorageEdit): Promise<void>; }

function applyEdit(current: ConsoleState, edit: ConsoleEdit): ConsoleState {
    const sql = edit.sql ?? current.sql;
    const history = edit.entries ? [...current.history, ...edit.entries] : current.history;
    return sql === current.sql && history === current.history ? current : { sql, history };
}

export function createConsoleState(storage: ConsoleDeviceStorage) {
    let state = emptyConsoleState;
    const listeners = new Set<() => void>();
    let earlyChanges: ConsoleEdit[] | undefined = [];
    let hydration: Promise<void> | undefined;
    let writes: Promise<void> | undefined;
    let unwritten: ConsoleEdit = {};
    let draft: string | undefined;
    let recordedCount = 0;
    function publish(next: ConsoleState) { state = next; for (const listener of listeners) listener(); }
    function initialize(): Promise<void> {
        hydration ??= (async () => {
            const restored = await storage.read();
            const edits = earlyChanges!;
            earlyChanges = undefined;
            if (restored) {
                // Keep local interaction responsive while applying its edits to the saved base.
                const rebased = edits.reduce(applyEdit, restored);
                publish(draft === undefined ? rebased : { ...rebased, sql: draft });
            }
        })().catch(error => {
            hydration = undefined;
            throw error;
        });
        return hydration;
    }
    function commit(edit: ConsoleEdit, clearAt?: number) {
        const change: ConsoleEdit = draft === undefined ? edit : { sql: draft, ...edit };
        draft = undefined;
        earlyChanges?.push(change);
        const preview = applyEdit(state, change);
        if (preview !== state) publish(preview);
        async function write() {
            // Retry local edits that have not reached storage, using the current device value as the base.
            const entries = unwritten.entries && change.entries ? [...unwritten.entries, ...change.entries] : change.entries ?? unwritten.entries;
            const sql = change.sql ?? unwritten.sql;
            unwritten = { ...(sql === undefined ? {} : { sql }), ...(entries === undefined ? {} : { entries }) };
            if (earlyChanges) await initialize();
            // After hydration the host can admit a pending draft before the editor detaches.
            await storage.write(clearAt === undefined ? unwritten : { ...unwritten, clearHistory: true });
            unwritten = {};
            if (clearAt !== undefined) {
                // Keep runs recorded locally after this clear was requested.
                const laterCount = recordedCount - clearAt;
                publish({ ...state, history: state.history.slice(state.history.length - laterCount) });
            }
        }
        // Preserve intent order behind an outstanding write.
        const result = writes ? writes.then(write) : write();
        const settled = result.then(() => {}, () => {}).finally(() => {
            if (writes === settled) writes = undefined;
        });
        writes = settled;
        return result;
    }
    function recordMany(entries: readonly ConsoleHistoryEntry[]) {
        const recorded = entries.map(projectConsoleHistoryEntry);
        recordedCount += recorded.length;
        return recorded.length ? commit({ entries: recorded }) : Promise.resolve();
    }
    return {
        get: () => state,
        subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        async load() { await initialize(); },
        edit(sql: string) { return sql === state.sql && !earlyChanges && draft === undefined ? Promise.resolve() : commit({ sql }); },
        stageDraft(sql: string) {
            if (sql === state.sql) return false;
            draft = sql;
            publish({ ...state, sql });
            return true;
        },
        flushDraft() { return draft === undefined ? Promise.resolve() : commit({}); },
        record(entry: ConsoleHistoryEntry) { return recordMany([entry]); },
        recordMany,
        clearHistory() { return commit({}, recordedCount); },
    };
}
