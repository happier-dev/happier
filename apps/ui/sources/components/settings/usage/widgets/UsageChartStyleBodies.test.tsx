import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import * as React from 'react';
import { Pressable, View } from 'react-native';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import { ChartInteractionProvider, UsageCrew } from '@happier-dev/plugin-ui/presentation';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsageHowYouWork } from '@happier-dev/protocol/usage/resolveUsageHowYouWork';
import {
  resolveUsagePageAggregation,
  type UsageQueryResultSlice,
} from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { renderScreen } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { renderMountedCurrentUiContext } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createNativePressEvent } from '@/dev/testkit/fixtures/nativeEventFixtures';
import { UsageChartPending, UsageConstellationBody, UsageCrewBody, UsageDaylightStyleBody, UsageDayStyleBody, UsagePlanetBody, UsageRecordsStyleBody, UsageRiverStyleBody, UsageScoreBody, UsageSkyStyleBody, UsageWeekTideStyleBody } from './UsageChartStyleBodies';
import { UsageAtmosphereBody } from './UsagePlanetFamilyBodies';
import { usageQaAccountingFixture } from '@/dev/testkit/fixtures/usageQaAccountingFixture';
import { createUsageBestWeekHarnessQuota } from '@/dev/usage/usageBestWeekHarnessQuota';
import { UsagePageDependencyNoticeContext } from './usageBodyKit';
import { WidgetFrameBodyCaptionContext, WidgetFrameBodyIdentityContext, type WidgetFrameBodyIdentity } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { UsageAnalyticsContributionSchema, type UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { usageChartClock, usageChartMetricName } from './usageChartHost';
import { UsageRecapWidget } from './UsageRecapWidget';
import { formatUsageCost } from '@/utils/format/usageNumbers';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { aggregateUsageContributionCosts } from '@happier-dev/protocol/usage/usageAggregation';
import { serializeUsageCostBasis } from '@happier-dev/protocol/usage/usageCostFacts';
import { usageCrewLabels } from './usageChartLabels';
import { formatUsageDurationExact } from './usageHowYouWorkPresentation';
import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { lightTheme } from '@/theme';
import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

it('names a chart\'s measure without how its tokens were added up (80B M2)', () => {
  expect(usageChartMetricName('tokens')).toBe(t('usage.board.charts.metric_tokens'));
});

function chartAccounting(currencies: readonly string[], metric: 'cost' | 'tokens') {
  const startMs = Date.UTC(2026, 8, 7);
  const week = 7 * 86_400_000;
  const endMs = startMs + 2 * week;
  const query = normalizeUsageQuery({ period: { startMs, endMs }, metric, timeZoneOffsetMinutes: 0,
    includeActivity: true, includeSessionEvidence: true });
  const contributions = currencies.map((currency, index) => UsageAnalyticsContributionSchema.parse({
    id: String(index), agentId: 'codex', source: 'runtime', sourceContext: { path: 'runtime', execution: 'happier' },
    machineId: 'machine', sessionId: String(index), turnId: null, modelId: null, projectKey: null, workspaceId: null,
    observedAtMs: startMs + index * week + 3_600_000, eventCount: 1,
    tokens: { input: 5, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 5 },
    cost: { reportedUsd: 5, estimatedUsd: null, currency, costSource: 'provider_reported' },
  }));
  const value: UsageAnalyticsQueryResponse = { v: 1, contributions,
    totals: { eventCount: contributions.length, tokens: { ...contributions[0]!.tokens, input: 10, total: 10 },
      cost: serializeUsageCostBasis(aggregateUsageContributionCosts(contributions, 'auto'), 'auto') },
    coverage: { status: 'complete', reasons: [], missingDimensions: [], ranked: [],
      range: { startMs, endMs, complete: true }, sources: [] } };
  return { query, endMs, value };
}

it.each([['EUR', 'EUR', 390], ['USD', 'USD', 720], ['EUR', 'USD', 720]] as const)(
  'shows comparable %s/%s cost in the calendar charts and records at %s px', async (first, second, width) => {
  const { query, endMs, value } = chartAccounting([first, second], 'cost');
  const slice = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, status: 'available', value }],
    howYouWork: [{ query, asOfMs: endMs, detail: { status: 'available', facts: [] } }],
  }, bundledUsageModelPriceCatalog).results[0]!;
  const props = { query, slice, serverId: 'home', model: { refresh: async () => {} }, id: 'usage_rhythm' as const };
  for (const [suffix, Body] of [['skyChart', UsageSkyStyleBody], ['tideChart', UsageWeekTideStyleBody],
    ['daylightChart', UsageDaylightStyleBody], ['riverChart', UsageRiverStyleBody]] as const) {
    const screen = await renderScreen(<WidgetPresentationProvider value={{ size: 'wide',
      footprint: { columns: 1, columnSpan: 1, rowSpan: 2, width: 'full', height: 'regular' },
      geometry: { width, height: 300 } }}>
      <ChartInteractionProvider renderDatum={(datum, visual, testID) =>
        <View testID={testID} accessibilityLabel={[datum.value, datum.subtitle].filter(Boolean).join(' · ')}>{visual}</View>}>
        <Body {...props} testID="cost" />
      </ChartInteractionProvider>
    </WidgetPresentationProvider>);
    const chart = `cost.${suffix}`;
    if (first === second) {
      const reading = formatUsageCost(suffix === 'daylightChart' || suffix === 'tideChart' ? 10 : 5, first);
      const column = screen.findHostByTestId(chart)!;
      await React.act(async () => column.props.onLayout({ nativeEvent: { layout: { width, height: 300 } } }));
      const plot = screen.findAllByTestId(`${chart}.plot`).find(node => typeof node.props.hitAt === 'function')!;
      // Locate a recorded mark in the rendered geometry instead of coupling to one layout.
      let point: { x: number; y: number } | undefined;
      for (let x = 1; x < plot.props.width && !point; x += 2) {
        for (let y = 1; y < plot.props.height; y += 2) {
          const datum = plot.props.hitAt(x, y)?.datum;
          if (datum?.value === reading || datum?.subtitle?.endsWith(reading)) {
            point = { x, y };
            break;
          }
        }
      }
      expect(point, suffix).toBeDefined();
      await React.act(async () => plot.findByType(Pressable).props.onPress!(
        createNativePressEvent({ locationX: point!.x, locationY: point!.y }),
      ));
      expect.soft(screen.findByTestId(chart)!.findAll(node =>
        typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.includes(reading)).length, suffix).toBeGreaterThan(0);
      await screen.pressByTestIdAsync(`${chart}-values-toggle`);
      expect.soft(screen.getTextContent(), suffix).toContain(reading);
    } else {
      expect.soft(screen.findByTestId(chart), suffix).toBeNull();
    }
    await screen.unmount();
  }
  for (const Body of [UsageRecordsStyleBody, UsageRecapWidget]) {
    const screen = await renderScreen(<Body {...props} id="usage_recap" testID="record" />);
    if (first === second) expect.soft(screen.getTextContent(), Body.name).toContain(formatUsageCost(5, first));
    else expect.soft(screen.getTextContent(), Body.name).not.toContain(formatUsageCost(5, first));
    await screen.unmount();
  }
});

