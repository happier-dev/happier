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
            if (failure) throw failure;
            return operation(transaction);
        },
    } satisfies AccountKvService;
    return { kv, opened, get lists() { return lists; }, get transactions() { return transactions; },
        fail(error?: Error) { failure = error; } };
}

describe('configured health result demand', () => {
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

    it('retains the last good results on refresh failure and retries without publishing loading', async () => {
        const rows = new Map([[healthResultCheckpointKey('saved'), checkpoint('saved', 'down')]]);
        const boundary = storageBoundary(rows);
        const controller = new AbortController();
        const published: ConfiguredHealthResultsRead[] = [];
        let invalidate = () => {};
        const observation = observeConfiguredHealthResults({ kv: boundary.kv, sourceIds: ['saved'], signal: controller.signal,
            subscribe(listener) { invalidate = listener; return () => {}; }, publish: value => published.push(value) });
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
            invalidate();
            await vi.waitFor(() => expect(published.at(-1)).toBe(settled));
        } finally { controller.abort(); observation.dispose(); }
    });

    it('opens no checkpoints when the presented Checks have no retained source', async () => {
        const boundary = storageBoundary(new Map());
        const page = await readConfiguredHealthResults(boundary.kv, new AbortController().signal, { results: new Map() }, []);
        expect(page.results.size).toBe(0);
        expect(boundary.transactions).toBe(0);
        expect(boundary.lists).toBe(0);
    });
});
