// @vitest-environment jsdom
import {
  TELEMETRY_ANALYTICS_SCHEMAS_V1,
  TELEMETRY_EVENTS_TREND_ACTION_ID_V1,
  TELEMETRY_FUNNEL_READ_ACTION_ID_V1,
  databaseActionLocalIdV1,
} from '@happier-dev/database-protocol';
import { formatHappierDuration } from '@happier-dev/plugin-ui/components';
import { act, useState } from 'react';
import { getWidgetSizeFootprintV1 } from '@happier-dev/protocol/widgets';
import { defineUiSurface, WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import {
  createPluginUiTestkit,
  createSurfaceContextFixture,
  type PluginUiTestkit,
  type PluginUiTestkitExecuteActionInput,
  type PluginUiTestkitHostHandlers,
} from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TelemetryAppVitalsWidget, renderSurface as renderAppVitals } from './appVitalsWidget.js';
import { renderSurface as renderMetric } from './metricWidget.js';
import { TelemetrySlowestRoutesWidget, renderSurface as renderSlowestRoutes } from './slowestRoutesWidget.js';

/**
 * The Telemetry widgets mounted the way Home mounts an installed widget: the bindings arrive as the
 * launch input, and every read crosses the mounted Host API (the collector Actions and the
 * Environment list and trend Resource). Only that boundary is answered here; the widgets' own logic runs for real.
 */

const ENVIRONMENT = { serverId: 'home-1', environmentId: 'env-production' };
const HOUR = 3_600_000;
const TREND_LOCAL_ID = databaseActionLocalIdV1(TELEMETRY_EVENTS_TREND_ACTION_ID_V1);
const FUNNEL_LOCAL_ID = databaseActionLocalIdV1(TELEMETRY_FUNNEL_READ_ACTION_ID_V1);
const EVENT_NAME = 'paywall_purchased';
const SURFACE = 'app-ios';
const SURFACE_FILTER = { kind: 'service', operator: 'is', value: SURFACE };

type Call = Readonly<{
  action: PluginUiTestkitExecuteActionInput['action'];
  localId: string;
  input: Record<string, unknown>;
}>;
type Answer = (localId: string, input: Record<string, unknown>) => JsonValue | Promise<JsonValue>;

const ENVIRONMENT_CAPTION = {
  items: [{ environment: { id: 'env-production' }, title: 'Production', projectSourceName: 'billing-api' }],
};
function jsonContent(value: JsonValue) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return { bytes, contentType: 'application/json', digest: computePluginUiArtifactSha256DigestV1(bytes) };
}
const ENDPOINT = (
  route: string,
  requestCount: number,
  totalDurationMs: number,
  errorRate: number | null,
) => ({
  serviceName: 'billing-api/Production',
  method: 'POST',
  route,
  requestCount,
  errorCount: 0,
  errorRate,
  totalDurationMs,
  databaseTimeMs: 0,
});

/** The collector's p95 answer: one hour intervals, request counts and error rates per interval. */
function metricsAnswer(
  input: Record<string, unknown>,
  measured: Record<string, unknown>,
  selectedServiceName: string | null = 'billing-api/Production',
  withGap = false,
): JsonValue {
  const since = input.since as number;
  const until = input.until as number;
  const trend = [];
  for (let at = since; at < until; at += HOUR) {
    if (withGap && (at === until - HOUR || at === since + HOUR)) continue;
    const latestMeasured = withGap && at === until - 2 * HOUR;
    trend.push({
      since: at,
      until: Math.min(at + HOUR, until),
      unit: 'ms',
      value: latestMeasured ? 460 : 400,
      p95: latestMeasured ? 460 : 400,
      count: 3600,
      errorRate: latestMeasured ? 0 : 0.02,
    });
  }
  return {
    ...(selectedServiceName ? { selectedServiceName } : {}),
    result: {
      status: 'up',
      observedAt: until,
      measurements: {
        measure: 'p95',
        unit: 'ms',
        basis: 'metric_points',
        producers: [{ serviceName: 'billing-api/Production' }],
        window: { since, until },
        completeness: 'complete',
        reasons: [],
        ...measured,
      },
      evidence: { kind: 'none' },
    },
    routes: [],
    trend,
  };
}

const okAnswer =
  (measured: Record<string, unknown>): Answer =>
  (localId, input) => {
    if (localId === 'capture/endpoints/list') {
      return {
        ok: true,
        source: input.source as JsonValue,
        items: [
          ENDPOINT('/cart', 200, 20_000, 0),
          ENDPOINT('/checkout', 100, 141_000, 0.05),
          ENDPOINT('/health', 0, 0, null),
        ],
      };
    }
    if (localId === 'capture/metrics/read')
      return metricsAnswer(input, measured);
    throw new Error(`unexpected ${localId}`);
  };

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

