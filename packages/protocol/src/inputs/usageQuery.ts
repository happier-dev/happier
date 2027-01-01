import { usageScopeFilterDimensions } from '../usage/usageFilterOptions.js';
import { USAGE_ANALYTICS_COST_MODES } from '../usage/usageVocabularyV1.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { projectNativeJsonValueForTransport } from '../json/strictJsonValue.js';
import { canonicalUsageEngineTimelineDemand, UsageAnalyticsQueryRequestSchema, UsageAnalyticsQueryFiltersSchema, UsageAnalyticsBreakdownDimensionSchema, type UsageAnalyticsQueryRequest } from '../usage/usageAnalyticsContracts.js';
import type { InputFieldHint, InputOption } from './inputFields.js';
import { resolveUsageBucketBounds } from '../usage/usageCalendar.js';

export const UsageRelativePeriodSchema = z.enum(['today', '7days', '30days', '90days', 'year', 'all']);
export type UsageRelativePeriod = z.infer<typeof UsageRelativePeriodSchema>;

/** Presentation identity, not an accounting HTTP clause. Evidence-backed measures retain their unit. */
export const UsageAccountingMetricSchema = z.enum(['tokens', 'cost']);
export type UsageAccountingMetric = z.infer<typeof UsageAccountingMetricSchema>;
export const UsagePresentationMetricSchema = z.enum(['tokens', 'cost', 'sessions', 'busy', 'steering', 'peakParallel']);
export type UsagePresentationMetric = z.infer<typeof UsagePresentationMetricSchema>;

/** Personal usage input. Authority is captured by the host, never carried by the query. */
export const UsageQuerySchema = lazyZodSchema(() => {
  const clauses = UsageAnalyticsQueryRequestSchema.shape;
  const filters = UsageAnalyticsQueryFiltersSchema.shape;
  return z.strictObject({
    // Explicit exclusion keeps stored-read projections from dropping rolling intent into an empty absolute range.
    period: z._default(z.union([z.extend(clauses.dateRange._zod.def.innerType, { relative: z.optional(z.never()) }), z.strictObject({ relative: UsageRelativePeriodSchema,
      startMs: z.optional(z.never()), endMs: z.optional(z.never()) })]), {}),
    agents: z._default(filters.agentIds._zod.def.innerType, []),
    machines: z._default(filters.machineIds._zod.def.innerType, []),
    projects: z._default(filters.projectKeys._zod.def.innerType, []),
    sources: z._default(filters.sources._zod.def.innerType, []),
    execution: filters.execution,
    session: z._default(z.nullable(z.union([filters.sessionIds._zod.def.innerType._zod.def.element, filters.sessionIds._zod.def.innerType])), null),
    costBasis: z._default(clauses.costMode._zod.def.innerType, 'auto'),
    metric: z._default(UsagePresentationMetricSchema, 'tokens'),
    // Host projection demand; accounting transport never receives this clause.
    includeAccounting: z._default(z.boolean(), true),
    includeContributions: z._default(z.boolean(), false),
    includeComparison: z._default(z.boolean(), true),
    includeQuotaHistory: z._default(z.boolean(), true),
    // Host-only exact curve and ended-window demand. Omitted preserves direct callers.
    includeQuotaExactHistory: z.optional(z.boolean()),
    // Host-only. An omitted clause preserves waiting-work reads for direct callers.
    includeQuotaPendingWork: z.optional(z.literal(false)),
    // Host demand; omitted retains current-allowance reads for direct callers.
    includeQuota: z.optional(z.boolean()),
    includeSessionEvidence: z._default(z.boolean(), true),
    // Omitted preserves direct callers; widgets request Coach only when they render it.
    includeCoach: z.optional(z.boolean()),
    includeTranscriptEvidence: z._default(z.boolean(), true),
    // Host-only compact read. Explicit history conversion still uses the history owner.
    deferUnconvertedTranscripts: z.optional(z.literal(true)),
    includeWorkEvidence: z._default(z.boolean(), true),
    workProjection: z._default(z.enum(['summary', 'detail']), 'detail'),
    breakdown: z._default(clauses.breakdowns._zod.def.innerType, []),
    modelIds: z._default(filters.modelIds._zod.def.innerType, []),
    workspaceIds: z._default(filters.workspaceIds._zod.def.innerType, []),
    backendModes: z._default(filters.backendModes._zod.def.innerType, []),
    ...z.omit(UsageAnalyticsQueryRequestSchema, { dateRange: true, costMode: true, breakdowns: true, filters: true }).shape,
  });
});
export type UsageQuery = z.infer<typeof UsageQuerySchema>;

