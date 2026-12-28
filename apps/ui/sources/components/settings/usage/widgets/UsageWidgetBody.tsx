import * as React from 'react';
import { UsageChartInteractions } from '../usageChartInteractions';
import { UsageAgentColorProvider, useUsageAgentColor } from '../usageAccent';
import { useUsageModelPricesAction } from './UsageModelPrices';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { UsageBuiltinWidgetIdV1, WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
import { registerMountedUsageWidgetRefresh } from '@/sync/domains/usage/mountedUsageWidgetRefresh';
import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useWidgetFrameResourceActivity } from '@/components/widgets/frame/widgetFrameResourceActivity';
import { t } from '@/text';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { UsageBodyReadFailed, type UsageBodyProps, type UsageSuppliedBreakdown, type UsageWidgetPresentationInputs } from './usageBodyKit';
import { UsageExactHistoryDemandContext } from './usageMountedControls';
import { UsageWidgetBodyBatchContext, UsageWidgetPageAuthorityContext } from './usageWidgetPageContext';
import { UsageCoachGlanceDemand, useUsageWidgetModel, useUsageWidgetDemandModel } from './usageWidgetBatch';
import type { UsageQueryWidgetId, UsageWidgetDemand } from './usageWidgetQueryDemandHost';
import { useUsageQueryActions } from './useUsageQueryActions';
import { UsageDailyWidget } from './UsageDailyWidget';
import type { UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { UsageWidgetBodyModel } from '../useUsageWidgetResource';
import { UsagePeriodSummaryWidget } from './UsagePeriodSummaryWidget';
import { UsageWidgetFirstRead } from './usageWidgetFirstRead';
import { UsageCostFactsWidget } from './UsageCostFactsWidget';
import { UsageFlowWidget } from './UsageFlowWidget';
import { UsageEfficiencyWidget } from './UsageEfficiencyWidget';
import { UsageBreakdownsWidget } from './UsageBreakdownsWidget';
import { UsageCapacityWidget } from './UsageCapacityWidget';
import { UsageProjectionsWidget } from './UsageProjectionsWidget';
import { UsageResetPlannerWidget } from './UsageResetPlannerWidget';
import { UsagePlanFitWidget } from './UsagePlanFitWidget';
import { UsageProjectLedgerWidget } from './UsageProjectLedgerWidget';
import { UsageSessionValueWidget } from './UsageSessionValueWidget';
import { UsageOutcomesWidget } from './UsageOutcomesWidget';
import { UsageCoachWidget } from './UsageCoachWidget';
import { UsageRhythmWidget } from './UsageRhythmWidget';
import { UsageParallelWidget } from './UsageParallelWidget';
import { UsageHumanLoopWidget } from './UsageHumanLoopWidget';
import { UsageNightShiftWidget } from './UsageNightShiftWidget';
import { UsageRecapWidget } from './UsageRecapWidget';
import { UsageFootprintWidget } from './UsageFootprintWidget';
import { UsageSourcesWidget } from './UsageSourcesWidget';
import { UsageSourceCoverageWidget, UsageUnpricedWidget } from './UsageSourcePanels';
import { UsageConstellationBody, UsagePlanetBody, UsageRunLengthBody, UsageScoreBody } from './UsageChartStyleBodies';
import { UsageAtmosphereBody, UsageMachinesBody, UsageOrbitStyleBody, UsageProjectsBody } from './UsagePlanetFamilyBodies';
import { readUsageQueryBodyReadState, UsageBodyOpenedContext, UsageBodyReadingPlaceholderContext, UsageBodySettledReportContext, usageBodyOccurrence, useReportUsageBodySettled, useUsageBodyHeightMemory, type UsageBodyReadState } from './usageBodyHeightMemory';

const NOT_READ: UsageBodyReadState = Object.freeze({ facts: false, settled: false });

/** The one body per builtin Usage definition; all share the descriptor owner's ids. */
const USAGE_QUERY_BODIES: Readonly<
  Record<
    Exclude<UsageBuiltinWidgetIdV1, 'usage_sources'>,
    React.ComponentType<UsageBodyProps>
  >
> = {
  usage_daily: UsageDailyWidget,
  usage_period_summary: UsagePeriodSummaryWidget,
  usage_cost_facts: UsageCostFactsWidget,
  usage_flow: UsageFlowWidget,
  usage_efficiency: UsageEfficiencyWidget,
  usage_breakdowns: UsageBreakdownsWidget,
  usage_capacity: UsageCapacityWidget,
  usage_projections: UsageProjectionsWidget,
  usage_resets: UsageResetPlannerWidget,
  usage_plan_fit: UsagePlanFitWidget,
  usage_project_ledger: UsageProjectLedgerWidget,
  usage_session_value: UsageSessionValueWidget,
  usage_outcomes: UsageOutcomesWidget,
  usage_coach: UsageCoachWidget,
  usage_rhythm: UsageRhythmWidget,
  usage_parallel: UsageParallelWidget,
  usage_human_loop: UsageHumanLoopWidget,
  usage_night_shift: UsageNightShiftWidget,
  usage_recap: UsageRecapWidget,
  usage_footprint: UsageFootprintWidget,
  usage_source_coverage: UsageSourceCoverageWidget,
  usage_unpriced: UsageUnpricedWidget,
  usage_score: UsageScoreBody,
  usage_orbit: UsageOrbitStyleBody,
  usage_constellation: UsageConstellationBody,
  usage_planet: UsagePlanetBody,
  usage_run_length: UsageRunLengthBody,
  usage_machines: UsageMachinesBody,
  usage_projects: UsageProjectsBody,
  usage_atmosphere: UsageAtmosphereBody,
};


/**
 * Facts a host already holds and admitted (an Environment's own App calls read, priced by the viewer's Usage prices),
 * drawn through the same bodies and lifecycle states instead of the page's query Resource.
 */
export type UsageWidgetSuppliedFacts = Readonly<{
  /** The Account the facts were read for. */
  authority: ServerAccountScope;
  query: UsageQuery;
  slice: UsageQueryResultSlice | null;
  pending: boolean;
  error: UsageWidgetBodyModel['error'];
  refresh: () => Promise<void>;
  breakdown?: UsageSuppliedBreakdown;
}>;

export type UsageWidgetBodyInput = Readonly<{
  id: UsageBuiltinWidgetIdV1;
  /** The platform binder's resolved input (widget value → group → surface slot). */
  input: Readonly<Record<string, JsonValue>>;
  serverId: string;
  testID: string;
  widgetSurface?: WidgetSurfaceRefV1;
  widgetInstanceId?: string;
  isWidgetCurrent?: () => boolean;
  /** The host supplies the facts; the body reads no Usage query Resource of its own. */
  facts?: UsageWidgetSuppliedFacts;
  coveragePresentation?: UsageBodyProps['coveragePresentation'];
}>;

/**
 * Mounted by the generic builtin dispatch for every Usage occurrence (Usage page, Home, Project,
 * Session Usage). Lifecycle states live here once; bodies render admitted facts only.
 */
export const UsageWidgetBody = React.memo(function UsageWidgetBody(
  props: UsageWidgetBodyInput & Readonly<{ queryDemand?: UsageWidgetDemand }>,
): React.ReactElement {
  // Cold-load geometry is decided here once for every Usage body: until a body's reads settle it holds the
  // height it last settled at on this device (same occurrence and width), so arrivals land inside that room.
  const [readState, setReadState] = React.useState<UsageBodyReadState>(NOT_READ);
  const report = React.useCallback((next: UsageBodyReadState) => setReadState(current =>
    current.facts === next.facts && current.settled === next.settled ? current : next), []);
  const [placeholders, setPlaceholders] = React.useState(0);
  const registerPlaceholder = React.useCallback(() => {
    setPlaceholders(count => count + 1);
    return () => setPlaceholders(count => count - 1);
  }, []);
  const shown = React.useMemo((): UsageBodyReadState => placeholders > 0 && readState.facts
    ? { facts: false, settled: readState.settled } : readState, [placeholders, readState]);
  const opened = React.useRef(0);
  const registerOpened = React.useCallback(() => {
    opened.current += 1;
    return () => { opened.current -= 1; };
  }, []);
  const memory = useUsageBodyHeightMemory(usageBodyOccurrence(props.serverId, props.testID), shown, opened);
  return <UsageChartInteractions>
    <UsageBodyOpenedContext.Provider value={registerOpened}>
    <UsageBodyReadingPlaceholderContext.Provider value={registerPlaceholder}>
    <UsageBodySettledReportContext.Provider value={report}>
      <View style={memory.style === undefined ? styles.body : [styles.body, memory.style]} onLayout={memory.onLayout}>
        {props.id === 'usage_sources'
          ? <UsageSourcesWidget input={props.input} serverId={props.serverId} testID={props.testID} />
          : props.facts ? <UsageSuppliedWidgetBody {...props} id={props.id} facts={props.facts} />
          : props.queryDemand ? <UsageAdmittedQueryWidgetBody {...props} id={props.id} demand={props.queryDemand} />
          : <UsageStandaloneQueryWidgetBody {...props} id={props.id} />}
      </View>
    </UsageBodySettledReportContext.Provider>
    </UsageBodyReadingPlaceholderContext.Provider>
    </UsageBodyOpenedContext.Provider>
  </UsageChartInteractions>;
});

type UsageQueryWidgetBodyInput = UsageWidgetBodyInput & Readonly<{ id: UsageQueryWidgetId }>;

const UsageStandaloneQueryWidgetBody = React.memo(function UsageStandaloneQueryWidgetBody(props: UsageQueryWidgetBodyInput) {
  if (props.id === 'usage_coach') return (
    <UsageCoachGlanceDemand>
      {coachGlance => <UsageQueryWidgetBody {...props} coachGlance={coachGlance} />}
    </UsageCoachGlanceDemand>
  );
  if (props.widgetSurface && (props.id === 'usage_resets' || props.id === 'usage_plan_fit' || props.id === 'usage_projections')) {
    return <UsageStandalonePageAuthority serverId={props.serverId}>
      <UsageQueryWidgetBody {...props} />
    </UsageStandalonePageAuthority>;
  }
  return <UsageQueryWidgetBody {...props} />;
});

function UsageStandalonePageAuthority({ serverId, children }: Readonly<{ serverId: string; children: React.ReactNode }>) {
  const batch = React.useContext(UsageWidgetBodyBatchContext);
  const pageAuthority = React.useContext(UsageWidgetPageAuthorityContext);
  const activeHome = useActiveServerSnapshot(!batch && pageAuthority === undefined);
  const currentHome = pageAuthority?.scope.serverId ?? activeHome.serverId;
  // A standalone query and its refresh use the Home that owns the surface.
  const background = !batch && pageAuthority !== null && !areServerProfileIdentifiersEquivalent(serverId, currentHome);
  const { binding } = useServerCredentialAccountScopeBinding(background ? serverId : undefined);
  return background
    ? <UsageWidgetPageAuthorityContext.Provider value={binding}>{children}</UsageWidgetPageAuthorityContext.Provider>
    : <>{children}</>;
}

// Reporting settled geometry does not rerun the query subscriber when its inputs and selected facts are unchanged.
const UsageQueryWidgetBody = React.memo(function UsageQueryWidgetBody({ coachGlance, ...props }:
  UsageQueryWidgetBodyInput & Readonly<{ coachGlance?: boolean }>) {
  const read = useUsageWidgetModel(props.input, props.id, coachGlance);
  return <UsageQueryWidgetPresentation {...props} {...read} />;
});

const UsageAdmittedQueryWidgetBody = React.memo(function UsageAdmittedQueryWidgetBody(props: UsageQueryWidgetBodyInput & Readonly<{ demand: UsageWidgetDemand }>) {
  const model = useUsageWidgetDemandModel(props.demand);
  const { registration, acquireExactHistory } = props.demand;
  return <UsageQueryWidgetPresentation {...props} model={model} query={registration?.query ?? null} acquireExactHistory={acquireExactHistory} />;
});

const UsageQueryWidgetPresentation = React.memo(function UsageQueryWidgetPresentation(props: UsageQueryWidgetBodyInput & ReturnType<typeof useUsageWidgetModel>) {
  const { model, query, acquireExactHistory, widgetSurface, widgetInstanceId, isWidgetCurrent } = props;
  const presentation = useLayoutPresentationSignal();
  const { refresh, requestedQuery } = model;
  const viewer = requestedQuery?.authority;
  React.useLayoutEffect(() => {
    if (!widgetSurface || !widgetInstanceId || !viewer) return;
    return registerMountedUsageWidgetRefresh({ ref: { surface: widgetSurface, instanceId: widgetInstanceId }, id: props.id, viewer,
      isCurrent: () => presentation.get() && isWidgetCurrent?.() !== false, refresh });
  }, [widgetSurface, widgetInstanceId, props.id, viewer, presentation, isWidgetCurrent, refresh]);
  return <UsageExactHistoryDemandContext.Provider value={acquireExactHistory}>
    <UsageQueryWidgetActions {...props} query={model.slice?.shownQuery ?? query} slice={model.slice} />
    <UsageQueryWidgetContent {...props} model={model} query={query} />
  </UsageExactHistoryDemandContext.Provider>;
});

const NO_EXACT_HISTORY = () => () => {};

/** Host-supplied facts take the same content path; there is no query Resource, period change or frame command. */
function UsageSuppliedWidgetBody(
  props: UsageWidgetBodyInput &
    Readonly<{ id: Exclude<UsageBuiltinWidgetIdV1, 'usage_sources'>; facts: UsageWidgetSuppliedFacts }>,
) {
  const { authority, query, slice, pending, error, refresh } = props.facts;
  const model = React.useMemo((): UsageWidgetBodyModel => {
    const identity = { query, authority };
    return { requestedQuery: identity, shownQuery: identity, slice, pending, error,
      updatingPreviousPeriod: false, refreshing: false, refresh: async () => { await refresh(); } };
  }, [authority, query, slice, pending, error, refresh]);
  return <UsageExactHistoryDemandContext.Provider value={NO_EXACT_HISTORY}>
    <UsageQueryWidgetContent {...props} model={model} query={query} suppliedBreakdown={props.facts.breakdown} />
  </UsageExactHistoryDemandContext.Provider>;
}

/** Command credential resolution updates the frame's actions, independently of its facts. */
const UsageQueryWidgetActions = React.memo(function UsageQueryWidgetActions(props: UsageWidgetBodyInput & Readonly<{
  query: UsageQuery | null;
  slice: UsageWidgetBodyModel['slice'];
}>) {
  const pricesAction = useUsageModelPricesAction(props.id === 'usage_cost_facts' || props.id === 'usage_unpriced' ? props.slice : null, props.serverId, props.testID);
  useUsageQueryActions(props.id, props.query, pricesAction);
  return null;
});

const UsageQueryWidgetContent = React.memo(function UsageQueryWidgetContent(props: UsageWidgetBodyInput & Readonly<{
  id: Exclude<UsageBuiltinWidgetIdV1, 'usage_sources'>;
  model: UsageWidgetBodyModel;
  query: UsageQuery | null;
  suppliedBreakdown?: UsageSuppliedBreakdown;
}>) {
  const { model, query } = props;
  const slice = model.slice;
  const agentColor = useUsageAgentColor(slice);
  // Dim only facts that are being replaced: a previous period held while the new one arrives. A
  // re-read of the shown facts keeps them at full strength and says "Refreshing" in the frame's meta
  // slot; a source that is still outstanding is said by the body's own coverage line.
  const replacing = slice !== null && model.updatingPreviousPeriod;
  useWidgetFrameResourceActivity(replacing || model.refreshing);
  const readState = readUsageQueryBodyReadState(query, model);
  useReportUsageBodySettled(readState.settled, readState.facts);
  const Body = USAGE_QUERY_BODIES[props.id];
  const inlineModelPrices = props.facts !== undefined;
  const style = props.input.style, colourBy = props.input.colourBy, day = props.input.day;
  // Keyed on the three scalars so an unrelated input change keeps the body's props stable.
  const ownInputs = React.useMemo(() => readUsagePresentationInputs({ ...(style !== undefined ? { style } : {}), ...(colourBy !== undefined ? { colourBy } : {}), ...(day !== undefined ? { day } : {}) }), [style, colourBy, day]);
  // Frame activity and batch registration do not change admitted facts. Bodies
  // consume only the refresh command from the Resource model; keep that narrow
  // contract at the dispatch boundary while loading and frame meta still update.
  const factBody = React.useMemo(() => slice ? <Body
    id={props.id}
    model={{ refresh: model.refresh }}
    slice={slice}
    query={slice.shownQuery}
    serverId={props.serverId}
    testID={props.testID}
    presentation={ownInputs}
    coveragePresentation={props.coveragePresentation}
    suppliedBreakdown={props.suppliedBreakdown}
    inlineModelPrices={inlineModelPrices}
  /> : null, [Body, props.id, model.refresh, slice, props.serverId, props.testID, props.coveragePresentation, props.suppliedBreakdown, inlineModelPrices, ownInputs]);
  if (!query)
    return (
      <SurfaceStateCard
        testID={`${props.testID}.invalid`}
        kind="unavailable"
        replacesContent
        title={t('usage.board.page.queryInvalidTitle')}
        reason={t('usage.board.page.queryInvalidReason')}
      />
    );
  if (!slice) {
    if (model.error && !model.pending)
      return <UsageBodyReadFailed errorCode={model.error.code} testID={props.testID} onRetry={model.refresh} />;
    if (!model.requestedQuery && !model.pending)
      return (
        <SurfaceStateCard
          testID={`${props.testID}.unavailable`}
          kind="unavailable"
          replacesContent
          title={t('usage.board.page.signedOutTitle')}
        />
      );
    // Pending is never zero: the rows' space is held until the first facts arrive.
    return <UsageWidgetFirstRead id={props.id} input={props.input} query={query} testID={`${props.testID}.loading`} />;
  }
  return (
    <View
      testID={props.testID}
      style={[styles.body, replacing ? styles.replacing : null]}
      accessibilityState={{ busy: replacing }}
    >
      <UsageAgentColorProvider value={agentColor}>{factBody}</UsageAgentColorProvider>
    </View>
  );
});

/** The widget's own presentation inputs, read once from the binder's resolved input. */
function readUsagePresentationInputs(input: Readonly<Record<string, JsonValue>>): UsageWidgetPresentationInputs {
  const text = (value: JsonValue | undefined) => typeof value === 'string' && value.length > 0 ? value : undefined;
  const style = text(input.style), colourBy = text(input.colourBy), day = text(input.day);
  return { ...(style ? { style } : {}), ...(colourBy ? { colourBy } : {}), ...(day ? { day } : {}) };
}

const styles = StyleSheet.create(() => ({
  body: {
    minWidth: 0,
  },
  replacing: {
    opacity: 0.55,
  },
}));
