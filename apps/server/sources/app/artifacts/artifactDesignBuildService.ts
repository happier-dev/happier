import { ARTIFACT_VIEW_ONLY_V1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import type { ArtifactDesignBuildStoredV1 } from '@happier-dev/protocol/artifacts/artifactDesignBuildV1';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { isStoredJsonContentEnvelopeModeCompatible, type StoredJsonContentEnvelope } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { markAccountsChanged } from '@/app/changes/markAccountChanged';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { discardAfterRefusal } from '@/storage/privateFiles/accountPrivateFileCustody';
import type { PrivateBinaryContentInput } from '@/storage/privateFiles/privateBinaryContent';
import { acquireArtifactPublicationLocksInTx, isArtifactAudienceContainedInTx, readArtifactForCallerInTx,
    resolveArtifactAudienceInTx, type ArtifactListItemForCaller } from './artifactAccessService';
import { cleanupRejectedArtifactBlobUploads, completeArtifactBlobCandidateCustodyInTx, discardArtifactBlobCandidate,
    prepareArtifactBlobCandidate, prepareArtifactBlobWrite, storeArtifactBlobCandidate, type PreparedArtifactBlobWrite } from './artifactBlobService';
import { addArtifactDesignBuildBlobIds, readArtifactDesignBuildBlobIdsInTx, readArtifactDesignBuildManifestBlobReferences } from './artifactDesignBuildReferences';
import { checkArtifactDesignBuildAppendBudgetInTx } from './artifactStorageService';
import { openArtifactDesignBuildManifest, storeArtifactDesignBuildManifest } from './artifactStoredContent';

type BuildRequest = Readonly<{
    actorAccountId: string;
    artifactId: string;
    authentication?: SessionAccessAuthentication;
}>;

export type BuildBlob = Readonly<{ blobId: string; content?: PrivateBinaryContentInput }>;

type AdmittedBuildSources = Readonly<{
    admittedSourceAudiences: readonly (readonly PrincipalRefV1[])[];
    approvedAudience?: readonly PrincipalRefV1[];
}>;

type BuildAppendMetadata = BuildRequest & Readonly<{
    requestId: string;
    manifest: StoredJsonContentEnvelope;
    blobs: readonly Pick<BuildBlob, 'blobId'>[];
    pictureModes: readonly ('plain' | 'encrypted')[];
    /** Internal authority from Home admission and exact Action replay. The wire carries source identities only. */
    admitSourcesInTx: (tx: Tx) => Promise<AdmittedBuildSources | null>;
}>;
type BuildAppend = Omit<BuildAppendMetadata, 'pictureModes' | 'blobs'> & Readonly<{ blobs: readonly BuildBlob[] }>;

const missingArtifact = { ok: false, error: 'artifact_not_found' } as const;
const unavailable = { ok: false, error: 'artifact_content_unavailable' } as const;
const missingBuild = { ok: false, error: 'artifact_design_build_not_found' } as const;
const deletedBuild = { ok: false, error: 'artifact_design_build_deleted' } as const;

async function admitDesignInTx(tx: Tx, input: BuildRequest) {
    const design = await readArtifactForCallerInTx(tx, { ...input, projection: 'headers' });
    if (!design.ok) return design;
    return design.artifact.kindHint === DESIGN_WORK_ARTIFACT_KIND_V1 ? design : missingArtifact;
}

async function prepareDesignBuildAppendInTx(tx: Tx, input: BuildAppendMetadata, blobIds: ReadonlySet<string>,
    admittedSources?: AdmittedBuildSources) {
    const design = await admitDesignInTx(tx, input);
    if (!design.ok) return design;
    const { artifact } = design;
    if (!hasResourceAccessLevelV1(artifact.access, 'edit')) return { ok: false as const, error: ARTIFACT_VIEW_ONLY_V1 };
    const incumbent = await tx.artifactDesignBuild.findUnique({
        where: { artifactId_requestId: { artifactId: input.artifactId, requestId: input.requestId } },
        select: { number: true, deletedAt: true },
    });
    if (incumbent) return incumbent.deletedAt ? deletedBuild : { ok: true as const, number: incumbent.number };
    if (!isStoredJsonContentEnvelopeModeCompatible(artifact.encryptionMode, input.manifest)
        || input.pictureModes.some(mode => ('plain' === artifact.encryptionMode) !== ('plain' === mode))) return unavailable;
    const sources = admittedSources ?? await input.admitSourcesInTx(tx);
    if (!sources) return unavailable;
    const audience = await isArtifactAudienceContainedInTx(tx, { ...sources, destination: 'designBuild',
        artifactId: input.artifactId, actorAccountId: input.actorAccountId });
    if (audience.kind === 'unavailable') return unavailable;
    if (audience.kind === 'widened') return { ok: false as const, error: 'artifact_design_build_audience_widened' as const, readers: audience.readers };
    const references = input.manifest.t === 'plain' ? readArtifactDesignBuildManifestBlobReferences(input.manifest, blobIds) : undefined;
    if (references === null || references?.some(reference => reference.mime !== 'image/png')) return unavailable;
    return { artifact, references, sources };
}

export async function inspectArtifactDesignBuildAppend(input: BuildAppendMetadata) {
    const blobIds = new Set(input.blobs.map(blob => blob.blobId));
    if (blobIds.size < 2 || blobIds.size !== input.blobs.length) return unavailable;
    return inReadSnapshot(tx => prepareDesignBuildAppendInTx(tx, input, blobIds));
}

/** Retained Blob custody and Build numbering are settled together under the existing Artifact lock. */
export async function appendArtifactDesignBuild(input: BuildAppend,
    admission?: Exclude<Awaited<ReturnType<typeof inspectArtifactDesignBuildAppend>>, { ok: boolean }>) {
    const blobIds = new Set(input.blobs.map(blob => blob.blobId));
    const metadata = { ...input, pictureModes: input.blobs.flatMap(blob => blob.content ? [blob.content.t] : []) };
    const preflight = admission ?? await inspectArtifactDesignBuildAppend(metadata);
    if (preflight.ok !== undefined) return preflight;
    const stored = new Map<string, PreparedArtifactBlobWrite>();
    let committed = false;
    try {
        if (input.blobs.some(blob => blob.content)) await cleanupRejectedArtifactBlobUploads(input.actorAccountId);
        for (const blob of input.blobs) {
            const scope = { accountId: input.actorAccountId, artifactId: input.artifactId, owner: preflight.artifact.owner };
            if (blob.content) {
                const candidate = prepareArtifactBlobCandidate({ ...scope, blobId: blob.blobId, content: blob.content });
                stored.set(blob.blobId, candidate.prepared);
                await storeArtifactBlobCandidate(candidate);
            } else {
                const existing = await prepareArtifactBlobWrite({ ...scope, blob });
                if (!existing) return unavailable;
                stored.set(blob.blobId, existing);
            }
        }
        const result = await inTx(async tx => {
            await acquireArtifactPublicationLocksInTx(tx, input.artifactId, [input.actorAccountId]);
            // Grants to the destination can change while finite bytes are received. The source admission stays fixed.
            const admitted = await prepareDesignBuildAppendInTx(tx, metadata, blobIds, preflight.sources);
            if (admitted.ok !== undefined) return admitted;
            const { artifact, references } = admitted;
            const reused = input.blobs.filter(blob => !blob.content);
            if (reused.length > 0) {
                const retainedIds = await readArtifactDesignBuildBlobIdsInTx(tx, input.artifactId);
                if (reused.some(blob => !retainedIds.has(blob.blobId))) return unavailable;
            }
            if (references?.some(reference => {
                const picture = stored.get(reference.blobId)!;
                return picture.contentSha256 !== reference.sha256 || picture.sizeBytes !== reference.sizeBytes;
            })) return unavailable;
            for (const ids of portableQueryChunks({ values: [...blobIds], bindingsPerValue: 1 })) {
                const rows = await tx.artifactBlob.findMany({ where: { id: { in: [...ids] } },
                    select: { id: true, artifactId: true, storageKey: true, encryptionMode: true } });
                const reusable = ids.filter(blobId => !stored.get(blobId)!.candidate);
                if (rows.length !== reusable.length || rows.some(row => {
                    const picture = stored.get(row.id)!;
                    return picture.candidate || row.artifactId !== input.artifactId || row.storageKey !== picture.row.storageKey
                        || row.encryptionMode !== artifact.encryptionMode;
                })) return unavailable;
            }
            const highest = await tx.artifactDesignBuild.findFirst({ where: { artifactId: input.artifactId },
                orderBy: { number: 'desc' }, select: { number: true } });
            const number = (highest?.number ?? 0) + 1;
            const manifest = storeArtifactDesignBuildManifest({ owner: artifact.owner, artifactId: input.artifactId,
                number, mode: artifact.encryptionMode, manifest: input.manifest });
            if (!manifest) return unavailable;
            const candidates = [...stored.values()].filter(picture => picture.candidate);
            const additionalStoredBytes = candidates.reduce((size, picture) => size + Number(picture.row.storedSizeBytes), manifest.byteLength);
            const quota = await checkArtifactDesignBuildAppendBudgetInTx(tx, { owner: artifact.owner, artifactId: input.artifactId,
                kind: DESIGN_WORK_ARTIFACT_KIND_V1, additionalStoredBytes });
            if (quota) return { ok: false as const, ...quota };
            for (const picture of candidates) await completeArtifactBlobCandidateCustodyInTx(tx, picture);
            for (const pictures of portableQueryChunks({ values: candidates, bindingsPerValue: 5 })) {
                await tx.artifactBlob.createMany({ data: pictures.map(picture => picture.row) });
            }
            await tx.artifactDesignBuild.create({ data: { artifactId: input.artifactId, number, requestId: input.requestId,
                manifest, blobIds: [...blobIds], storedSizeBytes: BigInt(manifest.byteLength) } });
            await markAccountsChanged(tx, { accountIds: await resolveArtifactAudienceInTx(tx, input.artifactId), kind: 'artifact', entityId: input.artifactId });
            return { ok: true as const, number, created: true as const };
        }, { transactionClass: 'artifact-design-build-append' });
        if (!result.ok) return result;
        committed = 'created' in result;
        return { ok: true as const, number: result.number };
    } finally {
        if (!committed) await Promise.all([...stored.values()].map(item => discardAfterRefusal(() => discardArtifactBlobCandidate(item))));
    }
}

const buildProjection = { number: true, createdAt: true, deletedAt: true, manifest: true, blobIds: true, storedSizeBytes: true } as const;
type BuildRow = Readonly<{ number: number; createdAt: Date; deletedAt: Date | null; manifest: Uint8Array; blobIds: unknown; storedSizeBytes: bigint }>;

async function projectBuildsInTx(tx: Tx, artifact: ArtifactListItemForCaller, rows: readonly BuildRow[]) {
    const ids = [...addArtifactDesignBuildBlobIds(new Set<string>(), rows)];
    const sizes = new Map<string, bigint>();
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 2 })) {
        const blobs = await tx.artifactBlob.findMany({ where: { artifactId: artifact.id, id: { in: [...chunk] }, encryptionMode: artifact.encryptionMode },
            select: { id: true, storedSizeBytes: true } });
        for (const blob of blobs) sizes.set(blob.id, blob.storedSizeBytes);
    }
    const builds: ArtifactDesignBuildStoredV1[] = [];
    for (const row of rows) {
        if (row.deletedAt) continue;
        const manifest = openArtifactDesignBuildManifest({ owner: artifact.owner, artifactId: artifact.id, number: row.number,
            mode: artifact.encryptionMode, content: row.manifest });
        if (!manifest) return unavailable;
        let bytes = row.storedSizeBytes;
        for (const id of addArtifactDesignBuildBlobIds(new Set<string>(), [row])) {
            const size = sizes.get(id);
            if (size === undefined) return unavailable;
            bytes += size;
        }
        builds.push({ number: row.number, manifest, bytes: Number(bytes), createdAt: row.createdAt.getTime() });
    }
    return { ok: true as const, builds };
}

export async function listArtifactDesignBuilds(input: BuildRequest) {
    return inReadSnapshot(async tx => {
        const admitted = await admitDesignInTx(tx, input);
        if (!admitted.ok) return admitted;
        const rows = await tx.artifactDesignBuild.findMany({ where: { artifactId: input.artifactId, deletedAt: null },
            orderBy: { number: 'desc' }, select: buildProjection });
        return projectBuildsInTx(tx, admitted.artifact, rows);
    });
}

export async function readArtifactDesignBuild(input: BuildRequest & Readonly<{ number: number }>) {
    return inReadSnapshot(async tx => {
        const admitted = await admitDesignInTx(tx, input);
        if (!admitted.ok) return admitted;
        const row = await tx.artifactDesignBuild.findUnique({ where: { artifactId_number: { artifactId: input.artifactId, number: input.number } },
            select: buildProjection });
        if (!row) return missingBuild;
        if (row.deletedAt) return deletedBuild;
        const projected = await projectBuildsInTx(tx, admitted.artifact, [row]);
        return projected.ok ? { ok: true as const, build: projected.builds[0]! } : projected;
    });
}
