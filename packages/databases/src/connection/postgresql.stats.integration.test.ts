import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import { openPostgresqlConnection } from './postgresql.js';

const run = promisify(execFile);
const binaries = process.env.HAPPIER_TEST_POSTGRES_BIN ?? '/usr/lib/postgresql/16/bin';
const target = { kind: 'connection', ownerAccountId: 'account', connectionId: 'fixture' } as const;

it('reports native statistics prerequisites and visibility restrictions while keeping ordinary reads usable', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dbw-pg-unloaded-'));
    let ownedPid: string | undefined;
    let connection: Awaited<ReturnType<typeof openPostgresqlConnection>> | undefined;
    try {
        await run(join(binaries, 'initdb'), ['-D', join(directory, 'data'), '-A', 'trust', '-U', 'fixture', '--no-locale', '-E', 'UTF8']);
        await run(join(binaries, 'pg_ctl'), ['-D', join(directory, 'data'), '-l', join(directory, 'postgres.log'),
            '-o', `-c listen_addresses='' -c shared_preload_libraries='' -k ${directory}`, '-w', 'start']);
        ownedPid = (await readFile(join(directory, 'data/postmaster.pid'), 'utf8')).split('\n')[0];
        await run(join(binaries, 'psql'), ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', directory, '-U', 'fixture', '-d', 'postgres',
            '-c', 'CREATE EXTENSION pg_stat_statements']);
        connection = await openPostgresqlConnection(`postgresql://fixture@localhost/postgres?host=${encodeURIComponent(directory)}`);
        const read = { operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT 1 AS control', parameters: [] } } as const;
        expect(await connection.execute(read)).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'integer', value: '1' }] }] }] });
        expect(await connection.execute({ operation: 'stats.read', target, request: {
            kind: 'stats.read', group: 'statements', selection: { page: { rows: 10 }, order: 'calls' },
        } })).toMatchObject({ ok: true, operation: 'stats.read', observation: {
            status: 'unavailable', group: 'statements', reason: 'preload_restart_required', scope: { database: 'postgres' },
        } });
        expect(await connection.execute(read)).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'integer', value: '1' }] }] }] });
        // The same SQLSTATE from ordinary user SQL is an engine failure, never a statistics diagnosis.
        expect(await connection.execute({ ...read, statement: { sql: 'SELECT * FROM pg_stat_statements', parameters: [] } }))
            .toMatchObject({ ok: false, code: 'database_engine_error', cause: { code: '55000' } });
        expect(await connection.execute(read)).toMatchObject({ ok: true });
        const advice = await openPostgresqlConnection(`postgresql://fixture@localhost/postgres?host=${encodeURIComponent(directory)}`,
            undefined, { sessionGuardSql: "SET lock_timeout = '100ms'" });
        const catalogLock = new Client({ host: directory, user: 'fixture', database: 'postgres' });
        try {
            await catalogLock.connect();
            await catalogLock.query('BEGIN');
            await catalogLock.query('LOCK TABLE pg_catalog.pg_extension IN ACCESS EXCLUSIVE MODE');
            expect(await advice.execute({ operation: 'stats.read', target, request: {
                kind: 'stats.read', group: 'indexAdvice', selection: { statementKey: '1' },
            } })).toMatchObject({ ok: false, status: 'failed', code: 'database_engine_error', cause: {
                source: 'engine', code: '55P03', message: 'canceling statement due to lock timeout',
            } });
        } finally {
            await catalogLock.end();
            await advice.close();
        }
        await run(join(binaries, 'psql'), ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', directory, '-U', 'fixture', '-d', 'postgres',
            '-c', 'CREATE ROLE stats_reader LOGIN; CREATE TABLE items(id integer PRIMARY KEY); GRANT SELECT ON items TO stats_reader; REVOKE SELECT ON pg_stat_statements FROM PUBLIC; REVOKE EXECUTE ON FUNCTION pg_catalog.pg_database_size(name), pg_catalog.pg_relation_size(regclass), pg_catalog.pg_stat_get_activity(integer) FROM PUBLIC']);
        const restricted = await openPostgresqlConnection(`postgresql://stats_reader@localhost/postgres?host=${encodeURIComponent(directory)}`);
        try {
            expect(await restricted.execute(read)).toMatchObject({ ok: true });
            for (const request of [
                { kind: 'stats.read', group: 'statements', selection: { page: { rows: 10 }, order: 'calls' } },
                { kind: 'stats.read', group: 'size', selection: {} },
                { kind: 'stats.read', group: 'activity', selection: { page: { rows: 10 } } },
            ] as const) {
                expect(await restricted.execute({ operation: 'stats.read', target, request })).toMatchObject({
                    ok: true, operation: 'stats.read', observation: { status: 'unavailable', group: request.group, reason: 'visibility_restricted' },
                });
                expect(await restricted.execute(read)).toMatchObject({ ok: true });
            }
            for (const group of ['tables', 'indexes'] as const) {
                expect(await restricted.execute({ operation: 'stats.read', target, request: {
                    kind: 'stats.read', group, selection: { schema: 'public', page: { rows: 10 } },
                } })).toMatchObject({ ok: true, observation: { group, status: 'available' } });
            }
            expect(await restricted.execute({ ...read, statement: { sql: 'SELECT pg_database_size(current_database())', parameters: [] } }))
                .toMatchObject({ ok: false, code: 'database_engine_error', cause: { code: '42501' } });
            expect(await restricted.execute({ ...read, statement: { sql: 'SELECT * FROM missing_relation', parameters: [] } }))
                .toMatchObject({ ok: false, code: 'database_engine_error', cause: { code: '42P01' } });
            expect(await connection.execute({ operation: 'stats.read', target, request: {
                kind: 'stats.read', group: 'activity', selection: { activityKey: 'not-an-integer' },
            } })).toMatchObject({ ok: false, code: 'database_engine_error', cause: { code: '22P02' } });
        } finally { await restricted.close(); }
    } finally {
        await connection?.close();
        if (ownedPid && ownedPid === (await readFile(join(directory, 'data/postmaster.pid'), 'utf8')).split('\n')[0]) {
            await run(join(binaries, 'pg_ctl'), ['-D', join(directory, 'data'), '-m', 'immediate', '-w', 'stop']);
        }
        await rm(directory, { recursive: true, force: true });
    }
}, 30000);

