import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
/** @vitest-environment jsdom */
import * as React from 'react';
import { URL as NodeURL } from 'node:url';
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import * as Clipboard from 'expo-clipboard';
import { act } from 'react-test-renderer';
import { normalizeUsageQuery, getUsageQueryKey, usageQueryToAnalyticsRequest } from '@happier-dev/protocol/inputs/usageQuery';
import { buildUsageFileResult, type UsageExportInput } from '@happier-dev/protocol/usage/usageExport';
import { USAGE_EXPORT_ACTION_ID_V1, USAGE_PRIVATE_RECAP_ACTION_IDS } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { executeUsageAction } from '@happier-dev/protocol/actions/executor/usageActions';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { resolveUsagePageAggregation, type UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import type { UsageWorkEvidence } from '@happier-dev/protocol/usage/usageOutcomeAllocation';
import type { UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { installBrowserClipboardBoundary, renderScreen, standardCleanup } from '@/dev/testkit';
import { renderMountedCurrentUiContext } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { useOptionalCurrentUiContextReader, type CurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { executeCurrentUiContextAction } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { UsageRecapWidget } from './UsageRecapWidget';
import { formatUsageDuration } from './usageHowYouWorkPresentation';
import { FactStrip } from '@/components/ui/lists/FactStrip';
import { formatUsageCost } from '@/utils/format/usageNumbers';
import { WidgetFrameBodyCaptionContext } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { Modal } from '@/modal';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { UsageBodyProps } from './usageBodyKit';
import type { UsageWidgetBodyModel } from '../useUsageWidgetResource';
import { ChartDatum, formatHappierDataExactValue, StackedSeriesChart } from '@happier-dev/plugin-ui/presentation';
import { repriceUsageAnalyticsResponse } from '@happier-dev/protocol/usage/usageCost';
import { getPreferredLanguage, t } from '@/text';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { storage } from '@/sync/domains/state/storageStore';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
const accounting = { v: 1, totals: { eventCount: 1,
  tokens: { input: 10, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 },
  cost: { reportedUsd: 3, estimatedUsd: 0, currency: 'USD' } }, breakdowns: { agent: [{ key: 'claude', eventCount: 1,
  tokens: { input: 10, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 },
  cost: { reportedUsd: 3, estimatedUsd: 0, currency: 'USD' } }] } } satisfies UsageAnalyticsQueryResponse;
const shownQuery = normalizeUsageQuery({ period: { startMs: 100, endMs: 900 }, agents: ['claude'],
  machines: ['pinned-machine'], projects: ['opaque-project'], sources: ['native'], session: ['s1'],
  workspaceIds: ['workspace'], modelIds: ['model'], backendModes: ['remote'], timeZoneOffsetMinutes: 120,
  metric: 'cost', costBasis: 'reported', breakdown: ['agent'] });
let home: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
let commandReader: CurrentUiContextReader | null = null;
let restoreFrames: (() => void) | undefined;
let portal: ReturnType<typeof installReactDomPortalBoundaryForTests> | undefined;
beforeEach(() => {
  installBrowserClipboardBoundary(async text => { await Clipboard.setStringAsync(text); });
  // Real DOM nodes serve the menu and download; Test Renderer substitutes only browser painting.
  restoreFrames = withPopoverWebGlobals({ window: globalThis.window as unknown as Record<string, unknown> });
  portal = installReactDomPortalBoundaryForTests();
  vi.stubGlobal('URL', NodeURL);
  vi.stubGlobal('Blob', NodeBlob);
});
afterEach(async () => { standardCleanup(); retireActiveServerAccountScopeLifetime(); await home?.dispose(); home = undefined;
  portal?.restore(); restoreFrames?.(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function mount(denied = false, queryResponse?: () => Response | Promise<Response>, hasAccounting = true, requestedQuery = shownQuery,
  accountingStatus: 'available' | 'pending' | 'error' = 'available', shownAccounting: UsageAnalyticsQueryResponse = accounting, storySlice?: UsageQueryResultSlice,
  lendCaption?: (caption: string | null) => void) {
  // Load the real lazy Action entry before a short assertion wait; no internal owner is mocked.
  await import('@/sync/ops/actions/defaultActionExecutor');
  home = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://table-export.test', accountId: 'a' }],
    route: request => request.path === '/v2/usage/query'
      ? queryResponse?.() ?? (denied ? new Response('denied', { status: 403 }) : Response.json(accounting)) : undefined });
  const server = home.homes.a!;
  const authority = { serverId: server.id, accountId: 'a' };
  publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
  const slice = storySlice ?? { key: getUsageQueryKey(shownQuery), requestedQuery: shownQuery, shownQuery, ...(hasAccounting ? { accounting: shownAccounting } : {}),
    pending: accountingStatus === 'pending', sources: [{ source: 'accounting', status: accountingStatus }] };
  const model: UsageWidgetBodyModel = { requestedQuery: { query: { ...shownQuery, period: { startMs: 1000, endMs: 1900 } }, authority },
      shownQuery: { query: shownQuery, authority }, slice,
      pending: true, error: null, freshness: 'stale', updatingPreviousPeriod: true, refreshing: false, refresh: async () => {} };
  const props: UsageBodyProps = { id: 'usage_recap', serverId: server.id, testID: 'recap', query: requestedQuery, slice, model };
  function Body() { commandReader = useOptionalCurrentUiContextReader();
    return <WidgetFrameBodyCaptionContext.Provider value={lendCaption ?? null}><UsageRecapWidget {...props} /></WidgetFrameBodyCaptionContext.Provider>; }
  return await renderMountedCurrentUiContext(<Body />, { withModalProvider: storySlice !== undefined });
}

// Owner decision 2026-11-29 (W2) counts the Recap's days with recorded usage; 82B Recap #3: the caption says the card is
// private and the period, never the day basis beside a streak it may withhold.
it('keeps its caption to the period and privacy, without the day basis', async () => {
  let caption: string | null = null;
  await mount(false, undefined, true, shownQuery, 'available', accounting, undefined, next => { caption = next; });
  expect(caption).toContain(t('usage.board.recap.captionPeriod'));
  expect(caption).not.toContain(t('usage.board.charts.activeBasis_usage'));
});

// Acceptance 78 N4 (lab urecap-M): the period by Agent is the report's second part, drawn inside it before its highlights.
it('draws the period by Agent inside the report, after its fact row', async () => {
  const screen = await mount();
  expect(screen.findByTestId('recap.facts')).toBeTruthy();
  expect(screen.findByTestId('recap.period')).toBeTruthy();
  expect(screen.getTextContent().toLowerCase()).toContain(t('usage.board.page.byAgent').toLowerCase());
});

// Lab urecap-M: the period's legend says each Agent's share, the same one the headline leads with.
it('says each Agent\u2019s share of the period in the flow legend, for tokens only', async () => {
  const DAY = 86_400_000;
  const start = Date.UTC(2026, 8, 1);
  const row = (key: string, total: number) => ({ key, eventCount: 1,
    tokens: { input: total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total }, cost: { reportedUsd: 1, estimatedUsd: 0, currency: 'USD' } });
  const value: UsageAnalyticsQueryResponse = { ...accounting, totals: row('total', 500),
    breakdowns: { agent: [row('claude', 375), row('codex', 125)] },
    engineTimeline: Array.from({ length: 5 }, (_, index) => ({ bucketStartMs: start + index * DAY, bucketEndMs: start + (index + 1) * DAY,
      leaders: [row('claude', 75), row('codex', 25)] })) };
  const details = async (metric: 'tokens' | 'cost') => {
    const query = normalizeUsageQuery({ period: { startMs: start, endMs: start + 5 * DAY }, granularity: 'day', timeZoneOffsetMinutes: 0,
      metric, costBasis: 'reported', breakdown: ['agent'] });
    const slice = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }] },
      bundledUsageModelPriceCatalog).results[0]!;
    const screen = await mount(false, undefined, true, query, 'available', value, slice);
    const chart = screen.findAllByType(StackedSeriesChart).find(node => node.props.testID === 'recap.flow.chart');
    expect(chart).toBeDefined();
    return chart!.props.series.map((entry: { detail?: string }) => entry.detail);
  };
  expect(await details('tokens')).toEqual(['75%', '25%']);
  standardCleanup();
  await home?.dispose();
  expect(await details('cost')).toEqual([undefined, undefined]);
});

