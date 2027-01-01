import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { createUsageSourceActionPort } from '@happier-dev/protocol/actions/executor/usageSourceActions';
import { buildProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import { ConnectedServiceQuotaGetResultV1Schema } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsagePageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import type { UsageSourceV1 } from '@happier-dev/protocol/usage/usageSources';
import { Text } from '@/components/ui/text/Text';
import { UsagePageCaptionHost } from '@/components/settings/usage/widgets/usageBodyKit';
import { UsageCapacityWidget } from '@/components/settings/usage/widgets/UsageCapacityWidget';
import { UsageCoachWidget } from '@/components/settings/usage/widgets/UsageCoachWidget';
import { UsageOutcomesWidget } from '@/components/settings/usage/widgets/UsageOutcomesWidget';
import { UsagePlanFitWidget } from '@/components/settings/usage/widgets/UsagePlanFitWidget';
import { UsageProjectLedgerWidget } from '@/components/settings/usage/widgets/UsageProjectLedgerWidget';
import { UsageSessionValueWidget } from '@/components/settings/usage/widgets/UsageSessionValueWidget';
import { UsageProjectionsWidget } from '@/components/settings/usage/widgets/UsageProjectionsWidget';
import { UsageParallelWidget } from '@/components/settings/usage/widgets/UsageParallelWidget';
import { UsageResetPlannerWidget } from '@/components/settings/usage/widgets/UsageResetPlannerWidget';
import { UsageSourcesMachines } from '@/components/settings/usage/widgets/UsageSourcesWidget';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { UsageWidgetPageHeaderContext } from '@/components/settings/usage/widgets/usageWidgetPageContext';
import { createUsageChartHarnessSlice } from '@/dev/usage/usageChartHarnessSlice';
import { createUsageCoachHarnessSlice, createUsageWorkHarnessSlice } from '@/dev/usage/usageWorkCoachHarnessSlice';
import { useWindowDimensions } from 'react-native';

/** Development harness: the real Limits, Projections, Resets and Sources bodies in states a healthy Account never shows. */
const query = normalizeUsageQuery({});
const empty = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: [] } }, bundledUsageModelPriceCatalog).results[0]!;
const unreadLimits = { ...empty, sources: [...empty.sources, ...Array.from({ length: 4 }, (_, index) => ({ status: 'error' as const,
  source: `quota:${createCanonicalJsonSigningInput({ bindingKind: 'account', ref: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: `acct${index}` } })}` }))] };
const HOUR = 3_600_000;
const nowMs = Date.now();
type Window = Readonly<{ meterId: string; label: string; usedPct: number; hoursLeft: number; hours: number }>;
/**
 * A made-up connected plan reading with its pace, as a Home returns it. No windows is a plan that reports nothing. `past`
 * gives it a monthly price and how full its earlier windows were when they started over, latest first.
 */
