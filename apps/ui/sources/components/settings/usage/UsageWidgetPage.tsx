import * as React from 'react';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { UsageAccountingMetricSchema } from '@happier-dev/protocol/inputs/usageQuery';
import { readUsageAuthorityRefusalCode, type UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  flattenWidgetLayoutWidgetsV1,
} from '@happier-dev/protocol/widgets';
import { HAPPIER_FRESHNESS_LINE_METRICS, HAPPIER_PAGE_METRICS, HAPPIER_PAGE_TEXT } from '@happier-dev/plugin-ui/presentation';
import { HomeReachabilityGate, useFailureExplainedByUnreachableHome } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { PluginUiScrollActivityProvider } from '@happier-dev/plugin-ui/advanced';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { CurrentUiContextCommandsProvider, type CurrentUiContextCommandInvocation } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import {
  PageHeader,
  type PageHeaderMetaFact,
} from '@/components/ui/layout/PageHeader';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import { useDeviceType } from '@/utils/platform/responsive';
import { SurfaceFreshnessLine, SurfaceFreshnessOnSheetProvider } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import type { IconName } from '@/components/ui/icons/Icon';
import { useAppShellPluginUiProjectionModel } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useWidgetInstanceDescriptors } from '@/components/widgets/surface/useWidgetInstanceDescriptor';
import { readWidgetDescriptor, resolveWidgetInstanceTitle } from '@/components/widgets/widgetCatalog';
import { WidgetArea } from '@/components/widgets/area/WidgetArea';
import { createScrollViewNearViewportTracker } from '@/components/widgets/nearViewport';
import { WidgetAreaPresetLine } from '@/components/widgets/area/WidgetAreaPresetLine';
import {
  useWidgetAreaLayout,
  type WidgetAreaPort,
} from '@/components/widgets/area/useWidgetAreaLayout';
import { widgetProvidedContext, type WidgetSurfaceContext } from '@/components/widgets/surface/widgetSurfaceSetup';
import {
  WidgetAreaLayoutBar,
  type WidgetAreaLayoutLabels,
} from '@/components/widgets/area/WidgetAreaLayoutBar';
import { useCorePageWidgetAreaLayoutBar } from '@/components/widgets/area/useCorePageWidgetAreaLayoutBar';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { formatUsageObservedAt, isUsageObservationFromEarlierDay } from '@/sync/domains/usage/usageCalendarPresentation';
import { t } from '@/text';
import { usageCostBasisLabel } from '@/sync/domains/usage/resolveUsageCostModeLabel';
import { UsageFilterBar, usageTokensCostMetricOptions } from './UsageFilterBar';
import { useNoPlanConnected } from './widgets/usageBodyHeightMemory';
import { omitUsagePlanDependentPlacements, readUsagePagePlansFold, readUsageOutcomesPlacementAbsence, readUsagePlanFitPlacementAbsence, readUsageWorkFlowPlacementAbsence, usagePagePlacementAbsenceReason, type UsagePageCardRef, type UsagePagePlacementAbsence } from './widgets/plans/usagePlansPagePlacements';
import { readUsagePlansClockBoundaries, useUsagePlansNowMs } from './widgets/plans/useUsagePlans';
import { readUsageChartAgentIds, UsageAgentColorProvider, useUsageAgentSeriesColor } from './usageAccent';
import { SessionRouteHydrationPublication } from '@/hooks/session/useHydrateSessionForRoute';
import type { SessionRouteHydrationState } from '@/sync/domains/session/sessionRouteHydrationState';
import { isUsageScopeFilterNarrowed, clearedUsageScope, USAGE_SCOPE_CLEAR_COMMAND, USAGE_SCOPE_FILTER_ALL, USAGE_SESSION_CLEAR_COMMAND, useUsageWidgetPageFilters, type UsageWidgetPageFilter } from './useUsageWidgetPageFilters';
import { useUsageAppEnvironments } from './useUsageAppEnvironments';
import { readUsageAppCallsEnvironmentIds } from '@/sync/domains/usage/usageAppCallsSource';
import { UsageAppsNothingRecorded } from './UsageAppsNothingRecorded';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { UsageDrillProvider, useUsagePageDrill } from './usageDrill';
import { SessionRetentionNotice } from '@/components/sessions/info/SessionRetentionNotice';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';
import {
  USAGE_SESSION_WIDGET_PRESET_ID,
  USAGE_WIDGET_PRESET_IDS,
  type UsageWidgetPresetId,
} from './usageWidgetPresets';
import { UsageWidgetPageAuthorityContext } from './widgets/usageWidgetPageContext';
import { useUsageWidgetAreaBinding } from './useUsageWidgetAreaBinding';
import { resolveUsagePresetLine } from './usagePresetLine';
import {
  usePublishUsageWidgetPageContext,
  useUsageWidgetPageContext,
  type UsageWidgetPageContextState,
} from './useUsageWidgetPageContext';
import {
  buildUsageWidgetPageInventoryQuery,
  type UsageWidgetPageInitialFilters,
  type UsageWidgetQueryOverrides,
} from './usageWidgetPageContext';
import { readUsageWidgetMetricPaths, usageWidgetMetricBindings } from './usageWidgetMetric';
import {
  UsageWidgetBatchProvider,
  isUsageQueryWidget,
  useUsageWidgetPageRetry,
  readUsagePageNothingRecorded,
  useUsageWidgetBatchSelection,
  useUsageWidgetPlacementSelection,
  type UsageWidgetPlacementRead,
  useUsageWidgetBatchInventorySelection,
  useUsageWidgetBatchCostBasis,
  useUsageWidgetBatchHistory,
} from './widgets/usageWidgetBatch';
import { useOpenNewSession } from '@/components/sessions/new/navigation/newSessionEntry';
import type { UsagePageHistoryFact } from './useUsageWidgetPageContext';
import { describeUsagePageNewerServerSources, describeUsagePagePartialSources, describeUsagePagePendingSources, isUsageNothingFoundYet, isUsageNothingToMiss, isUsageTotalMissingUsage, readUsageCoverageGaps, readUsagePageFailure, readUsagePageFreshness, readUsagePageWorkOffline, UsagePageCaptionHost, usageQuerySingleSession, USAGE_COST_BASIS_CHIP_WIDGETS, UsagePagePlanOwnershipNoticeContext, UsagePageDependencyNoticeContext, type UsagePageDependency, UsageScopeRefusalLine, UsageSessionPageHost, usageAdmittedAccountingCoverage, usageSourceTitle, useUsageSessionRecipient } from './widgets/usageBodyKit';
import { readUsagePageWorkCauses, readUsageWorkPlacementAllocationReasons, usageWorkAllocationReasonLabel, usageWorkCauseLabel, type UsageWorkUnallocatedReason } from './widgets/usageWorkPresentation';

const PRESET_ICON: Readonly<Record<UsageWidgetPresetId, IconName>> = {
  overview: 'squares-four',
  costs: 'currency-dollar',
  work: 'git-pull-request',
  usage: 'list-bullets',
  plans: 'speedometer',
  coach: 'sparkle',
  'how-you-work': 'clock',
  sources: 'stack',
  agents: 'robot',
  recap: 'calendar',
};
const PRESET_NAME_KEYS = {
  overview: 'usage.presets.overview',
  costs: 'usage.presets.costs',
  work: 'usage.presets.work',
  usage: 'usage.presets.usage',
  plans: 'usage.presets.plans',
  coach: 'usage.presets.coach',
  'how-you-work': 'usage.presets.how-you-work',
  sources: 'usage.presets.sources',
  agents: 'usage.presets.agents',
  recap: 'usage.presets.recap',
} as const satisfies Record<UsageWidgetPresetId, string>;
export type UsageWidgetPageProps = Readonly<{
  /** Supplied only by the Session route after its own scope/hydration admission. */
  sessionId?: string;
  sessionRouteHydration?: SessionRouteHydrationState;
  /** Null represents a qualified destination whose Account is currently unavailable. */
  authority?: ServerAccountScopeLifetime | null;
  initialFilters?: UsageWidgetPageInitialFilters;
  onFiltersChange?: (filters: UsageWidgetPageInitialFilters) => void;
  contentBottomInset?: number;
  /** The route records the selected view so a reload reopens it; the area stays the selection owner. */
  onLayoutChange?: (layoutId: string) => void;
}>;

/**
 * The Usage page (lab `d2top`/`d2views`/`d2filter`): one personal core-page widget area with eight
 * host views and the viewer's own, the page's filter bar, and every widget reading one batched
 * `usage.query`. Layout, selection, Reset/Undo and views belong to the area owner.
 */