/** The exports live behind the widget's one overflow control. */
async function pressExport(screen: Awaited<ReturnType<typeof mount>>, id: string) {
  await screen.pressByTestIdAsync('recap.exports');
  await screen.pressByTestIdAsync(id);
}

async function expectRecapExportRequest(input: UsageExportInput, value: UsageAnalyticsQueryResponse) {
  const expected: ReturnType<typeof usageQueryToAnalyticsRequest>[] = [];
  const result = await executeUsageAction(USAGE_EXPORT_ACTION_ID_V1, input, {
    query: async ({ queries }) => {
      expected.push(...queries.map(query => usageQueryToAnalyticsRequest(query)));
      return resolveUsagePageAggregation({ queries, accounting: queries.map(query => ({ query, value, status: 'available' })) },
        bundledUsageModelPriceCatalog);
    },
  }, { surface: 'ui' });
  expect(result.ok).toBe(true);
  expect(home!.requests.filter(request => request.path === '/v2/usage/query').map(request => request.body)).toEqual(expected);
}

it('plays measured agent mix, linked Work, and recorded night activity from the shown slice', async () => {
  const value: UsageAnalyticsQueryResponse = { ...accounting,
    contributions: [{ id: 'observation', observedAtMs: 500, sessionId: 's1', turnId: 'turn', agentId: 'claude', modelId: null,
      machineId: 'pinned-machine', projectKey: 'opaque-project', workspaceId: 'workspace', source: 'native',
      tokens: accounting.totals.tokens, cost: accounting.totals.cost }],
    activity: { calendarDays: [{ date: '1970-01-01', eventCount: 7 }], weekdayHourBuckets: [{ weekday: 4, hour: 2, eventCount: 7 }] },
  };
  const witness: UsageWorkEvidence = { sessionId: 's1', turnId: 'turn', repositoryKey: 'fixture-repository', checkpointRef: 'checkpoint',
    checkpointCommitSha: 'a'.repeat(40), commitSha: 'b'.repeat(40), attributionScope: 'no_happier_checkpoint_overlap_observed',
    pullRequest: { provider: { id: 'forge', kind: 'github', displayName: 'Forge', baseUrl: 'https://github.com',
      nameWithOwner: 'owner/repo', urlSafety: { allowedSchemes: ['https:'] } }, number: 1, title: 'Private fixture PR',
      url: 'https://github.com/owner/repo/pull/1', baseBranch: 'main', headBranch: 'topic', state: 'merged' } };
  const slice = resolveUsagePageAggregation({ queries: [shownQuery],
    accounting: [{ query: shownQuery, value, status: 'available' }],
    work: [{ query: shownQuery, status: 'partial', evidence: [witness] }],
    howYouWork: [{ query: shownQuery, nightHours: { startHour: 22, endHour: 6 }, detail: { status: 'unknown' } }],
  }, bundledUsageModelPriceCatalog).results[0]!;
  expect(slice.work?.outcomes).toHaveLength(1);
  expect(slice.howYouWork?.nightShift).toMatchObject({ recordedActivityCount: 7, observedBusyMs: null });
  const screen = await mount(false, undefined, true, shownQuery, 'available', accounting, slice);
  await screen.pressByTestIdAsync('recap.play');
  expect(screen.findByTestId('usage-recap-story-slide-usage')).toBeTruthy();
  for (const id of ['streak', 'model', 'rhythm']) {
    await screen.pressByTestIdAsync('usage-recap-story-forward');
    expect(screen.findByTestId(`usage-recap-story-slide-${id}`)).toBeTruthy();
  }
  await screen.pressByTestIdAsync('usage-recap-story-forward');
  expect(screen.findByTestId('usage-recap-story-slide-agentMix')).toBeTruthy();
  expect(screen.getTextContent()).toContain('Claude');
  await screen.pressByTestIdAsync('usage-recap-story-forward');
  expect(screen.findByTestId('usage-recap-story-slide-work')).toBeTruthy();
  expect(screen.getTextContent()).toContain(t('usage.board.recap.story.work', { count: 1 }));
  await screen.pressByTestIdAsync('usage-recap-story-forward');
  expect(screen.findByTestId('usage-recap-story-slide-night')).toBeTruthy();
  expect(screen.findByTestId('usage-recap-story-facts')?.props.accessibilityLabel).toContain(': 7 ');
  await screen.pressByTestIdAsync('usage-recap-story-forward');
  // The native night events did not witness any interval or Coach finding.
  await vi.waitFor(() => {
    expect(Boolean(screen.findByTestId('usage-recap-story-slide-night'))).toBe(false);
    expect(Boolean(screen.findByTestId('usage-recap-story-slide-parallel'))).toBe(false);
    expect(Boolean(screen.findByTestId('usage-recap-story-slide-coach'))).toBe(false);
  });
  expect(home!.requests.filter(request => request.path === '/v2/usage/query')).toEqual([]);
});

