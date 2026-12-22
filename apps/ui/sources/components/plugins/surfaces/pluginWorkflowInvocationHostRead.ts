import { createPluginUiResourceStore, type PluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import type { WorkflowInvocationListResultV1 } from '@happier-dev/protocol/workflows/actionsV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

export function createPluginWorkflowInvocationHostReadStore({ lifetime }: {
    lifetime: ServerAccountScopeLifetime;
}): PluginUiResourceStore {
    function runIdFor(resource: Parameters<PluginUiResourceStore['getEntry']>[0]) {
        if (typeof resource === 'string' || !('hostRead' in resource) || resource.hostRead !== 'workflow.run.invocations.list') {
            throw Object.assign(new Error('Unsupported Workflow invocation host read'), { code: 'unsupported_method', retryable: false });
        }
        return resource.input.runId;
    }

    return createPluginUiResourceStore({ accountLifetime: lifetime, client: {
        skipInitialReadOnLiveWatch: true,
        async readResource(reference, options) {
            const runId = runIdFor(reference);
            const { refreshWorkflowRunInvocationHistory } = await import('@/sync/domains/workflows/workflowInvocationReads');
            const { storage } = await import('@/sync/domains/state/storageStore');
            const { selectWorkflowInvocationCurrentOpened, workflowRunStoreKey } = await import('@/sync/store/domains/workflowRuns');
            const signal = options?.signal ?? new AbortController().signal;
            signal.throwIfAborted();
            await refreshWorkflowRunInvocationHistory({ runId, accountLifetime: lifetime, includeContent: true, signal });
            signal.throwIfAborted();
            const known = storage.getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runId, lifetime.scope)];
            const invocationDetails = known?.history.invocationIds.flatMap(id => {
                const opened = selectWorkflowInvocationCurrentOpened(known, id);
                return opened ? [opened] : [];
            }) ?? [];
            const result: WorkflowInvocationListResultV1 = {
                invocations: invocationDetails.map(detail => detail.index),
                invocationDetails,
                parentRevision: known?.history.parentRevision ?? 0,
            };
            const bytes = new TextEncoder().encode(JSON.stringify(result));
            return { contentType: 'application/json', bytes, digest: computePluginUiArtifactSha256DigestV1(bytes) };
        },
        async watchResource(reference, listener, options) {
            const runId = runIdFor(reference);
            const { subscribeVisibleWorkflowRunListInvalidation } = await import('@/sync/domains/workflows/workflowRunListInvalidation');
            const signal = options?.signal;
            if (signal?.aborted || !lifetime.isCurrent()) return { dispose() {} };
            const unsubscribe = subscribeVisibleWorkflowRunListInvalidation({
                lifetime, runId,
                isVisibleWindowLoaded: () => true,
                invalidate: () => listener({ kind: 'invalidated' }),
            });
            const dispose = () => {
                unsubscribe();
                signal?.removeEventListener('abort', dispose);
            };
            signal?.addEventListener('abort', dispose, { once: true });
            return { dispose };
        },
    } });
}
