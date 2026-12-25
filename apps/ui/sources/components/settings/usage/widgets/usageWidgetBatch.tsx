import * as React from 'react';
import { UsageWidgetBodyBatchContext, UsageWidgetPageHeaderContext, useUsageWidgetPageHasCoverageDetail } from './usageWidgetPageContext';
import { isUsageCoachGlance } from './usageWidgetFirstRead';
export { isUsageCoachGlance, useUsageWidgetPageHasCoverageDetail };
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { useWidgetPresentation, type PluginUiResourceSnapshot } from '@happier-dev/plugin-ui';
import { WidgetFrameDemandContext, WidgetFrameInstanceIdContext, type WidgetFrameDemand } from '@/components/widgets/frame/widgetFrameDemand';
import { isJsonObject, sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readBuiltinWidgetDescriptorV1, proposeWidgetInputDefaultBindingsV1 } from '@happier-dev/protocol/widgets';
import { resolveEffectiveInputFields } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import {
  buildUsageScopeInventoryQuery,
  getUsageQueryKey,
  getUsageQueryBatchKey,
  normalizeUsageQuery,
  normalizeUsageQueryBatchInput,
  UsageAccountingMetricSchema,
  type UsageAccountingMetric,
  type UsageQuery,
} from '@happier-dev/protocol/inputs/usageQuery';
import { projectUsagePageCost, type UsagePageCostSelection } from '@happier-dev/protocol/usage/usageCostFacts';
import { resolveUsageBucketBounds, resolveUsageCalendarDateStart } from '@happier-dev/protocol/usage/usageCalendar';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { useAuth } from '@/auth/context/AuthContext';
import { decodeUsageQueryResource, type UsageQueryAccountContext } from '@/sync/api/account/usageQueryResource';
import { resolveAvailableCostModes } from '@/sync/api/account/usageAnalytics';
import { readUsageAppCallsEnvironmentIds } from '@/sync/domains/usage/usageAppCallsSource';
import { useActiveServerAccountScope, useStorage } from '@/sync/domains/state/storage';
import { readAccountSettingsForScope } from '@/sync/domains/state/accountSettingsPersistence';
import type { StorageState } from '@/sync/store/types';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import {
  UsageWidgetQueryDemandHostContext,
  type UsageWidgetQueryDemandHostProps,
  type UsageQueryWidgetId,
  type UsageWidgetDemand,
} from './usageWidgetQueryDemandHost';
import { readUsageChartSources, readUsageSourceStates } from './usageSourceSelection';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { UsageWidgetQueryPlan } from '../usageWidgetQueries';
import { useUsageHistory, type UsageHistoryModel } from '../useUsageHistory';
import {
  resolveUsageWidgetPageInitialQuery,
  type UsageWidgetQueryOverrides,
} from '../usageWidgetPageContext';
import {
  useUsageWidgetAccountContext,
  useUsageWidgetQueryModel,
  useUsageWidgetQuerySliceSelection,
  useUsageWidgetQuerySliceWithAnswer,
  useUsageWidgetResource,
  useUsageWidgetResourceSubscription,
  retryUsageWidgetResource,
  type UsageWidgetBodyModel,
  type UsageWidgetResource,
  type UsageWidgetSliceProjection,
} from '../useUsageWidgetResource';

type Registration = Readonly<{ query: UsageQuery; key: string }>;
type UsageWidgetBatchClauses = UsageWidgetQueryOverrides & Readonly<{ metric?: UsageAccountingMetric }>;
type BoundRegistration = Registration & Readonly<{ clauses: UsageWidgetBatchClauses; projectSlice?: UsageWidgetSliceProjection; style?: string }>;
// Each body declares the facts it renders. Unlisted accounting output sections
// remain undemanded; style-specific consumers refine this at resolveQuery.
const USAGE_WIDGET_DEMAND = {
  usage_daily: { includeSeries: true, includeEngineTimeline: true, includeSessionEvidence: false, includeWorkEvidence: false },
  // The Session count is a message statistic. The active-days column is
  // replaced by agent time when the widget admits private Session evidence.
  usage_period_summary: { includeMessageStats: true, includeComparison: true, includeSessionEvidence: true, includeWorkEvidence: true, workProjection: 'summary', deferUnconvertedTranscripts: true },
  usage_cost_facts: { includeSessionEvidence: false, includeWorkEvidence: false },
  usage_flow: { includeSeries: true, includeSessionEvidence: false, includeWorkEvidence: false },
  usage_efficiency: { includeInsights: true, includeComparison: true, includeSessionEvidence: false, includeWorkEvidence: false },
  usage_breakdowns: { includeSessionEvidence: false, includeWorkEvidence: false },
  usage_capacity: { includeAccounting: false, includeQuota: true, includeSessionEvidence: false, includeWorkEvidence: false },
  usage_projections: { includeAccounting: false, includeQuota: true, includeQuotaHistory: true, includeSessionEvidence: false, includeWorkEvidence: false },
  usage_resets: { includeAccounting: false, includeQuota: true, includeQuotaHistory: true, includeSessionEvidence: false, includeWorkEvidence: false },
  // Plan fit also renders the recorded-week projection, whose producer consumes calendar activity.
  usage_plan_fit: { includeActivity: true, activityResolution: 'calendar', includeQuota: true, includeQuotaHistory: true, includeSessionEvidence: false, includeWorkEvidence: false },
  usage_project_ledger: { includeSessionEvidence: false, includeWorkEvidence: true },
  usage_session_value: { includeSessionEvidence: false, includeWorkEvidence: true },
  usage_outcomes: { includeSessionEvidence: false, includeWorkEvidence: true },
  usage_coach: { includeSessionEvidence: true, includeCoach: true, includeQuota: true, includeTranscriptEvidence: true, includeWorkEvidence: false },
  // Rhythm's declared default metric is Busy time, which only witnessed intervals can answer.
  usage_rhythm: { includeActivity: true, includeInsights: true, includeSessionEvidence: true, includeWorkEvidence: false },
  usage_parallel: { includeActivity: true, includeSessionEvidence: true, includeWorkEvidence: false },
  usage_human_loop: { includeSessionEvidence: true, includeTranscriptEvidence: true, includeWorkEvidence: false },
  usage_night_shift: { includeActivity: true, includeSessionEvidence: true, includeWorkEvidence: false },
  // Recap shares the story's accounting, Work and private activity facts in one admitted slice.
  usage_recap: { includeActivity: true, includeInsights: true, includeLeaders: true, includeSessionEvidence: true, includeWorkEvidence: true, includeCoach: true },
  usage_footprint: { includeSessionEvidence: false, includeWorkEvidence: false },
  usage_source_coverage: { includeSessionEvidence: false, includeWorkEvidence: false },
  usage_unpriced: { includeSessionEvidence: false, includeWorkEvidence: false },
  usage_score: { includeActivity: true, includeSessionEvidence: true, includeWorkEvidence: false, deferUnconvertedTranscripts: true },
  usage_orbit: { includeActivity: true, includeSessionEvidence: false, includeWorkEvidence: false },
  usage_constellation: { includeActivity: true, includeSessionEvidence: true, includeTranscriptEvidence: true, includeWorkEvidence: false },
  usage_planet: { includeActivity: true, includeSessionEvidence: true, includeWorkEvidence: false },
  usage_run_length: { includeSessionEvidence: true, includeWorkEvidence: false },
  usage_atmosphere: { includeAccounting: false, includeActivity: true, includeSessionEvidence: true, includeWorkEvidence: false },
  // Kind evidence and owner-selected public links are unavailable in a private Usage query.
  // Offering these bodies must not hydrate private Session/SCM data to invent either fact.
  usage_machines: { includeAccounting: false, includeSessionEvidence: false, includeWorkEvidence: false },
  usage_projects: { includeAccounting: false, includeSessionEvidence: false, includeWorkEvidence: false },
} satisfies Record<UsageQueryWidgetId, Readonly<Pick<UsageQuery, 'includeSessionEvidence' | 'includeWorkEvidence'> & Partial<Pick<UsageQuery,
  'includeAccounting' | 'includeCoach' | 'includeQuota' | 'includeQuotaHistory' | 'includeTranscriptEvidence' | 'includeSeries' | 'includeInsights' | 'includeActivity' | 'activityResolution' | 'includeComparison'
  | 'includeLeaders' | 'includeModelTimeline' | 'includeEngineTimeline' | 'includeMessageStats' | 'workProjection' | 'deferUnconvertedTranscripts'>>>>;

