import { usageProjectDisplayKey } from './usageWorkPresentation';
import * as React from 'react';
import { hasUsageNoPlansAnswer } from './plans/usagePlansModel';
import { usageCostBasisChipRepeatsSelector } from '@/sync/domains/usage/resolveUsageCostModeLabel';
import type { PluginUiThemeV1 } from '@happier-dev/plugin-sdk/ui';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { UsageAccountingMetricSchema, type UsageAccountingMetric, type UsageHistoryReadState, type UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import type { UsageBuiltinWidgetIdV1 } from '@happier-dev/protocol/widgets';
import { UsageCardScopeSaidContext, UsagePageCaptionFactsContext } from './usageWidgetCaption';
import type { UsageRouteAllowance } from '../usageRouteParams';
import {
  canRetryUsageCoverageFailure, isUsageCoverageFailure, isUsageQuotaOwnershipUnproven, isUsageQuotaReconnectRequired, needsNewerServer,
  usagePageReadFamily, usageScopeRefusalCode,
} from '@/sync/api/account/usageReadFailure';
export { canRetryUsageCoverageFailure, isUsageCoverageFailure, isUsageQuotaOwnershipUnproven } from '@/sync/api/account/usageReadFailure';
import {
  readUsageAccountingReadAtMs,
  readUsageOldestAccountingObservation,
  type UsageQueryResultSlice,
  type UsageQuerySourceState,
} from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { AgentCatalogIdentityIcon } from '@/agents/presentation/AgentCatalogIdentityIcon';
import { resolveAgentCatalogProjection } from '@/agents/backendCatalog/agentCatalogProjection';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { HAPPIER_FRESHNESS_LINE_METRICS, HappierListOverflowFooter, leadHappierListRows } from '@happier-dev/plugin-ui/presentation';
import type { SessionListRowStateByServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { UsageBodyReadingRoom, USAGE_CHART_FRAME_PX, resolveUsageChartChromePx, resolveUsageChartPlotPx, useUsageChartPlotPx, useUsageChartRoomPx, type UsageBodyReadingShape } from './usageBodyReadingRoom';
export { USAGE_CHART_FRAME_PX, resolveUsageChartChromePx, resolveUsageChartPlotPx, useUsageChartPlotPx, useUsageChartRoomPx, type UsageBodyReadingShape };
import {
  buildUsageAnalyticsViewModel,
  buildUsageCostPerMtok,
  resolveResponseDayStreaks,
  type UsageAnalyticsViewModel,
} from '@/sync/api/account/usageAnalytics';
import { t, type TranslationKeyNoParams } from '@/text';
import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import { projectUsagePageCost, readUsageCostTotalBound } from '@happier-dev/protocol/usage/usageCostFacts';
import { wasConnectedServiceQuotaObserved } from '@happier-dev/protocol/connect/quotaObservationTime';
import { type UsagePageCostProjection} from '@happier-dev/protocol/usage/usageCostFacts';
import { readUsageCoverageTotalBound, type UsageAnalyticsBreakdownEntry, type UsageAnalyticsCoverage } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { readUsageAppCallsEnvironmentIds } from '@happier-dev/protocol/usage/usageVocabularyV1';
import type { UsageWidgetBodyModel } from '../useUsageWidgetResource';
import { formatUsageCalendarPeriod, formatUsageObservedAt, isUsageObservationFromEarlierDay } from '@/sync/domains/usage/usageCalendarPresentation';
import { usageSourceTitle } from '@/sync/domains/usage/usageLabels';
import { getUsageHistoryReadOperation } from '@/sync/api/account/usageHistoryReadState';
import { formatExactCount } from '@/components/ui/navigation/tabBadge/tabBadgeModel';
export { usageSourceTitle, usageAgentTitle, usageDimensionLabel } from '@/sync/domains/usage/usageLabels';
import { useUsageWidgetPageHasCoverageDetail, useUsageWidgetPageNothingRecorded } from './usageWidgetBatch';
import { useShallow } from 'zustand/react/shallow';
import { useProjectAccountRows, type ProjectAccountRowsSnapshot } from '@/sync/domains/workspaces/projectAccountRows';
import { useActiveMachineNameInventory } from '@/sync/domains/state/storage';
import { useSessionListRowsByServerId, useSessionSelector, type SessionListRowChanges } from '@/sync/store/hooks';
import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { selectProjectChoiceMachineNames } from '@/sync/domains/machines/identity/projectChoiceMachineNames';
import { createProjectAnchorOfKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { projectProjectListV1 } from '@happier-dev/protocol/workspaces';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { projectUsageOptionFacts, projectUsageProjectTitles } from '@happier-dev/protocol/usage/usageFilterOptions';
import { useUsageDisclosureCommand, useUsageRetryCommand, type UsageRetryRead } from './usageMountedControls';
import { isWidgetResourceQuietRefresh } from '@/components/widgets/frame/widgetFrameResourceActivity';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { readUsageSourceStates } from './usageSourceSelection';

const EMPTY_USAGE_SESSION_ROWS: Readonly<Record<string, SessionListRenderableSession>> = Object.freeze({});

/** Usage labels follow only the Session rows referenced by the admitted facts on this Home. */
export function useUsageSessionRows(serverId: string, sessionIds: readonly string[]) {
  const select = React.useMemo(() => {
    const demanded = new Set(sessionIds);
    let selected = EMPTY_USAGE_SESSION_ROWS;
    return (rows: SessionListRowStateByServerId, changes: SessionListRowChanges | null) => {
      const bucket = rows[serverId];
      // Home retirement can remove the whole bucket, including row-only reads.
      if (!bucket) return (selected = EMPTY_USAGE_SESSION_ROWS);
      if (changes) {
        let intersects = false;
        for (const id of changes.sessionIds) {
          if (!demanded.has(id)) continue;
          intersects = true;
          break;
        }
        if (!intersects) return selected;
      }
      const next: Record<string, SessionListRenderableSession> = {};
      for (const id of demanded) {
        const row = bucket[id];
        if (row) next[id] = row;
      }
      selected = next;
      return selected;
    };
  }, [serverId, sessionIds]);
  return useSessionListRowsByServerId(sessionIds.length > 0 ? [serverId] : [], select);
}

/** An already-admitted ranking that is specific to the host's data, outside the Usage query dimensions. */
export type UsageSuppliedBreakdown = Readonly<{
  id: string;
  label: string;
  entries: readonly UsageAnalyticsBreakdownEntry[];
}>;

/** What every Usage body receives from the one dispatcher: admitted facts, never a fetch handle. */
export type UsageBodyProps = Readonly<{
  id: UsageBuiltinWidgetIdV1;
  model: Pick<UsageWidgetBodyModel, 'refresh'>;
  slice: UsageQueryResultSlice;
  /** The query these facts answer (the shown one while a period change settles). */
  query: UsageQuery;
  serverId: string;
  testID: string;
  /** The placed widget's own presentation inputs (Style, Colour by, day); descriptor-owned, never query scope. */
  presentation?: UsageWidgetPresentationInputs;
  coveragePresentation?: 'summary' | 'elsewhere';
  suppliedBreakdown?: UsageSuppliedBreakdown;
  inlineModelPrices?: boolean;
}>;

export type UsageWidgetPresentationInputs = Readonly<{ style?: string; colourBy?: string; day?: string }>;

export function useUsagePluginTheme(): PluginUiThemeV1 {
  const { theme } = useUnistyles();
  return usePluginUiTheme(theme);
}

/**
 * The Session whose own usage page hosts these bodies (the route's Session), decided once by the page. A Session filter
 * on a query is not that fact: a Session-pinned widget can sit on the Account Work view (J-B58).
 */
const UsageSessionPageHostContext = React.createContext<string | null>(null);

export function UsageSessionPageHost(props: Readonly<{ value: string | null; children: React.ReactNode }>) {
  return <UsageSessionPageHostContext.Provider value={props.value}>{props.children}</UsageSessionPageHostContext.Provider>;
}

export function useUsageSessionPageHost(): string | null {
  return React.useContext(UsageSessionPageHostContext);
}

/** The one Session a query reads, when it reads exactly one. */
export function usageQuerySingleSession(query: Partial<Pick<UsageQuery, 'session'>>): string | null {
  return typeof query.session === 'string' ? query.session : query.session?.length === 1 ? query.session[0]! : null;
}

/**
 * Whether the viewer was given access to this Session rather than owning it: their figures are their own account's
 * usage in it, never the Session's. Decided once, by the access owner, for the page header and the Session bodies.
 */
export function useUsageSessionRecipient(sessionId: string | null, serverId: string | null | undefined): boolean {
  return useSessionSelector(sessionId ?? '', serverId,
    session => sessionId !== null && session !== null && isSessionAccessRecipient(session.access, session.accessLevel));
}

/**
 * Exact shown dates; a date range does not establish a rolling preset identity. `viewerOwn`: the viewer was given
 * access to this one Session, so its figures are "Your usage", not the Session's (acceptance r226 #62).
 */
export function usagePeriodPhrase(query: Pick<UsageQuery, 'period' | 'timeZoneOffsetMinutes'> & Partial<Pick<UsageQuery, 'session'>>,
  options?: Readonly<{ viewerOwn?: boolean }>): string {
  // One Session read over its whole life: the period is the Session itself.
  const oneSession = typeof query.session === 'string' || (Array.isArray(query.session) && query.session.length === 1);
  const sessionLabel = t(options?.viewerOwn ? 'usage.board.page.sessionRecipientFigure' : 'usage.board.page.thisSession');
  if (oneSession && 'relative' in query.period && query.period.relative === 'all') return sessionLabel;
  const period = formatUsageCalendarPeriod({ ...query.period, timeZoneOffsetMinutes: query.timeZoneOffsetMinutes });
  return oneSession ? `${sessionLabel} · ${period}` : period;
}

/** The cards whose lead money carries the basis chip (`UsageCostBasisChip`): a view with one says the basis there once. */
export const USAGE_COST_BASIS_CHIP_WIDGETS: ReadonlySet<string> = new Set(['usage_cost_facts', 'usage_period_summary']);

const UsagePageCostBasisKindContext = React.createContext<string | null>(null);

/** Mounted by the Usage page around its cards. Home, boards and a share mount none, so their cards keep naming both. */
export function UsagePageCaptionHost(props: Readonly<{
  layoutId?: string | null;
  /** The allowance the page's route names (an Inbox usage notice). */
  allowance?: UsageRouteAllowance | null;
  period: UsageQuery['period'] | null;
  /** The one Session the page's scope chip reads ("This session"), so cards reading it don't name it again. */
  session?: string | null;
  metric: UsageAccountingMetric | null;
  /** The shown view holds one of `USAGE_COST_BASIS_CHIP_WIDGETS`. */
  basisSaid: boolean;
  /** The cost basis the filter bar's basis selector names, when it shows one. */
  costBasisKind?: string | null;
  children: React.ReactNode;
}>) {
  const periodKey = props.period ? JSON.stringify(props.period) : null;
  const session = props.session ?? null;
  const costBasisKind = props.costBasisKind ?? null;
  const layoutId = props.layoutId ?? null;
  const allowance = props.allowance ?? null;
  const value = React.useMemo(() => ({ layoutId, allowance, periodKey, session, metric: props.metric, basisSaid: props.basisSaid }),
    [layoutId, allowance, periodKey, session, props.metric, props.basisSaid]);
  return <UsagePageCaptionFactsContext.Provider value={value}>
    <UsagePageCostBasisKindContext.Provider value={costBasisKind}>{props.children}</UsagePageCostBasisKindContext.Provider>
  </UsagePageCaptionFactsContext.Provider>;
}

/** The cost basis the Usage page's basis selector names; null off the page or where no selector shows. */
export function useUsagePageCostBasisKind(): string | null {
  return React.useContext(UsagePageCostBasisKindContext);
}

export function useUsagePageLayoutId(): string | null {
  return React.useContext(UsagePageCaptionFactsContext)?.layoutId ?? null;
}

export function useUsagePageAllowance(): UsageRouteAllowance | null {
  return React.useContext(UsagePageCaptionFactsContext)?.allowance ?? null;
}

/**
 * Whether the page's basis selector already says this money's basis in the chip's own word (82 #5): the lead money then
 * carries no basis chip and no basis caption. Off the page (Home, boards, a share) there is no selector, so the chip stays.
 */
export function useUsageCostBasisChipRepeatsPage(kind: string | null, appCalls: boolean): boolean {
  const costBasisKind = useUsagePageCostBasisKind();
  return kind !== null && usageCostBasisChipRepeatsSelector(kind, appCalls, costBasisKind);
}

/**
 * What a card's caption still has to say about its period and measure: on the Usage page a card that follows the page's
 * period (and Session, "This session", 82 #9) names neither, because the period chip says them once (design clarity 1203
 * §3.4); its frame decided that with `isUsageCardScopeSaidByPage` and holds the caption line by the same answer. A card
 * reading the page's lens names no metric. A card that pins either keeps naming it, and so does every card off the page.
 */
export function useUsageCardCaptionFacts(query: Pick<UsageQuery, 'period' | 'timeZoneOffsetMinutes'> & Partial<Pick<UsageQuery, 'session' | 'metric'>>,
  options?: Readonly<{ viewerOwn?: boolean }>): Readonly<{ period: string | null; metric: string | null; basisSaid: boolean }> {
  const page = React.useContext(UsagePageCaptionFactsContext);
  const samePeriod = React.useContext(UsageCardScopeSaidContext);
  const metric = query.metric === undefined ? null : query.metric === 'cost' ? t('usage.cost') : t('usage.tokens');
  return {
    period: samePeriod ? null : usagePeriodPhrase(query, options),
    metric: page?.metric != null && query.metric === page.metric ? null : metric,
    // The view's lead money says its basis with a chip; other cards' money does not repeat "not your bill".
    basisSaid: page?.basisSaid === true,
  };
}

/** One caption from its remaining clauses; `false` when nothing is left, so the frame holds no empty line. */
export function joinUsageCaption(...parts: readonly (string | null | undefined | false)[]): string | false {
  const shown = parts.filter((part): part is string => typeof part === 'string' && part.length > 0);
  return shown.length ? shown.join(' · ') : false;
}

// One projection per admitted accounting response and presentation; bodies share it, never rebuild it.
type UsageBodyAnalyticsView = UsageAnalyticsViewModel & Readonly<{ pageCost: UsagePageCostProjection; metric: UsageAccountingMetric }>;
const viewModels = new WeakMap<object, Map<string, UsageBodyAnalyticsView | number | null>>();

function usageBodyProjections(accounting: object) {
  let byKey = viewModels.get(accounting);
  if (!byKey) {
    byKey = new Map();
    viewModels.set(accounting, byKey);
  }
  return byKey;
}

/** Keep the analytics input, not the read's history/provenance envelope. Coverage
 * is rendered from the live slice; only ranking and calendar streaks consume it
 * inside the analytics/cost projection. Other response members retain the
 * aggregation owner's value-equal references. No second model cache is needed.
 */
function usageAnalyticsInput(accounting: UsageQueryResultSlice['accounting'], key: keyof NonNullable<UsageQueryResultSlice['accounting']>): unknown {
  const descriptor = accounting && Object.getOwnPropertyDescriptor(accounting, key);
  // Lazy members depend on their getter, not on a value read eagerly just to
  // decide whether a model is needed. Ordinary validated JSON uses its value.
  return descriptor?.get ?? descriptor?.value;
}

function useUsageAnalyticsAccounting(accounting: UsageQueryResultSlice['accounting'], timeZoneOffsetMinutes = 0) {
  const dayStreaks = React.useMemo(() => accounting?.activity?.calendarDays
    ? resolveResponseDayStreaks(accounting, timeZoneOffsetMinutes) : null, [
    accounting?.activity?.calendarDays, accounting?.coverage?.range, accounting?.coverage?.status,
    accounting?.insights, timeZoneOffsetMinutes,
  ]);
  return React.useMemo(() => accounting, [
    usageAnalyticsInput(accounting, 'totals'), usageAnalyticsInput(accounting, 'tokenCategories'), usageAnalyticsInput(accounting, 'costPresentation'),
    usageAnalyticsInput(accounting, 'activity'), usageAnalyticsInput(accounting, 'insights'), usageAnalyticsInput(accounting, 'leaders'),
    usageAnalyticsInput(accounting, 'series'), usageAnalyticsInput(accounting, 'modelTimeline'), usageAnalyticsInput(accounting, 'engineTimeline'),
    usageAnalyticsInput(accounting, 'breakdowns'), usageAnalyticsInput(accounting, 'messageStats'), usageAnalyticsInput(accounting, 'contributions'),
    usageAnalyticsInput(accounting, 'costFacts'),
    accounting?.coverage?.status, accounting?.coverage?.reasons, accounting?.coverage?.ranked,
    dayStreaks?.activeDays, dayStreaks?.currentStreakDays, dayStreaks?.longestStreakDays,
  ]);
}

/**
 * The Project a usage key belongs to now (`createProjectAnchorOfKeyV1`, owner 11-08): usage a checkout was stamped
 * with before it joined a Project counts under that Project. Only joined checkouts change a key's Project, so
 * `joinedKey` (a cache key) and `resolve` stay put through an unrelated census refresh.
 */
export function useUsageProjectAnchorOf(serverId: string): Readonly<{ joinedKey: string; resolve: (key: string) => string }> {
  const selectJoinedKey = React.useMemo(() => {
    let previousRefs: ProjectAccountRowsSnapshot['workspaceRefs'] | undefined;
    let key = '[]';
    return (rows: ProjectAccountRowsSnapshot | null) => {
      const refs = rows?.workspaceRefs;
      if (refs === previousRefs) return key;
      previousRefs = refs;
      key = JSON.stringify((refs ?? []).filter(ref => ref.projectKey !== undefined && ref.projectKey !== ref.id)
        .map(ref => [ref.serverId, ref.id, ref.projectKey]).sort());
      return key;
    };
  }, []);
  const joinedKey = useProjectAccountRows(selectJoinedKey);
  return React.useMemo(() => {
    const joined = (JSON.parse(joinedKey) as Array<[string, string, string]>).map(([refServerId, id, projectKey]) => ({
      id, serverId: refServerId, projectKey, machineId: '', rootPath: '', createdAtMs: 0 }));
    const anchorOf = createProjectAnchorOfKeyV1(joined, { normalizeServerId: resolveServerProfileScopeIdForIdentifier });
    return { joinedKey, resolve: (key: string) => anchorOf(serverId, key) };
  }, [joinedKey, serverId]);
}

type UsageProjectNameFact = Readonly<{ key: string; label?: string; machineIds?: readonly string[] }>;
const NO_PROJECT_NAME_FACTS: readonly UsageProjectNameFact[] = [];

export function useUsageProjectOptionFacts(serverId: string, enabled = true) {
  const rows = useProjectAccountRows(useShallow(rows => {
    if (!rows || rows.status === 'locked' || rows.status === 'refused'
      || !areServerProfileIdentifiersEquivalent(rows.scope.serverId, serverId)) return undefined;
    return { workspaceRefs: rows.workspaceRefs, organizations: rows.organizations };
  }), enabled);
  return React.useMemo(() => {
    if (!rows) return undefined;
    const { projectGroups, hiddenProjectGroups } = projectProjectListV1({ serverId, workspaceRefs: rows.workspaceRefs,
      organizations: rows.organizations, normalizeServerId: resolveServerProfileScopeIdForIdentifier });
    return projectUsageOptionFacts([...projectGroups, ...hiddenProjectGroups], rows.organizations);
  }, [rows, serverId]);
}

export function useUsageProjectChoiceMachineNames(enabled = true) {
  const machines = useActiveMachineNameInventory(enabled);
  return React.useMemo(() => Object.fromEntries(selectProjectChoiceMachineNames(machines)), [machines]);
}

/** Names and checkout context stay in the opened Account projection; accounting carries Project anchors. */
export function useUsageProjectNames(serverId: string, fallbacks: readonly UsageProjectNameFact[] = NO_PROJECT_NAME_FACTS): Readonly<{
  labels: ReadonlyMap<string, string>;
  machineIds: ReadonlyMap<string, readonly string[]>;
  qualifiedMachineIds: ReadonlyMap<string, string>;
  label: (key: string | null) => string;
  displayKey: (key: string | null) => string | null;
}> {
  const projectFacts = useUsageProjectOptionFacts(serverId);
  const machineNames = useUsageProjectChoiceMachineNames();
  return React.useMemo(() => {
    const { titles, qualifiedMachineIds } = projectUsageProjectTitles(new Map(fallbacks.map(row => [row.key, row.label ?? row.key])),
      { projectFacts, machineNames });
    const labels = new Map<string, string>();
    for (const [key, title] of titles) if (title !== null) labels.set(key, title);
    const machineIds = new Map<string, readonly string[]>();
    for (const row of fallbacks) if (row.machineIds) machineIds.set(row.key, row.machineIds);
    for (const [key, fact] of projectFacts ?? []) {
      if (fact.machineIds) machineIds.set(key, [...new Set([...(machineIds.get(key) ?? []), ...fact.machineIds])]);
    }
    return { labels, machineIds, qualifiedMachineIds, displayKey: (key: string | null) => usageProjectDisplayKey(key, labels),
      label: (key: string | null) => key === null
      ? t('usage.board.work.unknownProject') : labels.get(key) ?? t('usage.board.work.unknownProject') };
  }, [projectFacts, machineNames, fallbacks]);
}

/** Preserve the Machine owner's collision-aware names wherever Work/Project context is shown. */
export function usageMachinePlace(ids: readonly string[], machineNames: Readonly<Record<string, string>>): string {
  const names = [...new Set(ids.map(id => machineNames[id]).filter((name): name is string => name !== undefined))];
  return names.length > 2 ? t('usage.board.page.machinesCount', { count: names.length }) : names.join(', ');
}

/** The incumbent UI projection of A facts for this slice (A owns the numbers, this only shapes them). */
export function useUsageAnalyticsView(
  slice: UsageQueryResultSlice | null,
  query: UsageQuery,
  enabled = true,
): UsageBodyAnalyticsView | null {
  const accounting = useUsageAnalyticsAccounting(enabled ? slice?.accounting : undefined, query.timeZoneOffsetMinutes ?? 0);
  const language = getAppFormattingLocale();
  const key = `${query.metric}\u0000${query.costBasis}\u0000${query.timeZoneOffsetMinutes ?? 0}\u0000${language}`;
  const view = React.useMemo(() => {
    if (!accounting) return null;
    const metric = UsageAccountingMetricSchema.safeParse(query.metric);
    if (!metric.success) return null;
    const byKey = usageBodyProjections(accounting);
    const cached = byKey.get(key);
    if (cached !== null && typeof cached === 'object') return cached;
    const analytics = buildUsageAnalyticsViewModel(
      accounting,
      // The response already carries the admitted range; the legacy array filter is unused here.
      { period: 'all', metric: metric.data, costMode: query.costBasis, focus: null },
      query.timeZoneOffsetMinutes ?? 0,
    );
    // The admitted-response model supplies pageCost. Keep its lazy section getters intact:
    // spreading the model would evaluate every section before the body reads one.
    const built = Object.assign(analytics, { metric: metric.data }) as UsageBodyAnalyticsView;
    byKey.set(key, built);
    return built;
  }, [
    accounting,
    query.metric,
    query.costBasis,
    query.timeZoneOffsetMinutes,
    language,
  ]);
  // A later remount sees the latest admitted envelope. Let it share the same
  // retained model through the incumbent response cache as mounted readers do.
  if (view && slice?.accounting && slice.accounting !== accounting) {
    usageBodyProjections(slice.accounting).set(key, view);
  }
  return view;
}

/** Comparison bodies share the same admitted-response projection owner as current facts. */
export function useUsageComparisonCost(
  slice: UsageQueryResultSlice,
  costBasis: UsageQuery['costBasis'],
  selection: UsagePageCostProjection['selection'] | undefined,
  measure: 'total' | 'perMtok' = 'total',
): number | null {
  const accounting = useUsageAnalyticsAccounting(slice.comparison?.accounting);
  const kind = selection?.kind;
  const currency = selection?.currency;
  const mode = selection?.mode;
  const key = JSON.stringify(['comparison', costBasis, kind, currency, mode, measure]);
  const amount = React.useMemo(() => {
    if (!accounting || kind === undefined || currency === undefined) return null;
    // Selection objects can be replaced by an unrelated current-range revision;
    // only their monetary meaning affects this preceding-range projection.
    const byKey = usageBodyProjections(accounting);
    const cached = byKey.get(key);
    if (typeof cached === 'number' || cached === null) return cached;
    const projection = projectUsagePageCost(accounting, costBasis, { kind, currency, ...(mode === undefined ? {} : { mode }) });
    const amount = measure === 'perMtok' ? buildUsageCostPerMtok(projection) : projection.amountUsd;
    byKey.set(key, amount);
    return amount;
  }, [accounting, costBasis, kind, currency, mode, measure]);
  if (slice.comparison?.accounting && slice.comparison.accounting !== accounting) {
    usageBodyProjections(slice.comparison.accounting).set(key, amount);
  }
  return amount;
}

/**
 * A supported, visible result for a fact this query cannot answer yet. It says what is missing and
 * why; it never draws zero.
 */
/**
 * A first read that has not answered yet holds the body's room (see {@link UsageBodyReadingRoom}); after
 * {@link USAGE_READING_NOTE_AFTER_MS} a body still reading says so, once, in its own reserved line.
 */
export function UsageBodyReading(props: Readonly<{
  testID: string;
  shape?: UsageBodyReadingShape;
  /**
   * The reads this body waits on. After {@link USAGE_READING_NOTE_AFTER_MS} a body still reading says so, once,
   * in its own reserved line ("Still reading activity"), instead of holding a skeleton with no word indefinitely.
   */
  waitingOn?: Readonly<{ slice: UsageQueryResultSlice; sources: readonly string[] }>;
}>) {
  const note = useUsageReadingNote(props.waitingOn);
  const noteLine = props.waitingOn ? (
    <View testID={`${props.testID}.note`} style={{ minHeight: HAPPIER_FRESHNESS_LINE_METRICS.minHeightPx, justifyContent: 'center' }}>
      {note ? <SurfaceFreshnessLine testID={`${props.testID}.noteLine`} busy reason={note} /> : null}
    </View>
  ) : null;
  return <UsageBodyReadingRoom testID={props.testID} {...(props.shape ? { shape: props.shape } : {})} noteLine={noteLine} />;
}

/**
 * How long a first read may hold a bare skeleton before its body says what it is still reading. A skeleton
 * reads as "arriving" for a few seconds; past that, a silent one reads as stuck. The read itself is not cut.
 */
export const USAGE_READING_NOTE_AFTER_MS = 15_000;
/** Which of a body's reads are still outstanding, named by read family once the wait has run past its bound. */
function useUsageReadingNote(waitingOn: Readonly<{ slice: UsageQueryResultSlice; sources: readonly string[] }> | undefined): string | null {
  const [late, setLate] = React.useState(false);
  const waiting = waitingOn !== undefined;
  React.useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setLate(true), USAGE_READING_NOTE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  if (!late || !waitingOn) return null;
  const names = [...new Set(readUsageCoverageGaps(waitingOn.slice, waitingOn.sources)
    .filter(gap => gap.status === 'pending' || gap.status === 'not_loaded')
    .map(gap => usageSourceTitle(usagePageReadFamily(gap.source))))];
  return names.length ? t('usage.board.page.coveragePending', { sources: names.join(', ') }) : null;
}
/**
 * Accounting failed with no answer kept. Activity is read for the Sessions accounting names, so nothing that waits on it
 * can answer before Retry. A `denied` multi-Session total is the exception: Activity still asks for each Session.
 */
export function isUsageAccountingUnread(slice: Pick<UsageQueryResultSlice, 'accounting' | 'sources'>): boolean {
  return !slice.accounting && slice.sources.some(source => source.source === 'accounting' && source.status === 'error'
    && source.errorCode !== 'denied');
}

/** The reads that decide whether an empty body is waiting, unread or short of data. */
function usageReadWaitsOnAccounting(slice: Pick<UsageQueryResultSlice, 'accounting' | 'sources'>, source: string): boolean {
  return source === 'how_you_work' && isUsageAccountingUnread(slice);
}

function usageReadDependencies(slice: UsageQueryResultSlice, sources: readonly string[]): readonly string[] {
  return !sources.includes('accounting') && sources.some(source => usageReadWaitsOnAccounting(slice, source))
    ? [...sources, 'accounting'] : sources;
}

/** True while every read a body depends on is still outstanding (pending or not yet loaded). */
export function isUsageReadOutstanding(slice: UsageQueryResultSlice, sources: readonly string[]): boolean {
  const gaps = readUsageCoverageGaps(slice, usageReadDependencies(slice, sources));
  return gaps.length > 0 && gaps.every(gap => gap.status === 'pending' || gap.status === 'not_loaded');
}

const USAGE_ACCOUNTING_SOURCES = ['accounting'] as const;

/** Zero rows while a source is not read to its end: nothing was found yet, which is not a period without usage. */
export function isUsageNothingFoundYet(accounting: UsageQueryResultSlice['accounting']): boolean {
  return accounting?.totals.eventCount === 0 && accounting.coverage?.reasons.includes('incomplete_history') === true;
}

/** Nothing was ever recorded for this question: no event, no source and no reason, so nothing can be missing either. */
export function isUsageNothingToMiss(accounting: UsageQueryResultSlice['accounting']): boolean {
  return accounting?.totals.eventCount === 0 && accounting.coverage?.status === 'unknown'
    && accounting.coverage.sources.length === 0 && accounting.coverage.reasons.length === 0;
}

/** "No usage in this period" only once the usage read answered; until then the body is loading. */
export function UsageBodyNoUsage(props: Readonly<{
  slice: UsageQueryResultSlice;
  testID: string;
  onRetry: UsageRetryRead;
  /** The shape the body will take, so its first read holds that room. */
  readingShape?: React.ComponentProps<typeof UsageBodyReading>['shape'];
  /** The scene a card with room draws for its own empty period; the Usage page keeps every empty card to one line. */
  scene?: React.ComponentProps<typeof SurfaceStateCard>['scene'];
}>) {
  if (isUsageReadOutstanding(props.slice, ['accounting']))
    return <UsageBodyReading testID={`${props.testID}.loading`} waitingOn={{ slice: props.slice, sources: USAGE_ACCOUNTING_SOURCES }} {...(props.readingShape ? { shape: props.readingShape } : {})} />;
  if (!props.slice.accounting)
    return <UsageBodyReadFailed slice={props.slice} sources={USAGE_ACCOUNTING_SOURCES} testID={props.testID} onRetry={props.onRetry} />;
  return <UsageBodyNoUsageLine slice={props.slice} testID={props.testID} scene={props.scene} />;
}

/**
 * The settled "nothing recorded" line of an answered usage read. A body that keeps its drawing (the wide Daily chart's
 * flat days) lays it over that drawing (`replacesContent={false}`), so the card never stands wordless.
 */
export function UsageBodyNoUsageLine(props: Readonly<{
  slice: UsageQueryResultSlice;
  testID: string;
  replacesContent?: boolean;
  scene?: React.ComponentProps<typeof SurfaceStateCard>['scene'];
}>) {
  const onUsagePage = useUsageWidgetPageHasCoverageDetail();
  const unread = isUsageNothingFoundYet(props.slice.accounting);
  const titleKey: TranslationKeyNoParams = unread ? 'usage.board.page.nothingYetTitle' : 'usage.board.page.noUsageTitle';
  const reasonKey: TranslationKeyNoParams = unread ? 'usage.board.page.coverageReason_incomplete_history'
    : readUsageAppCallsEnvironmentIds(props.slice.shownQuery.sources) !== null ? 'usage.board.page.noAppCallsReason'
    : 'usage.board.page.noUsageReason';
  // The page already said "No usage in this period" and its next step: this card only holds its quiet line.
  if (useUsageWidgetPageNothingRecorded()) return <UsageBodyNothingYet testID={props.testID} />;
  if (props.scene && !onUsagePage) return <SurfaceStateCard testID={`${props.testID}.empty`} kind="empty" replacesContent scene={props.scene}
    title={t(titleKey)} reason={t(reasonKey)} />;
  return (
    <UsageBodyInsufficient
      testID={`${props.testID}.empty`}
      title={t(titleKey)}
      reason={t(reasonKey)}
      {...(props.replacesContent === false ? { replacesContent: false } : {})}
    />
  );
}

/**
 * A body on a Usage page whose period recorded nothing: the page header says the cause once, with Start a session
 * (`readUsagePageNothingRecorded`), so each card is one quiet line rather than the same sentence again (C first use).
 */
export function UsageBodyNothingYet(props: Readonly<{ testID: string }>) {
  return (
    <SurfaceStateCard
      testID={`${props.testID}.nothingYet`}
      kind="empty"
      layout="inline"
      size="line"
      replacesContent={false}
      title={t('usage.board.page.nothingYetTitle')}
    />
  );
}

/**
 * Whether a settled body has nothing to draw because one of its reads failed: what it would show is
 * unknown, never zero, so it says it was not read instead of its empty state. A read this Home's server is
 * too old for is its own fact (`readUsageSourceNeedsNewerServer`), not a failure.
 */
export function isUsageReadFailed(slice: UsageQueryResultSlice, requested: readonly string[]): boolean {
  const sources = usageReadDependencies(slice, requested);
  if (isUsageReadOutstanding(slice, sources)) return false;
  if (sources.includes('accounting') && !slice.accounting) return true;
  return readUsageCoverageGaps(slice, sources).some(gap => gap.status === 'error' && !needsNewerServer(gap));
}

/**
 * A body whose read failed. On the Usage page the header says a failed page read once, with its Retry, so
 * the body only says it was not read. Elsewhere (Home, a Project), or for the widget's own read, the
 * widget says the cause and offers Retry itself.
 */
export function UsageBodyReadFailed(props: Readonly<{
  testID: string;
  onRetry: UsageRetryRead;
}> & (Readonly<{ slice: UsageQueryResultSlice; sources: readonly string[] }>
  | Readonly<{ errorCode: string | undefined }>)) {
  const pageHasDetail = useUsageWidgetPageHasCoverageDetail();
  const resourceFailure = 'errorCode' in props;
  const gaps = resourceFailure ? [] : readUsageCoverageGaps(props.slice, usageReadDependencies(props.slice, props.sources));
  const failed = resourceFailure || gaps.some(gap => gap.status === 'error');
  const hidden = pageHasDetail && failed && !resourceFailure && usageCoverageLineMode(gaps, true) === 'hidden';
  const visibleGaps = pageHasDetail ? gaps.filter(gap => !isUsagePageReadSource(gap)) : gaps;
  const refusal = readUsageScopeRefusal(resourceFailure
    ? [{ source: 'accounting', status: 'error', errorCode: props.errorCode }] : visibleGaps);
  const canRetry = resourceFailure ? !refusal : visibleGaps.some(canRetryUsageCoverageFailure) || gaps.length === 0;
  const retry = useUsageRetryCommand(props.onRetry, !hidden && canRetry);
  // The header says the cause and its recovery once (a refusal included); every body it covers says the same quiet
  // line, never a blank card beside a sibling that says it (USAGE-DESIGN-PASS-57 #20).
  if (hidden) return <UsageBodyPageLine testID={`${props.testID}.notRead`} title={t('usage.board.page.notReadTitle')} />;
  return (
    <>
      {refusal && <UsageScopeRefusalLine testID={`${props.testID}.scopeRefused`} codes={refusal.codes} />}
      {(!refusal || canRetry) && <SurfaceStateCard
        testID={`${props.testID}.${resourceFailure ? 'error' : 'unavailable'}`}
        kind={failed ? 'error' : 'unavailable'}
        {...(pageHasDetail ? { layout: 'inline' as const, size: 'line' as const } : { replacesContent: true })}
        diagnosticCode={resourceFailure ? props.errorCode : undefined}
        title={t('usage.board.page.readFailedTitle')}
        reason={t('usage.board.page.readFailedReason')}
        {...(canRetry ? { action: { label: t('common.retry'), onPress: retry } } : {})}
      />}
    </>
  );
}

/**
 * A body on the Usage page whose state the page header already says with its detail and recovery: one quiet line in
 * the header's word ("Not read", "Partial"). It replaces the body, so the card fits the line rather than holding its
 * grid room around it.
 */
/**
 * A stat this query did not produce gets no slot: never a dash over "not measured yet" (82B B2, the owner's "one quiet
 * system"). Bodies list each candidate with `value: null` for an unknown and draw only what this keeps; a card left with
 * nothing collapses to its one dependency line.
 */
export type UsageStatCandidate<T extends Readonly<{ value: unknown }>> = Omit<T, 'value'> & Readonly<{ value: T['value'] | null }>;
export function usageKnownStats<T extends Readonly<{ value: unknown }>>(stats: readonly UsageStatCandidate<T>[]): T[] {
  return stats.filter(stat => stat.value !== null) as T[];
}

export function UsageBodyPageLine(props: Readonly<{ testID: string; title: string }>) {
  return <SurfaceStateCard testID={props.testID} kind="empty" layout="inline" size="line" replacesContent title={props.title} />;
}

export function UsageBodyInsufficient(
  props: Readonly<{
    title: string;
    reason?: string;
    testID: string;
    /** False for an insufficient sub-section beside admitted facts. */
    replacesContent?: boolean;
    action?: Readonly<{ label: string; onPress: (callerContext?: ActionExecutorContext) => void }>;
  }>,
) {
  // Not enough data (or a measured zero) is one quiet line at every footprint: a Usage card sits beside populated
  // cards, so it keeps its one-line hint and never draws the first-run scene (USAGE-DESIGN-PASS-57 fix 1). Replacing
  // the body, it still reports itself to the frame so the card holds a line's height; a sub-section beside admitted
  // facts also sits inline.
  const replacesContent = props.replacesContent !== false;
  const action = props.action;
  const commands = useCurrentUiContextLocalCommands(action ? [{ key: 'action', title: action.label,
    invoke: (_input, callerContext) => action.onPress(callerContext) }] : []);
  return (
    <SurfaceStateCard
      testID={props.testID}
      kind="empty"
      replacesContent={replacesContent}
      size="line"
      {...(replacesContent ? {} : { layout: 'inline' as const })}
      // The way forward follows its sentence and moves beneath the words once they take the row (a phone), never to
      // the right of a wrapped paragraph (USAGE-DESIGN-PASS-57 #14; happier-ui-craft "Phones recompose").
      {...(props.action ? { lineLayout: 'after' as const } : {})}
      title={props.title}
      {...(props.reason ? { reason: props.reason } : {})}
      {...(props.action
        ? {
            action: {
              label: props.action.label,
              onPress: () => { void commands.invoke('action'); },
            },
          }
        : {})}
    />
  );
}

const COVERAGE_REASON_KEYS = {
  missing_baseline: 'usage.board.page.coverageReason_missing_baseline',
  counter_discontinuity: 'usage.board.page.coverageReason_counter_discontinuity',
  ambiguous_overlap: 'usage.board.page.coverageReason_ambiguous_overlap',
  unattributed_model: 'usage.board.page.coverageReason_unattributed_model',
  unpriced_tokens: 'usage.board.page.coverageReason_unpriced_tokens',
  unknown_source: 'usage.board.page.coverageReason_unknown_source',
  incomplete_history: 'usage.board.page.coverageReason_incomplete_history',
  ranked_truncation: 'usage.board.page.coverageReason_ranked_truncation',
  unknown_token_categories: 'usage.board.page.coverageReason_unknown_token_categories',
} satisfies Record<UsageAnalyticsCoverage['reasons'][number], TranslationKeyNoParams>;

type UsageAccountingSlice = Pick<UsageQueryResultSlice, 'accounting' | 'requestedQuery'>;

/** The stated reasons that concern what is shown: a missing price is none while the shown cost is whole. */
function readShownCoverageReasons({ accounting, requestedQuery }: UsageAccountingSlice): UsageAnalyticsCoverage['reasons'] {
  const reasons = accounting?.coverage?.reasons ?? [];
  return reasons.includes('unpriced_tokens') && readUsageCostTotalBound(accounting, requestedQuery.costBasis) === 'exact'
    ? reasons.filter(reason => reason !== 'unpriced_tokens') : reasons;
}

function readAdmittedAccountingGap(slice: UsageAccountingSlice): 'partial' | 'unknown' | undefined {
  if (!slice.accounting) return undefined;
  const coverage = slice.accounting.coverage;
  if (!coverage) return 'unknown';
  if (coverage.status === 'unknown') return 'unknown';
  if (!coverage.range.complete || readShownCoverageReasons(slice).length > 0) return 'partial';
  return coverage.status === 'complete' || coverage.reasons.length > 0 ? undefined : 'partial';
}

/**
 * Whether counted usage is missing from the displayed total: the one decision behind the header's "Partial", "some
 * history is missing" and the number's "at least". Tokens without a price or a model leave the total itself whole.
 */
export function isUsageTotalMissingUsage(accounting: UsageQueryResultSlice['accounting']): boolean {
  const bound = readUsageCoverageTotalBound(accounting?.coverage, 'tokens');
  return bound === 'at_least' || bound === 'partial';
}

/** Under a headline that already says some history is missing (`gaps`), that reason isn't listed a second time. */
function usageAccountingCoverageReasons(slice: UsageAccountingSlice, gaps: readonly UsageCoverageStatus[] = []): string[] {
  const saysMissingHistory = usageCoverageHeadlineKey(gaps) === 'usage.board.page.coveragePartial';
  return [...new Set(readShownCoverageReasons(slice))].filter(reason => !saysMissingHistory || reason !== 'incomplete_history').map(reason => t(COVERAGE_REASON_KEYS[reason]));
}

/** Sources this body depends on that are not complete, worded once under the content. */
export function readUsageCoverageGaps(
  slice: UsageQueryResultSlice,
  sources: readonly string[],
): readonly UsageQuerySourceState[] {
  const accountingValue = sources.includes('accounting') ? slice.accounting : undefined;
  const accounting = accountingValue?.coverage;
  const dependent = new Set([...sources, ...(accounting?.sources.map(source => source.source) ?? [])]);
  const quotaRequested = sources.includes('quota');
  const gaps = readUsageSourceStates(slice, sources).filter(source => source.status !== 'available');
  // Comparison owns its source state beside its exact preceding query, rather
  // than in the slice's general source list. Consumers must see that same state.
  if (dependent.has('comparison') && slice.comparison && slice.comparison.source.status !== 'available')
    gaps.push(slice.comparison.source);
  // Head age alone does not describe history coverage. Keep a known history
  // gap visible without replacing pending reads or failures.
  if (quotaRequested && slice.quota?.some(read => read.history?.nextCursor != null
    || (read.pageFacts ? read.pageFacts.historyStatus !== 'complete'
      : read.unusedCapacity && read.unusedCapacity.historyStatus !== 'returned_page'))
    && !gaps.some(source => source.source === 'quota' && (source.status !== 'stale' || isUsageCoverageFailure(source)))) {
    const clocks = slice.quota.flatMap(read => read.current && wasConnectedServiceQuotaObserved(read.current)
      ? [read.current.fetchedAtMs] : []);
    gaps.push({ source: 'quota', status: 'partial', ...(clocks.length ? { asOfMs: Math.min(...clocks) } : {}) });
  }
  const accountingGap = accountingValue && readAdmittedAccountingGap(slice);
  if (accountingGap && !gaps.some(source => source.source === 'accounting')) {
    const asOfMs = accounting ? slice.sources.find(source => source.source === 'accounting')?.asOfMs : undefined;
    gaps.unshift({ source: 'accounting', status: accountingGap, ...(asOfMs === undefined ? {} : { asOfMs }) });
  }
  const unique = new Map<string, UsageQuerySourceState>();
  const severity = { available: 0, unsupported: 1, unknown: 2, stale: 3, partial: 4, not_loaded: 5, pending: 6, error: 7 };
  for (const gap of gaps) {
    const previous = unique.get(gap.source);
    if (!previous) { unique.set(gap.source, gap); continue; }
    const worst = severity[gap.status] > severity[previous.status] ? gap : previous;
    const dates = [previous.asOfMs, gap.asOfMs].filter((date): date is number => date !== undefined);
    unique.set(gap.source, { ...worst, ...(dates.length ? { asOfMs: Math.min(...dates) } : {}) });
  }
  return [...unique.values()];
}

type UsageCoverageStatus = Pick<UsageQuerySourceState, 'source' | 'status' | 'errorCode' | 'unreadSessions'>;

function isUsageWorkOffline(source: UsageQuerySourceState): boolean {
  return source.source === 'work' && source.errorCode === 'machine_offline';
}

/** A Work read that settled with evidence for part of the selection. */
function isUsageWorkSettledWithEvidence(source: UsageQuerySourceState): boolean {
  return source.source === 'work' && source.status === 'partial';
}

/**
 * Work statuses that carry a readable answer: read whole or in part, a pending replacement keeping the prior one, or
 * the prior one retained after a failed reread. Unsupported (outside a repository), failed and refused read no links.
 */
const USAGE_WORK_READABLE_STATUSES: ReadonlySet<UsageQuerySourceState['status']> = new Set(['available', 'partial', 'pending', 'stale']);

/** When the readable Work answer on screen was read: its own as-of, never accounting's (J-A35). */
export function readUsageWorkReadAsOfMs(slice: Pick<UsageQueryResultSlice, 'sources'>): number | null {
  const source = slice.sources.find(row => row.source === 'work');
  return source?.asOfMs !== undefined && USAGE_WORK_READABLE_STATUSES.has(source.status) ? source.asOfMs : null;
}

/** A settled Work answer whose Sessions failed retryably: partly read, so the header says so truly with its Retry. */
function readUsagePageWorkRetryable(slices: readonly Pick<UsageQueryResultSlice, 'sources'>[]): boolean {
  return slices.some(slice => slice.sources.some(source => isUsageWorkSettledWithEvidence(source) && canRetryUsageCoverageFailure(source)));
}

export function readUsagePageWorkOffline(slices: readonly Pick<UsageQueryResultSlice, 'sources'>[]): boolean {
  return slices.some(slice => slice.sources.some(source => isUsageWorkOffline(source) && !isUsageWorkSettledWithEvidence(source)));
}

function usageCoverageHeadlineKey(gaps: readonly UsageCoverageStatus[]) {
  return gaps.some(isUsageCoverageFailure) ? 'usage.board.page.coverageFailed' as const
    : gaps.some(gap => gap.status === 'partial') ? 'usage.board.page.coveragePartial' as const
      : gaps.some(gap => gap.status !== 'pending' && gap.status !== 'not_loaded') ? 'usage.board.sources.coverageUnknown' as const
        : 'usage.board.page.coveragePending' as const;
}

/** The headline names its sources, except the unknown-coverage line, which takes none. */
function formatUsageCoverageHeadline(gaps: readonly UsageCoverageStatus[], sources: string): string {
  const key = usageCoverageHeadlineKey(gaps);
  return key === 'usage.board.sources.coverageUnknown' ? t(key) : t(key, { sources });
}

/**
 * The one quiet clause a body's own line carries when its host has no Sources detail (Home, a Board): a read
 * still going or failed names its sources (a failure with its Retry); an incomplete read says only "Partial
 * history", never a paragraph of sources and reasons. The full wording is `usageCoverageDescription`.
 */
export function usageCoverageSummary(slice: UsageQueryResultSlice, sources: readonly string[], sharedLabel?: string): string {
  const gaps = readUsageCoverageGaps(slice, sources);
  const wholeTotalReason = readUsageWholeTotalReasons(slice, gaps)?.[0];
  if (wholeTotalReason !== undefined) return joinUsageCoverageLabels([sharedLabel, wholeTotalReason]);
  if (!gaps.some(needsNewerServer) && !gaps.some(isUsageWorkOffline)
    && usageCoverageHeadlineKey(gaps) === 'usage.board.page.coveragePartial') {
    return joinUsageCoverageLabels([sharedLabel, usagePartialHistoryLabel()]);
  }
  // An unknown read with a stated reason says that reason alone: "Coverage unknown" beside it, and a second reason
  // after it, said one thing three times on a Board card (C93-4).
  if (sources.includes('accounting') && gaps.every(gap => gap.status === 'unknown' && !isUsageWorkOffline(gap)
    && !isUsageQuotaOwnershipUnproven(gap) && !usageScopeRefusalCode(gap))) {
    const [reason] = usageAccountingCoverageReasons(slice);
    if (reason !== undefined) return joinUsageCoverageLabels([sharedLabel, reason]);
  }
  return formatUsageCoverageDescription(slice, sources, gaps, sharedLabel);
}

/** The reasons to say in place of "Partial" when they are the only gap and leave the counted total whole. */
function readUsageWholeTotalReasons(slice: UsageAccountingSlice, gaps: readonly UsageCoverageStatus[]): readonly string[] | undefined {
  if (gaps.some(gap => gap.source !== 'accounting' || gap.status !== 'partial') || isUsageTotalMissingUsage(slice.accounting)) return undefined;
  const reasons = usageAccountingCoverageReasons(slice);
  return reasons.length ? reasons : undefined;
}

/** "Partial history": the whole of what a body's quiet line says about an incomplete read. */
export function usagePartialHistoryLabel(): string {
  const text = t('usage.board.page.factIncomplete');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * What a wide window's history read says, once, in place of the partial-history fact it explains: the Sessions
 * not read yet with Read now, a running read's progress with Cancel, or the Sessions it couldn't read with Retry.
 * Nothing once every Session was read. `operation` is the history Action operation its control runs.
 */
export function describeUsageHistoryRead(state: UsageHistoryReadState | null): Readonly<{
  text: string;
  label: string;
  operation: 'read' | 'cancel';
  /** A settled read failed and can be retried, independently of the unread count. */
  failed: boolean;
}> | null {
  const operation = getUsageHistoryReadOperation(state);
  if (!state || !operation) return null;
  const { notRead, completed, failed } = state.progress;
  if (operation === 'cancel')
    return { text: t('usage.board.page.historyReading', { done: formatExactCount(completed), total: formatExactCount(completed + notRead) }), label: t('common.cancel'), operation: 'cancel', failed: false };
  if (operation === 'retry')
    return { text: failed > 0 ? t('usage.board.page.historyFailed', { count: formatExactCount(failed) })
      : t('usage.board.page.coverageFailed', { sources: usageSourceTitle('how_you_work') }),
      label: t('common.retry'), operation: 'read', failed: true };
  return { text: t('usage.board.page.historyNotRead', { count: formatExactCount(notRead) }), label: t('usage.board.page.historyReadNow'), operation: 'read', failed: false };
}

/**
 * A failed read this Home's server is too old to answer (a typed `update_required` for the server). It is not a
 * failure to retry: it is worded as needing a newer server and offers no Retry. Other components keep the
 * ordinary failure wording rather than being relabelled.
 */
function readUsageScopeRefusal(states: readonly UsageCoverageStatus[]) {
  const codes = new Set<NonNullable<ReturnType<typeof usageScopeRefusalCode>>>();
  let canChangePageScope = false;
  for (const state of states) {
    const code = usageScopeRefusalCode(state);
    if (!code) continue;
    codes.add(code);
    canChangePageScope ||= usagePageReadFamily(state.source) !== 'quota';
  }
  return codes.size ? { codes: [...codes], canChangePageScope } : null;
}

export function UsageScopeRefusalLine(props: Readonly<{
  testID: string;
  codes: readonly NonNullable<ReturnType<typeof usageScopeRefusalCode>>[];
  onChangeScope?: () => void;
}>) {
  return (
    <>
      <SurfaceFreshnessLine
        testID={props.testID}
        presentation="inline"
        tone="neutral"
        reason={t('usage.board.page.scopeReadRefused')}
        {...(props.onChangeScope ? { action: {
          label: t('usage.board.page.changeScope'),
          onPress: props.onChangeScope,
          testID: `${props.testID}.changeScope`,
        } } : {})}
      />
      <TechnicalDetailsDisclosure
        title={t('approvals.technicalDetails')}
        testID={`${props.testID}.technicalDetails`}
        lines={props.codes.map(code => ({ key: code, label: t('approvals.failureTechnicalLabels.causeCode'), value: code }))}
      />
    </>
  );
}

/** Coverage of the displayed accounting values. The replacement read has its own disclosure. */
export function usageAdmittedAccountingCoverage(slice: UsageAccountingSlice): Readonly<{ short: string; long: string }> | undefined {
  const status = readAdmittedAccountingGap(slice);
  if (!status) return undefined;
  const gaps = [{ source: 'accounting', status }];
  return {
    short: t('usage.board.charts.coveragePartialShort'),
    long: (readUsageWholeTotalReasons(slice, gaps) ?? [
      formatUsageCoverageHeadline(gaps, usageSourceTitle('accounting')),
      ...usageAccountingCoverageReasons(slice, gaps),
    ]).join(' · '),
  };
}

function joinUsageCoverageLabels(labels: readonly (string | undefined)[]): string {
  return [...new Set(labels)].filter(Boolean).join(' · ');
}

/** One wording owner for the page's Sources chooser and the failed or pending line. */
export function usageCoverageDescription(slice: UsageQueryResultSlice, sources: readonly string[], sharedLabel?: string): string {
  return formatUsageCoverageDescription(slice, sources, readUsageCoverageGaps(slice, sources), sharedLabel);
}

function formatUsageCoverageDescription(slice: UsageQueryResultSlice, sources: readonly string[],
  gaps: readonly UsageQuerySourceState[], sharedLabel?: string): string {
  if (!gaps.length) return sharedLabel ?? '';
  const wholeTotalReasons = readUsageWholeTotalReasons(slice, gaps);
  if (wholeTotalReasons) return joinUsageCoverageLabels([sharedLabel, ...wholeTotalReasons]);
  const nameGaps = (list: readonly UsageQuerySourceState[]) => [...new Set(list.map(gap => gap.status === 'unsupported'
    ? `${usageSourceTitle(gap.source)} (${t('usage.board.sources.unsupported')})` : usageSourceTitle(gap.source)))].join(', ');
  const newer = gaps.filter(needsNewerServer);
  const rest = gaps.filter(gap => !needsNewerServer(gap) && !isUsageWorkOffline(gap) && !isUsageQuotaOwnershipUnproven(gap) && !usageScopeRefusalCode(gap));
  const reasons = sources.includes('accounting')
    ? usageAccountingCoverageReasons(slice, rest) : [];
  const headline = usageCoverageHeadlineKey(rest);
  const coveredByHeadline = headline === 'usage.board.page.coveragePartial' && sharedLabel === usagePartialHistoryLabel();
  return joinUsageCoverageLabels([
    coveredByHeadline ? undefined : sharedLabel,
    ...(rest.length ? [formatUsageCoverageHeadline(rest, nameGaps(rest))] : []),
    ...(gaps.some(isUsageQuotaOwnershipUnproven) ? [t('connectedServices.errors.quotaOwnershipUnproven', {})] : []),
    ...(gaps.some(isUsageWorkOffline) ? [t('usage.board.page.workMachinesOffline')] : []),
    ...(newer.length ? [t('usage.board.page.coverageNeedsNewerServer', { sources: nameGaps(newer) })] : []),
    ...reasons,
  ]);
}

export type UsageCoverageLineMode = 'hidden' | 'failed' | 'detail';

/**
 * Coverage is said once per surface. On the Usage page the Sources chooser carries the one quiet dot
 * and its detail, and the page header says once what is still being read, so a body keeps a line only
 * for a failed read (with Retry). Hosts without those page indicators keep the full detail line.
 */
export function usageCoverageLineMode(gaps: readonly UsageCoverageStatus[], pageHasDetail: boolean): UsageCoverageLineMode {
  if (gaps.length === 0) return 'hidden';
  // A failed page read is said once by the page header; only a
  // widget's own failed read (a comparison, a pool selection) keeps its line beside the body.
  const ownFailure = gaps.some(gap => isUsageCoverageFailure(gap) && !isUsagePageReadSource(gap));
  if (gaps.some(isUsageCoverageFailure)) return pageHasDetail ? ownFailure ? 'failed' : 'hidden' : 'detail';
  return pageHasDetail ? 'hidden' : 'detail';
}

/** The page header's one "Still reading …" fact: every source any view's read still waits on, named once. */
const USAGE_PAGE_READ_SOURCES: ReadonlySet<string> = new Set(['accounting', 'quota', 'work', 'how_you_work']);

function isUsagePageReadSource(source: UsageCoverageStatus): boolean {
  return USAGE_PAGE_READ_SOURCES.has(usagePageReadFamily(source.source))
    || (source.source === 'how_you_work:transcripts' && usageScopeRefusalCode(source) !== null);
}

function readUsagePageFailures(slices: readonly Pick<UsageQueryResultSlice, 'sources'>[]): UsageQuerySourceState[] {
  return slices.flatMap(slice => slice.sources.filter(source => isUsageCoverageFailure(source) && isUsagePageReadSource(source)
    && !isUsageWorkSettledWithEvidence(source)));
}

/** Whether this Home's server is too old to answer one page read (`how_you_work`, `work`): a figure that read fills says so, not "not measured yet". */
export function readUsageSourceNeedsNewerServer(slice: Pick<UsageQueryResultSlice, 'sources'>, source: string): boolean {
  return slice.sources.some(gap => usagePageReadFamily(gap.source) === source && needsNewerServer(gap));
}

/** The page header's one "Reading … needs a newer server" fact: shared reads this Home's server is too old for. */
export function describeUsagePageNewerServerSources(slices: readonly Pick<UsageQueryResultSlice, 'sources'>[]): string | null {
  const names = [...new Set(slices.flatMap(slice => slice.sources
    .filter(source => isUsagePageReadSource(source) && needsNewerServer(source))
    .map(source => usageSourceTitle(usagePageReadFamily(source.source)))))];
  return names.length ? t('usage.board.page.coverageNeedsNewerServer', { sources: names.join(', ') }) : null;
}

/**
 * What a section with nothing it can do yet waits for (Pending messages before any allowance is read): it registers and
 * leaves, and the page header says each sentence once under Details (82D B8: one header status line). Off the page a
 * body says its own sentence. A card that stays on the page says its own sentence there too.
 */
export type UsagePageDependency = 'resetStartNoReading' | 'planValueUnattributed' | 'meter_window_attribution_unavailable';
export const UsagePageDependencyNoticeContext = React.createContext<((dependency: UsagePageDependency, cardId: string | null) => () => void) | null>(null);

/** The page assigns each qualified ownership cause to one eligible Limits placement. */
export const UsagePagePlanOwnershipNoticeContext = React.createContext<Readonly<{
  registerLimits(instanceId: string, sources: readonly string[]): () => void;
  leaderBySource: ReadonlyMap<string, string>;
}> | null>(null);

/** An allowance card's read that answered "no plan is connected": it shows that, so the page still has something to show. */
function isUsageNoPlansAnswer(slice: Pick<UsageQueryResultSlice, 'sources' | 'quota'>): boolean {
  return hasUsageNoPlansAnswer(slice.quota, slice.sources)
    && !slice.sources.some(source => source.source === 'accounting' && source.status === 'error');
}

/**
 * One notice for failed reads owned by the page. The same typed failures decide its
 * wording, recovery, and the time of any retained quota reading.
 */
export function readUsagePageFailure(
  slices: readonly Pick<UsageQueryResultSlice, 'sources' | 'howYouWork' | 'accounting' | 'quota'>[],
  ownershipShownInLimits?: Pick<ReadonlySet<string>, 'size' | 'has'>,
) {
  const failures = slices.flatMap(slice => {
    const failed = readUsagePageFailures([slice]);
    if (!ownershipShownInLimits?.size) return failed;
    // The batch's quota summary echoes the error of a qualified source in this slice.
    // When there are qualified ownership causes, they alone identify who is refused.
    const hasQualifiedOwnership = failed.some(source => source.source !== 'quota' && isUsageQuotaOwnershipUnproven(source));
    return failed.filter(source => !isUsageQuotaOwnershipUnproven(source)
      || (source.source === 'quota' ? !hasQualifiedOwnership : !ownershipShownInLimits.has(source.source)));
  });
  const scopeRefusal = readUsageScopeRefusal(failures);
  const eligible = failures.filter(canRetryUsageCoverageFailure);
  const retryable = eligible.filter(source => !isUsageQuotaOwnershipUnproven(source));
  const ownershipUnproven = failures.some(isUsageQuotaOwnershipUnproven);
  const reconnectRequired = failures.some(isUsageQuotaReconnectRequired);
  // A settled Work answer with Sessions that failed retryably is partly read: said as what arrived, never as an outage
  // (r226 #61), and the page's one Retry rereads it (ruling 11-25 00:15Z: the header is the one recovery surface).
  const workPartlyRead = readUsagePageWorkRetryable(slices);
  if (!scopeRefusal && !retryable.length && !ownershipUnproven && !reconnectRequired && !workPartlyRead) return null;
  // A failed accounting reread can still carry the retained answer. A pending sibling can still supply content. A How you
  // work answer beside unread accounting fills no card (its bodies read accounting first), so it keeps no card (USAGE 346 N1).
  const pageUnread = (retryable.length > 0 || reconnectRequired) && !scopeRefusal && !ownershipUnproven && !workPartlyRead
    && !slices.some(slice => slice.accounting !== undefined || isUsageNoPlansAnswer(slice) || slice.sources.some(source => isUsagePageReadSource(source)
      && (source.status === 'available' || source.status === 'partial' || source.status === 'stale' || source.status === 'pending')
      && !usageReadWaitsOnAccounting(slice, usagePageReadFamily(source.source))));
  const quiet = !ownershipUnproven && !reconnectRequired && retryable.every(source => source.source === 'work');
  const answeredQuota = new Set(slices.flatMap(slice => slice.sources.flatMap(source =>
    source.source !== 'quota' && usagePageReadFamily(source.source) === 'quota'
      && (source.status === 'available' || source.status === 'stale' || source.asOfMs !== undefined) ? [source.source] : [])));
  const unreadQuotaAccountCount = answeredQuota.size === 0 ? 0 : new Set(retryable.flatMap(source =>
    source.source !== 'quota' && usagePageReadFamily(source.source) === 'quota'
      && source.status === 'error' && !answeredQuota.has(source.source) ? [source.source] : [])).size;
  const families = new Set(retryable.map(source => usagePageReadFamily(source.source)));
  const names = [...families].map(source => usageSourceTitle(source)).join(', ');
  const witnessed = readUsagePageWitnessedNames(slices);
  const allowanceCount = unreadQuotaAccountCount > 0 ? t('usage.board.plans.capacityNotRead', { count: unreadQuotaAccountCount }) : null;
  const heading = allowanceCount ?? (families.size > 1 && !ownershipUnproven && !pageUnread ? t('usage.board.charts.coveragePartialShort') : null);
  // "Not available" only while nothing of Work is shown; a failed reread over retained links says what arrived.
  const nothingShown = retryable.every(source => source.status === 'error');
  const reason = [
    ...(allowanceCount && families.size === 1
      ? [allowanceCount]
      : names ? [quiet && nothingShown && !witnessed.length ? t('usage.board.page.workNotRead') : witnessed.length
      ? t('usage.board.page.coverageFailedWitnessed', { sources: names, witnessed: witnessed.join(', ') })
      : t('usage.board.page.coverageFailed', { sources: names })]
      : workPartlyRead ? [t('usage.board.page.coverageWitnessed', { sources: witnessed.join(', ') })] : []),
    ...(ownershipUnproven ? [t('connectedServices.errors.quotaOwnershipUnproven', {})] : []),
    ...(reconnectRequired ? [t('connectedServices.errors.quotaRefreshNoLogin')] : []),
  ].join(' · ');
  const quotaTimes = retryable.flatMap(source => usagePageReadFamily(source.source) === 'quota' && source.asOfMs !== undefined ? [source.asOfMs] : []);
  return { scopeRefusal, reason, heading, quiet, pageUnread, unreadQuotaAccountCount, retryable: eligible.length > 0 || workPartlyRead, retainedQuotaAsOfMs: quotaTimes.length ? Math.min(...quotaTimes) : null };
}

/**
 * The page header's one partial fact: a page read that settled with only some Sessions' evidence (the rest
 * refused or unreadable) shows what it witnessed, said here once. Partial usage history is a different
 * cause, carried by the Sources chooser's coverage detail.
 */
function readUsagePageWitnessedNames(slices: readonly Pick<UsageQueryResultSlice, 'sources' | 'howYouWork'>[]): string[] {
  return [...new Set(slices.flatMap(slice => slice.sources
    .filter(source => {
      if (isUsageWorkSettledWithEvidence(source)) return source.unreadSessions !== undefined;
      // A quiet activity reread keeps its witnessed subset visible.
      return source.source === 'how_you_work' && (source.status === 'partial'
        || source.status === 'pending' && source.asOfMs !== undefined && slice.howYouWork?.detailStatus === 'partial');
    })
    .map(source => usageSourceTitle(source.source))))];
}

/** Said alone only when no page read failed; otherwise the failed fact carries it. */
export function describeUsagePagePartialSources(slices: readonly Pick<UsageQueryResultSlice, 'sources' | 'howYouWork'>[]): readonly string[] | null {
  const names = readUsagePageWitnessedNames(slices);
  if (!names.length || readUsagePageFailures(slices).some(source => !isUsageQuotaOwnershipUnproven(source)
    && canRetryUsageCoverageFailure(source)) || readUsagePageWorkRetryable(slices)) return null;
  return names.map(source => t('usage.board.page.coverageWitnessed', { sources: source }));
}

export function readUsagePageFreshness(slices: readonly Pick<UsageQueryResultSlice, 'sources' | 'quota' | 'accounting'>[]) {
  let hasAccounting = false;
  let accountingAsOf: number | null = null;
  let retainedAccountingReadAtMs: number | null = null;
  let olderSource: { source: string; asOfMs: number } | null = null;
  let quotaAsOf: number | null = null;
  let workAsOf: number | null = null;
  for (const slice of slices) {
    hasAccounting ||= slice.accounting !== undefined;
    for (const source of slice.sources) {
      if (source.source === 'accounting' && source.status !== 'not_loaded') {
        hasAccounting = true;
        const readAtMs = readUsageAccountingReadAtMs(slice);
        if (readAtMs !== undefined) {
          accountingAsOf = accountingAsOf === null ? readAtMs : Math.max(accountingAsOf, readAtMs);
          if (slice.accounting && (source.status === 'error' || source.status === 'stale')) {
            retainedAccountingReadAtMs = retainedAccountingReadAtMs === null ? readAtMs : Math.min(retainedAccountingReadAtMs, readAtMs);
          }
          if (slice.accounting && source.asOfMs !== undefined && (olderSource === null || source.asOfMs < olderSource.asOfMs)
            && isUsageObservationFromEarlierDay(source.asOfMs, readAtMs)) {
            olderSource = readUsageOldestAccountingObservation(slice.accounting) ?? olderSource;
          }
        }
      } else if (source.source === 'work' && source.asOfMs !== undefined && USAGE_WORK_READABLE_STATUSES.has(source.status)) {
        workAsOf = workAsOf === null ? source.asOfMs : Math.min(workAsOf, source.asOfMs);
      } else if ((source.source === 'quota' || source.source.startsWith('quota:')) && source.asOfMs !== undefined) {
        quotaAsOf = quotaAsOf === null ? source.asOfMs : Math.max(quotaAsOf, source.asOfMs);
      }
    }
    // A refresh can retain individual account facts before its qualified source
    // rows arrive. The aggregate quota date deliberately remains conservative.
    for (const read of slice.quota ?? []) {
      if (read.current && wasConnectedServiceQuotaObserved(read.current)) {
        quotaAsOf = quotaAsOf === null ? read.current.fetchedAtMs : Math.max(quotaAsOf, read.current.fetchedAtMs);
      }
    }
  }
  // A usage event does not reread Work: links read in an earlier minute than the accounting shown are named apart in
  // Details, so the page's one date never claims them (J-A35). The ledger total says their own time.
  if (hasAccounting && accountingAsOf !== null && workAsOf !== null && Math.floor(workAsOf / 60_000) < Math.floor(accountingAsOf / 60_000)
    && (olderSource === null || workAsOf < olderSource.asOfMs)) olderSource = { source: 'work', asOfMs: workAsOf };
  // Only a successful accounting read dates an accounting page. Older reads
  // and source observations remain separate facts for its Details.
  return { asOfMs: hasAccounting ? accountingAsOf : quotaAsOf, retainedAccountingReadAtMs, olderSource };
}

export function describeUsagePagePendingSources(slices: readonly Pick<UsageQueryResultSlice, 'sources' | 'accounting'>[]): string | null {
  // Only the page's shared reads; a widget's own read (a pool selection) is said by that widget.
  const names = [...new Set(slices.flatMap(slice => slice.sources
    // Not loaded also describes intentionally undemanded private evidence.
    // Only its producer's pending state establishes that a read is in flight.
    .filter(source => source.status === 'pending' && !isWidgetResourceQuietRefresh(source.asOfMs !== undefined
      || source.source === 'accounting' && slice.accounting !== undefined))
    // A sibling can already supply the aggregate quota while this account is still being read.
    // Keep qualified identity at the Resource; the shared header names its read family only once.
    .map(source => source.source.startsWith('quota:') ? 'quota' : source.source)
    .filter(source => USAGE_PAGE_READ_SOURCES.has(source))
    .map(source => usageSourceTitle(source))))];
  return names.length ? t('usage.board.page.coveragePending', { sources: names.join(', ') }) : null;
}

export function UsageCoverageLine(
  props: Readonly<{
    slice: UsageQueryResultSlice;
    sources: readonly string[];
    onRetry?: UsageRetryRead;
    testID: string;
  }>,
) {
  const pageHasDetail = useUsageWidgetPageHasCoverageDetail();
  const allGaps = readUsageCoverageGaps(props.slice, props.sources);
  const mode = usageCoverageLineMode(allGaps, pageHasDetail);
  const visibleGaps = mode === 'failed'
    ? allGaps.filter(gap => isUsageCoverageFailure(gap) && !isUsagePageReadSource(gap)) : allGaps;
  const refusal = readUsageScopeRefusal(visibleGaps);
  const gaps = visibleGaps.filter(gap => !usageScopeRefusalCode(gap));
  const failed = gaps.some(gap => isUsageCoverageFailure(gap) && !needsNewerServer(gap));
  const canRetry = gaps.some(canRetryUsageCoverageFailure) && !!props.onRetry;
  const retry = useUsageRetryCommand((callerContext, options) => props.onRetry?.(callerContext, options), mode !== 'hidden' && canRetry);
  if (mode === 'hidden') return null;
  // On a page only local failures are here. Shared sources have their recovery in the page notice.
  const reason = mode === 'failed'
    ? t('usage.board.page.coverageFailed', { sources: [...new Set(gaps.map(gap => usageSourceTitle(gap.source)))].join(', ') })
    : usageCoverageSummary(props.slice, props.sources);
  const pending = gaps.every(
    (gap) => gap.status === 'pending' || gap.status === 'not_loaded',
  );
  const asOf = gaps.reduce<number | null>(
    (oldest, gap) =>
      gap.asOfMs === undefined
        ? oldest
        : oldest === null
          ? gap.asOfMs
          : Math.min(oldest, gap.asOfMs),
    null,
  );
  return (
    <>
      {refusal && <UsageScopeRefusalLine testID={gaps.length ? `${props.testID}.scopeRefused` : props.testID} codes={refusal.codes} />}
      {gaps.length > 0 && <SurfaceFreshnessLine
        testID={props.testID}
        busy={pending}
        tone={failed ? 'warning' : 'neutral'}
        reason={[...(asOf === null ? [] : [t('usage.board.page.oldestSourceUpdate', { time: formatUsageObservedAt(asOf) })]), reason].join(' · ')}
        {...(canRetry ? { action: { label: t('common.retry'), onPress: retry } } : {})}
      />}
    </>
  );
}

/** The empty aggregate's additive zero cannot establish a total when coverage is unknown: nothing witnessed the period. */
export function isUsagePeriodUnwitnessed(accounting: UsageQueryResultSlice['accounting']): boolean {
  return accounting?.totals.eventCount === 0 && accounting.coverage?.status === 'unknown';
}

/** An unwitnessed period has no figure. Say whether its read is pending, failed, or found nothing. */
export function UsageBodyUnwitnessed(props: Readonly<{ slice: UsageQueryResultSlice; sources: readonly string[];
  onRetry: UsageRetryRead; testID: string }>) {
  const pageHasDetail = useUsageWidgetPageHasCoverageDetail();
  if (isUsageReadOutstanding(props.slice, props.sources)) {
    return <SurfaceFreshnessLine testID={`${props.testID}.loading`} busy reason={t('usage.board.page.loading')} />;
  }
  if (readUsageCoverageGaps(props.slice, props.sources).some(isUsageCoverageFailure)) {
    return <UsageBodyReadFailed {...props} />;
  }
  if (pageHasDetail) return <UsageBodyNothingYet testID={props.testID} />;
  if (isUsageNothingToMiss(props.slice.accounting)) {
    return <UsageBodyPageLine testID={props.testID} title={t('usage.board.page.noUsageTitle')} />;
  }
  if (isUsageNothingFoundYet(props.slice.accounting)) {
    return <UsageBodyNoUsageLine slice={props.slice} testID={props.testID} />;
  }
  return <UsageBodyInsufficient title={t('usage.board.page.nothingYetTitle')}
    reason={usageCoverageSummary(props.slice, props.sources)} testID={props.testID} />;
}

/** A card's one quiet closing note (a qualifier said once for every figure above it, never under each). */
export function UsageBodyNote(props: Readonly<{ children: string; testID?: string }>) {
    return <Text style={noteStyles.note} testID={props.testID}>{props.children}</Text>;
}

const noteStyles = StyleSheet.create((theme) => ({
    note: { ...Typography.variant('meta'), color: theme.colors.text.tertiary },
}));

/** The Agent's catalog mark, standing on its own (no tile), in ink. */
export function UsageAgentMark(props: Readonly<{ agentId: string; serverId: string | null; size?: number; ground?: React.ComponentProps<typeof AgentCatalogIdentityIcon>['ground'] }>) {
    const entry = React.useMemo(() => { try { return resolveAgentCatalogProjection(props.agentId, { enabledAgentIds: [] }); } catch { return null; } }, [props.agentId]);
    if (!entry) return null;
    return <AgentCatalogIdentityIcon entry={entry} machineId={null} serverId={props.serverId} current={false}
        size={props.size ?? ICON_SIZE.sm} ground={props.ground} />;
}

/** A list leads with its largest rows; a long tail stays one press away (the shared plugin-ui owner). */
export const leadingUsageRows = leadHappierListRows;


/**
 * The one footer under a led list (Projections, Breakdowns, Session value, How you work): the shared plugin-ui
 * overflow footer with Usage's words, plus the page's local command. `unlisted` is what the list cannot show
 * ("+10 windows not reported"), said once beside the toggle. Draws nothing when there is nothing to fold or report.
 * Its toggle is always "Show all · N": a partial list says what is missing through `unlisted`, never through a
 * second word for the same control ("Show available" beside a chart's "Show all", acceptance 11-21 #17).
 */
export function UsageShowAllRows(props: Readonly<{
  label: string; total: number; hidden: number; expanded: boolean; onToggle: () => void;
  unlisted?: string | null; testID: string;
}>) {
  const theme = useUsagePluginTheme();
  const toggle = useUsageDisclosureCommand(props.label, props.expanded, props.onToggle, props.hidden > 0 || props.expanded);
  return (
    <HappierListOverflowFooter theme={theme} label={props.label} total={props.total} hidden={props.hidden}
      expanded={props.expanded} onToggle={toggle} unlisted={props.unlisted ?? null}
      labels={{ showAll: t('usage.showAll'), showLess: t('usage.showLess') }}
      testID={props.testID} />
  );
}
