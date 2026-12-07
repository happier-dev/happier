import type { PluginAccountCollectionMigration } from '@happier-dev/plugin-sdk/collections';
import { z } from 'zod/v4';

export const DESIGN_COLLECTION_MIGRATIONS_ARTIFACT_ID = 'design-collection-migrations';

export const DESIGN_COLLECTION_MIGRATIONS = {
    'preview-sources': [{
        id: 'preserve-artifact-source',
        fromSchemaVersion: 1,
        toSchemaVersion: 2,
        migrate(value: unknown) {
            return z.strictObject({ id: z.string().min(1), workArtifactId: z.string().min(1) }).parse(value);
        },
    }],
} as const satisfies Record<string, readonly PluginAccountCollectionMigration[]>;