it.each([true, false])('keeps legacy tokens in Recap totals without naming or counting them as an Agent (attributed usage: %s)', async (hasAttributed) => {
  const agent = { ...accounting.breakdowns.agent[0]!, key: 'codex' };
  const legacy = { ...agent, key: 'legacy', tokens: { ...agent.tokens, input: 100, total: 102 } };
  const tokens = hasAttributed ? 114 : 102;
  const value: UsageAnalyticsQueryResponse = { ...accounting,
    totals: { ...accounting.totals, eventCount: hasAttributed ? 2 : 1,
      tokens: { ...legacy.tokens, input: hasAttributed ? 110 : 100, output: hasAttributed ? 4 : 2, total: tokens } },
    breakdowns: { agent: hasAttributed ? [legacy, agent] : [legacy] },
  };
  const query = normalizeUsageQuery({ ...shownQuery, agents: [], metric: 'tokens' });
  const slice = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }] },
    bundledUsageModelPriceCatalog).results[0]!;
  const screen = await mount(false, undefined, true, query, 'available', value, slice);
  const headline = screen.findByTestId('recap.headline')?.children.join('');
  expect(headline).toContain(String(tokens));
  expect(headline).not.toContain(t('usage.board.page.agentNotReported'));
  await screen.pressByTestIdAsync('recap.play');
  const facts = () => String(screen.findByTestId('usage-recap-story-facts')?.props.accessibilityLabel);
  expect(facts()).toContain(String(tokens));
  expect(facts()).not.toContain(t('usage.board.page.agentNotReported'));
  for (const id of ['streak', 'model', 'rhythm']) {
    await screen.pressByTestIdAsync('usage-recap-story-forward');
    expect(screen.findByTestId(`usage-recap-story-slide-${id}`)).toBeTruthy();
  }
  await screen.pressByTestIdAsync('usage-recap-story-forward');
  if (hasAttributed) {
    expect(screen.findByTestId('usage-recap-story-slide-agentMix')).toBeTruthy();
    expect(facts()).toContain(t('usage.board.recap.story.agents', { count: 1 }));
    expect(facts()).toContain('Codex');
    expect(facts()).not.toContain(t('usage.board.page.agentNotReported'));
  } else {
    expect(screen.findByTestId('usage-recap-story-slide-agentMix')).toBeFalsy();
  }
});

