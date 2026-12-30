// Initialise the Agent catalog before the chart bodies reach it through the Usage chart host.
import '@/agents/backendCatalog/agentCatalogProjection';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getUsageQueryKey, normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsagePageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { UsageAnalyticsContributionSchema, type UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { WidgetFrameBodyCaptionContext, WidgetFrameBodyIdentityContext, type WidgetFrameBodyIdentity } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { t } from '@/text';
import { UsagePeriodSummaryBody, UsagePersonalRecords, UsageRhythmChart, UsageSkyOfDays } from '@happier-dev/plugin-ui/presentation';
import { UsageCrewBody, UsagePlanetBody, UsageRecordsStyleBody } from './UsageChartStyleBodies';
import { UsageRhythmWidget } from './UsageRhythmWidget';
import { UsageOrbitStyleBody } from './UsagePlanetFamilyBodies';
import { UsagePeriodSummaryWidget } from './UsagePeriodSummaryWidget';
import { usagePeriodPhrase, type UsageBodyProps } from './usageBodyKit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

afterEach(() => standardCleanup());

const day = 86_400_000;
const startMs = Date.UTC(2026, 10, 2);
const query = normalizeUsageQuery({ period: { startMs, endMs: startMs + 7 * day }, includeActivity: true, includeSessionEvidence: false });
const tokens = { input: 10, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 };
const cost = { reportedUsd: 1, estimatedUsd: 0, currency: 'USD' };
const calendarDays = [{ date: '2026-11-02', eventCount: 1 }, { date: '2026-11-03', eventCount: 1 }];
const accounting: UsageAnalyticsQueryResponse = { v: 1, totals: { eventCount: 2, tokens, cost },
  contributions: [0, 1].map(index => UsageAnalyticsContributionSchema.parse({ id: `turn-${index}`, observedAtMs: startMs + index * day + 1000, sessionId: 's1', turnId: `turn-${index}`,
    agentId: 'claude', modelId: null, machineId: null, projectKey: null, workspaceId: null, source: 'runtime',
    sourceContext: { path: 'runtime', execution: 'happier' }, eventCount: 1, tokens, cost })),
  activity: { calendarDays,
    weekdayHourBuckets: [{ weekday: 1, hour: 0, eventCount: 2 }] } };
const slice = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, status: 'available', value: accounting }],
  howYouWork: [{ query, asOfMs: startMs + 7 * day, detail: { status: 'available', facts: [{ kind: 'busy', workId: 'work',
    evidenceId: 'turn-0', agentId: 'claude', machineId: null, startMs: startMs + 1000, endMs: startMs + 3_601_000 }] } }],
}, bundledUsageModelPriceCatalog).results[0]!;
const props: UsageBodyProps = { id: 'usage_rhythm', serverId: 'home', testID: 'card', query, slice,
  model: { refresh: async () => {} } };

/** The card in its frame: the body lends its caption, and the frame draws it in the caption role. */
function Card(card: Readonly<{ body: React.ReactNode }>) {
  const [caption, setCaption] = React.useState<string | null>(null);
  return <WidgetFrameBodyCaptionContext.Provider value={setCaption}>
    <WidgetFrame testID="frame" placement="home" frameStyle="card" title="Usage" mark="check-square" source={caption ?? undefined}
      body={{ kind: 'content', children: card.body }} />
  </WidgetFrameBodyCaptionContext.Provider>;
}

const noView = resolveUsagePageAggregation({ queries: [query],
  sources: [{ source: 'accounting', status: 'pending' }],
}, bundledUsageModelPriceCatalog).results[0]!;
const pendingProps = { ...props, slice: noView };

it.each([
  ['Crew pending', <UsageCrewBody {...pendingProps} id="usage_breakdowns" />],
  ['Moons pending', <UsageOrbitStyleBody {...pendingProps} id="usage_orbit" presentation={{ style: 'moons' }} />],
  ['Period summary without a view', <UsagePeriodSummaryWidget {...pendingProps} id="usage_period_summary" />],
] as const)('%s omits the active-day basis from its frame caption', async (_name, pending) => {
  const screen = await renderScreen(<Card body={pending} />);
  expect(screen.getTextContent()).not.toContain(t('usage.board.charts.activeBasis_usage'));
  await screen.unmount();
});

