import { describe, expect, it, vi } from 'vitest';
import type { AccountKvEntry, AccountKvService, AccountKvTransaction } from '@happier-dev/plugin-sdk/storage';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { healthResultCheckpointKey, healthResultProjectionSchema, healthResultSourceSchema } from '@happier-dev/plugins-machine-services/health-results';
import { configuredHealthResultKey, configuredHealthResultsForTrigger, observeConfiguredHealthResults,
    readConfiguredHealthResults, type ConfiguredHealthResultsRead } from './configuredHealthResults';

function checkpoint(id: string, status: 'up' | 'down' = 'up') {
    return { version: 1, value: normalizeStrictJsonValue({
        source: healthResultSourceSchema.parse({ sourceInstanceId: id, subject: { kind: 'environment', environmentId: id } }),
        current: healthResultProjectionSchema.parse({ v: 1,
            members: [{ automationId: id, triggerId: 'trigger', triggerRevision: 1, sourceSelectorId: 'selector' }],
            checks: [{ checkId: 'site', result: { status, observedAt: 1000, evidence: { v: 1,
                items: [{ source: { kind: 'alert', label: 'HTTP' }, author: { kind: 'process' }, text: 'Retained sample' }] } } }],
        }),
    }) } satisfies AccountKvEntry;
}

/** Decoded Account storage is the boundary; projection, selection and observation stay real. */
function storageBoundary(rows: ReadonlyMap<string, AccountKvEntry>) {
    const opened: string[] = [];
    let lists = 0;
    let transactions = 0;
    let failure: Error | undefined;
    let gate: Promise<void> | undefined;
    const noWrite = async (): Promise<never> => { throw new Error('Unexpected health result mutation'); };
    const transaction = { set: noWrite, delete: noWrite,
        async get<TValue extends JsonValue>(key: string) {
            opened.push(key);
            // The external decoded KV boundary implements the SDK's caller-selected value type.
            return (rows.get(key) ?? null) as AccountKvEntry<TValue> | null;
        },
    } satisfies AccountKvTransaction;
    const kv = { ...transaction,
        async list() {
            lists++;
            if (failure) throw failure;
            return { items: [...rows].map(([key, row]) => ({ key, ...row })) };
        },
        async transaction<T>(operation: (snapshot: AccountKvTransaction) => Promise<T>) {
            transactions++;
            await gate;
            if (failure) throw failure;
            return operation(transaction);
        },
    } satisfies AccountKvService;
    return { kv, opened, get lists() { return lists; }, get transactions() { return transactions; },
        hold() { let release!: () => void; gate = new Promise(resolve => { release = resolve; }); return () => { gate = undefined; release(); }; },
        fail(error?: Error) { failure = error; } };
}

