import { PluginUiFilePositionV1Schema } from '@happier-dev/protocol/plugins/contributions/ui/resourceLinks';

import { t } from '@/text';

export type ArtifactFilePosition = ReturnType<typeof PluginUiFilePositionV1Schema.parse>;

/** An Artifact opened beside a conversation, at the version that was pressed; without one, the newest. `filePosition` is a place in that version. */
export type ArtifactDetailsResource = Readonly<{ kind: 'artifact'; artifactId: string; bodyVersion?: number; filePosition?: ArtifactFilePosition }>;

export function readArtifactDetailsResource(value: unknown): ArtifactDetailsResource | null {
    if (!value || typeof value !== 'object' || !('kind' in value) || value.kind !== 'artifact') return null;
    if (!('artifactId' in value) || typeof value.artifactId !== 'string' || !value.artifactId) return null;
    const bodyVersion = 'bodyVersion' in value ? value.bodyVersion : undefined;
    const filePosition = 'filePosition' in value ? value.filePosition : undefined;
    return { kind: 'artifact', artifactId: value.artifactId,
        ...(typeof bodyVersion === 'number' && Number.isSafeInteger(bodyVersion) && bodyVersion > 0 ? { bodyVersion } : {}),
        ...(isFilePosition(filePosition) ? { filePosition } : {}) };
}

function isFilePosition(value: unknown): value is ArtifactFilePosition {
    return PluginUiFilePositionV1Schema.safeParse(value).success;
}

/** One tab per Artifact: choosing another version changes it in place. */
export function createArtifactDetailsTab(target: Omit<ArtifactDetailsResource, 'kind'>, title?: string) {
    return { kind: 'artifact' as const, key: `artifact:${target.artifactId}`, title: title?.trim() || t('artifacts.kind'),
        resource: { kind: 'artifact' as const, ...target } };
}
