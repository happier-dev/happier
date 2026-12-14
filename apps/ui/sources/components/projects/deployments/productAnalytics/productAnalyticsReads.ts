import type {
  TelemetryAnalyticsInput,
  TelemetryAnalyticsResult,
  TelemetryCaptureReads,
} from '../telemetryCaptureReads';
import type {
  ProductAnalyticsData,
  ProductBreakdownList,
  ProductDeployMarker,
  ProductDeployImpact,
  ProductDeviceKind,
  ProductFilter,
  ProductFilterDimension,
  ProductFunnel,
  ProductFunnelEdit,
  ProductFunnelOption,
  ProductKpi,
  ProductLiveNow,
  ProductReadiness,
  ProductRetention,
  ProductTrendBucket,
} from './productAnalyticsModel';
import { getProductFunnelStepPath } from './productAnalyticsModel';
import type { ProductBreakdownSegment } from './ProductBreakdownCard';
import { productAnalyticsBreakdownLimit } from '@happier-dev/plugins-telemetry/capture-views';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/database-protocol';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import { HappyError } from '@/utils/errors/errors';

const PAGEVIEW = '$pageview';
const ROWS = productAnalyticsBreakdownLimit - 1;
type ProductImpactMetric = Extract<ProductDeployImpact, { kind: 'compared' }>['metrics'][number];
const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

type Filters = NonNullable<TelemetryAnalyticsInput<'trend'>['filters']>;
type Breakdown = TelemetryAnalyticsResult<'breakdown'>;
type Dimension = TelemetryAnalyticsInput<'breakdown'>['dimension'];
type InitialBreakdowns = Partial<Record<Dimension['kind'], Breakdown | null>>;

/** The page's filter dimensions in the analytics contract's own words (`AnalyticsFilterV1.kind`). */
const FILTER_KIND: Readonly<
  Record<ProductFilterDimension, Filters[number]['kind']>
> = {
  page: 'path',
  source: 'referrer',
  utmSource: 'utm_source',
  campaign: 'utm_campaign',
  event: 'event',
  device: 'device',
  browser: 'browser',
  os: 'os',
  release: 'release',
  service: 'service',
};

export function toAnalyticsFilters(filters: readonly ProductFilter[]): Filters {
  return filters.map(
    (filter) =>
      ({
        kind: FILTER_KIND[filter.dimension],
        operator: filter.operator,
        value: filter.value,
      }) as Filters[number],
  );
}

/** The store's bucket for a window: minutes inside an hour, hours up to a week, days beyond. */
export function productBucketMs(windowMs: number): number {
  return windowMs <= HOUR ? MINUTE : windowMs <= 7 * DAY ? HOUR : DAY;
}

const actorsOf = (row: Breakdown['rows'][number]) =>
  row.uniqueActors ?? row.events;

function listOf(
  result: Breakdown,
  visitors: number | null,
  exclude?: string,
): ProductBreakdownList {
  const rows = result.rows
    .filter((row) => row.key !== exclude)
    .slice(0, ROWS)
    .map((row) => ({
      key: row.key,
      value: actorsOf(row),
      share: visitors ? actorsOf(row) / visitors : null,
      // The breakdown Action reads one window; a row's change needs the previous window's read (not in the contract yet).
      change: null,
    }));
  return { rows, total: result.hasMore ? null : rows.length };
}

const isDevice = (key: string): key is ProductDeviceKind =>
  key === 'desktop' || key === 'mobile' || key === 'tablet';

function readiness(
  trend: TelemetryAnalyticsResult<'trend'>,
  lastEventAt: number | null,
  collector: ProductReadiness | null,
): ProductReadiness {
  if (collector === 'redeploy_required') return 'redeploy_required';
  return trend.totalEvents > 0 || lastEventAt !== null
    ? 'receiving'
    : 'waiting_for_first_data';
}

