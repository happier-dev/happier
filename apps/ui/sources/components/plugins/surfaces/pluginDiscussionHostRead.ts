import { createPluginUiResourceStore, type PluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { watchMountedDiscussions } from '@/sync/domains/discussions/discussionChangeWatch';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { DiscussionRepository } from '@/sync/ops/discussions/discussionRepository';

export async function resolvePluginDiscussionRepository(lifetime: ServerAccountScopeLifetime): Promise<DiscussionRepository> {
    // The Action client reaches plugin composition, so resolve it on demand.
    const { getDiscussionRepository, readRegisteredDiscussionRepository } = await import('@/sync/ops/discussions/discussionRepositoryRegistry');
    const existing = readRegisteredDiscussionRepository(lifetime.scope, lifetime.scope);
    if (existing) return existing;
    const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
    return getDiscussionRepository({ scope: lifetime.scope, address: lifetime.scope,
        accountLifetime: lifetime,
        client: createDiscussionClient({ scope: lifetime.scope, availability: 'available' }) });
}

/** Content-free observation over the incumbent AccountChange and Resource owners. */
export function createPluginDiscussionHostReadStore(input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
}>): PluginUiResourceStore {
    const discussionIdFor = async (resource: Parameters<PluginUiResourceStore['getEntry']>[0]): Promise<string> => {
        if (typeof resource === 'string' || !('hostRead' in resource) || resource.hostRead !== 'discussion.get') {
            throw Object.assign(new Error('Unsupported Discussion host read'), { code: 'unsupported_method', retryable: false });
        }
        const { DiscussionGetInputV1Schema } = await import('@happier-dev/protocol/discussions/actions');
        return DiscussionGetInputV1Schema.parse(resource.input).discussionId;
    };
    return createPluginUiResourceStore({ accountLifetime: input.lifetime, client: {
        async readResource(resource, options) {
            const discussionId = await discussionIdFor(resource);
            const result = await (await resolvePluginDiscussionRepository(input.lifetime)).readSummaryObservation(discussionId, options?.signal);
            if (result.kind !== 'succeeded') {
                const code = result.kind === 'failed' ? result.errorCode : result.kind;
                throw Object.assign(new Error(code), {
                    code: code === 'discussion_not_found' ? 'plugin_resource_not_found' : code,
                    retryable: false,
                });
            }
            const bytes = new TextEncoder().encode(JSON.stringify(result.value));
            return { contentType: 'application/json', bytes, digest: computePluginUiArtifactSha256DigestV1(bytes) };
        },
        async watchResource(resource, listener, options) {
            const discussionId = await discussionIdFor(resource);
            const owner = await resolvePluginDiscussionRepository(input.lifetime);
            const unmount = owner.mount({ discussionId, projection: 'summary' });
            const unwatch = owner.subscribeSummaryObservation(discussionId, messageSeqs => {
                if (input.lifetime.isCurrent()) listener({ kind: 'invalidated', ...(messageSeqs ? { messageSeqs } : {}) });
            });
            const dispose = () => {
                unwatch();
                unmount();
                options?.signal?.removeEventListener('abort', dispose);
            };
            options?.signal?.addEventListener('abort', dispose, { once: true });
            if (options?.signal?.aborted) dispose();
            return { dispose };
        },
    } });
}

/** Says that this Account's Discussions changed, so a list can be read again. Content stays with `discussion.list`. */
export function createPluginDiscussionListHostReadStore(input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
}>): PluginUiResourceStore {
    let revision = 0;
    return createPluginUiResourceStore({ accountLifetime: input.lifetime, client: {
        async readResource() {
            const bytes = new TextEncoder().encode(JSON.stringify({ revision }));
            return { contentType: 'application/json', bytes, digest: computePluginUiArtifactSha256DigestV1(bytes) };
        },
        async watchResource(_resource, listener, options) {
            const changed = () => {
                if (!input.lifetime.isCurrent()) return;
                revision += 1;
                listener({ kind: 'invalidated' });
            };
            const watch = watchMountedDiscussions({ scope: input.lifetime.scope, address: input.lifetime.scope,
                onInvalidated: (discussionIds, _revisions, readStateOnlyIds) => {
                    if (discussionIds.some(id => !readStateOnlyIds?.has(id))) changed();
                },
                onSnapshotInvalidated: changed,
            });
            const dispose = () => {
                watch.dispose();
                options?.signal?.removeEventListener('abort', dispose);
            };
            options?.signal?.addEventListener('abort', dispose, { once: true });
            if (options?.signal?.aborted) dispose();
            return { dispose };
        },
    } });
}
