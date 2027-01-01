import { ArtifactDesignBuildAudienceScopeV1Schema, type ArtifactDesignBuildAudiencePrincipalV1 } from '@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { ARTIFACT_VIEW_ONLY_V1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { DesignBuildDecisionsV1Schema, type ArtifactDesignBuildStoredV1, type ArtifactDesignBuildSummaryV1 } from '@happier-dev/protocol/artifacts/artifactDesignBuildV1';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { isStoredJsonContentEnvelopeModeCompatible, type StoredJsonContentEnvelope } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { markAccountsChanged } from '@/app/changes/markAccountChanged';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { storageSql } from '@/storage/storageSql';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { discardAfterRefusal } from '@/storage/privateFiles/accountPrivateFileCustody';
import type { PrivateBinaryContentInput } from '@/storage/privateFiles/privateBinaryContent';
import { acquireArtifactPublicationLocksInTx, isArtifactAudienceContainedInTx, readArtifactForCallerInTx,
    resolveArtifactAudienceInTx, type ArtifactListItemForCaller } from './artifactAccessService';
import { cleanupRejectedArtifactBlobUploads, completeArtifactBlobCandidateCustodyInTx, discardArtifactBlobCandidate,
    prepareArtifactBlobCandidate, prepareArtifactBlobWrite, storeArtifactBlobCandidate, type PreparedArtifactBlobWrite } from './artifactBlobService';
import { addArtifactDesignBuildBlobIds, readArtifactDesignBuildBlobIdsInTx, readArtifactDesignBuildManifestBlobReferences } from './artifactDesignBuildReferences';
import { checkArtifactDesignBuildAppendBudgetInTx } from './artifactStorageService';
import { openArtifactDesignBuildDecisions, openArtifactDesignBuildManifest, sealArtifactDesignBuildDecisions,
    storeArtifactDesignBuildManifest } from './artifactStoredContent';

type BuildRequest = Readonly<{
    actorAccountId: string;
    artifactId: string;
    authentication?: SessionAccessAuthentication;
}>;

export type BuildBlob = Readonly<{ blobId: string; content?: PrivateBinaryContentInput }>;

type AdmittedBuildSources = 'direct_picture' | Readonly<{
    admittedSourceAudiences: readonly (readonly PrincipalRefV1[])[];
}>;

