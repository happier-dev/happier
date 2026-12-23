import { createPluginUiResourceStore, type PluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import type { PluginUiActionOperationHostReadResultV1, PluginUiHostReadReferenceV1 } from '@happier-dev/protocol/plugins/ui/client';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createPluginArtifactRevisionHostReadStore } from './pluginArtifactRevisionHostRead';
import { createPluginWorkflowInvocationHostReadStore } from './pluginWorkflowInvocationHostRead';
import { createPluginDiscussionHostReadStore, createPluginDiscussionListHostReadStore } from './pluginDiscussionHostRead';
import { createPluginReviewDetailHostReadStore } from './pluginReviewDetailHostRead';
import { createPluginReviewFindingsHostReadStore } from './pluginReviewFindingsHostRead';
import { createPluginManagedMachineInventoryHostReadStore } from './pluginManagedMachineInventoryHostRead';
import { createPluginDeploymentCollectionHostReadStore } from './pluginDeploymentCollectionHostRead';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { actionOperationSelectors } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { ActionOperationAddressV1Schema, ActionOperationListActionInputV1Schema } from '@happier-dev/protocol/actions/specs/actionOperations';
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';

/** The Account owner resolves an admitted request; authored input never supplies its Machine. */
function readAccountPluginOperationRequestSnapshot(lifetime: ServerAccountScopeLifetime,
    request: Readonly<{ actionId: string; requestId: string }>) {
    if (!lifetime.isCurrent()) return null;
    const snapshot = actionOperationSelectors.selectSnapshotByRequestId(actionOperationStore.getSnapshot(),
        request.requestId, lifetime.scope.serverId, lifetime.scope.accountId);
    return snapshot?.actionId === request.actionId ? snapshot : null;
}

/** Observe first publication through the existing request owner; a mounted Machine is not its target. */
export function awaitAccountPluginOperationRequestSnapshot(lifetime: ServerAccountScopeLifetime,
    request: Readonly<{ actionId: string; requestId: string }>, signal: AbortSignal) {
    return new Promise<NonNullable<ReturnType<typeof readAccountPluginOperationRequestSnapshot>>>((resolve, reject) => {
        let releaseRequest = () => {};
        let releaseRetirement = () => {};
        const cleanup = () => { releaseRequest(); releaseRetirement(); signal.removeEventListener('abort', abort); };
        const abort = () => { cleanup(); reject(Object.assign(new Error('Operation observer retired'), { code: 'plugin_surface_retired' })); };
        const read = () => {
            if (!lifetime.isCurrent() || signal.aborted) { abort(); return; }
            const snapshot = readAccountPluginOperationRequestSnapshot(lifetime, request);
            if (snapshot) { cleanup(); resolve(snapshot); }
        };
        releaseRequest = actionOperationStore.subscribeRequest({ ...lifetime.scope, requestId: request.requestId }, read);
        const retirement = lifetime.onRetire(abort);
        releaseRetirement = () => retirement.dispose();
        signal.addEventListener('abort', abort, { once: true });
        read();
    });
}

function createOperationHostReadStore({ lifetime: accountLifetime }: Readonly<{ lifetime: ServerAccountScopeLifetime }>): PluginUiResourceStore {
    const readOperationHostAddress = (reference: Parameters<PluginUiResourceStore['getEntry']>[0]) => {
        if (typeof reference === 'string' || !('hostRead' in reference) || reference.hostRead !== 'action.operations.get') {
            throw Object.assign(new Error('Unsupported operation host read'), { code: 'unsupported_method', retryable: false });
        }
        const address = reference.input && typeof reference.input === 'object' && 'requestIdentity' in reference.input
            ? ActionOperationListActionInputV1Schema.parse(reference.input)
            : ActionOperationAddressV1Schema.parse(reference.input);
        if (!accountLifetime.isCurrent() || !areServerProfileIdentifiersEquivalent(address.serverId, accountLifetime.scope.serverId)) {
            throw Object.assign(new Error('Operation Account is unavailable'), { code: 'plugin_resource_unavailable', retryable: false });
        }
        return address;
    };
    const readOperationHostProjection = (address: ReturnType<typeof readOperationHostAddress>) => {
        const { serverId, machineId } = address;
        const { accountId } = accountLifetime.scope;
        const state = actionOperationStore.getSnapshot();
        let operationId: string;
        if ('operationId' in address) {
            operationId = address.operationId;
        } else {
            const request = address.requestIdentity;
            if (!request) return null;
            const snapshot = readAccountPluginOperationRequestSnapshot(accountLifetime, request);
            if (!snapshot || snapshot.actionId !== request.actionId) return null;
            operationId = snapshot.operationId;
        }
        const projection = actionOperationSelectors.selectById(state, { serverId, operationId });
        return projection?.snapshot.scope.accountId === accountId
            && (!('operationId' in address) || projection.snapshot.scope.machineId === machineId)
            ? projection : null;
    };
    return createPluginUiResourceStore({ accountLifetime, client: {
        async readResource(reference) {
            const projection = readOperationHostProjection(readOperationHostAddress(reference));
            const result = { operation: projection?.snapshot ?? null,
                observation: projection?.observation ?? 'unavailable' } satisfies PluginUiActionOperationHostReadResultV1;
            const bytes = new TextEncoder().encode(JSON.stringify(result));
            return { contentType: 'application/json', bytes, digest: computePluginUiArtifactSha256DigestV1(bytes) };
        },
        async watchResource(reference, listener, options) {
            const address = readOperationHostAddress(reference);
            let previous = readOperationHostProjection(address);
            const onChange = () => {
                if (!accountLifetime.isCurrent() || options?.signal?.aborted) return;
                const next = readOperationHostProjection(address);
                if (next?.snapshot === previous?.snapshot && next?.observation === previous?.observation) return;
                previous = next;
                listener({ kind: 'invalidated' });
            };
            const request = 'requestIdentity' in address ? address.requestIdentity : undefined;
            const unwatch = request
                ? actionOperationStore.subscribeRequest({ serverId: address.serverId, accountId: accountLifetime.scope.accountId,
                    requestId: request.requestId }, onChange)
                : actionOperationStore.subscribe(onChange);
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
    'artifact.get': createPluginArtifactRevisionHostReadStore,
    'discussion.get': createPluginDiscussionHostReadStore,
    'discussion.list': createPluginDiscussionListHostReadStore,
    'workflow.run.invocations.list': createPluginWorkflowInvocationHostReadStore,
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
