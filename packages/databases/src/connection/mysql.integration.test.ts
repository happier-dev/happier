import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { Duplex } from 'node:stream';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { format } from 'mysql2';
import { createConnection } from 'mysql2/promise';
import { withDatabaseConnectionLogin } from '../connection.js';
import { compileMysqlStatsV1 } from '../mysql/stats.js';
import { openMysqlConnection } from './mysql.js';

const run = promisify(execFile);
const image = process.env.HAPPIER_TEST_NATIVE_MYSQL_IMAGE;
const maria11 = process.env.HAPPIER_TEST_NATIVE_MARIADB_IMAGE;
const maria10 = process.env.HAPPIER_TEST_NATIVE_MARIADB_OLDER_IMAGE;
const target = { kind: 'connection' as const, ownerAccountId: 'account', connectionId: 'fixture' };
// This exact bridge uses Bash and cat shipped by the current mysql:8.4 template.
const proxy = 'exec 3<>/dev/tcp/127.0.0.1/3306; cat <&3 & reader=$!; cat <&0 >&3 & writer=$!; wait -n "$reader" "$writer"; kill "$reader" "$writer" 2>/dev/null; wait';

function executeNativeContainerSql(name: string, client: 'mysql' | 'mariadb', statement: string) {
    const result = run('docker', ['exec', '-i', name, client, '--protocol=TCP', '--host=127.0.0.1',
        '--user=root', '--default-character-set=utf8mb4', '--batch', '--skip-column-names']);
    result.child.stdin!.on('error', () => { /* The process result owns failure. */ });
    result.child.stdin!.end(`${statement}\n`);
    return result;
}

function openNativeContainerStream(name: string, containerLoopback: boolean, onClosed?: () => void) {
    const child = spawn('docker', ['exec', '-i', name, '/bin/bash', '-c', proxy], { stdio: ['pipe', 'pipe', 'ignore'] });
    const stream = Duplex.from({ readable: child.stdout, writable: child.stdin });
    const exit = new Promise<void>((resolve, reject) => {
        child.once('error', reject); child.once('close', () => resolve());
    });
    let closing: Promise<void> | undefined;
    return { stream, ...(containerLoopback ? { peer: 'container-loopback' as const } : {}), close() {
        return closing ??= (async () => { stream.destroy(); child.kill(); await exit; onClosed?.(); })();
    } };
}

const workbenchFixtures = [
    { image, client: 'mysql', instrumentation: true },
    { image: maria11, client: 'mariadb', instrumentation: false },
    { image: maria10, client: 'mariadb', instrumentation: true },
] as const;

