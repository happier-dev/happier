import { ArtifactBlobReferenceV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { isJsonObject, normalizeStrictJsonValue, type JsonObject } from '@happier-dev/protocol/json/strictJsonValue';

import {
    createArtifactOpenableContentBinding,
    type PluginSurfaceOpenableContentBinding,
} from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { readArtifactActionFailure } from './artifactActionsClient';

type ArtifactBindingInput = Parameters<typeof createArtifactOpenableContentBinding>[0];

export function readArtifactWordReviewMarker(marker: unknown, mounted: Pick<ArtifactBindingInput, 'artifactId' | 'bodyVersion' | 'reference'>) {
    if (marker === undefined) return null;
    let change;
    try {
        change = normalizeStrictJsonValue(marker);
    } catch {
        return null;
    }
    if (!isJsonObject(change) || !isJsonObject(change.source) || !isJsonObject(change.before) || !isJsonObject(change.after)
        || change.source.kind !== 'artifact' || change.source.artifactId !== mounted.artifactId
        || change.after.sha256 !== mounted.reference.sha256 || typeof change.before.sha256 !== 'string'
        || typeof change.before.revision !== 'string') return null;
    const expectedVersion = Number(change.source.revision);
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || String(expectedVersion) !== change.source.revision
        || expectedVersion + 1 !== mounted.bodyVersion) return null;
    const beforeVersion = Number(change.before.revision);
    if (!Number.isSafeInteger(beforeVersion) || beforeVersion < 1 || beforeVersion >= mounted.bodyVersion
        || String(beforeVersion) !== change.before.revision) return null;
    return { change, beforeVersion, beforeSha256: change.before.sha256 };
}

function beforeFailure(code: string | undefined) {
    return code === 'artifact_revision_unavailable' || code === 'not_found' ? 'earlier_version_gone'
        : code ?? 'office_review_unavailable';
}

/** The two refs live under one mount. The earlier ref can only read the admitted body revision. */
export async function resolveArtifactWordReviewBinding(
    input: Pick<ArtifactBindingInput, 'artifactId' | 'name'> & Readonly<{
        scope: ServerAccountScope;
        signal: AbortSignal;
        marker: NonNullable<ReturnType<typeof readArtifactWordReviewMarker>>;
        writable: boolean;
    }>,
    current: PluginSurfaceOpenableContentBinding,
): Promise<{ binding: PluginSurfaceOpenableContentBinding; launch: JsonObject }> {
    const { artifactId, scope, signal, marker, writable } = input;
    const launch = { change: marker.change, writable };
    const failed = (code?: string) => ({ binding: current, launch: { ...launch, beforeFailure: beforeFailure(code) } });
    try {
        const { readArtifactViewThroughAction } = await import('@/sync/ops/actions/defaultActionExecutor');
        const exact = await readArtifactViewThroughAction(artifactId, scope, signal, { bodyVersion: marker.beforeVersion });
        if (!exact) return failed('not_found');
        const reference = ArtifactBlobReferenceV1Schema.safeParse(exact.artifact.body);
        if (!reference.success || exact.artifact.id !== artifactId || exact.artifact.bodyVersion !== marker.beforeVersion
            || reference.data.sha256 !== marker.beforeSha256) return failed('version_mismatch');
        const { readArtifactBinaryForAccount } = await import('@/sync/ops/actions/actionAccountContext');
        const before = createArtifactOpenableContentBinding({
            artifactId, bodyVersion: marker.beforeVersion, name: input.name, reference: reference.data,
            initialBytes: exact.binaryBytes,
            readBytes: (id, blob, requestSignal) => readArtifactBinaryForAccount(scope, id, blob, requestSignal),
            signal,
        });
        const stat = await before.stat();
        if (stat.status !== 'ready') return failed('errorCode' in stat ? stat.errorCode : stat.status);
        const binding: PluginSurfaceOpenableContentBinding = {
            ...current,
            resolveEdition: ref => {
                if (ref.kind === before.ref.kind && ref.handle === before.ref.handle) return before;
                if (current.resolveEdition) return current.resolveEdition(ref);
                return ref.kind === current.ref.kind && ref.handle === current.ref.handle ? current : undefined;
            },
        };
        return { binding, launch: { ...launch, beforeRef: before.ref } };
    } catch (error) {
        return failed(readArtifactActionFailure(error).code);
    }
}