it('shows the witnessed allowance week only in Personal records', async () => {
  const query = normalizeUsageQuery({ period: { startMs: Date.UTC(2026, 11, 1), endMs: Date.UTC(2026, 11, 23) },
    timeZoneOffsetMinutes: 0 });
  const slice = resolveUsagePageAggregation({ queries: [query], accounting: [] }, bundledUsageModelPriceCatalog).results[0]!;
  const quota = createUsageBestWeekHarnessQuota(Date.UTC(2026, 11, 15));
  const props = { id: 'usage_recap', query, serverId: 'home', testID: 'record', model: { refresh: async () => {} } } as const;
  const personal = await renderScreen(<UsageRecordsStyleBody {...props} slice={{ ...slice, quota }} />);
  expect.soft(personal.getTextContent()).toContain('94%');
  expect.soft(personal.getTextContent()).toContain('Weekly requests');
  expect.soft(personal.getTextContent()).toContain('Studio');
  await personal.unmount();
  const empty = await renderScreen(<UsageRecordsStyleBody {...props} slice={slice} />);
  expect.soft(empty.getTextContent()).not.toContain('Weekly requests');
  await empty.unmount();
  const recap = await renderScreen(<UsageRecapWidget {...props} slice={{ ...slice, quota }} />);
  expect(recap.getTextContent()).not.toContain('Weekly requests');
});

