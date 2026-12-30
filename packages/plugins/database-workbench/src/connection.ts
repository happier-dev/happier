import { fileURLToPath } from 'node:url';
import {
    type DatabaseEngineIdV1,
    type DatabaseCapabilityV1,
    type DatabaseOperationClassV1,
    type DatabaseDescriptorV1,
    type DatabaseOperationInputV1,
    type DatabaseOperationResultV1,
} from '@happier-dev/plugin-sdk/database';
import { isPluginError, PluginError, type DatabaseEngineConnectionV1, type DatabaseEnginesServiceV1, type DeploymentDatabaseEndpointV1 } from '@happier-dev/plugin-sdk';
import { bindManagedDatabaseLogin, readManagedDatabaseEndpoint, builtinDatabaseConnectionEngine, databaseConnectionComputerUse, databaseConnectionScheme, databaseConnectionUrl, parseDatabaseConnectionUrl, sqliteDatabaseFileUrl } from '@happier-dev/databases';
import { databaseConsoleStatementsV1, DatabaseStatementError } from '@happier-dev/databases/statements';
import { builtinDatabaseCapabilities } from './capabilities.js';
import { nativeStatementParameters } from './statementParameters.js';

const databaseUnreachableCodes = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH']);

export type DatabaseWorkbenchConnection = DatabaseEngineConnectionV1 & Readonly<{ databaseName?: string; engineVersion?: string }>;

/** Private demand input. Saved definitions count actual parameters, which can skip SQLite bind indices. */
export type DatabaseWorkbenchOperationInput = DatabaseOperationInputV1 & Readonly<{ savedParameterOrder?: true }>;

/** Free engines need no SQL execution to quote an admitted statement. */
export async function executeDatabaseWorkbenchOperation(
    descriptor: Pick<DatabaseDescriptorV1, 'capabilities' | 'engine'>,
    connection: Pick<DatabaseWorkbenchConnection, 'execute'>,
    input: DatabaseWorkbenchOperationInput,
    signal?: AbortSignal,
): Promise<DatabaseOperationResultV1> {
    signal?.throwIfAborted();
    if (input.savedParameterOrder) {
        const { savedParameterOrder: _savedParameterOrder, ...statementInput } = input;
        input = statementInput;
        if (descriptor.engine === 'sqlite' && input.operation === 'statement.run' && input.mode === 'read' && input.statement.parameters.length) {
            const { sql, parameters } = input.statement;
            try {
                const [layout] = databaseConsoleStatementsV1(sql, descriptor.engine);
                if (layout?.parameterSlots.length === parameters.length) {
                    const indices = layout.parameterSlots.map(slot => slot.index);
                    input = { ...input, statement: { sql, parameters: [...nativeStatementParameters(indices, parameters)] } };
                }
            } catch (error) {
                // The engine reports malformed SQL through its ordinary refusal path.
                if (!(error instanceof DatabaseStatementError)) throw error;
            }
        }
    }
    if (input.operation === 'statement.run' && input.mode === 'read'
        && (input.pricing?.kind === 'estimate' || input.pricing?.kind === 'free' || input.pricing?.kind === 'billing')) {
        const priced = descriptor.capabilities.some(capability => capability.operation === 'statement.run'
            && capability.available && capability.pricing === 'provider_bytes');
        if (!priced && input.pricing.kind === 'billing') {
            return { ok: false, status: 'unavailable', code: 'database_operation_unavailable', reason: 'This source cannot read provider billing.' };
        }
        if (!priced && input.pricing.kind === 'estimate') return { ok: true, operation: 'statement.run', results: [] };
        if (priced && input.pricing.kind === 'free') {
            return { ok: false, status: 'unavailable', code: 'paid_automatic_work_requires_person', reason: 'This source now requires paid work.' };
        }
        if (input.pricing.kind === 'free') {
            const { pricing: _admittedFree, ...statement } = input;
            return await connection.execute(statement, signal);
        }
    }
    return await connection.execute(input, signal);
}