it('plays a compact aggregate Recap from the shown slice without a Usage read', async () => {
  const query = normalizeUsageQuery({ ...shownQuery, session: null, includeCoach: true, includeSessionEvidence: true,
    includeWorkEvidence: false, deferUnconvertedTranscripts: true });
  const slice = resolveUsagePageAggregation({ queries: [query],
    accounting: [{ query, value: accounting, status: 'available' }],
  }, bundledUsageModelPriceCatalog).results[0]!;
  const screen = await mount(false, undefined, true, query, 'available', accounting, slice);
  await screen.pressByTestIdAsync('recap.play');
  expect(screen.findByTestId('usage-recap-story-slide-usage')).toBeTruthy();
  expect(home!.requests.filter(request => request.path.startsWith('/v2/usage/'))).toEqual([]);
});

it('lets explicit private Recap fields request exact detail from a compact report', async () => {
  const query = normalizeUsageQuery({ ...shownQuery, session: null, deferUnconvertedTranscripts: true });
  const result = await executeUsageAction(USAGE_PRIVATE_RECAP_ACTION_IDS.compose,
    { query, selectedFields: ['night'] }, { query: async ({ queries }) => {
      expect(queries[0]).toMatchObject({ includeTranscriptEvidence: true });
      expect(queries[0]?.deferUnconvertedTranscripts, 'the report must not suppress a selected private field').toBeUndefined();
      return resolveUsagePageAggregation({ queries,
        accounting: queries.map(query => ({ query, value: accounting, status: 'available' })) }, bundledUsageModelPriceCatalog);
    } }, { surface: 'ui' });
  expect(result).toMatchObject({ ok: true, result: { kind: 'composed' } });
});

