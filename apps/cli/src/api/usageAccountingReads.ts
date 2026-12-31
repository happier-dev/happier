import { type ActionExecuteFailure, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { usageQueryNeedsCoachAccounting, usageQueryNeedsContributionRows, usageQueryToAnalyticsRequest } from '@happier-dev/protocol/inputs/usageQuery';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { getUsageAnalyticsQueryRequestKey,
  type UsageAnalyticsQueryBatchRequest, type UsageAnalyticsQueryBatchResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { resolveUsageAccountingAsOfMs, type resolveUsagePageAccountingReads,
  type UsageAccountingSourceSnapshot } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { createUsageAnalyticsBatchAdmission, createUsageAnalyticsBatchDeliveryReader, formatUsageAnalyticsBatchAccept,
  formatUsageAnalyticsBatchPath, isUsagePriceCatalogRetained, UsageAccountingBatchAdmissionError,
  type UsageAccountingBatchValue } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
import { admitUsageAnalyticsServerPrices } from '@happier-dev/protocol/usage/usageCostFacts';
import { classifyUsageHomeHttpFailure } from '@happier-dev/protocol/usage/usageHomeHttpFailure';
import { createUsageNdjsonFramer } from '@happier-dev/protocol/usage/usageNdjson';
import { getUsageModelPriceCatalogVersion } from '@happier-dev/protocol/usage/usagePricingReuse';

function* readAccountingChunks(data: unknown, queries: UsageAnalyticsQueryBatchRequest['queries']): Generator<UsageAnalyticsQueryBatchResponse> {
  const read = createUsageAnalyticsBatchDeliveryReader(queries);
  const admit = (value: unknown) => {
    const result = read(value);
    if (!result.success) throw result.error;
    return result.data;
  };
  if (typeof data !== 'string') {
    yield admit(data);
    return;
  }
  const framer = createUsageNdjsonFramer();
  for (const line of framer.write(data)) {
    if (line.trim()) yield admit(JSON.parse(line));
  }
  const tail = framer.finish();
  if (tail?.trim()) yield admit(JSON.parse(tail));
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
  post: (path: string, body: unknown, accept?: string) => Promise<ReadResponse>;
}>): Promise<Array<UsageAccountingSourceSnapshot | ActionExecuteFailure>> {
  if (input.reads.length === 0) return [];
  const reads = input.reads.map(({ query, period }) => ({ query, period,
    request: usageQueryToAnalyticsRequest({ ...query, period }, input.nowMs, input.projectScopeKeys) }));
  const unique = (selected: typeof reads) => [...new Map(selected.map(({ request }) =>
    [getUsageAnalyticsQueryRequestKey(request), request])).values()];
  const detail = reads.filter(({ query }) => usageQueryNeedsContributionRows(query));
  const evidenceOnly = detail.length > 0 && detail.every(({ query }) => usageQueryNeedsCoachAccounting(query)
    && !query.includeContributions && (!query.includeWorkEvidence || query.workProjection === 'summary'));
  const request = {
    queries: unique(reads), includeContributions: false,
    contributionQueries: unique(detail),
    sessionQueries: unique(reads.filter(({ query }) => query.includeSessionEvidence || query.includeWorkEvidence)),
  } satisfies UsageAnalyticsQueryBatchRequest;
  const body = projectNativeJsonValueForTransport(request);
  const offeredCatalog = input.offerBundledPriceCatalog && request.queries.some(query => query.includePriceCatalog)
    ? (await import('@happier-dev/protocol/usage/usageModelPriceCatalog')).bundledUsageModelPriceCatalog : undefined;
  const path = formatUsageAnalyticsBatchPath(offeredCatalog && getUsageModelPriceCatalogVersion(offeredCatalog));
  const result = await input.post(path, body, formatUsageAnalyticsBatchAccept(evidenceOnly ? 'evidence' : undefined));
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
  const results = new Map<string, UsageAccountingBatchValue>();
  const summaries = new Map<string, Exclude<UsageAccountingBatchValue, UsageAccountingBatchAdmissionError>>();
  try {
    const chunks = readAccountingChunks(data, request.queries);
    const admission = createUsageAnalyticsBatchAdmission(request);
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
    if ('error' in value) return { query, period, status: 'error', errorCode: value.error !== 'not_found' ? value.error : 'denied' };
    if (value.summary) {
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