export function UsageWidgetPage(
  props: UsageWidgetPageProps,
): React.ReactElement {
  const scrollRef = React.useRef<ScrollView | null>(null);
  const [scrollTracker] = React.useState(() => createScrollViewNearViewportTracker(scrollRef, false, { initialViewportHeight: 0 }));
  const activeAuthority = useActiveServerAccountScopeLifetime(props.authority === undefined);
  const authority = props.authority === undefined ? activeAuthority : props.authority;
  const page = useUsageWidgetPageContext({
    authority,
    initialFilters: props.initialFilters,
    sessionId: props.sessionId,
    onFiltersChange: props.onFiltersChange,
  });
  const names = React.useMemo(
    () =>
      Object.fromEntries(
        USAGE_WIDGET_PRESET_IDS.map((id) => [id, t(PRESET_NAME_KEYS[id])]),
      ) as Record<UsageWidgetPresetId, string>,
    [],
  );
  const binding = useUsageWidgetAreaBinding({
    serverId: authority?.scope.serverId ?? '',
    authority: props.authority,
    providedContext: page.providedContext,
    queryOverrides: page.queryOverrides,
    sessionId: props.sessionId,
    names,
    initialLayoutId: page.initialLayoutId,
    onLayoutChange: props.onLayoutChange,
  });
  // Usage is a dashboard's card grid, so it takes the page's dashboard column: the filter bar holds one
  // row beside the sidebar at 1440 and the two-column groups keep their room at 1920+ (lab d2views, wgusage-CD).
  const wideColumn = useLayoutMaxWidth('dashboard');
  const contentMaxWidth = React.useMemo(() => ({ maxWidth: wideColumn }), [wideColumn]);
  return (
    <PluginSurfaceFocusEligibilityProvider
      active
      currentUiContextActive
    >
      <CurrentUiContextCommandsProvider authority={authority} active={page.isCurrent}>
      <PluginUiScrollActivityProvider tracker={scrollTracker}>
      <ScrollView
        ref={scrollRef}
        onScroll={scrollTracker.onScroll}
        onLayout={scrollTracker.onLayout}
        onContentSizeChange={scrollTracker.onContentSizeChange}
        scrollEventThrottle={16}
        style={styles.screen}
        contentContainerStyle={[
          styles.content,
          props.contentBottomInset
            ? { paddingBottom: 32 + props.contentBottomInset }
            : null,
        ]}
        testID="usage-page"
      >
        <View style={[styles.column, contentMaxWidth]}>
            {binding.port ? (
              <UsagePageDocument
                port={binding.port}
                context={binding.context}
                binding={binding}
                page={page}
                names={names}
                sessionId={props.sessionId}
                sessionRouteHydration={props.sessionRouteHydration}
                authority={authority}
                qualifiedAuthority={props.authority}
              />
            ) : (
              <>
                {props.sessionRouteHydration && <SessionRouteHydrationPublication hydration={props.sessionRouteHydration} />}
                <UsagePageHeader facts={readUsagePageFacts([], false).facts} retry={null} />
                <WidgetArea
                  port={null}
                  context={binding.context}
                  geometry="grid"
                  title={t('usage.board.page.title')}
                  surfaceName={t('usage.board.page.title')}
                  testID="usage-area"
                />
              </>
            )}
        </View>
      </ScrollView>
      </PluginUiScrollActivityProvider>
      </CurrentUiContextCommandsProvider>
    </PluginSurfaceFocusEligibilityProvider>
  );
}

type UsageAreaBinding = ReturnType<typeof useUsageWidgetAreaBinding>;

type UsagePageDocumentProps = Readonly<{
    port: WidgetAreaPort;
    context: WidgetSurfaceContext & Readonly<{ queryOverrides: UsageWidgetQueryOverrides }>;
    binding: UsageAreaBinding;
    page: UsageWidgetPageContextState;
    names: Readonly<Record<UsageWidgetPresetId, string>>;
    sessionId?: string;
    sessionRouteHydration?: SessionRouteHydrationState;
    authority: ServerAccountScopeLifetime | null;
    qualifiedAuthority?: ServerAccountScopeLifetime | null;
}>;

function UsagePageDocument(props: UsagePageDocumentProps) {
  const layout = useWidgetAreaLayout(props.port, props.context);
  const admittedContext = layout.state.status === 'ready' ? layout.state.context : null;
  const admittedQuery = React.useMemo(() => admittedContext
    ? buildUsageWidgetPageInventoryQuery(admittedContext.queryOverrides, widgetProvidedContext(admittedContext))
    : undefined, [admittedContext]);
  const inventoryQuery = props.sessionId === undefined ? admittedQuery : undefined;
  const readyItems = layout.state.status === 'ready' ? layout.state.items : null;
  // Folded frames leave the visible cohort. The reads behind their fold can stay admitted.
  const [placementOmissions, setPlacementOmissions] = React.useState<Readonly<{
    items: typeof readyItems;
    omitted: readonly string[];
    retained: ReadonlySet<string>;
  }> | null>(null);
  const omissions = placementOmissions?.items === readyItems ? placementOmissions : null;
  const queryWidgetIds = React.useMemo(() => {
    const omitted = new Set(omissions?.omitted);
    return readyItems ? flattenWidgetLayoutWidgetsV1(readyItems)
      .filter(row => row.instance.definition.kind === 'builtin' && isUsageQueryWidget(row.instance.definition.id) && !omitted.has(row.instance.id))
      .map(row => row.instance.id) : undefined;
  }, [readyItems, omissions]);
  const setOmittedWidgets = React.useCallback((omitted: readonly string[], retained: readonly string[]) => {
    setPlacementOmissions(previous => {
      // Before anything is published, nothing is omitted: an empty list then changes nothing.
      const current = previous?.items === readyItems ? previous : null;
      return sameStrictJsonValue(current?.omitted ?? [], omitted) && (current?.retained.size ?? 0) === retained.length
        && retained.every(id => current?.retained.has(id)) ? previous
        : { items: readyItems, omitted, retained: new Set(retained) };
    });
  }, [readyItems]);
  const inventoryOnly = queryWidgetIds?.length === 0;
  // The pending context still renders the admitted layout. Its cached batch must
  // not consume the new selection's caller before that context is admitted.
  const callerContext = admittedContext === props.context ? props.page.callerContext : undefined;
  const queryOverrides = admittedContext?.queryOverrides ?? props.context.queryOverrides;
  const { visitMetric } = props.page;
  const clauses = React.useMemo(() => visitMetric === undefined ? queryOverrides : { ...queryOverrides, metric: visitMetric },
    [queryOverrides, visitMetric]);
  return <UsageWidgetBatchProvider page authority={props.qualifiedAuthority} enabled={layout.state.status === 'ready'} clauses={clauses} inventoryQuery={inventoryQuery} inventoryOnly={inventoryOnly} callerContext={callerContext} callerQuery={callerContext ? props.page.callerQuery : undefined}
    queryWidgetIds={queryWidgetIds} retainedWidgetIds={omissions?.retained}>
    {/* The route's Session is the host fact bodies read; a widget's Session pin is not (J-B58). */}
    <UsageWidgetPageAuthorityContext.Provider value={props.authority}>
      <UsageSessionPageHost value={props.sessionId ?? null}><UsagePageDocumentContent {...props} layout={layout} admittedPeriod={admittedQuery?.period}
        onOmittedWidgets={setOmittedWidgets} /></UsageSessionPageHost>
    </UsageWidgetPageAuthorityContext.Provider>
  </UsageWidgetBatchProvider>;
}