export function isUsageQueryWidget(id: string): id is UsageQueryWidgetId {
  return Object.hasOwn(USAGE_WIDGET_DEMAND, id);
}


type UsageWidgetBodyResource = Pick<UsageWidgetResource, 'entry' | 'lifetime'>;
export type UsageWidgetBodyBatch = Readonly<{
  clauses: UsageWidgetBatchClauses;
  hasPrivatePriceOverrides: boolean;
  register(id: string, registration: BoundRegistration): () => void;
}>;
const UsageWidgetBodyResourceContext = React.createContext<UsageWidgetBodyResource | null>(null);
const UsageWidgetBodyPresentationReadyContext = React.createContext(true);
const NO_WIDGET_QUERIES: readonly Registration[] = Object.freeze([]);

type UsageWidgetBatch = Readonly<{
  resource: UsageWidgetResource;
  accountContext: UsageQueryAccountContext | null;
  inventoryQuery: UsageQuery | undefined;
  inventoryCollecting: boolean;
  placementRows: ReadonlyMap<string, BoundRegistration>;
  retainedWidgetIds: ReadonlySet<string> | undefined;
}>;

const UsageWidgetBatchContext = React.createContext<UsageWidgetBatch | null>(
  null,
);

/** A setup preview belongs to its destination, independently of the page beneath it. */
export function UsageWidgetBatchBoundary(props: Readonly<{ children: React.ReactNode }>) {
  return <UsageWidgetBatchContext.Provider value={null}>
    <UsageWidgetBodyBatchContext.Provider value={null}>
      <UsageWidgetPageHeaderContext.Provider value={false}>
        <UsageWidgetBodyResourceContext.Provider value={null}>
          <UsageWidgetQueryDemandHostContext.Provider value={null}>{props.children}</UsageWidgetQueryDemandHostContext.Provider>
        </UsageWidgetBodyResourceContext.Provider>
      </UsageWidgetPageHeaderContext.Provider>
    </UsageWidgetBodyBatchContext.Provider>
  </UsageWidgetBatchContext.Provider>;
}

/**
 * One plan from the bodies' own platform-resolved inputs. The widget binder has already applied each
 * widget's value → group → page precedence; this only keys and batches the resulting queries.
 */
export function buildUsageWidgetQueryPlan(
  scope: ServerAccountScope | null,
  rows: ReadonlyMap<string, Registration>,
  inventoryQuery?: UsageQuery,
  collecting = false,
): UsageWidgetQueryPlan {
  const queries = collecting ? [] : [...rows.values()].map(row => row.query);
  if (!collecting && inventoryQuery) queries.push(inventoryQuery);
  const input = scope && queries.length ? normalizeUsageQueryBatchInput({ queries }) : null;
  return {
    scope: scope ?? { serverId: '', accountId: '' },
    input,
    batchKey: input ? getUsageQueryBatchKey(input) : null,
    widgets: rows,
  };
}

const INACTIVE_STANDALONE_PLAN = buildUsageWidgetQueryPlan(null, new Map());
const EMPTY_WIDGET_ROWS: ReadonlyMap<string, BoundRegistration> = new Map();

