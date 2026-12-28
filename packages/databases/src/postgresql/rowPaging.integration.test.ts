import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import type { DatabaseRowsReadInputV1 } from '@happier-dev/plugin-sdk/database';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import { databaseConsoleStatementsV1 } from '../statements.js';
import { executePostgresqlOperation } from './operations.js';

const run = promisify(execFile);
const binaries = process.env.HAPPIER_TEST_POSTGRES_BIN ?? '/usr/lib/postgresql/16/bin';
const target = { kind: 'connection', ownerAccountId: 'account', connectionId: 'fixture' } as const;

it('pages inherited rows with equal keys and keeps row identities on uniquely keyed tables', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dbw-inherited-rows-'));
    const data = join(directory, 'data');
    const client = new Client({ host: directory, user: 'fixture', database: 'postgres', types: { getTypeParser: () => String } });
    let started = false;
    try {
        await run(join(binaries, 'initdb'), ['-D', data, '-A', 'trust', '-U', 'fixture', '--no-locale', '-E', 'UTF8']);
        await run(join(binaries, 'pg_ctl'), ['-D', data, '-l', join(directory, 'postgres.log'),
            '-o', `-c listen_addresses='' -k ${directory}`, '-w', 'start']);
        started = true;
        await client.connect();
        await client.query(`CREATE TABLE items (id integer PRIMARY KEY, label text, body text);
            INSERT INTO items VALUES (1,'parent',''), (2,'next','');
            CREATE TABLE partitioned (id integer PRIMARY KEY, label text) PARTITION BY RANGE (id);
            CREATE TABLE low PARTITION OF partitioned FOR VALUES FROM (0) TO (2);
            CREATE TABLE high PARTITION OF partitioned FOR VALUES FROM (2) TO (3);
            INSERT INTO partitioned VALUES (1,'low'), (2,'high')`);

        let queryCount = 0;
        const execute = (input: Parameters<typeof executePostgresqlOperation>[0]) => executePostgresqlOperation(input, statement => {
            queryCount++;
            return client.query({ text: statement.text, values: statement.values, rowMode: 'array' });
        });
        const base: DatabaseRowsReadInputV1 = { operation: 'rows.read', target, relation: { schema: 'public', name: 'items' },
            columns: ['label'], order: [{ column: 'id', direction: 'asc' }], page: { rows: 1 } };
        const fetchPage = async (input: DatabaseRowsReadInputV1) => {
            const result = await execute(input);
            if (!result.ok || result.operation !== 'rows.read') throw new Error('Expected rows');
            return result.result;
        };
        const continuationOf = (page: Awaited<ReturnType<typeof fetchPage>>) => {
            if (page.completeness.complete || !page.completeness.continuation) throw new Error('Expected a continuation');
            return page.completeness.continuation;
        };

        const key = [{ column: 'id', value: { type: 'integer', value: '1' } }] as const;
        const firstOrdinary = await fetchPage(base);
        const ordinaryCursor = continuationOf(firstOrdinary);
        expect(ordinaryCursor.kind).toBe('keyset');
        if (ordinaryCursor.kind !== 'keyset') throw new Error('Expected a keyset');
        expect(firstOrdinary.rows[0]?.identity).toEqual({ key });
        expect(queryCount).toBe(2);
        const secondOrdinary = await fetchPage({ ...base, page: { rows: 1, continuation: ordinaryCursor } });
        expect(secondOrdinary.rows[0]?.cells).toEqual([{ type: 'text', value: 'next' }]);
        expect(queryCount).toBe(4);

        const partition = { ...base, relation: { schema: 'public', name: 'partitioned' } };
        const firstPartition = await fetchPage(partition);
        const partitionCursor = continuationOf(firstPartition);
        expect(partitionCursor.kind).toBe('keyset');
        if (partitionCursor.kind !== 'keyset') throw new Error('Expected a partition keyset');
        expect(firstPartition.rows[0]?.identity).toEqual({ key });
        expect((await fetchPage({ ...partition, page: { rows: 1, continuation: partitionCursor } })).rows[0]?.cells)
            .toEqual([{ type: 'text', value: 'high' }]);

        await client.query(`CREATE TABLE child () INHERITS (items);
            INSERT INTO child VALUES (1,'child','')`);
        await client.query('UPDATE items SET body=repeat(label, 1) || repeat($1, $2)', ['x', String(Math.ceil(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES * 0.6))]);

        const first = await fetchPage(base);
        const firstCursor = continuationOf(first);
        if (firstCursor.kind !== 'keyset' && firstCursor.kind !== 'offset') throw new Error('Expected a row continuation');
        const second = await fetchPage({ ...base, page: { rows: 1, continuation: firstCursor } });
        expect([first.rows[0]?.cells[0], second.rows[0]?.cells[0]]).toEqual([
            { type: 'text', value: 'parent' }, { type: 'text', value: 'child' },
        ]);
        expect(first.rows[0]).not.toHaveProperty('identity');
        expect(second.rows[0]).not.toHaveProperty('identity');
        expect(firstCursor).toMatchObject({ kind: 'offset', offset: 1 });
        const secondCursor = continuationOf(second);
        if (secondCursor.kind !== 'offset') throw new Error('Expected an offset');
        const last = await fetchPage({ ...base, page: { rows: 1, continuation: secondCursor } });
        expect(last.rows[0]?.cells).toEqual([{ type: 'text', value: 'next' }]);
        expect(last.completeness.complete).toBe(true);
        // Back navigation reopens the previous page using its original cursor.
        expect(await fetchPage({ ...base, page: { rows: 1, continuation: firstCursor } })).toEqual(second);
        expect(await fetchPage(base)).toEqual(first);

        const wide = { ...base, columns: ['label', 'body'], page: { rows: 3 } };
        const wideFirst = await fetchPage(wide);
        expect(wideFirst.completeness).toMatchObject({ complete: false, reason: 'response_envelope', continuation: { kind: 'offset', offset: 1 } });
        const wideCursor = continuationOf(wideFirst);
        if (wideCursor.kind !== 'offset') throw new Error('Expected an offset after envelope truncation');
        const wideSecond = await fetchPage({ ...wide, page: { rows: 3, continuation: wideCursor } });
        const wideNext = continuationOf(wideSecond);
        if (wideNext.kind !== 'offset') throw new Error('Expected an offset after envelope truncation');
        const wideLast = await fetchPage({ ...wide, page: { rows: 3, continuation: wideNext } });
        expect([wideFirst, wideSecond, wideLast].map(page => page.rows.map(row => row.cells[0]))).toEqual([
            [{ type: 'text', value: 'parent' }], [{ type: 'text', value: 'child' }], [{ type: 'text', value: 'next' }],
        ]);
        expect(await fetchPage({ ...wide, page: { rows: 3, continuation: wideCursor } })).toEqual(wideSecond);

        await expect(fetchPage({ ...base, page: { rows: 1, continuation: ordinaryCursor } })).rejects.toMatchObject({
            failure: { code: 'invalid_action_input', reason: 'invalid_page_continuation' },
        });
        await expect(execute({ operation: 'cell.read', target, relation: base.relation, column: 'label',
            key: [...key], range: { offset: 0, length: 10, unit: 'utf8_bytes' } })).rejects.toMatchObject({
            failure: { code: 'invalid_action_input', reason: 'primary_key_required' },
        });
        await expect(execute({ operation: 'edits.apply', target, relation: base.relation,
            changes: [{ kind: 'update', key: [...key], original: [{ column: 'label', value: { type: 'text', value: 'child' } }],
                values: [{ column: 'label', value: { kind: 'value', cell: { type: 'text', value: 'edited' } } }] }],
        })).rejects.toMatchObject({ failure: { code: 'database_operation_unavailable', reason: 'primary_key_required' } });
        expect(await fetchPage({ ...base, page: { rows: 1, continuation: firstCursor } })).toEqual(second);

        const sliceSql = 'SELECT items[lo:hi]::text FROM (VALUES (ARRAY[1,2,3], 2, 3)) AS sample(items, lo, hi)';
        const batch = `SELECT 1; ${sliceSql};`;
        const [, layout] = databaseConsoleStatementsV1(batch, 'postgresql');
        if (!layout) throw new Error('Expected the statement at the caret');
        for (const sql of [batch.slice(layout.start, layout.end), sliceSql]) {
            expect(await execute({ operation: 'statement.run', target, mode: 'read', statement: { sql, parameters: [] } }))
                .toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: '{2,3}' }] }] }] });
        }
    } finally {
        try { await client.end(); }
        finally {
            if (started) await run(join(binaries, 'pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop']);
            await rm(directory, { recursive: true, force: true });
        }
    }
}, 30_000);
