import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { getUsageAnalyticsQueryRequestKey, UsageAnalyticsQueryBatchResponseSchema, type UsageAnalyticsQueryBatchRequest, type UsageAnalyticsQueryBatchResponse,
  type UsageAnalyticsQueryBatchWireResponse, type UsageAnalyticsQueryResponse, type UsageQueryResultIssue } from './usageAnalyticsContracts.js';
import { projectUsageAnalyticsSummary } from './usageSummary.js';
import { projectUsageAccountingSessionIds, projectUsageAccountingSessionMembership } from './usageAccountingMembership.js';

export type UsageContributionProjection = 'work' | 'evidence';
export const USAGE_ANALYTICS_BATCH_TIMEOUT_MS = 5 * 60_000;
export const USAGE_PRICE_CATALOG_VERSION_QUERY = 'priceCatalogVersion';
export const USAGE_PRICE_CATALOG_RETAINED = 'price-catalog=retained';

export function formatUsageAnalyticsBatchPath(catalogVersion?: string): string {
  return catalogVersion
    ? `/v2/usage/query-batch?${USAGE_PRICE_CATALOG_VERSION_QUERY}=${encodeURIComponent(catalogVersion)}`
    : '/v2/usage/query-batch';
}

export function isUsagePriceCatalogRetained(contentType: unknown): boolean {
  // Fastify can quote token values when it adds a charset.
  return typeof contentType === 'string' && contentType.split(';').slice(1).some(parameter =>
    parameter.trim().replace(/="([^"]*)"$/, '=$1') === USAGE_PRICE_CATALOG_RETAINED);
}

// Across the 147k-row sizing runs, this was the largest tested frame whose
// decode p99 stayed within Usage's 20 ms work slice for all three encodings.
const USAGE_CONTRIBUTION_STREAM_FRAME_ROWS = 256;

export type UsageContributionEncoding = 'dictionary' | 'dictionary-v2';

function readUsageBatchAcceptParameters(accept: string | undefined | null): Set<string> {
  return new Set(accept?.split(',').flatMap(media => media.split(';').slice(1).map(parameter => parameter.trim())));
}

const RESPONSE_EVIDENCE_DICTIONARY = 'evidence-dictionary=response';
const USAGE_JOINED_WORK_ACCEPT = 'joined-contributions=1';

export function readUsageAnalyticsBatchContributionDelivery(accept: string | undefined | null) {
  const parameters = readUsageBatchAcceptParameters(accept);
  const projection: UsageContributionProjection | undefined = parameters.has('contribution-projection=evidence') ? 'evidence'
    : parameters.has('contribution-projection=work') ? 'work' : undefined;
  const encoding: UsageContributionEncoding | undefined = parameters.has('contribution-encoding=dictionary-v2') ? 'dictionary-v2'
    : parameters.has('contribution-encoding=dictionary') ? 'dictionary' : undefined;
  return { projection, encoding, sharedEvidence: projection === 'evidence' && encoding === 'dictionary-v2'
    && parameters.has(RESPONSE_EVIDENCE_DICTIONARY), joinedWork: projection === 'work' && parameters.has(USAGE_JOINED_WORK_ACCEPT) };
}

export function readUsageContributionProjection(accept: string | undefined | null): UsageContributionProjection | undefined {
  return readUsageAnalyticsBatchContributionDelivery(accept).projection;
}

export function readUsageContributionEncoding(accept: string | undefined | null): UsageContributionEncoding | undefined {
  return readUsageAnalyticsBatchContributionDelivery(accept).encoding;
}

/** Earlier Homes recognize the incumbent dictionary or return ordinary rows. */
export function formatUsageAnalyticsBatchAccept(projection?: UsageContributionProjection): string {
  const detail = projection ? `; contribution-projection=${projection}` : '';
  const joined = projection === 'work' ? `; ${USAGE_JOINED_WORK_ACCEPT}` : '';
  const shared = projection === 'evidence' ? `; ${RESPONSE_EVIDENCE_DICTIONARY}` : '';
  return `application/x-ndjson; contribution-encoding=dictionary-v2${detail}${joined}${shared}, application/x-ndjson; contribution-encoding=dictionary${detail}${joined}`;
}

