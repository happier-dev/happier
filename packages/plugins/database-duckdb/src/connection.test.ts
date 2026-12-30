import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';
import type { duckDbEngine as DuckDbEngine } from './connection.js';
import { seedDuckDbFixture } from '../test-support/nativeFixture.js';

const matches = import.meta.glob<{ duckDbEngine: typeof DuckDbEngine }>('./connection.ts');
const [load] = Object.values(matches);
const authored = await load?.();

it('opens an existing DuckDB file read-only, preserves exact values and paginates without leaking write or driver details', async () => {
    expect(authored?.duckDbEngine).toBeDefined();
    const runtime = authored!.duckDbEngine.runtime;
    const directory = await mkdtemp(join(tmpdir(), 'workbench-duckdb-'));
    const file = join(directory, 'owned fixture.duckdb');
    try {
        await seedDuckDbFixture(file);
        const address = pathToFileURL(file).href.replace(/^file:/, 'duckdb:');
        const connection = await runtime.open({ connectionString: address, access: 'read' });
        try {
            const target = { kind: 'connection', ownerAccountId: 'owner', connectionId: 'fixture' } as const;
            const input = {
                operation: 'statement.run', mode: 'read', target, demand: { rows: 1 },
                statement: { sql: 'SELECT value AS x, value::VARCHAR AS x FROM fixture ORDER BY value', parameters: [] },
            } as const;
            const first = await runtime.execute(connection, { ...input, statement: { ...input.statement, parameters: [] } });
            expect(first).toMatchObject({ ok: true, results: [{ columns: [{ name: 'x' }, { name: 'x' }], rows: [
                { cells: [{ type: 'integer', value: '9007199254740993' }, { type: 'text', value: '9007199254740993' }] },
            ] }] });
            const decimals = await runtime.execute(connection, { ...input, statement: {
                sql: 'SELECT 1.23::DECIMAL(9,2) AS scalar, [1.23::DECIMAL(9,2), 4.56::DECIMAL(9,2)] AS lst, [4.56, 1.23]::DECIMAL(9,2)[2] AS fixed',
                parameters: [],
            } });
            expect(DatabaseOperationResultV1Schema.parse(decimals)).toMatchObject({
                ok: true, results: [{ rows: [{ cells: [
                    { type: 'decimal', value: '1.23' },
                    { type: 'text', value: '[1.23, 4.56]' },
                    { type: 'text', value: '[4.56, 1.23]' },
                ] }] }],
            });
            const complete = first.ok && first.operation === 'statement.run' ? first.results[0]?.completeness : undefined;
            const next = complete && !complete.complete ? complete.continuation : undefined;
            expect(next?.kind).toBe('rerun');
            if (next?.kind !== 'rerun') throw new Error('Expected a later row');
            expect(await runtime.execute(connection, { ...input, demand: next.demand, statement: { ...input.statement, parameters: [] } }))
                .toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'integer', value: '9007199254740994' }, { type: 'text', value: '9007199254740994' }] }] }] });
            expect(await runtime.execute(connection, { ...input, statement: { sql: 'DROP TABLE fixture', parameters: [] } }))
                .toMatchObject({ ok: false, code: 'database_engine_error', cause: { code: 'read_only_statement_required' } });
            expect(await runtime.execute(connection, { ...input, statement: { sql: 'SELECT ?::VARCHAR', parameters: [] } }))
                .toMatchObject({ ok: false, code: 'database_engine_error', cause: { code: 'invalid_parameters' } });
            expect(await runtime.execute(connection, { ...input, statement: { sql: 'SELECT ?::VARCHAR', parameters: [{ type: 'null' }] } }))
                .toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'null' }] }] }] });
            expect(await runtime.execute(connection, { operation: 'statement.run', mode: 'write', target,
                executionMode: 'transaction', statements: [
                    { sql: 'DELETE FROM fixture', parameters: [] },
                    { sql: 'INSERT INTO fixture VALUES (?)', parameters: [] },
                ] })).toMatchObject({ ok: false, code: 'database_operation_unavailable' });
            const abort = new AbortController();
            const running = runtime.execute(connection, { ...input, statement: {
                sql: 'SELECT sum(sin(range::DOUBLE)) FROM range(10000000000)', parameters: [],
            } }, abort.signal);
            setImmediate(() => abort.abort());
            expect(await running).toMatchObject({ ok: false, status: 'cancelled', code: 'database_cancelled' });
        } finally {
            await runtime.close(connection);
        }
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
