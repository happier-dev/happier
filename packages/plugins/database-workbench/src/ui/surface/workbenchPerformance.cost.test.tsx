// @vitest-environment jsdom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import {
    DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1,
    DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1,
    databaseActionLocalIdV1,
} from '@happier-dev/database-protocol';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import {
    DatabaseFindingsListResultV1Schema,
    type DatabaseCellV1,
    type DatabaseRelationStructureV1,
    type DatabaseRowsResultV1,
} from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { defineUiSurface, type PluginTranslate } from '@happier-dev/plugin-ui';
import * as collectionComponents from '@happier-dev/plugin-ui/components';
import type { ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import * as hostApiModule from '@happier-dev/plugin-ui/hostApi';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { createWorkbenchInstance, workbenchTargetKey } from '../workbench.js';
import type { WorkbenchClient, WorkbenchLocation } from '../models.js';
import { WorkbenchProvider, useRelationPage, useWorkbenchCellState } from '../hooks.js';
import * as sizes from './sizes.js';
import { useGridAnatomy, type GridColumn, type GridRow } from './grid.js';
import * as relationHeaderModule from './RelationHeader.js';
import * as rowFiltersModule from './RowFilters.js';
import { RelationData } from './RelationData.js';
import { NativeFindings } from './insights/NativeFindings.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const translate: PluginTranslate = (key, fallback, values) => {
    let text = fallback ?? key;
    for (const [k, v] of Object.entries(values ?? {})) text = text.replaceAll(`{${k}}`, String(v));
    return text;
};

const descriptor = createDatabaseDescriptorV1Fixture();
const targetKey = workbenchTargetKey(descriptor.target);
const relation = { schema: 'public', name: 'invoices' };

function makeTableFixture(rowCount: number, colCount: number) {
    const columns: DatabaseRelationStructureV1['columns'] = Array.from({ length: colCount }, (_, c) => ({
        name: c === 0 ? 'id' : `col_${c}`,
        nativeType: c === 0 ? 'bigint' : 'text',
        semanticType: c === 0 ? 'integer' : 'text',
        nullable: false,
        generated: false,
    }));
    const structure: DatabaseRelationStructureV1 = {
        relation,
        kind: 'table',
        columns,
        primaryKey: ['id'],
        foreignKeys: [],
        indexes: [],
        capabilities: [{ operation: 'edits.apply', available: true }],
    };
    const rows: DatabaseRowsResultV1['rows'] = Array.from({ length: rowCount }, (_, r) => ({
        identity: { key: [{ column: 'id', value: { type: 'integer', value: String(r + 1) } }] },
        cells: columns.map((_, c) =>
            c === 0 ? { type: 'integer' as const, value: String(r + 1) } : { type: 'text' as const, value: `val_${r}_${c}` },
        ),
    }));
    return { columns, structure, rows };
}

function makeWorkbench(operation: WorkbenchClient['operation'], mode: WorkbenchLocation['mode'] = 'data') {
    const location: WorkbenchLocation = {
        targetKey,
        ...(mode === 'data' ? { relation } : {}),
        mode,
        sort: [],
        columns: [],
        page: { rows: 50, offset: 0 },
        fkTrail: [],
    };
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
    return {
        location,
        instance: createWorkbenchInstance({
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
            consoleStorage: () => ({ read: async () => null, write: async () => {} }),
        }),
    };
}

async function settle(rounds = 12) {
    for (let i = 0; i < rounds; i += 1) {
        await act(async () => {
            await Promise.resolve();
        });
    }
}

