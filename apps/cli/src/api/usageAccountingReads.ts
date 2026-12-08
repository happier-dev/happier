import { type ActionExecuteFailure, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { usageQueryNeedsContributionRows, usageQueryToAnalyticsRequest } from '@happier-dev/protocol/inputs/usageQuery';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { getUsageAnalyticsQueryRequestKey, UsageAnalyticsQueryBatchResponseSchema,
  UsageAnalyticsQueryResponseSchema, type UsageAnalyticsQueryBatchResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { resolveUsageAccountingAsOfMs, type resolveUsagePageAccountingReads,
  type UsageAccountingSourceSnapshot } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';

import { collectUsageAnalyticsBatchDelivery, formatUsageAnalyticsBatchAccept } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
import { admitUsageAnalyticsServerPrices } from '@happier-dev/protocol/usage/usageCostFacts';
import { classifyUsageHomeHttpFailure } from '@happier-dev/protocol/usage/usageHomeHttpFailure';
import { createUsageNdjsonFramer } from '@happier-dev/protocol/usage/usageNdjson';
import type { readServerFeaturesSnapshotForRead } from '@/features/serverFeaturesSnapshotStore';

export async function readUsageCompactBatchSupport(input: Parameters<typeof readServerFeaturesSnapshotForRead>[0]): Promise<boolean> {
  const { readServerFeaturesSnapshotForRead } = await import('@/features/serverFeaturesSnapshotStore');
  const snapshot = await readServerFeaturesSnapshotForRead(input);
  if (snapshot?.status !== 'ready') return false;
  const { readServerEnabledBit } = await import('@happier-dev/protocol/features/serverEnabledBit');
  return readServerEnabledBit(snapshot.features, 'usage.compactBatch') === true;
}

function admitAccountingBatch(data: unknown): UsageAnalyticsQueryBatchResponse | undefined {
  if (typeof data !== 'string') {
    const parsed = UsageAnalyticsQueryBatchResponseSchema.safeParse(data);
    return parsed.success ? parsed.data : undefined;
  }
  const framer = createUsageNdjsonFramer();
  function* chunks(text: string) {
    for (const line of framer.write(text)) {
      if (line.trim()) yield UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(line));
    }
    const tail = framer.finish();
    if (tail?.trim()) yield UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(tail));
  }
  try {
    return collectUsageAnalyticsBatchDelivery(chunks(data));
  } catch {
    return undefined;
  }
}

type SourceFailure = Pick<ActionExecuteFailure, 'errorCode' | 'details' | 'failureCause'>;
type ReadResponse = ActionExecuteFailure | Readonly<{ sourceFailure: SourceFailure }>
  | Readonly<{ response: { status: number; data: unknown } }>;

/** One accounting acquisition per Action batch, using Home's shared read snapshot. */
export async function readUsageAccountingSnapshots(input: Readonly<{
  reads: ReturnType<typeof resolveUsagePageAccountingReads>;
  nowMs: number;
  projectScopeKeys?: (projectKey: string) => Iterable<string>;
  authenticationFailure?: ActionExecuteFailure;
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
  const body = projectNativeJsonValueForTransport(!batch ? reads[0]!.request : compact ? {
    queries: unique(reads), includeContributions: false,
    contributionQueries: unique(reads.filter(({ query }) => usageQueryNeedsContributionRows(query))),
    sessionQueries: unique(reads.filter(({ query }) => query.includeSessionEvidence || query.includeWorkEvidence)),
  } : { queries: reads.map(read => read.request), includeContributions: true });
  const result = await input.post(batch ? '/v2/usage/query-batch' : '/v2/usage/query', body,
    compact ? formatUsageAnalyticsBatchAccept() : undefined);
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
  const admitted = admitAccountingBatch(data);
  if (!admitted) return failed('usage_query_result_invalid');
  const results = new Map(admitted.results.map(row => [getUsageAnalyticsQueryRequestKey(row.query), row]));
  if (compact && results.size !== admitted.results.length) return failed('usage_query_result_invalid');
  const pages = new Map<string, NonNullable<UsageAnalyticsQueryBatchResponse['contributionPages']>>();
  for (const page of admitted.contributionPages ?? []) {
    const key = getUsageAnalyticsQueryRequestKey(page.query);
    const previous = pages.get(key);
    if (previous) previous.push(page); else pages.set(key, [page]);
  }
  return reads.map(({ query, period, request }): UsageAccountingSourceSnapshot => {
    const invalid = (): UsageAccountingSourceSnapshot => ({ query, period, status: 'error', errorCode: 'usage_query_result_invalid' });
    const key = getUsageAnalyticsQueryRequestKey(request);
    const row = results.get(key);
    if (!row) return invalid();
    if ('error' in row) return { query, period, status: 'error', errorCode: 'denied' };
    let value = admitted.priceCatalog ? { ...row.value, priceCatalog: admitted.priceCatalog } : row.value;
    const wantsDetail = usageQueryNeedsContributionRows(query);
    if (compact && wantsDetail && value.summary && value.contributions === undefined) {
      const chunks = pages.get(key);
      if (!chunks?.length) return invalid();
      const contributions: NonNullable<UsageAnalyticsQueryBatchResponse['contributionPages']>[number]['rows'] = [];
      const total = chunks[0]!.totalCount;
      for (const [index, page] of chunks.entries()) {
        if (page.offset !== contributions.length || page.totalCount !== total) return invalid();
        for (const contribution of page.rows) contributions.push(contribution);
        if (index === chunks.length - 1 ? page.nextOffset !== null || contributions.length !== total
          : page.nextOffset !== contributions.length || page.rows.length === 0) return invalid();
      }
      value = { ...value, contributions };
    }
    if (compact && value.summary) {
      if (!wantsDetail && value.contributions !== undefined) {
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
