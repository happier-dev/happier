import { type ActionExecuteFailure, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { usageQueryNeedsContributionRows, usageQueryToAnalyticsRequest } from '@happier-dev/protocol/inputs/usageQuery';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { getUsageAnalyticsQueryRequestKey, UsageAnalyticsQueryBatchResponseSchema,
  UsageAnalyticsQueryResponseSchema, type UsageAnalyticsQueryBatchResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { resolveUsageAccountingAsOfMs, type resolveUsagePageAccountingReads,
  type UsageAccountingSourceSnapshot } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';

import { collectUsageAnalyticsBatchDelivery, createUsageAnalyticsBatchAdmission, formatUsageAnalyticsBatchAccept,
  formatUsageAnalyticsBatchPath, isUsagePriceCatalogRetained, UsageAccountingBatchAdmissionError,
  type UsageAccountingBatchValue } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
import { admitUsageAnalyticsServerPrices } from '@happier-dev/protocol/usage/usageCostFacts';
import { classifyUsageHomeHttpFailure } from '@happier-dev/protocol/usage/usageHomeHttpFailure';
import { createUsageNdjsonFramer } from '@happier-dev/protocol/usage/usageNdjson';
import { getUsageModelPriceCatalogVersion } from '@happier-dev/protocol/usage/usagePricingReuse';
import type { ServerFeaturesSnapshotReadInput } from '../features/serverFeaturesSnapshotStore';

export async function readUsageCompactBatchSupport(input: ServerFeaturesSnapshotReadInput): Promise<boolean> {
  const { readServerFeaturesSnapshotForRead } = await import('@/features/serverFeaturesSnapshotStore');
  const snapshot = await readServerFeaturesSnapshotForRead(input);
  if (snapshot?.status !== 'ready') return false;
  const { readServerEnabledBit } = await import('@happier-dev/protocol/features/serverEnabledBit');
  return readServerEnabledBit(snapshot.features, 'usage.compactBatch') === true;
}

function* readAccountingChunks(data: unknown): Generator<UsageAnalyticsQueryBatchResponse> {
  if (typeof data !== 'string') {
    yield UsageAnalyticsQueryBatchResponseSchema.parse(data);
    return;
  }
  const framer = createUsageNdjsonFramer();
  for (const line of framer.write(data)) {
    if (line.trim()) yield UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(line));
  }
  const tail = framer.finish();
  if (tail?.trim()) yield UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(tail));
}

type SourceFailure = Pick<ActionExecuteFailure, 'errorCode' | 'details' | 'failureCause'>;
type ReadResponse = ActionExecuteFailure | Readonly<{ sourceFailure: SourceFailure }>
  | Readonly<{ response: { status: number; data: unknown; headers?: Readonly<Record<string, unknown>> } }>;

