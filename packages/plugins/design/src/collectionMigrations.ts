import type { PluginAccountCollectionMigration } from '@happier-dev/plugin-sdk/collections';
import { z } from 'zod/mini';

export const DESIGN_COLLECTION_MIGRATIONS_ARTIFACT_ID = 'design-collection-migrations';

const previewSourceV1Schema = z.strictObject({
    id: z.string().check(z.minLength(1)),
    workArtifactId: z.string().check(z.minLength(1)),
});

export const DESIGN_COLLECTION_MIGRATIONS = {
    'preview-sources': [{
        id: 'preserve-artifact-source',
        fromSchemaVersion: 1,
        toSchemaVersion: 2,
        migrate(value: unknown) {
            return previewSourceV1Schema.parse(value);
        },
    }, {
        id: 'retain-home-preview-sources',
        fromSchemaVersion: 2,
        toSchemaVersion: 3,
        migrate: (value) => value,
    }],
} as const satisfies Record<string, readonly PluginAccountCollectionMigration[]>;
