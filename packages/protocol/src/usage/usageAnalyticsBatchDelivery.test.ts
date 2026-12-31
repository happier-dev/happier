import { expect, it, vi } from 'vitest';
import { UsageAnalyticsQueryBatchResponseSchema, UsageAnalyticsQueryRequestSchema,
  type UsageAnalyticsContribution, type UsageAnalyticsQueryBatchResponse } from './usageAnalyticsContracts.js';
import { createUsageAnalyticsBatchDeliveryReader, createUsageAnalyticsEvidenceWriter, encodeUsageAnalyticsBatchDelivery, projectUsageAnalyticsBatchDelivery, readUsageContributionProjection } from './usageAnalyticsBatchDelivery.js';
import { allocateUsageOutcomes } from './usageOutcomeAllocation.js';
import { aggregateUsageContributionCosts } from './usageAggregation.js';
import { resolveUsageCostBasis } from './usageCostFacts.js';

const query = UsageAnalyticsQueryRequestSchema.parse({ topLimit: 20 });
const tokens = { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 };
// Reload99 Work census: 5,744 events, served in the caller's existing 20-row pages.
const rows: UsageAnalyticsContribution[] = Array.from({ length: 5_744 }, (_, index) => ({
  id: `event-${index}`, eventCount: 1, observedAtMs: index, sessionId: 'same-session', turnId: `turn-${index % 3}`,
  agentId: 'agent', modelId: 'model', machineId: 'same-machine', projectKey: '/same/long/project/path', workspaceId: null,
  source: 'runtime', sourceContext: { path: 'runtime', execution: 'happier' }, tokens, tokenCategories: tokens,
  cost: { reportedUsd: 0, estimatedUsd: 1, currency: 'USD', costSource: 'pricing_estimate' },
  ...(index % 2 ? { backendMode: null } : {}),
}));
const value = { v: 1 as const,
  totals: { eventCount: rows.length, tokens, cost: { reportedUsd: 0, estimatedUsd: 1, currency: 'USD' } }, contributions: rows };
const batch: UsageAnalyticsQueryBatchResponse = { v: 1, results: [{ query, value }] };
const input = { queries: [query], includeContributions: false, contributionQueries: [query] };

it('omits unused contribution fields for private analysis while keeping Coach source witnesses and exact amounts', () => {
  const contributions = rows.slice(0, 358).map((row, index) => ({ ...row,
    context: { usedTokens: index, windowTokens: 200_000 }, providerAttribution: 'known' as const,
    providerSource: 'native' as const, providerConnectionId: `provider-${index % 2}`,
    cost: { ...row.cost, breakdown: { cacheSavingsUsd: index / 1000 } },
  }));
  const response = { ...batch, results: [{ query, value: { ...value, contributions } }] };
  const deliver = (accept: string) => [...projectUsageAnalyticsBatchDelivery(response, input, true, readUsageContributionProjection(accept))]
    .filter(chunk => chunk.contributionPages).map(chunk => JSON.stringify(encodeUsageAnalyticsBatchDelivery(chunk, 'dictionary-v2')));
  const full = deliver('application/x-ndjson');
  const compact = deliver('application/x-ndjson; contribution-projection=evidence');
  const decoded = compact.flatMap(line => UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(line)).contributionPages ?? [])
    .flatMap(page => page.rows);
  expect(decoded).toEqual(contributions.map(({ context: _context, cost: { breakdown: _breakdown, ...cost }, ...row }) => ({ ...row, cost })));
  expect(compact.join('\n').length).toBeLessThan(full.join('\n').length * 0.8);
});