function funnelOf(
  result: TelemetryAnalyticsResult<'funnelRead'>,
): ProductFunnel | null {
  if (!result.definition || result.steps.length < 2) return null;
  // The measured funnel's own steps: `definition.steps` is only the first funnel's.
  const definition = result.funnels?.find((funnel) => funnel.id === result.activeFunnelId)?.steps
    ?? result.definition.steps;
  return {
    medianSecondsToConvert: result.medianSecondsToConvert ?? null,
    steps: result.steps.map((step, index) => {
      const filter = definition[index]?.propertyFilter;
      const path = step.event === PAGEVIEW ? getProductFunnelStepPath(definition[index]) : null;
      return {
        event: step.event,
        path,
        condition:
          filter && !path
            ? { key: filter.key, value: String(filter.value) }
            : null,
        actors: step.actors,
        conversionFromStart: step.conversionFromStart,
        dropoffFromPrevious: step.dropoffFromPrevious,
        medianSecondsFromPrevious: step.medianSecondsFromPrevious,
        previousConversionFromStart: null,
      };
    }),
  };
}

export function readProductLiveSnapshot(bytes: Uint8Array): ProductLiveNow {
  const snapshot = JSON.parse(new TextDecoder().decode(bytes));
  return projectProductLive(TELEMETRY_ANALYTICS_SCHEMAS_V1.live.result.parse(snapshot.result));
}

export function projectProductLive(result: TelemetryAnalyticsResult<'live'>): ProductLiveNow {
  const last = result.buckets[result.buckets.length - 1];
  return {
    activeVisitors: last ? (last.uniqueActors ?? last.events) : 0,
    eventsPerMinute: last?.events ?? 0,
    minutes: result.buckets
      .slice(-30)
      .map((bucket) => bucket.uniqueActors ?? bucket.events),
    activePages: result.activePages.map((row) => ({
      key: row.key,
      value: actorsOf(row),
    })),
    incoming: result.recentEvents.map((event) => ({
      id: event.id,
      event: event.name,
      path: event.path,
      detail: '',
      at: event.at,
    })),
  };
}

type ProductSelection = Readonly<{
  now: number;
  windowMs: number;
  filters: readonly ProductFilter[];
}>;

function analyticsSelection(input: ProductSelection) {
  const filters = toAnalyticsFilters(input.filters);
  return {
    since: input.now - input.windowMs,
    until: input.now,
    ...(filters.length ? { filters } : {}),
  };
}

export function productTrendInput(selection: ProductSelection, metric: 'visitors' | 'pageviews') {
  return {
    ...analyticsSelection(selection),
    bucketMs: productBucketMs(selection.windowMs),
    ...(metric === 'pageviews' ? { event: PAGEVIEW } : {}),
  };
}

const EMPTY_BREAKDOWN: ProductBreakdownList = Object.freeze({ rows: [], total: 0 });
const BREAKDOWN_DIMENSION = {
  top: { kind: 'path' },
  entry: { kind: 'entry' },
  exit: { kind: 'exit' },
  referrers: { kind: 'referrer' },
  utmSource: { kind: 'utm_source' },
  campaign: { kind: 'utm_campaign' },
  events: { kind: 'event' },
  properties: null,
  browser: { kind: 'browser' },
  os: { kind: 'os' },
} as const satisfies Record<ProductBreakdownSegment, Dimension | null>;

export type ProductViewBreakdown = Exclude<ProductBreakdownSegment, 'events' | 'properties'>;
export type ProductViewChoice =
  | { kind: 'trend'; metric: 'visitors' | 'pageviews' }
  | { kind: 'breakdown'; segment: ProductViewBreakdown };

export function isProductViewBreakdown(segment: ProductBreakdownSegment): segment is ProductViewBreakdown {
  return segment !== 'events' && segment !== 'properties';
}

function breakdownInput(input: ProductSelection, dimension: Dimension): TelemetryAnalyticsInput<'breakdown'> {
  return { ...analyticsSelection(input), dimension, limit: ROWS + 1 };
}

export function productViewBreakdownInput(input: ProductSelection, segment: ProductViewBreakdown) {
  return breakdownInput(input, BREAKDOWN_DIMENSION[segment]);
}

const EVENT_NAMES_LIMIT = Math.min(50, PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows - 1);

