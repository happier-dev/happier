import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentEnvironmentHeaderV1, DeploymentReceiptHeaderV1, DeploymentReceiptHistoryV1 } from '@happier-dev/deployments/contracts/v1';
import type { ActionOperationListV2Request, ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import type { DeploymentActivityItemV1, DeploymentActivityPageV1, DeploymentActivityQueryV1, DeploymentActivityCursorV1 } from '@happier-dev/protocol/deployments/deploymentActivityPageV1';
import type { DeploymentReadScopeV1 } from '../controller/deploymentReadControllerTypes.js';
import { DeploymentActivityQueryV1Schema } from '@happier-dev/protocol/deployments/deploymentActivityPageV1';
import { isDeploymentActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';

type Page<T> = Readonly<{ items: readonly T[]; nextCursor: string | null; coverage?: 'complete' | 'partial' }>;
type EnvironmentPage = Page<DeploymentEnvironmentHeaderV1> & Readonly<{
    currentDeployments?: readonly DeploymentReceiptHeaderV1[];
}>;
type Receipt = DeploymentReceiptHistoryV1['items'][number];
type ReceiptHeaderBatchItem = Readonly<{
    environmentId: string;
    items: readonly DeploymentReceiptHeaderV1[];
    nextCursor: string | null;
}>;
export type DeploymentActivityReadOwnersV1 = Readonly<{
    listEnvironments(cursor?: string): Promise<EnvironmentPage>;
    listReceipts(environmentId: string, cursor?: string,
        filters?: Pick<DeploymentActivityQueryV1, 'actorAccountId' | 'requestedAtFromMs' | 'requestedAtToMs'>): Promise<Page<Receipt>>;
    listReceiptHeadersBatch?(environmentIds: readonly string[],
        filters?: Pick<DeploymentActivityQueryV1, 'actorAccountId' | 'requestedAtFromMs' | 'requestedAtToMs'>
            & Readonly<{ limitPerEnvironment?: number }>): Promise<readonly ReceiptHeaderBatchItem[]>;
    openReceipts?(receipts: readonly DeploymentReceiptHeaderV1[]): Promise<Readonly<{
        items: readonly Receipt[];
        coverage?: 'complete' | 'partial';
    }>>;
    listOperations(machineId: string, cursor?: string,
        filters?: Pick<ActionOperationListV2Request, 'actorAccountId' | 'createdAtFromMs' | 'createdAtToMs'>): Promise<Page<ActionOperationSnapshotV1>>;
}>;
export type { DeploymentActivityItemV1, DeploymentActivityPageV1 } from '@happier-dev/protocol/deployments/deploymentActivityPageV1';
/** Receipts use their existing newest-request-first order; operation lists may be active-first.
 * No background work: the host invokes this read on demand or its existing typed push. */
export async function readDeploymentActivityPageV1(input: Readonly<{
    scope: DeploymentReadScopeV1; owners: DeploymentActivityReadOwnersV1;
    machineIds: readonly string[]; query: DeploymentActivityQueryV1; signal?: AbortSignal;
}>): Promise<DeploymentActivityPageV1> {
    const { scope, owners, signal } = input;
    const query = DeploymentActivityQueryV1Schema.parse(input.query);
    // Both owners use exclusive end times. Keep the cursor's millisecond for the Activity id tie-breaker.
    const end = query.cursor && Number.isFinite(new Date(query.cursor.requestedAtMs + 1).getTime())
        ? Math.min(query.requestedAtToMs ?? Infinity, query.cursor.requestedAtMs + 1)
        : query.requestedAtToMs;
    const receiptFilters = { actorAccountId: query.actorAccountId,
        // Mixed pages still need newer receipts to suppress their corresponding earlier operation.
        requestedAtFromMs: query.requestedAtFromMs, requestedAtToMs: query.kind === 'receipt' ? end : query.requestedAtToMs };
    const operationFilters = { actorAccountId: query.actorAccountId,
        createdAtFromMs: query.requestedAtFromMs, createdAtToMs: end };
    const items: DeploymentActivityItemV1[] = [];
    const unavailableSources: Array<DeploymentActivityPageV1['unavailableSources'][number]> = [];
    let partial = false;
    let more = false;
    const after = (row: DeploymentActivityCursorV1) => !query.cursor
        || row.requestedAtMs < query.cursor.requestedAtMs
        || row.requestedAtMs === query.cursor.requestedAtMs && row.id < query.cursor.id;
    const failed = (kind: 'environment' | 'machine', id: string, error: unknown) => {
        signal?.throwIfAborted();
        const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
            ? error.code : error instanceof Error ? error.name : 'Error';
        unavailableSources.push({ kind, id, code });
        partial = true;
    };
    const environments = new Map<string, DeploymentEnvironmentHeaderV1>();
    let environmentReadsDone = false;
    const representedOperations = new Set<string>();
    const candidateOperations: Array<Readonly<{
        row: Extract<DeploymentActivityItemV1, { kind: 'operation' }>;
        operation: ActionOperationSnapshotV1;
    }>> = [];
    signal?.throwIfAborted();
    const environmentReads = (async () => {
        try {
        let cursor: string | undefined;
        let hasCurrentDeploymentsSummary = query.environmentId === undefined;
        const currentDeploymentsByEnv = new Map<string, DeploymentReceiptHeaderV1>();
        do {
            signal?.throwIfAborted();
            // A failed discovery cannot claim an empty history: it propagates to the host read state.
            const page = await owners.listEnvironments(cursor);
            partial ||= page.coverage === 'partial';
            if (page.currentDeployments === undefined) {
                hasCurrentDeploymentsSummary = false;
            }
            for (const environment of page.items) {
                if ((scope.projectSourceId === undefined || environment.projectSourceId === scope.projectSourceId)
                    && (query.projectSourceId === undefined || environment.projectSourceId === query.projectSourceId)
                    && (query.environmentId === undefined || environment.id === query.environmentId)) environments.set(environment.id, environment);
            }
            if (page.currentDeployments) {
                for (const receipt of page.currentDeployments) {
                    if (environments.has(receipt.environmentId)) {
                        currentDeploymentsByEnv.set(receipt.environmentId, receipt);
                    }
                }
            }
            if (query.environmentId !== undefined && environments.has(query.environmentId)) break;
            cursor = page.nextCursor ?? undefined;
        } while (cursor);
        if (environments.size === 0) return;

        const consumeHeaderCandidates = async (candidates: DeploymentReceiptHeaderV1[]) => {
            if (query.kind === 'operation' || candidates.length === 0) return;
            candidates.sort((a, b) => b.requestedAtMs - a.requestedAtMs || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
            if (owners.openReceipts) {
                if (!query.machineId) {
                    if (candidates.length > query.limit) more = true;
                    const selected = candidates.slice(0, query.limit);
                    signal?.throwIfAborted();
                    const opened = await owners.openReceipts(selected);
                    partial ||= opened.coverage === 'partial';
                    for (const receipt of opened.items) {
                        const environment = environments.get(receipt.environmentId);
                        if (!environment) continue;
                        items.push({ id: `receipt:${receipt.id}`, requestedAtMs: receipt.requestedAtMs,
                            kind: 'receipt' as const, environment, receipt });
                    }
                } else {
                    const batchSize = Math.max(query.limit, 50);
                    let matched = 0;
                    for (let offset = 0; offset < candidates.length; offset += batchSize) {
                        signal?.throwIfAborted();
                        const chunk = candidates.slice(offset, offset + batchSize);
                        const opened = await owners.openReceipts(chunk);
                        partial ||= opened.coverage === 'partial';
                        for (const receipt of opened.items) {
                            const environment = environments.get(receipt.environmentId);
                            if (!environment) continue;
                            if (!receipt.machineIds) throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_content_unavailable', error: 'deployment_content_unavailable' });
                            if (!receipt.machineIds.includes(query.machineId)) continue;
                            if (matched === query.limit) { more = true; break; }
                            items.push({ id: `receipt:${receipt.id}`, requestedAtMs: receipt.requestedAtMs,
                                kind: 'receipt' as const, environment, receipt });
                            matched++;
                        }
                        if (matched === query.limit) {
                            more ||= offset + batchSize < candidates.length;
                            break;
                        }
                    }
                }
                return;
            }
            // If openReceipts is not provided by the caller, restrict per-Environment reads to
            // unique Environments that actually have matching receipt headers.
            const seenEnvIds = new Set<string>();
            const activeEnvs: DeploymentEnvironmentHeaderV1[] = [];
            for (const receipt of candidates.slice(0, query.machineId ? candidates.length : query.limit)) {
                if (seenEnvIds.has(receipt.environmentId)) continue;
                const env = environments.get(receipt.environmentId);
                if (!env) continue;
                seenEnvIds.add(receipt.environmentId);
                activeEnvs.push(env);
            }
            if (!query.machineId && candidates.length > query.limit) more = true;
            await Promise.all(activeEnvs.map(async environment => {
                let receiptCursor: string | undefined;
                let count = 0;
                try {
                    do {
                        signal?.throwIfAborted();
                        const page = await owners.listReceipts(environment.id, receiptCursor, receiptFilters);
                        partial ||= page.coverage === 'partial';
                        for (const receipt of page.items) {
                            representedOperations.add(receipt.actionOperationId);
                            const row = { id: `receipt:${receipt.id}`, requestedAtMs: receipt.requestedAtMs,
                                kind: 'receipt' as const, environment, receipt };
                            if (!after(row)) continue;
                            if (query.machineId) {
                                if (!receipt.machineIds) throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_content_unavailable', error: 'deployment_content_unavailable' });
                                if (!receipt.machineIds.includes(query.machineId)) continue;
                            }
                            if (count === query.limit) { more = true; break; }
                            items.push(row);
                            count++;
                        }
                        receiptCursor = page.nextCursor ?? undefined;
                        if (count === query.limit) { more ||= receiptCursor !== undefined; break; }
                    } while (receiptCursor);
                } catch (error) { failed('environment', environment.id, error); }
            }));
        };

        // Fleet-wide reads prefer the O(1) batched receipt-header route so full multi-deployment
        // history per Environment is preserved without per-Environment HTTP fan-out.
        if (query.environmentId === undefined && owners.listReceiptHeadersBatch) {
            for (const receipt of currentDeploymentsByEnv.values()) {
                representedOperations.add(receipt.actionOperationId);
            }
            const environmentIds = [...environments.keys()];
            const batchFilters = {
                ...(receiptFilters.actorAccountId !== undefined ? { actorAccountId: receiptFilters.actorAccountId } : {}),
                ...(receiptFilters.requestedAtFromMs !== undefined ? { requestedAtFromMs: receiptFilters.requestedAtFromMs } : {}),
                ...((query.kind === 'operation' ? query.requestedAtToMs : end) !== undefined
                    ? { requestedAtToMs: query.kind === 'operation' ? query.requestedAtToMs : end } : {}),
                limitPerEnvironment: query.limit + (query.cursor ? 1 : 0),
            };
            let batch: readonly ReceiptHeaderBatchItem[];
            try {
                signal?.throwIfAborted();
                batch = await owners.listReceiptHeadersBatch(environmentIds, batchFilters);
            } catch (error) {
                for (const environmentId of environmentIds) failed('environment', environmentId, error);
                return;
            }
            const candidates: DeploymentReceiptHeaderV1[] = [];
            const unfinishedSources: Array<{
                environment: DeploymentEnvironmentHeaderV1;
                cursor: string;
                lastEdge: DeploymentActivityCursorV1 | null;
            }> = [];
            for (const entry of batch) {
                const environment = environments.get(entry.environmentId);
                if (!environment) continue;
                if (query.kind !== 'operation' && entry.nextCursor !== null) {
                    if (query.machineId && owners.openReceipts) {
                        const lastHeader = entry.items.at(-1);
                        unfinishedSources.push({
                            environment,
                            cursor: entry.nextCursor,
                            lastEdge: lastHeader
                                ? { requestedAtMs: lastHeader.requestedAtMs, id: `receipt:${lastHeader.id}` }
                                : null,
                        });
                    } else {
                        more = true;
                    }
                }
                for (const receipt of entry.items) {
                    representedOperations.add(receipt.actionOperationId);
                    if (query.kind === 'operation') continue;
                    if (!after({ id: `receipt:${receipt.id}`, requestedAtMs: receipt.requestedAtMs })) continue;
                    candidates.push(receipt);
                }
            }
            await consumeHeaderCandidates(candidates);
            if (query.kind !== 'operation' && query.machineId && owners.openReceipts && unfinishedSources.length > 0) {
                const compareDesc = (a: DeploymentActivityCursorV1, b: DeploymentActivityCursorV1) =>
                    b.requestedAtMs - a.requestedAtMs || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
                const continuationFilters = {
                    actorAccountId: receiptFilters.actorAccountId,
                    requestedAtFromMs: receiptFilters.requestedAtFromMs,
                    requestedAtToMs: end,
                };
                let activeSources = unfinishedSources;
                while (activeSources.length > 0) {
                    let pageEdge: DeploymentActivityCursorV1 | null = null;
                    if (items.length >= query.limit) {
                        items.sort(compareDesc);
                        pageEdge = items[query.limit - 1]!;
                    }
                    const nextToRead: typeof activeSources = [];
                    for (const source of activeSources) {
                        if (pageEdge && source.lastEdge && compareDesc(source.lastEdge, pageEdge) >= 0) {
                            more = true;
                            continue;
                        }
                        nextToRead.push(source);
                    }
                    if (nextToRead.length === 0) break;
                    const settled = await Promise.all(nextToRead.map(async (source) => {
                        try {
                            signal?.throwIfAborted();
                            const page = await owners.listReceipts(source.environment.id, source.cursor, continuationFilters);
                            partial ||= page.coverage === 'partial';
                            for (const receipt of page.items) {
                                representedOperations.add(receipt.actionOperationId);
                                const row = { id: `receipt:${receipt.id}`, requestedAtMs: receipt.requestedAtMs,
                                    kind: 'receipt' as const, environment: source.environment, receipt };
                                if (!after(row)) continue;
                                if (!receipt.machineIds) throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_content_unavailable', error: 'deployment_content_unavailable' });
                                if (!receipt.machineIds.includes(query.machineId!)) continue;
                                items.push(row);
                            }
                            const nextCursor = page.nextCursor ?? undefined;
                            if (!nextCursor || nextCursor === source.cursor) return null;
                            const lastReceipt = page.items.at(-1);
                            return {
                                environment: source.environment,
                                cursor: nextCursor,
                                lastEdge: lastReceipt
                                    ? { requestedAtMs: lastReceipt.requestedAtMs, id: `receipt:${lastReceipt.id}` }
                                    : source.lastEdge,
                            };
                        } catch (error) {
                            failed('environment', source.environment.id, error);
                            return null;
                        }
                    }));
                    activeSources = settled.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
                }
            }
            return;
        }

        // Fallback when listReceiptHeadersBatch is not supplied by the caller: consume the
        // currentDeployments summary already returned by GET /v1/deployments/environments.
        if (hasCurrentDeploymentsSummary) {
            const candidates: DeploymentReceiptHeaderV1[] = [];
            for (const receipt of currentDeploymentsByEnv.values()) {
                representedOperations.add(receipt.actionOperationId);
                if (query.kind === 'operation') continue;
                if (receiptFilters.actorAccountId !== undefined && receipt.requestedByAccountId !== receiptFilters.actorAccountId) continue;
                if (receiptFilters.requestedAtFromMs !== undefined && receipt.requestedAtMs < receiptFilters.requestedAtFromMs) continue;
                if (receiptFilters.requestedAtToMs !== undefined && receipt.requestedAtMs >= receiptFilters.requestedAtToMs) continue;
                if (!after({ id: `receipt:${receipt.id}`, requestedAtMs: receipt.requestedAtMs })) continue;
                candidates.push(receipt);
            }
            await consumeHeaderCandidates(candidates);
            return;
        }
        // Each stream contributes at most one visible page; deeper receipt pages are read only as needed.
        await Promise.all([...environments.values()].map(async environment => {
            let cursor: string | undefined;
            let count = 0;
            try {
                do {
                    signal?.throwIfAborted();
                    const page = await owners.listReceipts(environment.id, cursor, receiptFilters);
                    partial ||= page.coverage === 'partial';
                    for (const receipt of page.items) {
                        representedOperations.add(receipt.actionOperationId);
                        if (query.kind === 'operation') continue;
                        const row = { id: `receipt:${receipt.id}`, requestedAtMs: receipt.requestedAtMs,
                            kind: 'receipt' as const, environment, receipt };
                        if (!after(row)) continue;
                        if (query.machineId) {
                            if (!receipt.machineIds) throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_content_unavailable', error: 'deployment_content_unavailable' });
                            if (!receipt.machineIds.includes(query.machineId)) continue;
                        }
                        if (count === query.limit) { more = true; break; }
                        items.push(row);
                        count++;
                    }
                    // Operation-only reads use one receipt page for invocation dedupe,
                    // without making receipt continuation part of their output demand.
                    if (query.kind === 'operation') break;
                    cursor = page.nextCursor ?? undefined;
                    if (count === query.limit) { more ||= cursor !== undefined; break; }
                } while (cursor);
            } catch (error) { failed('environment', environment.id, error); }
        }));
        } finally {
            environmentReadsDone = true;
        }
    })();
    const isSettledOperation = (operation: ActionOperationSnapshotV1) => operation.settledAt !== undefined
        || operation.state === 'succeeded' || operation.state === 'failed' || operation.state === 'cancelled';
    const operationEnvironmentId = (operation: ActionOperationSnapshotV1) => {
        const domain = operation.domainRef;
        return domain?.kind === 'deploymentTargetLink' || domain?.kind === 'deployment'
            ? domain.environmentId : undefined;
    };
    const operationCutoffMs = (): number | null => {
        const needsEnvironmentScope = query.environmentId !== undefined
            || query.projectSourceId !== undefined || scope.projectSourceId !== undefined;
        const timestamps: number[] = items.map(item => item.requestedAtMs);
        if (!needsEnvironmentScope || environmentReadsDone) {
            for (const { row, operation } of candidateOperations) {
                if (representedOperations.has(operation.operationId)) continue;
                if (query.kind === 'operation' && !environmentReadsDone && !operation.actionId.startsWith('machines.')) continue;
                if (needsEnvironmentScope) {
                    const environmentId = operationEnvironmentId(operation);
                    if (!environmentId || !environments.has(environmentId)) continue;
                }
                timestamps.push(row.requestedAtMs);
            }
        }
        if (timestamps.length < query.limit) return null;
        timestamps.sort((a, b) => b - a);
        return timestamps[query.limit - 1]!;
    };
    const machineIds = query.kind === 'receipt' ? [] : query.machineId ? [query.machineId] : [...new Set(input.machineIds)];
    const operationReads = (async () => {
        let activeMachines = machineIds.map(machineId => ({ machineId, cursor: undefined as string | undefined }));
        while (activeMachines.length > 0) {
            const settled = await Promise.all(activeMachines.map(async entry => {
                try {
                    signal?.throwIfAborted();
                    const page = await owners.listOperations(entry.machineId, entry.cursor, operationFilters);
                    partial ||= page.coverage === 'partial';
                    for (const operation of page.items) {
                        if (operation.scope.accountId !== scope.accountId || operation.scope.machineId !== entry.machineId) continue;
                        if (!operation.actionId.startsWith('machines.') && !isDeploymentActionIdV1(operation.actionId)) continue;
                        if (query.environmentId && operationEnvironmentId(operation) !== query.environmentId) continue;
                        const row = { id: `operation:${entry.machineId}:${operation.operationId}`, requestedAtMs: operation.createdAt,
                            kind: 'operation' as const, operation };
                        if (after(row)) candidateOperations.push({ row, operation });
                    }
                    const nextCursor = page.nextCursor ?? undefined;
                    const lastOperation = page.items.at(-1);
                    return {
                        machineId: entry.machineId,
                        nextCursor,
                        lastSettledAt: lastOperation && isSettledOperation(lastOperation) ? lastOperation.createdAt : null,
                    };
                } catch (error) {
                    failed('machine', entry.machineId, error);
                    return null;
                }
            }));
            const cutoffMs = operationCutoffMs();
            const nextWave: typeof activeMachines = [];
            for (const result of settled) {
                if (!result || result.nextCursor === undefined) continue;
                if (cutoffMs !== null && result.lastSettledAt !== null && result.lastSettledAt < cutoffMs) {
                    more = true;
                    continue;
                }
                nextWave.push({ machineId: result.machineId, cursor: result.nextCursor });
            }
            activeMachines = nextWave;
        }
    })();
    await Promise.all([environmentReads, operationReads]);
    signal?.throwIfAborted();
    for (const { row, operation } of candidateOperations) {
        // A receipt represents its recorded invocation, not every operation
        // that later refers to it (a repeated teardown may reuse the receipt).
        if (representedOperations.has(operation.operationId)) continue;
        const domain = operation.domainRef;
        const environmentId = domain?.kind === 'deploymentTargetLink' || domain?.kind === 'deployment'
            ? domain.environmentId : undefined;
        if (query.environmentId || query.projectSourceId || scope.projectSourceId) {
            if (!environmentId || !environments.has(environmentId)) continue;
        }
        items.push(row);
    }
    items.sort((a, b) => b.requestedAtMs - a.requestedAtMs || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    const page = items.slice(0, query.limit);
    const last = page.at(-1);
    return { items: page, nextCursor: last && (more || items.length > query.limit)
        ? { requestedAtMs: last.requestedAtMs, id: last.id } : null,
        coverage: partial ? 'partial' : 'complete', unavailableSources };
}
