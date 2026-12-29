import { fileURLToPath } from 'node:url';
import { PluginError, type PluginDatabaseEngineDefinitionV1, type PluginDatabaseEngineRuntimeV1 } from '@happier-dev/plugin-sdk';
import type {
    DatabaseCapabilityV1, DatabaseCellV1, DatabaseColumnV1, DatabaseFailureV1, DatabaseFilterV1,
    DatabaseOperationInputV1, DatabaseOperationResultV1, DatabaseRowV1, DatabaseStatementV1,
} from '@happier-dev/plugin-sdk/database';
import { databaseRowsBindingV1 } from '@happier-dev/databases';
import { databaseStatementReadPrefix, fitDatabaseOperationResult, fitDatabaseRowsRead,
    relationCatalogueContinuation } from '@happier-dev/databases/result-envelope';
import { databaseStatementDiagnostic } from '@happier-dev/databases/statements';
import type { DuckDBInstance as NativeInstance, DuckDBValue } from '@duckdb/node-api';

type Connection = Readonly<{
    instance: NativeInstance;
    file: string;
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

async function readNative(connection: Connection, sql: string, values: readonly DuckDBValue[], signal?: AbortSignal, prefix?: number) {
    const session = await connection.instance.connect();
    const interrupt = () => session.interrupt();
    try {
        signal?.throwIfAborted();
        signal?.addEventListener('abort', interrupt, { once: true });
        const extracted = await session.extractStatements(sql);
        if (extracted.count !== 1) return refused('read_only_statement_required', 'Run one read-only DuckDB statement at a time.');
        const prepared = await extracted.prepare(0);
        try {
            if (prepared.statementType !== connection.selectStatementType) {
                return refused('read_only_statement_required', 'This DuckDB connection only runs read-only statements.');
            }
            if (prepared.parameterCount !== values.length) return refused('invalid_parameters', 'Supply a value for each DuckDB parameter.');
            values.forEach((value, index) => prepared.bindValue(index + 1, value));
            signal?.throwIfAborted();
            const results = await prepared.stream();
            try {
                const columns = results.columnNames().map((name, index) => column(name, results.columnType(index).toString()));
                const rows: DatabaseRowV1[] = [];
                for await (const batch of results.yieldRows()) {
                    for (const row of batch.slice(0, prefix === undefined ? batch.length : prefix - rows.length)) {
                        rows.push({ cells: row.map((value, index) => cell(value, columns[index]!)) });
                    }
                    if (prefix !== undefined && rows.length === prefix) break;
                }
                signal?.throwIfAborted();
                return { ok: true as const, columns, rows };
            } finally { results.closeSync(); }
        } finally { prepared.destroySync(); }
    } finally {
        signal?.removeEventListener('abort', interrupt);
        session.closeSync();
    }
}

const capabilities = [
    { operation: 'schemas.list', available: true },
    { operation: 'relations.list', available: true },
    { operation: 'relation.structure', available: true },
    { operation: 'rows.read', available: true },
    { operation: 'statement.run', available: true },
] satisfies DatabaseCapabilityV1[];

function cellText(row: DatabaseRowV1, index: number): string {
    const value = row.cells[index];
    return value?.type === 'text' ? value.value : '';
}

function quoteIdentifier(identifier: string): string {
    return '"' + identifier.replaceAll('"', '""') + '"';
}

function compileFilter(connection: Connection, filter: DatabaseFilterV1, values: DuckDBValue[]): string {
    switch (filter.kind) {
        case 'null': return `${quoteIdentifier(filter.column)} IS ${filter.isNull ? '' : 'NOT '}NULL`;
        case 'not': return `(NOT ${compileFilter(connection, filter.filter, values)})`;
        case 'and': case 'or': return filter.filters.length
            ? `(${filter.filters.map(child => compileFilter(connection, child, values)).join(filter.kind === 'and' ? ' AND ' : ' OR ')})`
            : filter.kind === 'and' ? 'TRUE' : 'FALSE';
        case 'comparison': {
            values.push(parameter(connection, filter.value));
            const name = quoteIdentifier(filter.column);
            const value = '$' + values.length;
            if (filter.operator === 'contains') return `contains(CAST(${name} AS VARCHAR), CAST(${value} AS VARCHAR))`;
            const operators = { eq: '=', ne: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' } as const;
            return `${name} ${operators[filter.operator]} ${value}`;
        }
    }
}

async function executeRead(connection: Connection, input: DatabaseOperationInputV1, signal?: AbortSignal): Promise<DatabaseOperationResultV1> {
    switch (input.operation) {
        case 'schemas.list': {
            const { database = null, search = null, page } = input;
            const result = await readNative(connection, `SELECT schema_name FROM information_schema.schemata
                WHERE catalog_name = COALESCE($1, current_database())
                AND ($2 IS NULL OR contains(lower(schema_name), lower($2)))
                AND ($3 IS NULL OR schema_name > $3)
                ORDER BY schema_name LIMIT $4`, [database, search, page.after ?? null, page.rows + 1], signal);
            if (!result.ok) return result;
            const schemas = result.rows.slice(0, page.rows).map(row => ({ name: cellText(row, 0) }));
            return { ok: true, operation: input.operation, schemas, completeness: result.rows.length > schemas.length
                ? { complete: false, reason: 'page', continuation: { kind: 'catalog', operation: input.operation, target: input.target,
                    after: schemas.at(-1)!.name, ...(input.search !== undefined ? { search: input.search } : {}),
                    ...(input.database ? { database: input.database } : {}) } }
                : { complete: true } };
        }
        case 'relations.list': {
            const { database = null, schema = null, search = null, exactName = null, page } = input;
            const result = await readNative(connection, `SELECT table_schema, table_name, table_type FROM information_schema.tables
                WHERE table_catalog = COALESCE($1, current_database()) AND ($2 IS NULL OR table_schema = $2)
                AND ($3 IS NULL OR contains(lower(table_name), lower($3))) AND ($4 IS NULL OR table_name = $4)
                AND ($5 IS NULL OR table_schema > $5 OR (table_schema = $5 AND table_name > $6))
                ORDER BY table_schema, table_name LIMIT $7`, [database, schema, search, exactName,
                page.after?.schema ?? null, page.after?.name ?? null, page.rows + 1], signal);
            if (!result.ok) return result;
            const relations = result.rows.slice(0, page.rows).map(row => ({
                relation: { schema: cellText(row, 0), name: cellText(row, 1), ...(input.database ? { database: input.database } : {}) },
                kind: cellText(row, 2) === 'VIEW' ? 'view' as const : 'table' as const,
            }));
            return { ok: true, operation: input.operation, relations, completeness: result.rows.length > relations.length
                ? { complete: false, reason: 'page', continuation: relationCatalogueContinuation(input, { schema: relations.at(-1)!.relation.schema, name: relations.at(-1)!.relation.name }) }
                : { complete: true } };
        }
        case 'relation.structure': {
            const { relation } = input;
            const result = await readNative(connection, `SELECT c.column_name, c.data_type, c.is_nullable, c.is_generated, t.table_type
                FROM information_schema.columns c
                JOIN information_schema.tables t USING (table_catalog, table_schema, table_name)
                WHERE c.table_catalog = COALESCE($1, current_database()) AND c.table_schema = $2 AND c.table_name = $3
                ORDER BY c.ordinal_position`, [relation.database ?? null, relation.schema, relation.name], signal);
            if (!result.ok) return result;
            if (!result.rows.length) return refused('relation_missing', 'This DuckDB relation could not be found.');
            return { ok: true, operation: input.operation, structure: {
                relation, kind: cellText(result.rows[0]!, 4) === 'VIEW' ? 'view' : 'table',
                columns: result.rows.map(row => ({ ...column(cellText(row, 0), cellText(row, 1)),
                    nullable: cellText(row, 2) === 'YES', generated: cellText(row, 3) === 'ALWAYS' })),
                primaryKey: [], indexes: [], foreignKeys: [], capabilities,
            } };
        }
        case 'rows.read': {
            const { relation, page } = input;
            const next = page.continuation;
            if (next && (next.kind !== 'offset' ||
                JSON.stringify(databaseRowsBindingV1(next.binding)) !== JSON.stringify(databaseRowsBindingV1(input)))) {
                return refused('invalid_page_continuation', 'This page does not belong to the current table read.');
            }
            const table = [relation.database, relation.schema, relation.name]
                .filter(name => name !== undefined).map(quoteIdentifier).join('.');
            const projection = input.columns.length ? input.columns.map(quoteIdentifier).join(', ') : '*';
            const values: DuckDBValue[] = [];
            const where = input.filter ? ' WHERE ' + compileFilter(connection, input.filter, values) : '';
            const order = input.order.length ? input.order.map(item => `${quoteIdentifier(item.column)} ${item.direction}
                NULLS ${item.nulls ?? (item.direction === 'asc' ? 'first' : 'last')}`).join(', ') : 'ALL';
            values.push(page.rows + 1, next?.offset ?? 0);
            const result = await readNative(connection, `SELECT ${projection} FROM ${table}${where}
                ORDER BY ${order} LIMIT $${values.length - 1} OFFSET $${values.length}`, values, signal);
            if (!result.ok) return result;
            return fitDatabaseRowsRead(input, result.rows, { output: result.columns.map(item => item.name),
                columns: result.columns, primaryKey: [], order: [], backward: false });
        }
        case 'statement.run': {
            if (input.mode !== 'read') break;
            const { sql, parameters } = input.statement;
            const native = await readNative(connection, sql, parameters.map(value => parameter(connection, value)), signal,
                databaseStatementReadPrefix(input));
            if (!native.ok) return native;
            return { ok: true, operation: input.operation,
                results: [{ columns: native.columns, rows: native.rows, completeness: { complete: true } }] };
        }
    }
    return { ok: false, status: 'unavailable', code: 'database_operation_unavailable', reason: 'This DuckDB connection is read-only.' };
}

export const duckDbEngine = {
    declaration: { engineId: 'duckdb', scheme: 'duckdb', opensComputerFile: true, capabilities },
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
                return { instance, file: path, selectStatementType: native.StatementType.SELECT, blobValue: native.blobValue };
            } catch {
                signal?.throwIfAborted();
                throw new PluginError({ code: 'database_target_unavailable', message: 'The DuckDB database file could not be opened.' });
            }
        },
        async execute(connection, input, signal) {
            if (signal?.aborted) return cancelled;
            try {
                return fitDatabaseOperationResult(input, await executeRead(connection, input, signal));
            } catch (error) {
                if (signal?.aborted) return cancelled;
                const reason = error instanceof Error && /^[A-Z][A-Za-z ]* Error:/u.test(error.message)
                    ? databaseStatementDiagnostic(error.message, [connection.file]) : undefined;
                return refused('duckdb_query_failed', reason ?? 'DuckDB could not read this statement.');
            }
        },
        async close(connection) { connection.instance.closeSync(); },
    } satisfies PluginDatabaseEngineRuntimeV1<Connection>,
} satisfies PluginDatabaseEngineDefinitionV1;
