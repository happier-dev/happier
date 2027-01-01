import * as privacyKit from 'privacy-kit';
import { DESIGN_WORK_ARTIFACT_KIND_V1, decodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { ArtifactBlobStoredContentV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';

import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { captureReadSnapshot } from '@/storage/captureReadSnapshot';
import { inTx, type Tx } from '@/storage/inTx';
import { discardAfterRefusal } from '@/storage/privateFiles/accountPrivateFileCustody';
import type { PrivateBinaryContentInput } from '@/storage/privateFiles/privateBinaryContent';

import { acquireArtifactPublicationLocksInTx, readArtifactForCallerInTx, resolveArtifactAccessInTx, type ArtifactAccess } from './artifactAccessService';
import { artifactBlobRejectedUploadReuseKey, cleanupRejectedArtifactBlobUploads, completeArtifactBlobCandidateCustodyInTx,
    discardArtifactBlobCandidate, openArtifactBlobBytes, prepareArtifactBlobCandidate, storeArtifactBlobCandidate } from './artifactBlobService';
import { checkArtifactAdditionalStorageBudgetInTx } from './artifactStorageService';

type CoverAddress = Readonly<{
    actorAccountId: string;
    authentication: SessionAccessAuthentication;
    artifactId: string;
    bodyVersion: number;
}>;

export async function writeArtifactDesignCover(input: CoverAddress & Readonly<{
    blobId: string;
    content: PrivateBinaryContentInput;
    admittedAccess: ArtifactAccess;
}>) {
    const { artifactId, bodyVersion, actorAccountId, blobId, content } = input;
    await discardAfterRefusal(() => cleanupRejectedArtifactBlobUploads(actorAccountId));
    const candidate = prepareArtifactBlobCandidate({ accountId: actorAccountId, owner: input.admittedAccess.owner, artifactId, blobId, content });
    let saved = false;
    try {
        const prepared = await storeArtifactBlobCandidate(candidate);
        const result = await inTx(async tx => {
            await acquireArtifactPublicationLocksInTx(tx, artifactId, [actorAccountId], { intent: 'content' });
            const access = await resolveArtifactAccessInTx(tx, input);
            const head = await tx.artifact.findUnique({ where: { id: artifactId },
                select: { kind: true, bodyVersion: true, accountId: true, ownerTeamId: true } });
            const owner = input.admittedAccess.owner;
            const sameOwner = owner.kind === 'account' ? head?.accountId === owner.accountId : head?.ownerTeamId === owner.teamId;
            if (!access || !head || !sameOwner || !hasResourceAccessLevelV1(access.level, 'edit')
                || decodeArtifactKindV1(head.kind).kindHint !== DESIGN_WORK_ARTIFACT_KIND_V1) return { status: 'unavailable' } as const;
            if (access.encryptionMode !== prepared.row.encryptionMode) return { status: 'mode_mismatch' } as const;
            if (head.bodyVersion !== bodyVersion || await tx.artifactBlob.findFirst({
                where: { artifactId, coverBodyVersion: bodyVersion }, select: { id: true },
            })) return { status: 'not_needed' } as const;
            const quota = await checkArtifactAdditionalStorageBudgetInTx(tx, { owner: access.owner, artifactId,
                kind: head.kind, additionalStoredBytes: Number(prepared.row.storedSizeBytes) });
            if (quota) return { status: 'quota_exceeded', quota } as const;
            await completeArtifactBlobCandidateCustodyInTx(tx, prepared);
            await tx.artifactBlob.create({ data: { ...prepared.row, coverBodyVersion: bodyVersion } });
            return { status: 'saved' } as const;
        });
        saved = result.status === 'saved';
        return result;
    } finally {
        if (!saved) await discardAfterRefusal(() => discardArtifactBlobCandidate(candidate.prepared));
    }
}

export async function readArtifactDesignCover(input: CoverAddress) {
    return captureReadSnapshot({
        capture: async tx => {
            const read = await readArtifactForCallerInTx(tx, { ...input, projection: 'headers' });
            if (!read.ok || read.artifact.kindHint !== DESIGN_WORK_ARTIFACT_KIND_V1) return null;
            const { owner, encryptionMode, dataEncryptionKey } = read.artifact;
            const row = await tx.artifactBlob.findFirst({ where: { artifactId: input.artifactId,
                coverBodyVersion: input.bodyVersion, artifact: { bodyVersion: input.bodyVersion }, encryptionMode } });
            return row ? { owner, row, encryptionMode, dataEncryptionKey } : null;
        },
        materialize: async result => {
            if (!result) return null;
            try {
                const bytes = privacyKit.encodeBase64(await openArtifactBlobBytes(result.owner, result.row));
                const content: ArtifactBlobStoredContentV1 = result.encryptionMode === 'plain'
                    ? { t: 'plain', v: bytes } : { t: 'encrypted', c: bytes };
                return { content, dataEncryptionKey: privacyKit.encodeBase64(result.dataEncryptionKey) };
            } catch {
                return null;
            }
        },
    });
}

/** Hand displaced physical files to the existing post-commit private-file cleanup. */
export async function dropArtifactDesignCoversInTx(tx: Tx, accountId: string, artifactId: string): Promise<number> {
    const where = { artifactId, coverBodyVersion: { not: null } };
    const covers = await tx.artifactBlob.findMany({ where, select: { storageKey: true, storedSizeBytes: true } });
    if (covers.length === 0) return 0;
    const reuseKey = artifactBlobRejectedUploadReuseKey(artifactId);
    for (const cover of covers) {
        await tx.uploadedFile.upsert({ where: { accountId_path: { accountId, path: cover.storageKey } },
            create: { accountId, path: cover.storageKey, reuseKey }, update: { reuseKey } });
    }
    await tx.artifactBlob.deleteMany({ where });
    return covers.reduce((sum, cover) => sum + Number(cover.storedSizeBytes), 0);
}