/** Private Coach checks and Work allocation consume accounting rows; transcript evidence uses admitted turns. */
export function usageQueryNeedsContributionRows(query: UsageQuery): boolean {
  return query.includeContributions || query.population !== 'public_eligible_personal'
    && (usageQueryNeedsCoachAccounting(query)
      || query.includeWorkEvidence && query.workProjection !== 'summary');
}

export function usageQueryNeedsCoachAccounting(query: UsageQuery): boolean {
  return query.includeSessionEvidence && query.includeCoach !== false;
}

/** Source inventory is metadata, independent of accounting period, metric and cost basis. */
export const UsageSourceInventoryScopeSchema = lazyZodSchema(() => z.pick(UsageQuerySchema, { agents: true, machines: true, sources: true }));
export type UsageSourceInventoryScope = z.infer<typeof UsageSourceInventoryScopeSchema>;

export const UsageQueryBatchInputSchema = lazyZodSchema(() => z.strictObject({ queries: z.array(UsageQuerySchema).check(z.minLength(1)) }));
export type UsageQueryBatchInput = z.infer<typeof UsageQueryBatchInputSchema>;

const sortedSet = (values: readonly string[]) => [...new Set(values)].sort();
// Only the owner inserts frozen copies. Unknown caller objects are always revalidated.
const normalizedQueryKeys = new WeakMap<UsageQuery, string | null>();
const normalizedBatchKeys = new WeakMap<UsageQueryBatchInput, string | null>();

/** Canonical semantic identity includes every admitted filter and output clause. */
export function normalizeUsageQuery(value: unknown): UsageQuery {
  if (typeof value === 'object' && value !== null && normalizedQueryKeys.has(value as UsageQuery)) return value as UsageQuery;
  const query = UsageQuerySchema.parse(value);
  const sessions = query.session === null ? [] : typeof query.session === 'string' ? [query.session] : query.session;
  const normalized: UsageQuery = { ...query,
    population: query.population ?? 'all_personal_history',
    includeQuotaExactHistory: query.includeQuotaExactHistory === false ? false : undefined,
    agents: sortedSet(query.agents), machines: sortedSet(query.machines), projects: sortedSet(query.projects),
    sources: sortedSet(query.sources), session: sessions.length ? sortedSet(sessions) : null,
    modelIds: sortedSet(query.modelIds), workspaceIds: sortedSet(query.workspaceIds), backendModes: sortedSet(query.backendModes),
    breakdown: [...new Set(query.breakdown)].sort(),
    scopeKeyDimensions: query.scopeKeyDimensions?.slice().sort(),
    includeInsights: query.includeInsights ?? false, includeActivity: query.includeActivity ?? false,
    includeLeaders: query.includeLeaders ?? false, includeModelTimeline: query.includeModelTimeline ?? false,
    includeEngineTimeline: canonicalUsageEngineTimelineDemand(query),
    includeMessageStats: query.includeMessageStats ?? false,
    includePriceCatalog: query.includePriceCatalog === false ? false : undefined,
    includeQuota: query.includeQuota === false ? false : undefined,
    includeCoach: query.includeCoach === false ? false : undefined,
    ...(query.includeActivity ? { activityResolution: query.activityResolution ?? 'both' } : { activityResolution: undefined }),
  };
  Object.freeze(normalized.period);
  for (const values of [normalized.agents, normalized.machines, normalized.projects, normalized.sources,
    normalized.modelIds, normalized.workspaceIds, normalized.backendModes, normalized.breakdown]) Object.freeze(values);
  if (normalized.scopeKeyDimensions) Object.freeze(normalized.scopeKeyDimensions);
  if (normalized.session !== null && Array.isArray(normalized.session)) Object.freeze(normalized.session);
  Object.freeze(normalized);
  normalizedQueryKeys.set(normalized, null);
  return normalized;
}

export function resolveUsageScopeDefaultPeriod(session?: UsageQuery['session']): UsageRelativePeriod {
  return session?.length ? 'all' : '7days';
}

/** One accounting population for toolbar and Action choices. Scope chips list their
 * alternatives, while the admitted calendar, Session, and other constraints stay in force.
 * An omitted period takes the Usage query schema's open-start default. */