describe('configured health result demand', () => {
    it('opens and watches each of 205 progressively published sources once, then follows only changed sources', async () => {
        const ids = Array.from({ length: 205 }, (_, index) => `saved-${index}`);
        const rows = new Map(ids.map(id => [healthResultCheckpointKey(id), checkpoint(id)]));
        const boundary = storageBoundary(rows);
        const controller = new AbortController();
        const published: ConfiguredHealthResultsRead[] = [];
        const listeners = new Map<string, () => void>();
        const watched: string[] = [];
        const unwatched: string[] = [];
        const observer = observeConfiguredHealthResults({ kv: boundary.kv, sourceIds: [], signal: controller.signal,
            subscribe(id, listener) {
                watched.push(id); listeners.set(id, listener);
                return () => { unwatched.push(id); listeners.delete(id); };
            }, publish: value => published.push(value) });
        const page = () => {
            const value = published.at(-1)!;
            if ('kind' in value) throw new Error('Expected selected results');
            return value;
        };
        try {
            for (let size = 1; size <= ids.length; size++) {
                observer.setSourceIds(ids.slice(0, size));
                await vi.waitFor(() => expect(page().results.size).toBe(size), { interval: 1 });
                expect(boundary.opened).toHaveLength(size);
                expect(watched).toHaveLength(size);
            }
            expect(unwatched).toEqual([]);
            expect(boundary.lists).toBe(0);
            const settled = page();
            observer.setSourceIds([...ids].reverse());
            expect(page()).toBe(settled);
            expect(boundary.opened).toHaveLength(205);
            const unchanged = settled.results.get(configuredHealthResultKey(ids[1]!, 'trigger'));
            rows.set(healthResultCheckpointKey(ids[0]!), checkpoint(ids[0]!, 'down'));
            listeners.get(ids[0]!)!();
            await vi.waitFor(() => expect(page()).not.toBe(settled));
            expect(boundary.opened).toHaveLength(206);
            expect(boundary.opened.at(-1)).toBe(healthResultCheckpointKey(ids[0]!));
            expect(page().results.get(configuredHealthResultKey(ids[0]!, 'trigger'))?.state)
                .toMatchObject({ kind: 'available', checks: [{ result: { status: 'down' } }] });
            expect(page().results.get(configuredHealthResultKey(ids[1]!, 'trigger'))).toBe(unchanged);
            const changed = page();
            observer.setSourceIds(ids.slice(1));
            expect(page().results.size).toBe(204);
            expect(page().results.has(configuredHealthResultKey(ids[0]!, 'trigger'))).toBe(false);
            expect(page().results.get(configuredHealthResultKey(ids[1]!, 'trigger'))).toBe(unchanged);
            expect(unwatched).toEqual([ids[0]]);
            expect(boundary.opened).toHaveLength(206);
            observer.setSourceIds(ids);
            await vi.waitFor(() => expect(page().results.size).toBe(205));
            expect(boundary.opened).toHaveLength(207);
            expect(watched).toHaveLength(206);
            expect(changed.results.size).toBe(205);
            controller.abort();
            const count = published.length;
            observer.retry(); observer.setSourceIds(['other-account']);
            await Promise.resolve();
            expect(published).toHaveLength(count);
            expect(listeners.size).toBe(0);
            expect(boundary.opened).toHaveLength(207);
        } finally { controller.abort(); observer.dispose(); }
    });

    it('opens only the demanded saved sources in one snapshot among 1500 unrelated checkpoints', async () => {
        const rows = new Map(Array.from({ length: 1500 }, (_, index) => {
            const id = `unrelated-${index}`;
            return [healthResultCheckpointKey(id), checkpoint(id)] as const;
        }));
        rows.set(healthResultCheckpointKey('saved'), checkpoint('saved', 'down'));
        const boundary = storageBoundary(rows);
        const controller = new AbortController();
        const published: ConfiguredHealthResultsRead[] = [];
        const observation = observeConfiguredHealthResults({ kv: boundary.kv, sourceIds: ['saved', 'saved', 'never-run'],
            signal: controller.signal, subscribe: () => () => {}, publish: value => published.push(value) });
        try {
            await vi.waitFor(() => expect(published).toHaveLength(1));
            const page = published[0]!;
            if ('kind' in page) throw new Error('Expected selected results');
            expect(page.results.size).toBe(1);
            expect(page.results.get(configuredHealthResultKey('saved', 'trigger'))?.state)
                .toMatchObject({ kind: 'available', checks: [{ result: { status: 'down' } }] });
            expect(configuredHealthResultsForTrigger(page, 'never-run', { id: 'trigger', revision: 1, sourceSelectorId: 'selector' }))
                .toEqual({ kind: 'neverObserved' });
            expect(boundary.opened).toEqual([healthResultCheckpointKey('saved'), healthResultCheckpointKey('never-run')]);
            expect(boundary.transactions).toBe(1);
            expect(boundary.lists).toBe(0);
        } finally { controller.abort(); observation.dispose(); }
    });

    it('retires removed sources while additions are in flight and never publishes after Account cancellation', async () => {
        const rows = new Map(['first', 'second', 'third'].map(id => [healthResultCheckpointKey(id), checkpoint(id)]));
        const boundary = storageBoundary(rows);
        const controller = new AbortController();
        const published: ConfiguredHealthResultsRead[] = [];
        const watched = new Set<string>();
        const observer = observeConfiguredHealthResults({ kv: boundary.kv, sourceIds: ['first'], signal: controller.signal,
            subscribe(id) { watched.add(id); return () => { watched.delete(id); }; }, publish: value => published.push(value) });
        try {
            await vi.waitFor(() => expect(published).toHaveLength(1));
            let release = boundary.hold();
            observer.setSourceIds(['first', 'second']);
            expect(published.at(-1)).toMatchObject({ pending: true });
            observer.setSourceIds(['first']);
            expect(watched).toEqual(new Set(['first']));
            release();
            await vi.waitFor(() => expect(boundary.opened).toHaveLength(2));
            const page = published.at(-1)!;
            if ('kind' in page) throw new Error('Expected retained result');
            expect(page.pending).toBeUndefined();
            expect([...page.results.keys()]).toEqual([configuredHealthResultKey('first', 'trigger')]);
            release = boundary.hold();
            observer.setSourceIds(['first', 'third']);
            const publications = published.length;
            controller.abort();
            release();
            await vi.waitFor(() => expect(boundary.opened).toHaveLength(3));
            expect(published).toHaveLength(publications);
            expect(watched.size).toBe(0);
        } finally { controller.abort(); observer.dispose(); }
    });

    it('retains the last good results on refresh failure and retries without publishing loading', async () => {
        const rows = new Map([[healthResultCheckpointKey('saved'), checkpoint('saved', 'down')]]);
        const boundary = storageBoundary(rows);
        const controller = new AbortController();
        const published: ConfiguredHealthResultsRead[] = [];
        let invalidate = () => {};
        const observation = observeConfiguredHealthResults({ kv: boundary.kv, sourceIds: ['saved'], signal: controller.signal,
            subscribe(_id, listener) { invalidate = listener; return () => {}; }, publish: value => published.push(value) });
        try {
            await vi.waitFor(() => expect(published).toHaveLength(1));
            const settled = published[0]!;
            boundary.fail(Object.assign(new Error('Offline'), { code: 'account_data_unavailable' }));
            invalidate();
            await vi.waitFor(() => expect(published).toHaveLength(2));
            const failed = published.at(-1)!;
            expect(failed).toMatchObject({ results: settled && 'results' in settled ? settled.results : undefined,
                refreshError: { code: 'account_data_unavailable' } });
            if ('kind' in failed || 'kind' in settled) throw new Error('Expected retained result pages');
            expect(failed.results).toBe(settled.results);
            boundary.fail();
            observation.retry();
            await vi.waitFor(() => expect(published.at(-1)).toBe(settled));
        } finally { controller.abort(); observation.dispose(); }
    });

    it('keeps a failed source visible when another source refreshes successfully', async () => {
        const rows = new Map(['first', 'second'].map(id => [healthResultCheckpointKey(id), checkpoint(id)]));
        const boundary = storageBoundary(rows);
        const controller = new AbortController();
        const published: ConfiguredHealthResultsRead[] = [];
        const listeners = new Map<string, () => void>();
        const observer = observeConfiguredHealthResults({ kv: boundary.kv, sourceIds: ['first', 'second'], signal: controller.signal,
            subscribe(id, listener) { listeners.set(id, listener); return () => { listeners.delete(id); }; },
            publish: value => published.push(value) });
        try {
            await vi.waitFor(() => expect(published).toHaveLength(1));
            boundary.fail(Object.assign(new Error('Offline'), { code: 'account_data_unavailable' }));
            listeners.get('first')!();
            await vi.waitFor(() => expect(published.at(-1)).toMatchObject({ refreshError: { code: 'account_data_unavailable' } }));
            boundary.fail();
            rows.set(healthResultCheckpointKey('second'), checkpoint('second', 'down'));
            listeners.get('second')!();
            await vi.waitFor(() => {
                const page = published.at(-1)!;
                if ('kind' in page) throw new Error('Expected retained results');
                expect(page.results.get(configuredHealthResultKey('second', 'trigger'))?.state)
                    .toMatchObject({ checks: [{ result: { status: 'down' } }] });
            });
            expect(published.at(-1)).toMatchObject({ refreshError: { code: 'account_data_unavailable' } });
            observer.retry();
            await vi.waitFor(() => expect(published.at(-1)).not.toHaveProperty('refreshError'));
        } finally { controller.abort(); observer.dispose(); }
    });

    it('opens no checkpoints when the presented Checks have no retained source', async () => {
        const boundary = storageBoundary(new Map());
        const page = await readConfiguredHealthResults(boundary.kv, new AbortController().signal, { results: new Map() }, []);
        expect(page.results.size).toBe(0);
        expect(boundary.transactions).toBe(0);
        expect(boundary.lists).toBe(0);
    });
});
