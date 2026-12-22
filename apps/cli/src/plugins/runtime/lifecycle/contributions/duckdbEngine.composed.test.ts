import { expect, it } from 'vitest';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { withTempDir } from '@/testkit/fs/tempDir';
import type * as DuckDbPlugin from '../../../../../../../packages/plugins/database-duckdb/src/index';
import { seedDuckDbFixture } from '../../../../../../../packages/plugins/database-duckdb/test-support/nativeFixture';
import { withReopenedWorkbenchEngineQuery } from './installedWorkbenchEngine.test-support';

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