export function buildUsageScopeInventoryQuery(input: Readonly<Record<string, unknown>>): UsageQuery {
  // A draft can contain Action or widget fields in addition to the Usage operands.
  const scope = Object.fromEntries(Object.keys(UsageQuerySchema.shape)
    .filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]]));
  return normalizeUsageQuery({
    ...scope,
    agents: [], machines: [], projects: [], sources: [],
    metric: 'tokens', breakdown: [], scopeKeyDimensions: Object.values(usageScopeFilterDimensions), includeAccounting: true,
    includeContributions: false, includeSeries: false, includeInsights: false, includeActivity: false,
    includePriceCatalog: false,
    includeLeaders: false, includeModelTimeline: false, includeEngineTimeline: undefined, includeMessageStats: false,
    includeComparison: false, includeQuotaHistory: false, includeQuotaExactHistory: false, includeQuota: false,
    includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false, includeCoach: false,
  });
}

export function getUsageQueryKey(value: unknown): string {
  const query = normalizeUsageQuery(value);
  let key = normalizedQueryKeys.get(query);
  if (key == null) {
    // Admission leaves scalar fields/string sets and one period object. Keep
    // canonical property order without cloning/revalidating this immutable input.
    // The mapped type makes a newly nested query clause require updating this path.
    const keyInput: { [K in keyof UsageQuery]: K extends 'period' ? UsageQuery[K]
      : string | number | boolean | readonly string[] | null | undefined } = query;
    key = JSON.stringify(keyInput, [...Object.keys(keyInput), ...Object.keys(keyInput.period)].sort());
    normalizedQueryKeys.set(query, key);
  }
  return key;
}

/** A batch is a semantic set, not a source of result ordering or another query dialect. */
export function normalizeUsageQueryBatchInput(value: unknown): UsageQueryBatchInput {
  if (typeof value === 'object' && value !== null && normalizedBatchKeys.has(value as UsageQueryBatchInput)) return value as UsageQueryBatchInput;
  const input = UsageQueryBatchInputSchema.parse(value);
  const keyed = new Map(input.queries.map(candidate => {
    const query = normalizeUsageQuery(candidate);
    return [getUsageQueryKey(query), query] as const;
  }));
  const normalized = { queries: [...keyed].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([, query]) => query) };
  Object.freeze(normalized.queries);
  Object.freeze(normalized);
  normalizedBatchKeys.set(normalized, null);
  return normalized;
}

export function getUsageQueryBatchKey(value: unknown): string {
  const batch = normalizeUsageQueryBatchInput(value);
  let key = normalizedBatchKeys.get(batch);
  if (key == null) {
    key = '{"queries":[' + batch.queries.map(getUsageQueryKey).join(',') + ']}';
    normalizedBatchKeys.set(batch, key);
  }
  return key;
}

/** Resolve rolling intent only at the read boundary; persisted inputs and semantic keys stay relative. */
export function resolveUsageQueryPeriod(query: Pick<UsageQuery, 'period' | 'timeZoneOffsetMinutes'>, nowMs: number): NonNullable<UsageAnalyticsQueryRequest['dateRange']> {
  if (query.period.relative === undefined) return query.period;
  const relative = query.period.relative;
  const today = resolveUsageBucketBounds('day', nowMs, query.timeZoneOffsetMinutes).bucketStartMs;
  if (relative === 'today') return { startMs: today, endMs: nowMs };
  if (relative === 'all') return { endMs: nowMs };
  const days = { '7days': 7, '30days': 30, '90days': 90, year: 365 }[relative];
  return { startMs: today - (days - 1) * 86_400_000, endMs: nowMs };
}

/**
 * `projectScopeKeys` (the Account's `resolveSessionProjectScopeV1`, owner 11-08) asks for every key a selected Project's
 * usage may carry: a checkout keeps the key it was stamped with when it joins or leaves a Project.
 */