for (const fixture of workbenchFixtures) {
    it.skipIf(!fixture.image)(`runs Workbench operations on ${fixture.image ?? fixture.client}`, async () => {
        const name = `dbfinish-stats96-${randomUUID()}`;
        const database = 'native_fixture';
        const relation = { schema: database, name: 'items' };
        await run('docker', ['run', '--detach', '--rm', '--name', name, '--publish', '127.0.0.1::3306',
            '--env', 'MYSQL_ROOT_PASSWORD=native-admin', '--env', 'MYSQL_ROOT_HOST=%', '--env', `MYSQL_DATABASE=${database}`,
            fixture.image!, `--performance-schema=${fixture.instrumentation ? 'ON' : 'OFF'}`, '--innodb-use-native-aio=0']);
        const sql = (statement: string) => run('docker', ['exec', '--env', 'MYSQL_PWD=native-admin', name, fixture.client,
            '--protocol=TCP', '--host=127.0.0.1', '--user=root', '--batch', '--skip-column-names', '-e', statement]);
        try {
            await vi.waitFor(async () => { expect((await sql('SELECT 1')).stdout.trim()).toBe('1'); }, { timeout: 60_000 });
            await sql(String.raw`CREATE TABLE ${database}.items(id INT PRIMARY KEY, label VARCHAR(50),
                status ENUM('z, ''quoted''','a','','back\\slash'), flags SET('red','blue')) ENGINE=InnoDB;
                INSERT INTO ${database}.items (id, label) VALUES (1, 'original');
                CREATE USER 'reader'@'%' IDENTIFIED BY 'native-reader';
                GRANT SELECT ON ${database}.* TO 'reader'@'%'`);
            const address = (await run('docker', ['port', name, '3306/tcp'])).stdout.trim();
            const url = `${fixture.client}://${address}/${database}`;
            const login = withDatabaseConnectionLogin(url, 'root', 'native-admin');
            const connection = await openMysqlConnection(login);
            const select = { sql: 'SELECT label FROM items WHERE id=?', parameters: [{ type: 'integer', value: '1' }] } as const;
            const statement = { ...select, parameters: [...select.parameters] };
            const read = () => connection.execute({ operation: 'statement.run', target, mode: 'read', statement, demand: { rows: 1 } });
            try {
                expect(await connection.execute({ operation: 'schemas.list', target, page: { rows: 10 } }))
                    .toMatchObject({ ok: true, schemas: expect.arrayContaining([{ name: database }]) });
                expect(await connection.execute({ operation: 'relations.list', target, schema: database, page: { rows: 10 } }))
                    .toMatchObject({ ok: true, relations: [{ relation }] });
                expect(await read()).toMatchObject({ ok: true, results: [{ durationMs: expect.any(Number), rows: [{ cells: [{ value: 'original' }] }] }] });
                const structure = DatabaseOperationResultV1Schema.parse(await connection.execute({ operation: 'relation.structure', target, relation }));
                expect(structure).toMatchObject({ ok: true, operation: 'relation.structure', structure: { primaryKey: ['id'], columns: [
                    { name: 'id' }, { name: 'label' }, { name: 'status', allowedValues: ["z, 'quoted'", 'a', '', 'back\\slash'] }, { name: 'flags' },
                ] } });
                if (structure.ok && structure.operation === 'relation.structure') expect(structure.structure.columns[3]).not.toHaveProperty('allowedValues');
                await sql(`CREATE TABLE ${database}.binary_fixture (id INT PRIMARY KEY, label TEXT, data BLOB);
                    INSERT INTO ${database}.binary_fixture VALUES (1, '00ff', X'00FF')`);
                expect(await connection.execute({ operation: 'rows.read', target, relation: { schema: database, name: 'binary_fixture' },
                    columns: ['label', 'data'], order: [], page: { rows: 1 } })).toMatchObject({
                    ok: true, result: { columns: [{ name: 'label', semanticType: 'text' }, { name: 'data', semanticType: 'binary' }],
                        rows: [{ cells: [{ type: 'text', value: '00ff' }, { type: 'binary', encoding: 'base64', value: 'AP8=' }] }] },
                });
                expect(await connection.execute({ operation: 'statement.run', target, mode: 'read', statement: {
                    sql: "UPDATE items SET label='escaped'", parameters: [],
                } })).toMatchObject({ ok: false, code: 'database_engine_error' });
                expect(await connection.execute({ operation: 'edits.apply', target, relation, changes: [{
                    kind: 'update', key: [{ column: 'id', value: { type: 'integer', value: '1' } }],
                    original: [{ column: 'label', value: { type: 'text', value: 'original' } }],
                    values: [{ column: 'label', value: { kind: 'value', cell: { type: 'text', value: 'changed' } } }],
                }] })).toMatchObject({ ok: true, status: 'committed', updated: '1' });
                expect(await read()).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ value: 'changed' }] }] }] });
                const refusalRelation = { schema: database, name: 'apply_refusal' };
                await sql(`CREATE TABLE ${database}.apply_refusal (id INT PRIMARY KEY, label VARCHAR(100),
                    UNIQUE KEY apply_refusal_label_key (label)) ENGINE=InnoDB;
                    INSERT INTO ${database}.apply_refusal VALUES (1, 'reserved')`);
                const insert = (id: string, label: string) => ({ kind: 'insert' as const, values: [
                    { column: 'id', value: { kind: 'value' as const, cell: { type: 'integer' as const, value: id } } },
                    { column: 'label', value: { kind: 'value' as const, cell: { type: 'text' as const, value: label } } },
                ] });
                const refused = await connection.execute({ operation: 'edits.apply', target, relation: refusalRelation,
                    changes: [insert('2', 'roll back'), insert('3', 'reserved')] });
                expect((await sql(`SELECT id, label FROM ${database}.apply_refusal`)).stdout.trim()).toBe('1\treserved');
                expect(DatabaseOperationResultV1Schema.parse(refused), 'defect 5 native cause').toMatchObject({ ok: false, status: 'failed', code: 'database_engine_error',
                    cause: { source: 'engine', code: 'ER_DUP_ENTRY', statementIndex: 1, constraint: 'apply_refusal_label_key',
                        message: expect.stringContaining('Duplicate entry') } });
                expect(refused).not.toHaveProperty('cause.message', expect.stringContaining('reserved'));

                // A procedure with several statements in its body, which the server can't prepare.
                const program = (sql: string, ...parameters: Array<{ type: 'integer'; value: string }>) => connection.execute({ operation: 'statement.run',
                    target, mode: 'write', executionMode: 'transaction', statements: [{ sql, parameters }] });
                expect(await program(`CREATE PROCEDURE program_body(IN wanted INT) BEGIN UPDATE items SET label='called' WHERE id=wanted;
                    SELECT 'first' AS answer; SELECT label AS answer, id FROM items WHERE id=wanted; END`)).toMatchObject({ ok: true });
                for (const call of [await program('CALL program_body(1)'), await program('CALL program_body(?)', { type: 'integer', value: '1' })]) {
                    expect(call).toMatchObject({ ok: true, results: [{ columns: [{ name: 'answer' }, { name: 'id' }],
                        rows: [{ cells: [{ value: 'called' }, { value: '1' }] }], completeness: { complete: true } }] });
                }
                expect(await read()).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ value: 'called' }] }] }] });
                expect(await program('DROP PROCEDURE program_body')).toMatchObject({ ok: true });
                expect(await program("CREATE PROCEDURE program_body() UPDATE items SET label='changed' WHERE id=1")).toMatchObject({ ok: true });
                expect(await program('CALL program_body()')).toMatchObject({ ok: true, results: [{ rows: [], affectedRows: '1' }] });
                expect(await program('DROP PROCEDURE program_body')).toMatchObject({ ok: true });

                if (fixture.client === 'mariadb') {
                    for (const sql of ["SET STATEMENT max_statement_time=1 FOR TRUNCATE items", '/*M! TRUNCATE items */',
                        '/*!50700 SELECT */ TRUNCATE items', 'SHUTDOWN']) {
                        expect(await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction',
                            statements: [{ sql, parameters: [] }] }))
                            .toMatchObject({ ok: false, code: 'unsupported_action' });
                    }
                    const analyzed = await connection.execute({ operation: 'statement.explain', target, accessMode: 'write', mode: 'analyze',
                        statement: { sql: "UPDATE items SET label='analyzed' WHERE id=1", parameters: [] } });
                    expect(analyzed).toMatchObject({ ok: true, operation: 'statement.explain', format: 'json' });
                    expect(await read()).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ value: 'changed' }] }] }] });
                }

                for (const mode of ['plan', 'analyze'] as const) {
                    const explanation = await connection.execute({ operation: 'statement.explain', target, accessMode: 'read', mode, statement });
                    expect(explanation).toMatchObject({ ok: true, operation: 'statement.explain',
                        format: mode === 'analyze' && fixture.client === 'mysql' ? 'text' : 'json' });
                    if (explanation.ok && explanation.operation === 'statement.explain' && explanation.format === 'json') {
                        expect(JSON.parse(explanation.plan)).toHaveProperty('query_block');
                        if (mode === 'analyze') expect(explanation.plan).toContain('"r_loops"');
                    }
                }

                for (const request of [
                    { kind: 'stats.read', group: 'size', selection: {} },
                    { kind: 'stats.read', group: 'tables', selection: { relation } },
                    { kind: 'stats.read', group: 'indexes', selection: { relation } },
                    { kind: 'stats.read', group: 'statements', selection: { page: { rows: 10 }, order: 'calls' } },
                    { kind: 'stats.read', group: 'activity', selection: { page: { rows: 10 } } },
                ] as const) {
                    const result = await connection.execute({ operation: 'stats.read', target, request });
                    expect(result).toMatchObject({ ok: true, observation: { engineId: 'mysql', group: request.group } });
                    expect(DatabaseOperationResultV1Schema.safeParse(result).success).toBe(true);
                    if (request.group === 'statements' && !fixture.instrumentation) {
                        expect(result).toMatchObject({ observation: { status: 'unavailable', reason: 'instrumentation_disabled' } });
                    } else {
                        expect(result).toMatchObject({ observation: { status: 'available' } });
                    }
                    if (request.group === 'activity') {
                        expect(result).toMatchObject({ observation: { data: [],
                            ...(fixture.client === 'mariadb' ? { coverage: { status: 'partial' } } : {}) } });
                    }
                    if (request.group === 'tables' && !fixture.instrumentation) {
                        expect(result).toMatchObject({ observation: { coverage: { status: 'partial', reasons: ['instrumentation_disabled'] }, data: [{ relation }] } });
                        if (result.ok && result.operation === 'stats.read' && result.observation.status === 'available' && result.observation.group === 'tables') {
                            expect(result.observation.data[0]).not.toHaveProperty('rowsRead');
                        }
                    }
                }

                if (fixture.client === 'mariadb') {
                    const activity = { operation: 'stats.read', target, request: {
                        kind: 'stats.read', group: 'activity', selection: { page: { rows: 10 } },
                    } } as const;
                    const reader = await openMysqlConnection(withDatabaseConnectionLogin(url, 'reader', 'native-reader'));
                    try {
                        expect(await reader.execute(activity)).toMatchObject({ ok: true, observation: { status: 'available',
                            coverage: { status: 'partial', reasons: ['partial_observation', 'visibility_restricted'] },
                            data: [],
                        } });
                    } finally { await reader.close(); }
                    const holder = await createConnection(login);
                    try {
                        await holder.beginTransaction();
                        await holder.query("UPDATE items SET label='locked' WHERE id=1");
                        const waiter = await openMysqlConnection(login);
                        const pending = waiter.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction',
                            statements: [{ sql: "UPDATE items SET label='waiter' WHERE id=1", parameters: [] }] });
                        try {
                            // Reading the InnoDB transaction tables resets MariaDB's 100 ms snapshot idle window.
                            await vi.waitFor(async () => {
                                expect(await connection.execute(activity)).toMatchObject({ ok: true, observation: {
                                    data: expect.arrayContaining([expect.objectContaining({ blockingKeys: [String(holder.threadId)] })]),
                                } });
                            }, { interval: 200, timeout: 60_000 });
                        } finally {
                            try { await holder.rollback(); await pending; }
                            finally { await waiter.close(); }
                        }
                    } finally { await holder.end(); }
                }

                const abort = new AbortController();
                const pending = connection.execute({ operation: 'statement.run', target, mode: 'read', statement: {
                    sql: 'SELECT SLEEP(60)', parameters: [],
                }, demand: { rows: 1 } }, abort.signal);
                await vi.waitFor(async () => {
                    expect((await sql(`SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE DB='${database}' AND INFO='SELECT SLEEP(60)'`)).stdout.trim()).toBe('1');
                }, { timeout: 60_000 });
                abort.abort();
                expect(await pending).toMatchObject({ ok: false, status: 'cancelled', code: 'database_cancelled' });
                expect((await sql(`SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE DB='${database}' AND INFO='SELECT SLEEP(60)'`)).stdout.trim()).toBe('0');
            } finally { await connection.close(); }
        } finally { await run('docker', ['stop', name]); }
    }, 120_000);
}

