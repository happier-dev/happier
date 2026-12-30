import { z } from 'zod/mini';
import type { DeploymentTelemetryNamedFunnelV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';

/**
 * The Product tab's view contract (plan 2026-12-02 native analytics, U3; lab `native-analytics-1202`).
 *
 * The tab renders what its owners decided and computes no product fact of its own: trend and breakdowns come from
 * `telemetry.events.trend` / `telemetry.events.breakdown`, the funnel from `telemetry.funnel.read`, the deploy hairlines
 * from `deployments.receipts.list` and every before/after number from `telemetry.regressions.compare` (its typed
 * inconclusive reasons pass through unchanged). One adapter maps those Action results into this shape; the Environment's
 * Product tab and the Insights column both render the same `ProductAnalyticsView` over it.
 */

export const PRODUCT_METRIC_IDS = [
  'visitors',
  'visits',
  'pageviews',
  'bounceRate',
  'conversionRate',
] as const;
export type ProductMetricId = (typeof PRODUCT_METRIC_IDS)[number];

/** Rates are fractions (0..1) and compare in points; counts compare in percent. */
export function isProductRateMetric(id: ProductMetricId | 'events'): boolean {
  return id === 'bounceRate' || id === 'conversionRate';
}

export type ProductKpi = Readonly<{
  id: ProductMetricId;
  value: number | null;
  /** The same measure over the previous equal window; null while that window holds nothing. */
  previous: number | null;
  /** One point per day (7 d / 30 d) or per bucket: the tile's whisper sparkline. */
  spark: readonly (number | null)[];
  /** Its own read is still running, so a missing value means "not known yet". */
  reading?: true;
}>;

export type ProductMetricValues = Readonly<
  Record<ProductMetricId, number | null>
>;

export type ProductTrendBucket = Readonly<{
  /** Bucket start, epoch ms, aligned to clock boundaries by the store. */
  at: number;
  values: ProductMetricValues;
  previous: ProductMetricValues;
}>;

/** One settled deploy receipt, in settlement order (`deployments.receipts.list`). */
export type ProductDeployMarker = Readonly<{
  id: string;
  at: number;
  version: string;
  commit: string | null;
  /** The release live now: the only one `telemetry.regressions.compare` compares (BRIEF §8). */
  live: boolean;
}>;

export type ProductBreakdownRow = Readonly<{
  key: string;
  /** Known distinct visitors or actors. Null when the store has no actor measurement for this row. */
  value: number | null;
  /** Occurrences include anonymous activity. */
  occurrences?: number;
  /** Share of the window's visitors, 0..1. */
  share: number | null;
  /** Change against the previous window, as a fraction (−0.14 = −14%); null when the row is new. */
  change: number | null;
  /** Events only: actors ÷ visitors. */
  conversion?: number | null;
}>;

/** A list the store returned for one dimension, and how many keys exist in the window (the `All N →` count). */
export type ProductBreakdownList = Readonly<{
  rows: readonly ProductBreakdownRow[];
  total: number | null;
  nextOffset?: number;
}>;

export type ProductDeviceKind = 'desktop' | 'mobile' | 'tablet';

export type ProductBreakdowns = Readonly<{
  pages: Readonly<{
    top: ProductBreakdownList;
    entry: ProductBreakdownList;
    exit: ProductBreakdownList;
  }>;
  sources: Readonly<{
    referrers: ProductBreakdownList;
    utmSource: ProductBreakdownList;
    campaign: ProductBreakdownList;
  }>;
  events: Readonly<{
    events: ProductBreakdownList;
    properties: ProductBreakdownList;
  }>;
  devices: Readonly<{
    kinds: readonly Readonly<{ id: ProductDeviceKind; share: number | null; occurrences?: number }>[];
    browser: ProductBreakdownList;
    os: ProductBreakdownList;
  }>;
}>;

export type ProductFunnelStep = Readonly<{
  event: string;
  /** A `$pageview` step's path condition, said as people say it ("Visited /pricing"). */
  path?: string | null;
  condition?: Readonly<{ key: string; value: string }> | null;
  actors: number;
  conversionFromStart: number | null;
  dropoffFromPrevious: number | null;
  medianSecondsFromPrevious: number | null;
  /** The previous window's conversion from step 1: the ghost outline behind the bar. */
  previousConversionFromStart: number | null;
}>;

export type ProductFunnel = Readonly<{
  steps: readonly ProductFunnelStep[];
  medianSecondsToConvert: number | null;
}>;

/** Funnel drafts retain the same event predicate as the persisted step. */
export type ProductFunnelStepDraft = Readonly<DeploymentTelemetryNamedFunnelV1['steps'][number]>;

export function getProductFunnelStepPath(step: ProductFunnelStepDraft | undefined): string | null {
  return step?.event === '$pageview' && step.propertyFilter?.key === 'path' ? String(step.propertyFilter.value) : null;
}

/** One of the Environment's named funnels (`telemetry.funnel.read` `funnels`), as the selector and editor hold it. */
export type ProductFunnelOption = Readonly<{
  id: string;
  name: string;
  steps: readonly ProductFunnelStepDraft[];
}>;

/** One editor save: a named funnel's new name and steps; `funnelId` null adds a funnel. */
export type ProductFunnelEdit = Readonly<{
  funnelId: string | null;
  name: string;
  steps: readonly ProductFunnelStepDraft[];
}>;

/** The typed reasons `regression.ts` returns today; the tab renders each, never a generic failure (plan P02). */
export type ProductDeployInconclusiveReason =
  | 'previous_deployment_required'
  | 'observation_window_empty'
  | 'previous_window_incomplete';

export type ProductImpactRow = Readonly<{
  key: string;
  before: number | null;
  after: number | null;
  change: number | null;
}>;

export type ProductImpactDimension = 'pages' | 'sources' | 'events' | 'devices';

export type ProductDeployImpact =
  | Readonly<{
      kind: 'compared';
      before: Readonly<{ version: string; commit: string | null }>;
      after: Readonly<{ version: string; commit: string | null; at: number }>;
      /** Each side's length: `min(window, now − boundary)` from `regression.ts`. */
      windowMs: number;
      metrics: readonly Readonly<{
        id: 'conversionRate' | 'visitors' | 'bounceRate' | 'events';
        before: number;
        after: number;
      }>[];
      /** The compare result's biggest shifts (plan F5 "top event shifts"). */
      shifts: readonly Readonly<{ key: string; change: number }>[];
      commits: Readonly<{ count: number; files: number }> | null;
      repositoryComparison?: Readonly<{ projectSourceId: string; beforeSha: string; afterSha: string }>;
      /** Observed windows from the comparison owner, including a gap when releases were far apart. */
      windows: Readonly<{
        before: Readonly<{ since: number; until: number }>;
        after: Readonly<{ since: number; until: number }>;
      }> | null;
      /** Measured trend points, or empty readings to lay out the two aggregate windows. */
      trend: readonly Readonly<{ at: number; value: number | null }>[];
      rows: Readonly<
        Partial<Record<ProductImpactDimension, readonly ProductImpactRow[]>>
      >;
      devices: readonly Readonly<{
        id: ProductDeviceKind;
        before: number;
        after: number;
      }>[];
      funnel: readonly Readonly<{
        before: number;
        after: number;
        actors?: Readonly<{ before: number; after: number }>;
        dropoffFromPrevious?: Readonly<{ before: number; after: number }>;
        medianSecondsFromPrevious?: Readonly<{ before: number | null; after: number | null }>;
      }>[] | null;
      medianSecondsToConvert: Readonly<{
        before: number | null;
        after: number | null;
      }> | null;
    }>
  | Readonly<{
      kind: 'inconclusive';
      reason: string;
      version: string;
      previousVersion: string | null;
      /** How long ago the live release went out. */
      sinceMs: number;
      /** `previous_window_incomplete`: how long the previous release was live. */
      previousLiveMs: number | null;
    }>;

export type ProductLiveNow = Readonly<{
  /** The observed minute buckets in time order. */
  minutes: readonly Readonly<{ at: number; visitors: number | null; events: number }>[];
  activePages: readonly Readonly<{ key: string; value: number | null }>[];
  incoming: readonly Readonly<{
    id: string;
    event: string;
    path: string | null;
    detail: string;
    at: number;
  }>[];
}>;

/** One day's new visitors (`telemetry.events.retention`) and the share of them back N days later. */
export type ProductRetentionCohort = Readonly<{
  /** The cohort's day, UTC midnight. */
  at: number;
  actors: number;
  /** One per `ProductRetention.dayOffsets`; null where that day has not come yet. */
  rates: readonly (number | null)[];
}>;

export type ProductRetention = Readonly<{
  dayOffsets: readonly number[];
  /** Newest first. */
  cohorts: readonly ProductRetentionCohort[];
  dau: number;
  wau: number;
  mau: number;
  /** DAU / MAU; null with no monthly actors. */
  stickiness: number | null;
}>;

/** The retention card reads on its own, so a slow or refused read never holds the page. */
export type ProductRetentionState =
  | Readonly<{ kind: 'reading' }>
  | Readonly<{ kind: 'ready'; retention: ProductRetention }>
  | Readonly<{ kind: 'failed'; code: string }>;

export type ProductReadiness =
  | 'waiting_for_first_data'
  | 'redeploy_required'
  | 'receiving';

export type ProductAnalyticsData = Readonly<{
  readiness: ProductReadiness;
  /** All events matching the selected window and filters, including events without an actor. */
  totalEvents: number;
  /** The newest event's time; drives "last event 3 s ago" and the offline cut. */
  lastEventAt: number | null;
  /** The collector stopped answering: numbers stay at full contrast, the trend stops at this time. */
  offlineSince: number | null;
  /** Unique visitors and the funnel need `actorId`; without any, they read "—" with the reason. */
  actorsAvailable: boolean;
  kpis: readonly ProductKpi[];
  /** The bucket width admitted for this trend, including when observations are sparse. */
  trendBucketMs: number;
  trend: readonly ProductTrendBucket[];
  markers: readonly ProductDeployMarker[];
  breakdowns: ProductBreakdowns;
  funnel: ProductFunnel | null;
  /** The Environment's named funnels and the one `funnel` measures; absent where the page has no funnel read. */
  funnels?: readonly ProductFunnelOption[];
  activeFunnelId?: string | null;
  live: ProductLiveNow | null;
  releases: readonly string[];
  surfaces?: readonly string[];
}>;

/* ------------------------------------------------------------------------------------------------------------------ */
/* Filters: one condition per dimension, `is` or `is not` (DESIGN "One filter pattern"; BRIEF §12). */

export const PRODUCT_FILTER_DIMENSIONS = ['page', 'source', 'utmSource', 'campaign', 'event', 'device', 'browser', 'os', 'release', 'service', 'test', 'version'] as const;
export type ProductFilterDimension = (typeof PRODUCT_FILTER_DIMENSIONS)[number];
const productFilterOperatorSchema = z.enum(['is', 'is_not']);
const productPropertySelectionFields = {
  key: z.string().check(z.minLength(1)),
  value: z.union([z.string(), z.number(), z.boolean()]),
};
const productPropertySelectionSchema = z.strictObject(productPropertySelectionFields);
const propertyFilterRouteSchema = z.strictObject({
  ...productPropertySelectionFields,
  dimension: z.literal('property'),
  operator: productFilterOperatorSchema,
});
export type ProductPropertySelection = z.output<typeof productPropertySelectionSchema>;

export function readProductPropertySelection(value: unknown): ProductPropertySelection | null {
  const result = productPropertySelectionSchema.safeParse(value);
  return result.success ? result.data : null;
}
const productFilterRouteSchema = z.array(z.union([
  z.strictObject({
    dimension: z.enum(PRODUCT_FILTER_DIMENSIONS),
    operator: productFilterOperatorSchema,
    value: z.string().check(z.minLength(1)),
  }),
  propertyFilterRouteSchema,
]));
export type ProductFilter = Readonly<z.output<typeof productFilterRouteSchema>[number]>;
const noProductFilters: readonly ProductFilter[] = Object.freeze([]);

export function readProductFilterRouteParam(value: string | undefined): readonly ProductFilter[] {
  if (!value) return noProductFilters;
  try {
    const parsed = productFilterRouteSchema.safeParse(JSON.parse(value));
    if (!parsed.success) return noProductFilters;
    return parsed.data.reduce(setProductFilter, noProductFilters);
  } catch {
    return noProductFilters;
  }
}

/** One filter per dimension: a new value for a dimension replaces the old one, the order stays the user's. */
export function setProductFilter(
  filters: readonly ProductFilter[],
  next: ProductFilter,
): readonly ProductFilter[] {
  if (next.dimension === 'version' && !filters.some(filter => filter.dimension === 'test' && filter.operator === 'is')) return filters;
  const at = filters.findIndex((filter) => filter.dimension === next.dimension);
  if (at < 0) return [...filters, next];
  const current = filters[at]!;
  if (current.operator === next.operator && current.value === next.value
    && (next.dimension !== 'property' || (current.dimension === 'property' && current.key === next.key)))
    return filters;
  const updated = filters.map((filter, index) => (index === at ? next : filter));
  return next.dimension === 'test' ? removeProductFilter(updated, 'version') : updated;
}

export function removeProductFilter(
  filters: readonly ProductFilter[],
  dimension: ProductFilter['dimension'],
): readonly ProductFilter[] {
  return filters.some((filter) => filter.dimension === dimension)
    ? filters.filter((filter) => filter.dimension !== dimension && !(dimension === 'test' && filter.dimension === 'version'))
    : filters;
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Deploy marker clustering (BRIEF §6): a receipt within one tag's width plus its gap of the previous cluster's last x
 * joins that cluster. Recomputed for every width, so a phone clusters more and the compare zoom un-clusters. */

export const PRODUCT_MARKER_CLUSTER_PX = 44;

export type ProductMarkerCluster = Readonly<{
  /** The newest receipt's id: the cluster's identity and its tag's version. */
  id: string;
  x: number;
  markers: readonly ProductDeployMarker[];
  newest: ProductDeployMarker;
  live: boolean;
}>;

export function clusterProductDeployMarkers(
  markers: readonly Readonly<{ marker: ProductDeployMarker; x: number }>[],
  thresholdPx: number = PRODUCT_MARKER_CLUSTER_PX,
): readonly ProductMarkerCluster[] {
  const ordered = [...markers].sort(
    (a, b) => a.x - b.x || a.marker.at - b.marker.at,
  );
  const clusters: {
    members: { marker: ProductDeployMarker; x: number }[];
    lastX: number;
  }[] = [];
  for (const entry of ordered) {
    const previous = clusters[clusters.length - 1];
    if (previous && entry.x - previous.lastX <= thresholdPx) {
      previous.members.push(entry);
      previous.lastX = entry.x;
    } else clusters.push({ members: [entry], lastX: entry.x });
  }
  return clusters.map(({ members }) => {
    const newest = members.reduce((a, b) =>
      b.marker.at >= a.marker.at ? b : a,
    );
    return {
      id: newest.marker.id,
      x: newest.x,
      markers: members.map((member) => member.marker),
      newest: newest.marker,
      live: members.some((member) => member.marker.live),
    };
  });
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Deltas: quiet ink by default; amber at ≤ −10 %, rose at ≤ −25 % (BRIEF §12 breakdown cards). */

export type ProductDeltaTone = 'quiet' | 'warning' | 'danger';

export function productRowDeltaTone(change: number | null): ProductDeltaTone {
  if (change === null) return 'quiet';
  if (change <= -0.25) return 'danger';
  if (change <= -0.1) return 'warning';
  return 'quiet';
}

/** A KPI's comparison against the previous window: percent for counts, points for rates. */
export function productKpiChange(
  kpi: Pick<ProductKpi, 'id' | 'value' | 'previous'>,
): number | null {
  if (kpi.value === null || kpi.previous === null) return null;
  if (isProductRateMetric(kpi.id)) return kpi.value - kpi.previous;
  if (kpi.previous === 0) return null;
  return (kpi.value - kpi.previous) / kpi.previous;
}