/** Encode one already-projected line; the canonical response schema admits it back to ordinary rows. */
export function encodeUsageAnalyticsBatchDelivery(chunk: UsageAnalyticsQueryBatchResponse,
  encoding: UsageContributionEncoding = 'dictionary'): UsageAnalyticsQueryBatchWireResponse {
  if (!chunk.contributionPages) return chunk;
  return { ...chunk, contributionPages: chunk.contributionPages.map(page => {
    const fieldSet = new Set<keyof typeof page.rows[number]>();
    for (const row of page.rows) {
      for (const field of Object.keys(row) as Array<keyof typeof row>) fieldSet.add(field);
    }
    const constants: Partial<Record<keyof typeof page.rows[number], unknown>> = {};
    const fields = encoding === 'dictionary-v2' ? [...fieldSet].filter(field => {
      const first = page.rows[0]?.[field];
      if (first === undefined || !page.rows.every(row => row[field] === first)) return true;
      constants[field] = first;
      return false;
    }) : [...fieldSet];
    const values: unknown[] = [];
    const primitives = new Map<string | number | boolean | null, number>();
    const objects = new Map<string, number>();
    const indices = page.rows.map(row => fields.map(field => {
      const value = row[field];
      if (value === undefined) return null;
      if (value !== null && typeof value === 'object') {
        const key = JSON.stringify(value);
        const found = objects.get(key);
        if (found !== undefined) return found;
        const index = values.push(value) - 1;
        objects.set(key, index);
        return index;
      }
      // JSON gives non-finite numbers and null the same wire identity.
      const key = typeof value === 'number' && !Number.isFinite(value) ? null : value;
      const found = primitives.get(key);
      if (found !== undefined) return found;
      const index = values.push(value) - 1;
      primitives.set(key, index);
      return index;
    }));
    return { ...page, rows: { fields, values, indices, ...(fields.length < fieldSet.size ? { constants } : {}) } };
  }) };
}

/** Extend the incumbent dictionary across evidence pages for this response only. */
export function createUsageAnalyticsEvidenceWriter(input: UsageAnalyticsQueryBatchRequest) {
  const keys = new Map(input.queries.map((query, index) => [getUsageAnalyticsQueryRequestKey(query), index]));
  const shared = new Map<string, number>();
  return (chunk: UsageAnalyticsQueryBatchResponse) => {
    if (!chunk.contributionPages) return chunk;
    const encoded = encodeUsageAnalyticsBatchDelivery(chunk, 'dictionary-v2');
    const evidenceDictionary: unknown[] = [];
    const reference = (value: unknown) => {
      if (typeof value !== 'string' && (value === null || typeof value !== 'object')) return value;
      const key = JSON.stringify(value);
      let index = shared.get(key);
      if (index === undefined) {
        index = shared.size;
        shared.set(key, index);
        evidenceDictionary.push(value);
      }
      return [index];
    };
    const contributionPages = encoded.contributionPages!.map((page, index) => {
      if (Array.isArray(page.rows)) throw new Error('Expected encoded usage evidence');
      const { values, constants, ...table } = page.rows;
      return { ...page, query: keys.get(getUsageAnalyticsQueryRequestKey(chunk.contributionPages![index]!.query))!,
        rows: { ...table, values: values.map(reference), ...(constants && {
          constants: Object.fromEntries(Object.entries(constants).map(([field, value]) => [field, reference(value)])),
        }) } };
    });
    return { ...encoded, evidenceDictionary, contributionPages };
  };
}

const EvidenceDictionaryFrameSchema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  results: z.tuple([]),
  evidenceDictionary: z.array(z.unknown()),
  contributionPages: z.array(z.strictObject({
    query: z.number().check(z.int(), z.minimum(0)),
    offset: z.unknown(), totalCount: z.unknown(), nextOffset: z.unknown(),
    rows: z.strictObject({
      fields: z.unknown(), indices: z.unknown(),
      values: z.array(z.unknown()),
      constants: z.optional(z.record(z.string(), z.unknown())),
    }),
  })),
}));

/** Both accounting clients admit response-local references through the existing row schema. */
export function createUsageAnalyticsBatchDeliveryReader(queries: UsageAnalyticsQueryBatchRequest['queries']) {
  const shared: unknown[] = [];
  return (value: unknown): ReturnType<typeof UsageAnalyticsQueryBatchResponseSchema.safeParse> => {
    if (value === null || typeof value !== 'object' || !('evidenceDictionary' in value)) {
      return UsageAnalyticsQueryBatchResponseSchema.safeParse(value);
    }
    const frame = EvidenceDictionaryFrameSchema.safeParse(value);
    if (!frame.success) return UsageAnalyticsQueryBatchResponseSchema.safeParse(value);
    const limit = shared.length + frame.data.evidenceDictionary.length;
    const expand = (operand: unknown) => {
      if (!Array.isArray(operand)) return operand;
      const index: unknown = operand[0];
      if (operand.length !== 1 || typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= limit) {
        // The canonical schema rejects this sentinel even for optional fields.
        return Symbol('invalid evidence reference');
      }
      return index < shared.length ? shared[index] : frame.data.evidenceDictionary[index - shared.length];
    };
    const result = UsageAnalyticsQueryBatchResponseSchema.safeParse({
      v: frame.data.v, results: frame.data.results,
      contributionPages: frame.data.contributionPages.map(page => ({
        ...page, query: queries[page.query],
        rows: { ...page.rows, values: page.rows.values.map(expand), ...(page.rows.constants && {
          constants: Object.fromEntries(Object.entries(page.rows.constants).map(([field, operand]) => [field, expand(operand)])),
        }) },
      })),
    });
    if (result.success) for (const operand of frame.data.evidenceDictionary) shared.push(operand);
    return result;
  };
}