type BuildAdmission = BuildRequest & Readonly<{
    requestId: string;
    sessionId?: string;
    /** Internal authority established by this request's signed, executing review receipt. */
    approvedPrincipals?: readonly ArtifactDesignBuildAudiencePrincipalV1[];
    admitSourcesInTx: (tx: Tx) => Promise<AdmittedBuildSources | null>;
}>;
type BuildAppendMetadata = BuildAdmission & Readonly<{
    manifest: StoredJsonContentEnvelope;
    blobs: readonly Pick<BuildBlob, 'blobId'>[];
    pictureModes: readonly ('plain' | 'encrypted')[];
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

/** Find only the freshest live consent for this requester's repair on this Design. */
async function readPreviousBuildAudience(tx: Tx, input: BuildAdmission, sessionId: string) {
    const { sql, identifier, dialect } = storageSql();
    const scope = identifier('audienceApproval');
    const exact = (key: 'requesterAccountId' | 'sessionId', value: string) => {
        if (dialect === 'sqlite') return sql.sql`json_extract(${scope}, ${'$.' + key}) = ${value}`;
        if (dialect === 'mysql') {
            return sql.sql`CAST(JSON_UNQUOTE(JSON_EXTRACT(${scope}, ${'$.' + key})) AS BINARY) = CAST(${value} AS BINARY)`;
        }
        return sql.sql`(${scope} ->> ${key}::text) = ${value}`;
    };
    const [row] = await tx.$queryRaw<{ number: number }[]>(sql.sql`
        SELECT ${identifier('number')} FROM ${identifier('ArtifactDesignBuild')}
        WHERE ${identifier('artifactId')} = ${input.artifactId} AND ${identifier('deletedAt')} IS NULL
          AND ${exact('requesterAccountId', input.actorAccountId)} AND ${exact('sessionId', sessionId)}
        ORDER BY ${identifier('number')} DESC LIMIT 1
    `);
    if (!row) return [];
    const retained = await tx.artifactDesignBuild.findUnique({
        where: { artifactId_number: { artifactId: input.artifactId, number: row.number } }, select: { audienceApproval: true },
    });
    const parsed = ArtifactDesignBuildAudienceScopeV1Schema.safeParse(retained?.audienceApproval);
    return parsed.success ? parsed.data.principals : [];
}

async function readNextDesignBuildNumberInTx(tx: Tx, artifactId: string): Promise<number> {
    const highest = await tx.artifactDesignBuild.findFirst({ where: { artifactId },
        orderBy: { number: 'desc' }, select: { number: true } });
    return (highest?.number ?? 0) + 1;
}

async function prepareDesignBuildAudienceInTx(tx: Tx, input: BuildAdmission, admittedSources?: AdmittedBuildSources) {
    const design = await admitDesignInTx(tx, input);
    if (!design.ok) return design;
    const { artifact } = design;
    if (!hasResourceAccessLevelV1(artifact.access, 'edit')) return { ok: false as const, error: ARTIFACT_VIEW_ONLY_V1 };
    const incumbent = await tx.artifactDesignBuild.findUnique({
        where: { artifactId_requestId: { artifactId: input.artifactId, requestId: input.requestId } },
        select: { number: true, deletedAt: true, audienceApproval: true },
    });
    const sources = admittedSources ?? await input.admitSourcesInTx(tx);
    if (!sources) return unavailable;
    if (incumbent) return incumbent.deletedAt ? deletedBuild : {
        ok: true as const, number: incumbent.number, incumbentAudience: incumbent.audienceApproval,
    };
    if (sources === 'direct_picture') return { artifact, sources, audienceApproval: undefined };
    const sessionId = input.sessionId;
    const approvedAudience: ArtifactDesignBuildAudiencePrincipalV1[] = sessionId ? await readPreviousBuildAudience(tx, input, sessionId) : [];
    for (const principal of input.approvedPrincipals ?? []) {
        if (!approvedAudience.some(existing => sameStrictJsonValue(existing, principal))) approvedAudience.push(principal);
    }
    const audience = await isArtifactAudienceContainedInTx(tx, { ...sources, approvedAudience, destination: 'designBuild',
        artifactId: input.artifactId, actorAccountId: input.actorAccountId,
        access: { owner: artifact.owner, level: artifact.access, canManageGrants: artifact.canManageGrants },
        ...(sessionId ? { retainCurrentApproval: true } : {}) });
    if (audience.kind === 'unavailable') return unavailable;
    if (audience.kind === 'widened') return { ok: false as const, error: 'artifact_design_build_audience_widened' as const,
        buildNumber: await readNextDesignBuildNumberInTx(tx, input.artifactId), readers: audience.readers };
    const audienceApproval = sessionId ? {
        sessionId, requesterAccountId: input.actorAccountId, principals: audience.retainedApproval ?? [],
    } : undefined;
    return { artifact, sources, audienceApproval };
}

export async function inspectArtifactDesignBuildAudience(input: BuildAdmission) {
    return inReadSnapshot(async tx => {
        const result = await prepareDesignBuildAudienceInTx(tx, input);
        if (result.ok === false) return result;
        if (result.ok !== true) return { ok: true as const };
        const saved = ArtifactDesignBuildAudienceScopeV1Schema.safeParse(result.incumbentAudience);
        const savedBuildNumber = saved.success
            && saved.data.requesterAccountId === input.actorAccountId && saved.data.sessionId === input.sessionId
            ? result.number : undefined;
        return { ok: true as const, savedBuildNumber };
    });
}

async function prepareDesignBuildAppendInTx(tx: Tx, input: BuildAppendMetadata, blobIds: ReadonlySet<string>,
    admittedSources?: AdmittedBuildSources) {
    const prepared = await prepareDesignBuildAudienceInTx(tx, input, admittedSources);
    if (prepared.ok === true) return { ok: true as const, number: prepared.number };
    if (prepared.ok === false) return prepared;
    if (!isStoredJsonContentEnvelopeModeCompatible(prepared.artifact.encryptionMode, input.manifest)
        || input.pictureModes.some(mode => ('plain' === prepared.artifact.encryptionMode) !== ('plain' === mode))) return unavailable;
    const references = input.manifest.t === 'plain' ? readArtifactDesignBuildManifestBlobReferences(input.manifest, blobIds) : undefined;
    if (references === null || references?.some(reference => reference.mime !== 'image/png')) return unavailable;
    return { ...prepared, references };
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
            const { artifact, references, audienceApproval } = admitted;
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
            const number = await readNextDesignBuildNumberInTx(tx, input.artifactId);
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
                manifest, blobIds: [...blobIds], audienceApproval, storedSizeBytes: BigInt(manifest.byteLength) } });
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

