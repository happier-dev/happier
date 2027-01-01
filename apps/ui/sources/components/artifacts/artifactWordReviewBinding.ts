import { ArtifactBlobReferenceV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { isJsonObject, normalizeStrictJsonValue, type JsonObject } from '@happier-dev/protocol/json/strictJsonValue';

import {
    createArtifactOpenableContentBinding,
    createArtifactOpenableContentRef,
    type ArtifactOpenableContentBinding,
    type ArtifactOpenableContentFollowedEdition,
    type PluginSurfaceOpenableContentBinding,
} from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { encodeBase64 } from '@/encryption/base64';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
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
    return code === 'artifact_revision_unavailable' ? 'earlier_version_gone'
        : code ?? 'office_review_unavailable';
}

/** The earlier ref can only read the admitted body revision. */
async function resolveEarlierWordVersion(
    input: Pick<ArtifactBindingInput, 'artifactId' | 'name'> & Readonly<{
        scope: ServerAccountScope;
        signal: AbortSignal;
        marker: NonNullable<ReturnType<typeof readArtifactWordReviewMarker>>;
    }>,
): Promise<{ review: JsonObject; before?: PluginSurfaceOpenableContentBinding }> {
    const { artifactId, scope, signal, marker } = input;
    const { change } = marker;
    const failed = (code?: string) => ({ review: { change, beforeFailure: beforeFailure(code) } });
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
        return { review: { change, beforeRef: before.ref }, before };
    } catch (error) {
        return failed(readArtifactActionFailure(error).code);
    }
}

/**
 * A kept letter, the change its version carries and the version before that change, under one mount.
 * The page asks `reviewRef` for every version it opens; nothing else names a letter's change to it.
 */
export function createArtifactWordReviewBinding(
    input: Pick<ArtifactBindingInput, 'artifactId' | 'name' | 'bodyVersion' | 'reference'> & Readonly<{
        scope: ServerAccountScope;
        signal: AbortSignal;
        officeWordReview?: unknown;
    }>,
    letter: ArtifactOpenableContentBinding,
): ArtifactOpenableContentBinding {
    const { artifactId, name, scope, signal } = input;
    const ref = createArtifactOpenableContentRef();
    const listeners = new Set<() => void>();
    /** The versions before the change of the newest letter and of the one a page may still show. */
    let earlier: readonly PluginSurfaceOpenableContentBinding[] = [];
    let newest = { bodyVersion: input.bodyVersion, reference: input.reference, officeWordReview: input.officeWordReview };
    let answer: Promise<JsonObject> | undefined;

    async function readReview(): Promise<JsonObject> {
        const marker = readArtifactWordReviewMarker(newest.officeWordReview, { artifactId, ...newest });
        if (!marker) return {};
        const { review, before } = await resolveEarlierWordVersion({ artifactId, name, scope, signal, marker });
        if (before) earlier = [before, ...earlier.slice(0, 1)];
        return review;
    }
    const review = async () => {
        let asked: typeof answer;
        let result: JsonObject;
        do {
            asked = answer ??= readReview();
            result = await asked;
        } while (asked !== answer);
        // An earlier version that couldn't be read is looked for again the next time the page asks.
        if ('beforeFailure' in result) answer = undefined;
        return result;
    };
    const readContents = async () => {
        const bytes = new TextEncoder().encode(JSON.stringify(await review()));
        return { bytes, stat: { status: 'ready', contentClass: 'binary', mimeType: 'application/json', extension: '.json',
            sizeBytes: bytes.byteLength, revision: `review:${hashArtifactBinaryContent(bytes)}` } } as const;
    };
    let contents: ReturnType<typeof readContents> | undefined;
    const reviewContent: PluginSurfaceOpenableContentBinding = {
        ref,
        stat: async () => signal.aborted ? { status: 'cancelled' } : (await (contents = readContents())).stat,
        read: async request => {
            if (signal.aborted) return { status: 'cancelled' };
            const { bytes, stat } = await (contents ??= readContents());
            if (stat.revision !== request.expectedRevision) return { status: 'changed' };
            return { status: 'ready', content: { kind: 'base64', base64: encodeBase64(bytes, 'base64') }, revision: stat.revision };
        },
    };
    const follow = (edition: ArtifactOpenableContentFollowedEdition) => {
        const followed = letter.follow(edition);
        const { bodyVersion } = edition.revision;
        if (bodyVersion < newest.bodyVersion || (bodyVersion === newest.bodyVersion
            && JSON.stringify(edition.officeWordReview) === JSON.stringify(newest.officeWordReview))) return followed;
        newest = { bodyVersion, reference: edition.reference, officeWordReview: edition.officeWordReview };
        answer = undefined;
        // A page that met this version through its own save opened it before its review was known here.
        for (const listener of listeners) listener();
        return listeners.size > 0;
    };
    return {
        ...letter,
        reviewRef: ref,
        follow,
        watch: listener => {
            const stop = letter.watch?.(listener);
            listeners.add(listener);
            return () => { stop?.(); listeners.delete(listener); };
        },
        resolveEdition: requested => [letter, reviewContent, ...earlier].find(edition =>
            edition.ref.kind === requested.kind && edition.ref.handle === requested.handle),
    };
}
