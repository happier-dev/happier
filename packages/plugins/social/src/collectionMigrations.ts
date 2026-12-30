import type { PluginAccountCollectionMigration } from '@happier-dev/plugin-sdk/collections';

export const SOCIAL_POSTS_MIGRATIONS_ARTIFACT_ID = 'social-posts-migrations';

export const SOCIAL_COLLECTION_MIGRATIONS = {
    drafts: [{
        id: 'drafts-v1-to-v2',
        fromSchemaVersion: 1,
        toSchemaVersion: 2,
        migrate: (value) => value,
    }],
    'scheduled-posts': [{
        id: 'scheduled-posts-v1-to-v2',
        fromSchemaVersion: 1,
        toSchemaVersion: 2,
        migrate: (value) => value,
    }, {
        id: 'scheduled-posts-v2-to-v3',
        fromSchemaVersion: 2,
        toSchemaVersion: 3,
        migrate: (value) => value,
    }],
} satisfies Readonly<Record<string, readonly PluginAccountCollectionMigration[]>>;