async function mount(
  surface: typeof renderAppVitals,
  launchInput: JsonValue,
  answer: Answer,
  resourceHandlers?: Pick<PluginUiTestkitHostHandlers, 'readResource' | 'watchResource'>,
) {
  const calls: Call[] = [];
  const resourceReads: unknown[] = [];
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'telemetry-widget', mountNonce: 'mount-1' },
      authorPlugin: { id: 'happier.telemetry', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture({
        locale: 'en-GB',
        accountScope: { serverId: 'home-1', accountId: 'account-1' },
      }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ paneHeader: true }),
      launchInput,
      handlers: {
        readResource: async request => {
          resourceReads.push(request.resource);
          return resourceHandlers?.readResource?.(request) ?? jsonContent(ENVIRONMENT_CAPTION);
        },
        executeAction: async ({ action, input }) => {
          const localId = typeof action === 'string' ? action : action.localId;
          calls.push({ action, localId, input: input as Record<string, unknown> });
          return answer(localId, input as Record<string, unknown>);
        },
        ...(resourceHandlers?.watchResource ? { watchResource: resourceHandlers.watchResource } : {}),
      },
    });
  });
  mounted.push(fixture);
  return { page: fixture, calls, resourceReads };
}

describe('App vitals widget', () => {
  it('reads its Environment once on mount and draws requests, p95 and errors over the last 24 hours', async () => {
    const day = 24 * HOUR;
    const { page, calls, resourceReads } = await mount(
      renderAppVitals,
      { environment: ENVIRONMENT },
      okAnswer({
        p95Ms: 412,
        errorRate: 0.024,
        requestCount: Math.round((3.3 * day) / 1000),
      }),
    );
    await vi.waitFor(async () => {
      await expect(page.getByText('412 ms')).resolves.toBeDefined();
    });
    await expect(page.getByText('3.3/s')).resolves.toBeDefined();
    await expect(page.getByText('2.4%')).resolves.toBeDefined();
    await expect(page.getByText('billing-api · Production')).resolves.toBeDefined();
    expect(calls.map((call) => call.localId)).toEqual(['capture/metrics/read']);
    expect(resourceReads).toEqual([{ hostRead: 'deployments.environments.list',
      input: { serverId: ENVIRONMENT.serverId, environmentIds: [ENVIRONMENT.environmentId] } }]);
    const metrics = calls.find(
      (call) => call.localId === 'capture/metrics/read',
    )!.input;
    expect(metrics).toMatchObject({
      ...ENVIRONMENT,
      measure: { kind: 'http', statistic: 'p95' },
    });
    expect((metrics.until as number) - (metrics.since as number)).toBe(day);
  });

  it.each([
    { errorRate: 0, expected: '100%' },
    { errorRate: 1 / 3_000_000, expected: '99.9%' },
    { errorRate: 0.07, expected: '93%' },
    { errorRate: undefined, expected: null },
  ])('shows $expected requests worked for error rate $errorRate', async ({ errorRate, expected }) => {
    const { page } = await mount(renderAppVitals, { environment: ENVIRONMENT },
      okAnswer({ p95Ms: 412, requestCount: 3_000_000, ...(errorRate === undefined ? {} : { errorRate }) }));
    await vi.waitFor(async () => { await expect(page.getByText('412 ms')).resolves.toBeDefined(); });
    const summary = document.querySelector<HTMLElement>('[data-testid="telemetry.app-vitals.summary"]');
    if (expected === null) {
      expect(summary).toBeNull();
    } else {
      expect(summary?.textContent).toContain(expected);
      expect(summary?.textContent).toContain('of requests worked');
    }
  });

  it('reads one metrics Action per widget and shares the Environment caption demand', async () => {
    const surfaces = defineUiSurface(({ launchInput }) => <>
      <TelemetryAppVitalsWidget launchInput={launchInput} />
      <TelemetryAppVitalsWidget launchInput={launchInput} />
      <TelemetryAppVitalsWidget launchInput={launchInput} />
    </>);
    const { calls, resourceReads } = await mount(surfaces, { environment: ENVIRONMENT },
      okAnswer({ p95Ms: 412 }));
    await vi.waitFor(() => {
      expect(calls.filter(call => call.localId === 'capture/metrics/read')).toHaveLength(3);
      expect(calls.filter(call => call.localId === 'capture/endpoints/list')).toHaveLength(0);
      expect(resourceReads).toHaveLength(1);
    });
  });

  it('shows the last measured p95 and error rate when a gap leaves no window figures', async () => {
    const { page, calls } = await mount(renderAppVitals, { environment: ENVIRONMENT }, (action, input) => {
      expect(action).toBe('capture/metrics/read');
      return metricsAnswer(input, { completeness: 'unknown', reasons: ['gap'] }, undefined, true);
    });
    await vi.waitFor(() => page.getByText('460 ms'));
    await expect(page.getByText('0%')).resolves.toBeDefined();
    const card = document.querySelector('[data-testid="telemetry.app-vitals"]');
    expect(card?.textContent?.match(/Latest measured interval/g)).toHaveLength(2);
    expect(calls.map(call => call.localId)).toEqual(['capture/metrics/read']);
  });

  it('keeps a missing value a dash and a zero a zero', async () => {
    const { page } = await mount(
      renderAppVitals,
      { environment: ENVIRONMENT },
      okAnswer({ errorRate: 0, requestCount: 0 }),
    );
    await vi.waitFor(async () => {
      await expect(page.getByText('0%')).resolves.toBeDefined();
    });
    await expect(page.getByText('0/s')).resolves.toBeDefined();
    await expect(page.getByText('—')).resolves.toBeDefined();
  });

  it('says it is waiting for traffic when the one metrics read finds no endpoint', async () => {
    const { page, calls } = await mount(
      renderAppVitals,
      { environment: ENVIRONMENT },
      (localId, input) =>
        localId === 'capture/metrics/read' ? metricsAnswer(input, {}, null) : okAnswer({})(localId, input),
    );
    await vi.waitFor(async () => {
      await expect(
        page.getByText('Waiting for traffic'),
      ).resolves.toBeDefined();
    });
    expect(calls.map(call => call.localId)).toEqual(['capture/metrics/read']);
  });

  it.each(['vitals', 'heap'] as const)('shows the Metrics settings guidance for disabled %s', async widget => {
    const { page } = await mount(widget === 'vitals' ? renderAppVitals : renderMetric,
      { environment: ENVIRONMENT, metric: 'heap' },
      () => ({ result: { status: 'unknown', cause: { reason: 'metrics_disabled' } }, routes: [], trend: [] }));
    await vi.waitFor(async () => {
      await expect(page.getByText('Turn on Metrics in the Environment’s Telemetry settings.')).resolves.toBeDefined();
    });
  });

  it('updates App vitals when Metrics are disabled and its collector is cleared', async () => {
    const reference = {
      hostRead: 'deployments.environments.list' as const,
      input: { serverId: ENVIRONMENT.serverId, environmentIds: [ENVIRONMENT.environmentId] },
    };
    function snapshot(metricsEnabled: boolean) {
      const [item] = ENVIRONMENT_CAPTION.items;
      return jsonContent({ items: [{ ...item, metricsEnabled,
        environment: { ...item!.environment, telemetryMachineId: metricsEnabled ? 'collector' : null } }] });
    }
    let current = snapshot(true);
    let collectorAvailable = true;
    const { page, calls } = await mount(renderAppVitals, { environment: ENVIRONMENT }, (action, input) => {
      if (!collectorAvailable) throw new PluginError({ code: 'machine_unavailable' });
      return okAnswer({ p95Ms: 412 })(action, input);
    }, {
      async readResource() { return current; },
      async watchResource() { return { digest: current.digest }; },
    });
    await vi.waitFor(async () => { await expect(page.getByText('412 ms')).resolves.toBeDefined(); });
    await act(async () => {
      collectorAvailable = false;
      current = snapshot(false);
      page.invalidateResource(reference, current.digest);
    });
    await vi.waitFor(async () => {
      await expect(page.getByText('Turn on Metrics in the Environment’s Telemetry settings.')).resolves.toBeDefined();
    });
    expect(calls.map(call => call.localId)).toEqual(['capture/metrics/read']);
    await act(async () => {
      collectorAvailable = true;
      current = snapshot(true);
      page.invalidateResource(reference, current.digest);
    });
    await vi.waitFor(async () => {
      expect(calls.map(call => call.localId)).toEqual(['capture/metrics/read', 'capture/metrics/read']);
      await expect(page.getByText('412 ms')).resolves.toBeDefined();
    });
  });

  it('reports an unavailable collector when Metrics are enabled', async () => {
    const [item] = ENVIRONMENT_CAPTION.items;
    const { page } = await mount(renderAppVitals, { environment: ENVIRONMENT }, () => {
      throw new PluginError({ code: 'machine_unavailable' });
    }, {
      async readResource() {
        return jsonContent({ items: [{ ...item, metricsEnabled: true,
          environment: { ...item!.environment, telemetryMachineId: 'collector' } }] });
      },
    });
    await vi.waitFor(async () => {
      await expect(page.getByText('The telemetry collector is unavailable.')).resolves.toBeDefined();
    });
  });

  it("shows the collector's typed refusal as the error block, with Retry", async () => {
    let unavailable = true;
    const { page, calls, resourceReads } = await mount(
      renderAppVitals,
      { environment: ENVIRONMENT },
      (localId, input) =>
        unavailable && localId === 'capture/metrics/read'
          ? {
              ok: false,
              code: 'collector_unreachable',
              message: 'The collector is offline.',
            }
          : okAnswer({})(localId, input),
    );
    await vi.waitFor(async () => {
      await expect(
        page.getByText('Telemetry is unavailable'),
      ).resolves.toBeDefined();
    });
    unavailable = false;
    await act(async () => { await page.press(await page.getByRole('button', { name: 'Retry' })); });
    await vi.waitFor(async () => {
      expect(calls.filter(call => call.localId === 'capture/metrics/read')).toHaveLength(2);
      await expect(page.getByText('billing-api · Production')).resolves.toBeDefined();
    });
    expect(resourceReads).toHaveLength(1);
  });
});

