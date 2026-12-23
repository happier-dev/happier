import type {
  ProductAnalyticsData,
  ProductBreakdownList,
  ProductBreakdownRow,
  ProductDeployImpact,
  ProductDeployMarker,
  ProductMetricId,
  ProductRetention,
  ProductTrendBucket,
} from '@/components/projects/deployments/productAnalytics/productAnalyticsModel';

/**
 * acme-web · production over 7 days (lab `native-analytics-1202` overview): 412.6k visitors, deploys v1.3.8 → v1.4.2
 * (v1.4.2 live 14 min ago), the four breakdown cards, a 3-step funnel and Live now. Deterministic: seeded noise, a
 * fixed clock. Specimens and tests read the same answers the Product tab's Action adapter produces.
 */
export const PRODUCT_ANALYTICS_NOW = Date.UTC(2026, 11, 2, 15, 16, 0);
const HOUR = 3_600_000;
const DAY = 86_400_000;
const MINUTE = 60_000;

function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}


function bucketValues(
  visitors: number,
  random: () => number,
): Record<ProductMetricId, number> {
  return {
    visitors: Math.round(visitors),
    visits: Math.round(visitors * (1.36 + random() * 0.06)),
    pageviews: Math.round(visitors * (4.4 + random() * 0.4)),
    bounceRate: 0.41 + (random() - 0.5) * 0.04,
    conversionRate: 0.046 + (random() - 0.5) * 0.008,
  };
}

/** Hourly buckets with a daily rhythm (quiet nights, afternoon peaks), the previous week a little lower. */
export function createProductTrendFixture(
  hours = 168,
  now = PRODUCT_ANALYTICS_NOW,
): readonly ProductTrendBucket[] {
  const random = seeded(7);
  const start = Math.floor(now / HOUR) * HOUR - (hours - 1) * HOUR;
  return Array.from({ length: hours }, (_, index) => {
    const at = start + index * HOUR;
    const hourOfDay = new Date(at).getUTCHours();
    const day = Math.floor(index / 24);
    const weekend = day === 2 || day === 3;
    const rhythm = 0.5 - 0.5 * Math.cos(((hourOfDay - 3) / 24) * Math.PI * 2);
    const peak = (weekend ? 3600 : 5600) + day * 160;
    const visitors = 900 + rhythm * peak + (random() - 0.5) * 300;
    return {
      at,
      values: bucketValues(visitors, random),
      previous: bucketValues(visitors * (0.95 + random() * 0.05), random),
    };
  });
}

export function createProductMarkersFixture(
  now = PRODUCT_ANALYTICS_NOW,
): readonly ProductDeployMarker[] {
  return [
    {
      id: 'receipt-138',
      at: now - 6 * 24 * HOUR - 2 * HOUR,
      version: 'v1.3.8',
      commit: '2c41d07',
      live: false,
    },
    {
      id: 'receipt-139',
      at: now - 5 * 24 * HOUR + 3 * HOUR,
      version: 'v1.3.9',
      commit: '51aa90e',
      live: false,
    },
    {
      id: 'receipt-140',
      at: now - 2 * 24 * HOUR - 6 * HOUR,
      version: 'v1.4.0',
      commit: '0be3311',
      live: false,
    },
    {
      id: 'receipt-141',
      at: now - 2 * 24 * HOUR - 4 * HOUR,
      version: 'v1.4.1',
      commit: 'c8d1a42',
      live: false,
    },
    {
      id: 'receipt-142',
      at: now - 14 * MINUTE,
      version: 'v1.4.2',
      commit: '8a3f9c1',
      live: true,
    },
  ];
}

const row = (
  key: string,
  value: number,
  share: number | null,
  change: number | null,
  conversion?: number,
): ProductBreakdownRow =>
  conversion === undefined
    ? { key, value, share, change }
    : { key, value, share, change, conversion };
const list = (
  total: number,
  rows: readonly ProductBreakdownRow[],
): ProductBreakdownList => ({ total, rows });

