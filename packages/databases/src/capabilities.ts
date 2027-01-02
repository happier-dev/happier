import { DatabaseBuiltinEngineIdV1Schema, type DatabaseBuiltinEngineIdV1, type DatabaseCapabilityV1 } from '@happier-dev/plugin-sdk/database';

// Engine roles and statement forms settle on execution.
const builtinExecutionCapabilities: readonly DatabaseCapabilityV1[] = [
    { operation: 'schemas.list', available: true },
    { operation: 'relations.list', available: true },
    { operation: 'relation.structure', available: true },
    { operation: 'rows.read', available: true },
    { operation: 'cell.read', available: true },
    { operation: 'statement.run', available: true },
    { operation: 'statement.explain', available: true },
    { operation: 'edits.apply', available: true },
    { operation: 'stats.read', available: true },
];

export const postgresqlCapabilities: readonly DatabaseCapabilityV1[] = [
    ...builtinExecutionCapabilities,
    { operation: 'activity.cancel', available: true },
    { operation: 'stats.enable', available: true },
];
export const mysqlCapabilities = builtinExecutionCapabilities;
export const sqliteCapabilities = builtinExecutionCapabilities;

const builtinEngines = {
    postgresql: { capabilities: postgresqlCapabilities, readOnlyLogin: 'supported' },
    mysql: { capabilities: mysqlCapabilities, readOnlyLogin: 'supported' },
    sqlite: { capabilities: sqliteCapabilities, readOnlyLogin: 'file' },
} satisfies Record<DatabaseBuiltinEngineIdV1, {
    capabilities: readonly DatabaseCapabilityV1[];
    readOnlyLogin: 'supported' | 'file';
}>;

/** List and describe can consume native support without importing a driver. */
export function builtinDatabaseCapabilities(engine: DatabaseBuiltinEngineIdV1): readonly DatabaseCapabilityV1[] {
    return builtinEngines[engine].capabilities;
}

/** Contributed connections do not implement database role administration. */
export function databaseReadOnlyLoginKind(engine: string): 'supported' | 'file' | 'unsupported' {
    const builtin = DatabaseBuiltinEngineIdV1Schema.safeParse(engine);
    return builtin.success ? builtinEngines[builtin.data].readOnlyLogin : 'unsupported';
}
