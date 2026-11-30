// Initialise the Agent catalog before the chart bodies reach it through the Usage chart host.
import '@/agents/backendCatalog/agentCatalogProjection';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsagePageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import type { UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { WidgetFrameBodyCaptionContext } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { t } from '@/text';
import { UsagePlanetBody, UsageRecordsStyleBody } from './UsageChartStyleBodies';
import { UsageRhythmWidget } from './UsageRhythmWidget';
import type { UsageBodyProps } from './usageBodyKit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

afterEach(() => standardCleanup());

const day = 86_400_000;
const startMs = Date.UTC(2026, 10, 2);
const query = normalizeUsageQuery({ period: { startMs, endMs: startMs + 7 * day }, includeActivity: true, includeSessionEvidence: false });
const tokens = { input: 10, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 };
const cost = { reportedUsd: 1, estimatedUsd: 0, currency: 'USD' };
const accounting: UsageAnalyticsQueryResponse = { v: 1, totals: { eventCount: 2, tokens, cost },
  contributions: [0, 1].map(index => ({ id: `turn-${index}`, observedAtMs: startMs + index * day + 1000, sessionId: 's1', turnId: `turn-${index}`,
    agentId: 'claude', modelId: null, machineId: null, projectKey: null, workspaceId: null, source: 'runtime',
    sourceContext: { path: 'runtime' as const }, eventCount: 1, tokens, cost })),
  activity: { calendarDays: [{ date: '2026-11-02', eventCount: 1 }, { date: '2026-11-03', eventCount: 1 }],
    weekdayHourBuckets: [{ weekday: 1, hour: 0, eventCount: 2 }] } };
const slice = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, status: 'available', value: accounting }],
  howYouWork: [{ query, asOfMs: startMs + 7 * day, detail: { status: 'available', facts: [{ kind: 'busy', workId: 'work',
    evidenceId: 'turn-0', agentId: 'claude', machineId: null, startMs: startMs + 1000, endMs: startMs + 3_601_000 }] } }],
}, bundledUsageModelPriceCatalog).results[0]!;
const props: UsageBodyProps = { id: 'usage_rhythm', serverId: 'home', testID: 'card', query, slice,
  model: { requestedQuery: { query, authority: { serverId: 'home', accountId: 'a' } }, shownQuery: { query, authority: { serverId: 'home', accountId: 'a' } },
    slice, pending: false, error: null, freshness: 'fresh', updatingPreviousPeriod: false, refreshing: false, refresh: async () => {} } };

/** The card in its frame: the body lends its caption, and the frame draws it in the caption role. */
function Card(card: Readonly<{ body: React.ReactNode }>) {
  const [caption, setCaption] = React.useState<string | null>(null);
  return <WidgetFrameBodyCaptionContext.Provider value={setCaption}>
    <WidgetFrame testID="frame" placement="home" frameStyle="card" title="Usage" mark="check-square" source={caption ?? undefined}
      body={{ kind: 'content', children: card.body }} />
  </WidgetFrameBodyCaptionContext.Provider>;
}

// Owner decision 2026-11-29 (W2): the cards count active days differently until one classifier serves them; each
// card's caption says what it counts, so different numbers read as deliberate.
describe('each day-figure card names what it counts as an active day', () => {
  it.each([
    ['Sky of days counts days with its measure', <UsageRhythmWidget {...props} query={{ ...query, metric: 'busy' }} presentation={{ style: 'sky' }} />, 'usage.board.charts.activeBasis_busy'],
    ['Personal records count days with their measure', <UsageRecordsStyleBody {...props} id="usage_recap" />, 'usage.board.charts.activeBasis_tokens'],
    ['Rhythm counts days with recorded usage', <UsageRhythmWidget {...props} />, 'usage.board.charts.activeBasis_usage'],
    ['Your planet counts days with recorded usage', <UsagePlanetBody {...props} id="usage_how_you_work" />, 'usage.board.charts.activeBasis_usage'],
    ['a calendar Style counts days with recorded usage', <UsageRhythmWidget {...props} presentation={{ style: 'ninetyPlanets' }} />, 'usage.board.charts.activeBasis_usage'],
  ] as const)('%s', async (_name, body, basis) => {
    const screen = await renderScreen(<Card body={body} />);
    const source = screen.findByTestId('frame.source');
    expect(source).not.toBeNull();
    expect(screen.getTextContent()).toContain(t(basis));
    await screen.unmount();
  });
});