const managed = {
    kind: 'managed_deployment', environment: { serverId: 'home', projectSourceId: 'project', environmentId: 'environment' },
    targetLinkId: 'selected-link', contribution: { pluginId: 'fixture.provider', contributionId: 'postgres' },
    platformProjectId: 'provider-project', branchId: 'branch', database: 'postgres',
} as const;

it.each([
    [managed, true], [managed, false], [target, true], [target, false],
] as const)('enables statistics through the selected PostgreSQL login (%j, preloaded: %s)', async (selected, preloaded) => {
    const directory = await mkdtemp(join(tmpdir(), 'dbw-pg-enable-'));
    const data = join(directory, 'data');
    const psql = (sql: string) => run(join(binaries, 'psql'), ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1',
        '-h', directory, '-U', 'fixture', '-d', 'postgres', '-c', sql]);
    let started = false;
    try {
        await run(join(binaries, 'initdb'), ['-D', data, '-A', 'trust', '-U', 'fixture', '--no-locale', '-E', 'UTF8']);
        await run(join(binaries, 'pg_ctl'), ['-D', data, '-l', join(directory, 'postgres.log'),
            '-o', `-c listen_addresses='' -c shared_preload_libraries='${preloaded ? 'pg_stat_statements' : ''}' -k ${directory}`, '-w', 'start']);
        started = true;
        await psql('CREATE ROLE stats_writer LOGIN; GRANT pg_read_all_settings TO stats_writer');
        const installed = async () => (await psql("SELECT extowner::regrole FROM pg_extension WHERE extname = 'pg_stat_statements'")).stdout.trim();
        const enable = async (login: string) => {
            const connection = await openPostgresqlConnection(`postgresql://${login}@localhost/postgres?host=${encodeURIComponent(directory)}`);
            try {
                const read = { operation: 'stats.read', target: selected, request: {
                    kind: 'stats.read', group: 'statements', selection: { page: { rows: 10 }, order: 'calls' },
                } } as const;
                if (preloaded) expect(await connection.execute(read)).toMatchObject({
                    ok: true, observation: { status: 'unavailable', reason: 'extension_missing' },
                });
                const result = await connection.execute({ operation: 'stats.enable', target: selected });
                if (preloaded && login === 'fixture') expect(await connection.execute(read)).toMatchObject({
                    ok: true, observation: { status: 'available', group: 'statements' },
                });
                return result;
            } finally { await connection.close(); }
        };
        if (preloaded) {
            const denied = await enable('stats_writer');
            expect(denied).toMatchObject({ ok: false, status: 'unavailable', code: 'database_statistics_extension_privilege_required' });
            expect(await installed()).toBe('');
        }
        expect(await enable('fixture')).toEqual({
            ok: true, operation: 'stats.enable', status: preloaded ? 'enabled' : 'restart_required',
        });
        expect(await installed()).toBe(preloaded ? 'fixture' : '');
    } finally {
        if (started) await run(join(binaries, 'pg_ctl'), ['-D', data, '-m', 'immediate', '-w', 'stop']);
        await rm(directory, { recursive: true, force: true });
    }
}, 30000);

