export * from '@happier-dev/databases/capabilities';
import { builtinDatabaseCapabilities } from '@happier-dev/databases/capabilities';
import {
    DatabaseBuiltinEngineIdV1Schema,
    DatabaseCapabilityV1Schema,
    DatabaseEngineIdV1Schema,
    DATABASE_OPERATION_NAMES_V1,
    type DatabaseEngineIdV1,
    type DatabaseCapabilityV1,
} from '@happier-dev/plugin-sdk/database';
import type { DatabaseEnginesServiceV1 } from '@happier-dev/plugin-sdk';
import { defineProtocolArray, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';

const closed = { policy: 'closed' } as const;
const identity = defineProtocolString({ minLength: 1 });
export const databaseEngineCapabilitiesInput = defineProtocolObject({ machineId: identity, installationId: identity }, closed);
export const databaseEngineCapabilitiesResult = defineProtocolArray(defineProtocolObject({
    engine: DatabaseEngineIdV1Schema,
    capabilities: defineProtocolArray(DatabaseCapabilityV1Schema),
}, closed));

/** The write affordances and write admission use the same engine declaration. */
export function databaseEngineMayWrite(capabilities: readonly DatabaseCapabilityV1[]): boolean {
    return capabilities.some(capability => capability.operation === 'edits.apply' && capability.available);
}

/** Saved manual records keep engine identity; availability comes from enabled declarations. */
export function databaseEngineCapabilities(engineId: DatabaseEngineIdV1, databaseEngines?: Pick<DatabaseEnginesServiceV1, 'list'>): readonly DatabaseCapabilityV1[] {
    const contributed = databaseEngines?.list().filter(engine => engine.engineId === engineId) ?? [];
    if (contributed.length === 1) return contributed[0]!.capabilities;
    const builtin = DatabaseBuiltinEngineIdV1Schema.safeParse(engineId);
    if (builtin.success && contributed.length === 0) return builtinDatabaseCapabilities(builtin.data);
    return DATABASE_OPERATION_NAMES_V1.map(operation => ({ operation, available: false,
        code: 'plugin_service_unavailable', reason: 'Database engine is not enabled or has an ambiguous declaration.' }));
}

/** Project only capabilities that can differ from the built-in catalogue. Reading declarations never opens an engine. */
export function listContributedDatabaseCapabilities(databaseEngines: DatabaseEnginesServiceV1 | undefined) {
    const declarations = databaseEngines?.list() ?? [];
    const catalogue = { list: () => declarations };
    return [...new Set(declarations.map(({ engineId }) => engineId))].map(engine => ({
        engine, capabilities: [...databaseEngineCapabilities(engine, catalogue)],
    }));
}
