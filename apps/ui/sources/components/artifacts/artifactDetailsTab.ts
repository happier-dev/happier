import { t } from '@/text';

/** An Artifact opened beside a conversation, at the version that was pressed; without one, the newest. */
export type ArtifactDetailsResource = Readonly<{ kind: 'artifact'; artifactId: string; bodyVersion?: number }>;

export function readArtifactDetailsResource(value: unknown): ArtifactDetailsResource | null {
    if (!value || typeof value !== 'object' || !('kind' in value) || value.kind !== 'artifact') return null;
    if (!('artifactId' in value) || typeof value.artifactId !== 'string' || !value.artifactId) return null;
    const bodyVersion = 'bodyVersion' in value ? value.bodyVersion : undefined;
    return { kind: 'artifact', artifactId: value.artifactId,
        ...(typeof bodyVersion === 'number' && Number.isSafeInteger(bodyVersion) && bodyVersion > 0 ? { bodyVersion } : {}) };
}

/** One tab per Artifact: choosing another version changes it in place. */
export function createArtifactDetailsTab(target: Omit<ArtifactDetailsResource, 'kind'>, title?: string) {
    return { kind: 'artifact' as const, key: `artifact:${target.artifactId}`, title: title?.trim() || t('artifacts.kind'),
        resource: { kind: 'artifact' as const, ...target } };
}
