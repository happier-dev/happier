import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { builtinDatabaseCapabilities } from '../capabilities.js';
import { openMysqlConnection } from './mysql.js';

// mysql2 is the external native driver boundary; compilation and decoding stay real.
const driver = vi.hoisted(() => ({ createConnection: vi.fn() }));
vi.mock('mysql2', () => ({ createConnection: driver.createConnection }));
afterEach(() => vi.clearAllMocks());

const target = { kind: 'connection', ownerAccountId: 'account', connectionId: 'fixture' } as const;

function nativeFrame(names: string[], rows: (string | number | null)[][]) {
    return [rows, names.map(name => ({ name, columnType: 253, characterSet: 45 }))];
}

function nativeConnection(database: string | null = 'native_fixture', version = '8.4.7') {
    const executions: string[] = [];
    const respond = (sql: string) => {
        executions.push(sql);
        if (sql.startsWith('SELECT VERSION()')) {
            return nativeFrame(['version', 'sql_mode', 'database', 'current_user', 'server_hostname', 'server_port', 'autocommit', 'performance_schema'],
                [[version, 'NO_BACKSLASH_ESCAPES,ANSI_QUOTES', database, 'happier_ro@localhost', 'native-server', '3306', 1, 0]]);
        }
        if (sql.includes('AS size_bytes')) return nativeFrame(['size_bytes', 'table_bytes', 'index_bytes'], [['9007199254740993', '9007199254740992', '1']]);
        if (sql.includes('instrumentation_enabled')) return nativeFrame(['key', 'instrumentation_enabled'], [[null, 0]]);
        if (sql.startsWith('SELECT SCHEMA_NAME')) return nativeFrame(['SCHEMA_NAME'], [['native_fixture']]);
        if (sql === 'SELECT id FROM items WHERE id>?') return nativeFrame(['id'], Array.from({ length: 100 }, (_, index) => [String(index + 1)]));
        throw new Error('Unexpected native SQL');
    };
    const execute = vi.fn(async (sql: string): Promise<unknown> => respond(sql));
    const query = vi.fn(async (sql: string) => /^(SET SESSION |START TRANSACTION|COMMIT|ROLLBACK)/u.test(sql) ? [[], []] : respond(sql));
    const stream = vi.fn((sql: string, _values: unknown[]) => {
        const command = new EventEmitter();
        queueMicrotask(() => {
            const [rows, fields] = respond(sql);
            command.emit('fields', fields, 0);
            for (const row of rows!) command.emit('result', row, 0);
            command.emit('end');
        });
        return command;
    });
    const core = Object.assign(new EventEmitter(), {
        connect(callback: (error: Error | null) => void) { callback(null); },
        promise() { return { execute, query }; },
        execute: stream,
        destroy: vi.fn(),
        stream: new PassThrough(),
    });
    driver.createConnection.mockReturnValue(core);
    return { core, executions, execute, query, stream };
}

it('applies the caller-owned statement timeout before admitting a MySQL operation', async () => {
    const native = nativeConnection();
    const connection = await openMysqlConnection('mysql://happier_ro:private@unreachable.invalid/native_fixture', undefined,
        { sessionGuardSql: 'SET SESSION max_execution_time=20000' });
    try {
        expect(native.query.mock.calls.map(([sql]) => sql)).toContain('SET SESSION max_execution_time=20000');
        expect(await connection.execute({ operation: 'statement.run', target, mode: 'read',
            statement: { sql: 'SELECT id FROM items WHERE id>?', parameters: [{ type: 'text', value: '0' }] },
            demand: { rows: 1 } })).toMatchObject({ ok: true });
    } finally { await connection.close(); }
});

it('refuses opening when the MySQL session guard cannot be applied', async () => {
    const native = nativeConnection();
    const original = native.query.getMockImplementation()!;
    native.query.mockImplementation(async (sql: string) => {
        if (sql === 'SET SESSION max_execution_time=20000') throw new Error('session guard refused');
        return original(sql);
    });
    await expect(openMysqlConnection('mysql://happier_ro:private@unreachable.invalid/native_fixture', undefined,
        { sessionGuardSql: 'SET SESSION max_execution_time=20000' })).rejects.toThrow('session guard refused');
    expect(native.core.destroy).toHaveBeenCalledOnce();
});