describe('Database Workbench UI render & measurement cost contracts', () => {
    it('short-circuits useGridAnatomy column width measurement on header-dominated and width-saturated columns', async () => {
        const rowCount = 2000;
        const columns: GridColumn[] = [
            // Header = max(19, 7) * 6.6 + 12 = 137.4 >= bool.max (72) -> 0 rows should ever be read.
            { name: 'is_currently_active', typeLabel: 'boolean', kind: 'bool' },
            // text.max = 320 -> 40 chars saturates immediately on row 0.
            { name: 'bio', typeLabel: 'text', kind: 'text' },
            // integer non-identifier: small numbers <= floor should skip countLabel / Intl.NumberFormat.
            { name: 'qty', typeLabel: 'integer', kind: 'number' },
        ];

        let boolCellReads = 0;
        let textCellReads = 0;
        let qtyCellReads = 0;

        const rows: GridRow[] = Array.from({ length: rowCount }, (_, r) => {
            const cells: DatabaseCellV1[] = [
                { type: 'boolean', value: r % 2 === 0 },
                { type: 'text', value: r === 0 ? 'x'.repeat(60) : `short-${r}` },
                { type: 'integer', value: String(r % 50) },
            ];
            const proxyCells = new Proxy(cells, {
                get(target, prop, receiver) {
                    if (prop === '0') boolCellReads += 1;
                    else if (prop === '1') textCellReads += 1;
                    else if (prop === '2') qtyCellReads += 1;
                    return Reflect.get(target, prop, receiver);
                },
            });
            return { rowKey: String(r), cells: proxyCells };
        });

        const countLabelSpy = vi.spyOn(sizes, 'countLabel');
        let capturedAnatomy: ReturnType<typeof useGridAnatomy<GridRow, GridColumn>> | undefined;
        const renderCell = () => null;
        function Probe() {
            capturedAnatomy = useGridAnatomy(columns, translate, renderCell, false, { rows });
            return null;
        }

        const root = createRoot(document.createElement('div'));
        try {
            await act(async () => root.render(createElement(Probe)));

            // Exact bit-for-bit widths preserved:
            expect(capturedAnatomy!.titleMinWidth).toBe(138);
            expect(capturedAnatomy!.fields?.[0]?.minWidth).toBe(320);
            expect(capturedAnatomy!.fields?.[1]?.minWidth).toBe(59);

            // Cost contracts:
            expect(boolCellReads).toBe(0);
            expect(textCellReads).toBe(1);
            expect(countLabelSpy).toHaveBeenCalledTimes(0);
            expect(qtyCellReads).toBe(rowCount);
        } finally {
            countLabelSpy.mockRestore();
            await act(async () => root.unmount());
        }
    });

    it('avoids redundant cellState calls and per-cell location subscriptions during cell rendering', async () => {
        const { columns, structure, rows } = makeTableFixture(30, 8);
        const { location, instance } = makeWorkbench(async (input) => {
            if (input.operation === 'relation.structure') return { ok: true, operation: 'relation.structure', structure };
            if (input.operation === 'rows.read') {
                return { ok: true, operation: 'rows.read', result: { columns, rows, completeness: { complete: true } } };
            }
            if (input.operation === 'relations.list') {
                return { ok: true, operation: 'relations.list', relations: [], completeness: { complete: true } };
            }
            throw new Error(`unexpected ${input.operation}`);
        });

        const cellStateSpy = vi.spyOn(instance, 'cellState');
        const localSubscribeSpy = vi.spyOn(instance.local, 'subscribe');

        function CellProbe({ rowKey, column }: { rowKey: string; column: string }) {
            const state = useWorkbenchCellState(rowKey, column);
            return createElement('span', {}, state.kind);
        }
        function GridProbe() {
            const page = useRelationPage(location);
            return createElement('div', {}, page.rows.flatMap(row =>
                page.columns.map(col => createElement(CellProbe, { key: `${row.rowKey}:${col.name}`, rowKey: row.rowKey, column: col.name })),
            ));
        }

        const gridSurfaceRender = defineUiSurface(() => createElement(WorkbenchProvider, { instance }, createElement(GridProbe)));
        const surfaceRender = defineUiSurface(() => createElement(WorkbenchProvider, { instance }, createElement(RelationData, { relation })));
        let gridMounted: PluginUiTestkit | undefined;
        let mounted: PluginUiTestkit | undefined;
        try {
            gridMounted = await createPluginUiTestkit({
                identity: { instanceId: 'cell-probe-cost', mountNonce: 'cell-probe-cost' },
                authorPlugin: { id: 'happier.database', version: '0.0.0' },
                surface: context => gridSurfaceRender(context),
                surfaceContext: createSurfaceContextFixture({
                    mount: { kind: 'destination', destination: { pluginId: 'happier.database', localId: 'database-workbench' }, container: 'appPage' },
                    target: { kind: 'app' },
                }),
                adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: {
                    executeAction: async () => ({ ok: true }),
                    setUnsavedChanges: async () => {},
                    notify: () => {},
                },
            });
            await settle();
            // Cost contract: useWorkbenchCellState computes state directly from the subscribed draft row without re-calling instance.cellState.
            expect(cellStateSpy).toHaveBeenCalledTimes(0);

            // Mount RelationData: 30 rows x 8 cols = 240 cells must NOT subscribe individually to instance.local('location').
            localSubscribeSpy.mockClear();
            mounted = await createPluginUiTestkit({
                identity: { instanceId: 'cell-sub-cost', mountNonce: 'cell-sub-cost' },
                authorPlugin: { id: 'happier.database', version: '0.0.0' },
                surface: context => surfaceRender(context),
                surfaceContext: createSurfaceContextFixture({
                    mount: { kind: 'destination', destination: { pluginId: 'happier.database', localId: 'database-workbench' }, container: 'appPage' },
                    target: { kind: 'app' },
                }),
                adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: {
                    executeAction: async () => ({ ok: true }),
                    setUnsavedChanges: async () => {},
                    notify: () => {},
                },
            });
            await settle();
            // 30 rows x 8 cols = 240 cells; only RelationData / RelationHeader / etc. (~3-8) should subscribe to location, never 240+ cells!
            expect(localSubscribeSpy.mock.calls.length).toBeLessThan(15);
        } finally {
            await mounted?.dispose();
            await gridMounted?.dispose();
            instance.close();
        }
    });

    it('keeps RelationHeader, RowFilters, and Collection isolated from RowsExport selection & popover toggles', async () => {
        const { columns, structure, rows } = makeTableFixture(25, 6);
        const { instance } = makeWorkbench(async (input) => {
            if (input.operation === 'relation.structure') return { ok: true, operation: 'relation.structure', structure };
            if (input.operation === 'rows.read') {
                return { ok: true, operation: 'rows.read', result: { columns, rows, completeness: { complete: true } } };
            }
            if (input.operation === 'relations.list') {
                return { ok: true, operation: 'relations.list', relations: [], completeness: { complete: true } };
            }
            throw new Error(`unexpected ${input.operation}`);
        });

        let capturedStore: ListMultiSelectionStore | undefined;
        let collectionRenders = 0;
        let headerRenders = 0;
        let filterRenders = 0;
        const originalSelectionHook = collectionComponents.useListMultiSelectionController;
        const selectionSpy = vi.spyOn(collectionComponents, 'useListMultiSelectionController').mockImplementation((...args) => {
            const store = originalSelectionHook(...args);
            capturedStore = store;
            return store;
        });
        const originalCollection = collectionComponents.Collection;
        const collectionSpy = vi.spyOn(collectionComponents, 'Collection').mockImplementation(((props: unknown) => {
            collectionRenders += 1;
            return (originalCollection as (p: unknown) => React.ReactNode)(props);
        }) as typeof collectionComponents.Collection);
        const originalHeader = relationHeaderModule.RelationHeader;
        const headerSpy = vi.spyOn(relationHeaderModule, 'RelationHeader').mockImplementation(((props: unknown) => {
            headerRenders += 1;
            return (originalHeader as (p: unknown) => React.ReactNode)(props);
        }) as typeof relationHeaderModule.RelationHeader);
        const originalFilters = rowFiltersModule.RowFilters;
        const filtersSpy = vi.spyOn(rowFiltersModule, 'RowFilters').mockImplementation(((props: unknown) => {
            filterRenders += 1;
            return (originalFilters as (p: unknown) => React.ReactNode)(props);
        }) as typeof rowFiltersModule.RowFilters);

        const surfaceRender = defineUiSurface(() => createElement(WorkbenchProvider, { instance }, createElement(RelationData, { relation })));
        let mounted: PluginUiTestkit | undefined;
        try {
            mounted = await createPluginUiTestkit({
                identity: { instanceId: 'export-select-cost', mountNonce: 'export-select-cost' },
                authorPlugin: { id: 'happier.database', version: '0.0.0' },
                surface: context => surfaceRender(context),
                surfaceContext: createSurfaceContextFixture({
                    mount: { kind: 'destination', destination: { pluginId: 'happier.database', localId: 'database-workbench' }, container: 'appPage' },
                    target: { kind: 'app' },
                }),
                adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: {
                    executeAction: async () => ({ ok: true }),
                    setUnsavedChanges: async () => {},
                    notify: () => {},
                },
            });
            await settle();
            expect(capturedStore).toBeDefined();
            const settledHeaderRenders = headerRenders;
            const settledFilterRenders = filterRenders;

            // 1) Toggle 5 row selection checkboxes: RelationHeader & RowFilters must NOT re-render (were 5x each).
            for (let i = 0; i < 5; i += 1) {
                await act(async () => {
                    capturedStore!.toggle(JSON.stringify([{ column: 'id', value: { type: 'integer', value: String(i + 1) } }]));
                });
            }
            expect(headerRenders - settledHeaderRenders).toBe(0);
            expect(filterRenders - settledFilterRenders).toBe(0);

            // 2) Open Export popover from the selection bar and toggle format: Collection & RelationHeader must NOT re-render.
            const beforeExportCollectionRenders = collectionRenders;
            const exportButton = (await mounted.getAllByRole('button')).find(btn => btn.name?.includes('Export'));
            expect(exportButton).toBeDefined();
            await mounted.press(exportButton!);
            await settle(5);
            expect(collectionRenders - beforeExportCollectionRenders).toBe(0);
            expect(headerRenders - settledHeaderRenders).toBe(0);
        } finally {
            filtersSpy.mockRestore();
            headerSpy.mockRestore();
            collectionSpy.mockRestore();
            selectionSpy.mockRestore();
            await mounted?.dispose();
            instance.close();
        }
    });

    it('memoizes DatabaseFindingsListResultV1Schema parsing across finding clicks in NativeFindings', async () => {
        const findingCount = 20;
        let rawFindingsPropertyReads = 0;
        let listActionCalls = 0;
        const rawFindings = Array.from({ length: findingCount }, (_, i) => ({
            recordKey: `stmt-${i}`,
            normalizedShape: `SELECT "fixture_${i}"`,
            reason: 'slow',
            dismissalKey: `${String(i).padStart(4, '0')}${'A'.repeat(39)}`,
            summary: { records: 1, calls: String(i + 10), totalTimeMs: 50, rows: '10' },
        }));
        const observation = {
            v: 1 as const,
            sourceRef: { pluginId: 'happier.database', localId: databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1) },
            sourceScope: { serverId: 'home', machineId: 'machine' },
            evidenceIdentity: 'ev-1',
            kind: 'statements' as const,
            observedWindow: { fromMs: 1000, toMs: 2000 },
            coverage: { status: 'complete' as const },
            summary: { records: findingCount, calls: '300', totalTimeMs: 1500, rows: '300' },
        };
        const findingsResponse = projectNativeJsonValueForTransport(
            DatabaseFindingsListResultV1Schema.parse({ ok: true, observation, findings: rawFindings, completeness: { complete: true } }),
        );
        const detailResponse = (recordKey: string) => projectNativeJsonValueForTransport({
            ok: true as const,
            finding: {
                ...observation,
                target: descriptor.target,
                normalizedShape: `SELECT ${recordKey}`,
                verification: {
                    read: {
                        kind: 'stats.read' as const,
                        group: 'statements' as const,
                        selection: { page: { rows: 50, offset: 0 }, order: 'totalTime' as const, statementKey: recordKey },
                    },
                    basis: { bindingKey: 'b', databaseIdentity: 'db', selectionKey: 's' },
                },
            },
        });

        // The list reads what `execute` resolves to, so the count is taken on that answer.
        type Execute = ReturnType<typeof hostApiModule.useExecutePluginAction>['execute'];
        const countedExecutes = new WeakMap<Execute, Execute>();
        let countedAnswers = 0;
        const counted = (execute: Execute): Execute => {
            const known = countedExecutes.get(execute);
            if (known) return known;
            const wrapped = (async (...args: Parameters<Execute>) => {
                const execution = await execute(...args);
                if (execution.status !== 'success' || !execution.result || typeof execution.result !== 'object'
                    || !('findings' in execution.result)) return execution;
                const source = execution.result as unknown as { findings: unknown[] };
                countedAnswers += 1;
                const findings = new Proxy(source.findings, {
                    get(target, prop, receiver) {
                        if (prop === '0') rawFindingsPropertyReads += 1;
                        return Reflect.get(target, prop, receiver);
                    },
                    // The schema copies plain JSON through descriptors, so a parse shows up here.
                    getOwnPropertyDescriptor(target, prop) {
                        if (prop === '0') rawFindingsPropertyReads += 1;
                        return Reflect.getOwnPropertyDescriptor(target, prop);
                    },
                });
                return { ...execution, result: { ...source, findings } };
            }) as Execute;
            countedExecutes.set(execute, wrapped);
            return wrapped;
        };
        const originalUseExecute = hostApiModule.useExecutePluginAction;
        const execSpy = vi.spyOn(hostApiModule, 'useExecutePluginAction').mockImplementation(((...args: Parameters<typeof originalUseExecute>) => {
            const controller = originalUseExecute(...args);
            return { ...controller, execute: counted(controller.execute) };
        }) as typeof hostApiModule.useExecutePluginAction);

        const { instance } = makeWorkbench(async () => { throw new Error('unused'); }, 'insights');
        const surfaceRender = defineUiSurface(() =>
            createElement(WorkbenchProvider, { instance },
                createElement(NativeFindings, { target: descriptor.target, targetKey }),
            ),
        );
        let mounted: PluginUiTestkit | undefined;
        try {
            mounted = await createPluginUiTestkit({
                identity: { instanceId: 'findings-parse-cost', mountNonce: 'findings-parse-cost' },
                authorPlugin: { id: 'happier.database', version: '0.0.0' },
                surface: context => surfaceRender({ ...context, activity: { active: true } }),
                surfaceContext: createSurfaceContextFixture({
                    mount: { kind: 'destination', destination: { pluginId: 'happier.database', localId: 'database-workbench' }, container: 'appPage' },
                    target: { kind: 'app' },
                }),
                adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: {
                    executeAction: async (request) => {
                        const action = typeof request.action === 'string' ? request.action : request.action.localId;
                        if (action === databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1)) {
                            listActionCalls += 1;
                            return findingsResponse;
                        }
                        if (action === databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1)) {
                            const key = (request.input as { recordKey?: string }).recordKey ?? 'stmt-0';
                            return detailResponse(key);
                        }
                        return { ok: true };
                    },
                    setUnsavedChanges: async () => {},
                    notify: () => {},
                },
            });
            await settle(20);
            expect(listActionCalls).toBe(1);
            expect(countedAnswers).toBe(1);
            const settledReads = rawFindingsPropertyReads;
            expect(settledReads).toBeGreaterThanOrEqual(1);
            expect(settledReads).toBeLessThanOrEqual(3);

            const names = (await mounted.getAllByRole('button')).map(el => el.name ?? '').filter(name => name.startsWith('SELECT'));
            expect(names.length).toBeGreaterThanOrEqual(6);
            for (const name of names.slice(0, 6)) {
                // A finding opens over its list at this width; its Back names the list.
                await mounted.press(await mounted.getByRole('button', { name }));
                await settle(6);
                await mounted.press(await mounted.getByRole('button', { name: 'Findings' }));
                await settle(6);
            }

            // Cost contract: clicking 6 findings must NOT re-parse execution.result with Zod (0 extra reads vs 6+ before).
            expect(rawFindingsPropertyReads - settledReads).toBe(0);
        } finally {
            execSpy.mockRestore();
            await mounted?.dispose();
            instance.close();
        }
    });
});