const buildSummaryProjection = { number: true, createdAt: true, blobIds: true, storedSizeBytes: true } as const;
const buildProjection = { ...buildSummaryProjection, deletedAt: true, manifest: true } as const;
type BuildSummaryRow = Readonly<{ number: number; createdAt: Date; blobIds: unknown; storedSizeBytes: bigint }>;

async function projectBuildSummariesInTx(tx: Tx, artifact: ArtifactListItemForCaller, rows: readonly BuildSummaryRow[]) {
    const ids = [...addArtifactDesignBuildBlobIds(new Set<string>(), rows)];
    const sizes = new Map<string, bigint>();
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 2 })) {
        const blobs = await tx.artifactBlob.findMany({ where: { artifactId: artifact.id, id: { in: [...chunk] }, encryptionMode: artifact.encryptionMode },
            select: { id: true, storedSizeBytes: true } });
        for (const blob of blobs) sizes.set(blob.id, blob.storedSizeBytes);
    }
    const builds: ArtifactDesignBuildSummaryV1[] = [];
    for (const row of rows) {
        let bytes = row.storedSizeBytes;
        for (const id of addArtifactDesignBuildBlobIds(new Set<string>(), [row])) {
            const size = sizes.get(id);
            if (size === undefined) return unavailable;
            bytes += size;
        }
        builds.push({ number: row.number, bytes: Number(bytes), createdAt: row.createdAt.getTime() });
    }
    return { ok: true as const, builds };
}

async function projectBuildsInTx(tx: Tx, artifact: ArtifactListItemForCaller, rows: readonly (BuildSummaryRow & Readonly<{ manifest: Uint8Array }>)[]) {
    const summaries = await projectBuildSummariesInTx(tx, artifact, rows);
    if (!summaries.ok) return summaries;
    const builds: ArtifactDesignBuildStoredV1[] = [];
    for (const [index, row] of rows.entries()) {
        const manifest = openArtifactDesignBuildManifest({ owner: artifact.owner, artifactId: artifact.id, number: row.number,
            mode: artifact.encryptionMode, content: row.manifest });
        if (!manifest) return unavailable;
        builds.push({ ...summaries.builds[index]!, manifest });
    }
    return { ok: true as const, builds };
}