it('preserves user statement counts and Activity while excluding Workbench metadata and sessions', async () => {
    // F5d: the Data page's exact operands (size, empty selection; statements by totalTime, 50 rows from 0) on a loaded extension.
    const directory = await mkdtemp(join(tmpdir(), 'dbw-pg-loaded-'));
    let ownedPid: string | undefined;
    let external: Client | undefined;
    const opened: Awaited<ReturnType<typeof openPostgresqlConnection>>[] = [];
    const postgresLog = join(directory, 'postgres.log');
    const setupQueries = async () => (await readFile(postgresLog, 'utf8')).split('\n')
        .filter(line => line.includes('LEFT JOIN pg_catalog.pg_extension e ON e.extname=')).length;
    try {
        await run(join(binaries, 'initdb'), ['-D', join(directory, 'data'), '-A', 'trust', '-U', 'fixture', '--no-locale', '-E', 'UTF8']);
        await run(join(binaries, 'pg_ctl'), ['-D', join(directory, 'data'), '-l', postgresLog,
            '-o', `-c listen_addresses='' -c shared_preload_libraries=pg_stat_statements -c log_statement=all -k ${directory}`, '-w', 'start']);
        ownedPid = (await readFile(join(directory, 'data/postmaster.pid'), 'utf8')).split('\n')[0];
        await run(join(binaries, 'psql'), ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', directory, '-U', 'fixture', '-d', 'postgres',
            '-c', `CREATE EXTENSION pg_stat_statements; CREATE ROLE happier_ro LOGIN NOSUPERUSER; GRANT pg_read_all_data TO happier_ro;
                CREATE TABLE items(id int PRIMARY KEY); CREATE VIEW item_view AS SELECT * FROM items;
                CREATE MATERIALIZED VIEW item_snapshot AS SELECT * FROM items;`]);
        const requests = [
            { kind: 'stats.read', group: 'size', selection: {} },
            { kind: 'stats.read', group: 'statements', selection: { order: 'totalTime', page: { rows: 50, offset: 0 } } },
        ] as const;
        external = new Client({ host: directory, user: 'happier_ro', database: 'postgres', application_name: 'fixture-user' });
        await external.connect();
        const externalActivityKey = String((await external.query<{ pid: number }>('SELECT pg_catalog.pg_backend_pid() AS pid')).rows[0]!.pid);
        await external.query('BEGIN READ ONLY');
        await external.query("SET LOCAL statement_timeout = '20s'");
        await external.query('COMMIT');
        for (const login of ['fixture', 'happier_ro']) {
            const address = new URL(`postgresql://${login}@localhost/postgres?host=${encodeURIComponent(directory)}&application_name=fixture-client`);
            address.searchParams.set('options', '-c statement_timeout=20s -c search_path=public');
            const connection = await openPostgresqlConnection(address.href, undefined, { access: 'read' });
            opened.push(connection);
            for (const request of requests) {
                const settled = await connection.execute({ operation: 'stats.read', target, request });
                expect(settled, `${login} ${request.group}`).toMatchObject({ ok: true, operation: 'stats.read',
                    observation: { group: request.group } });
            }
        }
        const connection = opened[1]!;
        const read = (sql: string) => connection.execute({ operation: 'statement.run', target, mode: 'read', statement: { sql, parameters: [] } });
        const schemaList = await connection.execute({ operation: 'schemas.list', target, page: { rows: 20 } });
        expect(schemaList).toMatchObject({ ok: true, schemas: expect.arrayContaining([{ name: 'public' }]) });
        const catalog = await connection.execute({ operation: 'relations.list', target, schema: 'public', page: { rows: 20 } });
        expect(catalog).toMatchObject({ ok: true, relations: [
            { relation: { name: 'item_snapshot' }, kind: 'materialized_view' },
            { relation: { name: 'item_view' }, kind: 'view' },
            { relation: { name: 'items' }, kind: 'table' },
            { relation: { name: 'pg_stat_statements' }, kind: 'view' },
            { relation: { name: 'pg_stat_statements_info' }, kind: 'view' },
        ] });
        const workbenchSessions = (await external.query<{ pid: number }>(`
            SELECT pid FROM pg_catalog.pg_stat_activity
            WHERE datname = current_database() AND application_name = 'happier-database-workbench'
        `)).rows;
        expect(workbenchSessions).toHaveLength(2);
        const activity = await connection.execute({ operation: 'stats.read', target, request: {
            kind: 'stats.read', group: 'activity', selection: { page: { rows: 20 } },
        } });
        expect(activity).toMatchObject({ ok: true, operation: 'stats.read', observation: { group: 'activity', status: 'available' } });
        if (!activity.ok || activity.operation !== 'stats.read' || activity.observation.status !== 'available' || activity.observation.group !== 'activity') {
            throw new Error('Activity control failed');
        }
        const activityKeys = activity.observation.data.map(row => row.key);
        expect(activityKeys).toContain(externalActivityKey);
        for (const { pid } of workbenchSessions) expect.soft(activityKeys).not.toContain(String(pid));

        const holder = new Client({ host: directory, user: 'fixture', database: 'postgres' });
        await holder.connect();
        const holderKey = String((await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid);
        let waitingRead: Promise<unknown> | undefined;
        let reads: Promise<unknown> | undefined;
        try {
            await holder.query('BEGIN');
            await holder.query('LOCK TABLE public.items IN ACCESS EXCLUSIVE MODE');
            waitingRead = external.query('SELECT * FROM public.items');
            const blockers = async (pid: string) => (await holder.query<{ blockers: number[] }>(
                'SELECT pg_blocking_pids($1) AS blockers', [pid],
            )).rows[0]!.blockers.map(String);
            await expect.poll(() => blockers(externalActivityKey)).toEqual([holderKey]);

            const relation = { schema: 'public', name: 'items' };
            const catalogRead = connection.execute({ operation: 'relations.list', target, schema: 'public', page: { rows: 20 } });
            const activityRead = connection.execute({ operation: 'stats.read', target, request: {
                kind: 'stats.read', group: 'activity', selection: { page: { rows: 20 } },
            } });
            const tableRead = connection.execute({ operation: 'stats.read', target, request: {
                kind: 'stats.read', group: 'tables', selection: { relation },
            } });
            const sizeRead = connection.execute({ operation: 'stats.read', target, request: {
                kind: 'stats.read', group: 'size', selection: { relation },
            } });
            const queued = Promise.all([catalogRead, activityRead, tableRead, sizeRead]);
            reads = queued;
            let completed = false;
            void queued.then(() => { completed = true; });
            const observed = async () => {
                if (completed) return 'complete';
                await holder.query('SELECT pg_stat_clear_snapshot()');
                return (await holder.query<{ query: string }>(`
                    SELECT query FROM pg_stat_activity WHERE application_name='happier-database-workbench'
                    AND $1::int = ANY(pg_blocking_pids(pid))
                `, [holderKey])).rows[0]?.query ?? 'running';
            };
            await expect.poll(async () => await observed() !== 'running').toBe(true);
            expect(await observed()).toBe('complete');
            const [lockedCatalog, lockedActivity, lockedTable, lockedSize] = await queued;
            expect(lockedCatalog).toMatchObject({ ok: true, relations: expect.arrayContaining([expect.objectContaining({ relation })]) });
            expect(lockedActivity).toMatchObject({ ok: true, observation: { group: 'activity', status: 'available', data: expect.arrayContaining([
                expect.objectContaining({ key: holderKey, locks: expect.arrayContaining([{ relation: 'items', mode: 'AccessExclusiveLock', granted: true }]) }),
                expect.objectContaining({ key: externalActivityKey, waitClass: 'Lock', blockingKeys: [holderKey] }),
            ]) } });
            expect(lockedTable).toMatchObject({ ok: true, observation: { group: 'tables', status: 'available', data: [{ relation }] } });
            expect(lockedSize).toMatchObject({ ok: true, observation: { group: 'size', status: 'available' } });
            expect(await blockers(externalActivityKey)).toEqual([holderKey]);
        } finally {
            await holder.end();
            await waitingRead;
            await reads;
        }

        const statementPage = await connection.execute({ operation: 'stats.read', target, request: requests[1] });
        expect(statementPage).toMatchObject({ ok: true, observation: { group: 'statements', status: 'available',
            data: expect.arrayContaining([
                expect.objectContaining({ shape: expect.stringMatching(/^set local statement_timeout\b/u), calls: '1' }),
            ]) } });
        if (!statementPage.ok || statementPage.operation !== 'stats.read' || statementPage.observation.status !== 'available' || statementPage.observation.group !== 'statements') {
            throw new Error('Statement statistics unavailable');
        }
        expect(statementPage.observation.data.filter(row => /^(begin|commit)\b/u.test(row.shape ?? ''))).toEqual([]);

        expect(await read('SHOW statement_timeout')).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: '20s' }] }] }] });
        expect(await read('SHOW search_path')).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: 'public' }] }] }] });
        expect(await read('SHOW default_transaction_read_only')).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: 'on' }] }] }] });
        const privilegedRead = (sql: string) => opened[0]!.execute({ operation: 'statement.run', target, mode: 'read', statement: { sql, parameters: [] } });
        expect(await privilegedRead("SELECT pg_catalog.set_config('default_transaction_read_only', 'off', false)")).toMatchObject({ ok: true });
        expect(await privilegedRead('INSERT INTO items VALUES (1)')).toMatchObject({ ok: false, cause: { code: '25006' } });
        const manualSizeSql = 'SELECT pg_catalog.pg_database_size(current_database())::text AS size_bytes';
        for (let i = 0; i < 2; i++) expect(await read(manualSizeSql)).toMatchObject({ ok: true });

        const statements = await connection.execute({ operation: 'stats.read', target, request: requests[1] });
        expect(statements).toMatchObject({ ok: true, operation: 'stats.read', observation: { group: 'statements', status: 'available' } });
        if (!statements.ok || statements.operation !== 'stats.read' || statements.observation.status !== 'available' || statements.observation.group !== 'statements') {
            throw new Error('Statements control failed');
        }
        const statementRows = statements.observation.data;
        expect.soft(statementRows.filter(row => row.shape?.includes('pg_database_size'))).toMatchObject([{ calls: '2', rows: '2' }]);
        expect.soft(statementRows.filter(row => row.shape?.includes('pg_namespace'))).toEqual([]);
        expect.soft(statementRows.filter(row => row.shape?.includes('pg_stat_statements'))).toEqual([]);

        const otherUser = new Client({ host: directory, user: 'fixture', database: 'postgres' });
        try {
            await otherUser.connect();
            for (let i = 0; i < 16; i++) {
                await otherUser.query('SELECT max(id) FROM public.items');
                await otherUser.query('SELECT min(id) FROM public.items');
            }
        } finally {
            await otherUser.end();
        }
        for (let i = 0; i < 12; i++) await external.query('SELECT count(*) FROM public.items');
        for (let i = 0; i < 8; i++) await external.query('SELECT sum(id) FROM public.items');

        const ranked = (offset: number) => connection.execute({ operation: 'stats.read', target, request: {
            kind: 'stats.read', group: 'statements', selection: { order: 'calls', page: { rows: 1, offset } },
        } });
        expect(await ranked(0)).toMatchObject({ ok: true, observation: {
            status: 'available', data: [{ shape: expect.stringMatching(/count\s*\(\s*\*\s*\)/u), calls: '12' }],
            coverage: { status: 'partial', reasons: expect.arrayContaining(['visibility_restricted']) },
            completeness: { complete: false, continuation: { kind: 'stats', offset: 1 } },
        } });
        expect(await ranked(1)).toMatchObject({ ok: true, observation: {
            status: 'available', data: [{ shape: expect.stringMatching(/sum\s*\(\s*id\s*\)/u), calls: '8' }],
            completeness: { complete: false, continuation: { kind: 'stats', offset: 2 } },
        } });

        // External DDL leaves the opened demand's setup facts intact until Refresh.
        const admin = new Client({ host: directory, user: 'fixture', database: 'postgres' });
        try {
            await admin.connect();
            await admin.query('DROP EXTENSION pg_stat_statements');
            const missing = { ok: true, operation: 'stats.read', observation: { status: 'unavailable', reason: 'extension_missing' } };
            const statementRequest = { operation: 'stats.read', target, request: requests[1] } as const;
            const setupAtOpen = await setupQueries();
            expect(setupAtOpen).toBeGreaterThan(0);
            expect(await connection.execute(statementRequest)).toMatchObject({
                ok: false, code: 'database_engine_error', cause: { code: '42P01' },
            });
            expect(await setupQueries()).toBe(setupAtOpen);
            expect(await read('SELECT 1')).toMatchObject({ ok: true });

            const absent = await openPostgresqlConnection(
                `postgresql://happier_ro@localhost/postgres?host=${encodeURIComponent(directory)}`, undefined, { access: 'read' });
            opened.push(absent);
            expect(await absent.execute(statementRequest)).toMatchObject(missing);
            expect(await setupQueries()).toBe(setupAtOpen + 1);
            expect(await absent.execute(statementRequest)).toMatchObject(missing);
            expect(await absent.execute({ operation: 'stats.read', target, request: {
                kind: 'stats.read', group: 'indexAdvice', selection: { statementKey: '1' },
            } })).toMatchObject({ ok: true, operation: 'stats.read', observation: {
                status: 'unavailable', reason: 'hypopg_missing',
            } });
            expect(await setupQueries()).toBe(setupAtOpen + 1);
            await admin.query('CREATE EXTENSION pg_stat_statements');
            expect(await absent.execute(statementRequest)).toMatchObject(missing);
            const refreshed = await openPostgresqlConnection(
                `postgresql://happier_ro@localhost/postgres?host=${encodeURIComponent(directory)}`, undefined, { access: 'read' });
            opened.push(refreshed);
            expect(await refreshed.execute(statementRequest)).toMatchObject({
                ok: true, observation: { status: 'available', group: 'statements' },
            });
            expect(await setupQueries()).toBe(setupAtOpen + 2);
        } finally { await admin.end(); }
    } finally {
        await external?.end();
        for (const connection of opened) await connection.close().catch(() => {});
        if (ownedPid && ownedPid === (await readFile(join(directory, 'data/postmaster.pid'), 'utf8')).split('\n')[0]) {
            await run(join(binaries, 'pg_ctl'), ['-D', join(directory, 'data'), '-m', 'immediate', '-w', 'stop']);
        }
        await rm(directory, { recursive: true, force: true });
    }
}, 30000);