// Lab urecap-M/Mp (USAGE-LAB-FIDELITY-1202 "urecap monthly" MISSING): the recap reads as the period's report. It leads with
// one sentence of measured facts and adds the observed bests the lab shows (best day, fastest merge) from their owners.
it('leads with the period sentence and adds the fastest merge from the PR timestamps the Work read produced', async () => {
  const witness: UsageWorkEvidence = { sessionId: 's1', turnId: 'turn', repositoryKey: 'fixture-repository', checkpointRef: 'checkpoint',
    checkpointCommitSha: 'a'.repeat(40), commitSha: 'b'.repeat(40), attributionScope: 'no_happier_checkpoint_overlap_observed',
    pullRequest: { provider: { id: 'forge', kind: 'github', displayName: 'Forge', baseUrl: 'https://github.com',
      nameWithOwner: 'owner/repo', urlSafety: { allowedSchemes: ['https:'] } }, number: 2488, title: 'Key settings modals by route',
      url: 'https://github.com/owner/repo/pull/2488', baseBranch: 'main', headBranch: 'topic', state: 'merged',
      createdAtMs: 200, mergedAtMs: 200 + 38 * 60_000 } };
  const value: UsageAnalyticsQueryResponse = { ...accounting,
    contributions: [{ id: 'observation', observedAtMs: 500, sessionId: 's1', turnId: 'turn', agentId: 'claude', modelId: null,
      machineId: 'pinned-machine', projectKey: 'opaque-project', workspaceId: 'workspace', source: 'native',
      tokens: accounting.totals.tokens, cost: accounting.totals.cost }] };
  const query = normalizeUsageQuery({ ...shownQuery, session: null });
  const read = resolveUsagePageAggregation({ queries: [query],
    accounting: [{ query, value, status: 'available' }],
    work: [{ query, status: 'partial', evidence: [witness] }],
  }, bundledUsageModelPriceCatalog).results[0]!;
  // Every Session answered its PR read; one of its two PRs merged in the period, and the period's figures count only that one.
  const slice = { ...read, workSummary: { ...read.workSummary, pullRequestsRead: true as const, mergedPrCount: 2, mergedInPeriodCount: 1 } };
  expect(slice.work?.outcomes[0]?.pullRequest.mergedAtMs).toBe(200 + 38 * 60_000);
  const screen = await mount(false, undefined, true, query, 'available', accounting, slice);
  const headline = screen.findByTestId('recap.headline');
  expect(headline).toBeTruthy();
  expect(screen.getTextContent()).toContain(t('usage.board.recap.tokensValue', { value: '12' }));
  // The fact row leads with the lab's figures: what the period used, what it was worth and what merged.
  const facts = screen.findAllByType(FactStrip).find(node => node.props.testID === 'recap.facts')!.props.facts as readonly { key: string; label: string; value: string }[];
  expect(facts.slice(0, 3)).toMatchObject([{ key: 'usage', label: t('usage.tokens'), value: '12' }, { key: 'worth', label: t('usage.cost') },
    { key: 'merged', value: '1', detail: formatUsageCost(3, 'USD') }]);
  expect(facts.length).toBeLessThanOrEqual(4);
  // A model nobody named fills no cell.
  expect(facts.map(fact => fact.value)).not.toContain(t('usage.board.page.unattributed'));
  const fastest = screen.findByTestId('recap.fastestMerge');
  expect(fastest?.props.accessibilityLabel).toContain(t('usage.board.recap.fastestMerge'));
  expect(fastest?.props.accessibilityLabel).toContain('Key settings modals by route');
  expect(fastest?.props.accessibilityLabel).toContain(formatUsageDuration(38 * 60_000));
  // One fact row carries the streak and usage figures; the bests the report adds sit under Highlights (77B V12/V13).
  expect(screen.findByTestId('recap.facts')).toBeTruthy();
  expect(screen.findByTestId('recap.highlights')).toBeTruthy();
});

it.each([0, 1234])('shows exact model-switch details only for a positive compact count (%i)', async count => {
  const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 86_400_000 }, agents: ['codex'],
    breakdown: ['agent'], includeInsights: true, includeLeaders: true });
  // One Codex Session on one engine can alternate two models on successive events.
  const eventCount = count + 1;
  const totals = { eventCount,
    tokens: { input: 10 * eventCount, output: 2 * eventCount, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 * eventCount },
    cost: { reportedUsd: 3 * eventCount, estimatedUsd: 0, currency: 'USD' as const } };
  const reading: UsageAnalyticsQueryResponse = { v: 1, totals, breakdowns: { agent: [{ key: 'codex', ...totals }] },
    insights: {
      activeDays: 1, longestStreakDays: 1, sessionsUsed: 1, messagesUsed: eventCount, modelsTried: count === 0 ? 1 : 2,
      favoriteModel: { key: 'gpt-5.4', label: 'gpt-5.4' }, favoriteModelChangeCount: count,
    },
    leaders: { engines: [{ key: 'codex:appServer', eventCount }] },
  };
  const slice = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value: reading, status: 'available' }] },
    bundledUsageModelPriceCatalog).results[0]!;
  const screen = await mount(false, undefined, true, query, 'available', reading, slice);
  expect(screen.getTextContent()).toContain('Codex App Server');
  const fact = screen.findByTestId('usage-recap-model-card');
  expect(fact).toBeTruthy();
  const detail = screen.findAllByType(ChartDatum).find(node => node.props.testID === 'usage-recap-model-card.detail');
  if (count === 0) {
    expect(detail).toBeUndefined();
  } else {
    const exact = formatHappierDataExactValue(count, getPreferredLanguage());
    expect(screen.getTextContent()).not.toContain(exact);
    expect(detail?.props.datum.value).toBe(t('usage.modelSwitchesCount', { count, shown: exact }));
  }
});

