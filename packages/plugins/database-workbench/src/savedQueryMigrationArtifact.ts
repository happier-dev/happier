import { SAVED_DATABASE_QUERY_COLLECTION_ID_V1 } from '@happier-dev/database-protocol/v1';
import type { PluginAccountCollectionMigration } from '@happier-dev/plugin-sdk/collections';
import { SavedDatabaseQueryRevisionContentV1Schema } from '@happier-dev/plugin-sdk/database';

export const SAVED_DATABASE_QUERY_MIGRATION_ARTIFACT_ID = 'saved-database-query-migrations';

export function projectSavedDatabaseQueryConnection({ connectionRef }: Pick<ReturnType<typeof SavedDatabaseQueryRevisionContentV1Schema.parse>, 'connectionRef'>) {
    return { connectionOwnerAccountId: connectionRef.ownerAccountId, connectionId: connectionRef.connectionId };
}

const migrations = {
    [SAVED_DATABASE_QUERY_COLLECTION_ID_V1]: [{
        id: 'saved-database-query-v1-to-v2',
        fromSchemaVersion: 1,
        toSchemaVersion: 2,
        migrate(value) {
            return { ...value, ...projectSavedDatabaseQueryConnection(SavedDatabaseQueryRevisionContentV1Schema.parse(value.body)) };
        },
    }, {
        id: 'saved-database-query-v2-to-v3',
        fromSchemaVersion: 2,
        toSchemaVersion: 3,
        migrate(value) { return value; },
    }],
} satisfies Record<string, readonly PluginAccountCollectionMigration[]>;

export function collectionMigrations() {
    return migrations;
}
