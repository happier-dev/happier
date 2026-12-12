import { describe, expect, it } from 'vitest';
import * as database from '@happier-dev/database-protocol';

import { createTelemetryCaptureReads } from '../telemetryCaptureReads';
import {
  deleteProductFunnel,
  readProductAnalytics,
  readProductBreakdown,
  readProductEventNames,
  readProductFunnel,
  readProductImpact,
  saveProductFunnel,
} from './productAnalyticsReads';

const NOW = 1_764_000_000_000;
const ADDRESS = { serverId: 'server', environmentId: 'env' };
const SIGNUP = {
  id: 'signup',
  name: 'Signup',
  steps: [
    { event: '$pageview', propertyFilter: { key: 'path', value: '/pricing' } },
    { event: 'signup' },
  ],
};
const CHECKOUT = {
  id: 'checkout',
  name: 'Checkout',
  steps: [{ event: 'cart' }, { event: 'paid' }],
};

type Call = { actionId: string; input: unknown };

/** The collector's Action transport is the boundary; every read and write below goes through the real reads owner. */
function readsFor(answer: (call: Call) => unknown) {
  const calls: Call[] = [];
  const reads = createTelemetryCaptureReads(
    async ({ actionId, input }) => {
      calls.push({ actionId, input });
      return answer({ actionId, input });
    },
    {
      scope: { serverId: 'server', accountId: 'account' },
      collectorMachineId: 'collector',
      environmentId: 'env',
      serverIdentityId: 'server',
    },
    async () => ({ ok: true, items: [], nextCursor: null }),
  );
  return { reads, calls };
}

const funnelStep = (event: string, index: number) => ({
  index,
  event,
  actors: 10 - index,
  conversionFromStart: index ? 0.5 : 1,
  dropoffFromPrevious: index ? 0.5 : 0,
  medianSecondsFromPrevious: index ? 30 : null,
});

describe('readProductAnalytics', () => {
  it('projects visit and bounce counts for sparse current and previous windows', async () => {
    const hour = 3_600_000;
    const now = Math.floor(NOW / hour) * hour;
    const windowMs = 24 * hour;
    const first = now - 20 * hour;
    const second = first + 8 * hour;
    const { reads } = readsFor(({ input }) => {
      expect(database.TELEMETRY_ANALYTICS_SCHEMAS_V1.overview.input.parse(input)).toMatchObject({
        bucketMs: hour, includeVisitMetrics: true,
      });
      const trend = { totalEvents: 6, uniqueActors: 3, buckets: [
        { at: first, events: 4, uniqueActors: 2 }, { at: second, events: 2, uniqueActors: 1 },
      ] };
      const empty = { rows: [], hasMore: false };
      return { trend, previous: trend, pageviews: trend, visitMetrics: {
        current: { visits: 3, bounces: 1, buckets: [
          { at: first, visits: 2, bounces: 1 }, { at: second, visits: 1, bounces: 0 },
        ] },
        previous: { visits: 1, bounces: 1, buckets: [{ at: first - windowMs, visits: 1, bounces: 1 }] },
      }, breakdowns: { device: empty, service: empty, path: empty, referrer: empty, event: empty, browser: empty } };
    });
    const { data } = await readProductAnalytics(reads, {
      now, windowMs, filters: [], lastEventAt: null, collectorReadiness: null,
    });
    expect(data.kpis.filter(({ id }) => id === 'visits' || id === 'bounceRate')).toEqual([
      { id: 'visits', value: 3, previous: 1, spark: [2, 1] },
      { id: 'bounceRate', value: 1 / 3, previous: 1, spark: [0.5, 0] },
    ]);
    expect(data).toMatchObject({ trendBucketMs: hour });
    expect(data.trend.map(({ values, previous }) => [values.visits, previous.bounceRate])).toEqual([[2, 1], [1, null]]);
  });

  it('aligns the previous visitors by the shifted bucket time when occupancy differs', async () => {
    const hour = 3_600_000;
    const windowMs = 24 * hour;
    const since = NOW - windowMs;
    const bucket = (at: number, uniqueActors: number) => ({ at, events: uniqueActors, uniqueActors });
    const { reads } = readsFor(({ actionId, input }) => {
      expect(actionId).toBe(database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1);
      expect(database.TELEMETRY_ANALYTICS_SCHEMAS_V1.overview.input.parse(input)).toMatchObject({ since, until: NOW });
      const trend = { totalEvents: 5, uniqueActors: 4, buckets: [bucket(since + 8 * hour, 2), bucket(since + 10 * hour, 3)] };
      const previous = { totalEvents: 14, uniqueActors: 10, buckets: [bucket(since - windowMs + 9 * hour, 6), bucket(since - windowMs + 10 * hour, 8)] };
      const empty = { rows: [], hasMore: false };
      return { trend, previous, pageviews: trend, breakdowns: {
        device: empty, service: empty, path: empty, referrer: empty, event: empty, browser: empty,
      } };
    });
    const { data } = await readProductAnalytics(reads, {
      now: NOW, windowMs, filters: [], lastEventAt: null, collectorReadiness: null,
    });
    expect(data.trend.map(({ at, previous }) => [at, previous.visitors])).toEqual([
      [since + 8 * hour, null],
      [since + 10 * hour, 8],
    ]);
  });

  it('offers the collector’s surfaces (service breakdown) as Surface filter facts', async () => {
    const { reads, calls } = readsFor(({ actionId, input }) => {
      expect(actionId).toBe(database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1);
      expect(database.TELEMETRY_ANALYTICS_SCHEMAS_V1.overview.input.parse(input)).toMatchObject(ADDRESS);
      const trend = { totalEvents: 4, uniqueActors: 2, buckets: [] };
      const empty = { rows: [], hasMore: false };
      return { trend, previous: trend, pageviews: trend, breakdowns: {
        device: empty, path: empty, referrer: empty, event: empty, browser: empty,
        service: {
          rows: [
            { key: 'app-ios', events: 3, uniqueActors: 2 },
            { key: 'website', events: 1, uniqueActors: 1 },
            { key: '', events: 1, uniqueActors: 1 },
          ],
          hasMore: false,
        },
      } };
    });
    const { data } = await readProductAnalytics(reads, {
      now: NOW,
      windowMs: 86_400_000,
      filters: [],
      lastEventAt: null,
      collectorReadiness: null,
    });
    expect(data.surfaces).toEqual(['app-ios', 'website']);
    expect(calls).toHaveLength(1);
  });
});

