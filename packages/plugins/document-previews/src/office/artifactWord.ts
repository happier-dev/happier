import { randomUUID } from 'node:crypto';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type ActionApprovalRequestCreatedResult } from '@happier-dev/plugin-sdk/actions';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { readArtifactBodyEditionFactsV1, type ArtifactBodyEditionFactsV1 } from '@happier-dev/plugin-sdk/protocol';
import english from '../i18n/en.json' with { type: 'json' };
import type { OfficeChange } from './contracts.js';

function completed<T>(result: T | ActionApprovalRequestCreatedResult): T {
    if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
    return result;
}

function bodyVersion(revision: string) {
    const version = Number(revision);
    if (!Number.isSafeInteger(version) || version < 1 || String(version) !== revision) {
        throw new PluginError({ code: 'artifact_revision_unavailable' });
    }
    return version;
}

/** Written out: the built package's declarations can't name the edition facts on their own. */
type OpenedWordArtifact = {
    artifact: NonNullable<Awaited<ReturnType<typeof readOfficeArtifactRevision>>>;
    bytes: Uint8Array;
    mime: string;
    edition: ArtifactBodyEditionFactsV1 | undefined;
};

export async function readWordArtifact(
    context: PluginInvocationContext, artifactId: string, revision?: string,
): Promise<OpenedWordArtifact> {
    let bytes: Uint8Array | undefined;
    let edition: ArtifactBodyEditionFactsV1 | undefined;
    const { artifact } = completed(await context.services.actions.execute('artifact.get', {
        artifactId, ...(revision === undefined ? {} : { revision: { bodyVersion: bodyVersion(revision) } }),
    }, {
        signal: context.signal,
        artifactBinaryTransfer: { opened(id, data, facts) {
            if (id !== artifactId) return;
            bytes = data;
            edition = facts;
        } },
    }));
    if (!artifact || !bytes || !artifact.body || typeof artifact.body !== 'object' || typeof artifact.body.mime !== 'string') {
        throw new PluginError({ code: 'artifact_content_unavailable' });
    }
    if (revision !== undefined && String(artifact.revision.bodyVersion) !== revision) {
        throw new PluginError({ code: 'artifact_revision_unavailable' });
    }
    return { artifact, bytes, mime: artifact.body.mime, edition };
}

export async function readOfficeArtifactRevision(context: PluginInvocationContext, artifactId: string, revision: string) {
    try {
        const { artifact } = completed(await context.services.actions.execute('artifact.get',
            { artifactId, revision: { bodyVersion: bodyVersion(revision) } }, { signal: context.signal }));
        return artifact && String(artifact.revision.bodyVersion) === revision ? artifact : null;
    } catch (error) {
        if (error instanceof PluginError && error.code === 'artifact_revision_unavailable') return null;
        throw error;
    }
}

export async function hasWordArtifactRevision(context: PluginInvocationContext, artifactId: string, revision: string) {
    return await readOfficeArtifactRevision(context, artifactId, revision) !== null;
}

/** Everybody who opens the file reads its header, public links included: it names the two editions, never their words. */
function artifactReviewMarker({ changeId, source, before, after }: OfficeChange): OfficeChange {
    return { changeId, source, before, after: { sha256: after.sha256 }, changes: [], consequences: [], notices: [] };
}

export async function updateWordArtifact(
    context: PluginInvocationContext, { artifact, mime }: Awaited<ReturnType<typeof readWordArtifact>>, bytes: Uint8Array,
    change: OfficeChange, edition?: ArtifactBodyEditionFactsV1,
) {
    const uploadHandle = randomUUID();
    let pending = true;
    const saved = completed(await context.services.actions.execute('artifact.update', {
        artifactId: artifact.artifactId, uploadHandle, expectedRevision: artifact.revision,
        header: { ...artifact.header, officeWordReview: artifactReviewMarker(change) },
    }, {
        signal: context.signal,
        artifactBinaryTransfer: { consume(input) {
            if (!pending || context.signal.aborted || input.artifactId !== artifact.artifactId || input.uploadHandle !== uploadHandle
                || input.expectedRevision?.bodyVersion !== artifact.revision.bodyVersion
                || input.expectedRevision.headerVersion !== artifact.revision.headerVersion) return undefined;
            pending = false;
            return { bytes, mime, ...readArtifactBodyEditionFactsV1(edition) };
        } },
    }).catch((error: unknown) => {
        // For a failed artifact.update, the host sets this flag when the Home write is still ambiguous.
        if (!isPluginError(error) || error.data.effectAttempted !== true) throw error;
        throw new PluginError({
            ...error.data,
            code: 'action_outcome_unknown',
            message: english['plugins.documentPreviews.officePage.couldNotCheck'],
            retryable: false,
        }, { cause: error });
    }));
    return String(saved.revision.bodyVersion);
}

export async function restoreWordArtifact(
    context: PluginInvocationContext, { artifact }: Awaited<ReturnType<typeof readWordArtifact>>, revision: string,
) {
    const saved = completed(await context.services.actions.execute('artifact.revisions.restore', {
        artifactId: artifact.artifactId, bodyVersion: bodyVersion(revision), expectedRevision: artifact.revision,
    }, { signal: context.signal }));
    return String(saved.revision.bodyVersion);
}
