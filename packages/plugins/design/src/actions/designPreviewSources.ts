import { CloudDesignPreviewDestinationV1ProtocolSchema } from '@happier-dev/plugin-sdk/resources';
import { defineAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';

import { DESIGN_COLLECTION_MIGRATIONS, DESIGN_COLLECTION_MIGRATIONS_ARTIFACT_ID } from '../collectionMigrations.js';

const id = defineProtocolString({ minLength: 1 });
const repoSource = defineProtocolObject({ kind: defineProtocolLiteral('repo'), workspaceId: id, machineId: id, path: id }, { policy: 'closed' });
export const designPreviewSources = defineAccountCollection({
    id: 'preview-sources', schemaVersion: 3, readableSchemaVersions: [1, 2], rowIdField: 'id', identityFields: ['id'], serverReadable: ['id'], indexes: [],
    schema: defineProtocolObject({ id, workArtifactId: id.optional(), repo: repoSource.optional(),
        cloudDestination: CloudDesignPreviewDestinationV1ProtocolSchema.optional() }, { policy: 'closed' }),
    migrations: DESIGN_COLLECTION_MIGRATIONS['preview-sources'],
    migrationArtifact: { artifactId: DESIGN_COLLECTION_MIGRATIONS_ARTIFACT_ID, exportName: 'collectionMigrations' },
});

export async function readHomeDesignPreviewWorkArtifactId(
    storage: Pick<PluginAccountStorageScope, 'collection'>,
    previewArtifactId: string,
    signal?: AbortSignal,
): Promise<string | undefined> {
    const association = await storage.collection(designPreviewSources).get(previewArtifactId, { signal });
    if (!association || association.value.cloudDestination || association.value.repo) return undefined;
    return association.value.workArtifactId;
}