describe('named funnels', () => {
  it('projects the saved funnel comparison and conversion sparkline', async () => {
    const at = NOW - 7_200_000;
    const { reads } = readsFor(({ input }) => {
      expect(database.TELEMETRY_ANALYTICS_SCHEMAS_V1.funnelRead.input.parse(input)).toMatchObject({
        funnelId: 'checkout', comparisonBucketMs: 3_600_000,
      });
      return {
        definition: { revision: 1, steps: CHECKOUT.steps },
        steps: CHECKOUT.steps.map(({ event }, index) => funnelStep(event, index)),
        previousConversionFromStart: 0.25,
        conversionBuckets: [{ at, conversionFromStart: 0.2 }, { at: at + 3_600_000, conversionFromStart: 0.6 }],
      };
    });
    const result = await readProductFunnel(reads, { now: NOW, windowMs: 86_400_000, filters: [] }, 'checkout',
      new AbortController().signal);
    expect(result.kpi).toEqual({ id: 'conversionRate', value: 0.5, previous: 0.25, spark: [0.2, 0.6] });
  });

  it('reads the chosen funnel by id, with the Environment’s funnels and that funnel’s own step conditions', async () => {
    const { reads, calls } = readsFor(() => ({
      definition: {
        revision: 4,
        steps: SIGNUP.steps,
        funnels: [SIGNUP, CHECKOUT],
      },
      activeFunnelId: 'checkout',
      medianSecondsToConvert: 101,
      funnels: [SIGNUP, CHECKOUT],
      steps: CHECKOUT.steps.map((step, index) => funnelStep(step.event, index)),
    }));
    const result = await readProductFunnel(
      reads,
      { now: NOW, windowMs: 86_400_000, filters: [] },
      'checkout',
      new AbortController().signal,
    );
    expect(calls.map((call) => call.input)).toEqual([
      { ...ADDRESS, since: NOW - 86_400_000, until: NOW, funnelId: 'checkout', comparisonBucketMs: 3_600_000 },
    ]);
    expect(result.activeFunnelId).toBe('checkout');
    expect(result.revision).toBe(4);
    expect(result.funnel?.medianSecondsToConvert).toBe(101);
    expect(result.funnels).toEqual([SIGNUP, CHECKOUT]);
    // Step 1 of Checkout is `cart`, not Signup's `/pricing` pageview: conditions come from the active funnel.
    expect(result.funnel?.steps.map((step) => [step.event, step.path])).toEqual(
      [
        ['cart', null],
        ['paid', null],
      ],
    );
  });

  it('omits funnelId to read the Environment’s first funnel', async () => {
    const { reads, calls } = readsFor(() => ({
      definition: null,
      steps: [],
      funnels: [],
    }));
    const result = await readProductFunnel(
      reads,
      { now: NOW, windowMs: 86_400_000, filters: [] },
      null,
      new AbortController().signal,
    );
    expect(calls.map((call) => call.input)).toEqual([
      { ...ADDRESS, since: NOW - 86_400_000, until: NOW, comparisonBucketMs: 3_600_000 },
    ]);
    expect(result).toMatchObject({
      funnel: null,
      funnels: [],
      activeFunnelId: null,
      revision: 0,
    });
  });

  it('writes edits, creations and deletions as closed `telemetry.funnel.set` operands', async () => {
    const { reads, calls } = readsFor(() => ({ ok: true }));
    const steps = [
      { event: '$pageview', propertyFilter: { key: 'path', value: '/pricing' } },
      { event: 'signup' },
    ];
    await expect(
      saveProductFunnel(
        reads,
        4,
        { funnelId: 'signup', name: 'Signups', steps },
        [SIGNUP, CHECKOUT],
      ),
    ).resolves.toBe('signup');
    await expect(
      saveProductFunnel(reads, 5, { funnelId: null, name: 'Checkout', steps }, [
        SIGNUP,
        CHECKOUT,
      ]),
    ).resolves.toBe('checkout-2');
    await expect(
      saveProductFunnel(reads, 6, { funnelId: null, name: '購入', steps }, []),
    ).resolves.toBe('funnel');
    await deleteProductFunnel(reads, 7, 'checkout');
    const operands = calls.map((call) =>
      database.TELEMETRY_ANALYTICS_SCHEMAS_V1.funnelSet.input.parse(call.input),
    );
    const pricing = {
      event: '$pageview',
      propertyFilter: { key: 'path', value: '/pricing' },
    };
    expect(operands).toEqual([
      {
        ...ADDRESS,
        expectedRevision: 4,
        funnelId: 'signup',
        name: 'Signups',
      },
      {
        ...ADDRESS,
        expectedRevision: 5,
        funnelId: 'checkout-2',
        name: 'Checkout',
        steps: [pricing, { event: 'signup' }],
      },
      {
        ...ADDRESS,
        expectedRevision: 6,
        funnelId: 'funnel',
        name: '購入',
        steps: [pricing, { event: 'signup' }],
      },
      { ...ADDRESS, expectedRevision: 7, funnelId: 'checkout', delete: true },
    ]);
  });

  it('compares the selected funnel when Deploy Impact opens', async () => {
    const { reads, calls } = readsFor(() => ({
      status: 'inconclusive',
      reasons: ['previous_deployment_required'],
    }));
    const marker = {
      id: 'release-2',
      at: NOW - 60_000,
      version: 'release-2',
      commit: null,
      live: true,
    };
    await readProductImpact(reads, marker, [marker], 86_400_000, 'checkout');
    await readProductImpact(reads, marker, [marker], 86_400_000, null);
    expect(
      calls
        .filter(
          (call) =>
            call.actionId === database.TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1,
        )
        .map((call) => call.input),
    ).toEqual([
      {
        ...ADDRESS,
        windowMs: 86_400_000,
        measure: { kind: 'product' },
        funnelId: 'checkout',
      },
      { ...ADDRESS, windowMs: 86_400_000, measure: { kind: 'product' } },
    ]);
  });
});