function UsagePageDocumentContent(props: UsagePageDocumentProps & Readonly<{
  layout: ReturnType<typeof useWidgetAreaLayout>;
  admittedPeriod?: UsageWidgetPageContextState['scope']['period'];
  /** The shown view's omitted frames and the admitted queries that still supply those decisions. */
  onOmittedWidgets: (ids: readonly string[], retained: readonly string[]) => void;
}>) {
  const { binding, page } = props;
  const layout = props.layout;
  const inventory = useUsageWidgetBatchInventorySelection(readUsagePageInventory, sameStrictJsonValue, { includeUnread: true });
  const sharedReading = props.sessionId === undefined ? inventory.reading : undefined;
  const needsFilterFallback = !inventory.answered;
  const appsShown = readUsageAppCallsEnvironmentIds(page.scope.sources) !== null;
  const ready = layout.state.status === 'ready' ? layout.state : null;
  const items = ready?.items;
  const rows = React.useMemo(() => items ? flattenWidgetLayoutWidgetsV1(items) : [], [items]);
  const instances = React.useMemo(() => rows.map(row => row.instance), [rows]);
  const basisSaid = rows.some(row => row.instance.definition.kind === 'builtin' && USAGE_COST_BASIS_CHIP_WIDGETS.has(row.instance.definition.id));
  const [limitsSources, setLimitsSources] = React.useState<ReadonlyMap<string, readonly string[]>>(() => new Map());
  const registerLimits = React.useCallback((instanceId: string, sources: readonly string[]) => {
    setLimitsSources(current => sameStrictJsonValue(current.get(instanceId) ?? null, sources) ? current : new Map(current).set(instanceId, sources));
    return () => setLimitsSources(current => {
      if (current.get(instanceId) !== sources) return current;
      const next = new Map(current);
      next.delete(instanceId);
      return next;
    });
  }, []);
  // Read layout order here so mount order and viewport changes cannot pick a different leader.
  const leaderBySource = React.useMemo(() => {
    const leaders = new Map<string, string>();
    if (limitsSources.size > 0) {
      for (const { id } of instances) {
        for (const source of limitsSources.get(id) ?? []) {
          if (!leaders.has(source)) leaders.set(source, id);
        }
      }
    }
    return leaders;
  }, [instances, limitsSources]);
  const planOwnershipNotice = React.useMemo(() => ({ registerLimits, leaderBySource }), [registerLimits, leaderBySource]);
  // Cards whose measure needs read Happier sessions say so once, as the view's one line (81 R4).
  const [dependencies, setDependencies] = React.useState<ReadonlyMap<string, readonly UsagePageDependency[]>>(() => new Map());
  const registerDependency = React.useCallback((dependency: UsagePageDependency, cardId: string | null) => {
    if (cardId === null) return () => {};
    setDependencies(current => new Map(current).set(cardId, [...current.get(cardId) ?? [], dependency]));
    return () => setDependencies(current => {
      const next = new Map(current);
      const remaining = current.get(cardId)?.filter(value => value !== dependency) ?? [];
      if (remaining.length) next.set(cardId, remaining);
      else next.delete(cardId);
      return next;
    });
  }, []);
  const selectPageFacts = React.useCallback((slices: readonly UsageQueryResultSlice[], visible: readonly UsageQueryResultSlice[]) =>
    readUsagePageFacts(slices, needsFilterFallback, leaderBySource, appsShown, visible),
  [needsFilterFallback, leaderBySource, appsShown]);
  const pageRead = useUsageWidgetBatchSelection(selectPageFacts, sameUsagePageFacts);
  // With no plan connected, Limits says so once with its connect scene; the cards that depend on a plan leave the view
  // instead of standing as title-only cards (82 follow-up). Only a settled fact skips them, and only beside a Limits that
  // keeps reading the quota the fact comes from. A settled answer holds while the batch re-plans without the left cards.
  // With plans but no paced window, Projections folds into Limits the same way (82B B3).
  const holdsLimits = rows.some(row => row.instance.definition.kind === 'builtin' && row.instance.definition.id === 'usage_capacity');
  const costsView = ready?.preset?.id === 'costs';
  const selectPlanBoundaries = React.useCallback((slices: readonly UsageQueryResultSlice[]) =>
    holdsLimits || costsView ? slices.flatMap(readUsagePlansClockBoundaries) : [], [holdsLimits, costsView]);
  const planBoundaries = useUsageWidgetBatchSelection(selectPlanBoundaries, sameStrictJsonValue);
  const plansNowMs = useUsagePlansNowMs(planBoundaries, holdsLimits || costsView);
  const selectPlansFold = React.useCallback((slices: readonly UsageQueryResultSlice[]) =>
    holdsLimits ? readUsagePagePlansFold(props.sessionId === undefined ? slices
      : slices.filter(slice => {
        const session = slice.shownQuery.session;
        return Array.isArray(session) ? session.length === 1 && session[0] === props.sessionId : session === props.sessionId;
      }),
    plansNowMs) : 'unknown', [holdsLimits, plansNowMs, props.sessionId]);
  const plansReading = useUsageWidgetBatchSelection(selectPlansFold, Object.is);
  const [settledPlansFold, setPlansFold] = React.useState<Readonly<{
    authority: ServerAccountScopeLifetime | null;
    sessionId: string | undefined;
    answer: Exclude<typeof plansReading, 'unknown'>;
  }> | null>(null);
  const heldPlansFold = settledPlansFold?.authority === props.authority && settledPlansFold.sessionId === props.sessionId
    ? settledPlansFold.answer : null;
  if (ready?.context === props.context && plansReading !== 'unknown' && plansReading !== heldPlansFold) {
    setPlansFold({ authority: props.authority, sessionId: props.sessionId, answer: plansReading });
  }
  // Until that answer, the Profile already says whether any plan is connected: without one no card opens a place to
  // give up again. A Session's plan can be its Team's, which the Profile does not know, so its page waits.
  const noPlanConnected = useNoPlanConnected(props.authority?.scope.accountId ?? null)
    && props.sessionId === undefined && page.scope.session === null;
  const plansFold = heldPlansFold ?? (noPlanConnected ? 'noPlans' : 'keep');
  const phone = useDeviceType() === 'phone';
  const selectPlacementDetails = React.useCallback((read: UsageWidgetPlacementRead) => {
    const absent: UsagePagePlacementAbsence[] = [];
    const allocations = new Map<UsageWorkUnallocatedReason, UsagePageDetailReason>();
    for (const { instance } of rows) {
      const admitted = read(instance.id);
      if (!admitted) continue;
      if (admitted.slice) {
        for (const reason of readUsageWorkPlacementAllocationReasons(admitted.slice)) {
          if (!allocations.has(reason)) allocations.set(reason, { card: instance, reason: usageWorkAllocationReasonLabel(reason) });
        }
      }
      if (instance.definition.kind !== 'builtin') continue;
      const reason = instance.definition.id === 'usage_outcomes'
        ? readUsageOutcomesPlacementAbsence(admitted.slice, admitted.style === 'shipped')
        : instance.definition.id === 'usage_project_ledger' && admitted.style === 'workFlow'
          ? readUsageWorkFlowPlacementAbsence(admitted.slice, phone)
        : instance.definition.id === 'usage_plan_fit' && costsView && admitted.slice
          ? readUsagePlanFitPlacementAbsence(admitted.slice, plansNowMs) : null;
      if (reason) absent.push({ card: instance, reason });
    }
    return { absent, allocationDetails: [...allocations.values()] };
  }, [rows, costsView, plansNowMs, phone]);
  const { absent, allocationDetails } = useUsageWidgetPlacementSelection(selectPlacementDetails, sameStrictJsonValue);
  const shownLayout = React.useMemo(() => {
    if (layout.state.status !== 'ready' || (absent.length === 0 && (plansFold === 'keep' || !holdsLimits))) return layout;
    const items = omitUsagePlanDependentPlacements(layout.state.items, holdsLimits ? plansFold : 'keep', absent);
    return flattenWidgetLayoutWidgetsV1(items).length === rows.length ? layout : { ...layout, state: { ...layout.state, items } };
  }, [plansFold, holdsLimits, layout, rows.length, absent]);
  const omittedIds = React.useMemo(() => {
    if (shownLayout === layout || shownLayout.state.status !== 'ready') return [];
    const shownIds = new Set(flattenWidgetLayoutWidgetsV1(shownLayout.state.items).map(row => row.instance.id));
    return rows.filter(row => !shownIds.has(row.instance.id)).map(row => row.instance.id);
  }, [shownLayout, layout, rows]);
  const foldedProjections = React.useMemo(() => holdsLimits && plansFold === 'noProjection'
    ? instances.filter(card => card.definition.kind === 'builtin' && card.definition.id === 'usage_projections')
    : [], [holdsLimits, plansFold, instances]);
  const { onOmittedWidgets } = props;
  React.useLayoutEffect(() => {
    // Limits alone can show a pace from the current snapshot. Keep the history read that folded Projections.
    onOmittedWidgets(omittedIds, [...absent.map(entry => entry.card.id), ...foldedProjections.map(card => card.id)]);
  }, [onOmittedWidgets, omittedIds, absent, foldedProjections]);
  const dependencyReasons = React.useMemo((): readonly UsagePageDetailReason[] => [
    ...allocationDetails,
    ...instances.flatMap(card => (dependencies.get(card.id) ?? [])
      .map(dependency => ({ card, reason: usagePageDependencyReason(dependency) }))),
    ...foldedProjections.map(card => ({ card, reason: t('usage.board.plans.projectionsNoneConnected') })),
    ...absent.flatMap(({ card, reason: absence }) => {
      const reason = usagePagePlacementAbsenceReason(absence);
      return reason ? [{ card, reason }] : [];
    }),
  ], [instances, dependencies, absent, foldedProjections, allocationDetails]);
  const { facts, agentIds: resultAgents } = pageRead;
  const outcomesOwnUnreachable = absent.some(({ reason }) => typeof reason !== 'string' && reason.kind === 'unreachable');
  const filterSlices = React.useMemo(() => pageRead.filterFallback ?? [], [pageRead.filterFallback]);
  const session = props.sessionId !== undefined;
  const presets = React.useMemo(() => session ? [{ id: USAGE_SESSION_WIDGET_PRESET_ID, name: t('usage.sessionUsage') }]
    : USAGE_WIDGET_PRESET_IDS.map(id => ({ id, name: props.names[id] })), [session, props.names]);
  const publishedLayoutSelection = React.useRef<((layoutId: string, callerContext?: ActionExecutorContext) => Promise<boolean>) | null>(null);
  const selectPublishedLayout = React.useCallback((layoutId: string, callerContext?: ActionExecutorContext) => {
    if (!props.authority?.isCurrent()) return Promise.resolve(false);
    return publishedLayoutSelection.current?.(layoutId, callerContext) ?? Promise.resolve(false);
  }, [props.authority]);
  const bar = useCorePageWidgetAreaLayoutBar({
    binding,
    area: layout,
    presets,
    newLayoutBody: t('usage.board.page.newViewBody'),
    newLayoutConfirmText: t('usage.board.page.newViewCreate'),
    selectLayout: selectPublishedLayout,
  });
  const selectedLayoutId = bar.selectedId;
  // The bar owner retains known views and supplies stock presets while inventory is pending or failed.
  const tabs = bar.layouts;
  const tabViews = React.useMemo(
    () =>
      tabs.map((tab) => ({
        id: tab.id,
        name: tab.name,
        isPreset: tab.isPreset,
        edited: tab.edited,
        icon:
          tab.isPreset && tab.id in PRESET_ICON
            ? PRESET_ICON[tab.id as UsageWidgetPresetId]
            : ('squares-four' as IconName),
      })),
    [tabs],
  );

  // Without a visit lens, the toolbar reflects the displayed placements’ saved choices.
  const projection = useAppShellPluginUiProjectionModel();
  const candidates = React.useMemo(() => instances.flatMap(instance => {
    const candidate = readWidgetDescriptor(projection, instance.definition);
    return candidate ? [candidate] : [];
  }), [instances, projection]);
  const descriptors = useWidgetInstanceDescriptors(props.authority?.scope ?? null, instances, candidates);
  const metricWidgets = React.useMemo(() => rows.flatMap(({ instance }, index) => {
    const paths = readUsageWidgetMetricPaths(instance, descriptors[index] ?? null);
    return paths.length ? [{ instance, paths }] : [];
  }), [descriptors, rows]);
  // The Tokens | Cost lens belongs to a view whose widgets read one of them; a view whose widgets all measure something
  // else (How you work reads busy time) has no lens to offer, so the control would sit with nothing selected (review 77B V4).
  const lensApplies = page.visitMetric !== undefined || metricWidgets.some(({ instance, paths }) => paths.some(path => {
    const binding = instance.bindings[path];
    return UsageAccountingMetricSchema.safeParse(binding?.kind === 'value' ? binding.value : 'tokens').success;
  }));
  const selectMetric = ready && lensApplies ? page.setVisitMetric : undefined;
  // Built-in Usage reads already get the visit clause through the shared batch. Other cards get it at launch.
  const visitMetricBindings = React.useMemo(() => {
    if (page.visitMetric === undefined) return undefined;
    const metric = page.visitMetric;
    return new Map(metricWidgets.flatMap(({ instance, paths }) => instance.definition.kind === 'builtin'
      ? [] : [[instance.id, usageWidgetMetricBindings(paths, metric)] as const]));
  }, [metricWidgets, page.visitMetric]);
  // The lens shows the one Tokens/Cost measure its widgets read; a widget on another measure (How you work's busy time)
  // is outside the lens and never leaves it with nothing selected (lab u3how-A: Tokens; review 77B V4).
  const widgetMetric = React.useMemo(() => {
    const metrics = new Set(metricWidgets.flatMap(({ instance, paths }) => paths.flatMap(path => {
      const binding = instance.bindings[path];
      const metric = UsageAccountingMetricSchema.safeParse(binding?.kind === 'value' ? binding.value : 'tokens');
      return metric.success ? [metric.data] : [];
    })));
    return metrics.size === 1 ? [...metrics][0]! : null;
  }, [metricWidgets]);
  const metric = page.visitMetric ?? widgetMetric;
  // Cost bases are named by the displayed accounting reads; until they answer (or fail) the toolbar holds the chip's
  // room. The choices' owner decides both, so the row never drops before its choices arrive (Plans at 1440: −40, +40).
  const costBasis = useUsageWidgetBatchCostBasis();
  const costBasisOptions = costBasis.options;
  const resolvedCostBasisLabel = costBasis.resolvedKind === null ? undefined
    : usageCostBasisLabel(costBasis.resolvedKind, costBasis.appCalls);
  // The toolbar's second row is held from first paint too: until the layout answers, the widgets it follows are unknown.
  const layoutLoading = layout.state.status === 'loading';
  // Once the layout is known, every widget that reads accounting counts, not only Tokens/Cost: Sources' Coverage
  // and Unpriced do too, and their chip arriving with the first read pushed a phone page down a line (N4).
  const costBasisPending = ready !== null ? costBasis.pending : layoutLoading;
  const publishedLayouts = React.useMemo(() => tabs.map((tab) => ({ id: tab.id, name: tab.name })), [tabs]);
  const [sourcesOpen, setSourcesOpen] = React.useState(false);
  const { environments: appEnvironments, retry: retryAppEnvironments, retrying: retryingAppEnvironments } = useUsageAppEnvironments(
    props.sessionId === undefined ? props.authority ?? null : null,
    sourcesOpen || appsShown,
  );
  const scopeFilters = useUsageWidgetPageFilters(page, filterSlices, props.sessionId !== undefined, props.authority?.scope.serverId ?? '',
    appEnvironments);
  const setPageScope = page.setScope;
  // A Session link onto the account page narrows it to that Session until the person widens it again; the Session's own
  // page is scoped by its route and offers no way out of it.
  const linkedSession = props.sessionId === undefined && page.scope.session !== null;
  const filterCommands = React.useMemo(() => [...scopeFilters.flatMap(filter => filter.options.map(option => ({
    field: filter.field,
    id: option.id,
    title: `${filter.title}: ${option.label}`,
    invoke: (context?: ActionExecutorContext) => filter.select(option.id, context),
  }))),
    // Clear is one more scope choice: one write back to every default, published while a scope narrows the page.
    ...(scopeFilters.some(isUsageScopeFilterNarrowed) ? [{ ...USAGE_SCOPE_CLEAR_COMMAND, title: t('usage.board.page.clearFiltersLabel'),
      invoke: (context?: ActionExecutorContext) => setPageScope(clearedUsageScope(), context) }] : []),
    // Every Session again, as the scope choices word their All rows ("Sessions: All sessions"); the period stays.
    ...(linkedSession ? [{ ...USAGE_SESSION_CLEAR_COMMAND, title: `${t('usage.board.page.dimensionSession')}: ${t('usage.board.page.filterAllOf',
      { what: t('usage.board.page.dimensionSession').toLocaleLowerCase() })}`,
      invoke: (context?: ActionExecutorContext) => setPageScope({ session: null }, context) }] : []),
  ], [scopeFilters, setPageScope, linkedSession]);
  const pageReadRetry = useUsageWidgetPageRetry();
  const serverId = props.authority?.scope.serverId;
  const homeIds = React.useMemo(() => serverId ? [serverId] : [], [serverId]);
  const homeUnavailable = useFailureExplainedByUnreachableHome(homeIds);
  const historyRead = useUsageWidgetBatchHistory(props.admittedPeriod, props.sessionId);
  const { publication, selectLayout, selectVisitMetric, selectPeriod, selectCostBasis, selectFilter, retryRead, retryLayouts, history } = usePublishUsageWidgetPageContext({
    page,
    authority: props.authority,
    sessionRouteHydration: props.sessionRouteHydration,
    layoutId: selectedLayoutId,
    layouts: publishedLayouts,
    costBasisOptions,
    filterCommands,
    selectMetric,
    selectLayout: binding.selectLayout,
    retryRead: (facts.failure?.retryable || sharedReading?.failure?.retryable) && pageReadRetry ? pageReadRetry : undefined,
    retryLayouts: homeUnavailable ? undefined : bar.readFailure?.retry,
    history: historyRead,
  });
  const layoutsFailed = !homeUnavailable && bar.readFailure !== undefined;
  const layoutsFact = React.useMemo(() => layoutsFailed ? { retry: () => { void retryLayouts(); } } : null, [layoutsFailed, retryLayouts]);
  // The bar precedes publication because that publication consumes its acknowledged inventory.
  React.useLayoutEffect(() => { publishedLayoutSelection.current = selectLayout; }, [selectLayout]);
  // Toolbar and chart intents borrow the published command, not a second setter path.
  const admittedFilters = React.useMemo(() => scopeFilters.map(filter => ({
    ...filter, select: (id: string, context?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation) => selectFilter(filter.field, id, context, invocation),
  })), [scopeFilters, selectFilter]);
  const clearScope = React.useCallback((context?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation) => {
    void selectFilter(USAGE_SCOPE_CLEAR_COMMAND.field, USAGE_SCOPE_CLEAR_COMMAND.id, context, invocation);
  }, [selectFilter]);
  const clearSession = React.useCallback((context?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation) => {
    void selectFilter(USAGE_SESSION_CLEAR_COMMAND.field, USAGE_SESSION_CLEAR_COMMAND.id, context, invocation);
  }, [selectFilter]);
  const drill = useUsagePageDrill(scopeFilters, selectFilter, session ? undefined : selectPublishedLayout);
  const agentFilterOptions = scopeFilters.find(filter => filter.field === 'agents')?.options;
  const { theme } = useUnistyles();
  const agentPopulation = React.useMemo(() => [
    ...resultAgents, ...(agentFilterOptions ?? []).filter(option => option.id !== USAGE_SCOPE_FILTER_ALL).map(option => option.id),
  ], [resultAgents, agentFilterOptions]);
  const agentColor = useUsageAgentSeriesColor(theme, agentPopulation);

  const selected = tabs.find((tab) => tab.id === selectedLayoutId) ?? null;
  // Drawn on first paint from the view list's local edited fact, so the line never arrives late and pushes the widgets.
  const presetLine = resolveUsagePresetLine(ready ? { preset: ready.preset ?? null, surface: ready.surface } : null, selected, props.port.surface);
  const viewName = selected?.name ?? null;
  // The area's items take every area prop; an unchanged view keeps the same dashboard copy.
  const dashboard = React.useMemo(() => ({
    addLabel: t('usage.board.page.addWidget'),
    emptyTitle: t('usage.board.page.emptyView'),
    addTitle: t('usage.board.page.addTo', { view: viewName ?? t('usage.board.page.title') }),
    homeLineAbove: true as const,
  }), [viewName]);
  const labels = React.useMemo(
    (): WidgetAreaLayoutLabels => ({
      list: t('usage.board.page.viewsLabel'),
      current: (name) => `${t('usage.board.page.viewsLabel')}: ${name}`,
      create: t('usage.board.page.newView'),
      createEllipsis: t('usage.board.page.newView'),
      actions: (name) => t('usage.board.page.viewActions', { name }),
      rename: t('usage.board.page.renameView'),
      moveBefore: (name) => t('usage.board.page.moveViewBefore', { name }),
      moveAfter: (name) => t('usage.board.page.moveViewAfter', { name }),
      delete: t('usage.board.page.deleteView'),
      deleteLabel: t('usage.board.page.deleteView'),
    }),
    [],
  );
  const changeMetric = selectMetric || layoutLoading ? selectVisitMetric : null;
  const metricOptions = React.useMemo(() => usageTokensCostMetricOptions(), []);
  const openScopeFilter = React.useRef<((field: UsageWidgetPageFilter['field']) => void) | null>(null);
  const canChangeScope = facts.failure?.scopeRefusal?.canChangePageScope && !page.scope.session;
  const scopeToChange = canChangeScope
    ? admittedFilters.find(filter => filter.selected.length > 0) ?? admittedFilters.find(filter => filter.options.length > 1)
    : undefined;
  const changeScopeField = scopeToChange?.field;
  const changeScope = React.useCallback(() => {
    if (changeScopeField) openScopeFilter.current?.(changeScopeField);
  }, [changeScopeField]);
  const filterBar = React.useMemo(() => <UsageFilterBar
    period={page.scope.period}
    timeZoneOffsetMinutes={page.queryOverrides.timeZoneOffsetMinutes}
    costBasis={page.scope.costBasis}
    resolvedCostBasisLabel={resolvedCostBasisLabel}
    coverageIncomplete={facts.coverageIncomplete}
    scopeFilters={admittedFilters}
    openScopeFilter={openScopeFilter}
    onSourcesOpenChange={setSourcesOpen}
    retryAppEnvironments={retryAppEnvironments}
    retryingAppEnvironments={retryingAppEnvironments}
    onClearScope={clearScope}
    onClearSession={linkedSession ? clearSession : undefined}
    onPeriodChange={selectPeriod}
    onCostBasisChange={selectCostBasis}
    costBasisOptions={costBasisOptions}
    costBasisPending={costBasisPending}
    metricOptions={metricOptions}
    metric={metric}
    metricPending={layoutLoading}
    onMetricChange={changeMetric}
    // One Session is read over its whole life: a period choice would only cut it short.
    showPeriod={props.sessionId === undefined}
    testID="usage-filters"
  />, [page.scope.period, page.queryOverrides.timeZoneOffsetMinutes, page.scope.costBasis, resolvedCostBasisLabel, facts.coverageIncomplete, admittedFilters, clearScope, selectPeriod, selectCostBasis, costBasisOptions,
    costBasisPending, metricOptions, metric, layoutLoading, changeMetric, props.sessionId, linkedSession, clearSession, retryAppEnvironments, retryingAppEnvironments]);

  // Your apps recorded nothing in the period: the scene says it once, in the cards' place.
  const appsNothing = appsShown && facts.nothingRecorded && !facts.nothingFoundYet;
  // Nothing of the page arrived (the failure owner's `pageUnread`): one Error state with Retry stands in the cards'
  // place, never a "Not read" in every card (USAGE-VISUAL-80B P1). The cards stay mounted and reading behind it.
  const pageUnread = !appsNothing && facts.failure?.pageUnread === true;
  const cardsWithdrawn = appsNothing || pageUnread;
  // The selected document and the named-view inventory settle independently.
  return (
    <UsageAgentColorProvider value={agentColor}>
      {publication}
      <UsagePageHeader facts={facts} sharedReading={sharedReading} retry={pageReadRetry ? retryRead : null} history={history}
        historyRefusal={readUsageAuthorityRefusalCode(historyRead.state?.errorCode)}
        appsShown={appsShown} pageUnread={pageUnread} dependencies={cardsWithdrawn ? NO_PAGE_DEPENDENCIES : dependencyReasons}
        homeUnavailable={homeUnavailable} outcomesOwnUnreachable={outcomesOwnUnreachable} phone={phone} onChangeScope={changeScopeField ? changeScope : undefined}
        layouts={layoutsFact} {...(props.sessionId
          ? { sessionId: props.sessionId, serverId } : {})} />
      {/* One Session is one view: the Account's named views (Plans, Sources…) mean nothing here. A phone chooses a
          view through the bar's folded picker, which also names the current one (USAGE-ACCEPT 1122 #30: without it the
          other views were unreachable); arranging (+ and ⋯: create, rename, reorder, delete) stays desktop work (D23). */}
      {session ? null : <WidgetAreaLayoutBar
        layouts={tabViews}
        selectedId={selectedLayoutId}
        onSelect={bar.onSelect}
        onCreate={phone ? null : bar.create}
        actions={phone ? null : bar.personalActions}
        // A failed views read is said once by the page header; the bar keeps the built-in views meanwhile.
        labels={labels}
        // The page header already says "Usage": when the views fold into one chooser it is a section-level name, never a
        // second page title under the first (USAGE-ACCEPT 1118 #16).
        heading="section"
        testID="usage-views"
      />}
      {filterBar}
      {presetLine ? (
        <View style={styles.textLine}>
          <WidgetAreaPresetLine
            preset={presetLine.preset}
            surface={presetLine.surface}
            presetActions={binding}
            testID="usage-area.preset"
          />
        </View>
      ) : null}
      {appsNothing ? <UsageAppsNothingRecorded /> : null}
      {pageUnread && !homeUnavailable ? <SurfaceStateCard testID="usage-page.unread" kind="error" title={t('usage.board.page.readFailedTitle')}
        reason={[t('usage.board.page.readFailedReason'), layoutsFact ? t('usage.board.page.viewsReadFailed') : null]
          .filter(Boolean).join(' · ')}
        {...(pageReadRetry && facts.failure?.retryable ? { action: { label: t('common.retry'), onPress: retryRead,
          testID: 'usage-page.unread.retry' } } : {})} /> : null}
      {/* Behind the scene the cards stay mounted and reading: their reads are what decide `nothingRecorded`, so the
          page shows them again as soon as a call is recorded. Hidden, they say nothing to the eye or the reader. */}
      <View testID="usage-page.cards" style={cardsWithdrawn ? styles.cardsWithdrawn : undefined}
        accessibilityElementsHidden={cardsWithdrawn} importantForAccessibility={cardsWithdrawn ? 'no-hide-descendants' : 'auto'}>
        <UsageDrillProvider value={drill}>
          {/* The filter bar says the period and the lens once; cards reading the same ones don't repeat them. The admitted
              period, which the cards read, decides it: a period change in flight never flashes their captions back. */}
          <UsagePageCaptionHost layoutId={ready?.preset?.id ?? null} allowance={page.allowance}
            period={props.sessionId === undefined ? props.admittedPeriod ?? page.scope.period : null}
            session={props.sessionId === undefined ? usageQuerySingleSession({ session: page.scope.session }) : null} metric={lensApplies ? metric : null} basisSaid={basisSaid}
            costBasisKind={costBasisOptions.length >= 2 ? costBasis.resolvedKind : null}>
          <UsagePagePlanOwnershipNoticeContext.Provider value={planOwnershipNotice}>
          <UsagePageDependencyNoticeContext.Provider value={registerDependency}>
            <WidgetArea
              port={props.port}
              context={props.context}
              layout={shownLayout}
              bodyInputOverrides={visitMetricBindings}
              geometry="grid"
              title={selected?.name ?? t('usage.board.page.title')}
              surfaceName={selected?.name ?? t('usage.board.page.title')}
              dashboard={dashboard}
              testID="usage-area"
            />
          </UsagePageDependencyNoticeContext.Provider>
          </UsagePagePlanOwnershipNoticeContext.Provider>
          </UsagePageCaptionHost>
        </UsageDrillProvider>
      </View>
    </UsageAgentColorProvider>
  );
}

