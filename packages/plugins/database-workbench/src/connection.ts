import { fileURLToPath } from 'node:url';
import {
    DatabaseBuiltinEngineIdV1Schema,
    type DatabaseEngineIdV1,
    type DatabaseCapabilityV1,
    type DatabaseManualTargetV1,
    type DatabaseOperationClassV1,
} from '@happier-dev/plugin-sdk/database';
import { isPluginError, PluginError, type DatabaseEngineConnectionV1, type DatabaseEnginesServiceV1 } from '@happier-dev/plugin-sdk';
import type { SecretsService } from '@happier-dev/plugin-sdk/secrets';
import { builtinDatabaseConnectionEngine, databaseConnectionScheme, parseDatabaseConnectionUrl, sqliteDatabaseFileUrl } from '@happier-dev/databases';
import { builtinDatabaseCapabilities } from './capabilities.js';
import { openSqliteConnection } from './sqlite.js';

export type DatabaseWorkbenchConnection = DatabaseEngineConnectionV1;

function selectDatabaseConnection(connectionString: string, databaseEngines?: DatabaseEnginesServiceV1) {
    const scheme = databaseConnectionScheme(connectionString);
    const candidates = databaseEngines?.list().filter(engine => engine.scheme === scheme) ?? [];
    if (candidates.length > 1) throw new PluginError({ code: 'plugin_service_unavailable' });
    const contributed = candidates[0];
    if (contributed) return { engine: contributed.engineId, capabilities: contributed.capabilities, contributed: true } as const;
    if (!builtinDatabaseConnectionEngine(connectionString)) return undefined;
    const connection = parseDatabaseConnectionUrl(connectionString);
    return { engine: connection.engine, capabilities: builtinDatabaseCapabilities(connection.engine), contributed: false, connection } as const;
}

type DatabaseConnectionDescriptor = Readonly<{
    engine: DatabaseEngineIdV1; capabilities: readonly DatabaseCapabilityV1[];
    endpointLabel?: string;
}>;

/** Cold discovery ignores URLs whose schemes have no enabled database engine. */
export function findDatabaseConnectionDescriptor(connectionString: string, databaseEngines?: DatabaseEnginesServiceV1): DatabaseConnectionDescriptor | undefined {
    const selected = selectDatabaseConnection(connectionString, databaseEngines);
    if (!selected) return undefined;
    const { engine, capabilities } = selected;
    if (selected.contributed) return { engine, capabilities };
    const { connection } = selected;
    const endpointLabel = connection.hostname
        ? `${connection.hostname}${connection.port === undefined ? '' : `:${connection.port}`}` : undefined;
    return { engine, capabilities, ...(endpointLabel ? { endpointLabel } : {}) };
}

/** No driver load or connection open is needed to select a contributed scheme. */
export function describeDatabaseConnection(connectionString: string, databaseEngines?: DatabaseEnginesServiceV1): DatabaseConnectionDescriptor {
    const descriptor = findDatabaseConnectionDescriptor(connectionString, databaseEngines);
    if (!descriptor) throw new PluginError({ code: 'plugin_service_unavailable' });
    return descriptor;
}

/** Credential acquisition and access admission remain with the invoking target owner. */
export async function openDatabaseConnection(input: Readonly<{
    connectionString: string; access: DatabaseOperationClassV1; signal?: AbortSignal; databaseEngines?: DatabaseEnginesServiceV1;
    onSelectedEngine?: (engine: DatabaseEngineIdV1) => Promise<void>;
}>): Promise<DatabaseWorkbenchConnection> {
    input.signal?.throwIfAborted();
    const descriptor = selectDatabaseConnection(input.connectionString, input.databaseEngines);
    if (!descriptor) throw new PluginError({ code: 'plugin_service_unavailable' });
    if (input.onSelectedEngine) {
        await input.onSelectedEngine(descriptor.engine);
        input.signal?.throwIfAborted();
    }
    if (descriptor.contributed && input.databaseEngines) return input.databaseEngines.open(descriptor.engine, {
        connectionString: input.connectionString, access: input.access, signal: input.signal,
    });
    const engine = DatabaseBuiltinEngineIdV1Schema.parse(descriptor.engine);
    try {
        switch (engine) {
            case 'postgresql': {
                const { openPostgresqlConnection } = await import('./postgresql.js');
                return { engine, ...await openPostgresqlConnection(input.connectionString, input.signal, { access: input.access }) };
            }
            case 'mysql': {
                const { openMysqlConnection } = await import('./mysql.js');
                return { engine, ...await openMysqlConnection(input.connectionString, input.signal) };
            }
            case 'sqlite': return { engine, ...await openSqliteConnection(fileURLToPath(sqliteDatabaseFileUrl(input.connectionString)), { readOnly: input.access === 'read' }) };
        }
    } catch (error) {
        if (isPluginError(error)) throw error;
        input.signal?.throwIfAborted();
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ECONNREFUSED') {
            throw new PluginError({ code: 'database_target_unavailable' });
        }
        if (engine !== 'postgresql') throw error;
        const { postgresqlFailureCause } = await import('@happier-dev/databases/postgresql');
        const cause = postgresqlFailureCause(error);
        if (cause.source !== 'engine') throw error;
        const code = 'database_engine_error';
        throw new PluginError({ code, message: 'The database refused the connection.', failureCause: {
            phase: 'database.connection.open', errorClass: 'Error', errorCode: code, httpStatus: null, nativeErrorCode: cause.code,
        } });
    }
}

/** Admission and Saved Secret acquisition belong to the caller; this handle contains no public address. */
export async function openManualDatabaseConnection(input: Readonly<{
    target: DatabaseManualTargetV1;
    secretValue: Awaited<ReturnType<SecretsService['readSavedSecret']>>;
    access: DatabaseOperationClassV1;
    signal?: AbortSignal;
    databaseEngines?: DatabaseEnginesServiceV1;
    onSelectedEngine?: (engine: DatabaseEngineIdV1) => Promise<void>;
}>): Promise<DatabaseWorkbenchConnection> {
    return openDatabaseConnection({ connectionString: input.secretValue, access: input.access, signal: input.signal,
        databaseEngines: input.databaseEngines, onSelectedEngine: input.onSelectedEngine });
}
