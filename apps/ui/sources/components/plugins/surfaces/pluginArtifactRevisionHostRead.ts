import { createPluginUiResourceStore, type PluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { ArtifactRevisionV1Schema } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { isArtifactWakeAwaitingClassifiedFeed, subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

import { readPluginSurfaceDesignBuildSummaries } from './pluginSurfaceDesignBuildsService';

async function readRevision(account: LazyActionAccountContext, artifactId: string, signal: AbortSignal | undefined, includeContentAvailability?: true) {
    const artifact = await account.readArtifactHeader(artifactId, { signal, fresh: true });
    if (!artifact) {
        throw Object.assign(new Error('Artifact revision is unavailable'), { code: 'plugin_resource_not_found', retryable: false });
    }
    const revision = ArtifactRevisionV1Schema.parse({ headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion });
    return includeContentAvailability ? { ...revision, contentAvailable: artifact.isDecrypted } : revision;
}

/** Observes metadata of an admitted Artifact and its saved Builds. */
export function createPluginArtifactRevisionHostReadStore({ lifetime }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
}>): PluginUiResourceStore {
    const artifactInput = (resource: Parameters<PluginUiResourceStore['getEntry']>[0]) => {
        if (typeof resource === 'string' || !('hostRead' in resource) || resource.hostRead !== 'artifact.get') {
            throw Object.assign(new Error('Unsupported Artifact revision read'), { code: 'unsupported_method', retryable: false });
        }
        return resource.input;
    };
    return createPluginUiResourceStore({ accountLifetime: lifetime, client: {
        skipInitialReadOnLiveWatch: resource => 'includeDesignBuilds' in artifactInput(resource),
        async readResource(resource, options) {
            const demand = artifactInput(resource);
            const { artifactId } = demand;
            const signal = options?.signal;
            const account = await captureLazyActionAccountContext(lifetime.scope.serverId, signal, undefined, lifetime.scope);
            try {
                const value = 'includeDesignBuilds' in demand
                    ? await readPluginSurfaceDesignBuildSummaries(account, artifactId, signal)
                    : await readRevision(account, artifactId, signal, demand.includeContentAvailability);
                const bytes = new TextEncoder().encode(JSON.stringify(value));
                return { contentType: 'application/json', bytes, digest: computePluginUiArtifactSha256DigestV1(bytes) };
            } finally { account.dispose(); }
        },
        async watchResource(resource, listener, options) {
            const { artifactId } = artifactInput(resource);
            const signal = options?.signal;
            if (signal?.aborted) return { dispose() {} };
            const unsubscribe = subscribeHomeAccountChange(event => {
                if (event.changeKinds && !event.changeKinds.includes('artifact')) return;
                if (event.entityIds && !event.entityIds.includes(artifactId)) return;
                if (isArtifactWakeAwaitingClassifiedFeed(event)) return;
                listener({ kind: 'invalidated' });
            }, { serverIds: [lifetime.scope.serverId], includeCatchUpPending: 'recovery' });
            const dispose = () => { unsubscribe(); signal?.removeEventListener('abort', dispose); };
            signal?.addEventListener('abort', dispose, { once: true });
            return { dispose };
        },
    } });
}
