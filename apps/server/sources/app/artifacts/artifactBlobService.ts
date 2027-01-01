import { createHash, randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { ArtifactBlobReferenceV1Schema, type ArtifactBlobStoredContentV1, type ArtifactBlobWriteV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { db } from '@/storage/db';
import type { PrivateFileWrite } from '@/storage/privateFiles/privateFiles';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { captureReadSnapshot } from '@/storage/captureReadSnapshot';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { deletePrivateFile } from '@/storage/blob/files';
import { normalizePrivateFileKey } from '@/storage/privateFiles/privateFileKeys';
import { preparePrivateBinaryContent, openPrivateBinaryContent, type PrivateBinaryContentInput } from '@/storage/privateFiles/privateBinaryContent';
import { projectPlainArtifactSharingResourceV1, readArtifactForCallerInTx } from './artifactAccessService';
import { artifactStoragePath } from './artifactStoredContent';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { selectArtifactOrphanBlobs } from './artifactOrphanBlobs';
import { DESIGN_WORK_ARTIFACT_KIND_V1, decodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { isArtifactDesignBuildBlobInTx, readArtifactDesignBuildBlobIdsInTx } from './artifactDesignBuildReferences';
import { artifactBlobRejectedUploadPrefix, artifactBlobWritingUploadPrefix,
    writeAccountPrivateFileCandidate, settleAccountPrivateFileUploadInTx,
    isAccountPrivateFileUploadActiveInTx, deleteAccountPrivateFileUploads, discardAccountPrivateFileCandidate } from '@/storage/privateFiles/accountPrivateFileCustody';
import { log } from '@/utils/logging/log';

export { artifactBlobConversionUploadPrefix, artifactBlobWritingUploadPrefix } from '@/storage/privateFiles/accountPrivateFileCustody';

export type ArtifactBlobRow = Readonly<{ id: string; artifactId: string; storageKey: string; encryptionMode: string; storedSizeBytes: bigint; coverBodyVersion?: number | null }>;
export type PreparedArtifactBlobWrite = Readonly<{
    accountId: string; row: ArtifactBlobRow; sizeBytes: number; contentSha256: string; candidate: boolean;
}>;
export type ArtifactBlobWriteInput = Omit<ArtifactBlobWriteV1, 'content'> & Readonly<{ content?: PrivateBinaryContentInput }>;
export const artifactBlobRejectedUploadReuseKey = (artifactId: string) => `${artifactBlobRejectedUploadPrefix}${artifactId}`;

export const artifactBlobCandidateStorageKey = (artifactId: string, blobId: string, uploadId: string) =>
    normalizePrivateFileKey(`artifacts/${artifactId}/${blobId}/${uploadId}`);
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export async function openArtifactBlobBytes(owner: ArtifactOwnerV1 | string, row: ArtifactBlobRow): Promise<Uint8Array> {
    const principal = typeof owner === 'string' ? { accountId: owner } : { owner };
    return openPrivateBinaryContent(artifactStoragePath(principal, row.artifactId, 'blob', row.id), row);
}

type ArtifactBlobCandidate = Readonly<{ prepared: PreparedArtifactBlobWrite; stored: PrivateFileWrite }>;

/** Encode once so quota admission can use the stored size before private IO. */
export function prepareArtifactBlobCandidate(input: Readonly<{
    accountId: string; owner?: ArtifactOwnerV1; artifactId: string; blobId: string; content: PrivateBinaryContentInput;
}>): ArtifactBlobCandidate {
    const storageKey = artifactBlobCandidateStorageKey(input.artifactId, input.blobId, randomUUID());
    const principal = input.owner ? { owner: input.owner } : { accountId: input.accountId };
    const { stored, sizeBytes, contentSha256 } = preparePrivateBinaryContent(
        artifactStoragePath(principal, input.artifactId, 'blob', input.blobId), input.content);
    const prepared: PreparedArtifactBlobWrite = { accountId: input.accountId,
        row: { id: input.blobId, artifactId: input.artifactId, storageKey,
        encryptionMode: input.content.t === 'plain' ? 'plain' : 'e2ee', storedSizeBytes: BigInt(stored.byteLength) },
        sizeBytes, contentSha256, candidate: true };
    return { prepared, stored };
}

/** Unique candidate paths prevent rejected/replayed uploads from overwriting retained bytes. */
export async function storeArtifactBlobCandidate({ prepared, stored }: ArtifactBlobCandidate): Promise<PreparedArtifactBlobWrite> {
    const { accountId, row } = prepared;
    // Capture every candidate before IO, not just conversion stages. The Account
    // fence orders admission against erasure even when another API replica owns it.
    await writeAccountPrivateFileCandidate({ accountId, path: row.storageKey, bytes: stored,
        writingReuseKey: `${artifactBlobWritingUploadPrefix}${row.artifactId}`,
        rejectedReuseKey: artifactBlobRejectedUploadReuseKey(row.artifactId) });
    return prepared;
}

export async function prepareArtifactBlobWrite(input: Readonly<{
    accountId: string; owner?: ArtifactOwnerV1; artifactId: string; blob: ArtifactBlobWriteInput;
}>): Promise<PreparedArtifactBlobWrite | null> {
    if (input.blob.content) {
        return storeArtifactBlobCandidate(prepareArtifactBlobCandidate({ ...input, blobId: input.blob.blobId, content: input.blob.content }));
    }
    const row = await db.artifactBlob.findFirst({ where: { id: input.blob.blobId, artifactId: input.artifactId, coverBodyVersion: null } });
    if (!row) return null;
    const bytes = await openArtifactBlobBytes(input.owner ?? input.accountId, row);
    return { accountId: input.accountId, row, sizeBytes: bytes.byteLength, contentSha256: sha256(bytes), candidate: false };
}

/** Settle pending custody atomically with admission, or transfer it to a live conversion stage. */
export async function completeArtifactBlobCandidateCustodyInTx(tx: Tx, prepared: PreparedArtifactBlobWrite, reuseKey?: string): Promise<void> {
    if (!prepared.candidate) return;
    const settled = await settleAccountPrivateFileUploadInTx(tx, { accountId: prepared.accountId,
        file: { path: prepared.row.storageKey }, writingReuseKey: `${artifactBlobWritingUploadPrefix}${prepared.row.artifactId}`,
        ...(reuseKey === undefined ? {} : { reuseKey }) });
    if (settled === 'account_unavailable') throw new Error('Artifact upload Account is unavailable');
    if (settled !== 'settled') throw new Error('Artifact upload custody is unavailable');
}

export async function admitArtifactBlobWriteInTx(tx: Tx, input: Readonly<{
    artifactId: string; mode: 'plain' | 'e2ee'; body: Uint8Array; blob?: ArtifactBlobWriteInput;
    prepared?: PreparedArtifactBlobWrite; currentBlobId?: string | null;
}>): Promise<boolean> {
    const decoded = input.mode === 'plain' ? decodePlainArtifactStoredContent(privacyKit.encodeBase64(input.body)) : null;
    const value = decoded && typeof decoded === 'object' && 'body' in decoded ? decoded.body : null;
    const reference = ArtifactBlobReferenceV1Schema.safeParse(value);
    if (!input.blob) return !reference.success;
    const prepared = input.prepared;
    if (!prepared || prepared.row.id !== input.blob.blobId || prepared.row.encryptionMode !== input.mode) return false;
    if (input.mode === 'plain' && (!reference.success || reference.data.blobId !== input.blob.blobId
        || reference.data.sizeBytes !== prepared.sizeBytes || reference.data.sha256 !== prepared.contentSha256)) return false;
    const existing = await tx.artifactBlob.findUnique({
        where: { id: input.blob.blobId },
        select: { id: true, artifactId: true, storageKey: true, encryptionMode: true },
    });
    if (prepared.candidate) {
        return existing === null && await isAccountPrivateFileUploadActiveInTx(tx, prepared.accountId)
            && Boolean(await tx.uploadedFile.findFirst({
                where: { accountId: prepared.accountId, path: prepared.row.storageKey,
                    reuseKey: `${artifactBlobWritingUploadPrefix}${prepared.row.artifactId}` },
                select: { id: true },
            }));
    }
    if (!existing || existing.artifactId !== input.artifactId || existing.storageKey !== prepared.row.storageKey || existing.encryptionMode !== input.mode) return false;
    return input.currentBlobId === existing.id || Boolean(await tx.artifactRevision.findFirst({ where: { artifactId: input.artifactId, blobId: existing.id }, select: { bodyVersion: true } }));
}

type ArtifactBlobReadContext = Readonly<{ actorAccountId: string; artifactId: string; authentication?: SessionAccessAuthentication }>;
type ArtifactBlobReadAddress = ArtifactBlobReadContext & (
    | Readonly<{ blobId: string; bodyVersion?: number; plainKind?: never }>
    | Readonly<{ blobId?: never; bodyVersion: number; plainKind: string }>
);

async function readAdmittedArtifactBlob(input: ArtifactBlobReadAddress) {
    return captureReadSnapshot({ capture: async tx => {
        let artifact: Readonly<{ id: string; encryptionMode: 'plain' | 'e2ee'; owner: ArtifactOwnerV1; kindHint?: string | null }>;
        if (input.plainKind !== undefined) {
            const read = await readArtifactForCallerInTx(tx, input);
            if (!read.ok) return read;
            // A revision-only address is for typed Plain content. An opaque Artifact
            // keeps its caller-provided blob address and client-opened envelope.
            if (read.artifact.id !== input.artifactId
                || projectPlainArtifactSharingResourceV1(read.artifact)?.header.kind !== input.plainKind) {
                return { ok: false as const, error: 'artifact_not_found' as const };
            }
            artifact = read.artifact;
        } else {
            const read = await readArtifactForCallerInTx(tx, { ...input, projection: 'headers' });
            if (!read.ok) return read;
            artifact = read.artifact;
        }
        const head = await tx.artifact.findUnique({ where: { id: input.artifactId }, select: { currentBlobId: true, bodyVersion: true } });
        const headMatches = head?.currentBlobId != null
            && (input.blobId === undefined || head.currentBlobId === input.blobId)
            && (input.bodyVersion === undefined || head.bodyVersion === input.bodyVersion);
        let blobId = headMatches ? head.currentBlobId : (await tx.artifactRevision.findFirst({
            where: { artifactId: input.artifactId, blobId: input.blobId, bodyVersion: input.bodyVersion },
            select: { blobId: true },
        }))?.blobId;
        if (!blobId && input.blobId !== undefined && input.bodyVersion === undefined && artifact.kindHint === DESIGN_WORK_ARTIFACT_KIND_V1
            && await isArtifactDesignBuildBlobInTx(tx, input.artifactId, input.blobId)) {
            blobId = input.blobId;
        }
        if (!blobId) return { ok: false as const, error: 'artifact_not_found' as const };
        const row = await tx.artifactBlob.findFirst({ where: { id: blobId, artifactId: input.artifactId, coverBodyVersion: null } });
        if (!row) return { ok: false as const, error: 'artifact_not_found' as const };
        if (row.encryptionMode !== artifact.encryptionMode) return { ok: false as const, error: 'artifact_content_unavailable' as const };
        return { ok: true as const, row, owner: artifact.owner };
    }, materialize: async captured => {
        if (!captured.ok) return captured;
        // Private IO may be large/remote and must finish outside the database lock.
        const bytes = await openArtifactBlobBytes(captured.owner, captured.row);
        return { ...captured, bytes };
    } });
}

export async function readArtifactBlob(input: ArtifactBlobReadContext & Readonly<{ blobId: string; bodyVersion?: number }>) {
    const admitted = await readAdmittedArtifactBlob(input);
    if (!admitted.ok) return admitted;
    const bytes = privacyKit.encodeBase64(admitted.bytes);
    const content: ArtifactBlobStoredContentV1 = admitted.row.encryptionMode === 'plain' ? { t: 'plain', v: bytes } : { t: 'encrypted', c: bytes };
    return { ok: true as const, value: { blobId: admitted.row.id, content } };
}

/** Use the Artifact's existing revision blob after ordinary owner or grant admission. */
export async function readPlainArtifactRevisionBlob(input: ArtifactBlobReadContext & Readonly<{
    bodyVersion: number; plainKind: string;
}>): Promise<Uint8Array | null> {
    const admitted = await readAdmittedArtifactBlob(input);
    return admitted.ok ? admitted.bytes : null;
}

export async function discardArtifactBlobCandidate(prepared: Pick<PreparedArtifactBlobWrite, 'accountId' | 'row' | 'candidate'> | undefined): Promise<void> {
    if (!prepared?.candidate) return;
    // Capture before deletion: failed candidates may have no Artifact parent,
    // and a storage outage must not lose the only exact private locator.
    await discardAccountPrivateFileCandidate({ accountId: prepared.accountId, path: prepared.row.storageKey,
        writingReuseKey: `${artifactBlobWritingUploadPrefix}${prepared.row.artifactId}`,
        rejectedReuseKey: artifactBlobRejectedUploadReuseKey(prepared.row.artifactId) });
}

/** Retry rejected private deletion at the next upload; Account erasure also consumes this custody. */
export async function cleanupRejectedArtifactBlobUploads(accountId: string): Promise<void> {
    const candidates = await db.uploadedFile.findMany({
        where: { accountId, reuseKey: { startsWith: artifactBlobRejectedUploadPrefix } },
        select: { id: true, path: true, reuseKey: true },
    });
    await deleteAccountPrivateFileUploads(candidates.map(candidate => ({
        id: candidate.id, accountId, path: candidate.path, reuseKey: candidate.reuseKey,
    })));
}

/** Only a fresh candidate or a blob with continuing custody can enter a retained revision or Build. */
export async function captureArtifactOrphanBlobsInTx(tx: Tx, artifactId: string): Promise<ArtifactBlobRow[]> {
    const blobs = await tx.artifactBlob.findMany({ where: { artifactId } });
    if (blobs.length === 0) return [];
    const head = await tx.artifact.findUnique({ where: { id: artifactId }, select: { currentBlobId: true, kind: true, bodyVersion: true } });
    const revisions = await tx.artifactRevision.findMany({ where: { artifactId }, select: { blobId: true } });
    const buildBlobIds = decodeArtifactKindV1(head?.kind).kindHint === DESIGN_WORK_ARTIFACT_KIND_V1
        ? await readArtifactDesignBuildBlobIdsInTx(tx, artifactId) : [];
    return selectArtifactOrphanBlobs(blobs, head?.currentBlobId, [...revisions.map(row => row.blobId), ...buildBlobIds],
        decodeArtifactKindV1(head?.kind).kindHint === DESIGN_WORK_ARTIFACT_KIND_V1 ? head?.bodyVersion : undefined);
}

const ARTIFACT_ORPHAN_BLOB_DELETE_CONCURRENCY = 8;

/** Unreferenced rows retain exact cleanup custody until idempotent storage deletion succeeds. */
export async function cleanupArtifactOrphanBlobs(artifactId: string): Promise<bigint> {
    const obsolete = await inReadSnapshot(tx => captureArtifactOrphanBlobsInTx(tx, artifactId));
    const cleanup = await deleteArtifactOrphanBlobs(artifactId, obsolete);
    if (cleanup.failure) throw cleanup.failure.cause;
    return cleanup.freedBytes;
}

async function deleteArtifactOrphanBlobs(artifactId: string, obsolete: readonly ArtifactBlobRow[]): Promise<Readonly<{
    freedBytes: bigint;
    failure: Readonly<{ cause: unknown }> | null;
}>> {
    if (obsolete.length === 0) return { freedBytes: 0n, failure: null };
    const deletedRows: ArtifactBlobRow[] = [];
    let failure: Readonly<{ cause: unknown }> | null = null;
    let nextIndex = 0;
    const workerCount = Math.min(ARTIFACT_ORPHAN_BLOB_DELETE_CONCURRENCY, obsolete.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        for (;;) {
            const index = nextIndex;
            nextIndex += 1;
            if (index >= obsolete.length) return;
            const row = obsolete[index]!;
            try {
                await deletePrivateFile(row.storageKey);
                deletedRows.push(row);
            } catch (error) {
                failure ??= { cause: error };
            }
        }
    }));

    let freedBytes = 0n;
    if (deletedRows.length > 0) {
        const deletedIds = deletedRows.map(row => row.id);
        const deletedById = new Map(deletedRows.map(row => [row.id, row]));
        freedBytes = await inTx(async tx => {
            const head = await tx.artifact.findUnique({ where: { id: artifactId }, select: { currentBlobId: true, kind: true, bodyVersion: true } });
            const referencedIds = decodeArtifactKindV1(head?.kind).kindHint === DESIGN_WORK_ARTIFACT_KIND_V1
                ? await readArtifactDesignBuildBlobIdsInTx(tx, artifactId) : new Set<string>();
            if (head?.currentBlobId) referencedIds.add(head.currentBlobId);
            for (const ids of portableQueryChunks({ values: deletedIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                const revisions = await tx.artifactRevision.findMany({
                    where: { artifactId, blobId: { in: [...ids] } },
                    select: { blobId: true },
                });
                for (const revision of revisions) {
                    if (revision.blobId) referencedIds.add(revision.blobId);
                }
            }
            const coverBodyVersion = decodeArtifactKindV1(head?.kind).kindHint === DESIGN_WORK_ARTIFACT_KIND_V1 ? head?.bodyVersion : undefined;
            if (selectArtifactOrphanBlobs(deletedRows, head?.currentBlobId, [...referencedIds], coverBodyVersion).length !== deletedRows.length) {
                throw new Error('Artifact blob cleanup lost its unreferenced precondition');
            }
            const existingRows: Array<Readonly<{ id: string; storageKey: string; storedSizeBytes: bigint }>> = [];
            for (const ids of portableQueryChunks({ values: deletedIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                existingRows.push(...await tx.artifactBlob.findMany({
                    where: { artifactId, id: { in: [...ids] } },
                    select: { id: true, storageKey: true, storedSizeBytes: true },
                }));
            }
            const removable = existingRows.filter(row => deletedById.get(row.id)?.storageKey === row.storageKey);
            if (removable.length > 0) {
                for (const ids of portableQueryChunks({ values: removable.map(row => row.id), bindingsPerValue: 1, fixedBindings: 1 })) {
                    await tx.artifactBlob.deleteMany({ where: { artifactId, id: { in: [...ids] } } });
                }
            }
            let total = 0n;
            for (const row of removable) total += row.storedSizeBytes;
            return total;
        });
    }
    return { freedBytes, failure };
}

/** A committed update keeps its receipt while blob rows retain cleanup custody. */
export async function cleanupArtifactOrphanBlobsAfterCommit(artifactId: string, obsolete?: readonly ArtifactBlobRow[]): Promise<bigint> {
    let freedBytes = 0n;
    try {
        const candidates = obsolete ?? await inReadSnapshot(tx => captureArtifactOrphanBlobsInTx(tx, artifactId));
        const cleanup = await deleteArtifactOrphanBlobs(artifactId, candidates);
        if (!cleanup.failure) return cleanup.freedBytes;
        freedBytes = cleanup.freedBytes;
    } catch {
        // The next operation or Account erasure can resume cleanup from the retained rows.
    }
    log({ module: 'api', level: 'warn', artifactId }, 'Artifact update committed but orphan blob cleanup failed');
    return freedBytes;
}