/** Mounted by a page that shows several Usage widgets: their distinct requests travel in one `usage.query`. */
export function UsageWidgetBatchProvider(
  props: Readonly<{
    clauses: UsageWidgetBatchClauses;
    authority?: ServerAccountScopeLifetime | null;
    /** Only an admitted layout may demand reads from its registered bodies. */
    enabled?: boolean;
    callerContext?: ActionExecutorContext;
    callerQuery?: UsageQuery;
    inventoryQuery?: UsageQuery;
    /** A ready layout with no query bodies still needs its filter inventory. */
    inventoryOnly?: boolean;
    /** The admitted layout names query frames before groups finish mounting their children. */
    queryWidgetIds?: readonly string[];
    /** A dependency-only frame can leave the grid while its admitted query remains a source of evidence. */
    retainedWidgetIds?: ReadonlySet<string>;
    /** The Usage page: its header says the period's page-wide facts once, so its bodies don't repeat them. */
    page?: boolean;
    children: React.ReactNode;
  }>,
) {
  const auth = useAuth();
  const accountContext = useUsageWidgetAccountContext(auth.credentials, props.authority);
  const scope = accountContext?.accountLifetime.scope ?? null;
  const selectPrivatePriceOverrides = React.useCallback((state: StorageState) => readHasPrivatePriceOverrides(state, scope), [scope]);
  const hasPrivatePriceOverrides = useStorage(selectPrivatePriceOverrides, PRICE_OVERRIDE_SETTINGS);
  const [rows, setRows] = React.useState<ReadonlyMap<string, BoundRegistration>>(
    () => new Map(),
  );
  const [placements, setPlacements] = React.useState<ReadonlyMap<string, Readonly<{ builtinId?: string; visible: boolean | null }>>>(() => new Map());
  const [refusals, setRefusals] = React.useState<ReadonlySet<string>>(() => new Set());
  const demand = React.useMemo<WidgetFrameDemand>(() => ({
    place(id, builtinId, visible) {
      const placement = { builtinId, visible };
      setPlacements(current => {
        const previous = current.get(id);
        const next = retainShallow(previous, placement);
        return next === previous ? current : new Map(current).set(id, next);
      });
      return () => setPlacements(current => {
        if (current.get(id) !== placement) return current;
        const next = new Map(current); next.delete(id); return next;
      });
    },
    refuse(id, refused) {
      setRefusals(current => {
        if (current.has(id) === refused) return current;
        const next = new Set(current); if (refused) next.add(id); else next.delete(id); return next;
      });
      return () => setRefusals(current => {
        if (!current.has(id)) return current;
        const next = new Set(current); next.delete(id); return next;
      });
    },
  }), []);
  const register = React.useCallback(
    (id: string, registration: BoundRegistration) => {
      setRows((current) =>
        current.get(id)?.key === registration.key && current.get(id)?.clauses === registration.clauses
          && current.get(id)?.style === registration.style
          ? current
          : new Map(current).set(id, registration),
      );
      return () =>
        setRows((current) => {
          if (current.get(id) !== registration) return current;
          const next = new Map(current);
          next.delete(id);
          return next;
        });
    },
    [],
  );
  const inventoryQuery = React.useMemo(() => props.inventoryQuery
    ? buildUsageChartInventoryQuery(props.inventoryQuery) : undefined, [props.inventoryQuery]);
  // Keep the admitted cohort while visible bindings collect. A dependency-only frame can leave the grid
  // while its current registration stays in that cohort and receives evidence updates.
  const admittedRows = React.useRef<ReadonlyMap<string, BoundRegistration>>(EMPTY_WIDGET_ROWS);
  const { retainedWidgetIds, queryWidgetIds, clauses } = props;
  const demandRows = React.useMemo(() => {
    let admitted: Map<string, BoundRegistration> | undefined;
    for (const id of new Set([...(retainedWidgetIds ?? []), ...(queryWidgetIds ?? [])])) {
      // When evidence restores a folded frame, keep its existing admission until the frame binds again.
      if (rows.has(id) || refusals.has(id) || (!retainedWidgetIds?.has(id) && placements.get(id)?.visible === false)) continue;
      const row = admittedRows.current.get(id);
      if (row?.clauses === clauses) (admitted ??= new Map(rows)).set(id, row);
    }
    return admitted ?? rows;
  }, [rows, clauses, retainedWidgetIds, queryWidgetIds, placements, refusals]);
  // An admitted binding already owns its demand during a geometry or renderer rebind.
  const collecting = queryWidgetIds?.some(id => !placements.has(id) && !demandRows.has(id)) === true
    || [...rows.values()].some(row => row.clauses !== clauses)
    || [...placements].some(([id, placement]) => placement.builtinId !== undefined && isUsageQueryWidget(placement.builtinId)
    && !demandRows.has(id) && (placement.visible === null || placement.visible && !refusals.has(id)));
  const plannedInventory = demandRows.size > 0 || props.inventoryOnly || placements.size > 0 ? inventoryQuery : undefined;
  if (!collecting) admittedRows.current = demandRows;
  const planRows = collecting ? admittedRows.current : demandRows;
  const planInventory = collecting ? undefined : plannedInventory;
  const plan = React.useMemo(() => buildUsageWidgetQueryPlan(scope, planRows, planInventory, collecting),
    [scope, planRows, planInventory, collecting]);
  const resource = useUsageWidgetResource({
    credentials: null,
    accountContext,
    enabled: props.enabled !== false,
    retainPendingDemand: true,
    callerContext: props.callerContext,
    callerQuery: props.callerQuery,
    plan,
  });
  const inventoryCollecting = collecting && scope !== null && props.enabled !== false;
  const value = React.useMemo(
    () => ({ resource, accountContext, inventoryQuery, inventoryCollecting, placementRows: planRows, retainedWidgetIds }),
    [resource, accountContext, inventoryQuery, inventoryCollecting, planRows, retainedWidgetIds],
  );
  const { entry, lifetime } = resource;
  // Read admission changes the model Resource independently of what the frames register.
  const bodyBatch = React.useMemo(() => ({ clauses: props.clauses, hasPrivatePriceOverrides, register }),
    [props.clauses, hasPrivatePriceOverrides, register]);
  const bodyResource = React.useMemo(() => ({ entry, lifetime }), [entry, lifetime]);
  const subscribe = useUsageWidgetResourceSubscription(entry);
  const readPresentationReady = React.useCallback(
    () => !inventoryCollecting && entry?.isPresentationReady() !== false, [entry, inventoryCollecting],
  );
  const presentationReady = React.useSyncExternalStore(subscribe, readPresentationReady, readPresentationReady);
  return (
    <UsageWidgetBatchContext.Provider value={value}>
      <UsageWidgetBodyBatchContext.Provider value={bodyBatch}>
        <UsageWidgetPageHeaderContext.Provider value={props.page === true}>
          <WidgetFrameDemandContext.Provider value={demand}>
            <UsageWidgetQueryDemandHostContext.Provider value={UsageWidgetPageDemandHost}>
              <UsageWidgetBodyPresentationReadyContext.Provider value={presentationReady}>
                <UsageWidgetBodyResourceContext.Provider value={bodyResource}>
                  {props.children}
                </UsageWidgetBodyResourceContext.Provider>
              </UsageWidgetBodyPresentationReadyContext.Provider>
            </UsageWidgetQueryDemandHostContext.Provider>
          </WidgetFrameDemandContext.Provider>
        </UsageWidgetPageHeaderContext.Provider>
      </UsageWidgetBodyBatchContext.Provider>
    </UsageWidgetBatchContext.Provider>
  );
}

