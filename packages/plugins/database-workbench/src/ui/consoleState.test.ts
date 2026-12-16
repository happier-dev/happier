import { expect, it } from 'vitest';
import { createConsoleState, type ConsoleState, type ConsoleStorageEdit } from './consoleState.js';

it('can clear after the first device read fails', async () => {
    const restored: ConsoleState = { sql: 'select retained_draft', history: [{ sql: 'select cleared' }] };
    let failRead = true;
    const writes: ConsoleStorageEdit[] = [];
    const storage = {
        async read() {
            if (failRead) {
                failRead = false;
                throw new Error('device read unavailable');
            }
            return restored;
        },
        async write(edit: ConsoleStorageEdit) { writes.push(edit); },
    };
    const console = createConsoleState(storage);
    await expect(console.load()).rejects.toThrow('device read unavailable');
    await console.clearHistory();
    expect(console.get()).toEqual({ sql: 'select retained_draft', history: [] });
    expect(writes).toEqual([{ clearHistory: true }]);
});

it('preserves local input and surfaces storage errors for visible recovery', async () => {
    const console = createConsoleState({ read: async () => null, write: async () => { throw new Error('storage unavailable'); } });
    await expect(console.edit('select 1')).rejects.toThrow('storage unavailable');
    expect(console.get().sql).toBe('select 1');
});

it('records a transaction history in one publication and one device write', async () => {
    const writes: ConsoleStorageEdit[] = [];
    const console = createConsoleState({ read: async () => null, write: async edit => { writes.push(edit); } });
    let publications = 0;
    console.subscribe(() => publications++);
    await console.recordMany([{ sql: 'update first_table set value = $1', parameters: ['private'] } as { sql: string },
        { sql: 'update second_table set value = $1' }]);
    expect(console.get().history).toEqual([{ sql: 'update first_table set value = $1' }, { sql: 'update second_table set value = $1' }]);
    expect(publications).toBe(1);
    expect(writes).toEqual([{ entries: [{ sql: 'update first_table set value = $1' }, { sql: 'update second_table set value = $1' }] }]);
});

it('hydrates once and merges typing and recorded SQL before persisting', async () => {
    let resolveRead!: (state: ConsoleState) => void;
    const delayed = new Promise<ConsoleState>(resolve => { resolveRead = resolve; });
    const writes: ConsoleStorageEdit[] = [];
    let reads = 0;
    const console = createConsoleState({
        read: () => { reads++; return delayed; },
        write: async edit => { writes.push(edit); },
    });
    const firstLoad = console.load();
    const secondLoad = console.load();
    const edited = console.edit('select typed');
    const recorded = console.record({ sql: 'select recorded' });
    await Promise.resolve();
    expect(reads).toBe(1);
    expect(writes).toEqual([]);
    expect(console.get().sql).toBe('select typed');
    resolveRead({ sql: 'select saved', history: [{ sql: 'select old' }] });
    await Promise.all([firstLoad, secondLoad, edited, recorded]);
    expect(console.get()).toEqual({ sql: 'select typed', history: [{ sql: 'select old' }, { sql: 'select recorded' }] });
    expect(writes).toEqual([
        { sql: 'select typed' },
        { entries: [{ sql: 'select recorded' }] },
    ]);
    expect(reads).toBe(1);
});

it('honours clear before hydration and retains only subsequent history', async () => {
    let resolveRead!: (state: ConsoleState) => void;
    const delayed = new Promise<ConsoleState>(resolve => { resolveRead = resolve; });
    const writes: ConsoleStorageEdit[] = [];
    const console = createConsoleState({
        read: () => delayed,
        write: async edit => { writes.push(edit); },
    });
    const loaded = console.load();
    const cleared = console.clearHistory();
    const recorded = console.record({ sql: 'select after_clear' });
    resolveRead({ sql: 'select saved', history: [{ sql: 'select old' }] });
    await Promise.all([loaded, cleared, recorded]);
    expect(console.get()).toEqual({ sql: 'select saved', history: [{ sql: 'select after_clear' }] });
    expect(writes).toEqual([
        { clearHistory: true },
        { entries: [{ sql: 'select after_clear' }] },
    ]);
});

it('retains history after a refused clear, even when a new statement is recorded during the write', async () => {
    let rejectClear!: (error: Error) => void;
    const clearWrite = new Promise<void>((_resolve, reject) => { rejectClear = reject; });
    const stored: ConsoleState = { sql: 'SELECT 42', history: [{ sql: 'SELECT old' }] };
    const writes: ConsoleStorageEdit[] = [];
    const console = createConsoleState({ read: async () => stored, write: async edit => {
        if (edit.clearHistory) await clearWrite;
        writes.push(edit);
    } });
    await console.load();
    const clearing = expect(console.clearHistory()).rejects.toThrow('storage unavailable');
    const recording = console.record({ sql: 'SELECT new' });
    rejectClear(new Error('storage unavailable'));
    await Promise.all([clearing, recording]);
    expect(console.get()).toEqual({ sql: 'SELECT 42', history: [{ sql: 'SELECT old' }, { sql: 'SELECT new' }] });
    expect(writes).toEqual([{ entries: [{ sql: 'SELECT new' }] }]);
});

it('preserves hydrated history and early edits when a device write fails', async () => {
    let resolveRead!: (state: ConsoleState) => void;
    const delayed = new Promise<ConsoleState>(resolve => { resolveRead = resolve; });
    const writes: ConsoleStorageEdit[] = [];
    let attempts = 0;
    const console = createConsoleState({ read: () => delayed, write: async edit => {
        if (attempts++ === 0) throw new Error('storage unavailable');
        writes.push(edit);
    } });
    const loaded = console.load();
    const failed = expect(console.edit('select typed')).rejects.toThrow('storage unavailable');
    const recorded = console.record({ sql: 'select after_failure' });
    resolveRead({ sql: 'select saved', history: [{ sql: 'select old' }] });
    await Promise.all([loaded, failed, recorded]);
    expect(console.get()).toEqual({ sql: 'select typed', history: [{ sql: 'select old' }, { sql: 'select after_failure' }] });
    expect(writes).toEqual([{ sql: 'select typed', entries: [{ sql: 'select after_failure' }] }]);
});

it('reports a failed hydration without writing an empty replacement', async () => {
    let rejectRead!: (error: Error) => void;
    const delayed = new Promise<ConsoleState>((_resolve, reject) => { rejectRead = reject; });
    const writes: ConsoleStorageEdit[] = [];
    const console = createConsoleState({ read: () => delayed, write: async value => { writes.push(value); } });
    const loaded = expect(console.load()).rejects.toThrow('read unavailable');
    const edited = expect(console.edit('select typed')).rejects.toThrow('read unavailable');
    rejectRead(new Error('read unavailable'));
    await Promise.all([loaded, edited]);
    expect(writes).toEqual([]);
    expect(console.get().sql).toBe('select typed');
});