export async function readProductEventNames(
  reads: TelemetryCaptureReads,
  selection: Pick<ProductSelection, 'now' | 'windowMs'>,
  signal?: AbortSignal,
): Promise<readonly string[]> {
  const result = await reads.analytics(
    'names',
    {
      since: selection.now - selection.windowMs,
      until: selection.now,
      limit: EVENT_NAMES_LIMIT,
    },
    signal,
  );
  return result.events.map((entry) => entry.name);
}

export async function readProductBreakdown(
  reads: TelemetryCaptureReads,
  input: ProductSelection,
  segment: ProductBreakdownSegment,
  visitors: number | null,
  signal: AbortSignal,
  initialBreakdowns?: InitialBreakdowns,
): Promise<ProductBreakdownList> {
  if (segment === 'properties') {
    const eventFilter = input.filters.find((filter) => filter.dimension === 'event' && filter.operator === 'is');
    const result = await reads.analytics(
      'properties',
      {
        since: input.now - input.windowMs,
        until: input.now,
        limit: ROWS + 1,
        ...(eventFilter ? { event: eventFilter.value } : {}),
      },
      signal,
    );
    const rows = result.propertyKeys.slice(0, ROWS).map((key) => ({
      key,
      value: null,
      share: null,
      change: null,
    }));
    const hasMore = result.hasMore || result.propertyKeys.length > ROWS;
    return { rows, total: hasMore ? null : rows.length };
  }
  const dimension = BREAKDOWN_DIMENSION[segment];
  if (!dimension) return EMPTY_BREAKDOWN;
  const initial = initialBreakdowns?.[dimension.kind];
  if (initial === null) {
    throw new HappyError('analytics_store_unavailable', false, { code: 'analytics_store_unavailable' });
  }
  const result = initial ?? await reads.analytics('breakdown', breakdownInput(input, dimension), signal);
  const list = listOf(result, visitors, segment === 'events' ? PAGEVIEW : undefined);
  if (segment !== 'events') return list;
  return {
    ...list,
    rows: list.rows.map((row) => ({
      ...row,
      share: null,
      conversion: visitors && row.value !== null ? row.value / visitors : null,
    })),
  };
}

const bounceRate = (counts: { visits: number; bounces: number } | undefined) =>
  counts?.visits ? counts.bounces / counts.visits : null;

