import { createProtocolComposableSchema, defineProtocolObject } from '../../../protocol/src/plugins/actions/protocolComposableSchema.js';
import { definePlugin } from '../definePlugin.js';

export let schemaReads = 0;
const inputSchema = defineProtocolObject({
    name: createProtocolComposableSchema<string, string>(() => {
        schemaReads += 1;
        return { type: 'string' };
    }, (value) => ({ success: true, data: String(value) })),
}, { policy: 'closed' });

export const migrateRecord = () => ({ migrated: true });
export const migrateDatabase = async () => {};
export const incumbentQueryFixture = { id: 'read-index', run: async () => {} };
export const plugin = definePlugin({
    id: 'test.cold-storage',
    version: '1.0.0',
    actions: { read: { title: 'Read', surfaces: ['plugin'], inputSchema, run: () => undefined } },
    daemonDatabases: { index: { migrations: [{ id: 'index-v1', version: 1, up: migrateDatabase }], incumbentQueryFixture } },
    accountCollections: {
        records: {
            id: 'records',
            schemaVersion: 2,
            readableSchemaVersions: [1],
            identityFields: [],
            serverReadable: [],
            indexes: [],
            schema: { type: 'object', additionalProperties: false, properties: {} },
            migrations: [{ id: 'records-v2', fromSchemaVersion: 1, toSchemaVersion: 2, migrate: migrateRecord }],
        },
    },
});

export const { activate, daemonDatabases, collectionMigrations } = plugin;