describe('Metric widget', () => {
  it('updates the visible Pageviews when its Collector publishes a new trend, without reopening', async () => {
    function trend(totalEvents: number) {
      return TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.result.parse({ totalEvents, uniqueActors: totalEvents, buckets: [] });
    }
    function snapshot(totalEvents: number) {
      return jsonContent({ view: 'analytics-trend', result: trend(totalEvents) });
    }
    const reference = {
      hostRead: 'telemetry.capture' as const,
      input: { action: { pluginId: 'happier.telemetry', localId: TREND_LOCAL_ID },
        input: { ...ENVIRONMENT, bucketMs: HOUR, event: '$pageview' } },
      windowMs: 24 * HOUR,
    };
    let current = snapshot(1);
    const { page, calls } = await mount(renderMetric, { environment: ENVIRONMENT, metric: 'pageviews' },
      action => {
        expect(action).toBe(TREND_LOCAL_ID);
        return trend(1);
      }, {
        async readResource({ resource }) {
          return typeof resource !== 'string' && 'hostRead' in resource && resource.hostRead === 'telemetry.capture'
            ? current : jsonContent(ENVIRONMENT_CAPTION);
        },
        async watchResource() { return { digest: current.digest }; },
      });
    await expect(page.findByRole('group', { name: 'Pageviews: 1' })).resolves.toBeDefined();
    await act(async () => {
      current = snapshot(2);
      page.invalidateResource(reference, current.digest);
    });
    await expect(page.findByRole('group', { name: 'Pageviews: 2' })).resolves.toBeDefined();
    expect(calls).toEqual([]);
  });

  it('uses the finite trend when the host does not support the Resource', async () => {
    const trend = TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.result.parse({ totalEvents: 1, uniqueActors: 1, buckets: [] });
    const { page, calls } = await mount(renderMetric, { environment: ENVIRONMENT, metric: 'pageviews' }, (action) => {
      expect(action).toBe(TREND_LOCAL_ID);
      return trend;
    }, {
      async readResource({ resource }) {
        if (typeof resource !== 'string' && 'hostRead' in resource && resource.hostRead === 'telemetry.capture') {
          throw new PluginError({ code: 'plugin_resource_transport_not_supported' });
        }
        return jsonContent(ENVIRONMENT_CAPTION);
      },
    });

    await expect(page.findByRole('group', { name: 'Pageviews: 1' })).resolves.toBeDefined();
    expect(calls.map(call => call.localId)).toEqual([TREND_LOCAL_ID]);
  });

  it('shows the scoped Resource refusal without falling back to an Action', async () => {
    const { page, calls } = await mount(renderMetric, { environment: ENVIRONMENT, metric: 'pageviews' }, okAnswer({}), {
      async readResource({ resource }) {
        if (typeof resource !== 'string' && 'hostRead' in resource && resource.hostRead === 'telemetry.capture') {
          throw new PluginError({ code: 'permission_denied', message: 'Cannot read this Environment.' });
        }
        return jsonContent(ENVIRONMENT_CAPTION);
      },
    });

    await vi.waitFor(async () => {
      await expect(page.getByText('Cannot read this Environment.')).resolves.toBeDefined();
    });
    await expect(page.findByRole('button', { name: 'Retry' })).resolves.toBeDefined();
    expect(calls).toEqual([]);
  });

  it.each([
    { metric: 'p95', number: '460 ms', label: 'p95 request time' },
    { metric: 'errorRate', number: '0%', label: 'Error rate' },
  ])('shows the last measured $metric after a series gap', async ({ metric, number, label }) => {
    const { page, calls } = await mount(renderMetric, { environment: ENVIRONMENT, metric, show: 'number' },
      (action, input) => {
        expect(action).toBe('capture/metrics/read');
        return metricsAnswer(input, { completeness: 'unknown', reasons: ['gap'] }, undefined, true);
      });
    await expect(page.findByRole('group', { name: `${label}: ${number}, Latest measured interval` })).resolves.toBeDefined();
    expect(calls.map(call => call.localId)).toEqual(['capture/metrics/read']);
  });

  it('reads the chosen metric over the chosen range', async () => {
    const { page, calls } = await mount(
      renderMetric,
      { environment: ENVIRONMENT, metric: 'errorRate', range: '7d' },
      okAnswer({ errorRate: 0.051 }),
    );
    await vi.waitFor(async () => {
      await expect(page.getByRole('group', { name: 'Error rate: 5.1%' })).resolves.toBeDefined();
    });
    const metrics = calls.find(
      (call) => call.localId === 'capture/metrics/read',
    )!.input;
    expect(metrics.measure).toEqual({ kind: 'http', statistic: 'errorRate' });
    expect((metrics.until as number) - (metrics.since as number)).toBe(
      7 * 24 * HOUR,
    );
  });

  it.each<{
    metric: string;
    label: string;
    event?: string;
    total: string;
    selection?: { eventName?: string; surface?: string };
    caption?: string;
  }>([
    { metric: 'visitors', label: 'Unique visitors', total: '12' },
    { metric: 'pageviews', label: 'Pageviews', event: '$pageview', total: '29' },
    { metric: 'events', label: 'Events', total: '29' },
    { metric: 'visitors', label: 'Unique visitors', event: EVENT_NAME, total: '12',
      selection: { eventName: EVENT_NAME }, caption: EVENT_NAME },
    { metric: 'pageviews', label: 'Pageviews', event: '$pageview', total: '29',
      selection: { eventName: EVENT_NAME, surface: SURFACE }, caption: SURFACE },
    { metric: 'events', label: 'Events', event: EVENT_NAME, total: '29',
      selection: { eventName: EVENT_NAME, surface: SURFACE }, caption: `${EVENT_NAME} · ${SURFACE}` },
  ])('reads $metric from the Environment analytics trend (selection: $selection)', async ({
    metric, label, event, total, selection, caption,
  }) => {
    const result = TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.result.parse({
      totalEvents: 29,
      uniqueActors: 12,
      buckets: [
        { at: HOUR, events: 16, uniqueActors: 9 },
        { at: 2 * HOUR, events: 13, uniqueActors: 8 },
      ],
    });
    const { page, calls, resourceReads } = await mount(
      renderMetric,
      { environment: ENVIRONMENT, metric, range: '7d', route: { method: 'GET', route: '/shop' }, ...selection },
      okAnswer({ p95Ms: 412 }),
      {
        async readResource({ resource }) {
          return typeof resource !== 'string' && 'hostRead' in resource && resource.hostRead === 'telemetry.capture'
            ? jsonContent({ view: 'analytics-trend', result }) : jsonContent(ENVIRONMENT_CAPTION);
        },
      },
    );
    expect(calls).toEqual([]);
    expect(resourceReads).toContainEqual({
      hostRead: 'telemetry.capture',
      input: { action: { pluginId: 'happier.telemetry', localId: TREND_LOCAL_ID },
        input: { ...ENVIRONMENT, bucketMs: HOUR,
          ...(event === undefined ? {} : { event }),
          ...(selection?.surface ? { filters: [SURFACE_FILTER] } : {}),
        },
      },
      windowMs: 7 * 24 * HOUR,
    });
    await expect(page.getByText(caption ? `${caption} · billing-api · Production` : 'billing-api · Production')).resolves.toBeDefined();
    await expect(page.getByRole('group', { name: `${label}: ${total}` })).resolves.toBeDefined();
    expect(document.querySelector('[data-testid="telemetry.metric.line"] svg')).not.toBeNull();
  });

  it.each([
    { name: 'unfiltered', selection: {} },
    { name: 'surface-filtered', selection: { eventName: EVENT_NAME, surface: SURFACE } },
  ])('shows the last step conversion for the $name Environment funnel', async ({ selection }) => {
    const steps = [{ event: '$pageview' }, { event: 'signup' }, { event: 'purchase' }];
    const { page, calls } = await mount(
      renderMetric,
      { environment: ENVIRONMENT, metric: 'funnelConversion', range: '24h', ...selection },
      (action, input) => {
        if (action !== FUNNEL_LOCAL_ID) {
          return okAnswer({ p95Ms: 412 })(action, input);
        }
        TELEMETRY_ANALYTICS_SCHEMAS_V1.funnelRead.input.parse(input);
        return TELEMETRY_ANALYTICS_SCHEMAS_V1.funnelRead.result.parse({
          definition: { revision: 1, steps },
          steps: [
            { index: 0, event: '$pageview', actors: 20, conversionFromStart: 1, dropoffFromPrevious: 0, medianSecondsFromPrevious: null },
            { index: 1, event: 'signup', actors: 10, conversionFromStart: 0.5, dropoffFromPrevious: 0.5, medianSecondsFromPrevious: 30 },
            { index: 2, event: 'purchase', actors: 4, conversionFromStart: 0.2, dropoffFromPrevious: 0.6, medianSecondsFromPrevious: 60 },
          ],
        });
      },
    );
    expect(calls.map((call) => call.localId)).toEqual([FUNNEL_LOCAL_ID]);
    const funnel = calls.find((call) => call.localId === FUNNEL_LOCAL_ID)!;
    expect(funnel.action).toEqual({ pluginId: 'happier.telemetry', localId: FUNNEL_LOCAL_ID });
    const operand = funnel.input;
    expect(operand).toStrictEqual({ ...ENVIRONMENT, since: expect.any(Number), until: expect.any(Number),
      ...(selection.surface ? { filters: [SURFACE_FILTER] } : {}),
    });
    expect(Number(operand.until) - Number(operand.since)).toBe(24 * HOUR);
    await expect(page.getByText(selection.surface ? `${SURFACE} · billing-api · Production` : 'billing-api · Production')).resolves.toBeDefined();
    await expect(page.getByRole('group', { name: 'Funnel conversion: 20%' })).resolves.toBeDefined();
    expect(document.querySelector('[data-testid="telemetry.metric.line"] svg')).toBeNull();
  });
});