it('keeps gaps in the private Atmosphere ring and exact values', async () => {
  const width = 390;
  const startMs = Date.UTC(2026, 8, 2, 21); // Thursday locally, partway through the first week.
  const endMs = Date.UTC(2026, 8, 22, 21, 30);
  const query = normalizeUsageQuery({ period: { startMs, endMs }, timeZoneOffsetMinutes: 330,
    includeActivity: true, includeSessionEvidence: true });
  const hour = 3_600_000;
  const secondWeek = Date.UTC(2026, 8, 6, 18, 30);
  const fourthWeek = Date.UTC(2026, 8, 20, 18, 30);
  const slice = resolveUsagePageAggregation({ queries: [query], howYouWork: [{ query, asOfMs: endMs,
    detail: { status: 'partial', facts: [
      { kind: 'busy', workId: 'one', evidenceId: 'one', agentId: 'codex',
        machineId: null, startMs: secondWeek + hour, endMs: secondWeek + 3 * hour },
      { kind: 'busy', workId: 'two', evidenceId: 'two', agentId: 'claude',
        machineId: null, startMs: secondWeek + 2 * hour, endMs: secondWeek + 3 * hour },
      { kind: 'busy', workId: 'three', evidenceId: 'three', agentId: 'codex',
        machineId: null, startMs: fourthWeek + hour, endMs: fourthWeek + 2 * hour },
    ] },
  }] }, bundledUsageModelPriceCatalog).results[0]!;
  const chartId = 'atmosphere.atmosphereChart';
  const screen = await renderScreen(<UsageAtmosphereBody id="usage_atmosphere" query={query} slice={slice}
    serverId="home" testID="atmosphere" model={{ refresh: async () => {} }} />);
  try {
    await React.act(async () => screen.findHostByTestId(chartId)!.props.onLayout({ nativeEvent: { layout: { width } } }));
    await screen.pressByTestIdAsync(`${chartId}-values-toggle`);
    const unknown = t('usage.board.charts.notRecorded');
    const chart = screen.findByTestId(chartId)!;
    const rows = chart.findAll(node => node.props.role === 'row' && typeof node.props.accessibilityLabel === 'string');
    expect(rows.map(row => row.props.accessibilityLabel)).toEqual([
      expect.stringMatching(/\b(?:Sep 3|3 Sep)\b/),
      expect.stringMatching(/\b(?:Sep 7|7 Sep)\b/),
      expect.stringMatching(/\b(?:Sep 14|14 Sep)\b/),
      expect.stringMatching(/\b(?:Sep 21|21 Sep)\b/),
    ]);
    expect(rows.map(row => row.props.accessibilityLabel.split(`, ${t('usage.board.charts.peakColumn')}: `).at(-1))).toEqual([
      unknown,
      `${t('usage.board.charts.atOnceCount', { count: 2 })} · ${t('usage.board.charts.coveragePartialShort')}`,
      unknown,
      `${t('usage.board.charts.atOnceCount', { count: 1 })} · ${t('usage.board.charts.coveragePartialShort')}`,
    ]);
    const plot = screen.findAllByTestId(`${chartId}.plot`).find(node => typeof node.props.hitAt === 'function')!;
    const { height, hitAt } = plot.props;
    const diagonal = (Math.round(height * 0.24) + 4) * Math.SQRT1_2;
    expect(hitAt(width / 2 + diagonal, height / 2 - diagonal)?.datum.value).toBe(unknown);
    expect(hitAt(width / 2 - diagonal, height / 2 + diagonal)?.datum.value).toBe(unknown);
  } finally { await screen.unmount(); }
});