describe('catalog reads', () => {
  it('reads property keys through telemetry.events.properties.list when the properties segment is selected', async () => {
    const { reads, calls } = readsFor(({ actionId, input }) => {
      expect(actionId).toBe(database.TELEMETRY_EVENTS_PROPERTIES_LIST_ACTION_ID_V1);
      const parsed = database.TELEMETRY_ANALYTICS_SCHEMAS_V1.properties.input.parse(input);
      expect(parsed).toEqual({
        ...ADDRESS,
        since: NOW - 86_400_000,
        until: NOW,
        limit: 9,
        event: 'signup',
      });
      return { propertyKeys: ['plan', 'billing'], hasMore: false };
    });
    const list = await readProductBreakdown(
      reads,
      {
        now: NOW,
        windowMs: 86_400_000,
        filters: [
          { dimension: 'event', operator: 'is', value: 'signup' },
          { dimension: 'page', operator: 'is', value: '/pricing' },
        ],
      },
      'properties',
      10,
      new AbortController().signal,
    );
    expect(calls).toHaveLength(1);
    expect(list).toEqual({
      rows: [
        { key: 'plan', value: null, share: null, change: null },
        { key: 'billing', value: null, share: null, change: null },
      ],
      total: 2,
    });
  });

  it('reads event names through telemetry.events.names.list on demand', async () => {
    const { reads, calls } = readsFor(({ actionId, input }) => {
      expect(actionId).toBe(database.TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1);
      const parsed = database.TELEMETRY_ANALYTICS_SCHEMAS_V1.names.input.parse(input);
      expect(parsed).toEqual({
        ...ADDRESS,
        since: NOW - 86_400_000,
        until: NOW,
        limit: 50,
      });
      return {
        events: [
          { name: '$pageview', count: 42 },
          { name: 'signup', count: 12 },
        ],
        hasMore: false,
      };
    });
    const names = await readProductEventNames(
      reads,
      { now: NOW, windowMs: 86_400_000 },
      new AbortController().signal,
    );
    expect(calls).toHaveLength(1);
    expect(names).toEqual(['$pageview', 'signup']);
  });
});