export function createProductAnalyticsFixture(
  overrides: Partial<ProductAnalyticsData> = {},
): ProductAnalyticsData {
  const trend = createProductTrendFixture();
  const spark = (id: ProductMetricId) =>
    Array.from({ length: 7 }, (_, day) => {
      const slice = trend
        .slice(day * 24, day * 24 + 24)
        .map((bucket) => bucket.values[id] ?? 0);
      return (
        slice.reduce((sum, value) => sum + value, 0) / Math.max(1, slice.length)
      );
    });
  const pages = list(214, [
    row('/', 182_410, 0.52, 0.04),
    row('/pricing', 64_220, 0.18, 0.12),
    row('/docs/quickstart', 41_870, 0.12, 0.07),
    row('/blog/self-hosting-happier', 28_315, 0.08, -0.04),
    row('/changelog', 19_902, 0.06, 0.02),
    row('/signup', 15_488, 0.04, -0.14),
    row('/docs', 11_206, 0.03, 0.01),
    row('/about', 6_410, 0.02, 0.03),
  ]);
  return {
    readiness: 'receiving',
    totalEvents: 1_386_000,
    lastEventAt: PRODUCT_ANALYTICS_NOW - 3_000,
    offlineSince: null,
    actorsAvailable: true,
    trendBucketMs: HOUR,
    kpis: [
      {
        id: 'visitors',
        value: 412_600,
        previous: 404_900,
        spark: spark('visitors'),
      },
      {
        id: 'visits',
        value: 569_200,
        previous: 557_500,
        spark: spark('visits'),
      },
      {
        id: 'pageviews',
        value: 1_860_000,
        previous: 1_827_100,
        spark: spark('pageviews'),
      },
      {
        id: 'bounceRate',
        value: 0.413,
        previous: 0.415,
        spark: spark('bounceRate'),
      },
      {
        id: 'conversionRate',
        value: 0.046,
        previous: 0.046,
        spark: spark('conversionRate'),
      },
    ],
    trend,
    markers: createProductMarkersFixture(),
    breakdowns: {
      pages: {
        top: pages,
        entry: list(188, [
          row('/', 201_600, 0.49, 0.03),
          row('/pricing', 58_100, 0.14, 0.09),
          row('/blog/self-hosting-happier', 31_900, 0.08, -0.02),
          row('/docs/quickstart', 28_440, 0.07, 0.05),
          row('/changelog', 14_210, 0.03, 0.01),
          row('/signup', 9_120, 0.02, -0.11),
        ]),
        exit: list(176, [
          row('/pricing', 71_300, 0.17, 0.06),
          row('/', 66_200, 0.16, 0.02),
          row('/signup', 32_800, 0.08, 0.18),
          row('/docs/quickstart', 21_400, 0.05, -0.03),
          row('/changelog', 12_900, 0.03, 0.0),
          row('/checkout', 8_240, 0.02, 0.21),
        ]),
      },
      sources: {
        referrers: list(61, [
          row('Direct', 121_440, 0.4, 0.02),
          row('google.com', 88_215, 0.29, 0.09),
          row('news.ycombinator.com', 41_902, 0.14, -0.18),
          row('github.com', 30_118, 0.1, 0.12),
          row('x.com', 12_664, 0.04, -0.27),
          row('producthunt.com', 6_207, 0.02, 0.04),
          row('reddit.com', 3_105, 0.01, 0.06),
        ]),
        utmSource: list(18, [
          row('newsletter', 14_220, 0.05, 0.08),
          row('changelog-email', 6_406, 0.02, 0.31),
          row('twitter', 4_118, 0.01, -0.12),
          row('partner', 2_910, 0.01, 0.02),
          row('podcast', 1_402, 0.0, 0.0),
          row('meetup', 380, 0.0, null),
        ]),
        campaign: list(9, [
          row('launch-week', 9_820, 0.03, 0.44),
          row('self-host-guide', 5_115, 0.02, 0.07),
          row('black-friday', 2_204, 0.01, -0.61),
          row('docs-refresh', 1_090, 0.0, 0.02),
          row('ama', 402, 0.0, null),
          row('q4-webinar', 210, 0.0, -0.08),
        ]),
      },
      events: {
        events: list(24, [
          row('signup_started', 18_204, null, 0.06, 0.044),
          row('signup_completed', 14_385, null, 0.03, 0.035),
          row('invite_sent', 6_912, null, 0.14, 0.017),
          row('checkout_started', 5_118, null, -0.08, 0.012),
          row('purchase_completed', 2_953, null, 0.01, 0.007),
          row('plan_changed', 1_204, null, -0.02, 0.003),
          row('export_csv', 842, null, 0.12, 0.002),
        ]),
        properties: list(9, [
          row('plan = pro', 9_104, null, 0.04),
          row('billing = annual', 6_022, null, -0.03),
          row('plan = team', 3_840, null, 0.09),
          row('billing = monthly', 3_110, null, 0.01),
          row('source = app', 2_002, null, 0.0),
          row('country = DE', 1_870, null, 0.05),
        ]),
      },
      devices: {
        kinds: [
          { id: 'desktop', share: 0.66 },
          { id: 'mobile', share: 0.31 },
          { id: 'tablet', share: 0.03 },
        ],
        browser: list(14, [
          row('Chrome', 214_022, 0.52, 0.01),
          row('Safari', 118_430, 0.29, 0.06),
          row('Firefox', 41_207, 0.1, -0.03),
          row('Edge', 27_118, 0.07, -0.05),
          row('Arc', 9_204, 0.02, 0.24),
          row('Samsung Internet', 2_620, 0.01, -0.02),
          row('Opera', 1_140, 0.0, 0.0),
        ]),
        os: list(9, [
          row('macOS', 162_300, 0.39, 0.03),
          row('Windows', 118_200, 0.29, -0.01),
          row('iOS', 82_100, 0.2, 0.05),
          row('Android', 36_900, 0.09, 0.02),
          row('Linux', 12_400, 0.03, 0.08),
          row('ChromeOS', 1_200, 0.0, -0.1),
        ]),
      },
    },
    funnel: {
      medianSecondsToConvert: 288,
      steps: [
        {
          event: '$pageview',
          path: '/pricing',
          actors: 64_220,
          conversionFromStart: 1,
          dropoffFromPrevious: 0,
          medianSecondsFromPrevious: null,
          previousConversionFromStart: 1,
        },
        {
          event: 'signup_completed',
          actors: 14_385,
          conversionFromStart: 0.224,
          dropoffFromPrevious: 0.776,
          medianSecondsFromPrevious: 102,
          previousConversionFromStart: 0.211,
        },
        {
          event: 'purchase_completed',
          actors: 2_953,
          conversionFromStart: 0.046,
          dropoffFromPrevious: 0.795,
          medianSecondsFromPrevious: 186,
          previousConversionFromStart: 0.042,
        },
      ],
    },
    live: {
      minutes: Array.from({ length: 30 }, (_, index) => ({
        at: Math.floor(PRODUCT_ANALYTICS_NOW / MINUTE) * MINUTE - (29 - index) * MINUTE,
        visitors: index === 29 ? 142 : Math.round(118 + Math.sin(index / 3) * 14 + (index % 4) * 3),
        events: index === 29 ? 1_160 : 960 + index * 6,
      })),
      activePages: [
        { key: '/', value: 51 },
        { key: '/pricing', value: 38 },
        { key: '/docs/quickstart', value: 19 },
        { key: '/signup', value: 14 },
        { key: '/changelog', value: 9 },
      ],
      incoming: [
        {
          id: 'e1',
          event: '$pageview',
          path: '/pricing',
          detail: 'Safari · iPhone',
          at: PRODUCT_ANALYTICS_NOW - 2_000,
        },
        {
          id: 'e2',
          event: 'signup_started',
          path: null,
          detail: 'Chrome · macOS',
          at: PRODUCT_ANALYTICS_NOW - 5_000,
        },
        {
          id: 'e3',
          event: '$pageview',
          path: '/docs/quickstart',
          detail: 'google.com',
          at: PRODUCT_ANALYTICS_NOW - 9_000,
        },
        {
          id: 'e4',
          event: 'checkout_started',
          path: null,
          detail: 'Firefox · Windows',
          at: PRODUCT_ANALYTICS_NOW - 14_000,
        },
        {
          id: 'e5',
          event: '$pageview',
          path: '/',
          detail: 'news.ycombinator.com',
          at: PRODUCT_ANALYTICS_NOW - 21_000,
        },
        {
          id: 'e6',
          event: '$pageview',
          path: '/signup',
          detail: 'Arc · macOS',
          at: PRODUCT_ANALYTICS_NOW - 33_000,
        },
      ],
    },
    releases: ['v1.4.2', 'v1.4.1', 'v1.4.0', 'v1.3.9', 'v1.3.8'],
    ...overrides,
  };
}