export function readStandaloneUsageWidgetClauses(): UsageWidgetQueryOverrides {
  const query = resolveUsageWidgetPageInitialQuery({
    nowMs: Date.now(),
    timeZoneOffsetMinutes: -new Date().getTimezoneOffset(),
  });
  const {
    period: _p,
    agents: _a,
    machines: _m,
    projects: _pr,
    sources: _s,
    session: _se,
    costBasis: _c,
    metric: _me,
    breakdown: _b,
    ...clauses
  } = query;
  return clauses;
}

type HowYouWork = NonNullable<UsageQueryResultSlice['howYouWork']>;
/** Source state follows the accounting, activity and Work facts admitted for these chart styles. */
function projectUsageWidgetHowSources(slice: UsageQueryResultSlice, previous: UsageQueryResultSlice | undefined): UsageQueryResultSlice {
  const { quota: _quota, sharedQuota: _sharedQuota, pools: _pools, pooledHeadline: _headline, planInsights: _planInsights, coach: _coach, ...facts } = slice;
  const sources = retainShallow(previous?.sources, readUsageSourceStates(slice, [
    'accounting', ...readUsageChartSources(slice), ...(slice.shownQuery.includeWorkEvidence ? ['work'] : []),
  ]));
  return retainShallow(previous, { ...facts, sources,
    pending: sources.some(source => source.status === 'pending' || source.status === 'not_loaded') });
}
/** These chart presentations consume a subset of the shared private projection, never its other facts.
 * Keep selection at the subscription owner: unused facts are absent from the body view, rather than
 * exposing an old full slice after an equality bailout. Source state follows the consumed facts.
 * This is a UI view, not a usage.query transport result. */
function projectUsageWidgetHowFacts(slice: UsageQueryResultSlice, previous: UsageQueryResultSlice | undefined,
  facts: Partial<HowYouWork>): UsageQueryResultSlice {
  if (!slice.howYouWork) return projectUsageWidgetHowSources(slice, previous);
  // These styles do not draw the calendar's separate day/night activity share.
  // Daylight and the other night-window consumers retain their full projection.
  const agentCalendar = facts.agentCalendar;
  const selected = agentCalendar ? { ...facts, agentCalendar: retainShallow(previous?.howYouWork?.agentCalendar ?? undefined,
    { ...agentCalendar, dayNightActivity: null }) } : facts;
  const howYouWork = retainShallow(previous?.howYouWork, {
    detailStatus: slice.howYouWork.detailStatus, sessionCoverage: slice.howYouWork.sessionCoverage,
    intervals: null, todayInParallel: null, nightShift: null, activity: null, permissions: null, inputs: null, footprint: null,
    ...selected,
  });
  return projectUsageWidgetHowSources({ ...slice, howYouWork }, previous);
}
const projectCalendarFacts: UsageWidgetSliceProjection = (slice, previous) =>
  projectUsageWidgetHowFacts(slice, previous, { agentCalendar: slice.howYouWork?.agentCalendar });
const projectRunLengthFacts: UsageWidgetSliceProjection = (slice, previous) =>
  projectUsageWidgetHowFacts(slice, previous, { runLengths: slice.howYouWork?.runLengths });
const projectRecordFacts: UsageWidgetSliceProjection = (slice, previous) =>
  projectUsageWidgetHowFacts(slice, previous, { agentCalendar: slice.howYouWork?.agentCalendar, runLengths: slice.howYouWork?.runLengths });
const projectIntervalCalendarFacts: UsageWidgetSliceProjection = (slice, previous) => {
  const intervals = slice.howYouWork?.intervals;
  return projectUsageWidgetHowFacts(slice, previous, { agentCalendar: slice.howYouWork?.agentCalendar,
    intervals: intervals ? retainShallow(previous?.howYouWork?.intervals ?? undefined, { ...intervals, night: null }) : null });
};

export function usesUsageModelFlow(breakdown: JsonValue | undefined): boolean {
  return Array.isArray(breakdown) && breakdown.includes('model');
}

const PRICE_OVERRIDE_SETTINGS = { profileScope: true, settingsScope: true, settings: ['usageModelPriceOverridesV1'] } as const;
const noPrivatePriceOverrides = () => false;
function readHasPrivatePriceOverrides({ profileScope, settingsScope, settings }: StorageState,
  scope: ServerAccountScope | null = profileScope): boolean {
  if (!scope) return false;
  const { usageModelPriceOverridesV1 } = readAccountSettingsForScope({
    scope, focusedScope: settingsScope, focusedSettings: settings,
  });
  return Object.keys(usageModelPriceOverridesV1).length > 0;
}

function resolveUsageTimelineDayPeriod(day: string, timeZoneOffsetMinutes: number) {
  const dayStart = resolveUsageCalendarDateStart(day, timeZoneOffsetMinutes);
  const { bucketStartMs, bucketEndMs } = resolveUsageBucketBounds('day', dayStart, timeZoneOffsetMinutes);
  return { startMs: bucketStartMs, endMs: bucketEndMs };
}