it('delivers no unused cost-breakdown bytes to Work while conserving every contribution and money basis', () => {
  // Account A's 7D census on reload150: 25,442 contributions; its only cost
  // breakdown is cacheSavingsUsd. Work renders amounts, never savings detail.
  const contributions = Array.from({ length: 25_442 }, (_, index) => ({
    ...rows[index % rows.length]!, id: `work-${index}`,
    cost: { ...rows[index % rows.length]!.cost, breakdown: { cacheSavingsUsd: index / 1000 } },
  }));
  const response = { ...batch, results: [{ query, value: { ...value, contributions } }] };
  const deliver = (work: boolean) => [...projectUsageAnalyticsBatchDelivery(response, input, true, work ? 'work' : undefined)]
    .map(chunk => encodeUsageAnalyticsBatchDelivery(chunk));
  const rich = deliver(false);
  const compact = deliver(true);
  const delivered = compact.map(chunk => UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(JSON.stringify(chunk))))
    .flatMap(chunk => chunk.contributionPages ?? []).flatMap(page => page.rows);
  expect(delivered.reduce((sum, row) => sum + (row.cost.breakdown === undefined ? 0 : JSON.stringify(row.cost.breakdown).length), 0)).toBe(0);
  expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(rich).length);
  expect(delivered.map(row => row.id)).toEqual(contributions.map(row => row.id));
  expect(delivered.map(row => row.tokens)).toEqual(contributions.map(row => row.tokens));
  for (const mode of ['auto', 'reported', 'estimated', 'api_equivalent'] as const) {
    expect(delivered.map(row => resolveUsageCostBasis(row.cost, mode)))
      .toEqual(contributions.map(row => resolveUsageCostBasis(row.cost, mode)));
    expect(resolveUsageCostBasis(aggregateUsageContributionCosts(delivered, mode), mode))
      .toEqual(resolveUsageCostBasis(aggregateUsageContributionCosts(contributions, mode), mode));
  }
  const allocated = allocateUsageOutcomes({ contributions: delivered, evidence: [] });
  expect(allocated.allocations).toHaveLength(contributions.length);
  expect(new Set(allocated.allocations.map(row => row.contributionId)).size).toBe(contributions.length);
  expect(allocated.allocations.map(row => row.contributionId)).toEqual(delivered.map(row => row.id));
  expect(delivered.reduce((sum, row) => sum + row.tokens.total!, 0)).toBe(contributions.length);
  expect(allocated.allocations.every(row => row.outcome === null)).toBe(true);
  // Rich exports retain their admitted detail.
  expect(rich.flatMap(chunk => chunk.contributionPages ?? []).every(page =>
    !Array.isArray(page.rows) && page.rows.values.some(value => value !== null && typeof value === 'object' && 'breakdown' in value))).toBe(true);
});

it('shrinks repeated contribution operands within each requested page and preserves every admitted value', () => {
  const original = [...projectUsageAnalyticsBatchDelivery(batch, input, true, 'work')];
  const encoded = original.map(chunk => encodeUsageAnalyticsBatchDelivery(chunk));
  const admitted = encoded.map(chunk => UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(JSON.stringify(chunk))));
  expect(admitted).toEqual(original);
  expect(admitted.flatMap(chunk => chunk.contributionPages ?? []).flatMap(page => page.rows)).toEqual(rows);
  const originalPages = original.flatMap(chunk => chunk.contributionPages ?? []);
  const encodedPages = encoded.flatMap(chunk => chunk.contributionPages ?? []);
  // Relative cost contract over repeated real operands, not a runtime size ceiling.
  expect(JSON.stringify(encodedPages).length).toBeLessThan(JSON.stringify(originalPages).length / 2);
});

it('sends shared contribution fields once per page while preserving ordered detail and money', () => {
  const pages = [...projectUsageAnalyticsBatchDelivery(batch, input, true, 'work')];
  const wire = pages.map(chunk => JSON.stringify(encodeUsageAnalyticsBatchDelivery(chunk, 'dictionary-v2')));
  const legacy = pages.map(chunk => JSON.stringify(encodeUsageAnalyticsBatchDelivery(chunk)));
  expect(wire.join('\n').length).toBeLessThan(legacy.join('\n').length * 0.85);
  expect(wire.map(chunk => UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(chunk)))).toEqual(pages);
});