/** One accounting acquisition per Action batch, using Home's shared read snapshot. */
export async function readUsageAccountingSnapshots(input: Readonly<{
  reads: ReturnType<typeof resolveUsagePageAccountingReads>;
  nowMs: number;
  projectScopeKeys?: (projectKey: string) => Iterable<string>;
  authenticationFailure?: ActionExecuteFailure;
  offerBundledPriceCatalog?: boolean;
  readCompactSupport: () => Promise<boolean>;
  post: (path: string, body: unknown, accept?: string) => Promise<ReadResponse>;
}>): Promise<Array<UsageAccountingSourceSnapshot | ActionExecuteFailure>> {
  if (input.reads.length === 0) return [];
  const reads = input.reads.map(({ query, period }) => ({ query, period,
    request: usageQueryToAnalyticsRequest({ ...query, period }, input.nowMs, input.projectScopeKeys) }));
  const compact = await input.readCompactSupport();
  const batch = compact || reads.length > 1;
  const unique = (selected: typeof reads) => [...new Map(selected.map(({ request }) =>
    [getUsageAnalyticsQueryRequestKey(request), request])).values()];
  const compactRequest = compact ? {
    queries: unique(reads), includeContributions: false,
    contributionQueries: unique(reads.filter(({ query }) => usageQueryNeedsContributionRows(query))),
    sessionQueries: unique(reads.filter(({ query }) => query.includeSessionEvidence || query.includeWorkEvidence)),
  } : undefined;
  const body = projectNativeJsonValueForTransport(!batch ? reads[0]!.request : compactRequest
    ?? { queries: reads.map(read => read.request), includeContributions: true });
  const offeredCatalog = input.offerBundledPriceCatalog && compactRequest?.queries.some(query => query.includePriceCatalog)
    ? (await import('@happier-dev/protocol/usage/usageModelPriceCatalog')).bundledUsageModelPriceCatalog : undefined;
  const path = batch ? formatUsageAnalyticsBatchPath(offeredCatalog && getUsageModelPriceCatalogVersion(offeredCatalog)) : '/v2/usage/query';
  const result = await input.post(path, body, compact ? formatUsageAnalyticsBatchAccept() : undefined);
  if ('ok' in result) return [result];
  const failed = (errorCode: string, status: 'error' | 'unsupported' = 'error'): UsageAccountingSourceSnapshot[] =>
    reads.map(({ query, period }) => ({ query, period, status, errorCode }));
  const sourceFailed = ({ errorCode, details, failureCause }: SourceFailure) =>
    failed(errorCode).map(snapshot => ({ ...snapshot,
      ...(details === undefined ? {} : { details }),
      ...(failureCause === undefined ? {} : { failureCause }),
    }));
  if ('sourceFailure' in result) return sourceFailed(result.sourceFailure);
  const { status, data } = result.response;
  if (status >= 400) {
    const { refusal, kind, errorCode } = classifyUsageHomeHttpFailure(status, data, { route: 'accounting' });
    if (refusal) return sourceFailed(refusal);
    if (kind === 'auth' && input.authenticationFailure) return [input.authenticationFailure];
    if (errorCode === 'unsupported') return failed(errorCode, 'unsupported');
    return failed((kind === 'auth' ? undefined : errorCode)
      ?? readUnexpectedActionErrorDiagnosticV1({ response: result.response }).errorCode ?? 'usage_query_failed');
  }
  if (!batch) {
    const parsed = UsageAnalyticsQueryResponseSchema.safeParse(data);
    return parsed.success ? [{ query: reads[0]!.query, period: reads[0]!.period, status: 'available',
      value: parsed.data, asOfMs: resolveUsageAccountingAsOfMs(parsed.data) }] : failed('usage_query_result_invalid');
  }
  const results = new Map<string, UsageAccountingBatchValue>();
  const summaries = new Map<string, Exclude<UsageAccountingBatchValue, UsageAccountingBatchAdmissionError>>();
  try {
    const chunks = readAccountingChunks(data);
    if (compactRequest) {
      const admission = createUsageAnalyticsBatchAdmission(compactRequest);
      const retainedCatalog = isUsagePriceCatalogRetained(result.response.headers?.['content-type']) ? offeredCatalog : undefined;
      let priceCatalog: UsageAnalyticsQueryBatchResponse['priceCatalog'];
      const publish: Parameters<typeof admission.accept>[2] = (key, value, phase) => {
        if (phase === 'summary' && !(value instanceof UsageAccountingBatchAdmissionError)) summaries.set(key, value);
        else results.set(key, value);
      };
      for (const chunk of chunks) {
        priceCatalog ??= chunk.priceCatalog;
        admission.accept(chunk, priceCatalog ?? retainedCatalog, publish);
      }
      admission.finish(publish);
    } else {
      const legacy = collectUsageAnalyticsBatchDelivery(chunks);
      for (const row of legacy.results) {
        const value = 'error' in row ? { error: row.error }
          : legacy.priceCatalog ? { ...row.value, priceCatalog: legacy.priceCatalog } : row.value;
        results.set(getUsageAnalyticsQueryRequestKey(row.query), value);
      }
    }
  } catch (error) {
    if (error instanceof UsageAccountingBatchAdmissionError) {
      return sourceFailed({ errorCode: error.code, details: error.details });
    }
    return failed('usage_query_result_invalid');
  }
  return reads.map(({ query, period, request }): UsageAccountingSourceSnapshot => {
    const key = getUsageAnalyticsQueryRequestKey(request);
    let value = results.get(key);
    if (value instanceof UsageAccountingBatchAdmissionError) {
      const summary = !usageQueryNeedsContributionRows(query) ? summaries.get(key) : undefined;
      if (!summary) return { query, period, status: 'error', errorCode: value.code, details: value.details };
      value = summary;
    }
    if (!value) return { query, period, status: 'error', errorCode: 'usage_query_result_invalid' };
    if ('error' in value) return { query, period, status: 'error', errorCode: compact && value.error !== 'not_found' ? value.error : 'denied' };
    if (compact && value.summary) {
      if (!usageQueryNeedsContributionRows(query) && value.contributions !== undefined) {
        const { contributions: _rows, ...summary } = value;
        value = summary;
      }
      if (!query.includeSessionEvidence && !query.includeWorkEvidence) {
        const { sessionIds: _members, sessionMembership: _turns, ...summary } = value;
        value = summary;
      }
      value = admitUsageAnalyticsServerPrices(value, request);
    }
    return { query, period, status: 'available', value, asOfMs: resolveUsageAccountingAsOfMs(value) };
  });
}