for (const fixture of workbenchFixtures) {
    it.skipIf(!fixture.image)(`bounds native index detail work on ${fixture.image ?? fixture.client}`, async () => {
        const name = `happier-workbench-index-cost-${randomUUID()}`;
        const database = 'native_fixture';
        await run('docker', ['run', '--detach', '--rm', '--name', name, '--network', 'none',
            '--env', 'MYSQL_ALLOW_EMPTY_PASSWORD=yes', '--env', `MYSQL_DATABASE=${database}`,
            fixture.image!, `--performance-schema=${fixture.instrumentation ? 'ON' : 'OFF'}`, '--innodb-use-native-aio=0']);
        const sql = (statement: string) => executeNativeContainerSql(name, fixture.client, statement);
        try {
            await vi.waitFor(async () => { expect((await sql('SELECT 1')).stdout.trim()).toBe('1'); }, { timeout: 60_000 });
            const connection = await openMysqlConnection(`${fixture.client}://root@unreachable.invalid/${database}`, undefined, {
                openStream: async () => openNativeContainerStream(name, true),
            });
            try {
                // Every native engine must return the same page after external DDL.
                // MySQL also exposes the number of rows through the instrumentation join.
                const indexNames = Array.from({ length: 30 }, (_, index) => `stats_ix_${index + 10}`);
                await sql(`CREATE TABLE ${database}.stats_cost (id INT, label VARCHAR(50),
                    ${indexNames.map(name => `INDEX ${name} (id, label)`).join(', ')}) ENGINE=InnoDB`);
                const indexRequest = { kind: 'stats.read', group: 'indexes',
                    selection: { schema: database, search: 'stats_cost', page: { rows: 4, offset: 12 } } } as const;
                const readIndexPage = async (names: readonly string[]) => {
                    expect(await connection.execute({ operation: 'stats.read', target, request: indexRequest }))
                        .toMatchObject({ ok: true, observation: { status: 'available', data: names.map(name => ({
                            name, columns: ['id', 'label'],
                        })) } });
                    if (fixture.client !== 'mysql') return;
                    const plan = compileMysqlStatsV1(indexRequest);
                    if (plan.status !== 'compiled') throw new Error('Expected native index stats SQL');
                    const [statement] = plan.statements;
                    const explanation = await sql(`EXPLAIN ANALYZE ${format(statement.sql, [...statement.parameters])}`);
                    const join = explanation.stdout.match(/Left hash join [^\r\n]*?`io`\.OBJECT_SCHEMA[^\r\n]*?actual time=[^\s]+ rows=([\d.]+) loops=(\d+)/iu);
                    expect(join, 'actual instrumentation join rows').not.toBeNull();
                    expect.soft(Number(join![1]) * Number(join![2]), 'instrumentation rows for the page and lookahead').toBeLessThanOrEqual(10);
                };
                const initialIndexPage = indexNames.slice(12, 16);
                await readIndexPage(initialIndexPage);
                await readIndexPage(initialIndexPage);
                await sql(`CREATE INDEX stats_ix_00 ON ${database}.stats_cost (id, label)`);
                await readIndexPage(indexNames.slice(11, 15));
            } finally { await connection.close(); }
        } finally { await run('docker', ['stop', name]); }
    }, 120_000);
}