it('writes each evidence text and query once across the response, preserving every page', () => {
  const pages = [...projectUsageAnalyticsBatchDelivery(batch, input, true, 'evidence')];
  const write = createUsageAnalyticsEvidenceWriter(input);
  const read = createUsageAnalyticsBatchDeliveryReader(input.queries);
  const wire = pages.map(chunk => JSON.stringify(write(chunk)));
  expect(wire.join('\n').match(/same\/long\/project\/path/g)).toHaveLength(1);
  expect(wire.join('\n').match(/"topLimit":20/g)).toHaveLength(1);
  for (const [index, line] of wire.entries()) {
    expect(read(JSON.parse(line))).toEqual({ success: true, data: pages[index] });
  }
  const last = JSON.parse(wire.at(-1)!);
  const newReader = createUsageAnalyticsBatchDeliveryReader(input.queries);
  expect(newReader(last).success).toBe(false);
  last.contributionPages[0].query = 99;
  expect(read(last).success).toBe(false);
});

it('frames the remaining NDJSON rows independently of ranking and preserves JSON page size', () => {
  const contributionOffset = 17;
  const read = (topLimit: number, stream: boolean) => {
    const requested = { ...query, topLimit };
    return [...projectUsageAnalyticsBatchDelivery({ ...batch, results: [{ query: requested, value }] },
      { ...input, queries: [requested], contributionQueries: [requested], contributionOffset }, stream)];
  };
  const json = read(query.topLimit, false).flatMap(chunk => chunk.contributionPages ?? []);
  expect(json).toEqual([{ query, offset: contributionOffset, totalCount: rows.length,
    nextOffset: contributionOffset + query.topLimit, rows: rows.slice(contributionOffset, contributionOffset + query.topLimit) }]);

  const stream = read(query.topLimit, true);
  const expected = rows.slice(contributionOffset);
  const chunks = stream.flatMap(chunk => chunk.contributionPages ?? []);
  expect(chunks.map(page => page.rows.length)).toEqual([...Array.from({ length: 22 }, () => 256), 95]);
  expect(read(1, true).flatMap(chunk => chunk.contributionPages ?? [])).toHaveLength(chunks.length);
  for (const encoding of [undefined, 'dictionary', 'dictionary-v2'] as const) {
    const pages = stream.flatMap(chunk => UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(JSON.stringify(
      encoding ? encodeUsageAnalyticsBatchDelivery(chunk, encoding) : chunk))).contributionPages ?? []);
    expect(pages.flatMap(page => page.rows)).toEqual(expected);
    let offset = contributionOffset;
    for (const page of pages) {
      expect(page.query).toEqual(query);
      expect(page.offset).toBe(offset);
      expect(page.totalCount).toBe(rows.length);
      expect(page.rows.length).toBeGreaterThan(0);
      offset += page.rows.length;
      expect(page.nextOffset).toBe(offset === rows.length ? null : offset);
    }
  }
});

it('checks and expands each dictionary row in one pass while admitting its full contribution', () => {
  const page = { query, offset: 0, totalCount: 1, nextOffset: null, rows: rows.slice(0, 1) };
  const encoded = encodeUsageAnalyticsBatchDelivery({ v: 1, results: [], contributionPages: [page] });
  const dictionary = encoded.contributionPages![0]!.rows;
  if (Array.isArray(dictionary)) throw new Error('Expected the dictionary wire encoding');
  let lengthReads = 0;
  const indices = dictionary.indices.map(row => {
    if (!Array.isArray(row)) throw new Error('Expected a dense dictionary row');
    return row;
  });
  const observed = indices.map(row => new Proxy(row, {
    get(target, key, receiver) {
      if (key === 'length') lengthReads++;
      return Reflect.get(target, key, receiver);
    },
  }));
  const withIndices = (indices: typeof dictionary.indices) => ({ ...encoded,
    contributionPages: [{ ...page, rows: { ...dictionary, indices } }] });
  const plain = UsageAnalyticsQueryBatchResponseSchema.parse({ v: 1, results: [], contributionPages: [page] });
  expect(JSON.stringify(UsageAnalyticsQueryBatchResponseSchema.parse(withIndices(observed)))).toBe(JSON.stringify(plain));
  expect(lengthReads).toBe(dictionary.indices.length);
  for (const index of [-1, 0.5, dictionary.values.length, undefined, '0', NaN]) {
    const invalid = Object.assign([...indices[0]!], { 0: index });
    expect(UsageAnalyticsQueryBatchResponseSchema.safeParse(withIndices([invalid])).success).toBe(false);
  }
  expect(UsageAnalyticsQueryBatchResponseSchema.safeParse(withIndices([[]])).success).toBe(false);
  const sparse = [...indices[0]!];
  Reflect.deleteProperty(sparse, 0);
  expect(UsageAnalyticsQueryBatchResponseSchema.safeParse(withIndices([sparse])).success).toBe(false);
});

