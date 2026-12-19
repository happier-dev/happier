// @vitest-environment jsdom
import * as React from 'react';
import { act, createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import type {
    DatabaseRelationStructureV1,
    DatabaseRowsResultV1,
} from '@happier-dev/plugin-sdk/database';
import {
    createPluginUiTestkit,
    createSurfaceContextFixture,
    type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import * as collectionComponents from '@happier-dev/plugin-ui/components';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import * as hooks from '../hooks.js';
import { WorkbenchProvider } from '../hooks.js';
import type { WorkbenchChange, WorkbenchClient, WorkbenchLocation } from '../models.js';
import { createWorkbenchInstance, workbenchTargetKey } from '../workbench.js';
import * as grid from './grid.js';
import { RelationData } from './RelationData.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const relation = { schema: 'public', name: 'invoices' } as const;
const scope = {
    kind: 'worktree',
    accountId: 'account',
    installationId: 'installation',
    projectKey: 'project',
    workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'workspace', rootPath: '/project' },
} as const;

const descriptor1 = {
    ...createDatabaseDescriptorV1Fixture(),
    access: { canRead: true, canWrite: true },
};
const descriptor2 = descriptor1.target.kind === 'worktree'
    ? {
        ...descriptor1,
        label: 'Replica',
        origin: { label: 'replica' },
        target: {
            ...descriptor1.target,
            source: { kind: 'service' as const, serviceId: 'replica', variable: 'DATABASE_URL' },
        },
    }
    : descriptor1;

const targetKey1 = workbenchTargetKey(descriptor1.target);
const targetKey2 = workbenchTargetKey(descriptor2.target);

function makeTableFixture(rowCount: number, colCount: number, valuePrefix: string) {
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
            c === 0
                ? { type: 'integer' as const, value: String(r + 1) }
                : { type: 'text' as const, value: `${valuePrefix}_${r}_${c}` },
        ),
    }));
    return { columns, structure, rows };
}

async function settle(rounds = 10) {
    for (let i = 0; i < rounds; i += 1) {
        await act(async () => {
            await Promise.resolve();
        });
    }
}

