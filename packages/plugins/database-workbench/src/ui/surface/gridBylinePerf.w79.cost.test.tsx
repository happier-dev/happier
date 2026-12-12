// @vitest-environment jsdom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import type { CollectionAnatomy, PluginTranslate } from '@happier-dev/plugin-ui';
import { createWorkbenchInstance, workbenchTargetKey } from '../workbench.js';
import type { WorkbenchClient, WorkbenchLocation } from '../models.js';
import { WorkbenchProvider, useWorkbenchDraft } from '../hooks.js';
import { useGridAnatomy, type GridColumn, type GridRow } from './grid.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const translate: PluginTranslate = (key, fallback) => fallback ?? key;

describe('Flow #31A Database Workbench grid byline & draft counts performance cost contracts', () => {
    it('useGridAnatomy byline exits early after BYLINE_VALUES (3) on wide tables instead of mapping all trailing columns', async () => {
        const totalColumns = 60;
        const columns: GridColumn[] = [
            { name: 'id', typeLabel: 'bigint', kind: 'number', primaryKey: true },
            ...Array.from({ length: totalColumns - 1 }, (_, idx) => ({
                name: `col_${idx + 1}`,
                typeLabel: 'text',
                kind: 'text' as const,
            })),
        ];

        const rawCells = [
            { type: 'text' as const, value: '42' },
            ...Array.from({ length: totalColumns - 1 }, (_, idx) => ({
                type: 'text' as const,
                value: `val_${idx + 1}`,
            })),
        ];

        let cellReads = 0;
        const trackedCells = new Proxy(rawCells, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop) && Number(prop) >= 1) {
                    cellReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });

        const row: GridRow = { rowKey: 'row-42', cells: trackedCells };
        const content = { rows: [row] };
        let capturedAnatomy: CollectionAnatomy<GridRow> | undefined;

        function Harness() {
            capturedAnatomy = useGridAnatomy(
                columns,
                translate,
                () => null,
                true,
                content,
                'database-data-row',
            );
            return null;
        }

        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        try {
            await act(async () => {
                root.render(createElement(Harness));
            });
            expect(capturedAnatomy).toBeDefined();

            // Reset counter after initial width measurement
            cellReads = 0;
            const phoneByline = capturedAnatomy!.byline!(row, { fieldColumns: false });
            expect(phoneByline).toBe('val_1 · val_2 · val_3');
            // BEFORE: rest.map(...) touched all 59 trailing cells (cellReads >= 59).
            // AFTER: early-exit loop stops after 3 matching cells (cellReads <= 4).
            expect(cellReads).toBeLessThanOrEqual(4);

            // Desktop table layout skips byline completely
            cellReads = 0;
            expect(capturedAnatomy!.byline!(row, { fieldColumns: true })).toBeNull();
            expect(cellReads).toBe(0);
        } finally {
            await act(async () => {
                root.unmount();
            });
            container.remove();
        }
    });

    it('useWorkbenchDraft computes { edits, inserts, removals } in a single pass over staged changes', async () => {
        const descriptor = createDatabaseDescriptorV1Fixture();
        const targetKey = workbenchTargetKey(descriptor.target);
        const relation = { schema: 'public', name: 'orders' };
        const location: WorkbenchLocation = {
            targetKey,
            mode: 'data',
            relation,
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
            saveExport: async () => { throw new Error('unused'); },
            operation: async () => { throw new Error('unused'); },
        };
        const instance = createWorkbenchInstance({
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
            consoleStorage: () => ({ read: async () => ({ sql: '', history: [] }), write: async () => {} }),
        });

        const totalStaged = 90;
        for (let i = 0; i < totalStaged; i += 1) {
            const kind = i % 3 === 0 ? 'update' : i % 3 === 1 ? 'insert' : 'delete';
            const change = kind === 'update'
                ? {
                    targetKey,
                    relation,
                    rowKey: `r-${i}`,
                    change: {
                        kind: 'update' as const,
                        key: [{ column: 'id', value: { type: 'text' as const, value: String(i) } }],
                        original: [{ column: 'status', value: { type: 'text' as const, value: 'open' } }],
                        values: [{ column: 'status', value: { type: 'text' as const, value: 'done' } }],
                    },
                }
                : kind === 'insert'
                    ? {
                        targetKey,
                        relation,
                        rowKey: `r-${i}`,
                        change: {
                            kind: 'insert' as const,
                            values: [{ column: 'status', value: { type: 'text' as const, value: 'new' } }],
                        },
                    }
                    : {
                        targetKey,
                        relation,
                        rowKey: `r-${i}`,
                        change: {
                            kind: 'delete' as const,
                            key: [{ column: 'id', value: { type: 'text' as const, value: String(i) } }],
                        },
                    };
            instance.drafts.stage(instance.draftKey(change), change as never);
        }

        // Wrap changesIn to return a Proxy counting per-index reads during counts computation.
        let indexReads = 0;
        const origChangesIn = instance.drafts.changesIn.bind(instance.drafts);
        let cachedProxy: unknown;
        let cachedUnderlying: unknown;
        instance.drafts.changesIn = ((groupKey: string) => {
            const actual = origChangesIn(groupKey);
            if (actual !== cachedUnderlying) {
                cachedUnderlying = actual;
                cachedProxy = new Proxy(actual, {
                    get(target, prop, receiver) {
                        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
                            indexReads += 1;
                        }
                        return Reflect.get(target, prop, receiver);
                    },
                });
            }
            return cachedProxy as ReturnType<typeof origChangesIn>;
        }) as typeof instance.drafts.changesIn;

        let capturedCounts: { edits: number; inserts: number; removals: number } | undefined;
        function DraftHarness() {
            const draft = useWorkbenchDraft(instance, { targetKey, relation });
            capturedCounts = draft.counts;
            return null;
        }

        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        try {
            indexReads = 0;
            await act(async () => {
                root.render(createElement(WorkbenchProvider, { instance }, createElement(DraftHarness)));
            });
            expect(capturedCounts).toEqual({ edits: 30, inserts: 30, removals: 30 });
            // BEFORE: 3 separate .filter() passes read 3 * 90 = 270 elements.
            // AFTER: 1 single loop reads 90 elements.
            expect(indexReads).toBeLessThanOrEqual(totalStaged);
        } finally {
            await act(async () => {
                root.unmount();
            });
            container.remove();
        }
    });
});
