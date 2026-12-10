import { describe, expect, it } from 'vitest';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import type { DatabaseRelationStructureV1, DatabaseRowsResultV1, DatabaseNamedCellV1 } from '@happier-dev/plugin-sdk/database';
import { projectRelationPage } from './projections.js';
import { createWorkbenchInstance, workbenchTargetKey } from './workbench.js';
import type { WorkbenchChange, WorkbenchClient, WorkbenchLocation } from './models.js';
import { createStagedEdits } from './drafts.js';

const descriptor = createDatabaseDescriptorV1Fixture();
const targetKey = workbenchTargetKey(descriptor.target);
const relation = { schema: 'public', name: 'orders' };

describe('Database Workbench collection & lookup cost contracts', () => {
    it('projects wide relation columns in O(C + FK + PK) instead of O(C * FK) scans', () => {
        const columnCount = 150;
        const fkCount = 80;
        const columns: DatabaseRelationStructureV1['columns'] = Array.from({ length: columnCount }, (_, i) => ({
            name: `col_${i}`,
            nativeType: 'bigint',
            semanticType: 'integer',
            nullable: false,
            generated: false,
        }));

        let fkColumnArrayReads = 0;
        const foreignKeys: DatabaseRelationStructureV1['foreignKeys'] = Array.from({ length: fkCount }, (_, i) => {
            const cols = [`col_${i}`];
            const fk = {
                name: `fk_${i}`,
                target: { schema: 'public', name: `ref_${i}` },
                targetColumns: ['id'],
            } as unknown as DatabaseRelationStructureV1['foreignKeys'][number];
            Object.defineProperty(fk, 'columns', {
                enumerable: true,
                get() {
                    fkColumnArrayReads += 1;
                    return cols;
                },
            });
            return fk;
        });

        const structure: DatabaseRelationStructureV1 = {
            relation,
            kind: 'table',
            columns,
            primaryKey: ['col_0'],
            foreignKeys,
            indexes: [],
            capabilities: [],
        };
        const result: DatabaseRowsResultV1 = {
            columns,
            rows: [],
            completeness: { complete: true },
        };

        const page = projectRelationPage(result, structure);

        // Cost contract: foreignKeys indexed once (~fkCount reads), not scanned per column (columnCount * fkCount = 12,000+).
        expect(fkColumnArrayReads).toBeLessThanOrEqual(fkCount * 2);
        expect(page.columns[0]?.primaryKey).toBe(true);
        expect(page.columns[42]?.foreignKey).toMatchObject({ name: 'fk_42', table: 'ref_42', column: 'id' });
        expect(page.columns[140]?.foreignKey).toBeUndefined();
    });

    it('resolves page foreignKey, incomingForeignKey, inspectJson, and cellValue in O(1) without O(R) row scans', async () => {
        const rowCount = 400;
        const colCount = 30;
        const columns: DatabaseRelationStructureV1['columns'] = Array.from({ length: colCount }, (_, i) => ({
            name: `col_${i}`,
            nativeType: i === 29 ? 'jsonb' : 'bigint',
            semanticType: i === 29 ? 'json' : 'integer',
            nullable: false,
            generated: false,
        }));
        const structure: DatabaseRelationStructureV1 = {
            relation,
            kind: 'table',
            columns,
            primaryKey: ['col_0'],
            foreignKeys: [{
                name: 'fk_customer',
                columns: ['col_1'],
                target: { schema: 'public', name: 'customers' },
                targetColumns: ['id'],
            }],
            incomingForeignKeys: [{
                name: 'fk_line_items',
                source: { schema: 'public', name: 'line_items' },
                sourceColumns: ['order_id'],
                targetColumns: ['col_0'],
            }],
            indexes: [],
            capabilities: [{ operation: 'edits.apply', available: true }],
        };
        const rows: DatabaseRowsResultV1['rows'] = Array.from({ length: rowCount }, (_, i) => ({
            identity: { key: [{ column: 'col_0', value: { type: 'integer', value: String(i) } }] },
            cells: columns.map((_, c) =>
                c === 29 ? { type: 'json' as const, value: `{"id":${i}}` } : { type: 'integer' as const, value: String(i * 100 + c) },
            ),
        }));

        const location: WorkbenchLocation = {
            targetKey,
            relation,
            mode: 'data',
            sort: [],
            columns: [],
            page: { rows: rowCount, offset: 0 },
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
            operation: async (input) => {
                if (input.operation === 'relation.structure') return { ok: true, operation: 'relation.structure', structure };
                if (input.operation === 'rows.read') {
                    return { ok: true, operation: 'rows.read', result: { columns, rows, completeness: { complete: true } } };
                }
                throw new Error(`unexpected ${input.operation}`);
            },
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
            consoleStorage: () => ({ read: async () => null, write: async () => {} }),
        });

        try {
            const pageRes = instance.page(location);
            await pageRes.demand();
            const page = pageRes.get().data!;

            // Instrument rowKey getter on every row AFTER page creation to count O(R) scans during lookups.
            let rowKeyScans = 0;
            const instrumentedKeys: string[] = [];
            for (const row of page.rows) {
                const actualKey = row.rowKey;
                instrumentedKeys.push(actualKey);
                Object.defineProperty(row, 'rowKey', {
                    enumerable: true,
                    configurable: true,
                    get() {
                        rowKeyScans += 1;
                        return actualKey;
                    },
                });
            }

            // Perform 100 lookups targeting the last rows (worst-case for linear .find()).
            for (let i = rowCount - 100; i < rowCount; i += 1) {
                const rk = instrumentedKeys[i]!;
                const nav = page.foreignKey(rk, 'fk_customer');
                expect(nav.status).toBe('ready');
                const inc = page.incomingForeignKey(rk, structure.incomingForeignKeys![0]!);
                expect(inc.status).toBe('ready');
                const json = await page.inspectCell(rk, 'col_29');
                expect(json.status).toBe('complete');
            }

            // Cost contract: Map-backed O(1) lookups perform 0 scans over page.rows (vs ~105,000 before).
            expect(rowKeyScans).toBe(0);
        } finally {
            instance.close();
        }
    });

    it('projects review diffs and conflict reloads in O(M) instead of O(M^2) column scans', async () => {
        const colCount = 120;
        let originalLookups = 0;
        const originalBacking: DatabaseNamedCellV1[] = Array.from({ length: colCount }, (_, i) => ({
            column: `col_${i}`,
            value: { type: 'text', value: `old_${i}` },
        }));
        const originalProxy = new Proxy(originalBacking, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) originalLookups += 1;
                return Reflect.get(target, prop, receiver);
            },
        });
        const values = Array.from({ length: colCount }, (_, i) => ({
            column: `col_${i}`,
            value: { kind: 'value' as const, cell: { type: 'text' as const, value: `new_${i}` } },
        }));

        const location: WorkbenchLocation = {
            targetKey,
            relation,
            mode: 'data',
            sort: [],
            columns: [],
            page: { rows: 50, offset: 0 },
            fkTrail: [],
        };
        let reloadColLookups = 0;
        const resultColumnsBacking = Array.from({ length: colCount }, (_, i) => ({
            name: `col_${i}`,
            nativeType: 'text',
            semanticType: 'text' as const,
            nullable: false,
            generated: false,
        }));
        const resultColumnsProxy = new Proxy(resultColumnsBacking, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) reloadColLookups += 1;
                return Reflect.get(target, prop, receiver);
            },
        });

        const client: WorkbenchClient = {
            targets: async () => ({ targets: [descriptor], completeness: { complete: true } }),
            access: async () => ({ access: { canRead: true, canWrite: true }, setBy: 'machine', agentAccess: 'read' }),
            subscribeOwnWrites: () => () => {},
            navigate: async () => {},
            openRoot: async () => {},
            setUnsavedChanges: async () => {},
            presentDeviceStorageError: () => {},
            saveExport: async () => { throw new Error('unused'); },
            operation: async (input) => {
                if (input.operation === 'rows.read') {
                    return {
                        ok: true,
                        operation: 'rows.read',
                        result: {
                            columns: resultColumnsProxy,
                            rows: [{ cells: resultColumnsBacking.map((_, i) => ({ type: 'text' as const, value: `fresh_${i}` })) }],
                            completeness: { complete: true },
                        },
                    };
                }
                throw new Error(`unexpected ${input.operation}`);
            },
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
            consoleStorage: () => ({ read: async () => null, write: async () => {} }),
        });

        try {
            const change: WorkbenchChange = {
                targetKey,
                relation,
                rowKey: 'row-1',
                label: 'Row 1',
                change: {
                    kind: 'update',
                    key: [{ column: 'col_0', value: { type: 'text', value: 'old_0' } }],
                    values,
                    original: originalProxy,
                },
            };

            const reviewed = instance.review([change]);
            expect(reviewed.groups[0]?.rows[0]?.changes).toHaveLength(colCount);
            expect(reviewed.groups[0]?.rows[0]?.changes[colCount - 1]).toEqual({
                column: `col_${colCount - 1}`,
                old: { type: 'text', value: `old_${colCount - 1}` },
                new: { kind: 'value', cell: { type: 'text', value: `new_${colCount - 1}` } },
            });
            // Cost contract: O(M) original indexing (~120 reads) instead of O(M^2) (~7,260 reads).
            expect(originalLookups).toBeLessThanOrEqual(colCount * 2);

            instance.drafts.stage(instance.draftKey(change), change);
            instance.applyOutcomes.set(instance.reviewKey({ targetKey, relation }), {
                kind: 'conflict',
                rowKey: 'row-1',
                why: 'row_changed',
            });
            await instance.reloadConflict({ targetKey, relation, rowKey: 'row-1' });
            // Cost contract: O(C) column index map (~120 reads) instead of O(C^2) (~7,260 reads).
            expect(reloadColLookups).toBeLessThanOrEqual(colCount * 2);
        } finally {
            instance.close();
        }
    });

    it('rebuilds only the affected table group in createStagedEdits without scanning unrelated groups', () => {
        const drafts = createStagedEdits<Readonly<{ group: string; id: number }>>(item => item.group);
        for (let g = 0; g < 30; g += 1) {
            for (let r = 0; r < 10; r += 1) {
                drafts.stage(`g${g}:r${r}`, { group: `g${g}`, id: r });
            }
        }
        const untouchedBefore = drafts.changesIn('g0');
        drafts.stage('g29:r10', { group: 'g29', id: 10 });
        expect(drafts.changesIn('g0')).toBe(untouchedBefore);
        expect(drafts.changesIn('g29')).toHaveLength(11);
        drafts.takeBack('g29:r10');
        expect(drafts.changesIn('g29')).toHaveLength(10);
        expect(drafts.changesIn('g0')).toBe(untouchedBefore);
    });
});