it.skipIf(!image)('uses container-local MySQL authority with lossless native frames and cancellation on its borrowed streams', async () => {
    const name = `happier-native-mysql-${randomUUID()}`;
    await run('docker', ['run', '--detach', '--rm', '--name', name, '--network', 'none',
        '--env', 'MYSQL_ALLOW_EMPTY_PASSWORD=yes', '--env', 'MYSQL_DATABASE=native_fixture', image!]);
    const sql = (statement: string) => executeNativeContainerSql(name, 'mysql', statement);
    let opened = 0; let closed = 0;
    const openStream = async (containerLoopback = false) => {
        opened++;
        return openNativeContainerStream(name, containerLoopback, () => { closed++; });
    };
    try {
        await vi.waitFor(async () => { expect((await sql('SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=\'native_fixture\'')).stdout.trim()).toBe('1'); }, { timeout: 60_000 });
        await sql("CREATE USER 'happier_ro'@'127.0.0.1' IDENTIFIED BY 'native-fixture-password'; GRANT SELECT, SHOW VIEW ON native_fixture.* TO 'happier_ro'@'127.0.0.1'; CREATE TABLE native_fixture.items(id BIGINT PRIMARY KEY,note TEXT); INSERT INTO native_fixture.items VALUES(1,NULL)");
        // The host is deliberately unreachable. Every connection, including
        // cancellation, must consume the admitted container-local stream.
        const login = 'mysql://happier_ro:native-fixture-password@unreachable.invalid/native_fixture';
        await expect(openMysqlConnection(login, undefined, { openStream }))
            .rejects.toMatchObject({ code: 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED' });
        const connection = await openMysqlConnection(login, undefined, { openStream: () => openStream(true) });
        try {
            await sql('CREATE TABLE native_fixture.Équipe(id INT); CREATE TABLE native_fixture.equipe(id INT)');
            expect(await connection.execute({ operation: 'relations.list', target, search: 'équipe', page: { rows: 10 } }))
                .toMatchObject({ ok: true, relations: [{ relation: { schema: 'native_fixture', name: 'Équipe' } }] });
            expect(await connection.execute({ operation: 'relations.list', target, schema: 'native_fixture', exactName: 'items', page: { rows: 1 } }))
                .toMatchObject({ ok: true, relations: [{ relation: { schema: 'native_fixture', name: 'items' },
                    estimatedRows: '1', size: { bytes: expect.stringMatching(/^[1-9][0-9]*$/u) } }] });

            expect(await connection.execute({ operation: 'statement.run', target, mode: 'read', statement: {
                sql: "SELECT note AS duplicate, '' AS duplicate, CAST(9223372036854775807 AS SIGNED) AS exact FROM items WHERE id=?",
                parameters: [{ type: 'integer', value: '1' }],
            }, demand: { rows: 1 } })).toMatchObject({ ok: true, results: [{ columns: [{ name: 'duplicate' }, { name: 'duplicate' }, { name: 'exact' }],
                rows: [{ cells: [{ type: 'null' }, { type: 'text', value: '' }, { type: 'integer', value: '9223372036854775807' }] }] }] });
            expect(await connection.execute({ operation: 'statement.run', target, mode: 'read', statement: {
                sql: 'SELECT id FROM (SELECT 1 AS id UNION ALL SELECT 2 UNION ALL SELECT 3) fixture WHERE id > ? ORDER BY id',
                parameters: [{ type: 'integer', value: '0' }],
            }, demand: { rows: 1, window: { kind: 'rows', offset: 1 } } })).toMatchObject({ ok: true, results: [{
                rows: [{ cells: [{ type: 'integer', value: '2' }] }],
                completeness: { complete: false, reason: 'page', continuation: { kind: 'rerun', snapshot: false,
                    demand: { window: { kind: 'rows', offset: 2 } } } },
            }] });
            const size = await connection.execute({ operation: 'stats.read', target,
                request: { kind: 'stats.read', group: 'size', selection: {} } });
            expect(size).toMatchObject({ ok: true, operation: 'stats.read', observation: {
                status: 'available', engineId: 'mysql', scope: { database: 'native_fixture' },
                data: { bytes: expect.stringMatching(/^\d+$/u), measurement: 'table_bytes_estimate' },
            } });
            expect(DatabaseOperationResultV1Schema.safeParse(size).success).toBe(true);
            const relation = { schema: 'native_fixture', name: 'items' };
            const coverage = { status: 'partial', reasons: ['visibility_restricted'] };
            const tables = DatabaseOperationResultV1Schema.parse(await connection.execute({
                operation: 'stats.read', target, request: { kind: 'stats.read', group: 'tables', selection: { relation } },
            }));
            expect.soft(tables).toMatchObject({
                ok: true, operation: 'stats.read', observation: {
                    status: 'available', group: 'tables', coverage, data: [{ relation, estimatedRows: '1',
                        size: { measurement: 'table_bytes_estimate', bytes: expect.stringMatching(/^[1-9][0-9]*$/u) } }],
                },
            });
            if (tables.ok && tables.operation === 'stats.read' && tables.observation.status === 'available'
                && tables.observation.group === 'tables') {
                for (const counter of ['rowsRead', 'inserted', 'updated', 'deleted']) {
                    expect(tables.observation.data[0]).not.toHaveProperty(counter);
                }
            }
            const indexes = DatabaseOperationResultV1Schema.parse(await connection.execute({
                operation: 'stats.read', target, request: { kind: 'stats.read', group: 'indexes', selection: { relation } },
            }));
            expect.soft(indexes).toMatchObject({
                ok: true, operation: 'stats.read', observation: {
                    status: 'available', group: 'indexes', coverage,
                    data: [{ relation, name: 'PRIMARY', columns: ['id'], unique: true, primary: true, constraint: true }],
                },
            });
            if (indexes.ok && indexes.operation === 'stats.read' && indexes.observation.status === 'available'
                && indexes.observation.group === 'indexes') {
                expect(indexes.observation.data[0]).not.toHaveProperty('scans');
            }
            for (const request of [
                { kind: 'stats.read', group: 'statements', selection: { page: { rows: 10 }, order: 'calls' } },
                { kind: 'stats.read', group: 'activity', selection: { page: { rows: 10 } } },
            ] as const) {
                expect(await connection.execute({ operation: 'stats.read', target, request })).toMatchObject({
                    ok: true, operation: 'stats.read', observation: { status: 'unavailable', group: request.group, reason: 'visibility_restricted' },
                });
                expect(await connection.execute({ operation: 'statement.run', target, mode: 'read', statement: {
                    sql: 'SELECT 1', parameters: [],
                } })).toMatchObject({ ok: true });
            }
            expect(await connection.execute({ operation: 'statement.run', target, mode: 'read', statement: {
                sql: 'SELECT * FROM performance_schema.threads', parameters: [],
            } })).toMatchObject({ ok: false, code: 'database_engine_error', cause: { code: 'ER_TABLEACCESS_DENIED_ERROR' } });
            await sql(`GRANT SELECT ON performance_schema.table_io_waits_summary_by_table TO 'happier_ro'@'127.0.0.1';
                CREATE TABLE native_fixture.paging_a(id INT PRIMARY KEY);
                CREATE TABLE native_fixture.paging_b(id INT PRIMARY KEY);
                CREATE TABLE native_fixture.paging_z(id INT PRIMARY KEY, extra INT, INDEX(extra));`);
            for (const [offset, name] of ['paging_z', 'paging_a', 'paging_b'].entries()) {
                expect(await connection.execute({ operation: 'stats.read', target, request: {
                    kind: 'stats.read', group: 'tables',
                    selection: { schema: 'native_fixture', search: 'paging_', page: { rows: 1, offset } },
                } })).toMatchObject({ ok: true, observation: { status: 'available', data: [{ relation: { name } }] } });
            }
            await sql("GRANT SELECT (THREAD_ID) ON performance_schema.threads TO 'happier_ro'@'127.0.0.1'; GRANT SELECT ON performance_schema.events_statements_current TO 'happier_ro'@'127.0.0.1'; GRANT SELECT ON performance_schema.data_lock_waits TO 'happier_ro'@'127.0.0.1'");
            expect(await connection.execute({ operation: 'stats.read', target,
                request: { kind: 'stats.read', group: 'activity', selection: { page: { rows: 10 } } },
            })).toMatchObject({ ok: true, operation: 'stats.read', observation: {
                status: 'unavailable', group: 'activity', reason: 'visibility_restricted',
            } });
            expect(await connection.execute({ operation: 'statement.run', target, mode: 'read', statement: {
                sql: 'SELECT PROCESSLIST_STATE FROM performance_schema.threads', parameters: [],
            } })).toMatchObject({ ok: false, code: 'database_engine_error', cause: { code: 'ER_COLUMNACCESS_DENIED_ERROR' } });
            await sql("GRANT SELECT ON performance_schema.threads TO 'happier_ro'@'127.0.0.1'");
            expect(await connection.execute({ operation: 'stats.read', target,
                request: { kind: 'stats.read', group: 'activity', selection: { page: { rows: 10 } } },
            })).toMatchObject({ ok: true, operation: 'stats.read', observation: {
                status: 'available', group: 'activity', coverage: { status: 'partial', reasons: ['visibility_restricted'] },
            } });
            expect(await connection.execute({ operation: 'statement.run', target, mode: 'write', statement: {
                sql: "UPDATE items SET note='forbidden'", parameters: [],
            } })).toMatchObject({ ok: false });
            const cancellation = new AbortController();
            const pending = connection.execute({ operation: 'statement.run', target, mode: 'read', statement: {
                sql: 'SELECT SLEEP(60)', parameters: [],
            }, demand: { rows: 1 } }, cancellation.signal);
            await vi.waitFor(async () => {
                expect((await sql("SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE USER='happier_ro' AND INFO LIKE '%SLEEP(60)%'")).stdout.trim()).toBe('1');
            }, { timeout: 60_000 });
            cancellation.abort();
            expect(await pending).toMatchObject({ ok: false, status: 'cancelled', code: 'database_cancelled' });
        } finally { await connection.close(); }
        expect(closed).toBe(opened);
        expect(opened).toBe(3);
    } finally { await run('docker', ['stop', name]); }
}, 120_000);

it.skipIf(!image)('creates, verifies, and rotates a native TLS MySQL reader with exact schema grants', async () => {
    const name = `happier-native-mysql-read-role-${randomUUID()}`;
    await run('docker', ['run', '--detach', '--rm', '--name', name, '--publish', '127.0.0.1::3306',
        '--env', 'MYSQL_ROOT_PASSWORD=native-admin', '--env', 'MYSQL_ROOT_HOST=%', '--env', 'MYSQL_DATABASE=native_fixture', image!]);
    const sql = (statement: string) => run('docker', ['exec', '--env', 'MYSQL_PWD=native-admin', name,
        'mysql', '--protocol=TCP', '--host=127.0.0.1', '--user=root', '--batch', '--skip-column-names', '-e', statement]);
    try {
        await vi.waitFor(async () => { expect((await sql('SELECT 1')).stdout.trim()).toBe('1'); }, { timeout: 60_000 });
        await sql('CREATE TABLE native_fixture.items(id BIGINT PRIMARY KEY,note TEXT); CREATE DATABASE nativeXfixture; CREATE TABLE nativeXfixture.items(id BIGINT PRIMARY KEY)');
        const address = (await run('docker', ['port', name, '3306/tcp'])).stdout.trim();
        const base = `mysql://${address}/native_fixture`;
        const writer = await openMysqlConnection(withDatabaseConnectionLogin(base, 'root', 'native-admin'),
            undefined, { tls: { trust: 'encrypted_unverified' } });
        try {
            const exactRole = 'happier_ro_1234567890abcdef';
            const password = 'Synthetic-read-role-test-credential_123';
            const exactPlan = await writer.prepareReadRole(exactRole);
            await sql('SET GLOBAL log_raw=ON');
            try {
                expect(await writer.setupExactReadRole(exactPlan, { username: exactRole, password })).toMatchObject({
                    ok: false, code: 'database_read_role_password_logging', effectAttempted: false,
                });
                expect((await sql(`SELECT COUNT(*) FROM mysql.user WHERE user = '${exactRole}'`)).stdout.trim()).toBe('0');
            } finally { await sql('SET GLOBAL log_raw=OFF'); }
            await sql("SET GLOBAL log_output='TABLE'; SET GLOBAL general_log=ON; UPDATE performance_schema.setup_consumers SET ENABLED='YES' WHERE NAME='events_statements_history_long'");
            try {
                expect(await writer.setupExactReadRole(exactPlan, { username: exactRole, password })).toEqual({ ok: true });
                const generalLog = (await sql(`SELECT argument FROM mysql.general_log WHERE argument LIKE 'CREATE USER%'`)).stdout;
                const statementLog = (await sql("SELECT SQL_TEXT FROM performance_schema.events_statements_history_long WHERE EVENT_NAME='statement/sql/create_user'")).stdout;
                for (const log of [generalLog, statementLog]) {
                    expect(log.includes(exactRole)).toBe(true);
                    expect(log.includes(password)).toBe(false);
                }
            } finally { await sql('SET GLOBAL general_log=OFF'); }
            expect(await writer.setupExactReadRole(exactPlan, { username: exactRole, password })).toEqual({ ok: true });
            expect(await writer.setupExactReadRole(exactPlan, { username: exactRole, password: 'Wrong-password-123' })).toMatchObject({ ok: false, status: 'failed' });
            const exactReader = await openMysqlConnection(withDatabaseConnectionLogin(base, exactRole, password),
                undefined, { tls: { trust: 'encrypted_unverified' } });
            try { expect(await exactReader.verifyReadRole()).toEqual({ ok: true }); }
            finally { await exactReader.close(); }
            await sql(`GRANT UPDATE ON native_fixture.items TO '${exactRole}'@'%'`);
            expect(await writer.setupExactReadRole(exactPlan, { username: exactRole, password })).toMatchObject({ ok: false, code: 'database_read_role_not_read_only' });
            await sql(`ALTER USER '${exactRole}'@'%' ACCOUNT LOCK`);
            expect(await writer.setupExactReadRole(exactPlan, { username: exactRole, password })).toMatchObject({ ok: false, status: 'outcome_unknown' });
            await expect(openMysqlConnection(withDatabaseConnectionLogin(base, exactRole, password),
                undefined, { tls: { trust: 'encrypted_unverified' } })).rejects.toMatchObject({ code: 'ER_ACCOUNT_HAS_BEEN_LOCKED' });

            const partialRole = 'happier_ro_1234567890abcdee';
            const partialPlan = await writer.prepareReadRole(partialRole);
            await sql(`CREATE USER '${partialRole}'@'%' IDENTIFIED BY '${password}' REQUIRE SSL ACCOUNT LOCK`);
            expect(await writer.setupExactReadRole(partialPlan, { username: partialRole, password: 'Wrong-password-123' })).toMatchObject({
                ok: false, status: 'failed',
            });
            await expect(openMysqlConnection(withDatabaseConnectionLogin(base, partialRole, password),
                undefined, { tls: { trust: 'encrypted_unverified' } })).rejects.toMatchObject({ code: 'ER_ACCOUNT_HAS_BEEN_LOCKED' });
            expect(await writer.setupExactReadRole(partialPlan, { username: partialRole, password })).toEqual({ ok: true });
            const resumedReader = await openMysqlConnection(withDatabaseConnectionLogin(base, partialRole, password),
                undefined, { tls: { trust: 'encrypted_unverified' } });
            try {
                expect(await resumedReader.verifyReadRole()).toEqual({ ok: true });
                const connectReader = (candidatePassword: string) => openMysqlConnection(
                    withDatabaseConnectionLogin(base, partialRole, candidatePassword), undefined,
                    { tls: { trust: 'encrypted_unverified' } });
                expect(await writer.retireReadRole(partialRole)).toEqual({ ok: true });
                await expect(connectReader(password)).rejects.toMatchObject({ code: 'ER_ACCOUNT_HAS_BEEN_LOCKED' });
                expect(await writer.retireReadRole(partialRole, undefined, { remove: true })).toEqual({ ok: true });
                expect(await writer.retireReadRole(partialRole, undefined, { remove: true })).toEqual({ ok: true });
                const replacementPassword = 'Synthetic-fresh-read-role-test_123';
                expect(await writer.setupExactReadRole(partialPlan, { username: partialRole, password: replacementPassword })).toEqual({ ok: true });
                await expect(connectReader(password)).rejects.toMatchObject({ code: 'ER_ACCESS_DENIED_ERROR' });
                const replacement = await connectReader(replacementPassword);
                try { expect(await replacement.verifyReadRole()).toEqual({ ok: true }); }
                finally { await replacement.close(); }
            } finally { await resumedReader.close(); }

            const role = 'happier_ro_0123456789abcdef';
            expect(await writer.verifyReadRole()).toMatchObject({ ok: false, code: 'database_read_role_not_read_only' });
            const plan = await writer.prepareReadRole(role);
            expect(plan.statements[1]).toContain('`native\\_fixture`.*');
            const result = await writer.setupReadRole(plan);
            expect(result.ok ? { ok: true } : result).toEqual({ ok: true });
            if (!result.ok) return;
            const login = withDatabaseConnectionLogin(base, role, result.password);
            await expect(openMysqlConnection(login)).rejects.toMatchObject({ code: 'ER_ACCESS_DENIED_ERROR' });
            // Verified mode cannot authenticate a loopback IP; the autogenerated certificate is reached encrypted but unverified.
            const ca = (await run('docker', ['exec', name, 'cat', '/var/lib/mysql/ca.pem'])).stdout;
            await expect(openMysqlConnection(login, undefined, { tls: { ca } }))
                .rejects.toMatchObject({ failure: { code: 'database_read_role_tls_hostname_required' } });
            const reader = await openMysqlConnection(login, undefined, { tls: { trust: 'encrypted_unverified' } });
            try {
                expect(await reader.verifyReadRole()).toEqual({ ok: true });
                for (const [sql, mode, expected] of [
                    ['SELECT id FROM items', 'read', { ok: true }],
                    ['SELECT id FROM nativeXfixture.items', 'read', { ok: false, cause: { code: 'ER_TABLEACCESS_DENIED_ERROR' } }],
                    ['UPDATE items SET note = NULL', 'write', { ok: false, cause: { code: 'ER_TABLEACCESS_DENIED_ERROR' } }],
                ] as const) {
                    const statement = { sql, parameters: [] };
                    const operation = mode === 'read' ? { mode, statement } : { mode, statements: [statement] };
                    expect(await reader.execute({ operation: 'statement.run', target, ...operation })).toMatchObject(expected);
                }
                await sql(`GRANT UPDATE ON native_fixture.items TO '${role}'@'%'`);
                expect(await reader.verifyReadRole()).toMatchObject({ ok: false, code: 'database_read_role_not_read_only' });
            } finally { await reader.close(); }
        } finally { await writer.close(); }
    } finally { await run('docker', ['stop', name]); }
}, 240_000);


it.skipIf(!image)('reports Activity as unavailable when MySQL Performance Schema is off', async () => {
    const name = `happier-native-mysql-no-perf-schema-${randomUUID()}`;
    await run('docker', ['run', '--detach', '--rm', '--name', name, '--publish', '127.0.0.1::3306',
        '--env', 'MYSQL_ROOT_PASSWORD=native-admin', '--env', 'MYSQL_ROOT_HOST=%', '--env', 'MYSQL_DATABASE=native_fixture',
        image!, '--performance-schema=OFF']);
    const sql = (statement: string) => run('docker', ['exec', '--env', 'MYSQL_PWD=native-admin', name,
        'mysql', '--protocol=TCP', '--host=127.0.0.1', '--user=root', '--batch', '--skip-column-names', '-e', statement]);
    try {
        await vi.waitFor(async () => { expect((await sql('SELECT @@performance_schema')).stdout.trim()).toBe('0'); }, { timeout: 60_000 });
        await sql('CREATE TABLE native_fixture.items(id INT PRIMARY KEY)');
        const address = (await run('docker', ['port', name, '3306/tcp'])).stdout.trim();
        const connection = await openMysqlConnection(withDatabaseConnectionLogin(`mysql://${address}/native_fixture`, 'root', 'native-admin'));
        try {
            expect(await connection.execute({ operation: 'relations.list', target, schema: 'native_fixture', page: { rows: 10 } }))
                .toMatchObject({ ok: true, relations: [{ relation: { schema: 'native_fixture', name: 'items' } }] });
            expect(await connection.execute({ operation: 'stats.read', target,
                request: { kind: 'stats.read', group: 'activity', selection: { page: { rows: 10 } } },
            })).toMatchObject({ ok: true, operation: 'stats.read', observation: {
                status: 'unavailable', group: 'activity', reason: 'instrumentation_disabled',
            } });
        } finally { await connection.close(); }
    } finally { await run('docker', ['stop', name]); }
}, 120_000);
