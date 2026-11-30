import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client, Query } from 'pg';
import { expect, it, vi } from 'vitest';
import type { DatabaseRowsReadInputV1 } from '@happier-dev/plugin-sdk/database';
import { executePostgresqlOperation } from '../postgresql/operations.js';
import { openPostgresqlConnection } from './postgresql.js';

const run = promisify(execFile);
const binaries = process.env.HAPPIER_TEST_POSTGRES_BIN ?? '/usr/lib/postgresql/16/bin';
const target = { kind: 'manual', accountId: 'account', installationId: 'installation', projectKey: 'project',
    workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'workspace', rootPath: '/project' }, savedSecretId: 'fixture' } as const;
const relation = { schema: 'public', name: 'items' };

it('uses the native PostgreSQL primary-key index for a cell and resumes nullable keysets in either direction', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dbw-row-plans-'));
    const data = join(directory, 'data');
    const log = join(directory, 'postgres.log');
    const client = new Client({ host: directory, user: 'fixture', database: 'postgres', types: { getTypeParser: () => String } });
    let started = false;
    try {
        await run(join(binaries, 'initdb'), ['-D', data, '-A', 'trust', '-U', 'fixture', '--no-locale', '-E', 'UTF8']);
        await run(join(binaries, 'pg_ctl'), ['-D', data, '-l', log,
            '-o', `-c listen_addresses='' -c shared_preload_libraries='' -c log_statement=all -k ${directory}`, '-w', 'start']);
        started = true;
        await client.connect();
        await client.query(`CREATE TABLE items (id integer PRIMARY KEY, label text);
            INSERT INTO items SELECT id, CASE WHEN id < 3 THEN NULL ELSE 'value' END FROM generate_series(1,50000) id;
            ANALYZE items`);

        const initialLog = (await readFile(log, 'utf8')).length;
        const connection = await openPostgresqlConnection(`postgresql://fixture@localhost/postgres?host=${encodeURIComponent(directory)}`, undefined, { access: 'read' });
        try {
            const schemas = { operation: 'schemas.list', target, page: { rows: 10 } } as const;
            expect(await connection.execute(schemas)).toMatchObject({ ok: true, schemas: [{ name: 'public' }] });
            const trace = (await readFile(log, 'utf8')).slice(initialLog);
            expect.soft(trace.match(/LOG:\s+(?:execute [^:\n]+|statement):/gu) ?? []).toHaveLength(1);

            const sql = "SELECT n, 'record-' || n FROM generate_series(1,18000) n ORDER BY n";
            let accumulated: number | undefined;
            const emit = Query.prototype.emit;
            const track = vi.spyOn(Query.prototype, 'emit').mockImplementation(function (this: { text: string }, event, ...args) {
                if (event === 'end' && this.text === sql) accumulated = args[0].rows.length;
                return Reflect.apply(emit, this, [event, ...args]);
            });
            try {
                expect(await connection.execute({ operation: 'statement.run', target, mode: 'read', statement: { sql, parameters: [] },
                    demand: { rows: 2, window: { kind: 'rows', offset: 5 } } })).toMatchObject({ ok: true, results: [{
                    rows: [{ cells: [{ value: '6' }, { value: 'record-6' }] }, { cells: [{ value: '7' }, { value: 'record-7' }] }],
                    completeness: { complete: false, reason: 'page', continuation: { kind: 'rerun', snapshot: false,
                        demand: { window: { kind: 'rows', offset: 7 } } } },
                }] });
            } finally { track.mockRestore(); }
            expect(accumulated).toBe(0);
        } finally { await connection.close(); }
        const timed = await openPostgresqlConnection(`postgresql://fixture@localhost/postgres?host=${encodeURIComponent(directory)}&query_timeout=100`, undefined, { access: 'read' });
        try {
            expect(await timed.execute({ operation: 'statement.run', target, mode: 'read',
                statement: { sql: 'SELECT pg_sleep(10)', parameters: [] }, demand: { rows: 1 },
            })).toMatchObject({ ok: false, status: 'cancelled', code: 'database_cancelled' });
        } finally { await timed.close(); }
        const statements: string[] = [];
        const plans: string[] = [];
        const execute = (input: Parameters<typeof executePostgresqlOperation>[0]) => executePostgresqlOperation(input, async statement => {
            statements.push(statement.text);
            if (input.operation === 'cell.read' && statement.text.includes('FROM "public"."items"')) {
                const explained = await client.query<{ 'QUERY PLAN': string }>('EXPLAIN ' + statement.text, [...statement.values]);
                plans.push(...explained.rows.map(row => row['QUERY PLAN']));
            }
            return client.query({ text: statement.text, values: [...statement.values], rowMode: 'array' });
        });
        const cell = await execute({ operation: 'cell.read', target, relation, column: 'label',
            key: [{ column: 'id', value: { type: 'integer', value: '49700' } }], range: { offset: 0, length: 10, unit: 'utf8_bytes' } });
        expect(cell).toMatchObject({ ok: true, value: { value: 'value' } });
        expect(statements.filter(sql => sql.includes('FROM "public"."items"'))).toHaveLength(1);
        expect.soft(statements.join('\n').match(/\bconvert_to\(/gu)).toHaveLength(1);
        expect(plans.join('\n')).toMatch(/Index Scan using items_pkey/u);

        const beforeCatalogue = statements.length;
        const listed = await execute({ operation: 'relations.list', target, schema: 'public', page: { rows: 10 } });
        expect(listed).toMatchObject({ ok: true, relations: [{ relation, estimatedRows: '50000',
            size: { measurement: 'table_bytes_estimate' } }] });
        if (!listed.ok || listed.operation !== 'relations.list') throw new Error('Expected the relation catalogue');
        const size = listed.relations[0]!.size!;
        expect(BigInt(size.tableBytes!)).toBeGreaterThan(0n);
        expect(BigInt(size.indexBytes!)).toBeGreaterThan(0n);
        expect(size.bytes).toBe(String(BigInt(size.tableBytes!) + BigInt(size.indexBytes!)));
        expect(statements.slice(beforeCatalogue)).toHaveLength(1);

        const base: DatabaseRowsReadInputV1 = { operation: 'rows.read', target, relation, columns: ['id'],
            order: [{ column: 'label', direction: 'asc', nulls: 'first' }], page: { rows: 1 } };
        let scans = 0;
        const indexOf = Array.prototype.indexOf;
        const lookup = vi.spyOn(Array.prototype, 'indexOf').mockImplementation(function (this: unknown[], value, start) {
            if (this.length === 2 && this[0] === 'id' && this[1] === 'label') scans += 1;
            return indexOf.call(this, value, start);
        });
        try {
            expect(await execute({ ...base, page: { rows: 40 } })).toMatchObject({ ok: true, result: { rows: expect.arrayContaining([{
                cells: [{ type: 'integer', value: '1' }], identity: { key: [{ column: 'id', value: { type: 'integer', value: '1' } }],
                    original: [{ column: 'id', value: { type: 'integer', value: '1' } }, { column: 'label', value: { type: 'null' } }] },
            }]) } });
        } finally { lookup.mockRestore(); }
        expect(scans).toBe(0);
        const readPage = async (page: DatabaseRowsReadInputV1['page'], id: string) => {
            const result = await execute({ ...base, page });
            expect(result).toMatchObject({ ok: true, result: { rows: [{ cells: [{ type: 'integer', value: id }] }] } });
            if (!result.ok || result.operation !== 'rows.read' || result.result.completeness.complete) throw new Error('Expected a page');
            const cursor = result.result.completeness.continuation;
            if (cursor?.kind !== 'keyset') throw new Error('Expected a keyset');
            return cursor;
        };
        const first = await readPage(base.page, '1');
        const second = await readPage({ rows: 1, continuation: first }, '2');
        const third = await readPage({ rows: 1, continuation: second }, '3');
        await readPage({ rows: 1, continuation: { ...third, direction: 'backward' } }, '2');
    } finally {
        try { await client.end(); }
        finally {
            if (started) await run(join(binaries, 'pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop']);
            await rm(directory, { recursive: true, force: true });
        }
    }
}, 30_000);