describe('Metric widget: funnel starters', () => {
  it.each([0, 5])('distinguishes no starters from no conversions (%i starters)', async (actors) => {
    const steps = [{ event: 'start' }, { event: 'buy' }];
    const { page } = await mount(renderMetric, { environment: ENVIRONMENT, metric: 'funnelConversion', range: '24h' },
      (action, input) => action === FUNNEL_LOCAL_ID ? {
        definition: { revision: 1, steps },
        steps: [
          { index: 0, event: 'start', actors, conversionFromStart: actors ? 1 : 0, dropoffFromPrevious: 0, medianSecondsFromPrevious: null },
          { index: 1, event: 'buy', actors: 0, conversionFromStart: 0, dropoffFromPrevious: actors ? 1 : 0, medianSecondsFromPrevious: null },
        ],
      } : okAnswer({ p95Ms: 412 })(action, input));
    await expect(page.getByRole('group', { name: actors ? 'Funnel conversion: 0%' : 'Funnel conversion: —' })).resolves.toBeDefined();
  });
});

describe('Metric widget: route, comparison and Show', () => {
  const CHECKOUT = { method: 'POST', route: '/checkout' };
  const comparing =
    (compare: JsonValue): Answer =>
    (localId, input) =>
      localId === 'capture/regressions/compare'
        ? compare
        : okAnswer({ p95Ms: 412, value: 412 })(localId, input);

  it('reads the chosen route, compares it with the version before the deploy and says the earlier value', async () => {
    const comparison = Promise.withResolvers<JsonValue>();
    const { page, calls } = await mount(
      renderMetric,
      { environment: ENVIRONMENT, metric: 'p95', range: '24h', route: CHECKOUT },
      (localId, input) => localId === 'capture/regressions/compare'
        ? comparison.promise
        : okAnswer({ p95Ms: 412, value: 412 })(localId, input),
    );
    try {
      await vi.waitFor(async () => {
        expect(calls.filter(call => call.localId === 'capture/metrics/read')).toHaveLength(1);
        expect(calls.filter(call => call.localId === 'capture/regressions/compare')).toHaveLength(1);
        await expect(page.queryByRole('group', { name: 'p95 request time: 412 ms' })).resolves.toBeDefined();
      });
    } finally {
      await act(async () => comparison.resolve({
        status: 'comparable', change: 224, changePercent: 119, worsePercent: 119,
        before: { status: 'up', observedAt: 1, measurements: { measure: 'p95', value: 188 } },
      }));
    }
    await vi.waitFor(async () => {
      await expect(page.getByRole('group', {
        name: 'p95 request time: 412 ms, was 188 ms before the last deploy',
      })).resolves.toBeDefined();
    });
    expect(await page.queryAllByRole('group')).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ name: expect.stringMatching(/^p95 request time.*400 ms/s) }),
    ]));
    const routeMeasure = { kind: 'route', routes: [CHECKOUT], statistic: 'p95' };
    const reads = calls.filter((call) => call.localId === 'capture/metrics/read');
    expect(reads).toHaveLength(1);
    expect(reads[0]!.input).toMatchObject({ ...ENVIRONMENT, measure: routeMeasure });
    expect(reads[0]!.input).not.toHaveProperty('serviceName');
    expect(calls.find((call) => call.localId === 'capture/regressions/compare')!.input).toMatchObject({
      ...ENVIRONMENT, serviceName: 'billing-api/Production', measure: routeMeasure, windowMs: 24 * HOUR,
    });
    expect(calls.filter(call => call.localId === 'capture/endpoints/list')).toHaveLength(0);
  });

  it('keeps the number and reports why the deployment comparison is inconclusive', async () => {
    const { page } = await mount(renderMetric,
      { environment: ENVIRONMENT, metric: 'p95', route: CHECKOUT },
      comparing({ status: 'inconclusive', reasons: ['previous_deployment_required'] }));
    await vi.waitFor(async () => {
      await expect(page.getByRole('group', { name: 'p95 request time: 412 ms' })).resolves.toBeDefined();
      await expect(page.getByText('There is no previous distinct deployment to compare.')).resolves.toBeDefined();
    });
  });

  it('keeps the number and the collector refusal when the comparison fails', async () => {
    const { page } = await mount(renderMetric,
      { environment: ENVIRONMENT, metric: 'p95', route: CHECKOUT },
      comparing({ ok: false, code: 'collector_unavailable', message: 'The collector is offline.' }));
    await vi.waitFor(async () => {
      await expect(page.getByRole('group', { name: 'p95 request time: 412 ms' })).resolves.toBeDefined();
      await expect(page.getByText('The collector is offline.')).resolves.toBeDefined();
    });
  });

  it('reads the whole service, with no comparison, when no route is chosen or the metric has none', async () => {
    const { page, calls } = await mount(renderMetric,
      { environment: ENVIRONMENT, metric: 'requests', route: CHECKOUT }, comparing({ status: 'inconclusive', reasons: [] }));
    await vi.waitFor(() => {
      expect(calls.some((call) => call.localId === 'capture/metrics/read')).toBe(true);
    });
    expect(calls.find((call) => call.localId === 'capture/metrics/read')!.input.measure)
      .toEqual({ kind: 'http', statistic: 'requests' });
    expect(calls.some((call) => call.localId === 'capture/regressions/compare')).toBe(false);
    await expect(page.queryByText('POST /checkout')).resolves.toBeUndefined();
  });

  it('says heap use is missing instead of waiting for requests', async () => {
    const { page } = await mount(renderMetric, { environment: ENVIRONMENT, metric: 'heap' },
      (localId, input) => localId === 'capture/metrics/read' ? metricsAnswer(input, {}, null) : okAnswer({})(localId, input));
    await vi.waitFor(async () => {
      await expect(page.getByText('No heap use yet')).resolves.toBeDefined();
    });
    await expect(page.queryByText('Waiting for traffic')).resolves.toBeUndefined();
  });

  it('exposes the chart reading when Show is Chart', async () => {
    const { page, calls } = await mount(renderMetric,
      { environment: ENVIRONMENT, metric: 'p95', show: 'chart' }, comparing({ status: 'inconclusive', reasons: [] }));
    await vi.waitFor(() => {
      expect(calls.some((call) => call.localId === 'capture/metrics/read')).toBe(true);
    });
    await vi.waitFor(async () => {
      await expect(page.queryByText('Waiting for traffic')).resolves.toBeUndefined();
    });
    await vi.waitFor(async () => {
      expect(await page.queryAllByRole('group')).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: expect.stringMatching(/^p95 request time.*400 ms/s) }),
      ]));
    });
    await expect(page.queryByRole('group', { name: 'p95 request time: 412 ms' })).resolves.toBeUndefined();
  });
});

