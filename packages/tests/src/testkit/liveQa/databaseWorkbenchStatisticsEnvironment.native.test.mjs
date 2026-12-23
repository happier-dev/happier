import assert from 'node:assert/strict';
import { test } from 'node:test';

import { startDatabaseWorkbenchPostgres } from '../process/databaseWorkbenchPostgres.ts';
import { readRetainedStatisticsWitness } from './databaseWorkbenchStatisticsEnvironment.ts';

test('records one retained Statistics read after a prior literal SELECT on the same connection role and database', async () => {
    const postgres = await startDatabaseWorkbenchPostgres();
    try {
        const sql = statement => postgres.sql('dbw_selected', statement);
        assert.equal(await sql('select 7'), '7');
        assert.equal(await readRetainedStatisticsWitness(sql), '1');
    } finally {
        await postgres.stop();
    }
});