it('opens native MySQL stats with held setup facts and no per-read metadata probes', async () => {
    const native = nativeConnection();
    const connection = await openMysqlConnection('mysql://happier_ro:private@unreachable.invalid/native_fixture');
    try {
        const request = { kind: 'stats.read', group: 'size', selection: {} } as const;
        const result = await connection.execute({ operation: 'stats.read', target, request });
        expect(result).toMatchObject({ ok: true, operation: 'stats.read', observation: {
            status: 'available', engineId: 'mysql', scope: { database: 'native_fixture' },
            data: { bytes: '9007199254740993', measurement: 'table_bytes_estimate' },
            intervalBasis: { bindingKey: expect.any(String), databaseIdentity: expect.any(String), selectionKey: JSON.stringify(request) },
        } });
        expect(DatabaseOperationResultV1Schema.safeParse(result).success).toBe(true);
        const before = native.query.mock.calls.length + native.execute.mock.calls.length;
        expect(await connection.execute({ operation: 'stats.read', target, request })).toMatchObject({ ok: true,
            observation: { status: 'available', data: { bytes: '9007199254740993' } } });
        expect(native.query.mock.calls.length + native.execute.mock.calls.length - before).toBe(1);
        expect(native.execute).not.toHaveBeenCalled();
        expect(native.executions).toHaveLength(3); // One setup query, one demanded query per read.
        expect(native.executions.filter(sql => sql.startsWith('SELECT VERSION()'))).toHaveLength(1);
        expect(await connection.execute({ operation: 'stats.read', target, request: {
            kind: 'stats.read', group: 'indexAdvice', selection: { statementKey: 'native_fixture:digest' },
        } })).toMatchObject({ ok: true, observation: { status: 'unavailable', reason: 'unsupported_group' } });
        expect(native.executions).toHaveLength(3);
        expect(await connection.execute({ operation: 'stats.read', target, request: {
            kind: 'stats.read', group: 'statements', selection: { page: { rows: 10 }, order: 'calls' },
        } })).toMatchObject({ ok: true, observation: { status: 'unavailable', reason: 'instrumentation_disabled' } });
    } finally { await connection.close(); }
    expect(native.core.destroy).toHaveBeenCalledOnce();
});

it('uses one native prepared stream for a demanded SQL page and retains a rerun', async () => {
    const native = nativeConnection();
    const connection = await openMysqlConnection('mysql://happier_ro:private@unreachable.invalid/native_fixture');
    try {
        const sql = 'SELECT id FROM items WHERE id>?';
        expect(await connection.execute({ operation: 'statement.run', target, mode: 'read',
            statement: { sql, parameters: [{ type: 'text', value: '0' }] },
            demand: { rows: 2, window: { kind: 'rows', offset: 6 } } })).toMatchObject({ ok: true, results: [{
                durationMs: expect.any(Number),
                rows: [{ cells: [{ value: '7' }] }, { cells: [{ value: '8' }] }],
                completeness: { complete: false, reason: 'page', continuation: { kind: 'rerun', snapshot: false,
                    demand: { window: { kind: 'rows', offset: 8 } } } },
            }] });
        expect(native.stream).toHaveBeenCalledExactlyOnceWith(sql, ['0']);
        expect(native.execute).not.toHaveBeenCalled();
    } finally { await connection.close(); }
});

it.each([false, true])('reports the MySQL result when the cancellation connection cannot open (COMMIT sent: %s)', async (commitSent) => {
    const native = nativeConnection();
    const originalQuery = native.query.getMockImplementation()!;
    const controlError = Object.assign(new Error('Cancellation connection could not open'), { code: 'ECONNREFUSED' });
    const cancellationError = Object.assign(new Error('Native operation cancelled'), { code: 'ABORT_ERR' });
    driver.createConnection.mockReturnValueOnce(native.core).mockImplementationOnce(() => { throw controlError; });
    const pending = Promise.withResolvers<void>();
    const active = Promise.withResolvers<never>();
    native.query.mockImplementation(async (sql: string) => {
        if (sql !== 'COMMIT' || !commitSent) return originalQuery(sql);
        pending.resolve();
        return active.promise;
    });
    native.execute.mockImplementation(async () => {
        if (commitSent) return [{ affectedRows: 1 }, []];
        pending.resolve();
        return active.promise;
    });
    const connection = await openMysqlConnection('mysql://happier_ro:private@unreachable.invalid/native_fixture');
    const controller = new AbortController();
    try {
        const result = connection.execute({ operation: 'statement.run', target, mode: 'write',
            statements: [{ sql: 'UPDATE items SET value = 1', parameters: [] }] }, controller.signal);
        await pending.promise;
        controller.abort(cancellationError);
        await expect(result).resolves.toMatchObject(commitSent
            ? { ok: false, status: 'outcome_unknown', code: 'database_outcome_unknown', cause: { code: 'ABORT_ERR' } }
            : { ok: false, status: 'failed', code: 'database_transport_error', cause: {
                source: 'transport', code: 'ECONNREFUSED', hint: expect.stringMatching(/did not confirm/),
            } });
    } finally {
        active.reject(cancellationError);
        await expect(connection.close()).rejects.toBe(controlError);
    }
});