describe('Metric widget: Chart with a window figure only', () => {
  it.each(['sampled_spans', 'metric_points'] as const)('announces the figure once for %s without a drawable trend', async basis => {
    const { page } = await mount(renderMetric,
      { environment: ENVIRONMENT, metric: 'p95', show: 'chart' },
      (_localId, input) => {
        const since = input.since as number;
        const until = input.until as number;
        return {
          selectedServiceName: 'billing-api/Production',
          result: { status: 'up', observedAt: until, evidence: { kind: 'none' },
            measurements: { measure: 'p95', unit: 'ms', basis, value: 412, p95Ms: 412, requestCount: 1,
              window: { since, until }, completeness: 'complete', reasons: [],
              producers: [{ serviceName: 'billing-api/Production' }] },
          },
          routes: [],
          trend: [{ since, until: basis === 'sampled_spans' ? since + 412 : until, unit: 'ms', value: 412, count: 1 }],
        };
      },
    );
    await vi.waitFor(async () => {
      expect(await page.queryAllByRole('group')).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'p95 request time: 412 ms' }),
      ]));
    });
    expect((await page.queryAllByRole('group')).filter(group => group.name?.includes('412 ms'))).toHaveLength(1);
    expect(document.querySelector('[data-testid="telemetry.metric.line"] svg')).toBeNull();
  });
});