/** One Product overview read on the admitted placement. */
export async function readProductAnalytics(
  reads: TelemetryCaptureReads,
  input: ProductSelection & Readonly<{
    lastEventAt: number | null;
    collectorReadiness: ProductReadiness | null;
    signal?: AbortSignal;
  }>,
): Promise<Readonly<{
  data: Omit<ProductAnalyticsData, 'funnel' | 'offlineSince'>;
  visitors: number | null;
  initialBreakdowns: InitialBreakdowns;
}>> {
  const query = { ...productTrendInput(input, 'visitors'), limit: ROWS + 1, includeVisitMetrics: true as const };
  const overview = await reads.productOverview(query, input.signal);
  const { trend, previous, pageviews, visitMetrics, breakdowns: { device, service } } = overview;
  const visitors = trend.uniqueActors;
  const kpis: ProductKpi[] = [
    {
      id: 'visitors',
      value: visitors,
      previous: previous.uniqueActors,
      spark: trend.buckets.map((bucket) => bucket.uniqueActors),
    },
    ...(visitMetrics ? [{
      id: 'visits' as const,
      value: visitMetrics.current.visits,
      previous: visitMetrics.previous.visits,
      spark: visitMetrics.current.buckets.map(bucket => bucket.visits),
    }] : []),
    {
      id: 'pageviews',
      value: pageviews.totalEvents,
      previous: null,
      spark: pageviews.buckets.map((bucket) => bucket.events),
    },
    ...(visitMetrics ? [{
      id: 'bounceRate' as const,
      value: bounceRate(visitMetrics.current),
      previous: bounceRate(visitMetrics.previous),
      spark: visitMetrics.current.buckets.map(bounceRate),
    }] : []),
  ];
  const pageviewAt = new Map(
    pageviews.buckets.map((bucket) => [bucket.at, bucket.events]),
  );
  const previousAt = new Map(previous.buckets.map(bucket => [bucket.at + input.windowMs, bucket.uniqueActors]));
  const visitsAt = new Map(visitMetrics?.current.buckets.map(bucket => [bucket.at, bucket]));
  const previousVisitsAt = new Map(visitMetrics?.previous.buckets.map(bucket => [bucket.at + input.windowMs, bucket]));
  const buckets: ProductTrendBucket[] = trend.buckets.map(bucket => ({
    at: bucket.at,
    values: {
      visitors: bucket.uniqueActors,
      visits: visitMetrics ? visitsAt.get(bucket.at)?.visits ?? 0 : null,
      pageviews: pageviewAt.get(bucket.at) ?? 0,
      bounceRate: bounceRate(visitsAt.get(bucket.at)),
      conversionRate: null,
    },
    previous: {
      visitors: previousAt.get(bucket.at) ?? null,
      visits: visitMetrics ? previousVisitsAt.get(bucket.at)?.visits ?? 0 : null,
      pageviews: null,
      bounceRate: bounceRate(previousVisitsAt.get(bucket.at)),
      conversionRate: null,
    },
  }));
  const deviceTotal = device.rows.reduce((sum, row) => sum + actorsOf(row), 0);
  const data: Omit<ProductAnalyticsData, 'funnel' | 'offlineSince'> = {
    readiness: readiness(trend, input.lastEventAt, input.collectorReadiness),
    totalEvents: trend.totalEvents,
    lastEventAt: input.lastEventAt,
    actorsAvailable: visitors !== null,
    kpis,
    trendBucketMs: query.bucketMs,
    trend: buckets,
    markers: [],
    breakdowns: {
      pages: {
        top: EMPTY_BREAKDOWN,
        entry: EMPTY_BREAKDOWN,
        exit: EMPTY_BREAKDOWN,
      },
      sources: {
        referrers: EMPTY_BREAKDOWN,
        utmSource: EMPTY_BREAKDOWN,
        campaign: EMPTY_BREAKDOWN,
      },
      events: {
        events: EMPTY_BREAKDOWN,
        properties: EMPTY_BREAKDOWN,
      },
      devices: {
        kinds: device.rows
          .filter((row) => isDevice(row.key))
          .map((row) => ({
            id: row.key as ProductDeviceKind,
            share: deviceTotal ? actorsOf(row) / deviceTotal : 0,
          })),
        browser: EMPTY_BREAKDOWN,
        os: EMPTY_BREAKDOWN,
      },
    },
    live: null,
    releases: [],
    surfaces: service.rows.flatMap((row) => (row.key ? [row.key] : [])),
  };
  return { data, visitors, initialBreakdowns: overview.breakdowns };
}

/** `telemetry.funnel.read` for one named funnel; `funnelId` null reads the Environment's first. */
export async function readProductFunnel(
  reads: TelemetryCaptureReads,
  selection: ProductSelection,
  funnelId: string | null,
  signal: AbortSignal,
) {
  const result = await reads.analytics('funnelRead', {
    ...analyticsSelection(selection),
    comparisonBucketMs: productBucketMs(selection.windowMs),
    ...(funnelId === null ? {} : { funnelId }),
  }, signal);
  const funnel = funnelOf(result);
  const conversionBuckets = result.conversionBuckets ?? [];
  const kpi: ProductKpi = {
    id: 'conversionRate',
    value: funnel?.steps[0]?.actors ? funnel.steps.at(-1)!.conversionFromStart : null,
    previous: result.previousConversionFromStart ?? null,
    spark: conversionBuckets.map(bucket => bucket.conversionFromStart),
  };
  const funnels: readonly ProductFunnelOption[] = result.funnels ?? [];
  return {
    funnel,
    kpi,
    conversionBuckets,
    revision: result.definition?.revision ?? 0,
    funnels,
    activeFunnelId: result.activeFunnelId ?? null,
  };
}