type UsagePageDetailReason = Readonly<{ card: UsagePageCardRef; reason: string }>;
const NO_PAGE_DEPENDENCIES: readonly UsagePageDetailReason[] = [];

/** What each registered dependency needs, said once under the header's Details. */
function usagePageDependencyReason(dependency: UsagePageDependency): string {
  switch (dependency) {
    case 'resetStartNoReading': return t('usage.board.plans.resetStartNoReading');
    case 'planValueUnattributed': return t('usage.board.plans.attributionNote');
    case 'meter_window_attribution_unavailable': return t('usage.board.plans.pooledValueMissingWitness');
  }
}

/** Select only facts rendered by page chrome; widget evidence stays with its body. */
function readUsagePageFacts(
  slices: readonly UsageQueryResultSlice[],
  needsFilterFallback: boolean,
  leaderBySource?: ReadonlyMap<string, string>,
  appsShown = false,
  visible = slices,
) {
  const reading = readUsagePageReading(slices, visible, leaderBySource, appsShown);
  return {
    // Until unfiltered inventory answers, keep the existing displayed-result choices.
    filterFallback: needsFilterFallback ? slices : null,
    agentIds: readUsageChartAgentIds(slices),
    facts: { ...reading, workCauses: readUsagePageWorkCauses(slices),
      // A read in flight is not a gap, and neither is one a card never asks for (Limits reads only allowances): the
      // filter's amber dot waits for an answer that is short, and keeps it while that answer is read again (USAGE-DESIGN-326 D7).
      coverageIncomplete: reading.historyReasons.length > 0 || slices.some(slice => readUsageCoverageGaps(slice, ['accounting'])
        .some(gap => !(gap.status === 'unknown' && isUsageNothingToMiss(slice.accounting)) && gap.status !== 'pending' && gap.status !== 'not_loaded' && gap.status !== 'unsupported')) },
  };
}

