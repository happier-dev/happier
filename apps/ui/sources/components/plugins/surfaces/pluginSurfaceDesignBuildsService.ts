import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { ArtifactDesignBuildDecisionWriteV1Schema, ArtifactDesignBuildListV1Schema, ArtifactDesignBuildNumberResultV1Schema,
    ArtifactDesignBuildStoredV1Schema, ArtifactDesignBuildSummariesV1Schema, openArtifactDesignBuildDecisionData } from '@happier-dev/protocol/artifacts/artifactDesignBuildV1';
import { ArtifactDesignBuildUploadV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1';
import { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, iterateBinaryUploadFrameV1, type BinaryUploadSegmentV1 } from '@happier-dev/transfers';
import { randomUUID } from '@/platform/randomUUID';
import { hashBinaryContent } from '@/sync/encryption/binaryContent';
import { createBinaryUploadBody } from '@/sync/runtime/files/binaryUploadBody';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

type DesignBuilds = NonNullable<PluginAccountActionContext['services']['designBuilds']>;
type DesignAddress = Parameters<DesignBuilds['read']>[0];

const unavailable = () => new PluginError({ code: 'artifact_content_unavailable' });

async function readBuildResponse(response: Response): Promise<unknown> {
    const data: unknown = await response.json().catch(() => undefined);
    if (response.ok) return data;
    throw new PluginError({ code: data && typeof data === 'object' && 'error' in data
        && typeof data.error === 'string' ? data.error : 'artifact_content_unavailable' });
}

const designBuildsPath = (artifactId: string) => `/v1/artifacts/${encodeURIComponent(artifactId)}/design-builds`;

export async function readPluginSurfaceDesignBuildSummaries(
    account: LazyActionAccountContext, artifactId: string, signal?: AbortSignal, projection?: 'newest',
) {
    const response = await account.request(
        `${designBuildsPath(artifactId)}/summaries${projection ? `?projection=${projection}` : ''}`, { signal }, { includeAuth: true });
    return ArtifactDesignBuildSummariesV1Schema.parse(await readBuildResponse(response));
}

export function createPluginSurfaceDesignBuildsService(
    scope: AccountSettingsScope,
    signal: AbortSignal,
    presentDesignPicturePress?: true,
): DesignBuilds {
    const withAccount = async <T>(design: DesignAddress, run: (account: LazyActionAccountContext) => Promise<T>) => {
        if (!areServerProfileIdentifiersEquivalent(scope.serverId, design.serverId)) throw unavailable();
        const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
        try { return await run(account); }
        finally { account.dispose(); }
    };
    const path = (design: DesignAddress, number?: number) =>
        `${designBuildsPath(design.artifactId)}${number === undefined ? '' : `/${number}`}`;
    const readData = async (account: LazyActionAccountContext, design: DesignAddress, number?: number, readOptions?: Readonly<{ includeDecisions?: boolean; includeLaterBuilds?: boolean }>) => {
        const resource = path(design, number);
        return readBuildResponse(await account.request(readOptions?.includeDecisions ? `${resource}?includeDecisions=${readOptions.includeLaterBuilds ? 'withLaterBuilds' : 'true'}` : resource,
            { signal }, { includeAuth: true }));
    };
    const openParent = async (account: LazyActionAccountContext, design: DesignAddress) => {
        const parent = await account.readArtifactContent(design.artifactId, { includeAssociatedContentOpener: true });
        if (!parent?.openAssociatedContent) throw unavailable();
        return { artifact: parent.artifact, open: parent.openAssociatedContent };
    };
    const savePicked: NonNullable<DesignBuilds['savePicked']> = ({ design, requestId, images, manifest }) => withAccount(design, async account => {
        const parent = await account.readArtifactContent(design.artifactId, { includeAssociatedContentOpener: true });
        if (!parent?.sealAssociatedContent || !parent.sealAssociatedBinary) throw unavailable();
        const seal = parent.sealAssociatedBinary;
        const t = parent.storageMode === 'plain' ? 'plain' : 'encrypted';
        const segments: BinaryUploadSegmentV1[] = [];
        const blobs: Array<{ blobId: string; upload?: { t: typeof t; storedSizeBytes: number } }> = [];
        const pictures = await Promise.all(images.map(async image => {
            if (!('bytes' in image)) return image;
            const { bytes, ...picture } = image;
            return { ...picture, blobId: randomUUID(), sizeBytes: bytes.length, sha256: hashBinaryContent(bytes) };
        }));
        const included = new Set<string>();
        for (const [index, image] of images.entries()) {
            const { blobId } = pictures[index]!;
            if (included.has(blobId)) continue;
            included.add(blobId);
            if (!('bytes' in image)) {
                blobs.push({ blobId });
                continue;
            }
            const bytes = await seal(image.bytes);
            segments.push({ bytes, storedSizeBytes: bytes.length });
            blobs.push({ blobId, upload: { t, storedSizeBytes: bytes.length } });
        }
        const metadata = ArtifactDesignBuildUploadV1Schema.parse({
            requestId, blobs, manifest: await parent.sealAssociatedContent(manifest({ kind: 'person', accountId: scope.accountId }, pictures)),
        });
        const upload = await createBinaryUploadBody(iterateBinaryUploadFrameV1(metadata, segments), { signal });
        try {
            const response = await account.request(path(design), {
                method: 'POST', headers: { 'Content-Type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 }, body: upload.body, signal,
            }, { includeAuth: true });
            return ArtifactDesignBuildNumberResultV1Schema.parse(await readBuildResponse(response));
        } finally { await upload.dispose(); }
    });
    return {
        ...(presentDesignPicturePress ? { savePicked } : {}),
        newestNumber: design => withAccount(design, async account => {
            const { builds, newestBuildNumber } = await readPluginSurfaceDesignBuildSummaries(account, design.artifactId, signal, 'newest');
            return newestBuildNumber ?? builds[0]?.number;
        }),
        list: design => withAccount(design, async account => {
            const { builds } = ArtifactDesignBuildListV1Schema.parse(await readData(account, design));
            if (!builds.length) return [];
            const { open } = await openParent(account, design);
            return Promise.all(builds.map(async build => ({ ...build, manifest: await open(build.manifest) })));
        }),
        readPicture: (design, reference) => withAccount(design, async account => {
            const { artifact } = await openParent(account, design);
            return account.readArtifactBinary(design.artifactId, reference, signal, artifact);
        }),
        read: (design, number, selectPicture, options) => withAccount(design, async account => {
            const stored = ArtifactDesignBuildStoredV1Schema.parse(
                await readData(account, design, number, options));
            const { artifact, open } = await openParent(account, design);
            const manifest = await open(stored.manifest);
            const build = { number: stored.number, createdAt: stored.createdAt, bytes: stored.bytes, manifest };
            if (!selectPicture) return { ...build, ...await openArtifactDesignBuildDecisionData(stored, async content => {
                try { return await open(content); }
                catch (error) {
                    if (error instanceof Error && 'code' in error && error.code === 'content_unavailable') return undefined;
                    throw error;
                }
            }) };
            const picture = await account.readArtifactBinary(design.artifactId, selectPicture(manifest), signal, artifact);
            return { ...build, picture };
        }),
        putDecisions: ({ design, number, expectedVersion, decisions }) => withAccount(design, async account => {
            const parent = await account.readArtifactContent(design.artifactId, { includeAssociatedContentOpener: true });
            if (!parent?.sealAssociatedContent) throw unavailable();
            const body = ArtifactDesignBuildDecisionWriteV1Schema.parse({
                expectedVersion, decisions: await parent.sealAssociatedContent(decisions),
            });
            const response = await account.request(`${path(design, number)}/decisions`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
            }, { includeAuth: true });
            await readBuildResponse(response);
        }),
        delete: (design, number) => withAccount(design, async account => {
            const response = await account.request(path(design, number), { method: 'DELETE', signal }, { includeAuth: true });
            return ArtifactDesignBuildNumberResultV1Schema.parse(await readBuildResponse(response));
        }),
    };
}
