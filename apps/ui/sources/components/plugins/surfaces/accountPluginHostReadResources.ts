import { createPluginUiResourceStore, type PluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import type { PluginUiActionOperationHostReadResultV1, PluginUiHostReadReferenceV1 } from '@happier-dev/protocol/plugins/ui/client';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createPluginDiscussionHostReadStore } from './pluginDiscussionHostRead';
import { createPluginReviewDetailHostReadStore } from './pluginReviewDetailHostRead';
import { createPluginReviewFindingsHostReadStore } from './pluginReviewFindingsHostRead';
import { createPluginManagedMachineInventoryHostReadStore } from './pluginManagedMachineInventoryHostRead';
import { createPluginDeploymentCollectionHostReadStore } from './pluginDeploymentCollectionHostRead';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { actionOperationSelectors } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { ActionOperationAddressV1Schema } from '@happier-dev/protocol/actions/specs/actionOperations';
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';

function createOperationHostReadStore({ lifetime: accountLifetime }: Readonly<{ lifetime: ServerAccountScopeLifetime }>): PluginUiResourceStore {
    const readOperationHostProjection = (reference: Parameters<PluginUiResourceStore['getEntry']>[0]) => {
        if (typeof reference === 'string' || !('hostRead' in reference) || reference.hostRead !== 'action.operations.get') {
            throw Object.assign(new Error('Unsupported operation host read'), { code: 'unsupported_method', retryable: false });
        }
        const address = ActionOperationAddressV1Schema.parse(reference.input);
        if (!accountLifetime.isCurrent() || !areServerProfileIdentifiersEquivalent(address.serverId, accountLifetime.scope.serverId)) {
            throw Object.assign(new Error('Operation Account is unavailable'), { code: 'plugin_resource_unavailable', retryable: false });
        }
        const projection = actionOperationSelectors.selectById(actionOperationStore.getSnapshot(), address);
        return projection?.snapshot.scope.accountId === accountLifetime.scope.accountId
            && projection.snapshot.scope.machineId === address.machineId ? projection : null;
    };
    return createPluginUiResourceStore({ accountLifetime, client: {
        async readResource(reference) {
            const projection = readOperationHostProjection(reference);
            const result = { operation: projection?.snapshot ?? null,
                observation: projection?.observation ?? 'unavailable' } satisfies PluginUiActionOperationHostReadResultV1;
            const bytes = new TextEncoder().encode(JSON.stringify(result));
            return { contentType: 'application/json', bytes, digest: computePluginUiArtifactSha256DigestV1(bytes) };
        },
        async watchResource(reference, listener, options) {
            let previous = readOperationHostProjection(reference);
            const unwatch = actionOperationStore.subscribe(() => {
                if (!accountLifetime.isCurrent() || options?.signal?.aborted) return;
                const next = readOperationHostProjection(reference);
                if (next?.snapshot === previous?.snapshot && next?.observation === previous?.observation) return;
                previous = next;
                listener({ kind: 'invalidated' });
            });
            const dispose = () => { unwatch(); options?.signal?.removeEventListener('abort', dispose); };
            options?.signal?.addEventListener('abort', dispose, { once: true });
            if (options?.signal?.aborted) dispose();
            return { dispose };
        },
    } });
}

type HostReadKind = PluginUiHostReadReferenceV1['hostRead'];
type HostReadFactory = (input: Readonly<{ lifetime: ServerAccountScopeLifetime }>) => PluginUiResourceStore;
const factories: Readonly<Partial<Record<HostReadKind, HostReadFactory>>> = {
    'discussion.get': createPluginDiscussionHostReadStore,
    'review.get': createPluginReviewDetailHostReadStore,
    'reviews.comments.list': createPluginReviewFindingsHostReadStore,
    'machines.managed.list': createPluginManagedMachineInventoryHostReadStore,
    'deployments.environments.list': createPluginDeploymentCollectionHostReadStore,
    'action.operations.get': createOperationHostReadStore,
};
const accountStores = new WeakMap<ServerAccountScopeLifetime, Map<HostReadKind, PluginUiResourceStore>>();

/** Called only after the mounted caller has prepared the exact Action and input. */
export function getAccountPluginHostReadEntry(lifetime: ServerAccountScopeLifetime, reference: PluginUiHostReadReferenceV1) {
    const create = factories[reference.hostRead];
    if (!create) return undefined;
    const account = readServerAccountScopeOwnerLifetime(lifetime);
    if (!lifetime.isCurrent() || !account.isCurrent()) {
        throw Object.assign(new Error('Plugin Account authority retired'), { code: 'plugin_surface_retired' });
    }
    let stores = accountStores.get(account);
    if (!stores) {
        stores = new Map();
        accountStores.set(account, stores);
    }
    let store = stores.get(reference.hostRead);
    if (!store) {
        store = create({ lifetime: account });
        stores.set(reference.hostRead, store);
    }
    return store.getEntry(reference);
}