function selectDatabaseConnection(address: string | URL, databaseEngines?: DatabaseEnginesServiceV1) {
    const url = typeof address === 'string' ? databaseConnectionUrl(address) : address;
    const scheme = databaseConnectionScheme(url);
    const candidates = databaseEngines?.list().filter(engine => engine.scheme === scheme) ?? [];
    if (candidates.length > 1) throw new PluginError({ code: 'plugin_service_unavailable' });
    const contributed = candidates[0];
    if (contributed && databaseEngines) return { engine: contributed.engineId, capabilities: contributed.capabilities,
        contributed: true, opensComputerFile: contributed.opensComputerFile, service: databaseEngines } as const;
    if (!builtinDatabaseConnectionEngine(url)) return undefined;
    const connection = parseDatabaseConnectionUrl(url);
    return { engine: connection.engine, capabilities: builtinDatabaseCapabilities(connection.engine), contributed: false, connection } as const;
}

// Names for the Connect recovery shown when an optional engine plugin is missing.
const optionalEnginePluginNames: ReadonlyMap<string, string> = new Map([
    ['duckdb', 'DuckDB'], ['clickhouse', 'ClickHouse'], ['bigquery', 'BigQuery'],
]);

function missingDatabaseEngine(connectionString: string): PluginError {
    const scheme = databaseConnectionScheme(connectionString);
    const enginePluginName = optionalEnginePluginNames.get(scheme);
    return new PluginError({ code: 'plugin_service_unavailable', ...(enginePluginName ? {
        message: `In Settings → Plugins, install or re-enable the ${enginePluginName} plugin on this computer.`,
        details: { enginePluginName },
        remediation: { kind: 'openSettings', path: `/settings/plugins/happier.database.${scheme}` },
    } : {}) });
}

type DatabaseConnectionDescriptor = Readonly<{
    engine: DatabaseEngineIdV1; capabilities: readonly DatabaseCapabilityV1[];
    endpointLabel?: string; databaseName?: string;
}>;

function publicDatabaseName(connection: ReturnType<typeof parseDatabaseConnectionUrl>) {
    return connection.engine === 'sqlite' ? undefined : connection.database || undefined;
}

/** Cold discovery ignores URLs whose schemes have no enabled database engine. */
export function findDatabaseConnectionDescriptor(connectionString: string | URL, databaseEngines?: DatabaseEnginesServiceV1): DatabaseConnectionDescriptor | undefined {
    const selected = selectDatabaseConnection(connectionString, databaseEngines);
    if (!selected) return undefined;
    const { engine, capabilities } = selected;
    if (selected.contributed) return { engine, capabilities };
    const { connection } = selected;
    const endpointLabel = connection.hostname
        ? `${connection.hostname}${connection.port === undefined ? '' : `:${connection.port}`}` : undefined;
    const databaseName = publicDatabaseName(connection);
    return { engine, capabilities, ...(endpointLabel ? { endpointLabel } : {}), ...(databaseName ? { databaseName } : {}) };
}

/** No driver load or connection open is needed to select a contributed scheme. */
export function describeDatabaseConnection(connectionString: string, databaseEngines?: DatabaseEnginesServiceV1): DatabaseConnectionDescriptor {
    const descriptor = findDatabaseConnectionDescriptor(connectionString, databaseEngines);
    if (!descriptor) throw missingDatabaseEngine(connectionString);
    return descriptor;
}

/** The host says whether this requester may use the computer's own files. */
export async function admitDatabaseFile(name: 'SQLite' | 'Database', databaseEngines: DatabaseEnginesServiceV1 | undefined) {
    if (await databaseEngines?.mayUseComputerFiles?.()) return;
    throw new PluginError({ code: 'database_shared_computer_refused',
        message: `${name} files can’t be opened on a shared computer with separate users. Ask the computer’s owner, or open the file on your own computer.` });
}

/** Every open passes here once. */
async function admitComputerUse(selected: NonNullable<ReturnType<typeof selectDatabaseConnection>>, connectionString: string,
    databaseEngines: DatabaseEnginesServiceV1 | undefined) {
    if (selected.contributed) {
        if (selected.opensComputerFile) await admitDatabaseFile('Database', databaseEngines);
        return;
    }
    const use = databaseConnectionComputerUse(connectionString);
    if (!use) return;
    if (use === 'file') return admitDatabaseFile('SQLite', databaseEngines);
    if (await databaseEngines?.mayUseComputerFiles?.()) return;
    throw new PluginError({ code: 'database_shared_computer_refused',
        message: 'This address uses the shared computer’s own database socket, certificate files or saved password. Use a network address with its own user name and password.' });
}

