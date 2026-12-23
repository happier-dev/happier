import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DatabaseContinuationV1Schema, type DatabaseStatsReadV1 } from '@happier-dev/plugin-sdk/database';
import { compilePostgresqlStatsV1 } from './stats.js';
import { executePostgresqlOperation, type PostgresqlQuery } from './operations.js';
import { compilePostgresqlSetupV1, decodePostgresqlSetupV1 } from './setup.js';
import type { DatabaseStatsNativeRowV1, DatabaseStatsSqlPlanV1 } from '../stats.js';

const binaries = process.env.HAPPIER_DATABASE_STATS_POSTGRES_BIN ?? '';

type PlanNode = Readonly<{
    'Function Name'?: string;
    'Actual Loops': number;
    Plans?: readonly PlanNode[];
}>;

function functionScans(plan: PlanNode, functionName: string): number {
    return (plan['Function Name'] === functionName ? plan['Actual Loops'] : 0)
        + (plan.Plans ?? []).reduce((count, child) => count + functionScans(child, functionName), 0);
}
/** Opt in with installed server binaries; uses only its temporary cluster. */
describe.skipIf(!binaries)('PostgreSQL stats against a real engine', () => {
    let directory = '';
    let data = '';
    let socket = '';
    let started = false;
    let ownedPid: number | undefined;
    function psql(sql: string, database = 'postgres'): string {
        return execFileSync(join(binaries, 'psql'), ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-U', 'postgres', '-d', database, '-c', sql], { encoding: 'utf8' });
    }
    function execute(plan: DatabaseStatsSqlPlanV1, database = 'postgres') {
        expect(plan.status).toBe('compiled');
        if (plan.status !== 'compiled') throw new Error(plan.reason);
        expect(plan.statements).toHaveLength(1);
        const statement = plan.statements[0]!;
        const parameters = statement.parameters.map(value => typeof value === 'number' ? String(value) : `'${value.replaceAll("'", "''")}'`).join(',');
        const output = psql(`PREPARE stats_query AS SELECT row_to_json(r) FROM (${statement.sql}) r; EXECUTE stats_query${parameters ? `(${parameters})` : ''}`, database);
        const rows = output.trim() ? output.trim().split('\n').map(line => JSON.parse(line) as DatabaseStatsNativeRowV1) : [];
        return plan.decode([rows], { observedAtMs: 1000, database,
            intervalBasis: { bindingKey: 'test-cluster', databaseIdentity: database, selectionKey: 'selected' } });
    }
    beforeAll(() => {
        directory = mkdtempSync(join(tmpdir(), 'dbw-stats-pg-'));
        data = join(directory, 'data');
        socket = join(directory, 'socket');
        mkdirSync(socket);
        execFileSync(join(binaries, 'initdb'), ['-D', data, '-U', 'postgres', '--auth=trust', '--no-locale'], { stdio: 'pipe' });
        execFileSync(join(binaries, 'pg_ctl'), ['-D', data, '-l', join(directory, 'postgres.log'), '-o', `-F -h '' -k ${socket} -c shared_preload_libraries=pg_stat_statements`, '-w', 'start'], { stdio: 'pipe' });
        started = true;
        ownedPid = Number(readFileSync(join(data, 'postmaster.pid'), 'utf8').split('\n')[0]);
        psql(`CREATE SCHEMA selected; CREATE SCHEMA neighbor; CREATE TABLE selected.items(id bigint PRIMARY KEY, value text);
            CREATE TABLE neighbor.private(id bigint); INSERT INTO selected.items SELECT n,'value' FROM generate_series(1,25) n;
            CREATE SCHEMA "custom stats"; CREATE EXTENSION pg_stat_statements WITH SCHEMA "custom stats";
            SELECT count(*) FROM selected.items;`);
    });
    afterAll(() => {
        if (started && ownedPid === Number(readFileSync(join(data, 'postmaster.pid'), 'utf8').split('\n')[0])) {
            execFileSync(join(binaries, 'pg_ctl'), ['-D', data, '-m', 'immediate', '-w', 'stop'], { stdio: 'pipe' });
        }
        rmSync(directory, { recursive: true, force: true });
    });
    it('executes selected stats groups through the shared native operation owner using held installed facts', async () => {
        const query: PostgresqlQuery = async statement => {
            const parameters = statement.values.map(value => value === null ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`).join(',');
            const output = psql(`PREPARE stats_operation AS SELECT row_to_json(r) FROM (${statement.text}) r; EXECUTE stats_operation${parameters ? `(${parameters})` : ''}`);
            const objects = output.trim() ? output.trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>) : [];
            // This real psql JSON-row transport supplies text values; stats needs aliases, not type OIDs.
            const fields = Object.keys(objects[0] ?? {}).map(name => ({ name, dataTypeID: 25 }));
            return { fields, rows: objects.map(row => fields.map(field => {
                const value = row[field.name];
                return value === null || value === undefined ? null : value === true ? 't' : value === false ? 'f' : typeof value === 'object' ? JSON.stringify(value) : String(value);
            })), command: 'SELECT', rowCount: objects.length };
        };
        const target = { kind: 'connection', ownerAccountId: 'a', connectionId: 's' } as const;
        const facts = decodePostgresqlSetupV1(await query(compilePostgresqlSetupV1()));
        expect(facts).toMatchObject({ database: 'postgres', currentUser: 'postgres', serverAddress: null,
            pgStatStatements: { schema: 'custom stats', version: expect.stringMatching(/^1\.\d+$/u) } });
        expect(facts.databaseOid).toMatch(/^\d+$/u);
        expect(facts.engineStartedAt).not.toBe('');
        const options = { stats: { database: facts.database, intervalBasis: { bindingKey: 'fixture', databaseIdentity: facts.databaseOid, selectionKey: 'selected' },
            pgStatStatements: facts.pgStatStatements } };
        const catalog = await executePostgresqlOperation({ operation: 'relations.list', target, schema: 'selected', page: { rows: 10 } }, query);
        expect(catalog).toMatchObject({ ok: true, operation: 'relations.list', relations: [{ relation: { schema: 'selected', name: 'items' },
            size: { measurement: 'table_bytes_estimate', bytes: expect.stringMatching(/^\d+$/u), relationBytes: expect.stringMatching(/^\d+$/u),
                tableBytes: expect.stringMatching(/^\d+$/u), indexBytes: expect.stringMatching(/^\d+$/u) } }] });
        if (catalog.ok && catalog.operation === 'relations.list') {
            expect(catalog.relations[0]).not.toHaveProperty('estimatedRows');
            expect(BigInt(catalog.relations[0]!.size!.bytes)).toBeGreaterThan(0n);
        }
        const requests = [
            { kind: 'stats.read', group: 'size', selection: {} },
            { kind: 'stats.read', group: 'tables', selection: { schema: 'selected', page: { rows: 10 } } },
            { kind: 'stats.read', group: 'indexes', selection: { relation: { schema: 'selected', name: 'items' } } },
            { kind: 'stats.read', group: 'activity', selection: { page: { rows: 10 } } },
            { kind: 'stats.read', group: 'statements', selection: { page: { rows: 100 }, order: 'calls' } },
        ] as const satisfies readonly DatabaseStatsReadV1[];
        for (const request of requests) {
            const result = await executePostgresqlOperation({ operation: 'stats.read', target, request }, query, options);
            expect(result).toMatchObject({ ok: true, operation: 'stats.read', observation: { status: 'available', group: request.group, engineId: 'postgresql' } });
            if (result.ok && result.operation === 'stats.read') expect(result.observation.observedAtMs).toBeGreaterThan(0);
        }
    });
    it('excludes transaction control before ranking and preserves ordinary user statements', () => {
        psql('BEGIN READ ONLY; SELECT id FROM selected.items WHERE id > 0; COMMIT');
        const request = { kind: 'stats.read', group: 'statements', selection: { page: { rows: 100 }, order: 'calls' } } as const;
        const version = psql("SELECT extversion FROM pg_extension WHERE extname='pg_stat_statements'").trim();
        const result = execute(compilePostgresqlStatsV1(request, { pgStatStatements: { schema: 'custom stats', version } }));
        if (result.status !== 'available' || result.group !== 'statements') throw new Error('Statement statistics unavailable');
        const shapes = result.data.map(row => row.shape);
        expect(shapes).toEqual(expect.arrayContaining([expect.stringMatching(/^select id from selected \. items where/)]));
        expect(shapes.filter(shape => /^(begin|commit)\b/u.test(shape ?? ''))).toEqual([]);
    });

    it('pages by total estimated bytes with stable names for ties using only the returned offset', () => {
        psql(`CREATE SCHEMA paged; CREATE TABLE paged.alpha(id integer); CREATE TABLE paged.beta(id integer);
            CREATE TABLE paged.gamma(id integer); INSERT INTO paged.gamma SELECT generate_series(1,10000);
            ANALYZE paged.gamma;`);
        const request = { kind: 'stats.read', group: 'tables', selection: { schema: 'paged', page: { rows: 1 } } } as const satisfies DatabaseStatsReadV1;
        const first = execute(compilePostgresqlStatsV1(request));
        expect(first).toMatchObject({ status: 'available', group: 'tables', data: [{ relation: { schema: 'paged', name: 'gamma' } }] });
        const minimal = DatabaseContinuationV1Schema.parse({ kind: 'stats', offset: 1 });
        expect(first.status === 'available' && first.completeness).toEqual({ complete: false, reason: 'page', continuation: minimal });
        if (minimal.kind !== 'stats') throw new Error('Expected stats continuation');
        const second = execute(compilePostgresqlStatsV1({ ...request, selection: { ...request.selection, page: { ...request.selection.page, offset: minimal.offset } } }));
        if (second.status !== 'available' || second.group !== 'tables' || second.completeness.complete) throw new Error('Expected a second stats page');
        expect(second.data.map(row => row.relation)).toEqual([{ schema: 'paged', name: 'alpha' }]);
        const continuation = second.completeness.continuation;
        if (continuation?.kind !== 'stats') throw new Error('Expected another stats continuation');
        const last = execute(compilePostgresqlStatsV1({ ...request, selection: { ...request.selection, page: { ...request.selection.page, offset: continuation.offset } } }));
        if (last.status !== 'available' || last.group !== 'tables') throw new Error('Expected the terminal stats page');
        expect(last.data.map(row => row.relation)).toEqual([{ schema: 'paged', name: 'beta' }]);
        expect(last.completeness).toEqual({ complete: true });
    });
    it('returns only demanded schema tables and their ordered indexes with relation size', () => {
        const tables = execute(compilePostgresqlStatsV1({ kind: 'stats.read', group: 'tables', selection: { schema: 'selected', page: { rows: 10 } } }));
        expect(tables).toMatchObject({ status: 'available', group: 'tables', data: [{ relation: { schema: 'selected', name: 'items' } }] });
        if (tables.status === 'available' && tables.group === 'tables') {
            expect(tables.data).toHaveLength(1);
            expect(tables.data[0]).not.toHaveProperty('estimatedRows');
        }
        const indexes = execute(compilePostgresqlStatsV1({ kind: 'stats.read', group: 'indexes', selection: { relation: { schema: 'selected', name: 'items' } } }));
        expect(indexes).toMatchObject({ status: 'available', group: 'indexes', data: [{ name: 'items_pkey', columns: ['id'], primary: true, constraint: true }] });
        const size = execute(compilePostgresqlStatsV1({ kind: 'stats.read', group: 'size', selection: { relation: { schema: 'selected', name: 'items' } } }));
        expect(size).toMatchObject({ status: 'available', group: 'size' });
        if (size.status === 'available' && size.group === 'size') expect(BigInt(size.data.bytes)).toBeGreaterThan(0n);
    });
    it('uses one set query per selected group with one thousand unrelated relations', () => {
        psql(`DO $$
            BEGIN
                FOR schema_number IN 1..10 LOOP
                    EXECUTE format('CREATE SCHEMA %I', 'inventory_' || schema_number);
                    FOR relation_number IN 1..100 LOOP
                        EXECUTE format('CREATE TABLE %I.%I(id integer)',
                            'inventory_' || schema_number, 'table_' || relation_number);
                    END LOOP;
                END LOOP;
            END $$;`);
        expect(psql(`SELECT count(*) FROM pg_tables WHERE schemaname ~ '^inventory_[0-9]+$'`).trim()).toBe('1000');

        const relation = { schema: 'selected', name: 'items' };
        expect(execute(compilePostgresqlStatsV1({ kind: 'stats.read', group: 'tables', selection: {
            schema: relation.schema, page: { rows: 1 },
        } }))).toMatchObject({ status: 'available', group: 'tables', data: [{ relation }], completeness: { complete: true } });
        expect(execute(compilePostgresqlStatsV1({ kind: 'stats.read', group: 'indexes', selection: {
            relation, page: { rows: 1 },
        } }))).toMatchObject({ status: 'available', group: 'indexes', data: [{ relation, name: 'items_pkey' }], completeness: { complete: true } });
    });
    it('reads custom-schema statement evidence and sanitizes query text, with activity on the same database', () => {
        const statements = execute(compilePostgresqlStatsV1({ kind: 'stats.read', group: 'statements', selection: { page: { rows: 100 }, order: 'calls' } },
            { pgStatStatements: { schema: 'custom stats', version: '1.10' } }));
        expect(statements).toMatchObject({ status: 'available', group: 'statements', intervalBasis: { extensionVersion: '1.10' } });
        if (statements.status === 'available' && statements.group === 'statements') {
            expect(statements.data.length).toBeGreaterThan(0);
            expect(statements.data.every(row => row.database === 'postgres')).toBe(true);
            expect(statements.data.every(row => row.calls !== undefined && (row.shape || row.omittedTextReason))).toBe(true);
        }
        expect(execute(compilePostgresqlStatsV1({ kind: 'stats.read', group: 'activity', selection: { page: { rows: 10 } } })))
            .toMatchObject({ status: 'available', group: 'activity' });
    });
    it('does not trust the global reset marker when selective statement reset leaves it unchanged', () => {
        psql('SELECT 987654321::bigint AS selective_reset_probe');
        const queryId = psql(`SELECT queryid FROM "custom stats".pg_stat_statements
            WHERE query LIKE '%selective_reset_probe%' AND queryid IS NOT NULL LIMIT 1`).trim();
        expect(queryId).toMatch(/^-?\d+$/u);
        const before = psql('SELECT stats_reset::text FROM "custom stats".pg_stat_statements_info').trim();
        psql(`SELECT "custom stats".pg_stat_statements_reset(0,0,${queryId})`);
        const after = psql('SELECT stats_reset::text FROM "custom stats".pg_stat_statements_info').trim();
        expect(after).toBe(before);
        const observation = execute(compilePostgresqlStatsV1({ kind: 'stats.read', group: 'statements', selection: { page: { rows: 100 }, order: 'calls' } },
            { pgStatStatements: { schema: 'custom stats', version: '1.10' } }));
        expect(observation).toMatchObject({ status: 'available', coverage: { status: 'partial', reasons: ['reset_marker_unavailable'] } });
    });
    it('marks legacy statement counters incomparable when extension reset and eviction markers are unavailable', () => {
        psql('CREATE DATABASE legacy_stats');
        psql("CREATE EXTENSION pg_stat_statements VERSION '1.8'; SELECT 42", 'legacy_stats');
        const observation = execute(compilePostgresqlStatsV1({ kind: 'stats.read', group: 'statements', selection: { page: { rows: 100 }, order: 'calls' } },
            { pgStatStatements: { schema: 'public', version: '1.8' } }), 'legacy_stats');
        expect(observation).toMatchObject({ status: 'available', coverage: { status: 'partial', reasons: ['reset_marker_unavailable', 'eviction_possible'] } });
        if (observation.status === 'available' && observation.group === 'statements') expect(observation.data.length).toBeGreaterThan(0);
    });
    it('projects index columns only for the selected page and lookahead and returns newly ordered indexes', async () => {
        const names = Array.from({ length: 60 }, (_, index) => `items_${String(index + 10).padStart(2, '0')}`);
        psql(`CREATE SCHEMA index_cost;
            CREATE TABLE index_cost.items (id bigint, value text);
            ${names.map(name => `CREATE INDEX ${name} ON index_cost.items (value)`).join('; ')}; ANALYZE`);
        const client = new Client({ host: socket, user: 'postgres', database: 'postgres' });
        try {
            await client.connect();
            const offset = 12;
            const compiled = compilePostgresqlStatsV1({ kind: 'stats.read', group: 'indexes', selection: {
                schema: 'index_cost', search: 'items', page: { rows: 4, offset },
            } });
            if (compiled.status !== 'compiled') throw new Error(compiled.reason);
            const { sql, parameters } = compiled.statements[0]!;
            const read = async (expected: readonly string[]) => {
                const { rows } = await client.query<{ index_name: string; columns: string[] }>(sql, [...parameters]);
                expect(rows.map(row => ({ name: row.index_name, columns: row.columns })))
                    .toEqual(expected.map(name => ({ name, columns: ['value'] })));
                const { rows: explain } = await client.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(
                    `EXPLAIN (ANALYZE, VERBOSE, FORMAT JSON) ${sql}`, [...parameters],
                );
                return functionScans(explain[0]!['QUERY PLAN'][0].Plan, 'unnest');
            };
            const original = names.slice(offset, offset + 5);
            const first = await read(original);
            const unchanged = await read(original);
            await client.query('CREATE INDEX items_00 ON index_cost.items (value)');
            const changed = await read(names.slice(offset - 1, offset + 4));
            expect([first, unchanged, changed]).toEqual([5, 5, 5]);
        } finally { await client.end(); }
    });

    it('projects locks only for the selected activity page and returns a newly acquired lock', async () => {
        psql('CREATE DATABASE activity_cost');
        psql('CREATE TABLE dbw_records (id bigint)', 'activity_cost');
        const sessions: Client[] = [];
        const connect = async () => {
            const client = new Client({ host: socket, user: 'postgres', database: 'activity_cost' });
            sessions.push(client);
            await client.connect();
            return client;
        };
        try {
            const admin = await connect();
            const clients = [];
            for (let index = 0; index < 24; index++) {
                const client = await connect();
                await client.query('BEGIN');
                await client.query('SELECT id FROM dbw_records');
                const result = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
                clients.push({ client, pid: result.rows[0]!.pid });
            }
            clients.sort((left, right) => left.pid - right.pid);
            const offset = 12;
            const requested = clients.slice(offset, offset + 5);
            const compiled = compilePostgresqlStatsV1({ kind: 'stats.read', group: 'activity', selection: { page: { rows: 4, offset } } });
            if (compiled.status !== 'compiled') throw new Error(compiled.reason);
            const { sql, parameters } = compiled.statements[0]!;
            const read = async (mode: string) => {
                const { rows } = await admin.query<{ key: string; locks: { relation: string; mode: string; granted: boolean }[] }>(sql, [...parameters]);
                expect(rows.map(row => Number(row.key))).toEqual(requested.map(row => row.pid));
                expect(rows[0]?.locks).toContainEqual({ relation: 'dbw_records', mode, granted: true });
                const { rows: explain } = await admin.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(
                    `EXPLAIN (ANALYZE, VERBOSE, FORMAT JSON) ${sql}`, [...parameters],
                );
                return functionScans(explain[0]!['QUERY PLAN'][0].Plan, 'pg_lock_status');
            };
            const first = await read('AccessShareLock');
            const unchanged = await read('AccessShareLock');
            await requested[0]!.client.query('LOCK TABLE dbw_records IN SHARE MODE');
            const changed = await read('ShareLock');
            expect([first, unchanged, changed]).toEqual([5, 5, 5]);
        } finally { await Promise.all(sessions.map(client => client.end())); }
    });
});
