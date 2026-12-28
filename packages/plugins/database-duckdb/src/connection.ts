import { fileURLToPath } from 'node:url';
import { PluginError, type PluginDatabaseEngineDefinitionV1, type PluginDatabaseEngineRuntimeV1 } from '@happier-dev/plugin-sdk';
import type {
    DatabaseCellV1, DatabaseColumnV1, DatabaseFailureV1, DatabaseReadStatementInputV1,
    DatabaseRowV1, DatabaseStatementV1,
} from '@happier-dev/plugin-sdk/database';
import { databaseStatementReadPrefix, fitDatabaseOperationResult } from '@happier-dev/databases/result-envelope';
import type { DuckDBInstance as NativeInstance, DuckDBValue } from '@duckdb/node-api';

type Connection = Readonly<{
    instance: NativeInstance;
    selectStatementType: number;
    blobValue: typeof import('@duckdb/node-api').blobValue;
}>;
const cancelled: DatabaseFailureV1 = { ok: false, status: 'cancelled', code: 'database_cancelled' };

function filePath(connection: string): string {
    try {
        const url = new URL(connection);
        if (url.protocol === 'duckdb:' && url.pathname.startsWith('/') && !url.username && !url.password && !url.port && !url.search && !url.hash) {
            return fileURLToPath('file:' + url.href.slice(url.protocol.length));
        }
    } catch {
        // Native path validation remains with Node and the URL is confidential.
    }
    throw new PluginError({ code: 'invalid_database_connection_url', message: 'Enter the absolute path to a DuckDB file.' });
}

function column(name: string, nativeType: string): DatabaseColumnV1 {
    const facts = { name, nativeType };
    if (/^(?:U?(?:TINY|SMALL|BIG|HUGE)?INT(?:EGER)?|BIGNUM)$/u.test(nativeType)) return { ...facts, semanticType: 'integer' };
    if (/^DECIMAL\(\d+,\s*\d+\)$/u.test(nativeType)) return { ...facts, semanticType: 'decimal' };
    if (nativeType === 'FLOAT' || nativeType === 'DOUBLE') return { ...facts, semanticType: 'float' };
    if (nativeType === 'BOOLEAN') return { ...facts, semanticType: 'boolean' };
    if (/^(?:DATE|TIME|INTERVAL)/u.test(nativeType)) return { ...facts, semanticType: 'temporal' };
    if (nativeType === 'BLOB') return { ...facts, semanticType: 'binary' };
    return { ...facts, semanticType: 'text' };
}

function cell(value: DuckDBValue, type: DatabaseColumnV1): DatabaseCellV1 {
    if (value === null) return { type: 'null' };
    switch (type.semanticType) {
        case 'integer': return { type: 'integer', value: String(value) };
        case 'decimal': return { type: 'decimal', value: String(value) };
        case 'temporal': return { type: 'temporal', value: String(value), nativeType: type.nativeType };
        case 'binary': {
            if (typeof value !== 'object' || !('bytes' in value) || !(value.bytes instanceof Uint8Array)) {
                throw new Error('Invalid DuckDB blob');
            }
            return { type: 'binary', encoding: 'base64', value: Buffer.from(value.bytes).toString('base64') };
        }
        case 'boolean': return { type: 'boolean', value: value === true };
        case 'float': {
            const n = Number(value);
            return { type: 'float', value: Number.isFinite(n) ? n : Number.isNaN(n) ? 'NaN' : n < 0 ? '-Infinity' : 'Infinity' };
        }
        default: return { type: 'text', value: String(value) };
    }
}

function parameter(connection: Connection, value: DatabaseStatementV1['parameters'][number]): DuckDBValue {
    if (value.type === 'null') return null;
    if (value.type === 'integer') return BigInt(value.value);
    if (value.type === 'float') return Number(value.value);
    if (value.type === 'binary') return connection.blobValue(Buffer.from(value.value, 'base64'));
    return value.value;
}

