// @vitest-environment jsdom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import type { DatabaseRelationV1 } from '@happier-dev/plugin-sdk/database';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { createWorkbenchInstance, workbenchTargetKey } from '../workbench.js';
import type { WorkbenchClient, WorkbenchLocation } from '../models.js';
import { WorkbenchProvider } from '../hooks.js';
import * as sizes from './sizes.js';
import { WorkbenchRailList } from './WorkbenchRail.js';
import { DatabaseConsole } from './DatabaseConsole.js';
import { TableDirectory } from './TableDirectory.js';
import { StatementsView } from './insights/StatementsView.js';
import * as statementsModule from './insights/statements.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const descriptor = createDatabaseDescriptorV1Fixture();
const targetKey = workbenchTargetKey(descriptor.target);

function makeWorkbench(operation: WorkbenchClient['operation'], historyCount = 0) {
    const location: WorkbenchLocation = {
        targetKey,
        mode: 'overview',
        sort: [],
        columns: [],
        page: { rows: 50, offset: 0 },
        fkTrail: [],
    };
    const history = Array.from({ length: historyCount }, (_, index) => ({
        sql: `SELECT ${index} FROM orders`,
        finishedAt: Date.UTC(2026, 11, 7, 10, index % 60),
        rowCount: String(index + 1),
    }));
    const client: WorkbenchClient = {
        targets: async () => ({ targets: [descriptor], completeness: { complete: true } }),
        access: async () => ({ access: { canRead: true, canWrite: true }, setBy: 'machine', agentAccess: 'read' }),
        subscribeOwnWrites: () => () => {},
        navigate: async () => {},
        openRoot: async () => {},
        setUnsavedChanges: async () => {},
        presentDeviceStorageError: () => {},
        operation,
    };
    return createWorkbenchInstance({
        client,
        scope: {
            kind: 'worktree',
            accountId: 'account',
            installationId: 'installation',
            projectKey: 'project',
            workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'workspace', rootPath: '/project' },
        },
        location,
        selectedTarget: descriptor,
        cataloguePageRows: 50,
        statementRanges: () => [],
        consoleStorage: () => ({ read: async () => ({ sql: 'SELECT 1', history }), write: async () => {} }),
    });
}

async function settle(rounds = 12) {
    for (let i = 0; i < rounds; i += 1) {
        await act(async () => {
            await Promise.resolve();
        });
    }
}