it('lets Constellation retry an activity failure with accounting nodes before showing a successful empty summary', async () => {
  const { query, endMs, value } = chartAccounting(['USD', 'USD'], 'tokens');
  const slice = (failed: boolean) => resolveUsagePageAggregation({ queries: [query],
    accounting: [{ query, status: 'available', value }], howYouWork: [{ query, asOfMs: endMs,
      ...(failed ? { errorCode: 'usage_query_failed' } : { detail: { status: 'available', collaboration: [] } }),
    }] }, bundledUsageModelPriceCatalog).results[0]!;
  const home = await serveActionHomes({ homes: [{ key: 'activity', serverUrl: 'https://usage-activity.test', accountId: 'activity-account' }],
    route: request => request.path === '/v1/kv/bulk' ? Response.json({ values: [] }) : undefined });
  onTestFinished(async () => { retireActiveServerAccountScopeLifetime(); await home.dispose(); });
  const server = home.homes.activity!;
  publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
  function Card() {
    const [failed, setFailed] = React.useState(true);
    return <UsageConstellationBody id="usage_constellation" query={query} slice={slice(failed)} serverId={server.id}
      testID="constellation" model={{ refresh: async () => setFailed(false) }} />;
  }
  const screen = await renderMountedCurrentUiContext(<Card />);
  expect(screen.findByTestId('constellation.empty')).toBeNull();
  const error = screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'constellation.unavailable');
  expect(error?.props.action?.label).toBe(t('common.retry'));
  await React.act(async () => error!.props.action!.onPress());
  await vi.waitFor(() => expect(screen.findByTestId('constellation.unavailable')).toBeNull());
  expect(screen.getTextContent()).toContain(t('usage.board.charts.nodesOnly'));
});

it.each([720, 390])('distinguishes known idle and unrecorded hours in Score exact values at %s px', async width => {
  const midnight = Date.UTC(2026, 8, 7);
  const hour = 3_600_000;
  const query = normalizeUsageQuery({ period: { startMs: midnight + hour / 2, endMs: midnight + 3 * hour },
    timeZoneOffsetMinutes: 0, includeActivity: true, includeSessionEvidence: true });
  const slice = resolveUsagePageAggregation({ queries: [query], howYouWork: [{ query, asOfMs: midnight + 3 * hour,
    detail: { status: 'available', facts: [{ kind: 'busy', workId: 'work', evidenceId: 'turn', agentId: 'codex',
      machineId: null, startMs: midnight + 2 * hour, endMs: midnight + 2.5 * hour }] },
  }] }, bundledUsageModelPriceCatalog).results[0]!;
  const chartId = 'score.scoreChart';
  const idle = `${usageChartClock(1)} ${formatUsageDurationExact(0)}`;
  const screen = await renderScreen(<WidgetPresentationProvider value={{ size: 'wide',
    footprint: { columns: 1, columnSpan: 1, rowSpan: 2, width: 'full', height: 'regular' }, geometry: { width, height: 300 } }}>
    <ChartInteractionProvider renderDatum={(datum, visual, testID) =>
      <View testID={testID} accessibilityLabel={`${datum.label}: ${datum.value}`}>{visual}</View>}>
      <UsageScoreBody id="usage_score" query={query} slice={slice} serverId="home" testID="score" model={{ refresh: async () => {} }} />
    </ChartInteractionProvider>
  </WidgetPresentationProvider>);

  try {
    await screen.pressByTestIdAsync(`${chartId}-values-toggle`);
    const row = screen.findByTestId(`${chartId}-values-row-0`);
    expect.soft(row?.props.accessibilityLabel).toContain(idle);
    expect.soft(row?.props.accessibilityLabel).toContain(`${usageChartClock(0)} ${t('usage.board.charts.notRecorded')}`);
    expect.soft(row?.props.accessibilityLabel).toContain(`${usageChartClock(2)} ${formatUsageDurationExact(hour / 2)}`);

    if (width === 390) {
      const plot = screen.findByTestId(`${chartId}.plot`)!;
      // Every hour keeps its dot (lab u3ens-P): the first is the unrecorded one, the second the idle one.
      const idleTick = screen.findByTestId(chartId)!.findAll(node => String(node.type) === 'Circle')[1]!;
      const { cx, cy } = idleTick.props;
      const onPress = plot.findByType(Pressable).props.onPress;
      if (!onPress) throw new Error('Score plot has no press handler');
      await React.act(async () => onPress(createNativePressEvent({
        locationX: cx,
        locationY: cy,
      })));
      expect(screen.findByTestId(`${chartId}.hour.0.0.1`)?.props.accessibilityLabel).toMatch(new RegExp(`: ${idle}$`));
    }
  } finally {
    await screen.unmount();
  }
});

