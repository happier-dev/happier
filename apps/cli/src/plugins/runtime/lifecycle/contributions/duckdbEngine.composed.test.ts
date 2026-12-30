import { expect, it } from 'vitest';
import { DATABASE_RELATIONS_LIST_ACTION_ID_V1, DATABASE_ROWS_READ_ACTION_ID_V1, DATABASE_SCHEMAS_LIST_ACTION_ID_V1,
    DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_STRUCTURE_READ_ACTION_ID_V1 } from '@happier-dev/database-protocol/v1';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { withTempDir } from '@/testkit/fs/tempDir';
import type * as DuckDbPlugin from '../../../../../../../packages/plugins/database-duckdb/src/index';
import { seedDuckDbFixture } from '../../../../../../../packages/plugins/database-duckdb/test-support/nativeFixture';
import { withReopenedWorkbenchEngineQuery } from './installedWorkbenchEngine.test-support';

it.each([
    ['duckdb:///tmp/fixture.duckdb', 'DuckDB'],
    ['clickhouse://example.invalid/default', 'ClickHouse'],
    ['bigquery://fixture@fixture-project?location=EU', 'BigQuery'],
])('names the missing plugin for %s on Connect', async (connectionString, name) => {
    const [loadPlugin] = Object.values(import.meta.glob<typeof DuckDbPlugin>(
        '../../../../../../../packages/plugins/database-duckdb/src/index.ts',
    ));
    const authored = await loadPlugin!();
    await expect(withReopenedWorkbenchEngineQuery(authored, {
        connectionString, sql: 'SELECT 1', pluginAbsent: true,
    }, async () => { throw new Error('Expected Connect to refuse the address'); }))
        .rejects.toMatchObject({ code: 'plugin_service_unavailable', message: expect.stringContaining(name),
            remediation: { kind: 'openSettings', path: `/settings/plugins/happier.database.${new URL(connectionString).protocol.slice(0, -1)}` } });
});

it('reopens a pinned DuckDB draft against the real read-only file and follows its Action continuation', async () => {
    const candidates = import.meta.glob<typeof DuckDbPlugin>(
        '../../../../../../../packages/plugins/database-duckdb/src/index.ts',
    );
    const [loadPlugin] = Object.values(candidates);
    expect(loadPlugin).toBeTypeOf('function');
    const engine = await loadPlugin!();
    await withTempDir('installed-duckdb-file-', async directory => {
        const path = join(directory, 'owned fixture.duckdb');
        await seedDuckDbFixture(path);
        const connectionString = pathToFileURL(path).href.replace(/^file:/, 'duckdb:');
        const sql = 'SELECT value AS x FROM fixture ORDER BY value';
        await withReopenedWorkbenchEngineQuery(engine, { connectionString, sql }, async query => {
            expect.soft(query.descriptor.access).toMatchObject({ canRead: true, canWrite: false });
            await expect.soft(query.invokeOperation(DATABASE_SCHEMAS_LIST_ACTION_ID_V1, {
                operation: 'schemas.list', page: { rows: 20 },
            })).resolves.toMatchObject({ ok: true, schemas: expect.arrayContaining([{ name: 'main' }]) });
            await expect.soft(query.invokeOperation(DATABASE_RELATIONS_LIST_ACTION_ID_V1, {
                operation: 'relations.list', page: { rows: 20 },
            })).resolves.toMatchObject({ ok: true, operation: 'relations.list',
                relations: [{ relation: { schema: 'main', name: 'fixture' }, kind: 'table' }],
            });
            const relation = { schema: 'main', name: 'fixture' };
            await expect.soft(query.invokeOperation(DATABASE_STRUCTURE_READ_ACTION_ID_V1, {
                operation: 'relation.structure', relation,
            })).resolves.toMatchObject({ ok: true, structure: { columns: [{ name: 'value', nativeType: 'BIGINT' }] } });
            const table = { operation: 'rows.read', relation, columns: ['value'],
                filter: { kind: 'comparison', column: 'value', operator: 'gte', value: { type: 'integer', value: '9007199254740993' } },
                order: [{ column: 'value', direction: 'desc' }], page: { rows: 1 } };
            const page = await query.invokeOperation(DATABASE_ROWS_READ_ACTION_ID_V1, table);
            expect.soft(page).toMatchObject({ ok: true, result: { rows: [{ cells: [{ type: 'integer', value: '9007199254740994' }] }] } });
            if (page.ok && page.operation === 'rows.read' && !page.result.completeness.complete) {
                await expect.soft(query.invokeOperation(DATABASE_ROWS_READ_ACTION_ID_V1, {
                    ...table, page: { rows: 1, continuation: page.result.completeness.continuation },
                })).resolves.toMatchObject({ ok: true, result: {
                    rows: [{ cells: [{ type: 'integer', value: '9007199254740993' }] }], completeness: { complete: true },
                } });
            } else {
                expect.soft(page).toMatchObject({ ok: true, result: { completeness: { complete: false } } });
            }
            await expect.soft(query.invokeOperation(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
                operation: 'statement.run', mode: 'read', statement: { sql: 'SELECT nam FROM fixture', parameters: [] },
            })).resolves.toMatchObject({ ok: false, code: 'database_engine_error',
                cause: { message: expect.stringMatching(/Referenced column "nam" not found/i) },
            });
            const sensitive = await query.invokeOperation(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
                operation: 'statement.run', mode: 'read', statement: { sql: 'SELECT CAST($1 AS INTEGER)',
                    parameters: [{ type: 'text', value: '/private/fixture-secret' }] },
            });
            expect.soft(sensitive).toMatchObject({ ok: false, cause: { message: expect.stringContaining('Could not convert') } });
            expect.soft(JSON.stringify(sensitive)).not.toContain('fixture-secret');
            const first = await query.invokeStatement({ demand: { rows: 1 } });
            expect(first).toMatchObject({ ok: true, provenance: { savedQuery: { ownerAccountId: 'owner' } },
                results: [{ rows: [{ cells: [{ type: 'integer', value: '9007199254740993' }] }] }],
            });
            const completeness = first.ok && first.operation === 'statement.run' ? first.results[0]?.completeness : undefined;
            const next = completeness && !completeness.complete ? completeness.continuation : undefined;
            if (next?.kind !== 'rerun') throw new Error('Expected a DuckDB continuation');
            await expect(query.invokeStatement({ demand: next.demand })).resolves.toMatchObject({ ok: true,
                results: [{ rows: [{ cells: [{ type: 'integer', value: '9007199254740994' }] }], completeness: { complete: true } }],
            });
            await expect(query.invokeStatement({ demand: { rows: 1 } }, 'other')).rejects.toMatchObject({
                code: 'collection_unavailable',
            });
        });
    });
});
