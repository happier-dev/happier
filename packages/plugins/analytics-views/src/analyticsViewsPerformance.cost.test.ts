import { describe, expect, it, vi } from 'vitest';
import type { DatabaseStatementResultV1 } from '@happier-dev/plugin-sdk/database';
import { createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import { projectAnalyticsViewSeries } from './viewSeries.js';
import { analyticsViewDocumentResource } from './viewWidget.js';

const HOUR_MS = 3_600_000;
const queryRef = { ownerAccountId: 'data-owner', rowId: 'hourly-orders-v1', revision: 1 };
const mapping = { periodColumn: 'bucket', measureColumn: 'orders', granularity: 'hour' } as const;

describe('analytics-views performance cost contracts', () => {
    it('rereads a pinned widget once when its saved View changes', async () => {
        let title = 'Orders';
        let publish = (_artifactId: string) => {};
        const reads = vi.fn(async () => ({
            ok: true as const,
            result: {
                title, source: { kind: 'database-query', savedQuery: queryRef },
                result: { ok: true, operation: 'statement.run', results: [] },
            },
        }));
        const context = createTestResourceInvocationContext({
            context: { kind: 'surface', mountInstanceKey: 'board-view', launchInput: { artifactId: 'view-1' } },
            readAction: reads,
            async observeAction(_ref, input, invalidate) {
                const artifactId = typeof input === 'object' && input && 'artifactId' in input ? input.artifactId : undefined;
                publish = (changed) => { if (changed === artifactId) invalidate(); };
                return { dispose() { publish = () => {}; } };
            },
        });
        const resource = analyticsViewDocumentResource.runtime;
        const rereads: Promise<Uint8Array | string>[] = [];
        expect(String(await resource.read(context))).toContain('Orders');
        reads.mockClear();
        const subscription = await resource.observe(() => { rereads.push(Promise.resolve(resource.read(context))); }, context);
        try {
            expect(reads).not.toHaveBeenCalled();
            publish('view-2');
            expect(reads).not.toHaveBeenCalled();
            title = 'Updated orders';
            publish('view-1');
            expect(reads).toHaveBeenCalledTimes(1);
            expect(String(await rereads[0])).toContain('Updated orders');
        } finally { await subscription.dispose(); }
    });

    it('projectAnalyticsViewSeries avoids sort and Date.parse on ordered UTC series while preserving out-of-order exactness', () => {
        const start = Date.UTC(2026, 9, 5, 0, 0, 0);
        const count = 1_000;
        const rows = Array.from({ length: count }, (_, index) => {
            const from = start + index * HOUR_MS;
            return {
                cells: [
                    { type: 'temporal' as const, nativeType: 'timestamp', value: new Date(from).toISOString().replace('T', ' ').slice(0, -1) },
                    { type: 'integer' as const, value: String(index + 1) },
                ],
            };
        });
        const result: DatabaseStatementResultV1 = {
            columns: [
                { name: 'bucket', nativeType: 'timestamp', semanticType: 'temporal' },
                { name: 'orders', nativeType: 'bigint', semanticType: 'integer' },
            ],
            rows,
            completeness: { complete: true },
        };

        const sortSpy = vi.spyOn(Array.prototype, 'sort');
        const parseSpy = vi.spyOn(Date, 'parse');
        let ordered: ReturnType<typeof projectAnalyticsViewSeries>;
        let sortCalls = 0;
        let parseCalls = 0;
        try {
            ordered = projectAnalyticsViewSeries({
                queryRef,
                mapping,
                range: { from: start, to: start + count * HOUR_MS },
                result,
            });
            sortCalls = sortSpy.mock.calls.length;
            parseCalls = parseSpy.mock.calls.length;
        } finally {
            sortSpy.mockRestore();
            parseSpy.mockRestore();
        }

        expect('periods' in ordered && ordered.periods).toHaveLength(count);
        expect(sortCalls).toBe(0);
        expect(parseCalls).toBe(0);

        // Out-of-order input still produces identical ordered output.
        const reversed = projectAnalyticsViewSeries({
            queryRef,
            mapping,
            range: { from: start, to: start + count * HOUR_MS },
            result: { ...result, rows: [...rows].reverse() },
        });
        expect(reversed).toEqual(ordered);
    });

    it('analyticsViewDocumentResource builds bounded table rows without per-row Object.fromEntries or per-row JSON.stringify', async () => {
        const rowCount = 200;
        const colCount = 8;
        const columns = Array.from({ length: colCount }, (_, c) => ({
            name: `col_${c}`,
            nativeType: 'text',
            semanticType: 'text' as const,
        }));
        const measureRead = async (rowCount: number) => {
            const rows = Array.from({ length: rowCount }, (_, r) => ({
                cells: Array.from({ length: colCount }, (_, c) => ({
                    type: 'text' as const,
                    value: `v_${r}_${c}`,
                })),
            }));
            const demand = createTestResourceInvocationContext({
                context: { kind: 'surface', mountInstanceKey: 'board-view', launchInput: { artifactId: 'view-1' } },
                readAction: async () => ({
                    ok: true,
                    result: {
                        title: 'Orders',
                        source: { kind: 'database-query', savedQuery: queryRef },
                        observedAtMs: 1_700_000_000_000,
                        trustStatus: 'verified',
                        result: {
                            ok: true,
                            operation: 'statement.run',
                            results: [{ columns, rows, completeness: { complete: true } }],
                            completeness: { complete: true },
                        },
                    },
                }),
            });
            const fromEntriesSpy = vi.spyOn(Object, 'fromEntries');
            const origStringify = JSON.stringify.bind(JSON);
            let objectStringifyCalls = 0;
            const stringifySpy = vi.spyOn(JSON, 'stringify').mockImplementation((value: unknown, ...rest: unknown[]) => {
                if (value !== null && typeof value === 'object') objectStringifyCalls += 1;
                return origStringify(value, ...(rest as [never?, never?]));
            });
            let payload: unknown;
            let fromEntriesCalls = 0;
            try {
                payload = await analyticsViewDocumentResource.runtime.read(demand);
                fromEntriesCalls = fromEntriesSpy.mock.calls.length;
            } finally {
                fromEntriesSpy.mockRestore();
                stringifySpy.mockRestore();
            }
            return { payload, fromEntriesCalls, objectStringifyCalls };
        };

        // Warm lazy Zod schemas once so measurements isolate steady-state row projection cost.
        await measureRead(1);
        const small = await measureRead(1);
        const large = await measureRead(rowCount);

        const parsed = JSON.parse(String(large.payload)) as {
            root: { children: Array<{ kind: string; data?: { value?: { rows?: Array<Record<string, string>> } } }> };
        };
        const table = parsed.root.children.find((node) => node.kind === 'table');
        expect(table?.data?.value?.rows).toHaveLength(rowCount);
        expect(table?.data?.value?.rows?.[0]).toEqual({
            c0: 'v_0_0', c1: 'v_0_1', c2: 'v_0_2', c3: 'v_0_3',
            c4: 'v_0_4', c5: 'v_0_5', c6: 'v_0_6', c7: 'v_0_7',
        });
        // Row count scaling from 1 -> 200 adds 0 Object.fromEntries and 0 object JSON.stringify calls.
        expect(large.fromEntriesCalls).toBe(0);
        expect(large.fromEntriesCalls - small.fromEntriesCalls).toBe(0);
        expect(large.objectStringifyCalls - small.objectStringifyCalls).toBe(0);
    });
});
