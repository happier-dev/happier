import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import type { DatabaseRowsReadInputV1 } from '@happier-dev/plugin-sdk/database';
import { executePostgresqlOperation } from '../postgresql/operations.js';

const run = promisify(execFile);
const binaries = process.env.HAPPIER_TEST_POSTGRES_BIN ?? '/usr/lib/postgresql/16/bin';
const target = { kind: 'manual', accountId: 'account', installationId: 'installation', projectKey: 'project',
    workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'workspace', rootPath: '/project' }, savedSecretId: 'fixture' } as const;
const relation = { schema: 'public', name: 'items' };

it('uses the native PostgreSQL primary-key index for a cell and resumes nullable keysets in either direction', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dbw-row-plans-'));
    const data = join(directory, 'data');
    const client = new Client({ host: directory, user: 'fixture', database: 'postgres', types: { getTypeParser: () => String } });
    let started = false;
    try {
        await run(join(binaries, 'initdb'), ['-D', data, '-A', 'trust', '-U', 'fixture', '--no-locale', '-E', 'UTF8']);
        await run(join(binaries, 'pg_ctl'), ['-D', data, '-l', join(directory, 'postgres.log'),
            '-o', `-c listen_addresses='' -c shared_preload_libraries='' -k ${directory}`, '-w', 'start']);
        started = true;
        await client.connect();
        await client.query(`CREATE TABLE items (id integer PRIMARY KEY, label text);
            INSERT INTO items SELECT id, CASE WHEN id < 3 THEN NULL ELSE 'value' END FROM generate_series(1,50000) id;
            ANALYZE items`);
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
        expect(plans.join('\n')).toMatch(/Index Scan using items_pkey/u);

        const base: DatabaseRowsReadInputV1 = { operation: 'rows.read', target, relation, columns: ['id'],
            order: [{ column: 'label', direction: 'asc', nulls: 'first' }], page: { rows: 1 } };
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
