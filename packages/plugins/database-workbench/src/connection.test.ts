import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { DatabaseOperationResultV1Schema, type DatabaseConnectionTargetV1 } from '@happier-dev/plugin-sdk/database';
import { findDatabaseConnectionDescriptor, openDatabaseConnection, type DatabaseWorkbenchConnection } from './connection.js';
import { computerOwnerEngines } from './computerFiles.testkit.js';

const target: DatabaseConnectionTargetV1 = { kind: 'connection', ownerAccountId: 'account', connectionId: 'selected' };
const directories: string[] = [];
const connections: DatabaseWorkbenchConnection[] = [];
afterEach(async () => {
    await Promise.all(connections.splice(0).map(connection => connection.close()));
    await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

it('describes database endpoints without loading any network driver modules', async () => {
    const { describeDatabaseConnection } = await import('./connection.js');
    expect(describeDatabaseConnection('postgresql://alice:private@[::1]:5432/billing?token=private'))
        .toMatchObject({ engine: 'postgresql', endpointLabel: '[::1]:5432', databaseName: 'billing' });
    expect(describeDatabaseConnection('mysql://alice:private@db/billing')).toMatchObject({ endpointLabel: 'db', databaseName: 'billing' });
    const sqlite = describeDatabaseConnection('file:///private/billing.sqlite');
    expect(sqlite).not.toHaveProperty('endpointLabel');
    expect(sqlite).not.toHaveProperty('databaseName');

    const loadedNetworkDriverModules = Object.keys(createRequire(import.meta.url).cache)
        .filter(path => /[\\/]node_modules[\\/](pg|mysql2)[\\/]/u.test(path));
    expect(loadedNetworkDriverModules).toHaveLength(0);
});

it('describes a SQLite connection without loading its driver', async () => {
    const sourceRuntime = new URL('../../../cli-common/registerSourceRuntime.mjs', import.meta.url);
    const entry = new URL('./connection.ts', import.meta.url);
    const script = `
        import { registerHooks } from 'node:module';
        let driverLoads = 0;
        const hooks = registerHooks({ load(url, context, next) {
            if (url === new URL('./sqlite.ts', ${JSON.stringify(entry.href)}).href) driverLoads++;
            return next(url, context);
        } });
        try {
            const { describeDatabaseConnection } = await import(${JSON.stringify(entry.href)});
            const descriptor = describeDatabaseConnection('file:///private/billing.sqlite');
            console.log(JSON.stringify({ engine: descriptor.engine, driverLoads }));
        } finally {
            hooks.deregister();
        }
    `;
    const { stdout } = await promisify(execFile)(process.execPath, [
        '--conditions=happier-source', '--import', sourceRuntime.href, '--input-type=module', '-e', script,
    ]);
    expect(JSON.parse(stdout.trim())).toEqual({ engine: 'sqlite', driverLoads: 0 });
}, 120_000);

it('parses the selected builtin connection once to describe its engine and public endpoint', () => {
    const NativeURL = URL;
    let parses = 0;
    vi.stubGlobal('URL', class extends NativeURL {
        constructor(...args: ConstructorParameters<typeof NativeURL>) {
            super(...args);
            parses++;
        }
    });
    try {
        expect(findDatabaseConnectionDescriptor('postgresql://alice:private@[::1]:5432/billing?token=private'))
            .toMatchObject({ engine: 'postgresql', endpointLabel: '[::1]:5432' });
        expect(parses).toBe(1);
    } finally { vi.unstubAllGlobals(); }
});

describe('what an address takes from a shared computer', () => {
    it.each([
        'file:///srv/app.sqlite', 'sqlite:///srv/app.sqlite',
        'postgresql://app:secret@db.test/shop?host=/var/run/postgresql', 'postgresql://app:secret@%2Fvar%2Frun%2Fpostgresql/shop',
        'postgresql:///shop?user=app&password=secret', 'postgresql://app@db.test/shop',
        'postgresql://app:secret@db.test/shop?sslrootcert=/home/owner/notes.txt',
        'mysql://app:secret@db.test/shop?socketPath=/run/mysqld/mysqld.sock',
    ])('refuses %s unless the host says this requester may use its files', async connectionString => {
        for (const databaseEngines of [undefined, { ...computerOwnerEngines, mayUseComputerFiles: undefined }, { ...computerOwnerEngines, mayUseComputerFiles: async () => false }]) {
            await expect(openDatabaseConnection({ connectionString, access: 'read', databaseEngines }))
                .rejects.toMatchObject({ code: 'database_shared_computer_refused' });
        }
    });

    it('opens a contributed network engine for both the owner and the guest', async () => {
        for (const mayUseComputerFiles of [true, false]) {
            const connection = await openDatabaseConnection({
                connectionString: 'network-db://app:secret@db.test/shop', access: 'read',
                databaseEngines: {
                    mayUseComputerFiles: async () => mayUseComputerFiles,
                    list: () => [{ id: 'network-engine', engineId: 'network-engine', scheme: 'network-db', capabilities: [] }],
                    async open(engine) {
                        return { engine, async execute() { throw new Error('Unexpected query'); }, async close() {} };
                    },
                },
            });
            connections.push(connection);
            expect(connection.engine).toBe('network-engine');
        }
    });

    it.each(['postgresql://app:secret@127.0.0.1:1/shop', 'postgresql://app:secret@127.0.0.1:1/shop?host=', 'mysql://app:secret@127.0.0.1:1/shop'])(
        'lets every requester try the network address %s with its own login', async connectionString => {
            await expect(openDatabaseConnection({ connectionString, access: 'read' })).rejects.toMatchObject({ code: 'database_target_unavailable' });
        });
});

describe('manual Saved Secret native connection selection', () => {
    it.each(['file', 'sqlite'])('opens the selected %s SQLite path and enforces the admitted read or write opening mode', async scheme => {
        const directory = await mkdtemp(join(tmpdir(), 'dbw-manual-')); directories.push(directory);
        const path = join(directory, 'selected database.sqlite');
        const db = openSqliteDatabaseSync(path);
        db.exec("CREATE TABLE selected(id INTEGER PRIMARY KEY, label TEXT); INSERT INTO selected VALUES (1,'selected');"); db.close();
        const secretValue = pathToFileURL(path).toString().replace(/^file:/u, `${scheme}:`);
        const read = await openDatabaseConnection({ databaseEngines: computerOwnerEngines, connectionString: secretValue, access: 'read' }); connections.push(read);
        expect(read.engine).toBe('sqlite');
        expect(await read.execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT label FROM selected', parameters: [] } }))
            .toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: 'selected' }] }] }] });
        expect(await read.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [{ sql: "UPDATE selected SET label='forbidden'", parameters: [] }] }))
            .toMatchObject({ ok: false, status: 'failed' });
        const write = await openDatabaseConnection({ databaseEngines: computerOwnerEngines, connectionString: secretValue, access: 'write' }); connections.push(write);
        expect(await write.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [{ sql: "UPDATE selected SET label='changed'", parameters: [] }] }))
            .toMatchObject({ ok: true });
        expect(await read.execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT label FROM selected', parameters: [] } }))
            .toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: 'changed' }] }] }] });
        expect(JSON.stringify(write)).not.toContain(secretValue);
        await Promise.all([read.close(), write.close()]);
        const reopened = await openDatabaseConnection({
            databaseEngines: computerOwnerEngines, connectionString: secretValue, access: 'read',
        });
        connections.push(reopened);
        expect(await reopened.execute({
            operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT label FROM selected', parameters: [] },
        })).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: 'changed' }] }] }] });
    });

    it.skipIf(process.platform === 'win32')('keeps a remote file host from selecting an unrelated local SQLite file', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'dbw-manual-host-')); directories.push(directory);
        const path = join(directory, 'local.sqlite');
        const db = openSqliteDatabaseSync(path); db.exec('CREATE TABLE local_only(id INTEGER)'); db.close();
        const address = pathToFileURL(path); address.hostname = 'other-machine';
        await expect(openDatabaseConnection({ databaseEngines: computerOwnerEngines, connectionString: address.toString(), access: 'read' }))
            .rejects.toMatchObject({ code: 'ERR_INVALID_FILE_URL_HOST' });
    });

    it('reports the URL owner error without disclosing malformed secret content', async () => {
        const secretValue = '{"url":"postgresql://user:private-credential@host/db"}';
        await expect(openDatabaseConnection({ databaseEngines: computerOwnerEngines, connectionString: secretValue, access: 'read' })).rejects.toMatchObject({
            code: 'invalid_database_connection_url', message: 'The database connection URL is invalid',
        });
    });

    it('honors cancellation before opening a selected SQLite file and never creates a missing file', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'dbw-manual-abort-')); directories.push(directory);
        const path = join(directory, 'missing.sqlite');
        const controller = new AbortController(); controller.abort();
        await expect(openDatabaseConnection({ databaseEngines: computerOwnerEngines, connectionString: pathToFileURL(path).toString(), access: 'write', signal: controller.signal }))
            .rejects.toMatchObject({ name: 'AbortError' });
        expect(existsSync(path)).toBe(false);
    });
});

