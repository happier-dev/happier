import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import * as privacyKit from 'privacy-kit';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { readSessionDataKeyBundle } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import type { CloudDesignPreviewPublicationCreateV1, CloudDesignPreviewPublicationUpdateV1,
    CloudDesignPreviewPublicationV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';

import { acquireArtifactPublicationLocksInTx } from '@/app/artifacts/artifactAccessService';
import { captureArtifactOrphanBlobsInTx, cleanupArtifactOrphanBlobsAfterCommit, cleanupRejectedArtifactBlobUploads,
    discardArtifactBlobCandidate, prepareArtifactBlobCandidate, readArtifactBlob, storeArtifactBlobCandidate,
    type PreparedArtifactBlobWrite } from '@/app/artifacts/artifactBlobService';
import { artifactVisibleWhere } from '@/app/artifacts/artifactClassification';
import { deriveArtifactUpdateOperationKey } from '@/app/artifacts/artifactMutationHttpResponse';
import { ArtifactCreateIdConflictError, createArtifactTx, deleteArtifact, updateArtifactTx } from '@/app/artifacts/artifactWriteService';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { isPrismaErrorCode } from '@/storage/prisma';
import { discardAfterRefusal } from '@/storage/privateFiles/accountPrivateFileCustody';
import { projectManagedStoredContentPublicShare, updateAdmittedArtifactPublicShareInTx, writeNewCloudDesignPublicShareInTx } from './storedContentPublicShare';
import { resolveStoredContentPublicShareSubjectOrigin } from './storedContentPublicShareOrigin';

const storedDesignPreviewKind = deriveArtifactStoredKindV1({ kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1 });

type PublicationAddress = Readonly<{ artifactId: string; userId: string }>;
type PublicationContext = PublicationAddress & Readonly<{
    authentication: SessionAccessAuthentication;
    configEnv: NodeJS.ProcessEnv;
}>;

function cloudDesignShareWhere(userId: string, shareId?: string) {
    return {
        ...(shareId === undefined ? {} : { id: shareId }),
        sessionId: null,
        createdByUserId: userId,
        cloudDesignSourceHasContentKey: { not: null },
        keyDerivation: 'fragment_v1',
        encryptedDataKey: { not: null },
    } satisfies Prisma.PublicSessionShareWhereInput;
}

function cloudDesignPublicationSelection(input: { userId: string; artifactId: Prisma.PublicSessionShareWhereInput['artifactId']; shareId?: string },
    includeHeader = false, includeBody = false, includeCurrentBlob = false) {
    return { where: {
        ...cloudDesignShareWhere(input.userId, input.shareId),
        artifactId: input.artifactId,
        artifact: { ...artifactVisibleWhere, accountId: input.userId, kind: storedDesignPreviewKind },
    }, include: {
        artifact: { select: { headerVersion: true, bodyVersion: true, dataEncryptionKey: true,
            header: includeHeader, body: includeBody, currentBlobId: includeCurrentBlob } },
        reviewDiscussion: { select: { dataEncryptionKey: true } },
    } } satisfies Prisma.PublicSessionShareFindManyArgs;
}

/** All Directory operations address an independently admitted publication of this exact Account. */
export async function readCloudDesignPublicationInTx(tx: Tx, input: PublicationAddress & { shareId?: string },
    includeHeader = false, includeBody = false, includeCurrentBlob = false) {
    return await tx.publicSessionShare.findFirst(cloudDesignPublicationSelection(input, includeHeader, includeBody, includeCurrentBlob));
}

type PublicationArtifact = Readonly<{ headerVersion: number; bodyVersion: number; dataEncryptionKey: Uint8Array }>;
type PublicationShare = Parameters<typeof projectManagedStoredContentPublicShare>[0] & Readonly<{ sealedDiscussionKey: Uint8Array | null }>;
type ShareRefusal = Extract<Awaited<ReturnType<typeof writeNewCloudDesignPublicShareInTx>>, { type: 'error' }>;
type PublicationShareFailure = Readonly<{
    ok: false;
    error: ShareRefusal['error'];
    missingPrerequisites?: Extract<ShareRefusal, { missingPrerequisites: unknown }>['missingPrerequisites'];
}>;

const fail = <T extends string>(error: T) => ({ ok: false as const, error });
const unavailable = () => fail('public_share_unavailable');

function projectPublication(artifact: PublicationArtifact, share: PublicationShare,
    discussionDataEncryptionKey: Uint8Array | null | undefined, configEnv: NodeJS.ProcessEnv) {
    const viewerOrigin = resolveStoredContentPublicShareSubjectOrigin(share, configEnv);
    if (!viewerOrigin) return fail('public_share_isolation_unavailable');
    const value: CloudDesignPreviewPublicationV1 = {
        publicShare: { ...projectManagedStoredContentPublicShare(share), keyDerivation: 'fragment_v1' },
        viewerOrigin,
        headerVersion: artifact.headerVersion,
        bodyVersion: artifact.bodyVersion,
        dataEncryptionKey: privacyKit.encodeBase64(artifact.dataEncryptionKey),
        sealedDiscussionKey: share.sealedDiscussionKey ? privacyKit.encodeBase64(share.sealedDiscussionKey) : null,
        discussionDataEncryptionKey: discussionDataEncryptionKey ? privacyKit.encodeBase64(discussionDataEncryptionKey) : null,
    };
    return { ok: true as const, value };
}

/** A refusal after an Artifact mutation rolls back that mutation and the public Discussion together. */
class PublicationRefused extends Error {
    constructor(readonly result: PublicationShareFailure) {
        super(result.error);
    }
}

function readCiphertext(value: string) {
    const bytes = privacyKit.decodeBase64(value);
    return readSessionDataKeyBundle(bytes).status === 'ready' ? bytes : null;
}

type BlobInput = CloudDesignPreviewPublicationCreateV1['blob'] | null;

async function preparePublicationBlob(input: PublicationAddress, blob: BlobInput) {
    if (!blob) return undefined;
    await cleanupRejectedArtifactBlobUploads(input.userId);
    return await storeArtifactBlobCandidate(prepareArtifactBlobCandidate({
        accountId: input.userId, artifactId: input.artifactId, blobId: blob.blobId, content: blob.content,
    }));
}

function projectPublicationHeader(artifact: PublicationArtifact & Readonly<{ header: Uint8Array }>, share: PublicationShare,
    discussionDataEncryptionKey: Uint8Array | null | undefined, configEnv: NodeJS.ProcessEnv) {
    const result = projectPublication(artifact, share, discussionDataEncryptionKey, configEnv);
    return result.ok ? { ...result, value: { ...result.value, header: privacyKit.encodeBase64(artifact.header) } } : result;
}

export async function getCloudDesignPublications(input: PublicationAddress & Readonly<{
    configEnv: NodeJS.ProcessEnv; additionalArtifactIds: readonly string[];
}>) {
    const rows = await inReadSnapshot(tx => tx.publicSessionShare.findMany({
        ...cloudDesignPublicationSelection({
            userId: input.userId, artifactId: { in: [input.artifactId, ...input.additionalArtifactIds] },
        }, true),
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));
    const publications: CloudDesignPreviewPublicationV1[] = [];
    for (const row of rows) {
        if (!row.artifact) continue;
        const projected = projectPublicationHeader(row.artifact, row, row.reviewDiscussion?.dataEncryptionKey, input.configEnv);
        if (!projected.ok) return projected;
        publications.push(projected.value);
    }
    return publications.length ? { ok: true as const, value: { publications } } : unavailable();
}

export async function getCloudDesignPublication(input: PublicationAddress & Readonly<{
    configEnv: NodeJS.ProcessEnv; includeBody?: boolean; previewBodyVersion?: number;
}>) {
    const { previewBodyVersion } = input;
    const preview = previewBodyVersion !== undefined;
    const includeBody = preview || input.includeBody === true;
    const captured = await inReadSnapshot(async tx => {
        const publication = await readCloudDesignPublicationInTx(tx, input, true, includeBody, preview);
        if (!publication?.artifact) return unavailable();
        if (preview && publication.artifact.bodyVersion !== previewBodyVersion) return fail('version-mismatch');
        const result = projectPublicationHeader(publication.artifact, publication, publication.reviewDiscussion?.dataEncryptionKey, input.configEnv);
        if (!result.ok) return result;
        return { ...result, blobId: preview ? publication.artifact.currentBlobId : null,
            value: { ...result.value,
                ...(includeBody ? { body: privacyKit.encodeBase64(publication.artifact.body) } : {}) },
        };
    });
    if (!captured.ok) return captured;
    const { blobId, value } = captured;
    if (!blobId) return { ok: true as const, value };
    const blob = await readArtifactBlob({ actorAccountId: input.userId, artifactId: input.artifactId,
        blobId, bodyVersion: value.bodyVersion });
    if (!blob.ok) return blob.error === 'artifact_not_found' ? unavailable() : fail(blob.error);
    if (blob.value.content.t !== 'encrypted') return fail('artifact_content_unavailable');
    return { ok: true as const, value: { ...value, blob: { blobId: blob.value.blobId, content: blob.value.content } } };
}

export async function publishCloudDesignPreview(input: PublicationContext, request: CloudDesignPreviewPublicationCreateV1) {
    const header = readCiphertext(request.header);
    const body = readCiphertext(request.body);
    if (!header || !body) return fail('invalid-params');
    const tokenHash = createHash('sha256').update(request.lookupId).digest();
    const readReplay = async (tx: Tx) => {
        const publication = await readCloudDesignPublicationInTx(tx, input);
        if (!publication?.artifact) return null;
        return tokenHash.equals(publication.tokenHash) && publication.cloudDesignSourceHasContentKey === !request.hideGuestEmail
            ? projectPublication(publication.artifact, publication, publication.reviewDiscussion?.dataEncryptionKey, input.configEnv)
            : fail('conflict');
    };
    const blob = request.blob;
    const preparedBlob = await preparePublicationBlob(input, blob);
    let admittedBlob = false;
    try {
        const result = await inTx(async tx => {
            const replay = await readReplay(tx);
            if (replay) return { admittedBlob: false, value: replay };
            const created = await createArtifactTx(tx, {
                actorUserId: input.userId, artifactId: input.artifactId, kind: storedDesignPreviewKind, header, body,
                dataEncryptionKey: privacyKit.decodeBase64(request.dataEncryptionKey),
                expectedOwnerContentPublicKeyFingerprint: request.expectedOwnerContentPublicKeyFingerprint,
                blob, preparedBlob, authentication: input.authentication,
            });
            if (!created.ok) return { admittedBlob: false, value: created };
            if (!created.didWrite) return { admittedBlob: false, value: await readReplay(tx) ?? fail('conflict') };
            const share = await writeNewCloudDesignPublicShareInTx(tx, {
                ...request, ...input, cloudDesignSourceHasContentKey: !request.hideGuestEmail,
            });
            if (share.type !== 'ok') {
                throw new PublicationRefused({ ...fail(share.error),
                    ...('missingPrerequisites' in share ? { missingPrerequisites: share.missingPrerequisites } : {}) });
            }
            const value = projectPublication(created.artifact, share.publicShare,
                'discussionDataEncryptionKey' in share ? share.discussionDataEncryptionKey : undefined, input.configEnv);
            if (!value.ok) throw new PublicationRefused(value);
            return { admittedBlob: true, value };
        }, { transactionClass: 'artifact-create' });
        admittedBlob = result.admittedBlob;
        return result.value;
    } catch (error) {
        if (error instanceof PublicationRefused) return error.result;
        if (error instanceof ArtifactCreateIdConflictError || isPrismaErrorCode(error, 'P2002')) {
            return await inReadSnapshot(readReplay) ?? fail('conflict');
        }
        throw error;
    } finally {
        if (!admittedBlob) await discardAfterRefusal(() => discardArtifactBlobCandidate(preparedBlob));
    }
}

export async function updateCloudDesignPublication(input: PublicationContext & { shareId: string }, request: CloudDesignPreviewPublicationUpdateV1) {
    const header = request.header && readCiphertext(request.header.content);
    const body = request.body && readCiphertext(request.body.content);
    if (header === null || body === null) return fail('invalid-params');
    const preparedBlob = await preparePublicationBlob(input, request.blob);
    let admittedBlob = false;
    try {
        const result = await inTx(async tx => {
            await acquireArtifactPublicationLocksInTx(tx, input.artifactId, [input.userId]);
            const share = await readCloudDesignPublicationInTx(tx, input);
            if (!share?.artifact) return { value: unavailable(), obsolete: [], admittedBlob: false };
            let artifact = share.artifact;
            let didWrite = false;
            if (header || body) {
                const updated = await updateArtifactTx(tx, {
                    actorUserId: input.userId, artifactId: input.artifactId,
                    updateOperationKey: deriveArtifactUpdateOperationKey(request),
                    ...(header ? { kind: storedDesignPreviewKind } : {}),
                    header: header && request.header ? { bytes: header, expectedVersion: request.header.expectedVersion } : undefined,
                    body: body && request.body ? { bytes: body, expectedVersion: request.body.expectedVersion } : undefined,
                    blob: request.blob, preparedBlob, authentication: input.authentication,
                });
                if (!updated.ok) return { value: updated, obsolete: [], admittedBlob: false };
                if (!updated.didWrite) return { value: projectPublication(artifact, share, share.reviewDiscussion?.dataEncryptionKey, input.configEnv),
                    obsolete: [], admittedBlob: false };
                didWrite = true;
                artifact = { ...artifact, headerVersion: updated.header?.version ?? artifact.headerVersion,
                    bodyVersion: updated.body?.version ?? artifact.bodyVersion };
            }
            const updatedShare = await updateAdmittedArtifactPublicShareInTx(tx, share, { ...request, ...input, artifactChanged: didWrite });
            if (updatedShare.type === 'review-key-required') throw new PublicationRefused(fail('public_share_review_key_required'));
            if (updatedShare.type === 'invalid-review-key') throw new PublicationRefused(fail('public_share_invalid_review_key'));
            const value = projectPublication(artifact, updatedShare.share,
                updatedShare.discussionDataEncryptionKey ?? share.reviewDiscussion?.dataEncryptionKey, input.configEnv);
            if (!value.ok) throw new PublicationRefused(value);
            return { value, admittedBlob: didWrite, obsolete: didWrite && request.blob !== undefined
                ? await captureArtifactOrphanBlobsInTx(tx, input.artifactId) : [] };
        }, { transactionClass: 'artifact-update' });
        admittedBlob = result.admittedBlob;
        await cleanupArtifactOrphanBlobsAfterCommit(input.artifactId, result.obsolete);
        return result.value;
    } catch (error) {
        if (error instanceof PublicationRefused) return error.result;
        throw error;
    } finally {
        if (!admittedBlob) await discardAfterRefusal(() => discardArtifactBlobCandidate(preparedBlob));
    }
}

export async function revokeCloudDesignPublication(input: PublicationAddress & { shareId: string }) {
    return await deleteArtifact({ actorUserId: input.userId, artifactId: input.artifactId,
        artifactWhereGuard: { kind: storedDesignPreviewKind, publicShare: cloudDesignShareWhere(input.userId, input.shareId) } });
}