it.each(['en', 'fr'] as const)('keeps an unreported Crew share quiet in the real %s host while preserving zero', async language => {
  const previousLanguage = getPreferredLanguage();
  await preloadTranslations(language);
  setPreferredLanguageFromSettings(language);
  try {
    const label = t('usage.board.charts.crewA11y');
    const screen = await renderScreen(<ChartInteractionProvider renderDatum={(datum, visual, testID) =>
      <View testID={testID} accessibilityLabel={`${datum.label}: ${datum.value}`} accessibilityHint={datum.subtitle}>{visual}</View>}>
      <UsageCrew theme={projectPluginUiTheme(lightTheme)} paint={{ accent: lightTheme.colors.text.primary, paper: lightTheme.colors.surface.base, dark: false }}
        label={label} width={390} testID="crew" agents={[{ id: 'codex', name: 'Codex', color: lightTheme.colors.text.primary }, { id: 'claude', name: 'Claude Code', color: lightTheme.colors.text.primary }]}
        model={[{ agentId: 'codex', share: null, activeDays: 3 }, { agentId: 'claude', share: 0, activeDays: 0 }]}
        labels={usageCrewLabels(null)} />
    </ChartInteractionProvider>);
    expect(screen.findByTestId('crew.agent.codex')).toBeNull();
    expect(screen.getTextContent()).toContain('Codex');
    expect(screen.getTextContent()).toContain(usageCrewLabels(null).days(3));
    expect(screen.findByTestId('crew.agent.claude')?.props.accessibilityLabel).toBe(`${label} · Claude Code: 0%`);
    await screen.unmount();
  } finally { setPreferredLanguageFromSettings(previousLanguage); }
});

it('uses the same Crew day basis for each member and the period, with coverage in the caption or rows', async () => {
  const startMs = Date.UTC(2026, 8, 7);
  const endMs = startMs + 86_400_000;
  const query = normalizeUsageQuery({ period: { startMs, endMs }, includeActivity: true, includeSessionEvidence: false });
  const tokens = { input: 25, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 25 };
  const cost = { reportedUsd: null, estimatedUsd: null, currency: 'USD' };
  const contributions = ['codex', 'claude'].map(agentId => UsageAnalyticsContributionSchema.parse({
    id: agentId, agentId, source: 'runtime', sourceContext: { path: 'runtime', execution: 'happier' },
    machineId: agentId, sessionId: agentId, turnId: null, modelId: null, projectKey: null, workspaceId: null,
    observedAtMs: startMs + 1, eventCount: 1, tokens, cost,
  }));
  function Placement({ mixed }: { mixed: boolean }) {
    const [caption, setCaption] = React.useState<string | null>(null);
    const value: UsageAnalyticsQueryResponse = {
      v: 1, contributions, totals: { eventCount: 2, tokens: { ...tokens, input: 50, total: 50 }, cost },
      coverage: { status: 'partial', reasons: ['incomplete_history'], missingDimensions: [], ranked: [],
        range: { startMs, endMs, complete: true },
        sources: contributions.map(row => ({
          source: 'runtime', machineId: row.id, path: 'runtime', status: 'available',
          eventCount: 1, historyComplete: mixed && row.agentId === 'claude',
        })),
      },
    };
    const slice = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, status: 'partial', value }] },
      bundledUsageModelPriceCatalog).results[0]!;
    return <WidgetFrameBodyCaptionContext.Provider value={setCaption}>
      <WidgetFrame testID="frame" placement="home" frameStyle="card" title="Crew" mark="check-square" source={caption ?? undefined}
        body={{ kind: 'content', children: <UsageCrewBody query={query} model={{ refresh: async () => {} }} slice={slice} serverId="home" id="usage_breakdowns" testID="crew-body" /> }} />
    </WidgetFrameBodyCaptionContext.Provider>;
  }
  const partial = t('usage.board.charts.coveragePartialShort');
  // The frame titles the card; the caption keeps the metric and the day basis, never the Style's name (clarity 1203 #8).
  const caption = `${usageChartMetricName('tokens')} · ${t('usage.board.charts.activeBasis_usage')}`;
  const rowCaveat = t('usage.board.charts.coveragePartial');
  const screen = await renderScreen(<Placement mixed={false} />);
  expect(screen.findByTestId('crew-body.crewChart')).not.toBeNull();
  expect(screen.getTextContent()).toContain(t('usage.board.charts.daysOf', { count: 1, total: 1 }));
  expect(screen.getTextContent()).toContain(`${caption} · ${partial}`);
  expect(screen.getTextContent()).not.toContain(rowCaveat);
  await screen.update(<Placement mixed />);
  expect(screen.getTextContent()).toContain(caption);
  expect(screen.getTextContent()).not.toContain(`${caption} · ${partial}`);
  // Rows that differ keep their short word on one line; the long reason is the share's press detail (82E N4).
  expect(screen.getTextContent()).not.toContain(rowCaveat);
  expect(screen.getTextContent()).toContain(partial);
  expect(screen.getTextContent()).toContain(t('usage.board.charts.coverageMeasuredShort'));
});