/** `telemetry.regressions.compare` for v1.4.2 against v1.4.1: 14 min each side, conversion 4.8% → 3.9% (BRIEF §3). */
export function createProductImpactFixture(
  now = PRODUCT_ANALYTICS_NOW,
): ProductDeployImpact {
  const boundary = now - 14 * MINUTE;
  const random = seeded(11);
  const trend = Array.from({ length: 57 }, (_, index) => {
    const at = boundary - 14 * MINUTE + index * 30_000;
    const base = at < boundary ? 0.048 : 0.039;
    return { at, value: base + (random() - 0.5) * 0.004 };
  });
  return {
    kind: 'compared',
    before: { version: 'v1.4.1', commit: 'c8d1a42' },
    after: { version: 'v1.4.2', commit: '8a3f9c1', at: boundary },
    windowMs: 14 * MINUTE,
    windows: { before: { since: boundary - 14 * MINUTE, until: boundary }, after: { since: boundary, until: now } },
    metrics: [
      { id: 'conversionRate', before: 0.048, after: 0.039 },
      { id: 'visitors', before: 1_204, after: 1_187 },
      { id: 'bounceRate', before: 0.416, after: 0.431 },
    ],
    shifts: [
      { key: 'checkout_started', change: -0.22 },
      { key: 'billing = annual', change: -0.31 },
      { key: '/checkout', change: -0.14 },
    ],
    commits: { count: 4, files: 11 },
    trend,
    rows: {
      pages: [
        { key: '/checkout', before: 212, after: 182, change: -0.14 },
        { key: '/signup', before: 96, after: 93, change: -0.03 },
        { key: '/', before: 968, after: 951, change: -0.02 },
        { key: '/pricing', before: 405, after: 412, change: 0.02 },
        { key: '/changelog', before: 88, after: 90, change: 0.02 },
        { key: '/docs/quickstart', before: 214, after: 221, change: 0.03 },
      ],
      sources: [
        { key: 'news.ycombinator.com', before: 182, after: 161, change: -0.12 },
        { key: 'x.com', before: 54, after: 52, change: -0.04 },
        { key: 'Direct', before: 511, after: 498, change: -0.03 },
        { key: 'google.com', before: 372, after: 379, change: 0.02 },
        { key: 'github.com', before: 128, after: 131, change: 0.02 },
        { key: 'producthunt.com', before: 26, after: 27, change: 0.04 },
      ],
      events: [
        { key: 'checkout_started', before: 64, after: 50, change: -0.22 },
        { key: 'purchase_completed', before: 31, after: 25, change: -0.19 },
        { key: 'signup_completed', before: 90, after: 87, change: -0.03 },
        { key: 'plan_changed', before: 8, after: 8, change: 0 },
        { key: 'signup_started', before: 112, after: 113, change: 0 },
        { key: 'invite_sent', before: 41, after: 43, change: 0.05 },
      ],
      devices: [
        { key: 'Safari', before: 301, after: 283, change: -0.06 },
        { key: 'Edge', before: 68, after: 67, change: -0.01 },
        { key: 'Chrome', before: 540, after: 549, change: 0.02 },
        { key: 'Firefox', before: 104, after: 106, change: 0.02 },
        { key: 'Arc', before: 23, after: 24, change: 0.04 },
      ],
    },
    devices: [
      { id: 'desktop', before: 0.66, after: 0.67 },
      { id: 'mobile', before: 0.31, after: 0.3 },
      { id: 'tablet', before: 0.03, after: 0.03 },
    ],
    funnel: [
      { before: 1, after: 1 },
      { before: 0.226, after: 0.219 },
      { before: 0.048, after: 0.039 },
    ],
    medianSecondsToConvert: { before: 288, after: 302 },
  };
}

/**
 * `telemetry.events.retention` over its 30-day horizon as the card reads it: 31 daily cohorts, newest first, with
 * D1/D7/D30 unobserved (null) where that day has not come yet; DAU/WAU/MAU for the same window.
 */
export function createProductRetentionFixture(
  now = PRODUCT_ANALYTICS_NOW,
): ProductRetention {
  const random = seeded(23);
  const today = Math.floor(now / DAY) * DAY;
  const cohorts = Array.from({ length: 31 }, (_, daysAgo) => {
    const at = today - daysAgo * DAY;
    const weekday = new Date(at).getUTCDay();
    const weekend = weekday === 0 || weekday === 6;
    const actors = Math.round((weekend ? 1_900 : 3_100) + random() * 600);
    const observed = (offset: number, base: number) =>
      daysAgo >= offset ? base + (random() - 0.5) * base * 0.3 : null;
    return {
      at,
      actors,
      rates: [1, observed(1, 0.31), observed(7, 0.14), observed(30, 0.06)],
    };
  });
  return {
    dayOffsets: [0, 1, 7, 30],
    cohorts,
    dau: 6_184,
    wau: 31_420,
    mau: 92_730,
    stickiness: 6_184 / 92_730,
  };
}