function readUsagePageReading(slices: readonly UsageQueryResultSlice[], visible = slices,
  leaderBySource?: ReadonlyMap<string, string>, appsShown = false) {
  const accounting = slices.find(slice => slice.accounting)?.accounting;
  const freshness = accounting ? readUsagePageFreshness(slices) : null;
  const observedAt = freshness?.asOfMs ?? null;
  const olderReadAtMs = freshness?.retainedAccountingReadAtMs
    ?? (observedAt !== null && isUsageObservationFromEarlierDay(observedAt) ? observedAt : null);
  const olderSource = freshness?.olderSource ?? null;
  const nothingRecorded = readUsagePageNothingRecorded(slices);
  return {
    pending: describeUsagePagePendingSources(visible),
    failure: readUsagePageFailure(slices, appsShown && nothingRecorded ? undefined : leaderBySource),
    newerServer: describeUsagePageNewerServerSources(slices),
    workOffline: readUsagePageWorkOffline(slices),
    partial: describeUsagePagePartialSources(slices),
    // The displayed minute, not the raw clock: a refresh within the same minute changes nothing on screen.
    observedAtMs: observedAt === null ? null : Math.floor(observedAt / 60_000) * 60_000,
    olderReadAtMs: olderReadAtMs === null ? null : Math.floor(olderReadAtMs / 60_000) * 60_000,
    olderSource: olderSource ? { ...olderSource, asOfMs: Math.floor(olderSource.asOfMs / 60_000) * 60_000 } : null,
    machines: accounting?.scopeKeys?.find(row => row.dimension === 'machine')?.keys.length
      ?? accounting?.breakdowns?.machine?.length ?? null,
    agents: accounting?.scopeKeys?.find(row => row.dimension === 'agent')?.keys.length
      ?? accounting?.breakdowns?.agent?.length ?? null,
    // The displayed accounting's coverage, worded once for the page: the header says "Partial" while the total misses
    // usage, and its Details lists these reasons, so no card repeats them (design clarity 1203 §3.1).
    historyReasons: readUsagePageHistoryReasons(slices),
    totalMissesUsage: slices.some(slice => isUsageTotalMissingUsage(slice.accounting)),
    nothingRecorded,
    nothingFoundYet: nothingRecorded && slices.some(slice => isUsageNothingFoundYet(slice.accounting)),
  };
}