export function usageQueryToAnalyticsRequest(value: UsageQuery, nowMs = Date.now(),
  projectScopeKeys?: (projectKey: string) => Iterable<string>): UsageAnalyticsQueryRequest {
  const query = normalizeUsageQuery(value);
  const { period: _period, agents, machines, projects, sources, execution, session, costBasis, metric: _metric,
    includeAccounting: _accounting, includeContributions: _contributions, includeComparison: _comparison,
    includeQuotaHistory: _quotaHistory, includeQuotaExactHistory: _quotaExactHistory, includeQuotaPendingWork: _quotaPendingWork,
    includeQuota: _quota, includeSessionEvidence: _sessionEvidence, includeCoach: _coach, includeTranscriptEvidence: _transcriptEvidence,
    deferUnconvertedTranscripts: _deferTranscripts, includeWorkEvidence: _workEvidence, workProjection: _workProjection, breakdown,
    modelIds, workspaceIds, backendModes, population, ...clauses } = query;
  const selected = (values: string[]) => values.length ? values : undefined;
  // An explicit opt-out lets the Home send computed prices without local repricing operands.
  return UsageAnalyticsQueryRequestSchema.parse({ ...clauses, includePriceCatalog: clauses.includePriceCatalog !== false,
    ...(population === 'public_eligible_personal' ? { population } : {}),
    dateRange: resolveUsageQueryPeriod(query, nowMs), costMode: costBasis, breakdowns: breakdown,
    filters: { agentIds: selected(agents), machineIds: selected(machines),
      projectKeys: selected(projectScopeKeys ? [...new Set(projects.flatMap(project => [...projectScopeKeys(project)]))] : projects), sources: selected(sources),
      ...(execution === undefined ? {} : { execution }),
      sessionIds: session === null ? undefined : typeof session === 'string' ? [session] : session,
      modelIds: selected(modelIds), workspaceIds: selected(workspaceIds), backendModes: selected(backendModes) },
  });
}

export function usageAnalyticsRequestToQuery(value: z.input<typeof UsageAnalyticsQueryRequestSchema>, presentation: Readonly<{ metric?: UsageQuery['metric'] }> = {}): UsageQuery {
  const { dateRange, filters, costMode, breakdowns, includePriceCatalog, ...clauses } = UsageAnalyticsQueryRequestSchema.parse(value);
  return normalizeUsageQuery({ ...clauses, includePriceCatalog, period: dateRange, agents: filters?.agentIds, machines: filters?.machineIds,
    projects: filters?.projectKeys, sources: filters?.sources, ...(filters?.execution === undefined ? {} : { execution: filters.execution }), session: filters?.sessionIds ?? null,
    costBasis: costMode, breakdown: breakdowns, modelIds: filters?.modelIds, workspaceIds: filters?.workspaceIds,
    backendModes: filters?.backendModes, ...presentation });
}

const breakdownLabels = {
  agent: 'Agent', model: 'Model', session: 'Session', project: 'Project', workspace: 'Workspace',
  backendMode: 'Backend mode', source: 'Source', machine: 'Machine',
} satisfies Record<z.infer<typeof UsageAnalyticsBreakdownDimensionSchema>, string>;
const editableBreakdownDimensions = ['agent', 'model', 'project', 'source', 'machine'] as const satisfies readonly z.infer<typeof UsageAnalyticsBreakdownDimensionSchema>[];

/** Array-valued choices keep the UsageQuery contract, including existing multi-dimension pins. */
export function readUsageGroupByOptions(value: unknown): readonly InputOption[] {
  const options: InputOption[] = [{ value: [], label: 'Default' },
    ...editableBreakdownDimensions.map(dimension => ({ value: [dimension], label: breakdownLabels[dimension] }))];
  const stored = UsageQuerySchema.shape.breakdown.safeParse(value);
  if (stored.success && !options.some(option => JSON.stringify(option.value) === JSON.stringify(stored.data))) {
    options.push({ value: stored.data, label: stored.data.map(dimension => breakdownLabels[dimension]).join(' · ') });
  }
  return options;
}

/** The Period presets' English names: the Period choice here and an anonymous profile's period title. */
export const USAGE_RELATIVE_PERIOD_LABELS_EN = {
  today: 'Today', '7days': 'Last 7 days', '30days': 'Last 30 days', '90days': 'Last 90 days', year: 'Last year', all: 'All time',
} satisfies Record<UsageRelativePeriod, string>;

/**
 * The Period's few named choices, offered in place like any other fixed choice. A stored range that is
 * not one of them (a custom range copied from the Usage page) stays listed, so it keeps its name.
 */
export function readUsagePeriodOptions(value: unknown): readonly InputOption[] {
  const stored = value === undefined ? undefined : UsageQuerySchema.shape.period.safeParse(value);
  const range = stored?.success && stored.data.relative === undefined ? stored.data : null;
  // An unbounded range is All time as the Usage page stores it; it takes the All time slot, never a second one.
  const unbounded = range !== null && range.startMs === undefined && range.endMs === undefined;
  const options = UsageRelativePeriodSchema.options.map((relative): InputOption => {
    const value: InputOption['value'] = relative === 'all' && unbounded ? {} : { relative };
    return { value, label: USAGE_RELATIVE_PERIOD_LABELS_EN[relative] };
  });
  if (range !== null && !unbounded) options.push({ value: projectNativeJsonValueForTransport(range), label: 'Custom range' });
  return options;
}

