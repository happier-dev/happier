import { describe, expect, it } from 'vitest';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { createDeferred } from '@/dev/testkit';
import { MACHINE_PROCESS_HISTORY_WINDOW_MS, type MachineProcessesAnswerV1, type MachineProcessesWatchResultV1, type MachineProcessesScopedWatchResultV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { createMachineProcessesStore, createScopedMachineProcessesStore } from './machineProcessesStore';
import type { MachineProcessesRpcResult, MachineProcessesWatchInput, MachineProcessesScopedReadInput } from './machineProcessesRpc';
import { selectMachineProcessesLeftBehind } from './selectMachineProcessesLeftBehind';

const key = { serverId: 'home', machineId: 'm', scope: 'happier' as const, view: 'tree' as const };
function answer(at = 1000): MachineProcessesAnswerV1 {
    return { v: 1, machineId: 'm', capturedAtMs: at, state: 'live', platform: 'linux', evidenceModel: 'fenced',
        owners: [{ rowId: 'session:s', owner: { kind: 'session', sessionId: 's' }, state: 'running', totals: { processCount: 1, memoryBytes: 40 },
            members: [{ rowId: 'live', ref: 'live', name: 'agent', pid: 10, startedAtMs: 1, level: 'proven', memoryBytes: 40, memoryKind: 'rss' }] }],
        leftBehind: [
            { rowId: 'ref1', ref: 'ref1', name: 'vite', command: 'vite --port 5173', pid: 20, startedAtMs: 1, level: 'left_behind', memoryBytes: 100, memoryKind: 'rss', owner: { kind: 'session', sessionId: 's' }, confirmedAtMs: 100 },
            { rowId: 'ref2', ref: 'ref2', name: 'sleep', pid: 21, startedAtMs: 1, level: 'left_behind', memoryBytes: 200, memoryKind: 'rss', owner: { kind: 'terminal', terminalId: 't' }, confirmedAtMs: 100 },
        ], totals: { happier: { processCount: 1, memoryBytes: 40 }, leftBehind: { processCount: 2, memoryBytes: 300 } } };
}
async function settle() { for (let i = 0; i < 10; i++) await Promise.resolve(); }
describe('machine process subscription and cleanup selection', () => {
    it('merges two summary hosts, retaining readings when one host stops asking for a Session', async () => {
        const calls: MachineProcessesScopedReadInput[] = [];
        const base = { serverId: 'home', machineId: 'm', accountId: 'owner' };
        const viewport = { ...base, selector: { kind: 'summary' as const, sessionIds: ['a', 'b'] } };
        const about = { ...base, selector: { kind: 'summary' as const, sessionIds: ['c'] } };
        const secondAnswer = createDeferred<MachineProcessesRpcResult<MachineProcessesScopedWatchResultV1>>();
        const store = createScopedMachineProcessesStore(input => {
            calls.push(input);
            if (input.selector.kind !== 'summary') throw new Error('Expected summary demand');
            if (input.cursor) return new Promise(resolve => input.signal?.addEventListener('abort',
                () => resolve({ ok: true, value: { changed: false } }), { once: true }));
            if (input.selector.sessionIds.length === 3) return secondAnswer.promise;
            return Promise.resolve({ ok: true, value: { changed: true, cursor: input.selector.sessionIds.join(','),
                answer: { kind: 'summary', sessions: input.selector.sessionIds.map(sessionId => ({ sessionId, result: { state: 'empty' } })) } } });
        });
        const stopViewport = store.subscribe(viewport, () => {});
        let stopAbout: (() => void) | undefined;
        try {
            await settle();
            expect(calls).toHaveLength(2);
            expect(store.getState(viewport).answer).toMatchObject({ sessions: [{ sessionId: 'a' }, { sessionId: 'b' }] });
            stopAbout = store.subscribe(about, () => {});
            await settle();
            expect.soft(calls.filter(call => call.cursor === undefined).map(call => call.selector)).toEqual([
                viewport.selector, { kind: 'summary', sessionIds: ['a', 'b', 'c'] },
            ]);
            expect.soft(store.getState(viewport).answer).toMatchObject({ sessions: [{ sessionId: 'a' }, { sessionId: 'b' }] });
            secondAnswer.resolve({ ok: true, value: { changed: true, cursor: 'a,b,c', answer: { kind: 'summary',
                sessions: ['a', 'b', 'c'].map(sessionId => ({ sessionId, result: { state: 'empty' } })) } } });
            await settle();
            expect.soft(store.getState(about).answer).toMatchObject({ sessions: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }] });
            stopViewport();
            await settle();
            expect.soft(calls.filter(call => call.cursor === undefined).at(-1)?.selector).toEqual(about.selector);
            expect.soft(store.getSessionSummary(about, 'a')?.reading).toEqual({ state: 'empty' });
            expect.soft(store.getSessionSummary(about, 'c')?.reading).toEqual({ state: 'empty' });
            expect.soft(calls.filter(call => call.cursor !== undefined && !call.signal?.aborted)).toHaveLength(1);
            stopAbout();
            await settle();
            expect.soft(store.getState(about).answer).toBeNull();
        } finally {
            secondAnswer.resolve({ ok: true, value: { changed: false } });
            stopViewport();
            stopAbout?.();
            store.reset();
        }
    });

    it('keeps one summary replacement in flight while a set scrolls, sends a parked read the change at once, and ends on the final set', async () => {
        const base = { serverId: 'home', machineId: 'm', accountId: 'owner' };
        const ids = Array.from({ length: 100 }, (_, index) => `s${String(index).padStart(3, '0')}`);
        type Reply = MachineProcessesRpcResult<MachineProcessesScopedWatchResultV1>;
        const reads: Array<{ sessionIds: readonly string[]; signal?: AbortSignal; resolve?: (value: Reply) => void }> = [];
        const reply = (sessionIds: readonly string[]): Reply => ({ ok: true, value: { changed: true, cursor: sessionIds.join(','),
            answer: { kind: 'summary', sessions: sessionIds.map(sessionId => ({ sessionId, result: { state: 'empty' } })) } } });
        // Cursorless reads answer when the test says (one round trip); parks hold an equal reading until aborted.
        const store = createScopedMachineProcessesStore(input => {
            if (input.selector.kind !== 'summary') throw new Error('Expected summary demand');
            if (input.cursor) return new Promise(resolve => input.signal?.addEventListener('abort',
                () => resolve({ ok: true, value: { changed: false } }), { once: true }));
            const read: (typeof reads)[number] = { sessionIds: [...input.selector.sessionIds], signal: input.signal };
            reads.push(read);
            return new Promise(resolve => { read.resolve = resolve; });
        });
        const inFlight = () => reads.filter(read => read.resolve && !read.signal?.aborted);
        const answer = async () => {
            const [read] = inFlight();
            if (!read) throw new Error('Expected a read in flight');
            const resolve = read.resolve!;
            read.resolve = undefined;
            resolve(reply(read.sessionIds));
            await settle();
        };
        // Each visible row's cell is its own host, as `visibleOnly` cells are.
        const mounted = new Map<string, () => void>();
        const show = (from: number) => {
            const visible = new Set(ids.slice(from, from + 10));
            for (const [id, stop] of mounted) if (!visible.has(id)) { stop(); mounted.delete(id); }
            for (const id of visible) if (!mounted.has(id)) mounted.set(id, store.subscribe({ ...base, selector: { kind: 'summary', sessionIds: [id] } }, () => {}));
        };
        try {
            show(0);
            await settle();
            await answer();
            expect(reads.map(read => read.sessionIds)).toEqual([ids.slice(0, 10)]);
            let replies = 1;
            // One row crosses the edge per step; a round trip takes five steps.
            for (let from = 1; from <= 88; from++) {
                show(from);
                await settle();
                expect(inFlight().length).toBeLessThanOrEqual(1);
                if (from % 5 === 0 && inFlight().length) { await answer(); replies++; }
            }
            expect(reads.length - 1).toBeGreaterThan(0);
            expect(reads.length - 1).toBeLessThanOrEqual(replies);
            // Scrolling stopped: the newest set follows the reply in flight, and nothing is left behind.
            while (inFlight().length) await answer();
            expect(reads.at(-1)?.sessionIds).toEqual(ids.slice(88, 98));
            // A parked equal reading never holds a change back.
            show(89);
            await settle();
            expect(inFlight().map(read => read.sessionIds)).toEqual([ids.slice(89, 99)]);
        } finally {
            for (const stop of mounted.values()) stop();
            store.reset();
        }
    });

    it('sends the newer summary set when the replacement in flight fails', async () => {
        const base = { serverId: 'home', machineId: 'm', accountId: 'owner' };
        type Reply = MachineProcessesRpcResult<MachineProcessesScopedWatchResultV1>;
        const reads: Array<{ sessionIds: readonly string[]; resolve: (value: Reply) => void }> = [];
        const store = createScopedMachineProcessesStore(input => {
            if (input.selector.kind !== 'summary') throw new Error('Expected summary demand');
            if (input.cursor) return new Promise(resolve => input.signal?.addEventListener('abort',
                () => resolve({ ok: true, value: { changed: false } }), { once: true }));
            const sessionIds = [...input.selector.sessionIds];
            return new Promise(resolve => { reads.push({ sessionIds, resolve }); });
        });
        const host = (sessionId: string) => store.subscribe({ ...base, selector: { kind: 'summary', sessionIds: [sessionId] } }, () => {});
        const stops: Array<() => void> = [];
        try {
            stops.push(host('a'));
            await settle();
            reads[0]!.resolve({ ok: true, value: { changed: true, cursor: 'a', answer: { kind: 'summary',
                sessions: [{ sessionId: 'a', result: { state: 'empty' } }] } } });
            await settle();
            stops.push(host('b'));
            await settle();
            expect(reads.map(read => read.sessionIds)).toEqual([['a'], ['a', 'b']]);
            // A newer set waits while the replacement is in flight, then that replacement fails.
            stops.push(host('c'));
            await settle();
            expect(reads).toHaveLength(2);
            reads[1]!.resolve({ ok: false, reason: 'request_failed' });
            await settle();
            expect(reads.map(read => read.sessionIds)).toEqual([['a'], ['a', 'b'], ['a', 'b', 'c']]);
        } finally {
            for (const stop of stops) stop();
            store.reset();
        }
    });

    it('dispatches the next viewport after a failed expansion and an unchanged refresh', async () => {
        const base = { serverId: 'home', machineId: 'm', accountId: 'owner' };
        type Reply = MachineProcessesRpcResult<MachineProcessesScopedWatchResultV1>;
        const reads: Array<{ ids: readonly string[]; answer: ReturnType<typeof createDeferred<Reply>> }> = [];
        const parked: MachineProcessesScopedReadInput[] = [];
        const store = createScopedMachineProcessesStore(input => {
            if (input.selector.kind !== 'summary') throw new Error('Expected summary demand');
            const answer = createDeferred<Reply>();
            if (input.cursor !== undefined) {
                parked.push(input);
                input.signal?.addEventListener('abort', () => answer.resolve({ ok: true, value: { changed: false } }), { once: true });
            } else {
                reads.push({ ids: input.selector.sessionIds, answer });
            }
            return answer.promise;
        });
        const host = (...sessionIds: string[]) => store.subscribe({ ...base, selector: { kind: 'summary', sessionIds } });
        const retained: Reply = {
            ok: true, value: { changed: true, cursor: 'a', answer: {
                kind: 'summary', sessions: [{ sessionId: 'a', result: { state: 'empty' } }],
            } },
        };
        const stops = [host('a')];
        try {
            await settle();
            reads[0]!.answer.resolve(retained);
            await settle();
            const expand = host('b');
            stops.push(expand);
            await settle();
            reads[1]!.answer.resolve({ ok: false, reason: 'request_failed' });
            await settle();
            expand();
            await settle();
            reads[2]!.answer.resolve(retained);
            await settle();
            const returnedWatch = parked.at(-1);
            expect(returnedWatch?.signal?.aborted).toBe(false);
            stops.push(host('c'));
            await settle();
            expect(reads.map(read => read.ids)).toEqual([['a'], ['a', 'b'], ['a'], ['a', 'c']]);
            expect(returnedWatch?.signal?.aborted).toBe(true);
            reads[3]!.answer.resolve({ ok: true, value: { changed: true, cursor: 'a,c', answer: {
                kind: 'summary', sessions: ['a', 'c'].map(sessionId => ({ sessionId, result: { state: 'empty' } })),
            } } });
            await settle();
            expect(store.getSessionSummary({ ...base, selector: { kind: 'summary', sessionIds: ['a', 'c'] } }, 'c')?.reading)
                .toEqual({ state: 'empty' });
        } finally {
            for (const stop of stops) stop();
            store.reset();
        }
    });

    it('keeps one Session detail through drill-in and Back, and joins history without a second structural walk', async () => {
        const detail = { serverId: 'home', machineId: 'm', accountId: 'owner', selector: { kind: 'detail', sessionId: 's' } as const };
        const selected = { ...detail, selector: { ...detail.selector, process: { ref: 'a' } } };
        const row = { rowId: 'a', ref: 'a', pid: 1, startedAtMs: 1, name: 'child', level: 'proven' as const,
            memoryKind: 'rss' as const, memoryBytes: { state: 'known' as const, value: 10 }, cpuPercent: { state: 'warming' as const } };
        const bare = { ...detail.selector, state: 'live' as const, platform: 'linux' as const, evidenceModel: 'fenced' as const,
            observedAtMs: 1000, total: { state: 'empty' as const }, associatedOwners: [] };
        type Sample = { capturedAtMs: number; memoryBytes: number };
        const original = Array.from({ length: 20 }, (_, index): Sample => ({ capturedAtMs: 1000 + index, memoryBytes: 10 }));
        let historicalVisits = 0;
        const history = new Proxy(original, { get(values, property, receiver) {
            if (typeof property === 'string' && /^\d+$/.test(property)) historicalVisits++;
            return Reflect.get(values, property, receiver);
        } });
        const delta = createDeferred<MachineProcessesRpcResult<MachineProcessesScopedWatchResultV1>>();
        const calls: MachineProcessesScopedReadInput[] = [];
        const store = createScopedMachineProcessesStore(input => {
            calls.push(input);
            if (input.selector.kind !== 'detail') throw new Error('Expected detail demand');
            const process = input.selector.process;
            if (input.cursor) return input.cursor === 'a' ? delta.promise : new Promise(() => {});
            return Promise.resolve({ ok: true, value: { changed: true, cursor: process?.ref ?? 'root',
                answer: { ...bare, ...(process ? { process: { row, history } } : {}) } } });
        });
        const stop = store.subscribe(detail, () => {});
        try {
            await settle();
            store.reconfigure(selected);
            await settle();
            expect.soft(calls.filter(call => call.cursor === undefined).map(call => call.selector)).toEqual([detail.selector, selected.selector]);
            expect.soft(store.getState(selected).answer).toMatchObject({ process: { row: { ref: 'a' } } });
            historicalVisits = 0;
            delta.resolve({ ok: true, value: { changed: true, cursor: 'a-next', answer: { ...bare, observedAtMs: 2000,
                process: { row, history: [{ capturedAtMs: 2000, memoryBytes: 11 }] } } } });
            await settle();
            expect.soft(historicalVisits).toBe(original.length);
            expect.soft(store.getState(selected).answer).toMatchObject({ process: { history: [...original, { capturedAtMs: 2000, memoryBytes: 11 }] } });
            store.reconfigure(detail);
            await settle();
            const parks = calls.filter(call => call.cursor !== undefined);
            expect.soft(parks.map(call => call.cursor)).toEqual(['root', 'a', 'a-next', 'root']);
            expect.soft(parks.filter(call => call.cursor !== 'a' && !call.signal?.aborted).map(call => call.selector)).toEqual([detail.selector]);
            expect.soft(store.getState(detail).answer).not.toHaveProperty('process');
            stop();
            await settle();
            expect.soft([store.getState(detail), store.getState(selected)].filter(state => state.answer)).toHaveLength(0);
        } finally { stop(); store.reset(); }
    });

    it('closing or replacing detail aborts its park and discards a late answer', async () => {
        const lateAnswer = createDeferred<MachineProcessesRpcResult<MachineProcessesScopedWatchResultV1>>();
        const watches: MachineProcessesScopedReadInput[] = [];
        const snapshot = (sessionId: string): MachineProcessesScopedWatchResultV1 => ({ changed: true, cursor: sessionId,
            answer: { kind: 'detail', sessionId, state: 'empty', platform: 'linux', evidenceModel: 'fenced' } });
        const store = createScopedMachineProcessesStore(input => {
            if (input.selector.kind !== 'detail') throw new Error('Expected detail demand');
            if (!input.cursor) return Promise.resolve({ ok: true, value: snapshot(input.selector.sessionId) });
            watches.push(input);
            return watches.length === 1 ? lateAnswer.promise : new Promise(() => {});
        });
        const first = { ...key, accountId: 'owner', selector: { kind: 'detail', sessionId: 's' } as const };
        const second = { ...first, selector: { kind: 'detail', sessionId: 'another' } as const };
        const stopFirst = store.subscribe(first, () => {});
        let stopSecond: (() => void) | undefined;
        try {
            await settle();
            expect(watches).toHaveLength(1);
            expect(store.getState(second).answer).toBeNull();
            stopFirst();
            stopSecond = store.subscribe(second, () => {});
            await settle();
            expect(watches[0]?.signal?.aborted).toBe(true);
            expect(watches).toHaveLength(2);
            const replacement = store.getState(second).answer;
            expect(replacement).toMatchObject({ kind: 'detail', sessionId: 'another' });
            lateAnswer.resolve({ ok: true, value: snapshot('s') });
            await settle();
            expect(store.getState(second).answer).toBe(replacement);
            stopSecond();
            await settle();
            expect(watches[1]?.signal?.aborted).toBe(true);
        } finally {
            stopFirst();
            stopSecond?.();
            lateAnswer.resolve({ ok: true, value: { changed: false } });
            store.reset();
        }
    });

    it('recovers a held Process watch on Home reconnect', async () => {
        const interrupted = createDeferred<MachineProcessesRpcResult<MachineProcessesWatchResultV1>>();
        let capturedAt = 1000;
        const watches: MachineProcessesWatchInput[] = [];
        const store = createMachineProcessesStore({
            snapshotClient: async () => ({ ok: true, value: answer(capturedAt) }),
            watchClient: input => {
                watches.push(input);
                return watches.length === 1 ? interrupted.promise : new Promise(() => {});
            },
        });
        const release = store.demand(key);
        try {
            await settle();
            interrupted.resolve({ ok: false, reason: 'request_failed' });
            await settle();
            expect(store.getState(key)).toMatchObject({ status: 'error', answer: { capturedAtMs: 1000 } });
            capturedAt = 2000;
            publishHomeAccountChange(key.serverId, undefined, { source: 'connected' });
            await settle();
            expect(store.getState(key)).toMatchObject({ status: 'ready', answer: { capturedAtMs: 2000 } });
            expect(watches.map(watch => watch.since)).toEqual([1000, 2000]);
        } finally { release(); store.reset(); }
    });

    it('retains unchanged All-process groups and members through one changed group and reordering', async () => {
        let value: MachineProcessesAnswerV1 = { ...answer(), notHappier: [
            { appGroup: 'first', members: [{ name: 'first', appGroup: 'first', pid: 30, ref: 'first-30', memoryBytes: 10 }] },
            { appGroup: 'second', members: [{ name: 'second', appGroup: 'second', pid: 40, ref: 'second-40', memoryBytes: 20 },
                { name: 'second-child', appGroup: 'second', pid: 41, ref: 'second-41', memoryBytes: 30 }] },
        ] };
        const store = createMachineProcessesStore({ snapshotClient: async () => ({ ok: true, value: structuredClone(value) }),
            watchClient: () => new Promise(() => {}) });
        const all = { ...key, scope: 'all' as const };
        try {
            await store.read(all);
            const held = store.getState(all).answer!;
            let publications = 0;
            const stop = store.observe(all, () => { publications++; });
            for (let index = 0; index < 3; index++) await store.read(all);
            expect(publications).toBe(0);
            value = structuredClone(value);
            value.capturedAtMs++;
            value.notHappier![1].members[0].memoryBytes = 25;
            value.notHappier!.reverse();
            await store.read(all);
            const next = store.getState(all).answer!;
            expect(publications).toBe(1);
            expect(next.notHappier![1]).toBe(held.notHappier![0]);
            expect(next.notHappier![0].members[1]).toBe(held.notHappier![1].members[1]);
            expect(next.notHappier![0].members[0].memoryBytes).toBe(25);
            expect(next.capturedAtMs).toBe(value.capturedAtMs);
            stop();
        } finally { store.reset(); }
    });

    it('retains failed-watch freshness after the initial snapshot instead of overwriting it with a redundant read', async () => {
        const pending: Array<ReturnType<typeof createDeferred<MachineProcessesRpcResult<MachineProcessesAnswerV1>>>> = [];
        const store = createMachineProcessesStore({
            snapshotClient: () => {
                const response = createDeferred<MachineProcessesRpcResult<MachineProcessesAnswerV1>>();
                pending.push(response);
                return response.promise;
            },
            watchClient: async () => ({ ok: false, reason: 'request_failed' }),
        });
        const release = store.demand(key);
        try {
            pending[0].resolve({ ok: true, value: answer() });
            await settle();
            expect(store.getState(key).status).toBe('error');
            // Finish any initial demand read still in flight after the watch failed.
            pending[1]?.resolve({ ok: true, value: answer() });
            await settle();
            expect(store.getState(key)).toMatchObject({ status: 'error', reason: 'request_failed', answer: answer() });
        } finally { release(); store.reset(); }
    });

    it('settles an initial transport failure out of loading and recovers through the existing retry owner', async () => {
        const pending = createDeferred<MachineProcessesRpcResult<MachineProcessesAnswerV1>>();
        let retry = false;
        const store = createMachineProcessesStore({
            snapshotClient: async () => retry ? { ok: true, value: answer() } : pending.promise,
            watchClient: () => new Promise(() => {}),
        });
        const release = store.demand(key);
        try {
            await settle();
            expect(store.getState(key)).toMatchObject({ status: 'loading', answer: null });
            // The transport owns expiry; the store neither adds a timer nor retries it silently.
            const failure = { ok: false as const, reason: 'request_failed' as const, errorCode: 'permission_denied' };
            pending.resolve(failure);
            await settle();
            expect(store.getState(key)).toMatchObject({ status: 'error', reason: 'request_failed', answer: null, failure });
            retry = true;
            store.retry(key);
            await settle();
            expect(store.getState(key)).toMatchObject({ status: 'ready', answer: { state: 'live' } });
            expect(store.getState(key)).not.toHaveProperty('failure');
        } finally { release(); store.reset(); }
    });
    it('shares reads and long polls, preserves unchanged owner/row references and retains last good rows after failure and release', async () => {
        let reads = 0;
        const watches: Array<{ input: MachineProcessesWatchInput; response: ReturnType<typeof createDeferred<MachineProcessesRpcResult<MachineProcessesWatchResultV1>>> }> = [];
        const store = createMachineProcessesStore({
            async snapshotClient() { reads++; return { ok: true, value: answer(reads > 1 ? 5000 : 1000) }; },
            watchClient(input) {
                const response = createDeferred<MachineProcessesRpcResult<MachineProcessesWatchResultV1>>();
                watches.push({ input, response });
                input.signal?.addEventListener('abort', () => response.resolve({ ok: false, reason: 'request_failed' }), { once: true });
                return response.promise;
            },
        });
        expect(store.getState(key).answer).toBeNull();
        expect(reads).toBe(0);
        const a = store.demand(key); const b = store.demand(key);
        await settle();
        expect(reads).toBe(1); expect(watches).toHaveLength(1);
        const previous = store.getState(key).answer!;
        watches[0].response.resolve({ ok: true, value: { changed: true, answer: answer(3000) } });
        await settle();
        const next = store.getState(key).answer!;
        expect(next.owners).toBe(previous.owners);
        expect(next.leftBehind).toBe(previous.leftBehind);
        expect(watches[1].input.since).toBe(3000);
        watches[1].response.resolve({ ok: false, reason: 'request_failed' });
        await settle();
        expect(store.getState(key)).toMatchObject({ status: 'error', answer: next });
        a(); b();
        await Promise.resolve();
        expect(store.getState(key).answer).toBe(next);
        const resumed = store.demand(key);
        await settle();
        expect(reads).toBe(2);
        expect(watches.at(-1)?.input.signal?.aborted).toBe(false);
        resumed(); await Promise.resolve(); expect(watches.at(-1)?.input.signal?.aborted).toBe(true);
        store.reset();
    });
    it('asks for history newer than the series it holds and joins only that delta, keeping idle series and the hour window', async () => {
        const sample = (capturedAtMs: number) => ({ capturedAtMs, memoryBytes: 10 });
        const watches: Array<{ input: MachineProcessesWatchInput; response: ReturnType<typeof createDeferred<MachineProcessesRpcResult<MachineProcessesWatchResultV1>>> }> = [];
        const store = createMachineProcessesStore({
            snapshotClient: async () => ({ ok: true, value: answer(1000) }),
            watchClient(input) {
                const response = createDeferred<MachineProcessesRpcResult<MachineProcessesWatchResultV1>>();
                watches.push({ input, response });
                return response.promise;
            },
        });
        const release = store.demand(key);
        const arrive = async (index: number, at: number, history: NonNullable<MachineProcessesAnswerV1['history']>) => {
            watches[index].response.resolve({ ok: true, value: { changed: true, answer: { ...answer(at), history } } });
            await settle();
        };
        try {
            await settle();
            // Nothing held yet: the daemon answers the whole series.
            expect(watches[0].input.historySince).toBeUndefined();
            await arrive(0, 3000, { 'session:s': [sample(1000), sample(3000)], idle: [sample(2000)] });
            const first = store.getState(key).answer!.history!;
            expect(watches[1].input.historySince).toBe(3000);
            await arrive(1, 5000, { 'session:s': [sample(5000)], idle: [] });
            const second = store.getState(key).answer!.history!;
            expect(second['session:s'].map(point => point.capturedAtMs)).toEqual([1000, 3000, 5000]);
            expect(second.idle).toBe(first.idle);
            expect(watches[2].input.historySince).toBe(5000);
            // Even an idle series expires when another series advances the hour window.
            const late = 5000 + MACHINE_PROCESS_HISTORY_WINDOW_MS - 1000;
            await arrive(2, late, { 'session:s': [sample(late)], idle: [] });
            const third = store.getState(key).answer!.history!;
            expect(third['session:s'].map(point => point.capturedAtMs)).toEqual([5000, late]);
            expect(third.idle).toEqual([]);
            // A series the daemon stops listing is removed from the client too.
            await arrive(3, late + 2000, { 'session:s': [] });
            expect(Object.keys(store.getState(key).answer!.history!)).toEqual(['session:s']);
        } finally { release(); store.reset(); }
    });
    it('takes the displayed filtered confirmed set once for refs, count and memory, then narrows that same set for cleanup', () => {
        const rows = answer().leftBehind;
        const selected = selectMachineProcessesLeftBehind(rows, { query: '5173' });
        expect(selected).toMatchObject({ refs: ['ref1'], count: 1, memoryBytes: 100 });
        expect(selected.items[0]).toBe(rows[0]);
        expect(selectMachineProcessesLeftBehind(rows, { selectedRefs: new Set(['ref2', 'not-visible']), query: 'vite' })).toMatchObject({ refs: [], count: 0, memoryBytes: 0 });
        expect(selectMachineProcessesLeftBehind(rows, { selectedRefs: new Set(['ref2']) })).toMatchObject({ refs: ['ref2'], count: 1, memoryBytes: 200 });
    });
    it('retains the actual last-good capture time on native unavailability and does not erase rows when detail demand changes', async () => {
        let unavailable = false;
        const store = createMachineProcessesStore({
            async snapshotClient() { return { ok: true, value: unavailable ? { ...answer(3000), state: 'unavailable', reason: 'read_failed', owners: [], leftBehind: [] } : answer() }; },
            watchClient: () => new Promise(() => {}),
        });
        await store.read(key);
        const lastGood = store.getState(key).answer;
        expect(store.getState({ ...key, detailToken: 'live' }).answer).toBe(lastGood);
        unavailable = true;
        await store.read(key);
        expect(store.getState(key)).toMatchObject({ status: 'unavailable', reason: 'read_failed' });
        expect(store.getState(key).answer).toBe(lastGood);
        store.reset();
    });
    it('never serves retained private rows to another Account on the same Home and Machine', async () => {
        const store = createMachineProcessesStore({ snapshotClient: async () => ({ ok: true, value: answer() }), watchClient: () => new Promise(() => {}) });
        await store.read({ ...key, accountId: 'first' });
        expect(store.getState({ ...key, accountId: 'first' }).answer).not.toBeNull();
        expect(store.getState({ ...key, accountId: 'second' }).answer).toBeNull();
        store.reset();
    });

    it('notifies only changed summary session subscribers on live ticks while broadcasting machine-wide transitions', async () => {
        const sessionIds = Array.from({ length: 20 }, (_, index) => `s${index}`);
        const summaryOf = (sessionId: string, cpu: number, observedAtMs: number) => ({
            sessionId,
            result: {
                state: 'live' as const,
                observedAtMs,
                total: {
                    state: 'measured' as const,
                    processCount: 1,
                    cpuPercent: { state: 'known' as const, value: cpu, warmingCount: 0, missingCount: 0 },
                    memoryBytes: { state: 'known' as const, value: 64 * 1024 * 1024, missingCount: 0 },
                },
            },
        });
        const watches: Array<ReturnType<typeof createDeferred<MachineProcessesRpcResult<MachineProcessesScopedWatchResultV1>>>> = [];
        const store = createScopedMachineProcessesStore(input => {
            if (input.selector.kind !== 'summary') throw new Error('Expected summary selector');
            if (!input.cursor) {
                return Promise.resolve({
                    ok: true,
                    value: {
                        changed: true,
                        cursor: 'initial',
                        answer: { kind: 'summary', sessions: input.selector.sessionIds.map(id => summaryOf(id, 10, 1000)) },
                    },
                });
            }
            const next = createDeferred<MachineProcessesRpcResult<MachineProcessesScopedWatchResultV1>>();
            watches.push(next);
            input.signal?.addEventListener('abort', () => next.resolve({ ok: true, value: { changed: false } }), { once: true });
            return next.promise;
        });

        const baseKey = { machineId: 'm1', serverId: 'h1', accountId: 'owner' };
        const wakes = new Map<string, number>(sessionIds.map(id => [id, 0]));
        const stops = sessionIds.map(id => store.subscribe(
            { ...baseKey, selector: { kind: 'summary', sessionIds: [id] } },
            () => { wakes.set(id, (wakes.get(id) ?? 0) + 1); },
        ));
        try {
            await settle();
            expect(watches).toHaveLength(1);
            for (const id of sessionIds) wakes.set(id, 0);

            // Live tick: only s0 changes CPU; s1..s19 have identical readings with a newer observedAtMs clock.
            watches[0]!.resolve({
                ok: true,
                value: {
                    changed: true,
                    cursor: 'tick-2',
                    answer: {
                        kind: 'summary',
                        sessions: sessionIds.map(id => summaryOf(id, id === 's0' ? 42 : 10, 2000)),
                    },
                },
            });
            await settle();
            expect(wakes.get('s0')).toBe(1);
            const unchangedWakes = sessionIds.slice(1).reduce((total, id) => total + (wakes.get(id) ?? 0), 0);
            expect(unchangedWakes).toBe(0);
            // Unchanged sessions still record the newer observedAtMs for held-connection presentation.
            expect(store.getSessionSummary({ ...baseKey, selector: { kind: 'summary', sessionIds: ['s1'] } }, 's1')?.observedAtMs).toBe(2000);

            // Machine-wide transition (monitoring_off) broadcasts to every subscriber.
            for (const id of sessionIds) wakes.set(id, 0);
            watches[1]!.resolve({
                ok: true,
                value: {
                    changed: true,
                    cursor: 'tick-off',
                    answer: {
                        kind: 'summary',
                        sessions: [{ sessionId: 's0', result: { state: 'unavailable', reason: 'monitoring_off' } }],
                    },
                },
            });
            await settle();
            expect(sessionIds.every(id => (wakes.get(id) ?? 0) >= 1)).toBe(true);
        } finally {
            for (const stop of stops) stop();
            for (const pending of watches) pending.resolve({ ok: true, value: { changed: false } });
            store.reset();
        }
    });
});