/** Credential acquisition and access admission remain with the invoking target owner. */
export async function openDatabaseConnection(input: Readonly<{
    connectionString: string; access: DatabaseOperationClassV1; signal?: AbortSignal; databaseEngines?: DatabaseEnginesServiceV1;
    providerEndpoint?: DeploymentDatabaseEndpointV1;
    verify?: true;
}>): Promise<DatabaseWorkbenchConnection> {
    input.signal?.throwIfAborted();
    const bound = input.providerEndpoint
        ? bindManagedDatabaseLogin(readManagedDatabaseEndpoint(input.providerEndpoint), input.connectionString, 'database_connection_unavailable')
        : undefined;
    const connectionString = bound?.connectionString ?? input.connectionString;
    const descriptor = selectDatabaseConnection(connectionString, bound ? undefined : input.databaseEngines);
    if (!descriptor) throw missingDatabaseEngine(connectionString);
    await admitComputerUse(descriptor, connectionString, input.databaseEngines);
    if (descriptor.contributed) return descriptor.service.open(descriptor.engine, {
        connectionString, access: input.access, signal: input.signal, verify: input.verify,
    });
    const databaseName = publicDatabaseName(descriptor.connection);
    const facts = databaseName ? { databaseName } : {};
    const engine = descriptor.engine;
    try {
        switch (engine) {
            case 'postgresql': {
                const { openPostgresqlConnection } = await import('./postgresql.js');
                return { engine, ...facts, ...await openPostgresqlConnection(connectionString, input.signal, { access: input.access, tls: bound?.tls }) };
            }
            case 'mysql': {
                const { openMysqlConnection } = await import('./mysql.js');
                return { engine, ...facts, ...await openMysqlConnection(connectionString, input.signal, { tls: bound?.tls }) };
            }
            case 'sqlite': {
                const { openSqliteConnection } = await import('./sqlite.js');
                return { engine, ...await openSqliteConnection(fileURLToPath(sqliteDatabaseFileUrl(connectionString)), { readOnly: input.access === 'read' }) };
            }
        }
    } catch (error) {
        if (isPluginError(error)) throw error;
        input.signal?.throwIfAborted();
        const nativeErrorCode = typeof error === 'object' && error !== null && 'code' in error
            && typeof error.code === 'string' ? error.code : undefined;
        // pg reports an EOF during startup without a native error code.
        const postgresqlStartupClosed = engine === 'postgresql' && nativeErrorCode === undefined
            && error instanceof Error && error.message === 'Connection terminated unexpectedly';
        if (postgresqlStartupClosed || (nativeErrorCode && databaseUnreachableCodes.has(nativeErrorCode))) {
            const code = 'database_target_unavailable';
            throw new PluginError({
                code,
                message: 'Happier couldn’t reach the database from this Machine. Check that the database is running and reachable, then try again.',
                failureCause: {
                    phase: 'database.connection.open', errorClass: 'Error', errorCode: code,
                    httpStatus: null, ...(nativeErrorCode === undefined ? {} : { nativeErrorCode }),
                },
            });
        }
        if (engine === 'mysql') {
            const { MysqlOperationError } = await import('@happier-dev/databases/mysql');
            if (error instanceof MysqlOperationError) {
                const failure = error.failure;
                const cause = 'cause' in failure ? failure.cause : undefined;
                const code = failure.code === 'database_engine_error' ? 'database_connection_refused' : failure.code;
                throw new PluginError({ code, message: error.message, ...(cause ? { failureCause: {
                    phase: 'database.connection.open', errorClass: 'Error', errorCode: code,
                    httpStatus: null, nativeErrorCode: cause.code,
                } } : {}) });
            }
        }
        if (engine !== 'postgresql') throw error;
        const { postgresqlFailureCause } = await import('@happier-dev/databases/postgresql');
        const cause = postgresqlFailureCause(error);
        if (cause.source !== 'engine') throw error;
        const code = 'database_connection_refused';
        const message = cause.code.startsWith('28')
            ? 'The database refused the connection, so check the connection’s login and database name before trying again.'
            : 'The database refused the connection.';
        throw new PluginError({ code, message, failureCause: {
            phase: 'database.connection.open', errorClass: 'Error', errorCode: code, httpStatus: null, nativeErrorCode: cause.code,
        } });
    }
}