it('keeps confirmed MySQL cancellation when releasing the control stream fails', async () => {
    const native = nativeConnection();
    const control = nativeConnection();
    const active = Promise.withResolvers<never>();
    const started = Promise.withResolvers<void>();
    const killed = Object.assign(new Error('The native connection was killed'), { code: 'PROTOCOL_CONNECTION_LOST' });
    const cleanupError = new Error('Could not release the cancellation stream');
    native.execute.mockImplementation(() => {
        started.resolve();
        return active.promise;
    });
    const threadId = 42;
    Object.assign(native.core, { threadId });
    control.query.mockImplementation(async sql => {
        if (sql !== `KILL CONNECTION ${threadId}`) throw new Error('Unexpected cancellation control command');
        active.reject(killed);
        // mysql2 may close its TLS stream without emitting a connection-level end event.
        native.core.stream.destroy();
        return [[], []];
    });
    driver.createConnection.mockReturnValueOnce(native.core).mockReturnValueOnce(control.core);
    const openStream = vi.fn()
        .mockResolvedValueOnce({ stream: new PassThrough(), close: async () => {} })
        .mockResolvedValueOnce({ stream: new PassThrough(), close: async () => { throw cleanupError; } });
    const connection = await openMysqlConnection('mysql://happier_ro:private@unreachable.invalid/native_fixture', undefined, { openStream });
    const controller = new AbortController();
    try {
        const result = connection.execute({ operation: 'statement.run', target, mode: 'read',
            statement: { sql: 'SELECT id FROM items', parameters: [] } }, controller.signal);
        await started.promise;
        controller.abort();
        await expect(result).resolves.toMatchObject({ ok: false, status: 'cancelled', code: 'database_cancelled' });
    } finally {
        await expect(connection.close()).rejects.toBe(cleanupError);
    }
});

it('answers with the lost statement when undoing and releasing the connection also fail', async () => {
    const native = nativeConnection();
    const lost = Object.assign(new Error('Connection lost'), { code: 'ECONNRESET' });
    const openStream = vi.fn().mockResolvedValue({ stream: new PassThrough(), close: async () => { throw new Error('Could not release the tunnel'); } });
    const connection = await openMysqlConnection('mysql://happier_ro:private@unreachable.invalid/native_fixture', undefined, { openStream });
    native.execute.mockRejectedValue(lost);
    native.query.mockImplementation(async sql => {
        if (sql === 'ROLLBACK') throw lost;
        return [[], []];
    });
    await expect(connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction',
        statements: [{ sql: 'UPDATE items SET id=1', parameters: [] }] }))
        .resolves.toMatchObject({ ok: false, status: 'failed', code: 'database_transport_error', cause: { code: 'ECONNRESET' } });
});

it('keeps absent selected-database facts unavailable', async () => {
    nativeConnection(null);
    const connection = await openMysqlConnection('mysql://happier_ro:private@unreachable.invalid');
    try {
        expect(await connection.execute({ operation: 'stats.read', target, request: { kind: 'stats.read', group: 'size', selection: {} } }))
            .toMatchObject({ ok: false, status: 'unavailable', code: 'database_operation_unavailable' });
    } finally { await connection.close(); }
});

it('holds MariaDB dialect and instrumentation facts across demands on the same connection', async () => {
    const native = nativeConnection('native_fixture', '10.11.20-MariaDB');
    const connection = await openMysqlConnection('mysql://happier_ro:private@unreachable.invalid/native_fixture');
    try {
        const request = { kind: 'stats.read', group: 'statements', selection: { page: { rows: 10 }, order: 'calls' } } as const;
        for (const _ of [1, 2]) expect(await connection.execute({ operation: 'stats.read', target, request }))
            .toMatchObject({ ok: true, observation: { status: 'unavailable', reason: 'instrumentation_disabled' } });
        expect(native.executions.filter(sql => sql.startsWith('SELECT VERSION()'))).toHaveLength(1);
        expect(native.query.mock.calls.slice(1).map(([sql]) => sql)).toEqual(['SET SESSION tx_read_only=1']);
    } finally { await connection.close(); }
});

it('preserves unclassified statistics engine and transport failures instead of guessing prerequisites', async () => {
    const native = nativeConnection();
    const connection = await openMysqlConnection('mysql://happier_ro:private@unreachable.invalid/native_fixture');
    const input = { operation: 'stats.read', target, request: { kind: 'stats.read', group: 'size', selection: {} } } as const;
    try {
        expect(await connection.execute(input)).toMatchObject({ ok: true, observation: { status: 'available' } });
        for (const failure of [
            { code: 'ER_PARSE_ERROR', sqlState: '42000', result: 'database_engine_error' },
            { code: 'ECONNRESET', result: 'database_transport_error' },
        ]) {
            native.query.mockRejectedValueOnce(Object.assign(new Error('Native read failed'), failure));
            expect(await connection.execute(input)).toMatchObject({ ok: false, code: failure.result, cause: { code: failure.code } });
        }
    } finally { await connection.close(); }
});

it('advertises implemented builtin statistics while execution owns group availability', () => {
    for (const engine of ['postgresql', 'mysql', 'sqlite'] as const) {
        expect(builtinDatabaseCapabilities(engine).find(capability => capability.operation === 'stats.read'))
            .toEqual({ operation: 'stats.read', available: true });
        const setupAndCancel = builtinDatabaseCapabilities(engine)
            .filter(capability => capability.available && (capability.operation === 'stats.enable' || capability.operation === 'activity.cancel'))
            .map(capability => capability.operation);
        expect(setupAndCancel).toEqual(engine === 'postgresql' ? ['activity.cancel', 'stats.enable'] : []);
    }
});