describe('Slowest routes widget', () => {
  it('requests one ranked collector window for the declared card sizes', async () => {
    const cursor = { serviceName: 'billing-api/Production', method: 'POST', route: '/cart' };
    const { page, calls } = await mount(renderSlowestRoutes, { environment: ENVIRONMENT }, (localId, input): JsonValue => {
      if (localId !== 'capture/endpoints/list') return okAnswer({})(localId, input);
      if (input.orderBy === 'meanDurationDesc') {
        return { ok: true, source: input.source as JsonValue, items: [ENDPOINT('/checkout', 100, 141_000, 0.05)] };
      }
      const page = input.page as { before?: unknown };
      return page.before === undefined
        ? { ok: true, source: input.source as JsonValue, items: [ENDPOINT('/cart', 200, 20_000, 0)], nextCursor: cursor }
        : { ok: true, source: input.source as JsonValue, items: [ENDPOINT('/checkout', 100, 141_000, 0.05)] };
    });
    await vi.waitFor(async () => {
      await expect(page.getByText('POST /checkout')).resolves.toBeDefined();
    });
    expect(calls.filter(call => call.localId === 'capture/endpoints/list').map(call => call.input))
      .toEqual([expect.objectContaining({ orderBy: 'meanDurationDesc', page: { limit: 8 } })]);
    expect(calls.some(call => call.localId === 'capture/metrics/read')).toBe(false);
  });

  it('resizes ranked routes locally and reads again for a different Environment', async () => {
    type Presentation = Readonly<{ size: 'tall' | 'wide'; environment: typeof ENVIRONMENT }>;
    let update: (next: Presentation) => void = () => { throw new Error('Expected the mounted widget'); };
    const surface = defineUiSurface(() => {
      const [presentation, setPresentation] = useState<Presentation>({ size: 'tall', environment: ENVIRONMENT });
      update = setPresentation;
      const footprint = getWidgetSizeFootprintV1('home', presentation.size)!;
      return <WidgetPresentationProvider value={{ size: presentation.size, footprint }}>
        <TelemetrySlowestRoutesWidget launchInput={{ environment: presentation.environment }} />
      </WidgetPresentationProvider>;
    });
    const staging = { ...ENVIRONMENT, environmentId: 'env-staging' };
    const { page, calls } = await mount(surface, {}, (localId, input) => {
      if (localId !== 'capture/endpoints/list') return okAnswer({})(localId, input);
      const source = input.source as typeof ENVIRONMENT;
      const routes = source.environmentId === staging.environmentId ? ['/staging'] : ['/checkout', '/account', '/settings'];
      return { ok: true, source: input.source as JsonValue, items: routes
        .slice(0, (input.page as { limit: number }).limit)
        .map((route, rank) => ENDPOINT(route, 100, 140_000 - rank * 10_000, 0)) };
    });
    const reads = () => calls.filter(call => call.localId === 'capture/endpoints/list');
    await vi.waitFor(() => page.getByText('POST /settings'));
    expect(reads()).toHaveLength(1);
    await act(async () => { update({ size: 'wide', environment: ENVIRONMENT }); });
    await expect(page.getByText('POST /account')).resolves.toBeDefined();
    await expect(page.queryByText('POST /settings')).resolves.toBeUndefined();
    expect.soft(reads()).toHaveLength(1);
    await act(async () => { update({ size: 'tall', environment: ENVIRONMENT }); });
    await expect(page.getByText('POST /settings')).resolves.toBeDefined();
    expect(reads()).toHaveLength(1);
    await act(async () => { update({ size: 'wide', environment: staging }); });
    await vi.waitFor(() => page.getByText('POST /staging'));
    expect(reads()).toHaveLength(2);
  });

  it('draws the slowest routes whose whole rows fit the room its card declares and counts the rest, from one ranked read', async () => {
    let resize: (bodyAllowance: number) => void = () => { throw new Error('Expected the mounted widget'); };
    const surface = defineUiSurface((context) => {
      const [bodyAllowance, setBodyAllowance] = useState(170);
      resize = setBodyAllowance;
      return <WidgetPresentationProvider value={{ size: 'medium', bodyAllowance, footprint: getWidgetSizeFootprintV1('home', 'medium')! }}>
        <TelemetrySlowestRoutesWidget launchInput={context.launchInput} />
      </WidgetPresentationProvider>;
    });
    const ranked = ['/checkout', '/account', '/settings', '/search', '/cart', '/orders', '/profile', '/health'];
    const { page, calls } = await mount(surface, { environment: ENVIRONMENT }, (localId, input) => {
      if (localId !== 'capture/endpoints/list') return okAnswer({})(localId, input);
      return { ok: true, source: input.source as JsonValue, items: ranked
        .slice(0, (input.page as { limit: number }).limit)
        .map((route, rank) => ENDPOINT(route, 100, 140_000 - rank * 10_000, rank === 0 ? 0.05 : 0)) };
    });
    const drawn = () => [...document.querySelectorAll('[data-testid^="telemetry.slowest-routes.rows-row-"]')]
      .map(row => ranked.find(route => row.textContent?.includes(`POST ${route}`)));
    const more = () => document.querySelector('[data-testid="telemetry.slowest-routes.more"]')?.textContent ?? null;
    await vi.waitFor(() => page.getByText('5% of its requests fail.'));
    // Under the summary and its sentence, the third described row would be cut at the card's foot.
    expect(drawn()).toEqual(['/checkout', '/account']);
    expect(more()).toBe('+6 more');
    // A larger card draws the routes the smaller one counted.
    await act(async () => { resize(410); });
    expect(drawn()).toEqual(ranked);
    expect(more()).toBeNull();
    // With room for no row, the summary still says the slowest route and the count is the others.
    await act(async () => { resize(90); });
    expect(drawn()).toEqual([]);
    expect(more()).toBe('+7 more');
    expect(document.querySelector('[data-testid="telemetry.slowest-routes.summary"]')?.textContent).toContain('POST /checkout');
    expect(calls.filter(call => call.localId === 'capture/endpoints/list')).toHaveLength(1);
  });

  it('leads with the slowest route: its mean time, where, and the share of its requests that fail (Home widgets r5)', async () => {
    const { page } = await mount(renderSlowestRoutes, { environment: ENVIRONMENT }, (localId, input) => {
      if (localId !== 'capture/endpoints/list') return okAnswer({})(localId, input);
      return { ok: true, source: input.source as JsonValue, items: [ENDPOINT('/checkout', 100, 141_000, 0.05)] };
    });
    await vi.waitFor(async () => { await expect(page.getByText('5% errors')).resolves.toBeDefined(); });
    const summary = document.querySelector<HTMLElement>('[data-testid="telemetry.slowest-routes.summary"]');
    expect(summary?.textContent).toContain(formatHappierDuration(1410, 'en-GB'));
    expect(summary?.textContent).toContain('POST /checkout');
    expect(summary?.textContent).toContain('5%');
  });

  it('says a route\'s error share with its word, so the figure beside the mean time is never a bare percentage', async () => {
    const { page } = await mount(renderSlowestRoutes, { environment: ENVIRONMENT }, (localId, input) => {
      if (localId !== 'capture/endpoints/list') return okAnswer({})(localId, input);
      return { ok: true, source: input.source as JsonValue, items: [ENDPOINT('/checkout', 100, 141_000, 0.05)] };
    });
    await vi.waitFor(async () => {
      await expect(page.getByText('5% errors')).resolves.toBeDefined();
    });
    // The mean time reads exactly as every other duration does (the one shared formatter, in the viewer's locale).
    expect(document.querySelector<HTMLElement>('[data-testid="telemetry.slowest-routes.rows"]')?.textContent)
      .toContain(formatHappierDuration(1410, 'en-GB'));
  });
});