it('names no basis in the Period summary frame when it shows Agent time instead of a day figure (acceptance 71 N6)', async () => {
  const screen = await renderScreen(<Card body={<UsagePeriodSummaryWidget {...props} id="usage_period_summary"
    query={{ ...query, includeSessionEvidence: true }} />} />);
  const caption = screen.findByType(WidgetFrame).props.source;
  expect(caption).not.toContain(t('usage.board.page.agentTime'));
  expect(caption).not.toContain(t('usage.board.charts.activeBasis_usage'));
  await screen.unmount();
});

it('shows the recorded usage streak on Sky when the busy-time plot only witnesses one of its days', async () => {
  const screen = await renderScreen(<Card body={<UsageRhythmWidget {...props} query={{ ...query, metric: 'busy' }} presentation={{ style: 'sky' }} />} />);
  const { model, labels } = screen.findByType(UsageSkyOfDays).props;
  expect(model.days.find((day: { date: string }) => day.date === '2026-11-03')?.state).not.toBe('active');
  expect(model.best).toEqual({ days: 2 });
  expect(labels.streakBest(2)).not.toContain(t('usage.board.charts.metric_busy'));
  await screen.unmount();
});

// An active day is a day with recorded usage (P03, 2026-12-24). Sky names the measure it plots instead.
describe('each day-figure card names what it counts as an active day', () => {
  it.each([
    ['Sky of days counts days with its measure', <UsageRhythmWidget {...props} query={{ ...query, metric: 'busy' }} presentation={{ style: 'sky' }} />, 'usage.board.charts.activeBasis_busy'],
    ['Rhythm counts days with recorded usage', <UsageRhythmWidget {...props} />, 'usage.board.charts.activeBasis_usage'],
    ['Your planet counts days with recorded usage', <UsagePlanetBody {...props} id="usage_planet" />, 'usage.board.charts.activeBasis_usage'],
    ['a calendar Style counts days with recorded usage', <UsageRhythmWidget {...props} presentation={{ style: 'ninetyPlanets' }} />, 'usage.board.charts.activeBasis_usage'],
    ['Moons counts days with recorded usage', <UsageOrbitStyleBody {...props} id="usage_orbit" presentation={{ style: 'moons' }} />, 'usage.board.charts.activeBasis_usage'],
    ['Period summary names the basis of its active-days stat', <UsagePeriodSummaryWidget {...props} id="usage_period_summary" />, 'usage.board.charts.activeBasis_usage'],
  ] as const)('%s', async (_name, body, basis) => {
    const screen = await renderScreen(<Card body={body} />);
    const source = screen.findByTestId('frame.source');
    expect(source).not.toBeNull();
    expect(screen.getTextContent()).toContain(t(basis));
    await screen.unmount();
  });
});

it('keeps how tokens were added up out of the Personal records caption when they were added up from parts (acceptance 71 R1)', async () => {
  const calendar = slice.howYouWork!.agentCalendar!;
  const partsSlice = { ...slice, howYouWork: { ...slice.howYouWork!, agentCalendar: { ...calendar,
    periodSummary: { ...calendar.periodSummary, totals: { ...calendar.periodSummary.totals, tokensFromParts: true as const } } } } };
  const screen = await renderScreen(<Card body={<UsageRecordsStyleBody {...props} slice={partsSlice} id="usage_recap" />} />);
  const caption = screen.findByType(WidgetFrame).props.source;
  expect(caption ?? '').not.toContain(t('usage.board.page.tokensFromParts'));
  await screen.unmount();
});

it('names the records card by what it holds, not the Recap view, and says its day basis beside the streak alone (acceptance 78 N3)', async () => {
  let identity: WidgetFrameBodyIdentity | null = null;
  const read = { ...slice, sources: slice.sources.map(source => source.source === 'how_you_work' ? { ...source, status: 'available' as const } : source) };
  const screen = await renderScreen(<WidgetFrameBodyIdentityContext.Provider value={value => { identity = value; }}>
    <Card body={<UsageRecordsStyleBody {...props} slice={read} id="usage_recap" />} />
  </WidgetFrameBodyIdentityContext.Provider>);
  expect(identity).toEqual({ title: t('usage.board.charts.inputPersonalRecords') });
  const caption = screen.findByType(WidgetFrame).props.source;
  // The caption is the period alone: over every row a day basis claimed that a record turn or merged work are days.
  expect(caption).toBe(usagePeriodPhrase(props.query));
  const { model } = screen.findByType(UsagePersonalRecords).props;
  expect(model.filter((record: { detail: string }) => record.detail.includes(t('usage.board.charts.activeBasis_usage'))).map((record: { id: string }) => record.id))
    .toEqual(['streak']);
  await screen.unmount();
});

