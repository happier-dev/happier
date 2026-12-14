export type ConsoleHistoryEntry = Readonly<{ sql: string; finishedAt?: number; rowCount?: string; failed?: true }>;
export type ConsoleState = Readonly<{ sql: string; history: readonly ConsoleHistoryEntry[] }>;
export function projectConsoleHistoryEntry({ sql, finishedAt, rowCount, failed }: ConsoleHistoryEntry): ConsoleHistoryEntry {
    return { sql,
        ...(finishedAt === undefined ? {} : { finishedAt }),
        ...(rowCount === undefined ? {} : { rowCount }),
        ...(failed === true ? { failed } : {}),
    };
}
/** Host-provided device storage, already scoped to Home/Account/Machine/target. */
export interface ConsoleDeviceStorage { read(): Promise<ConsoleState | null>; write(state: ConsoleState): Promise<void>; }
export function createConsoleState(storage: ConsoleDeviceStorage) {
    let state: ConsoleState = { sql: '', history: [] };
    const listeners = new Set<() => void>();
    type Change = (current: ConsoleState) => ConsoleState;
    let earlyChanges: Change[] | undefined = [];
    let hydration: Promise<ConsoleState> | undefined;
    let writes: Promise<void> | undefined;
    let committed: ConsoleState | undefined;
    let draft: string | undefined;
    function publish(next: ConsoleState) { state = next; for (const listener of listeners) listener(); }
    function initialize(): Promise<ConsoleState> {
        hydration ??= (async () => {
            const saved = await storage.read();
            const restored: ConsoleState = saved
                ? { sql: saved.sql, history: saved.history.map(projectConsoleHistoryEntry) }
                : { sql: '', history: [] };
            // Keep local interaction responsive while applying its intents to the saved base.
            if (saved) {
                const rebased = earlyChanges!.reduce((current, change) => change(current), restored);
                publish(draft === undefined ? rebased : { ...rebased, sql: draft });
            }
            earlyChanges = undefined;
            committed = restored;
            return restored;
        })();
        return hydration;
    }
    function commit(change: Change, publication: 'immediate' | 'silent' | ((before: ConsoleState) => void) = 'immediate') {
        const pending = draft;
        draft = undefined;
        const applyDraft: Change = current => pending === undefined ? current : { ...current, sql: pending };
        const afterWrite = typeof publication === 'function' ? publication : undefined;
        earlyChanges?.push(afterWrite ? applyDraft : current => change(applyDraft(current)));
        if (publication === 'immediate') publish(change(state));
        async function write() {
            const before = applyDraft(committed ?? await initialize());
            const next = change(before);
            committed = afterWrite ? before : next;
            await storage.write(next);
            if (afterWrite) {
                committed = next;
                afterWrite(before);
            }
        }
        // A hydrated, idle store hands off immediately, while the editor still
        // owns its mount. Preserve intent order behind an outstanding write.
        const result = writes ? writes.then(write) : write();
        const settled = result.then(() => {}, () => {}).finally(() => {
            if (writes === settled) writes = undefined;
        });
        writes = settled;
        return result;
    }
    function recordMany(entries: readonly ConsoleHistoryEntry[]) {
        const recorded = entries.map(projectConsoleHistoryEntry);
        return recorded.length ? commit(current => ({ ...current, history: [...current.history, ...recorded] })) : Promise.resolve();
    }
    return {
        get: () => state,
        subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        async load() { await initialize(); },
        edit(sql: string) { return sql === state.sql && !earlyChanges && draft === undefined ? Promise.resolve() : commit(current => ({ ...current, sql })); },
        stageDraft(sql: string) {
            if (sql === state.sql) return false;
            draft = sql;
            publish({ ...state, sql });
            return true;
        },
        flushDraft() { return draft === undefined ? Promise.resolve() : commit(current => current, 'silent'); },
        record(entry: ConsoleHistoryEntry) { return recordMany([entry]); },
        recordMany,
        clearHistory() {
            if (!state.history.length && !earlyChanges) return Promise.resolve();
            return commit(current => ({ ...current, history: [] }), before => {
                // Only discard the saved prefix. A run can append while the device write is pending.
                publish({ ...state, history: state.history.slice(before.history.length) });
            });
        },
    };
}
