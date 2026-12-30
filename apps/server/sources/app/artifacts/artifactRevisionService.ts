import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { artifactRestoreRequiresContentOwnerV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { readDatabaseErrorCode } from "@/storage/transactionErrors";
import { readArtifactStorageEnv } from "@/app/features/catalog/readFeatureEnv";
import { readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { acquireArtifactPublicationLocksInTx, projectArtifactHistoryWritersInTx, projectArtifactRevisionMetadata, readArtifactForCallerInTx, readArtifactHeaderForCallerInTx, readBodiesForAdmittedArtifactHeadersInTx, resolveArtifactAudienceInTx } from "./artifactAccessService";
import { deleteArtifactRevisionsOutsideKeepSetInTx, readArtifactStorageUsageInTx, readProjectPinnedArtifactBodyVersionsInTx, storageSize, storageSql, storedDateTimestamp } from "./artifactStorageService";
import { portableQueryChunks, portableQueryMaxChunkSize } from "@/storage/portableQueryChunks";
import { getArtifactKindPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { viewerMayTrimArtifactRevisions } from './artifactClassification';
import { captureReadSnapshot } from "@/storage/captureReadSnapshot";
import { openArtifactStoredContentBytes } from "./artifactStoredContent";
import { updateArtifactTx, type UpdateArtifactResult } from "./artifactWriteService";
import { captureArtifactOrphanBlobsInTx, cleanupArtifactOrphanBlobsAfterCommit } from './artifactBlobService';
import { markAccountsChanged } from '@/app/changes/markAccountChanged';
import { ArtifactBodyEnvelopeV1Schema, ArtifactBodyEnvelopeV1StoredSchema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import * as privacyKit from 'privacy-kit';

type HistoryWriterBasis = Parameters<typeof projectArtifactHistoryWritersInTx>[2];

/** Reads history under the same current access, mode and recipient envelope admission as the head. */
async function captureArtifactBodyRevisionsInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    artifactId: string;
    bodyVersion?: number;
    authentication?: SessionAccessAuthentication;
}>) {
    let basis: HistoryWriterBasis = undefined;
    const read = await readArtifactForCallerInTx(tx, { ...input, projection: "headers",
        captureHistoryWriterBasis: input.bodyVersion === undefined ? value => { basis = value; } : undefined });
    if (!read.ok) return read;
    if (input.bodyVersion === read.artifact.bodyVersion) {
        // The current body and the admitted version are read in the same snapshot.
        const [current] = await readBodiesForAdmittedArtifactHeadersInTx(tx, new Map([[input.artifactId, read.artifact]]));
        if (!current) return { ok: false as const, error: 'artifact_content_unavailable' as const };
        return { ok: true as const, revisions: [{
            bodyVersion: current.bodyVersion, body: current.body, provenance: current.provenance, createdAt: current.updatedAt,
            sizeBytes: current.body.byteLength + (current.provenance?.byteLength ?? 0),
        }], retentionCount: readArtifactStorageEnv(await readHomeEffectiveEnv({ tx })).revisionRetentionCount };
    }
    const revisions = await tx.artifactRevision.findMany({
        where: { artifactId: input.artifactId, bodyVersion: input.bodyVersion },
        orderBy: { bodyVersion: "desc" },
    });
    const projected = [];
    for (const revision of revisions) {
        const body = openArtifactStoredContentBytes({ owner: read.artifact.owner, artifactId: input.artifactId,
            mode: read.artifact.encryptionMode, field: "body", dataEncryptionKey: read.artifact.dataEncryptionKey, content: revision.body });
        if (!body) return { ok: false as const, error: "artifact_content_unavailable" as const };
        // An earlier version tells who saved it to the same readers as the current one.
        const metadata = projectArtifactRevisionMetadata(read.artifact, { bodyVersion: revision.bodyVersion,
            dataEncryptionKey: read.artifact.dataEncryptionKey, provenance: revision.provenance });
        if (!metadata.ok) return { ok: false as const, error: 'artifact_content_unavailable' as const };
        projected.push({ bodyVersion: revision.bodyVersion, body, provenance: metadata.artifact.provenance, createdAt: revision.createdAt,
            sizeBytes: revision.body.byteLength + (revision.provenance?.byteLength ?? 0) });
    }
    const historyWriters = await projectArtifactHistoryWritersInTx(tx, input, basis, revisions);
    return { ok: true as const, revisions: projected, ...(historyWriters ? { historyWriters } : {}),
        retentionCount: readArtifactStorageEnv(await readHomeEffectiveEnv({ tx })).revisionRetentionCount };
}

export async function listArtifactBodyRevisionsInTx(tx: Tx, input: Parameters<typeof captureArtifactBodyRevisionsInTx>[1]) {
    return captureArtifactBodyRevisionsInTx(tx, input);
}

export async function listArtifactBodyRevisions(input: Parameters<typeof listArtifactBodyRevisionsInTx>[1]): Promise<Awaited<ReturnType<typeof listArtifactBodyRevisionsInTx>>> {
    return await captureReadSnapshot<Awaited<ReturnType<typeof captureArtifactBodyRevisionsInTx>>>(
        tx => captureArtifactBodyRevisionsInTx(tx, input));
}

export async function listArtifactRevisionHeaders(input: Readonly<{
    actorAccountId: string; artifactId: string; authentication?: SessionAccessAuthentication;
}>) {
    return captureReadSnapshot(async tx => {
        let basis: HistoryWriterBasis = undefined;
        const access = await readArtifactHeaderForCallerInTx(tx, { ...input,
            captureHistoryWriterBasis: value => { basis = value; } });
        if (!access.ok) return access;
        if (!getArtifactKindPolicyV1(access.artifact.kindHint).browserListed)
            return { ok: false as const, error: 'artifact_not_found' as const };
        const { sql, identifier: name, bytes } = storageSql();
        const rows = await tx.$queryRaw<Array<{ bodyVersion: number | bigint; createdAt: Date | bigint;
            sizeBytes: number | bigint | string; bodyWrittenBy: string | null }>>(sql.sql`
            SELECT r.${name('bodyVersion')}, r.${name('createdAt')}, r.${name('bodyWrittenBy')},
                ${bytes('body', 'r')} + COALESCE(${bytes('provenance', 'r')}, 0)
                + COALESCE(b.${name('storedSizeBytes')}, 0) AS ${name('sizeBytes')}
            FROM ${name('ArtifactRevision')} r LEFT JOIN ${name('ArtifactBlob')} b
                ON b.${name('id')} = r.${name('blobId')} AND b.${name('artifactId')} = r.${name('artifactId')}
            WHERE r.${name('artifactId')} = ${input.artifactId}
            ORDER BY r.${name('bodyVersion')} DESC`);
        const historyWriters = await projectArtifactHistoryWritersInTx(tx, input, basis,
            rows.map(row => ({ bodyVersion: storageSize(row.bodyVersion), bodyWrittenBy: row.bodyWrittenBy })));
        return { ok: true as const, revisions: rows.map(row => ({ bodyVersion: storageSize(row.bodyVersion),
            createdAt: storedDateTimestamp(row.createdAt), sizeBytes: storageSize(row.sizeBytes) })),
            ...(historyWriters ? { historyWriters } : {}),
            retentionCount: readArtifactStorageEnv(await readHomeEffectiveEnv({ tx })).revisionRetentionCount };
    });
}

export async function trimArtifactRevisions(input: Readonly<{
    actorAccountId: string; artifactId: string; authentication?: SessionAccessAuthentication;
}>) {
    const { artifactId, actorAccountId } = input;
    const trimmed = await inTx(async tx => {
        await acquireArtifactPublicationLocksInTx(tx, artifactId, [actorAccountId]);
        const access = await readArtifactHeaderForCallerInTx(tx, input);
        if (!access.ok || !viewerMayTrimArtifactRevisions(access.artifact.canDelete, access.artifact.kindHint)) return null;
        const owner = access.artifact.owner;
        const { sql, identifier: name, bytes } = storageSql();
        const pinnedBodyVersions = await readProjectPinnedArtifactBodyVersionsInTx(tx, artifactId, access.artifact.kindHint);
        let freedBytes: number;
        let removed: { count: number };
        if (pinnedBodyVersions.length <= portableQueryMaxChunkSize({ bindingsPerValue: 1, fixedBindings: 2 })) {
            const [total] = await tx.$queryRaw<Array<{ freedBytes: number | bigint | string }>>(sql.sql`
                SELECT COALESCE(SUM(${bytes('body')} + COALESCE(${bytes('provenance')}, 0)), 0) AS ${name('freedBytes')}
                FROM ${name('ArtifactRevision')} WHERE ${name('artifactId')} = ${artifactId}
                    ${pinnedBodyVersions.length > 0 ? sql.sql`AND ${name('bodyVersion')} NOT IN (${sql.join(pinnedBodyVersions)})` : sql.empty}`);
            freedBytes = storageSize(total?.freedBytes ?? 0);
            removed = await deleteArtifactRevisionsOutsideKeepSetInTx(tx, artifactId, pinnedBodyVersions);
        } else {
            const pinnedSet = new Set(pinnedBodyVersions);
            const existing = await tx.artifactRevision.findMany({
                where: { artifactId },
                select: { bodyVersion: true },
            });
            const staleVersions = existing
                .map((row) => row.bodyVersion)
                .filter((version) => !pinnedSet.has(version));
            let freedTotal = 0;
            let removedCount = 0;
            for (const chunk of portableQueryChunks({ values: staleVersions, bindingsPerValue: 1, fixedBindings: 2 })) {
                const [chunkTotal] = await tx.$queryRaw<Array<{ freedBytes: number | bigint | string }>>(sql.sql`
                    SELECT COALESCE(SUM(${bytes('body')} + COALESCE(${bytes('provenance')}, 0)), 0) AS ${name('freedBytes')}
                    FROM ${name('ArtifactRevision')} WHERE ${name('artifactId')} = ${artifactId}
                        AND ${name('bodyVersion')} IN (${sql.join([...chunk])})`);
                freedTotal = storageSize(freedTotal + storageSize(chunkTotal?.freedBytes ?? 0));
                const deleted = await tx.artifactRevision.deleteMany({
                    where: { artifactId, bodyVersion: { in: [...chunk] } },
                });
                removedCount += deleted.count;
            }
            freedBytes = freedTotal;
            removed = { count: removedCount };
        }
        if (removed.count > 0) await markAccountsChanged(tx, { accountIds: await resolveArtifactAudienceInTx(tx, artifactId),
            kind: 'artifact', entityId: artifactId });
        const obsolete = await captureArtifactOrphanBlobsInTx(tx, artifactId);
        const storageUsage = obsolete.length === 0 ? await readArtifactStorageUsageInTx(tx, owner) : null;
        return { freedBytes, obsolete, storageUsage, owner };
    }, { transactionClass: 'artifact-restore' });
    if (trimmed === null) return null;
    const removedFiles = await cleanupArtifactOrphanBlobsAfterCommit(artifactId, trimmed.obsolete);
    const storageUsage = trimmed.storageUsage ?? await inReadSnapshot(tx => readArtifactStorageUsageInTx(tx, trimmed.owner));
    return { artifactId, freedBytes: storageSize(trimmed.freedBytes + storageSize(removedFiles)), storageUsage };
}

/** Restore the selected body with caller-prepared provenance, atomically advancing both head versions. */
export async function restoreArtifactBodyRevision(input: Readonly<{
    actorUserId: string;
    artifactId: string;
    bodyVersion: number;
    authentication?: SessionAccessAuthentication;
    header: Uint8Array;
    kind?: string;
    body?: Uint8Array;
    provenance?: Uint8Array;
    provenanceDataEncryptionKey?: Uint8Array;
    expectedOwnerContentPublicKeyFingerprint?: string;
    expectedRevision: Readonly<{ headerVersion: number; bodyVersion: number }>;
}>): Promise<UpdateArtifactResult> {
    try {
        const result = await inTx<UpdateArtifactResult>(async tx => {
            await acquireArtifactPublicationLocksInTx(tx, input.artifactId);
            const read = await readArtifactForCallerInTx(tx, { actorAccountId: input.actorUserId, artifactId: input.artifactId,
                projection: "headers", authentication: input.authentication });
            if (!read.ok) return { ok: false, error: read.error === 'artifact_content_unavailable'
                ? 'artifact_content_unavailable' : 'not-found' };
            if (!hasResourceAccessLevelV1(read.artifact.access, 'edit')) return { ok: false, error: "not-found" };
            if (artifactRestoreRequiresContentOwnerV1(read.artifact.kindHint)) {
                return { ok: false, error: 'invalid-params' };
            }
            const revision = await tx.artifactRevision.findUnique({ where: {
                artifactId_bodyVersion: { artifactId: input.artifactId, bodyVersion: input.bodyVersion },
            } });
            if (!revision) return { ok: false, error: "not-found" };
            const bytes = openArtifactStoredContentBytes({ owner: read.artifact.owner, artifactId: input.artifactId,
                mode: read.artifact.encryptionMode, field: "body", dataEncryptionKey: read.artifact.dataEncryptionKey, content: revision.body });
            if (!bytes) return { ok: false, error: "internal" };
            if (input.body !== undefined && read.artifact.encryptionMode === 'plain') {
                const selected = ArtifactBodyEnvelopeV1StoredSchema.safeParse(decodePlainArtifactStoredContent(privacyKit.encodeBase64(bytes)));
                const replacement = ArtifactBodyEnvelopeV1Schema.safeParse(decodePlainArtifactStoredContent(privacyKit.encodeBase64(Buffer.from(input.body))));
                // Provenance may change; the selected content and binary reference stay authoritative.
                if (!selected.success || !replacement.success || !sameStrictJsonValue(selected.data.body, replacement.data.body)) {
                    return { ok: false, error: 'invalid-params' };
                }
            }
            return await updateArtifactTx(tx, { actorUserId: input.actorUserId, artifactId: input.artifactId,
                kind: input.kind,
                expectedRevision: input.expectedRevision, authentication: input.authentication,
                provenance: input.provenance, provenanceDataEncryptionKey: input.provenanceDataEncryptionKey,
                expectedOwnerContentPublicKeyFingerprint: input.expectedOwnerContentPublicKeyFingerprint,
                header: { bytes: input.header, expectedVersion: input.expectedRevision.headerVersion },
                body: { bytes: input.body ?? bytes, expectedVersion: input.expectedRevision.bodyVersion }, restoredBlobId: revision.blobId });
        }, { transactionClass: "artifact-restore" });
        if (result.ok) await cleanupArtifactOrphanBlobsAfterCommit(input.artifactId);
        return result;
    } catch (error) {
        if (readDatabaseErrorCode(error)) throw error;
        return { ok: false, error: "internal" };
    }
}
