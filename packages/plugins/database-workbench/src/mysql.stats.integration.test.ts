import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createConnection, type Connection, type RowDataPacket } from 'mysql2/promise';
import type { DatabaseStatsReadV1 } from '@happier-dev/plugin-sdk/database';
import { executeMysqlOperation, quoteMysqlIdentifier } from '@happier-dev/databases/mysql';
import { mysqlConnectionOptions, mysqlNativeResult } from './mysql.js';

const address = process.env.HAPPIER_TEST_MYSQL_URL;
/** Creates/drops only its own databases; no global instrumentation mutation. */
describe.skipIf(!address)('MySQL stats against a real engine', () => {
    let connection: Connection;
    const database = `dbw_stats_${process.pid}`;
    const neighbor = `dbw_stats_neighbor_${process.pid}`;
    const owned: string[] = [];

    const target = { kind: 'connection', ownerAccountId: 'a', connectionId: 's' } as const;

    async function read(request: DatabaseStatsReadV1) {
        const result = await executeMysqlOperation({ operation: 'stats.read', target, request }, async statement => {
            const [rows, fields] = await connection.execute(statement.text, statement.values);
            return mysqlNativeResult(rows, fields);
        }, { stats: { database, intervalBasis: { bindingKey: database, databaseIdentity: database, selectionKey: JSON.stringify(request.selection) } } });
        if (!result.ok || result.operation !== 'stats.read') throw new Error('Expected typed shared stats result');
        return result.observation;
    }

    const activity = { kind: 'stats.read', group: 'activity', selection: { page: { rows: 100 } } } as const;
    async function threadKey(session: Connection) {
        const [rows] = await session.query<RowDataPacket[]>('SELECT CAST(PS_CURRENT_THREAD_ID() AS CHAR) AS id');
        return String(rows[0]![0]);
    }

    async function waitForLock(thread: string, table: string, status: string) {
        await vi.waitFor(async () => {
            const [rows] = await connection.execute<RowDataPacket[]>(
                'SELECT 1 FROM performance_schema.metadata_locks WHERE OWNER_THREAD_ID=? AND OBJECT_SCHEMA=? AND OBJECT_NAME=? AND LOCK_STATUS=?',
                [thread, database, table, status],
            );
            expect(rows).not.toHaveLength(0);
        });
    }

    function openDatabase() {
        return createConnection({ ...mysqlConnectionOptions(address!), database });
    }

    beforeAll(async () => {
        connection = await createConnection(mysqlConnectionOptions(address!));
        for (const name of [database, neighbor]) {
            await connection.query(`CREATE DATABASE ${quoteMysqlIdentifier(name)}`);
            owned.push(name);
            await connection.query(`CREATE TABLE ${quoteMysqlIdentifier(name)}.items (id BIGINT PRIMARY KEY, first_col VARCHAR(40), second_col VARCHAR(40), INDEX reversed(second_col,first_col)) ENGINE=InnoDB`);
        }
        await connection.query(`USE ${quoteMysqlIdentifier(database)}`);
        await connection.execute('INSERT INTO items VALUES (?,?,?)', [1, 'private-stats-value', 'visible']);
        await connection.query("SELECT id FROM items WHERE first_col='private-stats-value'");
        await connection.query(`SELECT id FROM ${quoteMysqlIdentifier(neighbor)}.items`);
    });
    afterAll(async () => {
        if (!connection) return;
        try { for (const name of owned) await connection.query(`DROP DATABASE ${quoteMysqlIdentifier(name)}`); }
        finally { await connection.end(); }
    });

    it('returns scoped cumulative digests with explicit reset uncertainty and no raw query samples', async () => {
        const observation = await read({ kind: 'stats.read', group: 'statements', selection: { page: { rows: 100 }, order: 'calls' } });
        expect(observation).toMatchObject({ status: 'available', group: 'statements', coverage: { status: 'partial', reasons: ['reset_marker_unavailable'] } });
        if (observation.status === 'available' && observation.group === 'statements') {
            expect(observation.data.length).toBeGreaterThan(0);
            expect(observation.data.every(row => row.database === database && row.key.startsWith(`${database}:`))).toBe(true);
            expect(observation.data.every(row => row.nativeTimeUnit === 'picoseconds')).toBe(true);
            expect(observation.data).toEqual(expect.arrayContaining([
                expect.objectContaining({ shape: expect.stringMatching(/^select `?id`? from `?items`? where `?first_col`? = \?$/u) }),
            ]));
        }
        expect(JSON.stringify(observation)).not.toContain('private-stats-value');
        expect(await read({ kind: 'stats.read', group: 'statements', selection: { statementKey: 'missing-digest', page: { rows: 10 }, order: 'calls' } }))
            .toMatchObject({ status: 'available', group: 'statements', data: [], coverage: { status: 'partial', reasons: ['reset_marker_unavailable'] } });
    });
    it('keeps table and index metadata selected and preserves composite index order', async () => {
        const relation = { schema: database, name: 'items' };
        const tables = await read({ kind: 'stats.read', group: 'tables', selection: { relation } });
        expect(tables).toMatchObject({ status: 'available', group: 'tables', data: [{ relation }] });
        if (tables.status === 'available' && tables.group === 'tables') expect(tables.data).toHaveLength(1);
        const indexes = await read({ kind: 'stats.read', group: 'indexes', selection: { relation } });
        expect(indexes).toMatchObject({ status: 'available', group: 'indexes' });
        if (indexes.status === 'available' && indexes.group === 'indexes') {
            expect(indexes.data.find(row => row.name === 'reversed')).toMatchObject({ relation, columns: ['second_col', 'first_col'], unique: false });
        }
    });
    it('labels estimated allocation and scopes active threads to the selected database', async () => {
        const size = await read({ kind: 'stats.read', group: 'size', selection: {} });
        expect(size).toMatchObject({ status: 'available', group: 'size', data: { measurement: 'table_bytes_estimate' } });
        if (size.status === 'available' && size.group === 'size') expect(BigInt(size.data.bytes)).toBeGreaterThan(0n);
        const activity = await read({ kind: 'stats.read', group: 'activity', selection: { page: { rows: 100 } } });
        expect(activity).toMatchObject({ status: 'available', group: 'activity', scope: { database } });
        if (activity.status === 'available' && activity.group === 'activity') expect(activity.data.length).toBeGreaterThan(0);
    });

    it('reports the cross-database write-lock holder blocking a queued rename', async () => {
        const holder = await createConnection({ ...mysqlConnectionOptions(address!), database: neighbor });
        const waiter = await openDatabase();
        const table = quoteMysqlIdentifier(database);
        await connection.query('CREATE TABLE aaa_items (id INT PRIMARY KEY)');
        await connection.query('CREATE TABLE zzz_blocker (id INT PRIMARY KEY)');
        let pending: Promise<unknown> | undefined;
        try {
            const blockerKey = await threadKey(holder);
            const waiterKey = await threadKey(waiter);
            await holder.query(`LOCK TABLES ${table}.zzz_blocker WRITE`);
            pending = waiter.query('RENAME TABLE aaa_items TO bbb_destination, zzz_blocker TO zzzz_destination').catch(error => error);
            await waitForLock(waiterKey, 'zzz_blocker', 'PENDING');
            expect(await read(activity)).toMatchObject({
                status: 'available', group: 'activity', data: expect.arrayContaining([
                    expect.objectContaining({ key: blockerKey, blockingKeys: [] }),
                    expect.objectContaining({ key: waiterKey, blockingKeys: [blockerKey],
                        locks: [{ relation: 'zzz_blocker', mode: 'EXCLUSIVE', granted: false }] }),
                ]),
            });
        } finally {
            await holder.end();
            await pending;
            await waiter.end();
        }
    });

    it('lists a cold rail and reports missing estimates only for the locked selection', async () => {
        await connection.query('CREATE TABLE aaa_rail (id INT PRIMARY KEY)');
        await connection.query('CREATE TABLE zzz_rail (id INT PRIMARY KEY)');
        const holder = await openDatabase();
        const waiter = await openDatabase();
        const rail = await openDatabase();
        let pending: Promise<unknown> | undefined;
        try {
            const waiterKey = await threadKey(waiter);
            await holder.query('LOCK TABLES zzz_rail WRITE');
            pending = waiter.query('RENAME TABLE aaa_rail TO bbb_rail, zzz_rail TO zzzz_rail').catch(error => error);
            await waitForLock(waiterKey, 'aaa_rail', 'GRANTED');
            await waitForLock(waiterKey, 'zzz_rail', 'PENDING');
            // Test-only guard lets the original query settle and exposes its attempted table open.
            await rail.query('SET SESSION information_schema_stats_expiry=0, lock_wait_timeout=1');
            let queries = 0;
            const list = (exactName?: string) => executeMysqlOperation({ operation: 'relations.list', target, schema: database,
                ...(exactName === undefined ? {} : { exactName }), page: { rows: exactName === undefined ? 100 : 1 },
            }, async statement => {
                queries++;
                const [rows, fields] = await rail.execute(statement.text, statement.values);
                return mysqlNativeResult(rows, fields);
            });
            const result = await list();
            const [warnings] = await rail.query<RowDataPacket[]>('SHOW WARNINGS');
            expect(warnings).toEqual([]);
            expect(queries).toBe(1);
            expect(result).toMatchObject({ ok: true, operation: 'relations.list', relations: expect.arrayContaining([
                expect.objectContaining({ relation: { schema: database, name: 'aaa_rail' } }),
                expect.objectContaining({ relation: { schema: database, name: 'zzz_rail' } }),
            ]) });
            if (result.ok && result.operation === 'relations.list') {
                expect(result.relations.find(row => row.relation.name === 'aaa_rail')?.size).toBeUndefined();
            }
            expect(await list('items')).toMatchObject({ ok: true, relations: [
                { relation: { schema: database, name: 'items' }, estimatedRows: '1', size: { bytes: expect.stringMatching(/^[1-9]\d*$/) } },
            ] });
            const locked = await list('aaa_rail');
            expect(locked).toEqual({ ok: true, operation: 'relations.list', relations: [
                { relation: { schema: database, name: 'aaa_rail' }, kind: 'table' },
            ], completeness: { complete: true } });
        } finally {
            await holder.end();
            await pending;
            await waiter.end();
            await rail.end();
        }
    });

    it('shows a pending ALTER blocking a compatible reader behind an open transaction', async () => {
        const holder = await openDatabase();
        const ddl = await openDatabase();
        const reader = await openDatabase();
        const pending: Promise<unknown>[] = [];
        try {
            const [holderKey, ddlKey, readerKey] = await Promise.all([holder, ddl, reader].map(threadKey));
            await holder.query('START TRANSACTION');
            await holder.query('SELECT id FROM items');
            pending.push(ddl.query('ALTER TABLE items ADD COLUMN queued_mdl INT').catch(error => error));
            await waitForLock(ddlKey, 'items', 'PENDING');
            pending.push(reader.query('SELECT id FROM items').catch(error => error));
            await waitForLock(readerKey, 'items', 'PENDING');
            expect(await read(activity)).toMatchObject({ status: 'available', data: expect.arrayContaining([
                expect.objectContaining({ key: ddlKey, blockingKeys: [holderKey] }),
                expect.objectContaining({ key: readerKey, blockingKeys: [ddlKey] }),
            ]) });
        } finally {
            await holder.end();
            await Promise.all(pending);
            await ddl.end();
            await reader.end();
        }
    });


    it.skipIf(process.env.HAPPIER_TEST_MYSQL_OWNED_FIXTURE !== '1')('keeps InnoDB waits when metadata lock instrumentation is disabled', async () => {
        const holder = await openDatabase();
        const waiter = await openDatabase();
        let pending: Promise<unknown> | undefined;
        try {
            const [holderKey, waiterKey] = await Promise.all([holder, waiter].map(threadKey));
            await holder.query('START TRANSACTION');
            await holder.query("UPDATE items SET first_col='held' WHERE id=1");
            pending = waiter.query("UPDATE items SET first_col='waiting' WHERE id=1").catch(error => error);
            await vi.waitFor(async () => {
                const [rows] = await connection.execute<RowDataPacket[]>(
                    'SELECT 1 FROM performance_schema.data_lock_waits WHERE REQUESTING_THREAD_ID=? AND BLOCKING_THREAD_ID=?',
                    [waiterKey, holderKey],
                );
                expect(rows).not.toHaveLength(0);
            });
            const waiting = expect.objectContaining({ key: waiterKey, blockingKeys: [holderKey] });
            expect(await read(activity)).toMatchObject({ status: 'available', data: expect.arrayContaining([waiting]) });
            await connection.query("UPDATE performance_schema.setup_instruments SET ENABLED='NO' WHERE NAME='wait/lock/metadata/sql/mdl'");
            try {
                expect(await read(activity)).toMatchObject({ status: 'available', coverage: {
                    status: 'partial', reasons: ['instrumentation_disabled'],
                }, data: expect.arrayContaining([waiting]) });
            } finally {
                await connection.query("UPDATE performance_schema.setup_instruments SET ENABLED='YES' WHERE NAME='wait/lock/metadata/sql/mdl'");
            }
        } finally {
            await holder.end();
            await pending;
            await waiter.end();
        }
    });

});