const plan = (accountId: string, planLabel: string, windows: readonly Window[], past?: Readonly<{ monthlyUsd: number; endedPct: readonly number[] }>) => {
  const recordKey = { providerId: 'anthropic', accountSubjectId: accountId, subjectKind: 'account', quotaScope: 'account' } as const;
  const recordId = buildProviderAccountUsageRecordId(recordKey);
  return ConnectedServiceQuotaGetResultV1Schema.parse({
    source: { ref: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId }, bindingKind: 'account' },
    current: { v: 1, recordId, recordKey, providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: accountId },
      observedAtMs: nowMs, fetchedAtMs: nowMs, staleAfterMs: 24 * HOUR, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
      planLabel, accountLabel: accountId,
      ...(past ? { subscription: { status: 'subscribed', renewal: 'on', observedAtMs: nowMs, staleAfterMs: 24 * HOUR,
        currentPeriodStartAtMs: nowMs - 12 * 24 * HOUR, currentPeriodEndAtMs: nowMs + 18 * 24 * HOUR,
        enteredMonthlyPrice: { amount: past.monthlyUsd, currency: 'USD', enteredAtMs: nowMs - 12 * 24 * HOUR } } } : {}), meters: windows.map(window => ({ meterId: window.meterId, label: window.label, used: null, limit: null,
        usedPct: window.usedPct, utilizationPct: window.usedPct, unit: 'count', status: 'ok', resetsAt: nowMs + window.hoursLeft * HOUR,
        resetAtMs: nowMs + window.hoursLeft * HOUR, windowDurationMs: window.hours * HOUR })) },
    pace: windows.map(window => {
      const elapsed = 1 - window.hoursLeft / window.hours;
      const resetAtMs = nowMs + window.hoursLeft * HOUR;
      const start = resetAtMs - window.hours * HOUR;
      const depletes = Math.round(start + window.hours * HOUR * elapsed / (window.usedPct / 100));
      return { meterId: window.meterId, value: { status: 'available', window: { recordId, meterId: window.meterId, resetAtMs,
        windowStartAtMs: start, windowDurationMs: window.hours * HOUR }, usedFraction: window.usedPct / 100, elapsedFraction: elapsed, evenPaceFraction: elapsed,
        pace: window.usedPct / 100 / elapsed, projectedResetUtilizationFraction: window.usedPct / 100 / elapsed, qualification: 'confirmed', sampleCount: 7,
        depletesAtMs: depletes < resetAtMs ? depletes : null,
        empiricalRange: { min: window.usedPct / 110 / elapsed, max: window.usedPct / 90 / elapsed },
        observedCurve: [0.25, 0.5, 0.75, 1].map(part => ({ observedAtMs: Math.round(start + part * (nowMs - start)), usedFraction: part * window.usedPct / 100 })) } };
    }),
    ...(past ? { unusedCapacity: { historyStatus: 'returned_page', windows: windows.flatMap(window => past.endedPct.map((endedPct, index) => {
      const resetAtMs = nowMs + (window.hoursLeft - window.hours * (index + 1)) * HOUR;
      return { window: { recordId, meterId: window.meterId, resetAtMs, windowStartAtMs: resetAtMs - window.hours * HOUR, windowDurationMs: window.hours * HOUR },
        value: { status: 'available', unusedAmount: 100 - endedPct, unusedFraction: 1 - endedPct / 100, unit: 'percent', observedAtMs: resetAtMs - 60_000,
          sampleCount: 7, qualification: 'confirmed', method: 'terminal_observation' } };
    })) } } : {}),
    targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
  });
};
const plans = (reads: readonly ReturnType<typeof plan>[]) => resolveUsagePageAggregation({ queries: [query], nowMs,
  quota: { status: 'available', value: [...reads] } }, bundledUsageModelPriceCatalog).results[0]!;
const connectedPlans = plans([
  plan('ada@example.com', 'Max', [{ meterId: 'five_hour', label: '5-hour', usedPct: 62, hoursLeft: 2, hours: 5 },
    { meterId: 'weekly', label: 'Weekly', usedPct: 48, hoursLeft: 70, hours: 168 }]),
  plan('team@example.com', 'Pro', [{ meterId: 'weekly', label: 'Weekly', usedPct: 21, hoursLeft: 120, hours: 168 }]),
]);
const quietPlans = plans([plan('ada@example.com', 'Max', [])]);
const PLAN_WIDGETS = [['usage_capacity', 'Limits', UsageCapacityWidget], ['usage_projections', 'Projections', UsageProjectionsWidget],
  ['usage_resets', 'Resets', UsageResetPlannerWidget]] as const;

/** Home cards as the Home widgets lab draws them: plans that run out before they start over, their resets, and a day with runs. */
const week = (usedPct: number, hoursLeft: number): readonly Window[] => [{ meterId: 'weekly', label: 'Weekly', usedPct, hoursLeft, hours: 168 }];
const plansAtRisk = plans([
  plan('lab@example.com', 'Max', [{ meterId: 'five_hour', label: '5-hour', usedPct: 96, hoursLeft: 3, hours: 5 }], { monthlyUsd: 200, endedPct: [100, 92] }),
  plan('work@example.com', 'Max', [{ meterId: 'five_hour', label: '5-hour', usedPct: 62, hoursLeft: 2.2, hours: 5 }], { monthlyUsd: 100, endedPct: [71, 100] }),
  plan('team@example.com', 'Pro', week(88, 18), { monthlyUsd: 20, endedPct: [100, 100, 100, 92, 100, 96, 100, 100, 88, 100] }),
  plan('studio@example.com', 'Pro', week(45, 90), { monthlyUsd: 20, endedPct: [100, 82, 76, 61, 71, 100, 66, 58, 74, 54] }),
  plan('ada@example.com', 'Pro', week(36, 70), { monthlyUsd: 20, endedPct: [31, 44, 28, 36, 22, 25, 18, 30, 12, 21] }),
  plan('home@example.com', 'Pro', week(20, 120), { monthlyUsd: 20, endedPct: [22] }),
  plan('spare@example.com', 'Pro', week(8, 150), { monthlyUsd: 20, endedPct: [6, 9, 3, 10, 4, 7, 2, 5, 8, 4] }),
]);
const runs = createUsageChartHarnessSlice(1);
const HOME_CARDS = [['small', 1, 1, 520, 144], ['medium', 1, 2, 520, 300], ['wide', 2, 1, 1040, 144], ['full', 2, 2, 1040, 300]] as const;

const model = { refresh: async () => {} };