export function resolveUsageWidgetQuery(
  clauses: UsageWidgetBatchClauses,
  input: Readonly<Record<string, JsonValue>>,
  widgetId: UsageQueryWidgetId,
  includeQuotaExactHistory: boolean,
  coachGlance = false,
  hasPrivatePriceOverrides = false,
): BoundRegistration | null {
  try {
    const descriptor = readBuiltinWidgetDescriptorV1({ kind: 'builtin', id: widgetId })!;
    const defaults = proposeWidgetInputDefaultBindingsV1(descriptor);
    // The platform has already bound scope. Only own presentation defaults belong here;
    // never let a descriptor's empty scope defaults replace a page or group pin.
    const ownDefaults: Record<string, JsonValue> = Object.fromEntries(descriptor.inputs!.fields.flatMap(field => {
      const binding = field.contextMode === 'own' ? defaults[field.path] : undefined;
      return binding?.kind === 'value' ? [[field.path, binding.value]] : [];
    }));
    const resolvedInput: Record<string, JsonValue> = { ...ownDefaults, ...input };
    const effective = new Set(resolveEffectiveInputFields({ inputHints: descriptor.inputs }, resolvedInput).map(field => field.path));
    // Defaults may not resurrect an own input the platform has made non-applicable for this Style.
    // Scope pins still belong to the binder and are never pruned or re-defaulted here.
    for (const field of descriptor.inputs!.fields) if (field.contextMode === 'own' && !effective.has(field.path)) delete resolvedInput[field.path];
    const { metric, ...queryClauses } = clauses;
    // The Tokens | Cost choice covers the cards that measure one of them, as the page shows it; a card set to another
    // measure (Busy time) keeps it.
    if (metric !== undefined && effective.has('metric') && UsageAccountingMetricSchema.safeParse(resolvedInput.metric).success) resolvedInput.metric = metric;
    const { style, colourBy: _colourBy, day, ...queryInput } = resolvedInput;
    const timeline = widgetId === 'usage_parallel' && style === 'timeline';
    // Widget demand owns activity resolution, irrespective of partial route read clauses.
    // Direct usage.query callers retain their explicit includeActivity/activityResolution semantics.
    const singleSession = typeof input.session === 'string' && input.session.length > 0
      || Array.isArray(input.session) && input.session.length === 1;
    // The Work autopsy renders only for one selected Session. The aggregate
    // Session-value plot/rows consume allocation facts, not private transcripts.
    const autopsy = singleSession && (widgetId === 'usage_session_value'
      || widgetId === 'usage_recap' && style !== 'personalRecords');
    const rhythmMetric = queryInput.metric ?? 'tokens';
    const demand = USAGE_WIDGET_DEMAND[widgetId];
    const readsAccounting = !('includeAccounting' in demand) || demand.includeAccounting;
    const widgetQuery = { ...queryClauses, ...queryInput, includeAccounting: true as const,
      // Bodies own their evidence demand; page clauses cannot force raw rows
      // into a summary body or turn a detailed Work body into a summary.
      includeContributions: false, workProjection: 'detail',
      includeSeries: false, includeInsights: false, includeActivity: false, activityResolution: 'both',
      includeLeaders: false, includeModelTimeline: false, includeEngineTimeline: undefined, includeMessageStats: false, includeQuotaHistory: false, includeQuotaExactHistory, includeComparison: false,
      includeTranscriptEvidence: false, deferUnconvertedTranscripts: undefined, includeCoach: false, includeQuota: false,
      ...demand,
      includePriceCatalog: readsAccounting && hasPrivatePriceOverrides,
      includeQuotaPendingWork: widgetId !== 'usage_resets' && 'includeQuota' in USAGE_WIDGET_DEMAND[widgetId] ? false : undefined,
      ...(widgetId === 'usage_coach' && coachGlance ? { includeTranscriptEvidence: false, deferUnconvertedTranscripts: true } : {}),
      ...(typeof queryInput.includeQuotaHistory === 'boolean' ? { includeQuotaHistory: queryInput.includeQuotaHistory } : {}),
      // Ranked rows consume accounting totals and selected breakdowns. Crew
      // also consumes the Agent calendar; neither style reads quota, series or timelines.
      ...(widgetId === 'usage_breakdowns' ? { includeActivity: style === 'crew' } : {}),
      ...(widgetId === 'usage_flow' ? style === 'agentRiver'
        ? { includeSeries: false, includeActivity: true }
        : usesUsageModelFlow(queryInput.breakdown)
          ? { includeModelTimeline: true, includeEngineTimeline: false }
          : { includeEngineTimeline: true } : {}),
      ...(widgetId === 'usage_rhythm' ? {
        includeInsights: style === 'heatmap' || style === 'weekdayHour',
        ...(style === 'sky' && rhythmMetric === 'cost' && _colourBy === 'leadingAgent'
          ? { granularity: 'day', includeEngineTimeline: true } : {}),
        includeSessionEvidence: rhythmMetric !== 'tokens' && rhythmMetric !== 'cost',
        includeTranscriptEvidence: rhythmMetric === 'steering',
      } : {}),
      ...(timeline ? { includeActivity: false } : {}),
      ...(widgetId === 'usage_recap' ? style === 'personalRecords'
        ? { includeInsights: false, includeLeaders: false, includeCoach: false, workProjection: 'summary' }
        // The report draws the period by Agent second (the stock Usage flow body, acceptance 78 N4): it reads the series.
        : { breakdown: ['agent'], includeSeries: true, includeEngineTimeline: true,
          // Aggregate reports and local Story playback use retained facts.
          ...(!autopsy ? { deferUnconvertedTranscripts: true as const } : {}) } : {}),
      ...(widgetId === 'usage_run_length' && style === 'galaxy' ? { includeActivity: true } : {}),
      ...(autopsy ? { includeWorkEvidence: true, includeSessionEvidence: true, includeTranscriptEvidence: true } : {}),
    };
    const period = 'period' in widgetQuery ? widgetQuery.period : undefined;
    const query = normalizeUsageQuery({
      ...widgetQuery,
      // The Timeline draws one day: the chosen one, else today. A longer period would judge that day by other days' usage
      // and call a quiet one unreadable. An exact range stays, because it can itself name a past day.
      ...(timeline ? {
        period: typeof day === 'string' && day ? resolveUsageTimelineDayPeriod(day, widgetQuery.timeZoneOffsetMinutes ?? 0)
          : isJsonObject(period) && period.startMs !== undefined ? period : { relative: 'today' },
      } : {}),
      // Compact cards can show their Session facts before a card needing transcripts mounts.
      deferUnconvertedTranscripts: widgetQuery.includeSessionEvidence && !widgetQuery.includeTranscriptEvidence && !widgetQuery.includeCoach
        ? true : widgetQuery.deferUnconvertedTranscripts,
    });
    const projectSlice = widgetId === 'usage_rhythm' && (style === 'sky' || style === 'weekTide') ? projectCalendarFacts
      : (widgetId === 'usage_parallel' && (style === 'lanes' || style === 'dial')
        || widgetId === 'usage_planet' && style === undefined) ? projectIntervalCalendarFacts
      : widgetId === 'usage_run_length' && style === 'runLength' ? projectRunLengthFacts
      : widgetId === 'usage_recap' && style === 'personalRecords' ? projectRecordFacts
      : widgetId === 'usage_human_loop' && style === 'tide'
        || widgetId === 'usage_rhythm' && style === 'daylight' ? projectUsageWidgetHowSources : undefined;
    return { query, key: getUsageQueryKey(query), clauses, projectSlice, ...(typeof style === 'string' ? { style } : {}) };
  } catch {
    return null;
  }
}