describe('Recap table/text controls through the admitted export Action', () => {
  it('reveals exact summary money and token basis behind abbreviated recap highlights', async () => {
    const precise = { ...accounting, totals: { ...accounting.totals,
      tokens: { ...accounting.totals.tokens, total: 4186010 }, cost: { ...accounting.totals.cost, reportedUsd: 3.125 } } };
    const screen = await mount(false, undefined, true, shownQuery, 'available', precise);
    const exact = (testID: string) => screen.findAllByType(ChartDatum).find(node => node.props.testID === `${testID}.detail`)?.props.datum.value;
    expect(exact('recap.worth')).toContain('3.125');
    expect(exact('usage-recap-usage-card')).toContain('4,186,010');
  });
  it('prepares the private composer from the facts actually shown while a different scope is pending', async () => {
    const opened = vi.spyOn(Modal, 'show').mockReturnValue('recap-composer');
    const screen = await mount(false, undefined, true, normalizeUsageQuery({ agents: ['codex'], machines: ['different-machine'] }));
    await screen.pressByTestIdAsync('recap.share');
    expect(opened).toHaveBeenCalledWith(expect.objectContaining({ component: expect.any(Function),
      props: expect.objectContaining({ query: shownQuery }) }));
  });
  // Seen live 12-25: a Recap showing 30 days opened a card of the last 90.
  it.each(['today', '7days', '30days'] as const)('opens Share on the displayed %s period', async relative => {
    const opened = vi.spyOn(Modal, 'show').mockReturnValue('recap-composer');
    const query = normalizeUsageQuery({ period: { relative } });
    const screen = await mount(false, undefined, true, query, 'available', accounting, { key: getUsageQueryKey(query),
      requestedQuery: query, shownQuery: query, accounting, pending: false, sources: [{ source: 'accounting', status: 'available' }] });
    await screen.pressByTestIdAsync('recap.share');
    expect(opened).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({ query, initialPeriod: relative }) }));
  });
  it('keeps the admitted single-session autopsy visible when summary accounting is unavailable', async () => {
    const screen = await mount(false, undefined, false);
    expect(Boolean(screen.findByTestId('recap.unavailable'))).toBe(true);
    expect(screen.findByTestId('recap.empty')).toBeFalsy();
    // The autopsy is the shared Work owner's: its body (turns, or its own empty state) stays mounted.
    expect(Boolean(screen.findByTestId('recap.autopsy'))).toBe(true);
    // No Work facts in this read: the autopsy says so instead of drawing an empty table.
    expect(Boolean(screen.findByTestId('recap.autopsy.workUnavailable'))).toBe(true);
    // Home bootstrap is independent of the passive autopsy; no Usage owner may
    // fetch accounting, private Session evidence or B history for this body.
    expect(home!.requests.filter(request => request.path === '/v2/usage/query'
      || request.path.startsWith('/v2/sessions/s1') || request.path.startsWith('/v1/sessions/s1/')
      || request.path.includes('/provider-account-usage'))).toEqual([]);
  });
  it.each(['pending', 'error'] as const)('does not claim no recap when accounting is %s', async status => {
    const screen = await mount(false, undefined, false, shownQuery, status);
    expect(screen.findByTestId(status === 'pending' ? 'recap.loading' : 'recap.unavailable')).toBeTruthy();
    expect(screen.findByTestId('recap.empty')).toBeFalsy();
    expect(screen.findByTestId('recap.autopsy')).toBeTruthy();
    if (status === 'error') expect(screen.findAllByType(SurfaceStateCard)
      .find(node => node.props.testID === 'recap.unavailable')?.props.kind).toBe('error');
  });
  it.each(['pending', 'error'] as const)('keeps admitted recap facts while accounting is %s', async status => {
    const screen = await mount(false, undefined, true, shownQuery, status);
    expect(screen.findByTestId('recap.facts')).toBeTruthy();
    expect(screen.findByTestId('recap.loading')).toBeFalsy();
    expect(screen.findByTestId('recap.unavailable')).toBeFalsy();
  });
  it('copies the Action text bytes for the exact shown query with explicit summary fields', async () => {
    const clipboard = vi.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
    await mount();
    const summary = commandReader!.readCurrentUiContext()?.commands.find(command => command.title === t('common.copyWithLabel', { label: t('usage.summary.title') }));
    expect(summary).toBeDefined();
    await act(async () => { expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
      input: { commandId: summary!.id }, context: { surface: 'agent' } })).toMatchObject({ ok: true }); });
    await vi.waitFor(() => expect(home!.requests.filter(request => request.path === '/v2/usage/query')).not.toHaveLength(0));
    const input = { query: shownQuery, format: 'text', fields: ['totals'] } satisfies UsageExportInput;
    await expectRecapExportRequest(input, accounting);
    const file = buildUsageFileResult(input, accounting, null);
    await vi.waitFor(() => expect(clipboard).toHaveBeenCalledWith(new TextDecoder().decode(decodeBase64(file.base64))));
  });

  it('withholds clipboard delivery when the Action read is denied', async () => {
    const clipboard = vi.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
    const screen = await mount(true);
    await pressExport(screen, 'recap.copySummary');
    await vi.waitFor(() => expect(Boolean(screen.findByTestId('recap.exportNotice'))).toBe(true));
    expect(clipboard).not.toHaveBeenCalled();
  });

  it('keeps agent clipboard policy after preparing the recap export and exposes a refused delivery', async () => {
    const clipboard = vi.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
    const screen = await mount();
    act(() => { storage.setState(current => ({ settings: { ...current.settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
      v: 1, actions: { 'clipboard.write': { disabledSurfaces: ['agent'] } },
    }) } })); });
    const summary = commandReader!.readCurrentUiContext()!.commands.find(command => command.title === t('common.copyWithLabel', { label: t('usage.summary.title') }));
    expect(summary).toBeDefined();
    await act(async () => { expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
      input: { commandId: summary!.id }, context: { surface: 'agent' } })).toMatchObject({ ok: false, errorCode: 'action_disabled' }); });
    expect(home!.requests.some(request => request.path === '/v2/usage/query')).toBe(true);
    expect(clipboard).not.toHaveBeenCalled();
    expect(screen.findByTestId('recap.exportNotice')).toBeTruthy();
    await pressExport(screen, 'recap.copySummary');
    await vi.waitFor(() => expect(clipboard).toHaveBeenCalled());
  });

  it('retires pending preparation before delivering clipboard bytes after Account authority is lost', async () => {
    let finish!: (response: Response) => void;
    const response = new Promise<Response>(resolve => { finish = resolve; });
    const clipboard = vi.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
    const screen = await mount(false, () => response);
    await pressExport(screen, 'recap.copySummary');
    await vi.waitFor(() => expect(home!.requests.some(request => request.path === '/v2/usage/query')).toBe(true));
    await screen.pressByTestIdAsync('recap.exports');
    expect(screen.findByTestId('recap.copySummary')?.props.disabled).toBe(true);
    await act(async () => { retireActiveServerAccountScopeLifetime(); finish(Response.json(accounting)); });
    await vi.waitFor(() => expect(screen.findByTestId('recap.copySummary')?.props.disabled).toBe(false));
    expect(clipboard).not.toHaveBeenCalled();
  });

  it('writes the visible JSON download in bounded chunks without admitting a shell command', async () => {
    const details = { ...accounting, contributions: Array.from({ length: 240 }, (_, index) => ({
      id: `export-${index}`, observedAtMs: 500, sessionId: 's1', turnId: 'turn', agentId: 'claude',
      modelId: 'Mödel 🤖', machineId: 'pinned-machine', projectKey: 'opaque-project', workspaceId: 'workspace',
      source: 'native' as const, tokens: accounting.totals.tokens, cost: accounting.totals.cost,
    })) };
    const screen = await mount(false, () => Response.json(details));
    const chunks: Uint8Array[] = [];
    const storageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage');
    onTestFinished(() => {
      if (storageDescriptor) Object.defineProperty(navigator, 'storage', storageDescriptor);
      else Reflect.deleteProperty(navigator, 'storage');
    });
    Object.defineProperty(navigator, 'storage', {
      configurable: true, value: { getDirectory: async () => ({
        getFileHandle: async () => ({
          createWritable: async () => ({ write: async (bytes: Uint8Array) => { chunks.push(bytes.slice()); }, close: async () => {} }),
          getFile: async () => new Blob(chunks as BlobPart[]),
        }),
        removeEntry: async () => {},
      }) },
    });
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:export');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const beforeDownload = home!.requests.length;
    await pressExport(screen, 'recap.json');
    await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    expect(home!.requests.slice(beforeDownload).filter(request => request.path === '/v1/automations/actions/index')
      .map(request => request.path)).toEqual([]);
    expect(chunks.length).toBeGreaterThan(1);
    const current = repriceUsageAnalyticsResponse(details, bundledUsageModelPriceCatalog);
    const expected = buildUsageFileResult({ query: shownQuery, format: 'json', fields: ['totals', 'breakdowns', 'contributions'] }, current, null);
    expect(await new Blob(chunks as BlobPart[]).text()).toBe(new TextDecoder().decode(decodeBase64(expected.base64)));
  });

  it.each(['json', 'csv'] as const)('downloads the same %s Action bytes with explicit table fields', async format => {
    const details = repriceUsageAnalyticsResponse({ ...accounting, contributions: [{ id: 'export-detail', observedAtMs: 500,
      sessionId: 's1', turnId: 'turn', agentId: 'claude', modelId: null, machineId: 'pinned-machine', projectKey: 'opaque-project',
      workspaceId: 'workspace', source: 'native', tokens: accounting.totals.tokens, cost: accounting.totals.cost }] }, bundledUsageModelPriceCatalog);
    // The mounted recap has no raw rows. Only the explicit download may request them.
    const screen = await mount(false, () => Response.json(details));
    const blobs: Blob[] = [];
    const downloads: string[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:export'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this.download); });
    expect(home!.requests.filter(request => request.path === '/v2/usage/query')).toEqual([]);
    await pressExport(screen, `recap.${format}`);
    await vi.waitFor(() => expect(downloads.length).toBe(1));
    const input = { query: shownQuery, format, fields: ['totals', 'breakdowns', 'contributions'] } satisfies UsageExportInput;
    const expected = buildUsageFileResult(input, details, null);
    expect(await blobs[0]!.text()).toBe(new TextDecoder().decode(decodeBase64(expected.base64)));
    expect(downloads[0]).toBe(expected.fileName);
    await expectRecapExportRequest(input, details);
  });
});