/** The breakdowns widget really draws several dimensions; ordinary widgets choose one grouping. */
export const USAGE_MULTI_BREAKDOWN_INPUT_FIELD: InputFieldHint = {
  path: 'breakdown', title: 'Breakdown', widget: 'multiselect', contextMode: 'own', required: false,
  options: editableBreakdownDimensions.map(value => ({ value, label: breakdownLabels[value] })),
};

/** Same independently editable paths for widget, group and ordinary input editors. */
export const USAGE_QUERY_INPUT_FIELDS: readonly InputFieldHint[] = [
  { path: 'period', title: 'Period', widget: 'select', inputType: { hostType: 'usageQuery', field: 'period' }, optionsSourceId: 'usage.query.period', contextMode: 'follow' },
  { path: 'agents', title: 'Agents', widget: 'multiselect', optionsSourceId: 'usage.filters.agents', placeholder: 'All agents', contextMode: 'follow', required: false },
  { path: 'machines', title: 'Machines', widget: 'multiselect', optionsSourceId: 'usage.filters.machines', placeholder: 'All machines', contextMode: 'follow', required: false },
  { path: 'projects', title: 'Projects', widget: 'multiselect', optionsSourceId: 'usage.filters.projects', placeholder: 'All projects', contextMode: 'follow', required: false },
  { path: 'sources', title: 'Sources', widget: 'multiselect', optionsSourceId: 'usage.filters.sources', placeholder: 'All sources', contextMode: 'follow', required: false },
  { path: 'session', title: 'Session', widget: 'select', inputType: { hostType: 'usageQuery', field: 'session' }, contextMode: 'follow', visibleWhenContextSlot: 'session' },
  { path: 'costBasis', title: 'Cost basis', widget: 'select', contextMode: 'follow',
    options: USAGE_ANALYTICS_COST_MODES.map(value => ({ value,
      label: { auto: 'Automatic', reported: 'Reported', estimated: 'Estimated', api_equivalent: 'API equivalent' }[value] })) },
  { path: 'metric', title: 'Metric', widget: 'select', contextMode: 'own', options: [
    { value: 'tokens', label: 'Tokens' }, { value: 'cost', label: 'Cost' },
    { value: 'sessions', label: 'Sessions' }, { value: 'busy', label: 'Busy time' },
    { value: 'steering', label: 'Accepted steers' }, { value: 'peakParallel', label: 'Peak parallel' },
  ] },
  { path: 'breakdown', title: 'Group by', widget: 'select', contextMode: 'own', optionsSourceId: 'usage.query.breakdown' },
];

/** Explicit Account-scoped history reads share one operation and one progress owner. */
export const USAGE_HISTORY_OPERATIONS = ['read', 'status', 'cancel'] as const;
export const UsageHistoryReadInputSchema = lazyZodSchema(() => z.strictObject({
    query: UsageQuerySchema,
    operation: z._default(z.enum(USAGE_HISTORY_OPERATIONS), 'read'),
}));
export type UsageHistoryReadInput = z.infer<typeof UsageHistoryReadInputSchema>;

export const UsageHistoryReadProgressSchema = lazyZodSchema(() => z.strictObject({
    selected: z.number().check(z.int(), z.nonnegative()),
    notRead: z.number().check(z.int(), z.nonnegative()),
    completed: z.number().check(z.int(), z.nonnegative()),
    failed: z.number().check(z.int(), z.nonnegative()),
}));
export type UsageHistoryReadProgress = Readonly<z.infer<typeof UsageHistoryReadProgressSchema>>;
export const UsageHistoryReadStateSchema = lazyZodSchema(() => z.strictObject({
    status: z.enum(['idle', 'reading', 'complete', 'cancelled', 'partial']),
    errorCode: z.optional(z.string().check(z.minLength(1))),
    progress: UsageHistoryReadProgressSchema,
}));
export type UsageHistoryReadState = Readonly<{
    status: z.infer<typeof UsageHistoryReadStateSchema>['status'];
    errorCode?: string;
    progress: UsageHistoryReadProgress;
}>;
