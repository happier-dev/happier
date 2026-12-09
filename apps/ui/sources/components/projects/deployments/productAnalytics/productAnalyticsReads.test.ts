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
  it('offers the collector’s surfaces (service breakdown) as Surface filter facts', async () => {
    const { reads, calls } = readsFor(({ actionId, input }) => {
      if (actionId === database.TELEMETRY_EVENTS_TREND_ACTION_ID_V1)
        return { totalEvents: 4, uniqueActors: 2, buckets: [] };
      const { dimension } =
        database.TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse(input);
      if (dimension.kind === 'service') {
        return {
          rows: [
            { key: 'app-ios', events: 3, uniqueActors: 2 },
            { key: 'website', events: 1, uniqueActors: 1 },
            { key: '', events: 1, uniqueActors: 1 },
          ],
          hasMore: false,
        };
      }
      return { rows: [], hasMore: false };
    });
    const { data } = await readProductAnalytics(reads, {
      now: NOW,
      windowMs: 86_400_000,
      filters: [],
      lastEventAt: null,
      collectorReadiness: null,
    });
    expect(data.surfaces).toEqual(['app-ios', 'website']);
    expect(
      calls.filter(
        (call) =>
          call.actionId === database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1,
      ),
    ).toHaveLength(2);
  });
});

describe('named funnels', () => {
  it('reads the chosen funnel by id, with the Environment’s funnels and that funnel’s own step conditions', async () => {
    const { reads, calls } = readsFor(() => ({
      definition: {
        revision: 4,
        steps: SIGNUP.steps,
        funnels: [SIGNUP, CHECKOUT],
      },
      activeFunnelId: 'checkout',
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
      { ...ADDRESS, since: NOW - 86_400_000, until: NOW, funnelId: 'checkout' },
    ]);
    expect(result.activeFunnelId).toBe('checkout');
    expect(result.revision).toBe(4);
    expect(result.funnels).toEqual([
      {
        id: 'signup',
        name: 'Signup',
        steps: [
          { event: '$pageview', path: '/pricing' },
          { event: 'signup', path: '' },
        ],
      },
      {
        id: 'checkout',
        name: 'Checkout',
        steps: [
          { event: 'cart', path: '' },
          { event: 'paid', path: '' },
        ],
      },
    ]);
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
      { ...ADDRESS, since: NOW - 86_400_000, until: NOW },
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
      { event: '$pageview', path: '/pricing' },
      { event: 'signup', path: '' },
    ];
    await expect(
      saveProductFunnel(
        reads,
        4,
        { funnelId: 'signup', name: 'Signups', steps },
        ['signup', 'checkout'],
      ),
    ).resolves.toBe('signup');
    await expect(
      saveProductFunnel(reads, 5, { funnelId: null, name: 'Checkout', steps }, [
        'signup',
        'checkout',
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
        steps: [pricing, { event: 'signup' }],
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