it('uses one word for the days Rhythm counts: its streak and its calendar', async () => {
  const screen = await renderScreen(<Card body={<UsageRhythmWidget {...props} />} />);
  expect(screen.findByType(WidgetFrame).props.source).toBe([t('usage.board.charts.recordStreak'),
    t('usage.board.page.atLeast'), t('usage.board.charts.daysCount', { count: 2 })].join(' '));
  expect(screen.findByType(UsageRhythmChart).props.headings.calendar.props.children).toBe(t('usage.board.charts.activeBasis_usage'));
  await screen.unmount();
});

it('keeps the Agent time place while its read runs, and gives it up only when the read ends without one', async () => {
  const sessionQuery = normalizeUsageQuery({ ...query, includeSessionEvidence: true });
  const sliceFor = (pending: boolean, value: UsageAnalyticsQueryResponse = { ...accounting, messageStats: { sessionCount: 1, messageCount: 2 } }) => resolveUsagePageAggregation({ queries: [sessionQuery],
    accounting: [{ query: sessionQuery, status: 'available', value }],
    howYouWorkProgress: new Map([[getUsageQueryKey(sessionQuery), { pending }]]),
    ...(pending ? {} : { howYouWork: [{ query: sessionQuery, asOfMs: startMs + 7 * day, detail: { status: 'partial' as const, facts: [] } }] }),
  }, bundledUsageModelPriceCatalog).results[0]!;
  const body = (pending: boolean, value?: UsageAnalyticsQueryResponse) => <UsagePeriodSummaryWidget {...props} query={sessionQuery} slice={sliceFor(pending, value)} id="usage_period_summary" />;
  const screen = await renderScreen(body(true));
  const agent = () => screen.findByType(UsagePeriodSummaryBody).props.stats.find((stat: { id: string }) => stat.id === 'agent');
  expect(agent()).toMatchObject({ label: t('usage.board.page.agentTime'), pending: true });
  await screen.update(body(false));
  expect(agent()).toBeUndefined();
  // Usage that ran outside Happier has no turns to time, so no place opens for it to close again.
  await screen.update(body(true, { ...accounting, messageStats: { sessionCount: 0, messageCount: 0 } }));
  expect(agent()).toBeUndefined();
  await screen.unmount();
});

// VISUAL-344 D10: a one-day streak read "Dec 15 – Dec 15".
it.each([[1, 1], [2, 2]] as const)('names the day of a %i-day streak once per distinct date', async (days, dates) => {
  const value = { ...accounting, activity: { ...accounting.activity!, calendarDays: calendarDays.slice(0, days) },
    contributions: accounting.contributions!.slice(0, days) };
  // The records read their days with the witnessed work, as the card's own query asks.
  const recordsQuery = normalizeUsageQuery({ ...query, includeSessionEvidence: true });
  const streakSlice = resolveUsagePageAggregation({ queries: [recordsQuery], accounting: [{ query: recordsQuery, status: 'available', value }],
    howYouWork: [{ query: recordsQuery, asOfMs: startMs + 7 * day, detail: { status: 'available', facts: [{ kind: 'busy', workId: 'work',
      evidenceId: 'turn-0', agentId: 'claude', machineId: null, startMs: startMs + 1000, endMs: startMs + 3_601_000 }] } }],
  }, bundledUsageModelPriceCatalog).results[0]!;
  const screen = await renderScreen(<Card body={<UsageRecordsStyleBody {...props} query={recordsQuery} slice={streakSlice} id="usage_recap" />} />);
  const streak = (screen.findByType(UsagePersonalRecords).props.model as readonly { id: string; detail: string }[]).find(record => record.id === 'streak');
  expect(streak?.detail.split(' – ')).toHaveLength(dates);
  await screen.unmount();
});
