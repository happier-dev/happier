import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import type { DatabaseRelationStructureV1, DatabaseRowsReadInputV1 } from '@happier-dev/plugin-sdk/database';
import { databaseRowsBindingV1 } from '../rows.js';
import { compileMysqlRowsRead, executeMysqlOperation } from './operations.js';
import { createConnection } from 'mysql2/promise';
import { mysqlConnectionOptions, mysqlNativeResult } from '../connection/mysql.js';

const run = promisify(execFile);
const image = process.env.HAPPIER_TEST_NATIVE_MYSQL_IMAGE;

it('uses index order for primary keys and native NULL placement in both directions', () => {
    const relation = { schema: 'app', name: 'items' };
    const metadata: DatabaseRelationStructureV1 = { relation, kind: 'table', columns: [
        { name: 'id', nativeType: 'int', semanticType: 'integer', nullable: false, generated: false },
        { name: 'label', nativeType: 'text', semanticType: 'text', nullable: true, generated: false },
    ], primaryKey: ['id'], indexes: [], foreignKeys: [], capabilities: [] };
    const input: DatabaseRowsReadInputV1 = { operation: 'rows.read', target: {
        kind: 'manual', accountId: 'a', installationId: 'i', projectKey: 'p', savedSecretId: 's',
        workspace: { serverId: 'h', machineId: 'm', workspaceId: 'w', rootPath: '/project' },
    }, relation, columns: [], order: [], page: { rows: 2 } };
    const order = (request: DatabaseRowsReadInputV1) => compileMysqlRowsRead(request, metadata).statement.text.split(' ORDER BY ')[1];
    expect(order(input)).toBe('`id` ASC LIMIT ?');
    const native: DatabaseRowsReadInputV1 = { ...input, order: [{ column: 'label', direction: 'asc', nulls: 'first' }] };
    expect(order(native)).toBe('`label` ASC,`id` ASC LIMIT ?');
    const custom: DatabaseRowsReadInputV1 = { ...native, order: [{ column: 'label', direction: 'asc', nulls: 'last' }] };
    expect(order(custom)).toBe('(`label` IS NULL) ASC,`label` ASC,`id` ASC LIMIT ?');
    const reverse = (request: DatabaseRowsReadInputV1): DatabaseRowsReadInputV1 => ({ ...request, page: { rows: 2, continuation: {
        kind: 'keyset', binding: databaseRowsBindingV1(request), direction: 'backward',
        values: [{ column: 'label', value: { type: 'null' } }, { column: 'id', value: { type: 'integer', value: '9' } }],
    } } });
    expect(order(reverse(native))).toBe('`label` DESC,`id` DESC LIMIT ?');
    expect(order(reverse(custom))).toBe('(`label` IS NULL) DESC,`label` DESC,`id` DESC LIMIT ?');
});

it.skipIf(!image)('uses native MySQL primary-key order without filesort and resumes nullable keysets', async () => {
    const name = `dbw-row-plans-${randomUUID()}`;
    await run('docker', ['run', '--detach', '--rm', '--name', name, '--publish', '127.0.0.1::3306',
        '--env', 'MYSQL_ROOT_PASSWORD=native-fixture-password', '--env', 'MYSQL_ROOT_HOST=%', '--env', 'MYSQL_DATABASE=app', image!]);
    try {
        const address = (await run('docker', ['port', name, '3306/tcp'])).stdout.trim();
        const options = mysqlConnectionOptions(`mysql://root:native-fixture-password@${address}/app`);
        const client = await vi.waitFor(() => createConnection(options), { timeout: 60_000 });
        try {
            await client.query('CREATE TABLE items (id INT PRIMARY KEY, label VARCHAR(64), INDEX (label, id))');
            await client.query('INSERT INTO items VALUES (1,NULL),(2,NULL),(3,\'a\'),(4,\'b\')');
            const relation = { schema: 'app', name: 'items' };
            const base: DatabaseRowsReadInputV1 = { operation: 'rows.read', target: {
                kind: 'manual', accountId: 'a', installationId: 'i', projectKey: 'p', savedSecretId: 's',
                workspace: { serverId: 'h', machineId: 'm', workspaceId: 'w', rootPath: '/project' },
            }, relation, columns: ['id'], order: [], page: { rows: 2 } };
            const plans: string[] = [];
            const statements: string[] = [];
            const execute = (input: Parameters<typeof executeMysqlOperation>[0]) => executeMysqlOperation(input, async statement => {
                statements.push(statement.text);
                if (statement.text.includes('FROM `app`.`items`')) {
                    const [rows, fields] = await client.execute('EXPLAIN FORMAT=JSON ' + statement.text, statement.values);
                    const plan = mysqlNativeResult(rows, fields ?? []).rows[0]?.[0];
                    if (typeof plan !== 'string') throw new Error('Expected native plan');
                    plans.push(plan);
                }
                const [rows, fields] = await client.execute(statement.text, statement.values);
                return mysqlNativeResult(rows, fields ?? []);
            });
            expect(await execute(base)).toMatchObject({ ok: true, result: { rows: [
                { cells: [{ type: 'integer', value: '1' }] }, { cells: [{ type: 'integer', value: '2' }] },
            ] } });
            expect(statements.filter(sql => sql.includes('FROM `app`.`items`'))).toHaveLength(1);
            const plan = plans[0]!;
            expect(plan).toMatch(/"key": "PRIMARY"/u);
            expect(plan).not.toMatch(/"using_filesort": true/u);

            for (const nulls of ['first', 'last'] as const) {
                const input: DatabaseRowsReadInputV1 = { ...base, order: [{ column: 'label', direction: 'asc', nulls }] };
                const readPage = async (page: DatabaseRowsReadInputV1['page'], ids: string[]) => {
                    const result = await execute({ ...input, page });
                    expect(result).toMatchObject({ ok: true, result: { rows: ids.map(value => ({ cells: [{ type: 'integer', value }] })) } });
                    if (!result.ok || result.operation !== 'rows.read') throw new Error('Expected native rows');
                    return result.result.completeness;
                };
                const [first, second] = nulls === 'first' ? [['1', '2'], ['3', '4']] : [['3', '4'], ['1', '2']];
                const page = await readPage(input.page, first!);
                if (nulls === 'first') expect(plans.at(-1)).not.toMatch(/"using_filesort":\s*true/u);
                if (page.complete || page.continuation?.kind !== 'keyset') throw new Error('Expected keyset');
                await readPage({ rows: 2, continuation: page.continuation }, second!);
                const [id] = second!;
                await readPage({ rows: 2, continuation: { ...page.continuation, direction: 'backward', values: [
                    { column: 'label', value: nulls === 'first' ? { type: 'text', value: 'a' } : { type: 'null' } },
                    { column: 'id', value: { type: 'integer', value: id! } },
                ] } }, first!);
            }
            await client.execute('UPDATE items SET label=? WHERE id=4', ['é🌍tail']);
            expect(await execute({ operation: 'cell.read', target: base.target, relation, column: 'label',
                key: [{ column: 'id', value: { type: 'integer', value: '4' } }], range: { offset: 0, length: 3, unit: 'utf8_bytes' },
            })).toMatchObject({ ok: true, value: { type: 'partial', value: 'é', range: { offset: 0, length: 2, total: 10 } } });
            expect(plans.at(-1)).toContain('"materialized_from_subquery"');
        } finally { await client.end(); }
    } finally { await run('docker', ['stop', name]); }
}, 90_000);
