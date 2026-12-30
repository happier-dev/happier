import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { getUsageAnalyticsQueryRequestKey, type UsageAnalyticsQueryRequest, type UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { createUsageAnalyticsBatchAdmission, UsageAccountingBatchAdmissionError, type UsageAccountingBatchValue, type UsageContributionProjection } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { ServerFetch } from '@/sync/http/client';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createScopedBatchResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { HappyError } from '@/utils/errors/errors';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { queryUsageAnalyticsBatch } from './apiUsageBatch';
import { admitUsageAnalyticsServerPrices } from '@happier-dev/protocol/usage/usageCostFacts';
import { getUsageModelPriceCatalogVersion, retainUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usagePricingReuse';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';

/** An authenticated batch refused one query, not the Home read itself. */
export class UsageAccountingSliceRefusal extends Error {
    readonly code = 'denied';

    constructor() { super('Usage slice unavailable'); }
}

/** Raw-detail admission is part of the existing accounting answer's identity. */
export function getUsageAccountingReadKey(request: UsageAnalyticsQueryRequest, includeContributions: boolean, includeSessionIds = false,
    projection?: UsageContributionProjection): string {
    return JSON.stringify([getUsageAnalyticsQueryRequestKey(request), includeContributions, includeSessionIds, ...(projection ? [projection] : [])]);
}

/** A batch that breaks its own contract fails like an unreadable frame, so its issues reach the page and the Action. */
function toUsageReadFailure(error: unknown): unknown {
    return error instanceof UsageAccountingBatchAdmissionError
        ? new PluginError({ code: error.code, message: error.message, details: error.details }) : error;
}

/** The Account-owned reader shares pending responses and retains the public tariff for conditional delivery. */
export function createUsageAccountingReader(context: Readonly<{
    credentials: AuthCredentials; request: ServerFetch; readTransport?: CapturedServerReadTransport;
    accountLifetime?: Pick<ServerAccountScopeLifetime, 'scope'>;
}>, ownerSignal: AbortSignal) {
    // Share only while a borrower needs the read. Keeping physical work alive
    // for the entire Account made Retry leave its superseded body downloading.
    const pending = createScopedBatchResolutionSingleFlight<UsageAccountingBatchValue>();
    let knownCatalog: UsageAnalyticsQueryResponse['priceCatalog'];
    // This typed Account owner invalidates accounting explicitly. Unrelated
    // Home traffic must not split an admitted read when viewport demand changes.
    const captured = context.readTransport ? { transport: context.readTransport, binding: context.readTransport.key } : null;
    const transport: Pick<CapturedServerReadTransport, 'serverId' | 'read'> = context.readTransport ?? {
        serverId: context.accountLifetime?.scope.serverId,
        async read(path, init, options, consumeResponse) {
            return consumeResponse(await context.request(path, init, options));
        },
    };
    return {
        invalidate(affected?: (request: UsageAnalyticsQueryRequest) => boolean) {
            if (!affected || !captured) pending.reset();
            else pending.invalidate(captured.transport.scope ?? captured.binding, key => {
                const [queryKey] = JSON.parse(key) as [string];
                return affected(JSON.parse(queryKey) as UsageAnalyticsQueryRequest);
            });
        },
        async read(request: UsageAnalyticsQueryRequest, signal?: AbortSignal, includeContributions = true, includeSessionIds = false, projection?: UsageContributionProjection,
            onIssued?: () => void, onSummary?: (value: UsageAnalyticsQueryResponse) => void): Promise<UsageAnalyticsQueryResponse> {
            const cancellation = mergeAbortSignals([signal, ownerSignal]);
            const key = getUsageAccountingReadKey(request, includeContributions, includeSessionIds, projection);
            const summaryKey = onSummary && includeContributions ? getUsageAccountingReadKey(request, false) : undefined;
            const keys = summaryKey ? [key, summaryKey] : [key];
            const publishSummary = (id: string, value: UsageAccountingBatchValue) => {
                if (id === summaryKey && !(value instanceof UsageAccountingBatchAdmissionError) && !('error' in value)) {
                    onSummary?.(value);
                }
            };
            const read: Parameters<typeof pending.run>[2] = async (keys, physicalSignal, publish, issued) => {
                // Keys are this reader's own canonical serialization of admitted
                // requests, not external strings or another input grammar.
                const selected = new Map<string, { query: UsageAnalyticsQueryRequest; detail: boolean; sessions: boolean; keys: string[] }>();
                const detailProjections = new Set<UsageContributionProjection | undefined>();
                for (const key of keys) {
                    const [queryKey, detail, sessions, projection] = JSON.parse(key) as [string, boolean, boolean, UsageContributionProjection?];
                    if (detail) detailProjections.add(projection);
                    const entry = selected.get(queryKey);
                    if (entry) { entry.detail ||= detail; entry.sessions ||= sessions; entry.keys.push(key); }
                    else selected.set(queryKey, { query: JSON.parse(queryKey) as UsageAnalyticsQueryRequest, detail, sessions, keys: [key] });
                }
                const contributionProjection = detailProjections.size === 1 ? [...detailProjections][0] : undefined;
                const queries = [...selected.values()].map(entry => entry.query);
                const contributionQueries = [...selected.values()].filter(entry => entry.detail).map(entry => entry.query);
                const sessionQueries = [...selected.values()].filter(entry => entry.sessions).map(entry => entry.query);
                const admission = createUsageAnalyticsBatchAdmission({ queries, contributionQueries });
                const resolved = new Map<string, UsageAccountingBatchValue>();
                const wantsCatalog = queries.some(query => query.includePriceCatalog);
                const offeredCatalog = wantsCatalog ? knownCatalog ?? bundledUsageModelPriceCatalog : undefined;
                let priceCatalog: UsageAnalyticsQueryResponse['priceCatalog'];
                const publishChunk = (chunk: Map<string, UsageAccountingBatchValue>): Parameters<typeof admission.accept>[2] =>
                    (id, value, phase) => {
                        const selection = selected.get(id)!;
                        for (const key of selection.keys) {
                            const [, detail, sessions] = JSON.parse(key) as [string, boolean, boolean];
                            if ((phase === 'summary' && detail) || (phase === 'detail' && !detail)) continue;
                            let delivered = value;
                            if (!detail && !(value instanceof UsageAccountingBatchAdmissionError) && !('error' in value) && value.summary) {
                                const { contributions: _rows, ...summary } = value;
                                if (sessions) delivered = summary;
                                else { const { sessionIds: _members, sessionMembership: _turns, ...facts } = summary; delivered = facts; }
                            }
                            chunk.set(key, delivered instanceof UsageAccountingBatchAdmissionError || 'error' in delivered ? delivered
                                : admitUsageAnalyticsServerPrices(delivered, selection.query));
                        }
                    };
                await queryUsageAnalyticsBatch(context.credentials, { queries, includeContributions: false, contributionQueries, sessionQueries,
                    ...(contributionQueries.length && contributionProjection ? { contributionProjection } : {}) },
                    { readTransport: transport, signal: physicalSignal, onIssued: issued,
                        priceCatalogVersion: offeredCatalog && getUsageModelPriceCatalogVersion(offeredCatalog),
                        onRetainedPriceCatalog() { priceCatalog = offeredCatalog; },
                        onChunk(batch) {
                        if (batch.priceCatalog && !priceCatalog) {
                            priceCatalog = batch.priceCatalog;
                            if (wantsCatalog) knownCatalog = retainUsageModelPriceCatalog(priceCatalog);
                        }
                        const chunk = new Map<string, UsageAccountingBatchValue>();
                        admission.accept(batch, priceCatalog, publishChunk(chunk));
                        for (const [id, value] of chunk) resolved.set(id, value);
                        if (chunk.size) publish(chunk);
                    } });
                admission.finish(publishChunk(resolved));
                return resolved;
            };
            // Opaque invocation closures retain their exact proof/cancellation
            // owner. Only captured neutral bindings may borrow pending work.
            const binding = captured && { scope: captured.transport.scope ?? captured.binding, signal: cancellation.signal, onIssued };
            const acquisition = captured && binding
                ? summaryKey
                    ? pending.reserve(captured.binding, binding).run(keys, read, cancellation.signal, publishSummary)
                    : pending.run(captured.binding, keys, read, binding)
                : read(keys, cancellation.signal, chunk => {
                    for (const [id, value] of chunk) publishSummary(id, value);
                }, () => onIssued?.());
            const values = await acquisition
                .catch(error => { throw toUsageReadFailure(error); }).finally(cancellation.dispose);
            const result = values.get(key)!;
            if (result instanceof UsageAccountingBatchAdmissionError) throw toUsageReadFailure(result);
            if ('error' in result) {
                if (result.error === 'not_found') throw new UsageAccountingSliceRefusal();
                throw new HappyError('Usage slice unavailable', false, { code: 'usage_query_failed' });
            }
            return result;
        },
    };
}
