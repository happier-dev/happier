import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { ArtifactDesignBuildListV1Schema, ArtifactDesignBuildNumberResultV1Schema,
    ArtifactDesignBuildStoredV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildV1';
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
        `/v1/artifacts/${encodeURIComponent(design.artifactId)}/design-builds${number === undefined ? '' : `/${number}`}`;
    const readData = async (account: LazyActionAccountContext, design: DesignAddress, number?: number) =>
        readBuildResponse(await account.request(path(design, number), { signal }, { includeAuth: true }));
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
        read: (design, number, selectPicture) => withAccount(design, async account => {
            const stored = ArtifactDesignBuildStoredV1Schema.parse(await readData(account, design, number));
            const { artifact, open } = await openParent(account, design);
            const manifest = await open(stored.manifest);
            if (!selectPicture) return { ...stored, manifest };
            const picture = await account.readArtifactBinary(design.artifactId, selectPicture(manifest), signal, artifact);
            return { ...stored, manifest, picture };
        }),
        delete: (design, number) => withAccount(design, async account => {
            const response = await account.request(path(design, number), { method: 'DELETE', signal }, { includeAuth: true });
            return ArtifactDesignBuildNumberResultV1Schema.parse(await readBuildResponse(response));
        }),
    };
}