describe('Usage chart bodies while activity is still being read', () => {
  it.each([
    ['pending', 'loading'], ['available', 'needsData'], ['partial', 'needsData'], ['error', 'unavailable'],
  ] as const)('uses the requested accounting read for an accounting-only chart (%s)', async (status, state) => {
    const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 604_800_000 },
      includeActivity: true, includeSessionEvidence: false });
    const value = { v: 1 as const, totals: { eventCount: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } } };
    const slice = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, status,
      ...(status === 'error' ? { errorCode: 'usage_query_failed' } : {}),
      ...(status === 'available' || status === 'partial' ? { value } : {}),
    }] }, bundledUsageModelPriceCatalog).results[0]!;
    const screen = await renderScreen(<UsageChartPending slice={slice} testID="chart" title="Needs another week"
      reason="later" onRetry={() => {}} />);
    expect(screen.findByTestId(`chart.${state}`)).not.toBeNull();
    for (const other of ['loading', 'needsData', 'unavailable'])
      if (other !== state) expect(screen.findByTestId(`chart.${other}`)).toBeNull();
  });

  it('reads while activity is outstanding even when accounting already answered partially', async () => {
    const query = normalizeUsageQuery({
      period: { relative: '7days' },
      granularity: 'day',
    });
    const base = resolveUsagePageAggregation({ queries: [query] }, bundledUsageModelPriceCatalog).results[0]!;
    const slice: UsageQueryResultSlice = {
      ...base,
      sources: [
        { source: 'accounting', status: 'partial', asOfMs: 1 },
        { source: 'how_you_work', status: 'pending' },
      ],
    };
    const screen = await renderScreen(
      <UsageChartPending
        slice={slice}
        testID="sky"
        title="Busy time isn't recorded"
        reason="later"
        onRetry={() => {}}
      />,
    );
    expect(screen.findByTestId('sky.loading')).not.toBeNull();
    expect(screen.findByTestId('sky.needsData')).toBeNull();
  });

  // VISUAL-344 WCS D5/D6: Activity is read for the Sessions accounting names. Once accounting failed, nothing that still
  // says "pending" can answer before Retry, and an empty chart is unread, never short of work.
  it.each(['pending', 'not_loaded', 'available'] as const)('says a chart was not read when its accounting read failed while activity is %s', async status => {
    const query = normalizeUsageQuery({ period: { relative: '7days' }, granularity: 'day', includeSessionEvidence: true });
    const base = resolveUsagePageAggregation({ queries: [query] }, bundledUsageModelPriceCatalog).results[0]!;
    const slice: UsageQueryResultSlice = { ...base, accounting: undefined, sources: [
      { source: 'accounting', status: 'error', errorCode: 'usage_query_failed' }, { source: 'how_you_work', status }] };
    const render = (value: UsageQueryResultSlice) => <UsageChartPending slice={value} testID="chart" title="Not enough recorded work"
      reason="later" onRetry={() => {}} />;
    const screen = await renderScreen(render(slice));
    expect(screen.findByTestId('chart.loading')).toBeNull();
    expect(screen.findByTestId('chart.needsData')).toBeNull();
    expect(screen.getTextContent()).toContain(t('usage.board.page.readFailedTitle'));
    // Retry starts accounting again: the chart waits again.
    await screen.update(render({ ...slice, sources: [{ source: 'accounting', status: 'pending' }, { source: 'how_you_work', status: 'pending' }] }));
    expect(screen.findByTestId('chart.loading')).not.toBeNull();
    // A refused multi-Session total still lets Activity answer for each Session, so that wait is real.
    await screen.update(render({ ...slice, sources: [{ source: 'accounting', status: 'error', errorCode: 'denied' }, { source: 'how_you_work', status: 'pending' }] }));
    expect(screen.findByTestId('chart.loading')).not.toBeNull();
  });

  it('says the planet facts accounting supplies were not read, beside the activity fact that was', async () => {
    const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 604_800_000 }, timeZoneOffsetMinutes: 0, includeActivity: true, includeSessionEvidence: true });
    const slice = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, status: 'error', errorCode: 'usage_query_failed' }],
      howYouWork: [{ query, asOfMs: 604_800_000, detail: { status: 'available', facts: [{ kind: 'busy', workId: 'work', evidenceId: 'turn',
        agentId: 'codex', machineId: null, startMs: 3_600_000, endMs: 7_200_000 }] } }] }, bundledUsageModelPriceCatalog).results[0]!;
    const screen = await renderScreen(<UsagePlanetBody id="usage_planet" query={query} slice={slice} serverId="home" testID="planet" model={{ refresh: async () => {} }} />);
    expect(screen.getTextContent()).toContain(t('usage.board.charts.upToAtOnce', { count: 1 }));
    expect(screen.getTextContent()).toContain(t('usage.board.page.notReadTitle'));
    expect(screen.getTextContent()).not.toContain(t('usage.board.charts.notRecorded'));
  });

  it('says the measure is not recorded once activity has answered', async () => {
    const query = normalizeUsageQuery({
      period: { relative: '7days' },
      granularity: 'day',
    });
    const base = resolveUsagePageAggregation({ queries: [query] }, bundledUsageModelPriceCatalog).results[0]!;
    const slice: UsageQueryResultSlice = {
      ...base,
      sources: [
        { source: 'accounting', status: 'partial', asOfMs: 1 },
        { source: 'how_you_work', status: 'available', asOfMs: 1 },
      ],
    };
    const screen = await renderScreen(
      <UsageChartPending
        slice={slice}
        testID="sky"
        title="Busy time isn't recorded"
        reason="later"
        onRetry={() => {}}
      />,
    );
    expect(screen.findByTestId('sky.needsData')).not.toBeNull();
    // A failed activity read is unknown, never "not recorded".
    await screen.update(<UsageChartPending slice={{ ...slice, sources: [{ source: 'accounting', status: 'partial', asOfMs: 1 },
      { source: 'how_you_work', status: 'error', errorCode: 'usage_query_failed' }] }} testID="sky" title="Busy time isn't recorded" reason="later" onRetry={() => {}} />);
    expect(screen.findByTestId('sky.needsData')).toBeNull();
    expect(screen.findByTestId('sky.unavailable')).not.toBeNull();
    expect(screen.findByTestId('sky.loading')).toBeNull();
  });
});

