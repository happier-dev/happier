import { readDeploymentActivityPageV1, type DeploymentHistoryOperationReadersV1 } from '@happier-dev/deployments';
import { DeploymentReceiptHistoryV1Schema } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentActivityQueryV1 } from '@happier-dev/protocol/deployments/deploymentActivityPageV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getActionOperation, listActionOperations } from '@/sync/ops/actionOperations';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { storage } from '@/sync/domains/state/storageStore';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { resolveMachineReachability } from '@/sync/domains/machines/reachability/machineReachability';
import { createDeploymentReadTransport } from './deploymentReadTransport';

export function createDeploymentActivityOperationReaders(
    lifetime: ServerAccountScopeLifetime, signal: AbortSignal,
): DeploymentHistoryOperationReadersV1 {
    const { scope } = lifetime;
    return {
        async listOperations(machineId, cursor, filters) {
            const machine = resolveServerScopedMachine(storage.getState(), scope.serverId, machineId);
            // A sleeping Computer cannot serve its own retained operations.
            if (machine && resolveMachineReachability(scope, machine) === 'unreachable') {
                throw Object.assign(new Error('machine_rpc_unavailable'), { code: 'machine_rpc_unavailable' });
            }
            return listActionOperations({ ...scope, machineId, request: { cursor, ...filters },
                requireCurrentDomainFacts: true, signal });
        },
        async readOperation(machineId, operationId) {
            const result = await getActionOperation({ ...scope, machineId, operationId, requireCurrentDomainFacts: true, signal });
            return result.kind === 'found' ? result.operation : null;
        },
    };
}

/** One finite history read for Services, Project and Machine; presentation owns its existing push demand.
 * machineIds is the mounted host's authenticated Machine inventory, never another discovery registry. */
export async function readDeploymentActivityPage(lifetime: ServerAccountScopeLifetime,
    query: DeploymentActivityQueryV1, machineIds: readonly string[], options: Readonly<{ signal?: AbortSignal }>) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    options.signal?.addEventListener('abort', cancel, { once: true });
    if (options.signal?.aborted) cancel();
    const retirement = lifetime.onRetire(cancel);
    const readOptions = { signal: controller.signal };
    const transport = createDeploymentReadTransport(lifetime);
    const scope = { ...lifetime.scope, projectSourceId: query.projectSourceId };
    const unwrap = <T>(result: { ok: true; value: T } | { ok: false; failure: { code: string } }): T => {
        if (!result.ok) throw Object.assign(new Error(result.failure.code), { code: result.failure.code });
        return result.value;
    };
    try {
        if (!lifetime.isCurrent()) throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
        const page = await readDeploymentActivityPageV1({ scope, query, machineIds, signal: controller.signal, owners: {
            async listEnvironments(cursor) {
                return unwrap(await transport.listEnvironmentHeaders(scope,
                    { cursor, ...(query.environmentId ? { environmentIds: [query.environmentId] } : {}) }, readOptions));
            },
            async listReceipts(environmentId, cursor, filters) {
                return DeploymentReceiptHistoryV1Schema.parse(unwrap(await transport.listHistory(scope, environmentId,
                    { cursor, ...filters, headersOnly: true }, readOptions)));
            },
            async readReceiptHeader(environmentId, deploymentId) {
                const result = await transport.readReceiptHeader(scope, environmentId, deploymentId, readOptions);
                if (!result.ok && result.failure.code === 'deployment_unavailable') return null;
                return unwrap(result);
            },
            async listReceiptHeadersBatch(environmentIds, filters) {
                return unwrap(await transport.listReceiptHeadersBatch(scope,
                    { environmentIds: [...environmentIds], ...filters }, readOptions));
            },
            async openReceipts(receipts) {
                return DeploymentReceiptHistoryV1Schema.parse(unwrap(await transport.openReceiptHeaders(scope, receipts, readOptions)));
            },
            listOperations: createDeploymentActivityOperationReaders(lifetime, controller.signal).listOperations,
        } });
        controller.signal.throwIfAborted();
        if (!lifetime.isCurrent()) throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
        // Activity and Details consume the same projection, including a cold history read
        // whose requester operation never arrived through the custodian's push stream.
        actionOperationStore.mergeSnapshots({ serverId: lifetime.scope.serverId,
            snapshots: page.items.flatMap(item => item.kind === 'operation' ? [item.operation] : []) });
        return page;
    } finally {
        retirement.dispose();
        options.signal?.removeEventListener('abort', cancel);
    }
}
