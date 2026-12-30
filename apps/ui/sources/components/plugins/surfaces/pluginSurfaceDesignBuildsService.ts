import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { ArtifactDesignBuildDecisionWriteV1Schema, ArtifactDesignBuildListV1Schema, ArtifactDesignBuildNumberResultV1Schema,
    ArtifactDesignBuildStoredV1Schema, ArtifactDesignBuildSummariesV1Schema, openArtifactDesignBuildDecisionData } from '@happier-dev/protocol/artifacts/artifactDesignBuildV1';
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

export async function readPluginSurfaceDesignBuildSummaries(account: LazyActionAccountContext, artifactId: string, signal?: AbortSignal) {
    const response = await account.request(`${designBuildsPath(artifactId)}/summaries`, { signal }, { includeAuth: true });
    return ArtifactDesignBuildSummariesV1Schema.parse(await readBuildResponse(response));
}

export function createPluginSurfaceDesignBuildsService(
    scope: AccountSettingsScope,
    signal: AbortSignal,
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
    return {
        list: design => withAccount(design, async account => {
            const { builds } = ArtifactDesignBuildListV1Schema.parse(await readData(account, design));
            if (!builds.length) return [];
            const { open } = await openParent(account, design);
            return Promise.all(builds.map(async build => ({ ...build, manifest: await open(build.manifest) })));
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