/** The card's columns, stated so they never follow a store default. */
export const PRODUCT_RETENTION_DAY_OFFSETS = [0, 1, 7, 30] as const;
/**
 * MAU's own 30 days (the Action counts actors active in the last 30 days it reads), so DAU, WAU and MAU stay true at
 * every page window; the page's filters still apply.
 */
export const PRODUCT_RETENTION_HORIZON_MS = 30 * DAY;

export async function readProductRetention(
  reads: TelemetryCaptureReads,
  selection: Pick<ProductSelection, 'now' | 'filters'>,
  signal: AbortSignal,
): Promise<ProductRetention> {
  const result = await reads.analytics('retention', {
    ...analyticsSelection({ ...selection, windowMs: PRODUCT_RETENTION_HORIZON_MS }),
    dayOffsets: [...PRODUCT_RETENTION_DAY_OFFSETS],
  }, signal);
  return {
    dayOffsets: PRODUCT_RETENTION_DAY_OFFSETS,
    cohorts: result.cohorts
      .map((cohort) => ({
        at: cohort.at,
        actors: cohort.actors,
        rates: PRODUCT_RETENTION_DAY_OFFSETS.map(
          (offset) => cohort.retention.find((point) => point.dayOffset === offset)?.rate ?? null,
        ),
      }))
      .sort((a, b) => b.at - a.at),
    dau: result.stickiness.dau,
    wau: result.stickiness.wau,
    mau: result.stickiness.mau,
    stickiness: result.stickiness.dauOverMau,
  };
}

export async function readProductMarkers(
  reads: TelemetryCaptureReads,
  servingDeploymentId: string | null | undefined,
  signal: AbortSignal,
): Promise<readonly ProductDeployMarker[]> {
  const receipts = await reads.productReceipts(signal);
  const settled = receipts.flatMap((receipt) =>
    receipt.operation !== 'teardown' && receipt.settledAtMs !== undefined
      ? [{ id: receipt.id, at: receipt.settledAtMs, version: receipt.id, commit: null }]
      : [],
  ).sort((a, b) => b.at - a.at);
  const liveId = servingDeploymentId === undefined ? settled[0]?.id : servingDeploymentId;
  return settled.map((marker) => ({ ...marker, live: marker.id === liveId }));
}

export async function readProductImpact(
  reads: TelemetryCaptureReads,
  marker: ProductDeployMarker,
  markers: readonly ProductDeployMarker[],
  windowMs: number,
  funnelId: string | null,
  signal?: AbortSignal,
): Promise<ProductDeployImpact> {
  const events = await reads.compareProduct(windowMs, funnelId, signal);
  const { funnelConversion: funnel, productDetails } = events;
  const previous = markers.find((item) => item.id === events.previousDeploymentId);
  const sinceMs = Date.now() - marker.at;
  const comparison = events.status === 'comparable' ? events : funnel?.status === 'comparable' ? funnel : null;
  if (!comparison) {
    return {
      kind: 'inconclusive',
      reason: events.status === 'inconclusive' ? events.reasons[0] ?? 'telemetry_unavailable' : 'telemetry_unavailable',
      version: marker.version,
      previousVersion: previous?.version ?? null,
      sinceMs,
      previousLiveMs: previous ? marker.at - previous.at : null,
    };
  }
  if (comparison.liveDeploymentId !== marker.id) {
    throw new HappyError('deployment_unavailable', false, { code: 'deployment_unavailable' });
  }
  const metrics = [
    { id: 'events', result: events },
    { id: 'conversionRate', result: funnel },
  ] as const;
  const beforeConversion = funnel?.status === 'comparable' ? funnel.before?.measurements : undefined;
  const afterConversion = funnel?.status === 'comparable' ? funnel.after?.measurements : undefined;
  // The range reads measured one rate per window. The start of the first window only sets the chart's time axis.
  const trend = beforeConversion?.value !== undefined && afterConversion?.value !== undefined ? [
    { at: beforeConversion.window.since, value: null },
    { at: beforeConversion.window.until, value: beforeConversion.value },
    { at: afterConversion.window.until, value: afterConversion.value },
  ] : [];
  const repositoryComparison = productDetails?.repositoryComparison;
  const window = comparison.after?.measurements?.window;
  return {
    kind: 'compared',
    before: { version: previous?.version ?? comparison.previousDeploymentId ?? '—', commit: repositoryComparison?.beforeSha ?? previous?.commit ?? null },
    after: { ...marker, at: comparison.before?.measurements?.window.until ?? marker.at, commit: repositoryComparison?.afterSha ?? marker.commit },
    windowMs: window ? window.until - window.since : windowMs,
    metrics: metrics.flatMap<ProductImpactMetric>(({ id, result }) => {
      if (result?.status !== 'comparable') return [];
      const before = result.before?.measurements?.value;
      const after = result.after?.measurements?.value;
      return before !== undefined && after !== undefined ? [{ id, before, after }] : [];
    }).concat(productDetails?.visitors ? [{ id: 'visitors', ...productDetails.visitors }] : []),
    shifts: productDetails?.events?.flatMap(({ key, change }) =>
      change === null || change === 0 ? [] : [{ key, change }]) ?? [],
    commits: null,
    ...(repositoryComparison ? { repositoryComparison } : {}),
    trend,
    rows: productDetails ? {
      pages: productDetails.pages,
      sources: productDetails.sources,
      events: productDetails.events,
      devices: productDetails.devices,
    } : {},
    devices: productDetails?.deviceShares ?? [],
    funnel: productDetails?.funnel ?? null,
    medianSecondsToConvert: null,
  };
}