/** The live Design canvas only needs the version picker facts. */
export async function listArtifactDesignBuildSummaries(input: BuildRequest & Readonly<{ projection?: 'newest' }>) {
    return inReadSnapshot(async tx => {
        const admitted = await admitDesignInTx(tx, input);
        if (!admitted.ok) return admitted;
        const where = { artifactId: input.artifactId, deletedAt: null };
        if (input.projection === 'newest') {
            const row = await tx.artifactDesignBuild.findFirst({ where, orderBy: { number: 'desc' }, select: { number: true } });
            return { ok: true as const, builds: [], newestBuildNumber: row?.number ?? null };
        }
        const rows = await tx.artifactDesignBuild.findMany({ where, orderBy: { number: 'desc' }, select: buildSummaryProjection });
        return projectBuildSummariesInTx(tx, admitted.artifact, rows);
    });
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

export async function readArtifactDesignBuild(input: BuildRequest & Readonly<{ number: number; includeDecisions?: boolean; includeLaterBuilds?: boolean }>) {
    return inReadSnapshot(async tx => {
        const admitted = await admitDesignInTx(tx, input);
        if (!admitted.ok) return admitted;
        const row = await tx.artifactDesignBuild.findUnique({ where: { artifactId_number: { artifactId: input.artifactId, number: input.number } },
            select: { ...buildProjection, decisions: input.includeDecisions === true, decisionVersion: input.includeDecisions === true } });
        if (!row) return missingBuild;
        if (row.deletedAt) return deletedBuild;
        const { artifact } = admitted;
        const projected = await projectBuildsInTx(tx, artifact, [row]);
        if (!projected.ok) return projected;
        const build = projected.builds[0]!;
        if (!input.includeDecisions) return { ok: true as const, build };

        const scope = { owner: artifact.owner, artifactId: input.artifactId, mode: artifact.encryptionMode };
        const decisions = row.decisions
            ? openArtifactDesignBuildDecisions({ ...scope, number: row.number, content: row.decisions }) : undefined;
        const decisionSnapshot = !row.decisions || decisions
            ? { version: row.decisionVersion, ...(decisions ? { decisions } : {}) }
            : undefined;
        const earlier = [];
        let incomplete = false;
        const decidedRows = await tx.artifactDesignBuild.findMany({
            where: { artifactId: input.artifactId, number: { lt: row.number }, deletedAt: null, decisions: { not: null } },
            select: { number: true, manifest: true, decisions: true },
        });
        for (const prior of decidedRows) {
            const address = { ...scope, number: prior.number };
            const manifest = openArtifactDesignBuildManifest({ ...address, content: prior.manifest });
            const priorDecisions = prior.decisions && openArtifactDesignBuildDecisions({ ...address, content: prior.decisions });
            if (!manifest || !priorDecisions) incomplete = true;
            else earlier.push({ number: prior.number, manifest, decisions: priorDecisions });
        }
        const laterEntries = [];
        let laterIncomplete = false;
        if (input.includeLaterBuilds) {
            const laterRows = await tx.artifactDesignBuild.findMany({
                where: { artifactId: input.artifactId, number: { gt: row.number }, deletedAt: null },
                orderBy: { number: 'asc' }, select: { number: true, createdAt: true, manifest: true },
            });
            for (const later of laterRows) {
                const manifest = openArtifactDesignBuildManifest({ ...scope, number: later.number, content: later.manifest });
                if (!manifest) {
                    laterIncomplete = true;
                    break;
                }
                laterEntries.push({ number: later.number, createdAt: later.createdAt.getTime(), manifest });
            }
        }
        return { ok: true as const, build: {
            ...build, ...(decisionSnapshot ? { decisionSnapshot } : {}), decisionHistory: { earlier, incomplete },
            ...(input.includeLaterBuilds ? { laterBuilds: { entries: laterEntries, incomplete: laterIncomplete } } : {}),
        } };
    });
}

/** Replace the selected Build's decisions only if the editor opened the current version. */
export async function putArtifactDesignBuildDecisions(input: BuildRequest & Readonly<{
    number: number;
    expectedVersion: number;
    decisions: StoredJsonContentEnvelope;
}>) {
    return inTx(async tx => {
        await acquireArtifactPublicationLocksInTx(tx, input.artifactId, [input.actorAccountId]);
        const admitted = await admitDesignInTx(tx, input);
        if (!admitted.ok) return admitted;
        const { artifact } = admitted;
        if (!hasResourceAccessLevelV1(artifact.access, 'edit')) return { ok: false, error: ARTIFACT_VIEW_ONLY_V1 } as const;
        const key = { artifactId_number: { artifactId: input.artifactId, number: input.number } };
        const row = await tx.artifactDesignBuild.findUnique({ where: key,
            select: { deletedAt: true, decisionVersion: true, decisions: true, storedSizeBytes: true } });
        if (!row) return missingBuild;
        if (row.deletedAt) return deletedBuild;
        if (row.decisionVersion !== input.expectedVersion) {
            return { ok: false as const, error: 'artifact_design_build_decisions_conflict' as const };
        }

        if (input.decisions.t === 'plain' && !DesignBuildDecisionsV1Schema.safeParse(input.decisions.v).success) return unavailable;
        const decisions = sealArtifactDesignBuildDecisions({ owner: artifact.owner, artifactId: input.artifactId,
            number: input.number, mode: artifact.encryptionMode, decisions: input.decisions });
        if (!decisions) return unavailable;
        const additionalStoredBytes = decisions.byteLength - (row.decisions?.byteLength ?? 0);
        const quota = await checkArtifactDesignBuildAppendBudgetInTx(tx, { owner: artifact.owner, artifactId: input.artifactId,
            kind: DESIGN_WORK_ARTIFACT_KIND_V1, additionalStoredBytes });
        if (quota) return { ok: false as const, ...quota };
        await tx.artifactDesignBuild.update({ where: key, data: {
            decisions, decisionVersion: { increment: 1 }, storedSizeBytes: row.storedSizeBytes + BigInt(additionalStoredBytes),
        } });
        await markAccountsChanged(tx, { accountIds: await resolveArtifactAudienceInTx(tx, input.artifactId),
            kind: 'artifact', entityId: input.artifactId });
        return { ok: true as const };
    });
}