type UsagePageReading = ReturnType<typeof readUsagePageReading>;

/** The inventory is admitted for every Account view, independent of which cards are visible. */
function readUsagePageInventory(slice: UsageQueryResultSlice | null, pending: boolean) {
  const reading = readUsagePageReading(slice ? [slice] : []);
  return {
    answered: slice?.accounting !== undefined,
    reading: !slice && pending
      ? { ...reading, pending: t('usage.board.page.coveragePending', { sources: usageSourceTitle('accounting') }) }
      : reading,
  };
}

/** The displayed accounting's own coverage, so a quiet refresh of the same facts never changes the header. */
function readUsagePageHistoryReasons(slices: readonly UsageQueryResultSlice[]): readonly string[] {
  const reasons = new Set(slices.flatMap(slice => {
    const coverage = isUsageNothingToMiss(slice.accounting) ? undefined : usageAdmittedAccountingCoverage(slice);
    return coverage ? [coverage.long] : [];
  }));
  return [...reasons];
}

function sameUsagePageFacts(left: ReturnType<typeof readUsagePageFacts>, right: ReturnType<typeof readUsagePageFacts>): boolean {
  const sameFallback = left.filterFallback === right.filterFallback || (left.filterFallback !== null && right.filterFallback !== null
    && left.filterFallback.length === right.filterFallback.length && left.filterFallback.every((slice, index) => slice === right.filterFallback![index]));
  // Compare this small chrome projection, never the widgets' accounting/evidence rows.
  return sameFallback && sameStrictJsonValue(left.agentIds, right.agentIds) && sameStrictJsonValue(left.facts, right.facts);
}

/**
 * The notice under the page's purpose, when the page has something to say about its reading (D23,
 * phone lab p5 "Usage"): one freshness line, never loose facts. A failure leads (what failed, when,
 * its one Retry); then saved views that could not be read; then Sessions not read yet; then partial,
 * newer-Home or in-flight reads. Only the most pressing one is said.
 */