async function waitForCondition<T>(
    check: () => T | null | undefined | false,
    timeoutMs = 5_000,
    description = 'condition',
): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
        await act(async () => {
            await Promise.resolve();
        });
        const result = check();
        if (result) return result;
        if (Date.now() >= deadline) {
            throw new Error(`Timed out after ${timeoutMs}ms waiting for ${description}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

async function commitTextField(columnName: string, nextValue: string) {
    const field = await waitForCondition(
        () => document.querySelector<HTMLInputElement>(`input[aria-label="${columnName}"]`),
        5_000,
        `input[aria-label="${columnName}"]`,
    );
    await act(async () => {
        field.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, nextValue);
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.blur();
    });
    return await waitForCondition(
        () => {
            const current = document.querySelector<HTMLInputElement>(`input[aria-label="${columnName}"]`);
            return current && current.value === nextValue ? current : null;
        },
        5_000,
        `input[aria-label="${columnName}"] to commit value "${nextValue}"`,
    );
}

describe('RowDetail scoped draft & targetKey isolation (mounted React)', () => {
    it('isolates cell edits from RowDetail and untouched RowField siblings while preserving edit, revert, delete, apply, and target switch', async () => {
        const colCount = 8;
        const primaryTable = makeTableFixture(3, colCount, 'val');
        const replicaTable = makeTableFixture(3, colCount, 'rep');

        const location: WorkbenchLocation = {
            targetKey: targetKey1,
            relation,
            mode: 'data',
            sort: [],
            columns: [],
            page: { rows: 50, offset: 0 },
            fkTrail: [],
        };
        const client: WorkbenchClient = {
            targets: async () => ({ targets: [descriptor1, descriptor2], completeness: { complete: true } }),
            access: async () => ({ access: { canRead: true, canWrite: true }, setBy: 'machine', agentAccess: 'read' }),
            subscribeOwnWrites: () => () => {},
            navigate: async () => {},
            openRoot: async () => {},
            setUnsavedChanges: async () => {},
            presentDeviceStorageError: () => {},
            operation: async (input) => {
                const isReplica = workbenchTargetKey(input.target) === targetKey2;
                const table = isReplica ? replicaTable : primaryTable;
                if (input.operation === 'relation.structure') {
                    return { ok: true, operation: 'relation.structure', structure: table.structure };
                }
                if (input.operation === 'rows.read') {
                    return {
                        ok: true,
                        operation: 'rows.read',
                        result: { columns: table.columns, rows: table.rows, completeness: { complete: true } },
                    };
                }
                if (input.operation === 'relations.list') {
                    return { ok: true, operation: 'relations.list', relations: [], completeness: { complete: true } };
                }
                throw new Error(`Unexpected database operation: ${input.operation}`);
            },
        };

        const instance = createWorkbenchInstance({
            client,
            scope,
            location,
            cataloguePageRows: 50,
            statementRanges: () => [],
            consoleStorage: () => ({ read: async () => null, write: async () => {} }),
        });
        await instance.targets(scope).demand();

        const useWorkbenchDraftSpy = vi.spyOn(hooks, 'useWorkbenchDraft');
        const stagedCellSpy = vi.spyOn(hooks, 'useWorkbenchStagedCell');
        const namingColumnIndexSpy = vi.spyOn(grid, 'namingColumnIndex');
        const focusTargetSpy = vi.spyOn(collectionComponents, 'usePluginUiFocusTarget');
        const subscribeGroupSpy = vi.spyOn(instance.drafts, 'subscribeGroup');
        const applyOutcomesSubscribeSpy = vi.spyOn(instance.applyOutcomes, 'subscribe');

        const surfaceRender = defineUiSurface(() =>
            createElement(WorkbenchProvider, { instance }, createElement(RelationData, { relation })),
        );
        let mounted: PluginUiTestkit | undefined;
        try {
            mounted = await createPluginUiTestkit({
                identity: { instanceId: 'row-detail-scoped-draft', mountNonce: 'row-detail-scoped-draft' },
                authorPlugin: { id: 'happier.database', version: '0.0.0' },
                surface: context => surfaceRender(context),
                surfaceContext: createSurfaceContextFixture({
                    mount: {
                        kind: 'destination',
                        destination: { pluginId: 'happier.database', localId: 'database-workbench' },
                        container: 'appPage',
                    },
                    target: { kind: 'app' },
                }),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({ detailsPane: { available: true }, overlays: true }),
                handlers: {
                    executeAction: async () => ({ ok: true }),
                    setUnsavedChanges: async () => {},
                    notify: () => {},
                },
            });

            const loadedRows = await waitForCondition(
                () => {
                    const rows = instance.page(location).get().data?.rows;
                    return rows && rows.length >= 3 ? rows : null;
                },
                5_000,
                'initial relation page rows to load',
            );
            const row0 = loadedRows[0]!;
            const row1 = loadedRows[1]!;
            const reviewKey1 = instance.reviewKey({ targetKey: targetKey1, relation });
            const untouchedColumns = new Set(['id', 'col_2', 'col_3', 'col_4', 'col_5', 'col_6', 'col_7']);

            // 1) Opening RowDetail must NOT subscribe to full relation drafts or applyOutcomes.
            const row1Button = await mounted.findByRole('button', { name: '1' });
            useWorkbenchDraftSpy.mockClear();
            subscribeGroupSpy.mockClear();
            applyOutcomesSubscribeSpy.mockClear();

            await act(async () => {
                await mounted!.press(row1Button);
            });
            const initialCol1Input = await waitForCondition(
                () => document.querySelector<HTMLInputElement>('input[aria-label="col_1"]'),
                5_000,
                'RowDetail input[aria-label="col_1"] to mount',
            );
            expect(initialCol1Input.value).toBe('val_0_1');
            expect(useWorkbenchDraftSpy).toHaveBeenCalledTimes(0);
            expect(subscribeGroupSpy).toHaveBeenCalledTimes(0);
            expect(applyOutcomesSubscribeSpy).toHaveBeenCalledTimes(0);

            // 2) First edit on col_1 of row 0: ONLY edited RowField (col_1) re-renders; 0 untouched RowFields re-render.
            useWorkbenchDraftSpy.mockClear();
            stagedCellSpy.mockClear();
            focusTargetSpy.mockClear();

            const fieldAfterFirstEdit = await commitTextField('col_1', 'val_0_A');
            await waitForCondition(
                () => instance.drafts.changesIn(reviewKey1).length === 1 && document.body.textContent?.includes('Edited'),
                5_000,
                'first edit draft and Edited badge',
            );
            expect(fieldAfterFirstEdit.value).toBe('val_0_A');
            expect(await mounted.getByText('Edited')).toBeTruthy();
            expect(useWorkbenchDraftSpy).toHaveBeenCalledTimes(0);
            expect(focusTargetSpy).toHaveBeenCalledTimes(1);
            const untouchedFirstEditCalls = stagedCellSpy.mock.calls.filter(
                ([, rk, col]) => rk === row0.rowKey && untouchedColumns.has(col),
            );
            expect(untouchedFirstEditCalls).toHaveLength(0);

            // 3) Second edit on col_1 (same width, so RelationData stays idle): 0 RowDetail renders, 0 untouched RowField renders.
            namingColumnIndexSpy.mockClear();
            stagedCellSpy.mockClear();
            focusTargetSpy.mockClear();

            const fieldAfterSecondEdit = await commitTextField('col_1', 'val_0_B');
            await waitForCondition(
                () => {
                    const first = instance.drafts.changesIn(reviewKey1)[0]?.change;
                    return first?.kind === 'update'
                        && first.values[0]?.value.kind === 'value'
                        && first.values[0].value.cell.type === 'text'
                        && first.values[0].value.cell.value === 'val_0_B';
                },
                5_000,
                'second edit draft val_0_B',
            );
            expect(fieldAfterSecondEdit.value).toBe('val_0_B');
            expect(namingColumnIndexSpy).toHaveBeenCalledTimes(0);
            expect(focusTargetSpy).toHaveBeenCalledTimes(1);
            const untouchedSecondEditCalls = stagedCellSpy.mock.calls.filter(
                ([, rk, col]) => rk === row0.rowKey && untouchedColumns.has(col),
            );
            expect(untouchedSecondEditCalls).toHaveLength(0);

            // 4) Staging an edit on a different row (row 1) triggers 0 renders on row 0's RowDetail and 0 RowField renders.
            namingColumnIndexSpy.mockClear();
            stagedCellSpy.mockClear();
            focusTargetSpy.mockClear();

            const otherRowChange: WorkbenchChange = {
                targetKey: targetKey1,
                relation,
                rowKey: row1.rowKey,
                label: 'id 2',
                change: {
                    kind: 'update',
                    key: row1.identity!.key,
                    values: [{ column: 'col_1', value: { kind: 'value', cell: { type: 'text', value: 'val_1_X' } } }],
                    original: [{ column: 'col_1', value: { kind: 'value', cell: { type: 'text', value: 'val_1_1' } } }],
                },
            };
            await act(async () => {
                instance.drafts.stage(instance.draftKey(otherRowChange), otherRowChange);
            });
            await settle(10);
            expect(namingColumnIndexSpy).toHaveBeenCalledTimes(0);
            expect(focusTargetSpy).toHaveBeenCalledTimes(0);
            expect(stagedCellSpy.mock.calls.filter(([, rk]) => rk === row0.rowKey)).toHaveLength(0);

            // Clean up row 1 draft before testing row 0 revert/apply.
            await act(async () => {
                instance.takeBackChanges({ targetKey: targetKey1, relation }, [row1.rowKey]);
            });
            await waitForCondition(
                () => instance.drafts.changesIn(reviewKey1).every((change) => change.rowKey !== row1.rowKey),
                5_000,
                'row 1 draft to be taken back',
            );

            // 5) Reverting col_1 back to its original value takes back the draft cleanly.
            await commitTextField('col_1', 'val_0_1');
            await waitForCondition(
                () => instance.drafts.changesIn(reviewKey1).length === 0 && !document.body.textContent?.includes('Edited'),
                5_000,
                'reverted draft and Edited badge to clear',
            );
            expect(instance.drafts.changesIn(reviewKey1)).toHaveLength(0);
            expect(await mounted.queryByText('Edited')).toBeUndefined();

            // 6) Staging an edit and applying via the canonical apply controller works identically and does not re-render RowDetail via applyOutcomes.
            await commitTextField('col_1', 'val_0_C');
            await waitForCondition(
                () => instance.drafts.changesIn(reviewKey1).length === 1,
                5_000,
                'staged val_0_C draft',
            );
            expect(instance.drafts.changesIn(reviewKey1)).toHaveLength(1);
            const binding = instance.apply(relation, targetKey1);
            const prepared = await binding.controller.prepare({ signal: new AbortController().signal });
            expect(prepared?.input).toMatchObject({
                operation: 'edits.apply',
                target: descriptor1.target,
                relation,
                changes: [
                    expect.objectContaining({
                        kind: 'update',
                        values: [{ column: 'col_1', value: { kind: 'value', cell: { type: 'text', value: 'val_0_C' } } }],
                    }),
                ],
            });
            namingColumnIndexSpy.mockClear();
            await act(async () => {
                binding.controller.onSettled({
                    ok: true,
                    result: { ok: true, operation: 'edits.apply', status: 'committed', inserted: '0', updated: '1', deleted: '0' },
                });
            });
            await waitForCondition(
                () => instance.drafts.changesIn(reviewKey1).length === 0
                    && instance.applyOutcomes.get(reviewKey1)?.kind === 'applied',
                5_000,
                'apply outcome to settle and clear draft',
            );
            expect(instance.drafts.changesIn(reviewKey1)).toHaveLength(0);
            expect(instance.applyOutcomes.get(reviewKey1)).toMatchObject({ kind: 'applied', count: '1' });

            // 7) Delete row button still stages a delete change under targetKey1.
            const deleteRowButton = await mounted.findByRole('button', { name: 'Delete row' });
            await act(async () => {
                await mounted!.press(deleteRowButton);
            });
            await waitForCondition(
                () => instance.drafts.changesIn(reviewKey1).some((change) => change.rowKey === row0.rowKey && change.change.kind === 'delete'),
                5_000,
                'delete row draft to stage',
            );
            expect(instance.drafts.changesIn(reviewKey1)).toEqual([
                expect.objectContaining({
                    targetKey: targetKey1,
                    rowKey: row0.rowKey,
                    change: expect.objectContaining({ kind: 'delete' }),
                }),
            ]);

            // 8) Target switch updates RowDetail so subsequent edits stage under targetKey2 (not stale targetKey1).
            expect(targetKey2).not.toBe(targetKey1);
            await act(async () => {
                await instance.navigate({ targetKey: targetKey2, mode: 'data', relation });
            });
            const replicaCol1Input = await waitForCondition(
                () => {
                    const input = document.querySelector<HTMLInputElement>('input[aria-label="col_1"]');
                    return input?.value === 'rep_0_1' ? input : null;
                },
                5_000,
                'RowDetail input[aria-label="col_1"] to update to rep_0_1 after target switch',
            );
            expect(replicaCol1Input.value).toBe('rep_0_1');

            await commitTextField('col_1', 'rep_0_Z');
            const reviewKey2 = instance.reviewKey({ targetKey: targetKey2, relation });
            await waitForCondition(
                () => instance.drafts.changesIn(reviewKey2).length === 1,
                5_000,
                'replica targetKey2 draft to stage',
            );
            expect(instance.drafts.changesIn(reviewKey2)).toEqual([
                expect.objectContaining({
                    targetKey: targetKey2,
                    rowKey: row0.rowKey,
                    change: expect.objectContaining({
                        kind: 'update',
                        values: [{ column: 'col_1', value: { kind: 'value', cell: { type: 'text', value: 'rep_0_Z' } } }],
                    }),
                }),
            ]);
        } finally {
            applyOutcomesSubscribeSpy.mockRestore();
            subscribeGroupSpy.mockRestore();
            focusTargetSpy.mockRestore();
            namingColumnIndexSpy.mockRestore();
            stagedCellSpy.mockRestore();
            useWorkbenchDraftSpy.mockRestore();
            await mounted?.dispose();
            instance.close();
        }
    });
});
