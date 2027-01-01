import { describe, expect, it, vi } from 'vitest';
import { parseQualifiedPluginActionId, type ActionsService } from '@happier-dev/plugin-sdk/actions';
import {
    TELEMETRY_ANALYTICS_SCHEMAS_V1, TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1, TELEMETRY_EVENTS_TREND_ACTION_ID_V1,
    type DatabaseStatementResultV1,
} from '@happier-dev/plugin-sdk/database';
import { createPluginTestkit, createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ANALYTICS_VIEW_ACTION_IDS } from './actionIds.js';
import { plugin } from './manifest.js';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from './viewArtifact.js';
import { projectAnalyticsViewSeries } from './viewSeries.js';
import { localizeAnalyticsViewData } from './viewPage.js';
import { readAnalyticsView } from './viewStorage.js';
import { analyticsViewDocumentResource } from './viewWidget.js';

const HOUR_MS = 3_600_000;
const queryRef = { ownerAccountId: 'data-owner', rowId: 'hourly-orders-v1', revision: 1 };
const mapping = { periodColumn: 'bucket', measureColumn: 'orders', granularity: 'hour' } as const;

describe('analytics-views performance cost contracts', () => {
    it.each(['trend', 'breakdown'] as const)('projects a collector %s without rereading unconsumed result fields', async operation => {
        const machineId = 'collector-machine';
        const input = { serverId: 'home', environmentId: 'prod', since: 0, until: HOUR_MS };
        const query = operation === 'trend'
            ? { operation, input: { ...input, bucketMs: HOUR_MS } }
            : { operation, input: { ...input, dimension: { kind: 'service' }, limit: 10 } };
        const actionRef = parseQualifiedPluginActionId(operation === 'trend'
            ? TELEMETRY_EVENTS_TREND_ACTION_ID_V1 : TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1);
        const artifactId = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
        let unusedFieldReads = 0;
        function trackUnusedMeasure<Row extends { uniqueActors: number | null }>(row: Row): Row {
            return new Proxy(row, { getOwnPropertyDescriptor(target, key) {
                if (key === 'uniqueActors') unusedFieldReads += 1;
                return Reflect.getOwnPropertyDescriptor(target, key);
            } });
        }
        const execute = async (action: unknown, operand: unknown, options?: { machineId?: string }) => {
            if (action === 'artifact.get') return ArtifactActionOutputSchemasV1['artifact.get'].parse({ artifact: {
                artifactId, ownerAccountId: 'viewer', access: 'owner', publicAudience: 'none',
                revision: { headerVersion: 1, bodyVersion: 1 },
                header: { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title: 'Events' },
                body: JSON.stringify({ v: 1, source: { kind: 'product-analytics', collectorMachineId: machineId, query },
                    presentation: { kind: 'chart', measure: 'events' } }),
                seq: 1, createdAt: 1, updatedAt: 1,
            } });
            expect(action).toEqual(actionRef);
            expect(operand).toEqual(query.input);
            expect(options?.machineId).toBe(machineId);
            // The collector validates the result before the Actions service settles it for Analytics Views.
            if (operation === 'trend') {
                const result = TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.result.parse({
                    totalEvents: 10, uniqueActors: 8, buckets: [{ at: 0, events: 10, uniqueActors: 8 }],
                });
                return { ...result, buckets: result.buckets.map(trackUnusedMeasure) };
            }
            const result = TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.result.parse({
                rows: [{ key: 'api', events: 10, uniqueActors: 8 }], hasMore: false,
            });
            return { ...result, rows: result.rows.map(trackUnusedMeasure) };
        };
        const unavailable = () => { throw new Error('Unexercised Actions service boundary'); };
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
        try {
            await expect(kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.read, { artifactId, range: { from: input.since, to: input.until } }, {
                requesterAccount: { accountId: 'viewer' },
                services: { actions: {
                    execute: execute as ActionsService['execute'], observe: unavailable,
                    executeAdmittedTargetedOperation: unavailable, observeAdmittedTargetedOperation: unavailable,
                    executeWithExecutionOrigin: unavailable, executeAdmittedTargetedOperationWithExecutionOrigin: unavailable,
                } },
            })).resolves.toMatchObject({ chart: {
                style: operation === 'trend' ? 'line' : 'bar',
                rows: [{ key: operation === 'trend' ? new Date(0).toISOString() : 'api', value: 10, partial: false }],
                hasMore: false,
            } });
            expect(unusedFieldReads).toBe(0);
        } finally {
            await kit.dispose();
        }
    });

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

    it('coalesces concurrent readAnalyticsView calls for the same requester and artifactId (2W -> W) without cross-account sharing', async () => {
        const artifactIds = [
            '11111111-1111-4111-8111-111111111111',
            '22222222-2222-4222-8222-222222222222',
            '33333333-3333-4333-8333-333333333333',
        ];
        let artifactGetCalls = 0;
        const makeContext = (accountId: string) => ({
            signal: new AbortController().signal,
            requesterAccount: { accountId },
            services: {
                actions: {
                    execute: (async (action: unknown, operand: { artifactId: string }) => {
                        expect(action).toBe('artifact.get');
                        artifactGetCalls += 1;
                        await new Promise(resolve => setTimeout(resolve, 10));
                        return ArtifactActionOutputSchemasV1['artifact.get'].parse({
                            artifact: {
                                artifactId: operand.artifactId,
                                ownerAccountId: accountId,
                                access: 'owner',
                                publicAudience: 'none',
                                revision: { headerVersion: 1, bodyVersion: 1 },
                                header: { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title: `View ${operand.artifactId}` },
                                body: JSON.stringify({
                                    v: 1,
                                    source: { kind: 'database-query', savedQuery: queryRef },
                                    presentation: { kind: 'table' },
                                }),
                                seq: 1,
                                createdAt: 1,
                                updatedAt: 1,
                            },
                        });
                    }) as ActionsService['execute'],
                },
            },
        });

        // Simulate Board opening W=3 widgets where observe + read overlap concurrently for the same requester.
        await Promise.all(artifactIds.flatMap(id => [
            readAnalyticsView(makeContext('viewer-a'), id),
            readAnalyticsView(makeContext('viewer-a'), id),
        ]));
        expect(artifactGetCalls).toBe(3);

        // Distinct requesters never share an in-flight artifact.get.
        artifactGetCalls = 0;
        await Promise.all([
            readAnalyticsView(makeContext('viewer-a'), artifactIds[0]),
            readAnalyticsView(makeContext('viewer-b'), artifactIds[0]),
        ]);
        expect(artifactGetCalls).toBe(2);
    });

    it('keeps a View loading for one surface when the surface that asked first closes', async () => {
        const artifactId = '11111111-1111-4111-8111-111111111111';
        let artifactGetCalls = 0;
        const context = (signal: AbortSignal) => ({
            signal, requesterAccount: { accountId: 'viewer' },
            services: { actions: { execute: (async (_action: unknown, _operand: unknown, options: { signal: AbortSignal }) => {
                artifactGetCalls += 1;
                await new Promise(resolve => setTimeout(resolve, 10));
                options.signal.throwIfAborted();
                return ArtifactActionOutputSchemasV1['artifact.get'].parse({ artifact: {
                    artifactId, ownerAccountId: 'viewer', access: 'owner', publicAudience: 'none',
                    revision: { headerVersion: 1, bodyVersion: 1 },
                    header: { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title: 'View' },
                    body: JSON.stringify({ v: 1, source: { kind: 'database-query', savedQuery: queryRef }, presentation: { kind: 'table' } }),
                    seq: 1, createdAt: 1, updatedAt: 1,
                } });
            }) as ActionsService['execute'] } },
        });
        const closing = new AbortController();
        const reads = Promise.allSettled([closing, new AbortController(), new AbortController()]
            .map(({ signal }) => readAnalyticsView(context(signal), artifactId)));
        closing.abort();

        expect((await reads).map(read => read.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
        // The two that stay share one new read.
        expect(artifactGetCalls).toBe(2);
    });

    it('localizeAnalyticsViewData short-circuits non-day columns while preserving nulls, locales, and cross-page years', () => {
        const makeTable = (rowCount: number, withNext = false) => {
            let nonDayReads = 0;
            const rows = Array.from({ length: rowCount }, (_, i) => {
                const raw = {
                    day: i === 0 || i === 2 ? 'NULL' : i % 2 === 1 ? '2026-02-10T00:00:00Z' : '2026-01-05',
                    crossYearDay: i === 0 ? '2025-12-31' : '2026-01-02',
                    lateNonDay: i === 0 ? '2026-01-01' : 'not-a-day',
                    allNull: 'NULL',
                    metric: 100 + i,
                    label: `row-${i}`,
                };
                return new Proxy(raw, {
                    get(target, prop, receiver) {
                        if (prop === 'metric' || prop === 'label') nonDayReads += 1;
                        return Reflect.get(target, prop, receiver);
                    },
                });
            });
            const node = {
                kind: 'table',
                ...(withNext ? { next: 'cursor-2' } : {}),
                data: { value: { rows } },
            };
            return { node, getNonDayReads: () => nonDayReads };
        };

        const t = ((_key: string, fallback: string) => fallback) as Parameters<typeof localizeAnalyticsViewData>[2];

        // Non-day table (no day columns): exactly 1 probe per non-day column, O(1) independent of row count.
        const makeNonDayOnlyTable = (rowCount: number) => {
            let reads = 0;
            const rows = Array.from({ length: rowCount }, (_, i) => new Proxy(
                { metric: 100 + i, label: `row-${i}` },
                {
                    get(target, prop, receiver) {
                        if (prop === 'metric' || prop === 'label') reads += 1;
                        return Reflect.get(target, prop, receiver);
                    },
                },
            ));
            const node = { kind: 'table', data: { value: { rows } } };
            localizeAnalyticsViewData([node], 'en-US', t, false);
            return reads;
        };
        const smallReads = makeNonDayOnlyTable(5);
        const largeReads = makeNonDayOnlyTable(100);
        expect(smallReads).toBe(2);
        expect(largeReads).toBe(2);
        expect(largeReads - smallReads).toBe(0);

        // Behavioral parity: leading & interspersed NULL preserved, late-failing non-day stays raw,
        // single-year omits year unless continues/next, multi-year includes year.
        const singlePage = makeTable(4, false);
        const [formattedSingle] = localizeAnalyticsViewData([singlePage.node], 'en-US', t, false) as Array<{
            data: { value: { rows: Array<Record<string, unknown>> } };
        }>;
        // Mixed table: Pass 1 reads 1 cell per non-day col (2) + Pass 2 reads each row once (2 * 4 = 8) = 10.
        expect(singlePage.getNonDayReads()).toBe(10);
        expect(formattedSingle!.data.value.rows[0]!.day).toBe('NULL');
        expect(formattedSingle!.data.value.rows[1]!.day).toBe('Feb 10');
        expect(formattedSingle!.data.value.rows[2]!.day).toBe('NULL');
        expect(formattedSingle!.data.value.rows[3]!.day).toBe('Feb 10');
        expect(formattedSingle!.data.value.rows[0]!.allNull).toBe('NULL');
        expect(formattedSingle!.data.value.rows[0]!.lateNonDay).toBe('2026-01-01');
        expect(formattedSingle!.data.value.rows[1]!.lateNonDay).toBe('not-a-day');
        expect(formattedSingle!.data.value.rows[0]!.crossYearDay).toBe('Dec 31, 2025');
        expect(formattedSingle!.data.value.rows[1]!.crossYearDay).toBe('Jan 2, 2026');
        expect(formattedSingle!.data.value.rows[1]!.label).toBe('row-1');

        // Across pages (`continues: true` or `table.next !== undefined`), single-year day columns still include the year.
        const paged = makeTable(4, true);
        const [formattedPaged] = localizeAnalyticsViewData([paged.node], 'en-US', t, false) as Array<{
            data: { value: { rows: Array<Record<string, unknown>> } };
        }>;
        expect(formattedPaged!.data.value.rows[1]!.day).toBe('Feb 10, 2026');

        const continued = makeTable(4, false);
        const [formattedContinued] = localizeAnalyticsViewData([continued.node], 'fr-FR', t, true) as Array<{
            data: { value: { rows: Array<Record<string, unknown>> } };
        }>;
        expect(String(formattedContinued!.data.value.rows[1]!.day)).toContain('2026');
    });
});