it.each([
  ['sky', UsageSkyStyleBody], ['weekTide', UsageWeekTideStyleBody], ['daylight', UsageDaylightStyleBody],
] as const)('says in the %s card itself that busy time is not recorded, on the Usage page too', async (id, Body) => {
  const day = 86_400_000;
  const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 7 * day }, metric: 'busy', timeZoneOffsetMinutes: 0, includeActivity: true, includeSessionEvidence: true });
  // Usage read from outside Happier: accounting answered, and no Session has any busy time to read.
  const slice = resolveUsagePageAggregation({ queries: [query],
    accounting: [{ query, status: 'available', value: usageQaAccountingFixture() }],
    howYouWork: [{ query, asOfMs: 7 * day, detail: { status: 'partial', facts: [] } }] }, bundledUsageModelPriceCatalog).results[0]!;
  const screen = await renderScreen(<UsagePageDependencyNoticeContext.Provider value={() => () => {}}>
    <Body id="usage_rhythm" query={query} slice={slice} serverId="home" testID={id} model={{ refresh: async () => {} }} />
  </UsagePageDependencyNoticeContext.Provider>);
  expect(screen.getTextContent()).toContain(t('usage.board.charts.metricNotRecordedTitle', { metric: usageChartMetricName('busy') }));
  expect(screen.getTextContent()).toContain(t('usage.board.charts.busyFromHappierSessionsHint'));
});

