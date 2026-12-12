import {
    DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1,
    DeploymentActionFailureV1Schema,
    DeploymentReceiptReadBatchInputV1Schema,
    DeploymentReceiptReadBatchResultV1Schema,
    type DeploymentReceiptReadBatchInputV1,
    type DeploymentReceiptReadBatchItemV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { requestHomeDomain } from '@/sync/api/home/homeServerActionTransport';
import { homeDomainFailureCode } from '@/sync/api/home/homeDomainActions';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

export type ReadDeploymentReceiptsBatchParams = Readonly<
    Omit<DeploymentReceiptReadBatchInputV1, 'serverId'> & {
        account: LazyActionAccountContext;
        signal?: AbortSignal;
    }
>;

export type ReadDeploymentReceiptsBatchResult =
    | Readonly<{ ok: true; results: readonly DeploymentReceiptReadBatchItemV1[] }>
    | Readonly<{ ok: false; error: string }>;

const deploymentDomainErrorCodeSchema = {
    safeParse: (value: unknown) => {
        if (typeof value !== 'string') return { success: false as const };
        const parsed = DeploymentActionFailureV1Schema.safeParse({ ok: false, error: value });
        return parsed.success ? { success: true as const, data: parsed.data.error } : { success: false as const };
    },
};

export async function readDeploymentReceiptsBatch(
    params: ReadDeploymentReceiptsBatchParams,
): Promise<ReadDeploymentReceiptsBatchResult> {
    const { account, signal, environmentIds: rawEnvironmentIds, ...filters } = params;
    const environmentIds = [...new Set(rawEnvironmentIds)];
    if (environmentIds.length === 0) return { ok: true, results: [] };

    const serverId = account.serverIdentityId ?? account.serverId;
    const input = DeploymentReceiptReadBatchInputV1Schema.parse({
        serverId,
        environmentIds,
        ...filters,
    });

    const answer = await requestHomeDomain({
        scope: account.accountLifetime.scope,
        requestAuthority: account,
        path: DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1,
        method: 'POST',
        effect: 'read',
        schema: DeploymentReceiptReadBatchResultV1Schema,
        errorSchema: deploymentDomainErrorCodeSchema,
        input,
        signal,
    });

    if (answer.ok) {
        if (!answer.value.ok) return { ok: false, error: answer.value.error };
        const requested = new Set(environmentIds);
        for (const entry of answer.value.results) {
            if (!requested.has(entry.environmentId)
                || entry.items.some(row => row.environmentId !== entry.environmentId)) {
                return { ok: false, error: 'deployment_invalid' };
            }
        }
        return { ok: true, results: answer.value.results };
    }

    return { ok: false, error: homeDomainFailureCode(answer.failure) };
}