describe('manual Saved Secret selection through the real PostgreSQL driver', () => {
    const run = promisify(execFile);
    const binaries = process.env.HAPPIER_TEST_POSTGRES_BIN ?? '/usr/lib/postgresql/16/bin';
    let directory: string;
    let started = false;
    let secretValue: string;
    beforeAll(async () => {
        directory = await mkdtemp(join(tmpdir(), 'dbw-manual-pg-'));
        await run(join(binaries, 'initdb'), ['-D', join(directory, 'data'), '-A', 'trust', '-U', 'fixture', '--no-locale', '-E', 'UTF8']);
        await run(join(binaries, 'pg_ctl'), ['-D', join(directory, 'data'), '-l', join(directory, 'postgres.log'), '-o', `-c listen_addresses='' -k ${directory}`, '-w', 'start']);
        started = true;
        secretValue = `postgresql://fixture@localhost/postgres?host=${encodeURIComponent(directory)}`;
    });
    afterAll(async () => {
        if (started) await run(join(binaries, 'pg_ctl'), ['-D', join(directory, 'data'), '-m', 'immediate', '-w', 'stop']);
        if (directory) await rm(directory, { recursive: true, force: true });
    });
    it('reuses the PostgreSQL startup version without a separate query', async () => {
        const connection = await openDatabaseConnection({ databaseEngines: computerOwnerEngines, connectionString: secretValue, access: 'read' });
        connections.push(connection);
        expect(connection).toMatchObject({ databaseName: 'postgres', engineVersion: expect.stringMatching(/^\d+(?:\.\d+)+/) });
    });

    it('preserves a native PostgreSQL hint through the result contract', async () => {
        const connection = await openDatabaseConnection({ databaseEngines: computerOwnerEngines, connectionString: secretValue, access: 'read' });
        connections.push(connection);
        const result = await connection.execute({ operation: 'statement.run', target, mode: 'read',
            statement: { sql: 'SELECT i.due_att FROM (VALUES (1)) i(due_at)', parameters: [] } });
        expect(DatabaseOperationResultV1Schema.parse(result)).toMatchObject({ ok: false, status: 'failed',
            cause: { source: 'engine', code: '42703', hint: expect.stringContaining('i.due_at') } });
    });

    it('uses the acquired address on its private native connection', async () => {
        const connection = await openDatabaseConnection({ databaseEngines: computerOwnerEngines, connectionString: secretValue, access: 'read' }); connections.push(connection);
        expect(connection.engine).toBe('postgresql');
        expect(await connection.execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: "SELECT 'manual-postgresql'::text", parameters: [] } }))
            .toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: 'manual-postgresql' }] }] }] });
        expect(JSON.stringify(connection)).not.toContain(secretValue);
    });

    it('preserves the native PostgreSQL refusal and can reopen the same Saved Secret', async () => {
        const psql = join(binaries, 'psql');
        const admin = ['-X', '-h', directory, '-U', 'fixture', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'];
        await run(psql, [...admin, '-c', 'CREATE DATABASE dbw_reconnect']);
        const address = new URL(secretValue);
        address.pathname = '/dbw_reconnect';
        const input = { databaseEngines: computerOwnerEngines, connectionString: address.href, access: 'read' } as const;
        await run(psql, [...admin, '-c', 'ALTER DATABASE dbw_reconnect ALLOW_CONNECTIONS false']);
        try {
            await expect(openDatabaseConnection(input)).rejects.toMatchObject({
                code: 'database_connection_refused',
                data: { failureCause: { nativeErrorCode: '55000' } },
            });
        } finally {
            await run(psql, [...admin, '-c', 'ALTER DATABASE dbw_reconnect ALLOW_CONNECTIONS true']);
        }
        const connection = await openDatabaseConnection(input); connections.push(connection);
        expect(await connection.execute({ operation: 'statement.run', target, mode: 'read', statement: {
            sql: 'SELECT current_database()', parameters: [],
        } })).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: 'dbw_reconnect' }] }] }] });
    });
});

const mysqlAddress = process.env.HAPPIER_TEST_MYSQL_URL;
it.skipIf(!mysqlAddress)('selects the real MySQL adapter for an acquired manual address', async () => {
    const connection = await openDatabaseConnection({ databaseEngines: computerOwnerEngines, connectionString: mysqlAddress!, access: 'read' }); connections.push(connection);
    expect(connection.engine).toBe('mysql');
    expect(await connection.execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: "SELECT 'manual-mysql'", parameters: [] } }))
        .toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: 'manual-mysql' }] }] }] });
    expect(JSON.stringify(connection)).not.toContain(mysqlAddress!);
});