/** Register the query from the already admitted widget input, independently of its renderer. */
export function useUsageWidgetDemand(
  input: Readonly<Record<string, JsonValue>>,
  widgetId: UsageQueryWidgetId,
  coachGlance = false,
): Readonly<{
  id: string;
  registration: BoundRegistration | null;
  acquireExactHistory(): () => void;
}> {
  const batch = React.useContext(UsageWidgetBodyBatchContext);
  const ownId = React.useId();
  const id = React.useContext(WidgetFrameInstanceIdContext) ?? ownId;
  const [standaloneClauses] = React.useState(() => batch?.clauses ?? readStandaloneUsageWidgetClauses());
  const clauses = batch?.clauses ?? standaloneClauses;
  const inputKey = JSON.stringify(input);
  const [exactReaders, setExactReaders] = React.useState(0);
  const acquireExactHistory = React.useCallback(() => {
    setExactReaders(value => value + 1);
    return () => setExactReaders(value => value - 1);
  }, []);
  const includeQuotaExactHistory = exactReaders > 0;
  const ownPrivatePriceOverrides = useStorage(batch ? noPrivatePriceOverrides : readHasPrivatePriceOverrides,
    batch ? undefined : PRICE_OVERRIDE_SETTINGS);
  const hasPrivatePriceOverrides = batch?.hasPrivatePriceOverrides ?? ownPrivatePriceOverrides;
  const registration = React.useMemo(
    () => resolveUsageWidgetQuery(clauses, input, widgetId, includeQuotaExactHistory, coachGlance, hasPrivatePriceOverrides),
    [clauses, inputKey, widgetId, includeQuotaExactHistory, coachGlance, hasPrivatePriceOverrides],
  );
  const register = batch?.register;
  React.useLayoutEffect(
    () => (registration && register ? register(id, registration) : undefined),
    [register, id, registration],
  );
  return React.useMemo(() => ({ id, registration, acquireExactHistory }), [id, registration, acquireExactHistory]);
}

/** Coach changes query shape with size. Frame measurements belong to the renderers of other widgets. */
export function UsageCoachGlanceDemand(props: Readonly<{ children: (coachGlance: boolean) => React.ReactElement }>) {
  return props.children(isUsageCoachGlance(useWidgetPresentation()));
}

const UsageWidgetPageDemandHost = React.memo(function UsageWidgetPageDemandHost(props: UsageWidgetQueryDemandHostProps) {
  if (props.id === 'usage_coach') return (
    <UsageCoachGlanceDemand>
      {coachGlance => <UsageWidgetPageDemand {...props} coachGlance={coachGlance} />}
    </UsageCoachGlanceDemand>
  );
  return <UsageWidgetPageDemand {...props} />;
});

const UsageWidgetPageDemand = React.memo(function UsageWidgetPageDemand(props: UsageWidgetQueryDemandHostProps & Readonly<{ coachGlance?: boolean }>) {
  const demand = useUsageWidgetDemand(props.input, props.id, props.coachGlance);
  const presentationReady = React.useContext(UsageWidgetBodyPresentationReadyContext);
  return props.children(demand, presentationReady || !demand.registration?.query.includeAccounting);
});

export function useUsageWidgetDemandModel(demand: UsageWidgetDemand): UsageWidgetBodyModel {
  const batchResource = React.useContext(UsageWidgetBodyResourceContext);
  const auth = useAuth();
  const standalone = batchResource === null;
  const viewer = useActiveServerAccountScope(undefined, standalone);
  const { id, registration } = demand;
  const scope = React.useMemo(
    () =>
      viewer
        ? { serverId: viewer.serverId, accountId: viewer.accountId }
        : null,
    [viewer?.serverId, viewer?.accountId],
  );
  const ownPlan = React.useMemo(
    () => standalone
      ? buildUsageWidgetQueryPlan(scope, registration ? new Map([[id, registration]]) : new Map())
      : INACTIVE_STANDALONE_PLAN,
    [standalone, scope, registration, id],
  );
  const own = useUsageWidgetResource({
    credentials: auth.credentials,
    enabled: standalone && auth.credentials != null,
    plan: ownPlan,
  });
  const rows = React.useMemo(() => registration ? [registration] : NO_WIDGET_QUERIES, [registration]);
  return useUsageWidgetQueryModel(batchResource ?? own, id, rows, undefined, registration?.projectSlice);
}

/** Standalone or synchronously rendered bodies use the same registration and Resource. */
export function useUsageWidgetModel(input: Readonly<Record<string, JsonValue>>, widgetId: UsageQueryWidgetId, coachGlance?: boolean) {
  const demand = useUsageWidgetDemand(input, widgetId, coachGlance);
  const model = useUsageWidgetDemandModel(demand);
  return { model, query: demand.registration?.query ?? null, acquireExactHistory: demand.acquireExactHistory };
}

const EMPTY_RESULTS: readonly UsageQueryResultSlice[] = Object.freeze([]);

/**
 * The page batch's decoded slices for page chrome (filter options, freshness line). It reads the same
 * Resource live admission as the widgets. A static subscriber would acquire a separate baseline.
 */