/** The Work, Coach and Plans views as their presets arrange them on the Usage page: [view, title, widget, slice, style, half width]. */
const work = createUsageWorkHarnessSlice();
const VIEWS = [
  ['work', 'What it bought', 'usage_outcomes', UsageOutcomesWidget, work.slice, work.query, 'bought', false],
  ['work', 'Projects', 'usage_project_ledger', UsageProjectLedgerWidget, work.slice, work.query, null, false],
  ['work', 'Cost per PR', 'usage_outcomes', UsageOutcomesWidget, work.slice, work.query, 'perPr', true],
  ['work', 'Session → merge', 'usage_outcomes', UsageOutcomesWidget, work.slice, work.query, 'sessionToMerge', true],
  ['work', 'Which sessions were worth it', 'usage_session_value', UsageSessionValueWidget, work.slice, work.query, null, false],
  ['work', 'Sessions to merged PRs', 'usage_outcomes', UsageOutcomesWidget, work.slice, work.query, 'sessionsToPrs', true],
  ['work', 'Agent → project → outcome', 'usage_project_ledger', UsageProjectLedgerWidget, work.slice, work.query, 'workFlow', true],
  ['work', 'Outcomes, as a copy keeps it', 'usage_outcomes', UsageOutcomesWidget, work.slice, work.query, null, true],
  ['costs', 'Cost per PR', 'usage_outcomes', UsageOutcomesWidget, work.slice, work.query, 'perPr', true],
  ['coach', 'Coach', 'usage_coach', UsageCoachWidget, createUsageCoachHarnessSlice(empty), query, null, false],
  ['plans', 'Limits', 'usage_capacity', UsageCapacityWidget, plansAtRisk, query, null, false],
  ['plans', 'Projections', 'usage_projections', UsageProjectionsWidget, plansAtRisk, query, null, false],
  ['plans', 'Plan fit', 'usage_plan_fit', UsagePlanFitWidget, plansAtRisk, query, null, false],
  ['plans', 'Resets', 'usage_resets', UsageResetPlannerWidget, plansAtRisk, query, null, false],
] as const;

function PageViews() {
  const phone = useWindowDimensions().width < 700;
  return <View style={styles.views}>{VIEWS.map(([view, title, id, Body, slice, asked, style, half]) => {
    const presentation = { size: half ? 'tall' as const : 'large' as const, footprint: { columns: 2 as const, columnSpan: half ? 1 as const : 2 as const, rowSpan: 2 as const,
      width: half ? 'half' as const : 'full' as const, height: 'regular' as const }, geometry: { width: phone ? 340 : half ? 480 : 1000, height: 480 } };
    return <View key={`${view}.${title}`} testID={`h.${view}.${title}`} style={phone || !half ? styles.whole : styles.half}>
      <UsagePageCaptionHost layoutId={view} metric="cost" basisSaid costBasisKind="estimated">
        <WidgetFrame testID={`h.frame.${view}.${title}`} frameStyle="card" placement="board" bodyHeight="content" mark="squares-four" title={title} widgetPresentation={presentation} pageSection
          body={{ kind: 'content', children: <Body id={id} slice={slice as typeof empty} query={asked} serverId="harness" testID={`h.body.${view}.${title}`} model={model}
            {...(style === null ? {} : { presentation: { style } })} /> }} />
      </UsagePageCaptionHost></View>;
  })}</View>;
}
const footprint = { size: 'medium' as const, footprint: { columns: 2 as const, columnSpan: 1 as const, rowSpan: 2 as const, width: 'half' as const, height: 'regular' as const },
  geometry: { width: 520, height: 320 } };

const agent = (localId: string, rest: Partial<UsageSourceV1>): UsageSourceV1 => ({ serverId: 'harness', machineId: 'mac', sourceId: `${localId}-default`, captureKind: 'from_logs',
  agent: { pluginId: `happier.agent.${localId}`, localId }, root: { kind: 'default', path: null }, consent: 'disabled', status: 'error', coverage: 'unsupported',
  pendingCount: 0, asOfMs: null, ...rest });
const sources: readonly UsageSourceV1[] = [
  agent('claude', { root: { kind: 'default', path: '/Users/ada/.claude' }, consent: 'enabled', status: 'ready', coverage: 'complete', asOfMs: 1_766_500_000_000 }),
  agent('codex', { errorCode: 'plugin_activation_failed' }),
  agent('gemini', { root: { kind: 'default', path: '/Users/ada/.gemini' }, status: 'unsupported', pendingCount: 7 }),
  agent('kimi', { root: { kind: 'default', path: '/Users/ada/.kimi' }, status: 'unsupported' }),
  agent('qwen', { root: { kind: 'default', path: '/Users/ada/.qwen' }, status: 'unsupported' }),
];
const deniedFolder = [agent('claude', { root: { kind: 'default', path: '/Users/ada/.claude' }, consent: 'enabled', errorCode: 'not_authorized' })];
const sourceExecutor = (rpc: Parameters<typeof createUsageSourceActionPort>[0]['rpc']) => createActionExecutor({ usageSourceAction: createUsageSourceActionPort({
  serverId: 'harness', assertCurrent: () => {}, rpc }) } as Partial<ActionExecutorDeps> as ActionExecutorDeps);
