import {
    DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1,
    DeploymentActionFailureV1Schema,
    DeploymentReceiptReadBatchInputV1Schema,
    DeploymentReceiptReadBatchResultV1Schema,
    DeploymentReceiptListResultV1Schema,
    decodeDeploymentReceiptHistoryPageV1,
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

function buildFallbackQuery(
    serverId: string,
    input: Omit<DeploymentReceiptReadBatchInputV1, 'serverId' | 'environmentIds'>,
): string {
    const params = new URLSearchParams({ serverId });
    if (input.limitPerEnvironment !== undefined) params.set('limit', String(input.limitPerEnvironment));
    if (input.state !== undefined) params.set('state', input.state);
    if (input.actorAccountId !== undefined) params.set('actorAccountId', input.actorAccountId);
    if (input.requestedAtFromMs !== undefined) params.set('requestedAtFromMs', String(input.requestedAtFromMs));
    if (input.requestedAtToMs !== undefined) params.set('requestedAtToMs', String(input.requestedAtToMs));
    if (input.operation !== undefined) params.set('operation', input.operation);
    if (input.orderBy !== undefined) params.set('orderBy', input.orderBy);
    if (input.inProgressOnly) params.set('inProgressOnly', 'true');
    if (input.attemptsOnly) params.set('attemptsOnly', 'true');
    return params.toString();
}

/**
 * Batch-reads newest-first Deployment receipt headers across multiple Environments in one HTTP POST.
 * Falls back cleanly to per-Environment GET when an older server returns HTTP 404 without a domain error body.
 */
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

    // Older server compatibility: HTTP 404 with no deployment domain error code (or generic route not_found)
    // means the batch route is not present.
    if (answer.failure.httpStatus === 404 && (answer.failure.code === null || answer.failure.code === 'not_found')) {
        const queryString = buildFallbackQuery(serverId, filters);
        // Bound per-origin concurrency to standard HTTP/1.1 connection limits so legacy servers are not saturated.
        const fallbackConcurrency = Math.min(6, environmentIds.length);
        const ordered: Array<DeploymentReceiptReadBatchItemV1 | null> = new Array(environmentIds.length).fill(null);
        const fallbackAbort = new AbortController();
        const onCallerAbort = () => fallbackAbort.abort(signal?.reason);
        if (signal?.aborted) {
            fallbackAbort.abort(signal.reason);
        } else {
            signal?.addEventListener('abort', onCallerAbort, { once: true });
        }
        let nextIndex = 0;
        let fatalError: string | null = null;
        let fatalIndex = Number.POSITIVE_INFINITY;

        const recordFatalError = (index: number, error: string) => {
            if (index < fatalIndex) {
                fatalIndex = index;
                fatalError = error;
            }
            if (!fallbackAbort.signal.aborted) fallbackAbort.abort();
        };

        try {
            const workers = Array.from({ length: fallbackConcurrency }, async () => {
                while (nextIndex < environmentIds.length) {
                    if (fatalError !== null || fallbackAbort.signal.aborted) break;
                    const index = nextIndex;
                    nextIndex += 1;
                    const environmentId = environmentIds[index]!;
                    signal?.throwIfAborted();
                    const single = await requestHomeDomain({
                        scope: account.accountLifetime.scope,
                        requestAuthority: account,
                        path: `/v1/deployments/environments/${encodeURIComponent(environmentId)}/deployments?${queryString}`,
                        method: 'GET',
                        effect: 'read',
                        schema: DeploymentReceiptListResultV1Schema,
                        errorSchema: deploymentDomainErrorCodeSchema,
                        input: undefined,
                        signal: fallbackAbort.signal,
                    });
                    if (fallbackAbort.signal.aborted && !signal?.aborted) break;
                    if (!single.ok) {
                        if (single.failure.code === 'deployment_unavailable' || single.failure.httpStatus === 404) {
                            continue;
                        }
                        recordFatalError(index, homeDomainFailureCode(single.failure));
                        break;
                    }
                    const page = decodeDeploymentReceiptHistoryPageV1(single.value, environmentId);
                    if (!page.ok) {
                        if (page.error === 'deployment_unavailable') continue;
                        recordFatalError(index, page.error);
                        break;
                    }
                    ordered[index] = {
                        environmentId,
                        items: page.items,
                        nextCursor: page.nextCursor,
                    };
                }
            });
            await Promise.all(workers);
        } finally {
            signal?.removeEventListener('abort', onCallerAbort);
        }
        signal?.throwIfAborted();
        if (fatalError !== null) return { ok: false, error: fatalError };
        return {
            ok: true,
            results: ordered.filter((entry): entry is DeploymentReceiptReadBatchItemV1 => entry !== null),
        };
    }

    return { ok: false, error: homeDomainFailureCode(answer.failure) };
}