function useDecodedUsageWidgetBatchSelection<T>(select: (slices: readonly UsageQueryResultSlice[]) => T,
    equal: (left: T, right: T) => boolean): T {
    const batch = React.useContext(UsageWidgetBatchContext);
    const entry = batch?.resource.entry ?? null;
    const subscribe = useUsageWidgetResourceSubscription(entry);
    const lifetime = batch?.resource.lifetime;
    const getSnapshot = React.useMemo(() => {
        let previous: { value: PluginUiResourceSnapshot['value']; slices: readonly UsageQueryResultSlice[]; selected: T } | undefined;
        return () => {
            const value = lifetime?.isCurrent() === true ? entry?.getSnapshot().value : undefined;
            if (previous && previous.value === value) return previous.selected;
            let slices = EMPTY_RESULTS;
            if (value) {
                try { slices = decodeUsageQueryResource(value).results; } catch { /* No decoded facts yet. */ }
            }
            const selected = previous?.slices === slices ? previous.selected : select(slices);
            const retained = previous && (previous.slices === slices || equal(previous.selected, selected)) ? previous.selected : selected;
            previous = { value, slices, selected: retained };
            return retained;
        };
    }, [entry, lifetime, select, equal]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Supplies admitted widget results and the subset still contributing visible content. */
export function useUsageWidgetBatchSelection<T>(select: (slices: readonly UsageQueryResultSlice[], visible: readonly UsageQueryResultSlice[]) => T,
    equal: (left: T, right: T) => boolean): T {
    const batch = React.useContext(UsageWidgetBatchContext);
    const plan = batch?.resource.plan;
    const retainedWidgetIds = batch?.retainedWidgetIds;
    const { admittedKeys, visibleKeys } = React.useMemo(() => {
        const admittedKeys = new Set<string>();
        const visibleKeys = new Set<string>();
        for (const [id, widget] of plan?.widgets ?? []) {
            admittedKeys.add(widget.key);
            if (!retainedWidgetIds?.has(id)) visibleKeys.add(widget.key);
        }
        return { admittedKeys, visibleKeys };
    }, [plan, retainedWidgetIds]);
    const selectDisplayed = React.useCallback((slices: readonly UsageQueryResultSlice[]) => {
        const admitted = slices.filter(slice => admittedKeys.has(slice.key));
        return select(admitted, admittedKeys.size === visibleKeys.size ? admitted : admitted.filter(slice => visibleKeys.has(slice.key)));
    }, [select, admittedKeys, visibleKeys]);
    return useDecodedUsageWidgetBatchSelection(selectDisplayed, equal);
}

export type UsageWidgetPlacementRead = (id: string) => Readonly<{ slice: UsageQueryResultSlice | undefined; style?: string }> | undefined;

/** Select presentation facts against the query the widget binder admitted for that placement. */
export function useUsageWidgetPlacementSelection<T>(select: (read: UsageWidgetPlacementRead) => T,
    equal: (left: T, right: T) => boolean): T {
    const batch = React.useContext(UsageWidgetBatchContext);
    const widgets = batch?.placementRows;
    const lifetime = batch?.resource.lifetime;
    const clauses = React.useContext(UsageWidgetBodyBatchContext)?.clauses;
    const selectPlacements = React.useCallback((slices: readonly UsageQueryResultSlice[]) => {
        const byKey = new Map(slices.map(slice => [slice.key, slice]));
        return select(id => {
            const row = widgets?.get(id);
            if (!row || row.clauses !== clauses) return undefined;
            const slice = byKey.get(row.key);
            return { slice, ...(row.style === undefined ? {} : { style: row.style }) };
        });
    }, [select, widgets, clauses]);
    const value = useDecodedUsageWidgetBatchSelection(selectPlacements, equal);
    const admitted = React.useRef<Readonly<{ value: T; select: typeof select; clauses: typeof clauses; lifetime: typeof lifetime }>>(null);
    // Folding a group child can rebind its siblings. While their already-admitted
    // layout collects again, keep its decision until that cohort can be read.
    const previous = admitted.current;
    if (batch?.inventoryCollecting && previous && previous.select === select
        && previous.clauses === clauses && previous.lifetime === lifetime) return previous.value;
    admitted.current = { value, select, clauses, lifetime };
    return value;
}

const selectSlices = (slices: readonly UsageQueryResultSlice[]) => slices;
const sameSlices = (left: readonly UsageQueryResultSlice[], right: readonly UsageQueryResultSlice[]) =>
    left.length === right.length && left.every((slice, index) => slice === right[index]);

export function useUsageWidgetBatchSlices(): readonly UsageQueryResultSlice[] {
    return useUsageWidgetBatchSelection(selectSlices, sameSlices);
}

/**
 * The shown page's one history read: a displayed query that reads Sessions' activity (accounting and Session
 * evidence), limited to the route Session when present, then preferring the page period and transcript evidence.
 */
export function useUsageWidgetBatchHistory(admittedPeriod?: UsageQuery['period'], sessionId?: string): UsageHistoryModel {
    const batch = React.useContext(UsageWidgetBatchContext);
    const plan = batch?.resource.plan;
    const pagePeriod = admittedPeriod ?? batch?.inventoryQuery?.period;
    const query = React.useMemo(() => {
        if (!plan) return null;
        const rows = [...plan.widgets.values()].flatMap(row => row.query && row.key && row.query.includeAccounting && row.query.includeSessionEvidence
            && (sessionId === undefined || (row.query.session?.length === 1 && row.query.session[0] === sessionId))
            ? [{ query: row.query, key: row.key }] : [])
            .sort((a, b) => Number(sameStrictJsonValue(b.query.period, pagePeriod)) - Number(sameStrictJsonValue(a.query.period, pagePeriod))
                || Number(b.query.includeTranscriptEvidence) - Number(a.query.includeTranscriptEvidence) || a.key.localeCompare(b.key));
        return rows[0] ? { query: rows[0].query, authority: plan.scope } : null;
    }, [plan, pagePeriod, sessionId]);
    return useUsageHistory({ accountContext: batch?.accountContext ?? null, query });
}

/** Select inventory facts before React through the page's canonical request, lifetime and Resource owner. */
export function useUsageWidgetBatchInventorySelection<T>(select: (slice: UsageQueryResultSlice | null, optionsPending: boolean) => T,
    equal: (left: T, right: T) => boolean, options?: Readonly<{ includeUnread: boolean }>): T {
    const batch = React.useContext(UsageWidgetBatchContext);
    const query = batch?.inventoryQuery;
    const rows = React.useMemo(() => query ? [{ query, key: getUsageQueryKey(query) }] : [], [query]);
    const collecting = query !== undefined && batch?.inventoryCollecting === true;
    const selectInventory = React.useCallback((slice: UsageQueryResultSlice | null, pending: boolean) =>
        select(slice, collecting || pending), [select, collecting]);
    return useUsageWidgetQuerySliceSelection(batch?.resource ?? null, 'inventory', rows, selectInventory, equal,
        options?.includeUnread ? hasAccountingAnswer : hasAccounting, hasAccountingAnswer);
}

function readsAgentRecordingCoverage(query: UsageQuery): boolean {
    // The toolbar inventory removes these scopes too. Only use its buckets for
    // an Agent filter whose other scope dimensions match the inventory.
    return query.agents.length > 0 && query.machines.length === 0 && query.projects.length === 0 && query.sources.length === 0;
}

function buildUsageChartInventoryQuery(query: UsageQuery): UsageQuery {
    const inventory = buildUsageScopeInventoryQuery(query);
    return readsAgentRecordingCoverage(query) ? { ...inventory, includeSeries: true } : inventory;
}

export function useUsageAgentRecordingBuckets(query: UsageQuery): ReadonlySet<number> | undefined {
    const inventoryKey = React.useMemo(() => readsAgentRecordingCoverage(query)
        ? getUsageQueryKey(buildUsageChartInventoryQuery(query)) : undefined, [query]);
    const selectRecordedSeries = React.useCallback((slice: UsageQueryResultSlice | null) =>
        inventoryKey !== undefined && slice?.key === inventoryKey ? slice.accounting?.series : undefined, [inventoryKey]);
    const series = useUsageWidgetBatchInventorySelection(selectRecordedSeries, Object.is);
    return React.useMemo(() => series && new Set(series.filter(bucket => bucket.eventCount > 0).map(bucket => bucket.bucketStartMs)), [series]);
}

const selectInventorySlice = (slice: UsageQueryResultSlice | null) => slice ?? undefined;

/** Unnarrowed choices share the page's canonical request, lifetime, decode and Resource owner. */
export function useUsageWidgetBatchInventorySlice(): UsageQueryResultSlice | undefined {
    return useUsageWidgetBatchInventorySelection(selectInventorySlice, Object.is);
}

const NO_COST_BASES: readonly UsageQuery['costBasis'][] = Object.freeze([]);
const hasAccounting = (slice: UsageQueryResultSlice) => slice.accounting !== undefined;
type CostBasisReading = Omit<UsageWidgetCostBasis, 'pending'>;
function selectCostBasis(slice: UsageQueryResultSlice | null): CostBasisReading {
    if (!slice?.accounting) return { options: NO_COST_BASES, resolvedKind: null, appCalls: false };
    const mode = slice.shownQuery.costBasis;
    // Use the accounting cost projection that supplies the lead's chip, including repricing and compact results.
    const { selection } = projectUsagePageCost(slice.accounting, mode);
    return {
        options: resolveAvailableCostModes(slice.accounting.totals.cost),
        resolvedKind: selection?.kind ?? null,
        appCalls: readUsageAppCallsEnvironmentIds(slice.shownQuery.sources) !== null,
    };
}
const sameCostBasis = (left: CostBasisReading, right: CostBasisReading) =>
    left.resolvedKind === right.resolvedKind && left.appCalls === right.appCalls
    && left.options.length === right.options.length && left.options.every((mode, index) => mode === right.options[index]);

/**
 * An accounting row has answered once its slice carries accounting or names its accounting source settled
 * (failed, unavailable): only then can the choices be final.
 */
const hasAccountingAnswer = (slice: UsageQueryResultSlice) => hasAccounting(slice)
    || readUsageSourceStates(slice, ['accounting']).some(source => source.status !== 'pending' && source.status !== 'not_loaded');
const sameCostBasisWithPending = (left: UsageWidgetCostBasis, right: UsageWidgetCostBasis) =>
    left.pending === right.pending && sameCostBasis(left, right);

export type UsageWidgetCostBasis = Readonly<{
    options: readonly UsageQuery['costBasis'][];
    resolvedKind: UsagePageCostSelection['kind'] | null;
    appCalls: boolean;
    /** The displayed accounting reads have not answered yet, so the choices are still unknown. */
    pending: boolean;
}>;

/**
 * The cost-basis choices and whether they are still unknown, decided once from the displayed widgets that read
 * accounting. Allowance-only widgets (Capacity, Projections, Resets) never answer it, so the page's chip neither
 * drops before the choices arrive nor waits on them. Period acquisition does not withdraw the choices.
 */
export function useUsageWidgetBatchCostBasis(): UsageWidgetCostBasis {
    return useUsageWidgetCostBasis(React.useContext(UsageWidgetBatchContext)?.resource ?? null);
}

function useUsageWidgetCostBasis(resource: UsageWidgetResource | null): UsageWidgetCostBasis {
    const plan = resource?.plan;
    const rows = React.useMemo(() => {
        if (!plan) return [];
        const displayed = new Map([...plan.widgets.values()].flatMap(widget => widget.key && widget.query
            ? [[widget.key, { key: widget.key, query: widget.query }] as const] : []));
        if (displayed.size === 0) return [];
        const queries = plan.input?.queries ?? normalizeUsageQueryBatchInput({ queries: [...displayed.values()].map(widget => widget.query) }).queries;
        return queries.flatMap(query => {
            if (query.includeAccounting === false) return [];
            const widget = displayed.get(getUsageQueryKey(query));
            return widget ? [widget] : [];
        });
    }, [plan]);
    // While the cohort is still collecting (no batch yet), the accounting rows are not known either.
    const awaitingAccounting = rows.length > 0 || plan?.input === null;
    const select = React.useCallback((slice: UsageQueryResultSlice | null, answered: boolean) => {
        const basis = selectCostBasis(slice);
        return { ...basis, pending: basis.options.length === 0 && !answered && awaitingAccounting };
    }, [awaitingAccounting]);
    return useUsageWidgetQuerySliceWithAnswer(resource, rows, select, sameCostBasisWithPending, hasAccounting, hasAccountingAnswer);
}

/**
 * The page's one Retry for a failed shared read, said beside the header's "Couldn't read …" fact. Every body
 * reads the same batch entry, so re-reading it is what each body's own Retry would do; outside a page, null.
 */
export function useUsageWidgetPageRetry(): ((callerContext?: ActionExecutorContext) => Promise<ActionExecuteResult>) | null {
    const batch = React.useContext(UsageWidgetBatchContext);
    const entry = batch?.resource.entry ?? null;
    const lifetime = batch?.resource.lifetime ?? null;
    return React.useMemo(() => entry ? (callerContext?: ActionExecutorContext) =>
        retryUsageWidgetResource(entry, lifetime, { callerContext, failedOnly: true }) : null, [entry, lifetime]);
}

/**
 * Every displayed read of the page asked for accounting, answered, and recorded nothing in its period (an empty period
 * is 0, never unknown). The page header says so once with its next step; a body that would repeat it holds one quiet
 * line instead (`UsageBodyNothingYet`). A failed or pending read is not "nothing", so it never qualifies.
 */
export function readUsagePageNothingRecorded(slices: readonly UsageQueryResultSlice[]): boolean {
    const read = slices.filter(slice => slice.requestedQuery.includeAccounting);
    return read.length > 0 && read.every(slice => !slice.pending && slice.accounting?.totals.eventCount === 0);
}

/** On the Usage page only: elsewhere (Home, a Project) a body keeps saying its own empty state. */
export function useUsageWidgetPageNothingRecorded(): boolean {
    const page = React.useContext(UsageWidgetPageHeaderContext);
    const nothing = useUsageWidgetBatchSelection(readUsagePageNothingRecorded, Object.is);
    return page && nothing;
}