type UsageBatchResult = UsageAnalyticsQueryBatchResponse['results'][number];
export type UsageContributionPageSource = Readonly<{
  length: number;
  slice(start: number, end: number): NonNullable<UsageAnalyticsQueryResponse['contributions']>;
}>;

/** One wire producer shared by the server and HTTP-boundary fixtures. */
export function* projectUsageAnalyticsBatchDelivery(batch: UsageAnalyticsQueryBatchResponse,
  input: UsageAnalyticsQueryBatchRequest, stream: boolean,
  contributionProjection?: UsageContributionProjection,
  sources?: ReadonlyMap<string, UsageContributionPageSource>): Generator<UsageAnalyticsQueryBatchResponse> {
  if (input.contributionQueries === undefined) {
    yield batch;
    return;
  }
  const projectResult = prepareUsageAnalyticsBatchResultDelivery(input);
  yield { v: 1, ...(batch.priceCatalog ? { priceCatalog: batch.priceCatalog } : {}), results: [] };
  for (const result of batch.results) yield { v: 1, results: [projectResult(result, batch.priceCatalog)] };
  yield* projectUsageAnalyticsBatchContributionPages(batch.results, input, stream, contributionProjection, sources);
}

/** Settle one slice independently while retaining the same compact delivery for JSON and NDJSON. */
export function prepareUsageAnalyticsBatchResultDelivery(input: Pick<UsageAnalyticsQueryBatchRequest, 'contributionQueries' | 'sessionQueries'>) {
  const sessions = new Set(input.sessionQueries?.map(getUsageAnalyticsQueryRequestKey));
  return (result: UsageBatchResult, catalog?: UsageAnalyticsQueryBatchResponse['priceCatalog'],
    membership?: Pick<UsageAnalyticsQueryResponse, 'sessionIds' | 'sessionMembership'>): UsageBatchResult => {
    if (input.contributionQueries === undefined || 'error' in result) return result;
    const value = { ...result.value, ...(catalog ? { priceCatalog: catalog } : {}) };
    const { priceCatalog: _catalog, contributions: _rows, ...facts } = projectUsageAnalyticsSummary(value, result.query);
    return { query: result.query, value: { ...facts,
      ...(membership ?? (value.contributions !== undefined && sessions.size > 0 && sessions.has(getUsageAnalyticsQueryRequestKey(result.query)) ? {
        sessionIds: projectUsageAccountingSessionIds(value.contributions),
        sessionMembership: projectUsageAccountingSessionMembership(value.contributions),
      } : {})),
    } };
  };
}

export function* projectUsageAnalyticsBatchContributionPages(results: UsageAnalyticsQueryBatchResponse['results'],
  input: UsageAnalyticsQueryBatchRequest, stream: boolean,
  contributionProjection?: UsageContributionProjection,
  sources?: ReadonlyMap<string, UsageContributionPageSource>): Generator<UsageAnalyticsQueryBatchResponse> {
  const detail = new Set(input.contributionQueries?.map(getUsageAnalyticsQueryRequestKey));
  if (detail.size === 0) return;
  // Release every summary before preparing or encoding the first detail page.
  for (const result of results) {
    const key = getUsageAnalyticsQueryRequestKey(result.query);
    if ('error' in result || !detail.has(key)) continue;
    const contributions = sources?.get(key) ?? result.value.contributions ?? [];
    let offset = input.contributionOffset ?? 0;
    // JSON continuation uses the caller's requested page size. NDJSON delivers
    // the same rows from this snapshot in transport-sized frames.
    const pageSize = stream ? USAGE_CONTRIBUTION_STREAM_FRAME_ROWS : result.query.topLimit;
    do {
      const rows = contributions.slice(offset, offset + pageSize);
      const page = contributionProjection ? rows.map(row => {
        const { context: _context, cost: { breakdown: _breakdown, ...cost }, ...evidence } = row;
        // Coach uses response-bound account and connection attribution. Both
        // projections keep exact token categories and monetary operands.
        if (contributionProjection === 'evidence') return { ...evidence, cost };
        const { connectedAccount: _account, providerConnectionId: _connection,
          providerAttribution: _attribution, providerSource: _providerSource, ...work } = evidence;
        return { ...work, cost };
      }) : rows;
      const end = offset + page.length;
      const nextOffset = end < contributions.length ? end : null;
      yield { v: 1, results: [], contributionPages: [{ query: result.query,
        offset, totalCount: contributions.length, nextOffset, rows: page }] };
      if (!stream || nextOffset === null) break;
      offset = nextOffset;
    } while (true);
  }
}