it('validates each referenced dictionary value once per field, including during row expansion', () => {
  const page = { query, offset: 0, totalCount: query.topLimit, nextOffset: null, rows: rows.slice(0, query.topLimit) };
  const encoded = encodeUsageAnalyticsBatchDelivery({ v: 1, results: [], contributionPages: [page] });
  const dictionary = encoded.contributionPages![0]!.rows;
  if (Array.isArray(dictionary)) throw new Error('Expected the dictionary wire encoding');
  let tokenReads = 0;
  const sharedTokens = { ...tokens, get total() { tokenReads++; return tokens.total; } };
  const first = dictionary.indices[0];
  if (!Array.isArray(first)) throw new Error('Expected a dense dictionary row');
  const valueIndex = first[dictionary.fields.indexOf('tokens')];
  if (typeof valueIndex !== 'number') throw new Error('Expected a token dictionary reference');
  const values = dictionary.values.map((value, index) => index === valueIndex ? sharedTokens : value);
  const parse = (nextValues: unknown[]) => UsageAnalyticsQueryBatchResponseSchema.safeParse({ ...encoded,
    contributionPages: [{ ...page, rows: { ...dictionary, values: nextValues } }] });
  const result = parse(values);
  expect(result.success && result.data.contributionPages?.[0]?.rows).toEqual(page.rows);
  // Both tokens and tokenCategories reference these bytes and apply their own schemas.
  expect(tokenReads).toBe(2);
  values[valueIndex] = { ...tokens, total: 'invalid' };
  expect(parse(values).success).toBe(false);
});

it('admits dictionary constants and omitted operands under the same row contract as plain frames', () => {
  const page = { query, offset: 0, totalCount: 2, nextOffset: null, rows: rows.slice(0, 2) };
  const frame = { v: 1 as const, results: [], contributionPages: [page] };
  const dictionary = encodeUsageAnalyticsBatchDelivery(frame, 'dictionary-v2').contributionPages![0]!.rows;
  if (Array.isArray(dictionary)) throw new Error('Expected the dictionary wire encoding');
  const admit = (nextRows: unknown) => UsageAnalyticsQueryBatchResponseSchema.safeParse({
    ...frame, contributionPages: [{ ...page, rows: nextRows }],
  });
  const plain = UsageAnalyticsQueryBatchResponseSchema.parse(frame);
  expect(admit(dictionary)).toMatchObject({ success: true, data: plain });
  const { agentId: _agentId, ...missing } = dictionary.constants!;
  for (const constants of [missing, { ...dictionary.constants, agentId: [] },
    { ...dictionary.constants, cost: { ...page.rows[0]!.cost, madeUp: 0 } }]) {
    expect(admit({ ...dictionary, constants }).success).toBe(false);
  }
  // An unused operand has no row contract. A blank index omits an optional
  // field, and a null-valued operand retains that explicitly supplied null.
  expect(admit({ ...dictionary, values: [...dictionary.values, []] })).toMatchObject({ success: true, data: plain });
  expect(Object.hasOwn(plain.contributionPages![0]!.rows[0]!, 'backendMode')).toBe(false);
  expect(plain.contributionPages![0]!.rows[1]!.backendMode).toBeNull();
});

it.each([0, 1])('preserves the witnessed detail population with %i rows', count => {
  const response = { ...batch, results: [{ query, value: { ...value,
    contributions: rows.slice(0, count) } }] };
  const chunks = [...projectUsageAnalyticsBatchDelivery(response, input, true, 'work')];
  expect(chunks.map(chunk => UsageAnalyticsQueryBatchResponseSchema.parse(encodeUsageAnalyticsBatchDelivery(chunk))))
    .toEqual(chunks);
});