/** A new funnel's id: its name as a slug (`funnel` when nothing latin is left), numbered past the ids already taken. */
function newFunnelId(name: string, taken: readonly string[]): string {
  const base = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'funnel';
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

/**
 * `telemetry.funnel.set` for one named funnel, in the contract's words (a page step is `$pageview` with a path
 * filter). A new funnel gets its id here; the saved funnel's id is returned so the page can show it.
 */
export async function saveProductFunnel(
  reads: TelemetryCaptureReads,
  expectedRevision: number,
  edit: ProductFunnelEdit,
  funnels: readonly ProductFunnelOption[],
): Promise<string> {
  const funnelId = edit.funnelId ?? newFunnelId(edit.name, funnels.map((funnel) => funnel.id));
  const currentSteps = funnels.find((funnel) => funnel.id === edit.funnelId)?.steps;
  const sameSteps = currentSteps?.length === edit.steps.length && edit.steps.every((step, index) => {
    const current = currentSteps[index];
    return current?.event === step.event && current.propertyFilter?.key === step.propertyFilter?.key
      && current.propertyFilter?.value === step.propertyFilter?.value;
  });
  await reads.analytics('funnelSet', {
    expectedRevision, funnelId, name: edit.name, ...(sameSteps ? {} : { steps: [...edit.steps] }),
  });
  return funnelId;
}

/** `telemetry.funnel.set` with `delete`: the owner refuses the Environment's last funnel. */
export async function deleteProductFunnel(reads: TelemetryCaptureReads, expectedRevision: number, funnelId: string) {
  await reads.analytics('funnelSet', { expectedRevision, funnelId, delete: true });
}

/** The schema's own page bound (`maximumResultRows - 1`) for one `telemetry.events.export` page. */
const EXPORT_PAGE_LIMIT = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows - 1;

export async function exportProductEvents(
  reads: TelemetryCaptureReads,
  input: Readonly<{ since: number; until: number; format?: 'json' | 'ndjson'; offset?: number }>,
  signal?: AbortSignal,
): Promise<TelemetryAnalyticsResult<'export'>> {
  return reads.analytics(
    'export',
    {
      since: input.since,
      until: input.until,
      limit: EXPORT_PAGE_LIMIT,
      ...(input.offset === undefined ? {} : { offset: input.offset }),
      format: input.format ?? 'ndjson',
    },
    signal,
  );
}

export async function deleteProductActor(
  reads: TelemetryCaptureReads,
  actorId: string,
  signal?: AbortSignal,
): Promise<TelemetryAnalyticsResult<'deleteActor'>> {
  return reads.analytics('deleteActor', { actorId }, signal);
}