describe('Rhythm card name while its first read is in flight', () => {
  // Review 77B V17: the card arrived as "Rhythm" and turned into "Sky of days" when the facts landed.
  it('lends the Style name before the facts arrive', async () => {
    const { UsageWidgetBody } = await import('./UsageWidgetBody');
    const query = normalizeUsageQuery({ period: { relative: '30days' } });
    const lent: (WidgetFrameBodyIdentity | null)[] = [];
    const facts = { authority: { serverId: 'home', accountId: 'usage-account' }, query, slice: null, pending: true, error: null,
      refresh: async () => {} };
    await renderScreen(<WidgetFrameBodyIdentityContext.Provider value={(identity) => { lent.push(identity); }}>
      <UsageWidgetBody id="usage_rhythm" input={{ style: 'sky' }} serverId="home" testID="sky" facts={facts} />
    </WidgetFrameBodyIdentityContext.Provider>);
    expect(lent.at(-1)?.title).toBe(t('usage.board.charts.inputSky'));
  });
});

describe('A day in agents card name', () => {
  const HOUR = 3_600_000, DAY = 24 * HOUR, START = Date.UTC(2026, 10, 27);
  const busy = (workId: string, startMs: number) => ({ workId, evidenceId: workId, agentId: 'claude', machineId: null,
    kind: 'busy' as const, startMs, endMs: startMs + HOUR });
  async function drawDay(facts: ReturnType<typeof busy>[]) {
    const period = { startMs: START, endMs: START + 3 * DAY };
    const query = normalizeUsageQuery({ period, timeZoneOffsetMinutes: 0, includeActivity: true });
    const howYouWork = resolveUsageHowYouWork({ period, timeZoneOffsetMinutes: 0, nowMs: START + 2 * DAY + 20 * HOUR, includeAgentCalendar: true,
      detail: { status: 'available', facts, closedTurns: [], permissions: [], acceptedInputs: [], activityAtMs: [], collaboration: [] } });
    const slice = { ...resolveUsagePageAggregation({ queries: [query] }, bundledUsageModelPriceCatalog).results[0]!, howYouWork };
    const names: (WidgetFrameBodyIdentity | null)[] = [], captions: (string | null)[] = [];
    await renderScreen(<WidgetFrameBodyIdentityContext.Provider value={identity => { names.push(identity); }}>
      <WidgetFrameBodyCaptionContext.Provider value={caption => { captions.push(caption as string | null); }}>
        <UsageDayStyleBody id="usage_parallel" query={query} slice={slice} serverId="home" testID="day" model={{ refresh: async () => {} }} style="lanes" />
      </WidgetFrameBodyCaptionContext.Provider>
    </WidgetFrameBodyIdentityContext.Provider>);
    return { name: names.at(-1) ?? null, caption: captions.at(-1) };
  }
  const today = START + 2 * DAY + 10 * HOUR;

  it('is not called Today while it shows an older day', async () => {
    const shown = await drawDay([busy('a', START + 10 * HOUR), busy('b', START + 10 * HOUR), busy('c', today)]);
    expect(shown.name?.title).toBe(t('usage.board.charts.dayTitle'));
    expect(shown.caption).toContain('27');
    expect(shown.caption).not.toContain(t('usage.board.charts.dayTitle'));
  });

  it('keeps its own name on the day itself', async () => {
    const shown = await drawDay([busy('a', START + 10 * HOUR), busy('b', today), busy('c', today)]);
    expect(shown.name).toBeNull();
    expect(shown.caption).toContain(t('usage.board.charts.dayTitle'));
  });
});