type UsagePageNotice = Readonly<{
  testID: string;
  reason: string;
  tone: 'neutral' | 'warning';
  busy?: boolean;
  action?: Readonly<{ label: string; onPress: () => void; testID: string }>;
  /** The reasons behind the line's words, said when Details opens. */
  more?: readonly string[];
}>;

function resolveUsagePageNotice(
  facts: UsagePageReading,
  retry: (() => void) | null,
  history: UsagePageHistoryFact | null | undefined,
  layouts: Readonly<{ retry: () => void }> | null | undefined,
  /** Absent on a Session's own page: starting another Session is not that page's next step (r230 #83). */
  startSession: (() => void) | null,
  pageUnread: boolean,
  shared?: UsagePageReading,
): UsagePageNotice | null {
  // The shared reading ranks the Account headline with the explicit history control for the selected view.
  const headline = resolveHeadline(shared ?? facts, pageUnread ? null : retry, history,
    layouts, startSession);
  if (!shared) return headline;
  const more = [...new Set([...(headline?.more ?? []), facts.failure?.reason, history?.text, facts.newerServer,
    facts.pending, ...(facts.partial ?? []), ...facts.historyReasons].filter((line): line is string => !!line && line !== headline?.reason))];
  const action = !pageUnread && facts.failure?.retryable && retry
    ? { label: t('common.retry'), onPress: retry, testID: 'usage-page.header.retry' }
    : headline?.action ?? (history?.label && history.onPress
      ? { label: history.label, onPress: history.onPress, testID: 'usage-page.header.historyAction' } : undefined);
  if (!headline && more.length === 0 && !action) return null;
  return { ...(headline ?? { testID: 'usage-page.header.freshness', reason: '', tone: 'neutral' }),
    ...(more.length > 0 ? { more } : {}), ...(action ? { action } : {}) };
}

function resolveHeadline(
  facts: UsagePageReading,
  retry: (() => void) | null,
  history: UsagePageHistoryFact | null | undefined,
  layouts: Readonly<{ retry: () => void }> | null | undefined,
  /** Absent on a Session's own page: starting another Session is not that page's next step (r230 #83). */
  startSession: (() => void) | null,
): UsagePageNotice | null {
  const { pending, failure, newerServer, partial } = facts;
  // A refusal is disclosed independently. This line owns recovery for the unread data and Views.
  if (failure?.reason) {
    // When the saved views could not be read either, the one notice says both: its Retry rereads both (J-B8).
    const heading = failure.heading ?? failure.reason;
    const reason = layouts ? [heading, t('usage.board.page.viewsReadFailed')].join(' · ') : heading;
    return { testID: 'usage-page.header.failed', reason, tone: failure.quiet && !layouts ? 'neutral' : 'warning',
      ...(heading !== failure.reason ? { more: [failure.reason] } : {}),
      // The one Retry, which also rereads the views and Sessions that failed: bodies with nothing to draw only
      // say they were not read (`UsageBodyReadFailed`).
      ...(failure.retryable && retry ? { action: { label: t('common.retry'), onPress: retry, testID: 'usage-page.header.retry' } }
        : layouts ? { action: { label: t('common.retry'), onPress: layouts.retry, testID: 'usage-page.header.viewsRetry' } } : {}) };
  }
  if (layouts) {
    return { testID: 'usage-page.header.viewsFailed', reason: t('usage.board.page.viewsReadFailed'), tone: 'warning',
      action: { label: t('common.retry'), onPress: layouts.retry, testID: 'usage-page.header.viewsRetry' } };
  }
  // Sessions not read yet are why the shown activity is partial: their count and Read now say it once.
  if (history) {
    const onPress = history.onPress;
    return { testID: 'usage-page.header.history', reason: history.text, tone: history.failed ? 'warning' : 'neutral',
      ...(history.label && onPress ? { action: { label: history.label, onPress: () => onPress(), testID: 'usage-page.header.historyAction' } } : {}) };
  }
  // Nothing was recorded in the period (a first-use Account, a quiet week): the page says it once, with the next step,
  // and every card holds one quiet line (`UsageBodyNothingYet`) instead of the same sentence again.
  // While a source is still unread, that is the cause, and starting a session is not the next step.
  if (facts.nothingFoundYet) {
    return { testID: 'usage-page.header.nothingRecorded', tone: 'neutral',
      reason: `${t('usage.board.page.nothingYetTitle')} · ${t('usage.board.page.coverageReason_incomplete_history')}` };
  }
  if (facts.nothingRecorded) {
    return { testID: 'usage-page.header.nothingRecorded', tone: 'neutral',
      // The title alone fits a phone's one header line; Start a session is the reason's next step.
      reason: t('usage.board.page.noUsageTitle'),
      ...(startSession ? { action: { label: t('usage.board.coach.firstUseAction'), onPress: startSession,
        testID: 'usage-page.header.nothingRecordedAction' } } : {}) };
  }
  if (newerServer) return { testID: 'usage-page.header.newerServer', reason: newerServer, tone: 'neutral' };
  if (pending) return { testID: 'usage-page.header.reading', reason: t('usage.board.page.loading'), tone: 'neutral', busy: true,
    more: [pending, ...(partial ?? []), ...facts.historyReasons] };
  // Offline Machines and partial history are said together, each once, and their reasons are one press away (design
  // clarity 1203 §3.1): cards carry a mark or "at least", never the words again.
  // "Partial" is said while the page's total misses usage; anything else the read left out is said in its own words.
  const reasons = [...(partial ?? []), ...facts.historyReasons];
  const headline = facts.totalMissesUsage ? t('usage.board.charts.coveragePartialShort') : reasons[0] ?? null;
  const more = reasons.filter(reason => reason !== headline);
  if (facts.workOffline || headline !== null) {
    return { testID: facts.workOffline ? 'usage-page.header.workOffline' : 'usage-page.header.partial', tone: 'neutral',
      reason: [facts.workOffline ? t('usage.board.page.workMachinesOffline') : null, headline].filter(Boolean).join(' · '),
      ...(more.length > 0 ? { more } : {}) };
  }
  return null;
}

/**
 * Title, purpose, then either the one notice about the page's reading or, while all is well, the one
 * quiet line of facts the page is about: as of, machines, agents.
 */