function refused(code: string, message: string): DatabaseFailureV1 {
    return { ok: false, status: 'failed', code: 'database_engine_error', cause: { source: 'engine', code, message } };
}

async function executeRead(connection: Connection, input: DatabaseReadStatementInputV1, signal?: AbortSignal) {
    const session = await connection.instance.connect();
    const interrupt = () => session.interrupt();
    try {
        signal?.throwIfAborted();
        signal?.addEventListener('abort', interrupt, { once: true });
        const extracted = await session.extractStatements(input.statement.sql);
        if (extracted.count !== 1) return refused('read_only_statement_required', 'Run one read-only DuckDB statement at a time.');
        const prepared = await extracted.prepare(0);
        try {
            if (prepared.statementType !== connection.selectStatementType) {
                return refused('read_only_statement_required', 'This DuckDB connection only runs read-only statements.');
            }
            const values = input.statement.parameters;
            if (prepared.parameterCount !== values.length) return refused('invalid_parameters', 'Supply a value for each DuckDB parameter.');
            values.forEach((value, index) => prepared.bindValue(index + 1, parameter(connection, value)));
            signal?.throwIfAborted();
            const results = await prepared.stream();
            try {
                const columns = results.columnNames().map((name, index) => column(name, results.columnType(index).toString()));
                const prefix = databaseStatementReadPrefix(input);
                const rows: DatabaseRowV1[] = [];
                for await (const batch of results.yieldRows()) {
                    for (const row of batch.slice(0, prefix === undefined ? batch.length : prefix - rows.length)) {
                        rows.push({ cells: row.map((value, index) => cell(value, columns[index]!)) });
                    }
                    if (prefix !== undefined && rows.length === prefix) break;
                }
                signal?.throwIfAborted();
                return fitDatabaseOperationResult(input, { ok: true, operation: 'statement.run',
                    results: [{ columns, rows, completeness: { complete: true } }],
                });
            } finally { results.closeSync(); }
        } finally { prepared.destroySync(); }
    } finally {
        signal?.removeEventListener('abort', interrupt);
        session.closeSync();
    }
}

export const duckDbEngine = {
    declaration: { engineId: 'duckdb', scheme: 'duckdb', opensComputerFile: true, capabilities: [{ operation: 'statement.run', available: true }] },
    runtime: {
        async open({ connectionString, access, signal }): Promise<Connection> {
            if (access === 'write') throw new PluginError({ code: 'database_operation_unavailable', message: 'This DuckDB connection is read-only.' });
            const path = filePath(connectionString);
            const native = await import('@duckdb/node-api').catch(() => {
                throw new PluginError({ code: 'plugin_service_unavailable', message: 'DuckDB native bindings could not be loaded on this Machine.' });
            });
            try {
                signal?.throwIfAborted();
                const instance = await native.DuckDBInstance.create(path, { access_mode: 'READ_ONLY', enable_external_access: 'false' });
                if (signal?.aborted) {
                    instance.closeSync();
                    signal.throwIfAborted();
                }
                return { instance, selectStatementType: native.StatementType.SELECT, blobValue: native.blobValue };
            } catch {
                signal?.throwIfAborted();
                throw new PluginError({ code: 'database_target_unavailable', message: 'The DuckDB database file could not be opened.' });
            }
        },
        async execute(connection, input, signal) {
            if (signal?.aborted) return cancelled;
            if (input.operation !== 'statement.run' || input.mode !== 'read') {
                return { ok: false, status: 'unavailable', code: 'database_operation_unavailable', reason: 'This DuckDB connection is read-only.' };
            }
            try {
                return await executeRead(connection, input, signal);
            } catch {
                return signal?.aborted ? cancelled : refused('duckdb_query_failed', 'DuckDB could not read this statement.');
            }
        },
        async close(connection) { connection.instance.closeSync(); },
    } satisfies PluginDatabaseEngineRuntimeV1<Connection>,
} satisfies PluginDatabaseEngineDefinitionV1;