const refuse = (code: string) => sourceExecutor(async () => { throw Object.assign(new Error(code), { code }); });
const machineReads = [
  ['Sources', 'mac', true, sourceExecutor(async () => ({ sources }))],
  ['Sources, folder not readable', 'mac-denied', true, sourceExecutor(async () => ({ sources: deniedFolder.map(source => ({ ...source, machineId: 'mac-denied' })) }))],
  ['Sources, computer locked', 'mac-locked', true, refuse('MACHINE_ENCRYPTION_UNAVAILABLE')],
  ['Sources, computer not answering', 'mac-silent', true, refuse('machine_unavailable')],
] as const;
const lifetime = { scope: { serverId: 'harness', accountId: 'harness' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };

export function UsageStatesHarness() {
  const card = (title: string, body: React.ReactNode, sized = false) => <WidgetFrame testID={`h.${title}`} frameStyle="card" placement={sized ? 'home' : 'board'} mark="squares-four"
    title={title} {...(sized ? { widgetPresentation: footprint, pageSection: true } : {})} body={{ kind: 'content', children: body }} />;
  const limits = (testID: string) => <WidgetPresentationProvider value={footprint}>
    <UsageCapacityWidget id="usage_capacity" slice={unreadLimits} query={query} serverId="harness" testID={testID} model={model} />
  </WidgetPresentationProvider>;
  return <ScrollView contentContainerStyle={styles.page}>
    <Text style={styles.note}>Development harness · made-up states · not product data</Text>
    <PageViews />
    {card('Limits, nothing read · Usage page', <UsageWidgetPageHeaderContext.Provider value>{limits('h.limits-page')}</UsageWidgetPageHeaderContext.Provider>)}
    {card('Limits, nothing read · Home', limits('h.limits-home'))}
    {[['connected plan', connectedPlans], ['plan reports nothing', quietPlans]].flatMap(([state, slice]) => PLAN_WIDGETS.map(([id, name, Body]) =>
      <React.Fragment key={`${state}.${id}`}>{card(`${name}, ${state}`,
        <Body id={id} slice={slice as typeof empty} query={query} serverId="harness" testID={`h.${id}`} model={model} />, true)}</React.Fragment>))}
    {([['Limits', 'usage_capacity', UsageCapacityWidget, plansAtRisk, query], ['Resets', 'usage_resets', UsageResetPlannerWidget, plansAtRisk, query],
      ['Today', 'usage_parallel', UsageParallelWidget, runs.slice, runs.query]] as const).flatMap(([name, id, Body, slice, asked]) =>
      HOME_CARDS.filter(([size]) => id !== 'usage_capacity' || size !== 'full').map(([size, columnSpan, rowSpan, width, height]) =>
        <View key={`${id}.${size}`} style={{ width, height }}><WidgetFrame testID={`h.home.${id}.${size}`} frameStyle="card" placement="home"
          mark={id === 'usage_parallel' ? 'pulse' : id === 'usage_resets' ? 'timer' : 'speedometer'} title={name}
          widgetPresentation={{ size, footprint: { columns: 2, columnSpan, rowSpan, width: columnSpan === 2 ? 'full' : 'half', height: rowSpan === 2 ? 'regular' : 'compact' } }}
          body={{ kind: 'content', children: <Body id={id} slice={slice as typeof empty} query={asked} serverId="harness" testID={`h.home.${id}.${size}.body`} model={model}
            {...(id === 'usage_parallel' ? { presentation: { style: 'timeline' } } : {})} /> }} /></View>))}
    {machineReads.map(([title, id, online, executor]) => <React.Fragment key={id}>{card(title, <UsageSourcesMachines lifetime={lifetime} serverId="harness"
      executor={executor} testID={`h.sources.${id}`} input={{ agents: [], machines: [], sources: [] }}
      machines={[{ id, name: 'MacBook Pro', online, homeDir: '/Users/ada' }]} />)}</React.Fragment>)}
  </ScrollView>;
}

const styles = StyleSheet.create((theme) => ({
  page: { padding: theme.space.s16, gap: theme.space.s16, maxWidth: 1080, width: '100%', alignSelf: 'center' },
  views: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s16 },
  whole: { width: '100%' },
  half: { width: '48%' },
  note: { color: theme.colors.text.secondary },
}));