function UsagePageHeader(
  props: Readonly<{
    facts: ReturnType<typeof readUsagePageFacts>['facts'];
    sharedReading?: UsagePageReading;
    retry: (() => void) | null;
    /** The shared Home line owns this failure and its Retry. */
    homeUnavailable?: boolean;
    /** Sessions a wide window has not read yet, with Read now (or a running read with Cancel). */
    history?: UsagePageHistoryFact | null;
    historyRefusal?: ReturnType<typeof readUsageAuthorityRefusalCode>;
    /** The saved views could not be read: the bar shows the built-in views and this header says so once. */
    layouts?: Readonly<{ retry: () => void }> | null;
    /** A session's own usage: the page is about that session, so it opens with its name (`surf-SES`). */
    sessionId?: string;
    serverId?: string;
    phone?: boolean;
    onChangeScope?: () => void;
    /** Your apps is shown: an empty period is the apps' own fact, and starting a session is not its next step. */
    appsShown?: boolean;
    pageUnread?: boolean;
    /** What the view's quiet or absent bodies need, said once under Details (82D B8). */
    dependencies?: readonly UsagePageDetailReason[];
    outcomesOwnUnreachable?: boolean;
  }>,
) {
  const { retry, history, layouts, phone, onChangeScope } = props;
  // Which notice is open, by its identity: a new notice (Views Retry turning into the ownership refusal) opens closed.
  const [openNotice, setOpenNotice] = React.useState<string | null>(null);
  const sessionTitle = useSessionDisplayTitles(React.useMemo(() => props.sessionId ? [{ sessionId: props.sessionId }] : [], [props.sessionId]))[0] ?? null;
  const isRecipient = useUsageSessionRecipient(props.sessionId ?? null, props.serverId);
  const scopeRefusal = props.facts.failure?.scopeRefusal;
  const { historyRefusal } = props;
  const subtitle = props.sessionId && (scopeRefusal || historyRefusal) ? undefined : isRecipient
    ? t('usage.board.page.sessionRecipientSubtitle')
    : t(props.sessionId ? 'usage.board.page.sessionSubtitle' : 'usage.board.page.subtitle');
  const { observedAtMs, olderReadAtMs, olderSource: sharedOlderSource, machines, agents } = props.sharedReading ?? props.facts;
  const { olderSource: viewOlderSource, workCauses } = props.facts;
  const olderSource = viewOlderSource ?? sharedOlderSource;
  const hideReading = props.pageUnread === true && (!props.sharedReading || props.sharedReading.failure?.pageUnread === true);
  const dependencies = props.dependencies ?? NO_PAGE_DEPENDENCIES;
  const openNewSession = useOpenNewSession();
  const startSession = React.useCallback(() => { openNewSession(); }, [openNewSession]);
  const counts = React.useMemo((): PageHeaderMetaFact[] => [
    ...(machines ? [{ key: 'machines', text: t('usage.board.page.machinesCount', { count: machines }) }] : []),
    ...(agents ? [{ key: 'agents', text: t('usage.board.page.agentsCount', { count: agents }) }] : []),
  ], [machines, agents]);
  // Unchanged page facts keep the same notice element, so the header does not redraw for a body-only change.
  const notice = React.useMemo(() => {
    // The page's reads wait on the Home: the header says why once, in the facts line's own slot, so the views,
    // filters and the last-read bodies keep their place below it.
    if (props.homeUnavailable) return (
      <SurfaceFreshnessOnSheetProvider>
        <View style={styles.headerLine}>
          <HomeReachabilityGate variant="line" presentation="inline" asOf={observedAtMs} relevantServerIds={props.serverId ? [props.serverId] : undefined}>{null}</HomeReachabilityGate>
        </View>
      </SurfaceFreshnessOnSheetProvider>
    );
    const sharedReading = props.appsShown && props.sharedReading
      ? { ...props.sharedReading, nothingRecorded: false, nothingFoundYet: props.facts.nothingFoundYet }
      : props.sharedReading;
    const resolved = hideReading ? null : resolveUsagePageNotice(props.appsShown ? { ...props.facts, nothingRecorded: false } : props.facts,
      retry, history, layouts, props.sessionId ? null : startSession, props.pageUnread === true, sharedReading);
    const showFreshness = !hideReading && (
      !!resolved || observedAtMs !== null || olderReadAtMs !== null || olderSource !== null || workCauses.length > 0 || dependencies.length > 0
    );
    if (!scopeRefusal && !historyRefusal && !showFreshness) return null;
    const refusalCodes = [...new Set([...(scopeRefusal?.codes ?? []), ...(historyRefusal ? [historyRefusal] : [])])];
    const testID = resolved?.testID ?? 'usage-page.header.freshness';
    const noticeKey = `${testID}:${resolved?.reason ?? ''}`;
    const noticeOpen = openNotice === noticeKey;
    const detail = !hideReading && (resolved?.more || olderReadAtMs !== null || olderSource || workCauses.length > 0 || dependencies.length > 0) ? { label: noticeOpen ? t('usage.showLess') : t('common.details'), testID: `${testID}.detail`,
      onPress: () => setOpenNotice(open => open === noticeKey ? null : noticeKey) } : null;
    const expanded = detail !== null && noticeOpen;
    // At rest the line is "As of … · Partial · Details"; opened, each reason is its own short line beneath it (82B N-F).
    const lead = [
      resolved?.reason || counts.map(count => count.text).join(' · '),
      !hideReading && olderReadAtMs !== null && !resolved?.reason ? t('usage.board.coach.staleEvidence') : null,
    ].filter(Boolean).join(' · ');
    const details = expanded ? [
      ...(resolved?.more ?? []),
      olderReadAtMs !== null ? `${usageSourceTitle('accounting')} (${t('usage.board.page.asOf', { time: formatUsageObservedAt(olderReadAtMs) })})` : null,
      olderSource ? `${t('usage.board.page.oldestSourceUpdate', { time: formatUsageObservedAt(olderSource.asOfMs) })} (${usageSourceTitle(olderSource.source, undefined, 'coverage')})` : null,
      ...workCauses.flatMap(cause => props.outcomesOwnUnreachable && cause.kind === 'unreachable' ? [] : [usageWorkCauseLabel(cause)]),
      ...dependencies.map(({ card, reason }) => {
        const title = resolveWidgetInstanceTitle(card, readWidgetDescriptor(null, card.definition));
        return `${title}: ${reason}`;
      }),
    ].filter((line): line is string => !!line) : [];
    // A plain line under the purpose, on the title's edge: the page header is not a surface to band. It is drawn as
    // tall as the facts line it replaces, its Retry right after the sentence, so no view's header is taller (R139).
    return (
      <SurfaceFreshnessOnSheetProvider>
        <View style={styles.headerLine}>
        {refusalCodes.length > 0 && <UsageScopeRefusalLine testID="usage-page.header.scopeRefused" codes={refusalCodes} onChangeScope={onChangeScope} />}
        {showFreshness && <SurfaceFreshnessLine
          // A phone's notice is a line, never an ellipsis: its date (and "older reading") and the words share one
          // line when they fit and stack when they do not, so nothing is cut before Details and Retry (#9, 11-21 #17).
          presentation={phone ? 'line' : 'inline'}
          glyph={resolved?.tone === 'warning' ? 'warning' : 'clock'}
          testID={testID}
          asOf={(props.sharedReading ?? props.facts).failure?.retainedQuotaAsOfMs ?? observedAtMs}
          reason={lead}
          tone={resolved?.tone}
          {...(resolved?.busy ? { busy: true } : {})}
          {...(detail ? { actions: resolved?.action ? [detail, resolved.action] : [detail] }
            : resolved?.action ? { action: resolved.action } : {})}
        />}
        {/* Opened, each reason is its own line under the words it explains; the line above and its actions stay put. */}
        {details.length > 0 && <View testID={`${testID}.reasons`} style={styles.headerReasons}>
          {details.map((line, index) => <Text key={`${index}:${line}`} style={styles.headerReason}>{line}</Text>)}
        </View>}
        </View>
      </SurfaceFreshnessOnSheetProvider>
    );
  }, [props.facts, props.homeUnavailable, props.appsShown, props.pageUnread, props.sharedReading, hideReading, observedAtMs, retry, history, layouts, startSession, phone, openNotice, olderReadAtMs, olderSource, workCauses, props.outcomesOwnUnreachable, counts, scopeRefusal, historyRefusal, onChangeScope, dependencies]);
  const facts = React.useMemo((): PageHeaderMetaFact[] => [
    ...(observedAtMs !== null
      ? [{ key: 'asOf', icon: 'clock' as const, text: t('usage.board.page.asOf', { time: formatUsageObservedAt(observedAtMs) }) }]
      : []),
    ...counts,
  ], [observedAtMs, counts]);
  // The header insets its own text to the page column; the page's views, filters and cards share that
  // edge, so the header bleeds back by the same step instead of indenting twice (lab d2top, QA-V F23).
  return (
    <View style={styles.headerBleed}>
      <PageHeader
        title={props.sessionId ? sessionTitle ?? t('usage.sessionUsage') : t('usage.board.page.title')}
        description={subtitle}
        // Before the first read answers there is nothing to say yet; its line's room is held, so the page never steps down.
        details={notice ?? (facts.length === 0 ? heldHeaderLine : undefined)}
        meta={notice || hideReading ? undefined : facts}
        alwaysShowTitle
        // This view already sits in the page's wide column: a second, narrower column would inset the title from the cards.
        columnWidth="pane"
        testID="usage-page.header"
      />
      {props.sessionId ? <SessionRetentionNotice sessionId={props.sessionId} /> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1 },
  // The notice holds the facts line's height (the page meta step), so switching it in never moves the page.
  headerLine: { minHeight: HAPPIER_PAGE_TEXT.meta.lineHeight, justifyContent: 'center' },
  headerReasons: { gap: theme.space.s2, paddingTop: theme.space.s4, paddingStart: HAPPIER_FRESHNESS_LINE_METRICS.glyphPx + HAPPIER_FRESHNESS_LINE_METRICS.gapPx },
  headerReason: { ...Typography.default(), ...HAPPIER_FRESHNESS_LINE_METRICS.text, color: theme.colors.text.secondary },
  content: { paddingBottom: theme.space.s32 },
  column: {
    alignSelf: 'center',
    width: '100%',
    // Boxes (period, filters, cards) start on the sheet line; text keeps the page's text line (phone lab "Two lines").
    paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx,
    gap: 14,
  },
  headerBleed: { marginHorizontal: -HAPPIER_PAGE_METRICS.sheetInsetPx },
  cardsWithdrawn: { display: 'none' },
  textLine: { marginHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx - HAPPIER_PAGE_METRICS.sheetInsetPx },
}));

/** One element, so a held line never redraws the header. */
const heldHeaderLine = <View style={styles.headerLine} />;