describe('database-workbench Pass 2 UI performance cost contracts', () => {
    it('WorkbenchRailList isolates table selection updates to the 2 affected rows across expanded schemas', async () => {
        const tablesPerSchema = 40;
        const schemas = [{ name: 'public' }, { name: 'analytics' }];
        const relationsFor = (schema: string) =>
            Array.from({ length: tablesPerSchema }, (_, index) => ({
                relation: { schema, name: `${schema}_tbl_${index}` },
                kind: 'table' as const,
                approxRows: String((index + 1) * 100),
            }));

        const instance = makeWorkbench(async (input) => {
            if (input.operation === 'schemas.list') {
                return { ok: true, operation: 'schemas.list', schemas, completeness: { complete: true } };
            }
            if (input.operation === 'relations.list') {
                return {
                    ok: true,
                    operation: 'relations.list',
                    relations: relationsFor(input.schema ?? 'public'),
                    completeness: { complete: true },
                };
            }
            throw new Error(`Unexpected op ${input.operation}`);
        });

        let setSelectedRef: React.Dispatch<React.SetStateAction<{ mode: 'data'; relation: DatabaseRelationV1 }>> | undefined;
        const onOpen = () => {};

        function Harness() {
            const [selected, setSelected] = React.useState<{ mode: 'data'; relation: DatabaseRelationV1 }>({
                mode: 'data',
                relation: { schema: 'public', name: 'public_tbl_0' },
            });
            setSelectedRef = setSelected;
            return createElement(
                WorkbenchProvider,
                { instance, targetKey },
                createElement(WorkbenchRailList, {
                    targetKey,
                    header: null,
                    selected,
                    onOpen,
                    showOverview: true,
                }),
            );
        }

        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'rail-perf', mountNonce: 'rail-perf' },
            authorPlugin: { id: 'happier.database', version: '0.0.0' },
            surface: defineUiSurface(() => createElement(Harness)),
            surfaceContext: createSurfaceContextFixture(),
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        });

        try {
            await settle(16);
            const approxSpy = vi.spyOn(sizes, 'approxRowsLabel');
            await act(async () => {
                setSelectedRef!({ mode: 'data', relation: { schema: 'public', name: 'public_tbl_1' } });
            });
            await settle(4);
            // Before: all 40 tables in public re-render (40 calls). After: only the 2 toggled rows re-render (<= 2 calls).
            expect(approxSpy).toHaveBeenCalledTimes(2);
            approxSpy.mockRestore();
        } finally {
            await fixture.dispose();
        }
    });

    it('DatabaseConsole closed HistoryMenu does zero date/count formatting across console re-renders', async () => {
        const instance = makeWorkbench(async () => {
            throw new Error('no db op expected');
        }, 40);
        await instance.console(targetKey).text.load();

        const localeTimeSpy = vi.spyOn(Date.prototype, 'toLocaleTimeString');
        const formatCountSpy = vi.spyOn(sizes, 'formatCount');

        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'console-perf', mountNonce: 'console-perf' },
            authorPlugin: { id: 'happier.database', version: '0.0.0' },
            surface: defineUiSurface(() =>
                createElement(WorkbenchProvider, { instance, targetKey }, createElement(DatabaseConsole, { targetKey })),
            ),
            surfaceContext: createSurfaceContextFixture(),
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        });

        try {
            await settle(12);
            const consoleController = instance.console(targetKey);
            for (let i = 0; i < 3; i += 1) {
                await act(async () => {
                    consoleController.setMode(i % 2 === 0 ? 'write' : 'read');
                });
                await settle(2);
            }
            // Closed History popover must do 0 toLocaleTimeString and 0 formatCount calls.
            expect(localeTimeSpy).toHaveBeenCalledTimes(0);
            expect(formatCountSpy).toHaveBeenCalledTimes(0);
        } finally {
            localeTimeSpy.mockRestore();
            formatCountSpy.mockRestore();
            await fixture.dispose();
        }
    });

    it('TableDirectory sorts 100 tables with O(N) BigInt parses rather than O(N log N) comparator parses', async () => {
        const tableCount = 100;
        const relations = Array.from({ length: tableCount }, (_, index) => ({
            relation: { schema: 'public', name: `tbl_${index}` },
            kind: 'table' as const,
            estimatedRows: String((index + 1) * 10),
            size: {
                bytes: String(((index * 37) % tableCount + 1) * 1024),
                measurement: 'table_bytes_estimate' as const,
                tableBytes: String(((index * 37) % tableCount + 1) * 512),
                indexBytes: String(((index * 37) % tableCount + 1) * 512),
            },
        }));
        const instance = makeWorkbench(async (input) => {
            if (input.operation === 'schemas.list') {
                return { ok: true, operation: 'schemas.list', schemas: [{ name: 'public' }], completeness: { complete: true } };
            }
            if (input.operation === 'relations.list') {
                return { ok: true, operation: 'relations.list', relations, completeness: { complete: true } };
            }
            throw new Error(`Unexpected op ${input.operation}`);
        });

        const origBigInt = globalThis.BigInt;
        let bigIntCalls = 0;
        const bigIntSpy = vi.spyOn(globalThis, 'BigInt').mockImplementation((value: string | number | bigint | boolean) => {
            bigIntCalls += 1;
            return origBigInt(value);
        });

        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'dir-perf', mountNonce: 'dir-perf' },
            authorPlugin: { id: 'happier.database', version: '0.0.0' },
            surface: defineUiSurface(() =>
                createElement(WorkbenchProvider, { instance, targetKey }, createElement(TableDirectory, { targetKey })),
            ),
            surfaceContext: createSurfaceContextFixture(),
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        });

        try {
            await settle(16);
            // Before: O(N log N) comparator calls BigInt ~1,100+ times. After: O(N) pre-parse = 100 calls.
            expect(bigIntCalls).toBe(tableCount);
        } finally {
            bigIntSpy.mockRestore();
            await fixture.dispose();
        }
    });

    it('StatementsView does not recompute summarizeChanges when parent re-renders with same views', async () => {
        const instance = makeWorkbench(async () => {
            throw new Error('no db op expected');
        });
        const observation: statementsModule.StatementsObservation = {
            v: 1,
            observedAtMs: 1,
            engineId: 'postgresql',
            scope: { database: 'app' },
            intervalBasis: { bindingKey: targetKey, databaseIdentity: 'app', selectionKey: 'statements' },
            status: 'available',
            group: 'statements',
            coverage: { status: 'complete' },
            completeness: { complete: true },
            data: Array.from({ length: 60 }, (_, index) => ({
                key: `stmt-${index}`,
                database: 'app',
                shape: `SELECT * FROM t_${index} WHERE id = $1`,
                calls: String((index + 1) * 10),
                totalTimeMs: (60 - index) * 10,
                rows: String((index + 1) * 5),
                nativeTimeUnit: 'milliseconds' as const,
            })),
        };
        const views = statementsModule.projectStatements(observation, {
            status: 'available',
            fromMs: 0,
            toMs: observation.observedAtMs,
            missingKeys: [],
            rows: observation.data.map(({ key }) => ({
                key,
                calls: '5',
                totalTimeMs: 25,
                meanTimeMs: 5,
                rows: '5',
            })),
        });

        const summarizeSpy = vi.spyOn(statementsModule, 'summarizeChanges');
        let rerenderParent: (() => void) | undefined;

        function Harness() {
            const [, bump] = React.useReducer((v: number) => v + 1, 0);
            rerenderParent = bump;
            return createElement(
                WorkbenchProvider,
                { instance, targetKey },
                createElement(StatementsView, {
                    views,
                    complete: true,
                    loading: false,
                    descriptor,
                    mysqlPreparedStatementsNotice: false,
                }),
            );
        }

        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'stmt-perf', mountNonce: 'stmt-perf' },
            authorPlugin: { id: 'happier.database', version: '0.0.0' },
            surface: defineUiSurface(() => createElement(Harness)),
            surfaceContext: createSurfaceContextFixture(),
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        });

        try {
            await settle(8);
            const baseline = summarizeSpy.mock.calls.length;
            expect(baseline).toBe(1);
            for (let i = 0; i < 4; i += 1) {
                await act(async () => {
                    rerenderParent!();
                });
            }
            // Before: summarizeChanges runs on every render (5 calls). After: memoized on views (1 call).
            expect(summarizeSpy).toHaveBeenCalledTimes(1);
        } finally {
            summarizeSpy.mockRestore();
            await fixture.dispose();
        }
    });
});