export type UsageAccountingBatchValue = UsageAnalyticsQueryResponse
  | Pick<Extract<UsageAnalyticsQueryBatchResponse['results'][number], { error: string }>, 'error'>
  | UsageAccountingBatchAdmissionError;

export class UsageAccountingBatchAdmissionError extends Error {
  readonly code = 'usage_query_result_invalid';
  readonly details: { issues: UsageQueryResultIssue[] };

  constructor(code: string, path: string[]) {
    super('Invalid accounting batch membership or page');
    this.details = { issues: [{ code, path }] };
  }
}

type PublishUsageAccountingBatchValue = (key: string, value: UsageAccountingBatchValue,
  phase: 'summary' | 'detail' | 'complete') => void;

/** Admit the response in delivery order so summary borrowers can settle before selected detail. */
export function createUsageAnalyticsBatchAdmission(
  request: Pick<UsageAnalyticsQueryBatchRequest, 'queries' | 'contributionQueries'>,
) {
  const pending = new Set(request.queries.map(getUsageAnalyticsQueryRequestKey));
  const detail = new Set(request.contributionQueries?.map(getUsageAnalyticsQueryRequestKey));
  const pages = new Map<string, { value: UsageAnalyticsQueryResponse;
    rows: NonNullable<UsageAnalyticsQueryResponse['contributions']>; totalCount?: number }>();
  return {
    accept(batch: UsageAnalyticsQueryBatchResponse, priceCatalog: UsageAnalyticsQueryBatchResponse['priceCatalog'],
      publish: PublishUsageAccountingBatchValue): void {
      for (const row of batch.results) {
        const key = getUsageAnalyticsQueryRequestKey(row.query);
        if (!pending.has(key) || pages.has(key)) {
          throw new UsageAccountingBatchAdmissionError('result_membership', ['results']);
        }
        if ('error' in row) {
          pending.delete(key);
          publish(key, { error: row.error }, 'complete');
          continue;
        }
        const value = priceCatalog ? { ...row.value, priceCatalog } : row.value;
        if (detail.has(key) && value.summary && value.contributions === undefined) {
          pages.set(key, { value, rows: [] });
          publish(key, value, 'summary');
        } else {
          pending.delete(key);
          publish(key, value, 'complete');
        }
      }
      for (const page of batch.contributionPages ?? []) {
        const key = getUsageAnalyticsQueryRequestKey(page.query);
        const held = pages.get(key);
        if (!held) throw new UsageAccountingBatchAdmissionError('detail_header_missing', ['contributionPages']);
        if (page.offset !== held.rows.length) {
          throw new UsageAccountingBatchAdmissionError('detail_offset', ['contributionPages', 'offset']);
        }
        if (held.totalCount !== undefined && held.totalCount !== page.totalCount) {
          throw new UsageAccountingBatchAdmissionError('detail_count', ['contributionPages', 'totalCount']);
        }
        const end = held.rows.length + page.rows.length;
        if (end > page.totalCount || (page.nextOffset === null
          ? end !== page.totalCount : page.nextOffset !== end || page.rows.length === 0)) {
          throw new UsageAccountingBatchAdmissionError('detail_completion', ['contributionPages', 'nextOffset']);
        }
        held.totalCount = page.totalCount;
        for (const row of page.rows) held.rows.push(row);
        if (page.nextOffset === null) {
          pending.delete(key);
          pages.delete(key);
          publish(key, { ...held.value, contributions: held.rows }, 'detail');
        }
      }
    },
    finish(publish: PublishUsageAccountingBatchValue): void {
      for (const key of pending) {
        const missingDetail = pages.has(key);
        publish(key, new UsageAccountingBatchAdmissionError('incomplete_batch', [missingDetail ? 'contributionPages' : 'results']),
          missingDetail ? 'detail' : 'complete');
      }
      pending.clear();
      pages.clear();
    },
  };
}

/** JSON exposes one explicitly incomplete detail page; NDJSON completes that read in one response. */
export function collectUsageAnalyticsBatchDelivery(chunks: Iterable<UsageAnalyticsQueryBatchResponse>): UsageAnalyticsQueryBatchResponse {
  const value: UsageAnalyticsQueryBatchResponse = { v: 1, results: [] };
  for (const chunk of chunks) {
    if (chunk.priceCatalog) value.priceCatalog = chunk.priceCatalog;
    for (const result of chunk.results) value.results.push(result);
    if (chunk.contributionPages) for (const page of chunk.contributionPages) (value.contributionPages ??= []).push(page);
  }
  return value;
}