describe('private Galaxy', () => {
  async function mountGalaxy(withClosedTurn: boolean) {
    const { UsageRunLengthBody } = await import('./UsageChartStyleBodies');
    const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 86_400_000 }, includeSessionEvidence: true });
    const slice = resolveUsagePageAggregation({ queries: [query], howYouWork: [{ query, detail: {
      status: 'available',
      closedTurns: [
        { workId: 'open', agentId: 'codex', status: 'in_progress', startMs: 240_000, endMs: null },
        ...(withClosedTurn ? [{ workId: 'closed', agentId: 'codex', status: 'completed' as const, startMs: 60_000, endMs: 180_000 }] : []),
      ],
    } }] }, bundledUsageModelPriceCatalog).results[0]!;
    return renderScreen(<UsageRunLengthBody id="usage_run_length" serverId="server" testID="galaxy" query={query}
      slice={slice} model={{ refresh: async () => {} }} presentation={{ style: 'galaxy' }} />);
  }

  it('shows the private Galaxy spiral and gives the open-turn notice before the drawing caption', async () => {
    const screen = await mountGalaxy(true);
    const chart = screen.findHostByTestId('galaxy.runLengthChart');
    expect(chart).toBeTruthy();
    await act(async () => chart!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 640, height: 240 } } }));
    expect(screen.findByTestId('galaxy.runLengthChart-spiral')).toBeTruthy();
    // How to read the drawing stands under it, with its open-turn notice first.
    const text = screen.getTextContent();
    expect(text.match(/1 still running, not counted\./g)).toHaveLength(1);
    expect(text.indexOf('1 still running, not counted.')).toBeLessThan(text.indexOf('Each star is a closed turn.'));
  });

  it('reports an open turn when there are no closed turns to draw', async () => {
    const screen = await mountGalaxy(false);
    expect(screen.findByTestId('galaxy.runLengthChart-spiral')).toBeNull();
    expect(screen.getTextContent()).toContain('1 still running, not counted.');
  });
});