it('preserves carried Session membership when a compact response has no contributions', () => {
  const sessionIds = ['historical-session'];
  const sessionMembership = { turns: [{ sessionId: 'historical-session', turnId: 'historical-turn',
    executions: ['outside' as const] }] };
  const response: UsageAnalyticsQueryBatchResponse = { v: 1, results: [{ query, value: {
    v: 1, totals: value.totals, sessionIds, sessionMembership,
  } }] };
  const chunks = [...projectUsageAnalyticsBatchDelivery(response,
    { ...input, contributionQueries: [], sessionQueries: [query] }, false)];
  const delivered = UsageAnalyticsQueryBatchResponseSchema.parse(chunks[1]).results[0];
  expect(delivered).toEqual({ query, value: { v: 1, totals: value.totals, sessionIds, sessionMembership } });
});

it.each([0, 1])('derives current Session membership from %i present contributions', count => {
  const response: UsageAnalyticsQueryBatchResponse = { v: 1, results: [{ query, value: { ...value,
    contributions: rows.slice(0, count), sessionIds: ['stale-session'], sessionMembership: { turns: [] },
  } }] };
  const chunks = [...projectUsageAnalyticsBatchDelivery(response,
    { ...input, contributionQueries: [], sessionQueries: [query] }, false)];
  const delivered = UsageAnalyticsQueryBatchResponseSchema.parse(chunks[1]).results[0];
  expect(delivered).toMatchObject({ value: {
    sessionIds: count === 0 ? [] : ['same-session'],
    sessionMembership: { turns: count === 0 ? [] : [{ sessionId: 'same-session', turnId: 'turn-0', executions: ['happier'] }] },
  } });
});

it.each([
  { fields: ['id'], values: ['private-value'], indices: [[1]] },
  { fields: ['id'], values: ['private-value'], indices: [[]] },
  { fields: ['id'], values: ['private-value'], indices: [[0]], constants: { id: 'shadow' } },
  { fields: ['id'], values: ['private-value'], indices: [[0]], constants: { unknownField: null } },
  { fields: ['id', 'id'], values: ['private-value'], indices: [[0, 0]] },
  { fields: ['__proto__'], values: ['private-value'], indices: [[0]] },
  { fields: ['id'], values: [23], indices: [[0]] },
])('rejects malformed dictionaries and invalid reconstructed contribution rows', rows => {
  expect(UsageAnalyticsQueryBatchResponseSchema.safeParse({ v: 1, results: [], contributionPages: [{
    query, offset: 0, totalCount: 1, nextOffset: null, rows,
  }] }).success).toBe(false);
});

it('interns primitive operands directly while preserving JSON dictionary identity and first occurrence', () => {
  const page = { query, offset: 0, totalCount: 2, nextOffset: null,
    rows: [
      { ...rows[0]!, id: '1', eventCount: 1, modelId: JSON.stringify(tokens) },
      { ...rows[1]!, id: '2', eventCount: 1, modelId: JSON.stringify(tokens), tokens: { ...tokens } },
    ],
  };
  const stringify = JSON.stringify;
  const observed = vi.spyOn(JSON, 'stringify');
  let encoded;
  let primitiveSerializations: number;
  try {
    encoded = encodeUsageAnalyticsBatchDelivery({ v: 1, results: [], contributionPages: [page] });
    primitiveSerializations = observed.mock.calls.filter(([value]) => value === null || typeof value !== 'object').length;
  } finally {
    observed.mockRestore();
  }
  expect(primitiveSerializations).toBe(0);
  const dictionary = encoded.contributionPages?.[0]?.rows;
  expect(dictionary).toMatchObject({
    values: ['1', 1, 0, 'same-session', 'turn-0', 'agent', stringify(tokens), 'same-machine',
      '/same/long/project/path', null, 'runtime', page.rows[0]!.sourceContext, tokens, page.rows[0]!.cost, '2', 'turn-1'],
  });
  expect(UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(stringify(encoded))).contributionPages).toEqual([page]);
});
