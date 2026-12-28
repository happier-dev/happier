import * as React from 'react';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isDeferredApprovalResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { UsageQuerySchema, getUsageQueryKey, type UsageAccountingMetric, type UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import type { SessionRouteHydrationState } from '@/sync/domains/session/sessionRouteHydrationState';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useOptionalCurrentUiContextReader, usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import type { CurrentUiContextMountedEnrichment, CurrentUiContextMountedCommand } from '@/components/appShell/currentUiContext/currentUiContextModel';
import type { CurrentUiContextVoiceInvocationOutcome } from '@/components/appShell/currentUiContext/currentUiContextVoiceToolPort';
import { executeMountedCurrentUiContextCommand, projectActionResultForCurrentUiCommand } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useCurrentUiContextComposedCommands, useCurrentUiContextLocalCommandDefinitions, type CurrentUiContextCommandInvocation } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { USAGE_PERIODS, getUsagePeriodDefinition, type UsagePeriod } from '@/sync/api/account/usagePeriods';
import { t } from '@/text';
import { formatUsageCalendarPeriod } from '@/sync/domains/usage/usageCalendarPresentation';
import { usageTokensCostMetricOptions } from './UsageFilterBar';
import type { UsageHistoryModel } from './useUsageHistory';
import { describeUsageHistoryRead } from './widgets/usageBodyKit';
import { applyUsageWidgetPageScope, describeUsageWidgetSlotValue, readUsageWidgetPageContext, readUsageWidgetPageScope, readUsageWidgetQueryOverrides, resolveUsageWidgetPageInitialQuery,
    resolveUsageWidgetPeriod, type UsageWidgetPageInitialFilters, type UsageWidgetPageScope, type UsageWidgetQueryOverrides } from './usageWidgetPageContext';
import type { UsageRouteAllowance } from './usageRouteParams';

export type UsageWidgetPageContextInput = Readonly<{
    authority: ServerAccountScopeLifetime | null;
    initialFilters?: UsageWidgetPageInitialFilters;
    /** Comes from the existing Session route's successful scope/hydration admission. */
    sessionId?: string;
    active?: boolean;
    nowMs?: number;
    timeZoneOffsetMinutes?: number;
    onFiltersChange?: (filters: UsageWidgetPageInitialFilters) => void;
}>;

export type UsageWidgetPageContextState = Readonly<{
    scope: UsageWidgetPageScope;
    providedContext: ReturnType<typeof readUsageWidgetPageContext>;
    queryOverrides: UsageWidgetQueryOverrides;
    visitMetric: UsageAccountingMetric | undefined;
    /** Route intent only; the area binding remains the selected-layout owner. */
    initialLayoutId: string | null;
    /** The allowance the current route names, for Plans. */
    allowance: UsageRouteAllowance | null;
    callerContext?: ActionExecutorContext;
    callerQuery?: UsageQuery;
    isCurrent: boolean;
    setScope(patch: Partial<UsageWidgetPageScope>, callerContext?: ActionExecutorContext): boolean;
    setPeriod(period: UsagePeriod, callerContext?: ActionExecutorContext): boolean;
    setVisitMetric(metric: UsageAccountingMetric, callerContext?: ActionExecutorContext): boolean;
}>;

/** One page filter state; widgets keep presentation inputs and area owns layout selection. */
export function useUsageWidgetPageContext(input: UsageWidgetPageContextInput): UsageWidgetPageContextState {
    // Named-layout navigation belongs to the area, and the allowance is presentation: neither restarts the page's period.
    const initialKey = JSON.stringify(input.initialFilters ? { ...input.initialFilters, layoutId: undefined, allowance: undefined } : null);
    const initialize = () => {
        const { metric, ...baseQuery } = resolveUsageWidgetPageInitialQuery({ initialFilters: input.initialFilters, sessionId: input.sessionId,
            nowMs: input.nowMs ?? Date.now(), timeZoneOffsetMinutes: input.timeZoneOffsetMinutes ?? -new Date().getTimezoneOffset() });
        const query: UsageQuery = { ...baseQuery, metric: 'tokens' };
        return { authority: input.authority, initialKey, sessionId: input.sessionId, query,
            visitMetric: input.initialFilters?.metric === undefined ? undefined : metric,
            edited: false, retired: false, callerContext: undefined as ActionExecutorContext | undefined };
    };
    const [stored, setState] = React.useState(initialize);
    let state = stored;

    // Reconcile before deriving the widget context. An echo of the page's filters
    // must keep its admitted layout context even on the first render after a URL change.
    if (state.authority !== input.authority || state.sessionId !== input.sessionId || state.initialKey !== initialKey) {
        const next = initialize();
        const echoesSelection = state.authority === input.authority && state.sessionId === input.sessionId
            && state.visitMetric === next.visitMetric && getUsageQueryKey(state.query) === getUsageQueryKey(next.query);
        state = echoesSelection ? { ...state, initialKey } : next;
        setState(state);
    }
    const isCurrent = input.active !== false && !state.retired && input.authority?.isCurrent() === true;
    const canChange = React.useCallback(() => input.active !== false && input.authority?.isCurrent() === true,
        [input.active, input.authority]);
    React.useLayoutEffect(() => {
        const authority = input.authority;
        if (!authority) return;
        const subscription = authority.onRetire(() => setState(current => current.authority === authority && !current.retired
            ? { ...current, retired: true } : current));
        return () => subscription.dispose();
    }, [input.authority]);

    const setScope = React.useCallback((patch: Partial<UsageWidgetPageScope>, callerContext?: ActionExecutorContext): boolean => {
        if (!canChange()) return false;
        setState(current => {
            if (!canChange() || current.authority !== input.authority || current.retired
                || current.sessionId !== input.sessionId || current.initialKey !== initialKey) return current;
            const query = applyUsageWidgetPageScope(current.query, patch, input.sessionId);
            return getUsageQueryKey(query) === getUsageQueryKey(current.query) ? current : { ...current, query, callerContext, edited: true };
        });
        return true;
    }, [canChange, input.authority, input.sessionId, initialKey]);
    const setPeriod = React.useCallback((period: UsagePeriod, callerContext?: ActionExecutorContext): boolean => {
        if (!canChange()) return false;
        setState(current => {
            if (!canChange() || current.authority !== input.authority || current.retired
                || current.sessionId !== input.sessionId || current.initialKey !== initialKey) return current;
            const query = UsageQuerySchema.parse({ ...current.query,
                ...resolveUsageWidgetPeriod(period, input.nowMs ?? Date.now(), current.query.timeZoneOffsetMinutes) });
            return getUsageQueryKey(query) === getUsageQueryKey(current.query)
                ? current : { ...current, query, callerContext, edited: true };
        });
        return true;
    }, [canChange, input.authority, input.nowMs, input.sessionId, initialKey]);
    // Link and toolbar choices share the visit lens. The admitted layout context
    // stays stable because a display choice changes no scope or inventory query.
    const { visitMetric } = state;
    const setVisitMetric = React.useCallback((metric: UsageAccountingMetric, callerContext?: ActionExecutorContext): boolean => {
        if (!canChange() || callerContext?.signal?.aborted) return false;
        setState(current => {
            if (!canChange() || current.authority !== input.authority || current.retired
                || current.sessionId !== input.sessionId || current.initialKey !== initialKey || current.visitMetric === metric)
                return current;
            return { ...current, visitMetric: metric, callerContext, edited: true };
        });
        return true;
    }, [canChange, input.authority, input.sessionId, initialKey]);
    const scope = React.useMemo(() => readUsageWidgetPageScope(state.query), [state.query]);
    const providedContext = React.useMemo(() => isCurrent ? readUsageWidgetPageContext(scope) : {}, [isCurrent, scope]);
    const queryOverrides = React.useMemo<UsageWidgetQueryOverrides>(() => readUsageWidgetQueryOverrides(state.query), [state.query]);
    const onFiltersChange = React.useRef(input.onFiltersChange);
    React.useLayoutEffect(() => { onFiltersChange.current = input.onFiltersChange; }, [input.onFiltersChange]);
    React.useEffect(() => {
        if (isCurrent && state.edited) onFiltersChange.current?.({ period: scope.period.relative, metric: visitMetric,
            costMode: scope.costBasis, focus: null, scope, queryOverrides });
    }, [isCurrent, state.edited, visitMetric, scope, queryOverrides]);

    const callerQuery = React.useMemo(() => state.callerContext
        ? { ...state.query, metric: visitMetric ?? 'tokens' } satisfies UsageQuery : undefined, [state.callerContext, state.query, visitMetric]);
    return { scope, providedContext, queryOverrides, visitMetric,
        initialLayoutId: input.initialFilters?.layoutId ?? null,
        allowance: input.initialFilters?.allowance ?? null,
        callerContext: state.callerContext, callerQuery, isCurrent, setScope, setPeriod, setVisitMetric };
}

export type UsageWidgetPagePublicationInput = Readonly<{
    page: UsageWidgetPageContextState;
    sessionRouteHydration?: SessionRouteHydrationState;
    authority: ServerAccountScopeLifetime | null;
    active?: boolean;
    layoutId?: string;
    layouts?: readonly Readonly<{ id: string; name: string }>[];
    selectMetric?: (metric: UsageAccountingMetric, callerContext?: ActionExecutorContext) => boolean | Promise<boolean | CurrentUiContextVoiceInvocationOutcome>;
    /** Incumbent analytics availability; an unknown inventory is supplied as []. */
    costBasisOptions: readonly UsageWidgetPageScope['costBasis'][];
    selectLayout?: (layoutId: string, callerContext?: ActionExecutorContext) => Promise<ActionExecuteResult>;
    retryRead?: (callerContext?: ActionExecutorContext) => Promise<ActionExecuteResult>;
    retryLayouts?: (callerContext?: ActionExecutorContext) => Promise<ActionExecuteResult>;
    filterCommands?: readonly Readonly<{ field: string; id: string; title: string; invoke(callerContext?: ActionExecutorContext): boolean | Promise<boolean> }>[];
    /** The shown wide window's history read (`useUsageHistory`); its Read now and Cancel are page commands. */
    history?: UsageHistoryModel | null;
}>;

/**
 * The history read's one header fact. Sessions not read yet and a running read carry their control (Read now,
 * Cancel); Sessions that stay unreadable are quiet partial coverage with no control beside them.
 */
export type UsagePageHistoryFact = Readonly<{ text: string; failed: boolean; label?: string; accessibilityLabel?: string; onPress?(): void }>;

function pageCommandKey(kind: string, ...ids: string[]): string {
    return JSON.stringify([kind, ...ids]);
}

/** Keep command-composition updates at the publication, outside the page's rendered content. */
function UsageWidgetPagePublication(props: Readonly<{ enrichment: CurrentUiContextMountedEnrichment | null }>) {
    const descendantCommands = useCurrentUiContextComposedCommands();
    const enrichment = React.useMemo(() => props.enrichment === null ? null : {
        ...props.enrichment,
        commands: [...(props.enrichment.commands ?? []), ...descendantCommands],
    }, [props.enrichment, descendantCommands]);
    usePublishCurrentUiContext(enrichment);
    return null;
}

/** Called after the area binding, so its inventory/selection stays at the platform owner. */
export function usePublishUsageWidgetPageContext(input: UsageWidgetPagePublicationInput): Readonly<{
    /** Render beside page content; descendant command publication does not redraw that content. */
    publication: React.ReactElement;
    selectLayout(layoutId: string, callerContext?: ActionExecutorContext): Promise<boolean>;
    selectVisitMetric(metric: UsageAccountingMetric): Promise<boolean>;
    selectPeriod(period: UsagePeriod, callerContext?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation): Promise<boolean>;
    selectCostBasis(costBasis: UsageWidgetPageScope['costBasis'], callerContext?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation): Promise<boolean>;
    selectFilter(field: string, id: string, callerContext?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation): Promise<boolean>;
    retryRead(): Promise<boolean>;
    retryLayouts(): Promise<boolean>;
    /** The history read's one fact and control for the page header; null once every Session was read. */
    history: UsagePageHistoryFact | null;
}> {
    const { page } = input;
    const reader = useOptionalCurrentUiContextReader();
    const execution = useMountedActionExecution(input.authority?.scope);
    const latest = React.useRef(input);
    latest.current = input;
    const mounted = React.useRef(true);
    React.useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const canChange = React.useCallback(() => mounted.current && latest.current.active !== false && latest.current.page.isCurrent
        && latest.current.authority === input.authority && input.authority?.isCurrent() === true,
        [input.authority]);
    const applyLayout = React.useCallback(async (layoutId: string, callerContext?: ActionExecutorContext) => {
        const current = latest.current;
        if (!canChange() || callerContext?.signal?.aborted || !current.selectLayout || !current.layouts?.some(layout => layout.id === layoutId)) return false;
        // The selection owner admits the effect and acknowledges its outcome.
        // That effect may retire this publication; keep its known settlement.
        return projectActionResultForCurrentUiCommand(await current.selectLayout(layoutId, callerContext));
    }, [canChange]);

    const describedHistory = describeUsageHistoryRead(input.history?.state ?? null);
    // A page read that failed is said once with one Retry; that Retry rereads the unreadable Sessions too.
    const historyAbsorbed = describedHistory?.failed === true && input.retryRead !== undefined;
    const historyRead = historyAbsorbed ? null : describedHistory;
    const historyTitle = historyRead ? t(historyRead.operation === 'cancel' ? 'usage.board.page.historyCancelCommand' : 'usage.board.page.historyReadCommand') : null;
    const runHistory = React.useCallback(async (operation: 'read' | 'cancel', invocation?: CurrentUiContextCommandInvocation): Promise<ActionExecuteResult> => {
        const history = latest.current.history;
        if (!canChange() || !history) return { ok: false, errorCode: 'stale_surface', error: 'stale_surface' };
        return operation === 'cancel' ? history.cancel(invocation) : history.readNow(invocation);
    }, [canChange]);

    const definitions = useCurrentUiContextLocalCommandDefinitions([
        ...USAGE_PERIODS.map(period => ({ key: pageCommandKey('period', period),
            title: t(getUsagePeriodDefinition(period).translationKey), invoke: (_input?: unknown, context?: ActionExecutorContext) => page.setPeriod(period, context) })),
        ...(input.selectMetric ? usageTokensCostMetricOptions().map(({ id, label }) => ({
            key: pageCommandKey('metric', id), title: label,
            invoke: (_input?: unknown, context?: ActionExecutorContext) => latest.current.selectMetric?.(id, context) ?? false,
        })) : []),
        ...input.costBasisOptions.map(costBasis => ({ key: pageCommandKey('cost', costBasis),
            title: describeUsageWidgetSlotValue('costBasis', costBasis), invoke: (_input?: unknown, context?: ActionExecutorContext) => page.setScope({ costBasis }, context) })),
        ...(input.filterCommands ?? []).map(({ field, id, title, invoke }) => ({ key: pageCommandKey('filter', field, id), title, invoke: (_input?: unknown, context?: ActionExecutorContext) => invoke(context) })),
        ...(input.layouts ?? []).map(layout => ({ key: pageCommandKey('layout', layout.id), title: layout.name, invoke: (_input?: unknown, context?: ActionExecutorContext) => applyLayout(layout.id, context) })),
        ...(input.retryRead ? [{ key: pageCommandKey('retry', 'read'), title: t('usage.board.page.retryRead'),
            invoke: async (_input: unknown, context: ActionExecutorContext, invocation: CurrentUiContextCommandInvocation) => {
                // One Retry for everything the page could not read: the shared reads, the Sessions and the views.
                const current = latest.current;
                const outcomes = await Promise.all([current.retryRead?.(context), current.retryLayouts?.(context),
                    historyAbsorbed ? runHistory('read', invocation) : undefined]);
                const unsettled = outcomes.find(outcome => outcome !== undefined && (!outcome.ok || isDeferredApprovalResult(outcome)));
                return unsettled ? projectActionResultForCurrentUiCommand(unsettled) : { ok: true, result: { status: 'refreshed' } } as const;
            } }] : []),
        ...(historyRead && historyTitle ? [{ key: pageCommandKey('history', historyRead.operation), title: historyTitle,
            invoke: async (_input: unknown, _context: ActionExecutorContext, invocation: CurrentUiContextCommandInvocation) =>
                projectActionResultForCurrentUiCommand(await runHistory(historyRead.operation, invocation)) }] : []),
        ...(input.retryLayouts && !input.retryRead ? [{ key: pageCommandKey('retry', 'layouts'), title: `${t('usage.board.page.viewsLabel')}: ${t('common.retry')}`,
            invoke: async (_input?: unknown, context?: ActionExecutorContext) => {
                const outcome = await input.retryLayouts!(context);
                return outcome.ok && !isDeferredApprovalResult(outcome)
                    ? { ok: true, result: { status: 'refreshed' } } as const
                    : projectActionResultForCurrentUiCommand(outcome);
            } }] : []),
    ], canChange, input.layoutId);
    const publication = React.useMemo(() => {
        if (!canChange()) return null;
        const enrichment: CurrentUiContextMountedEnrichment = {
            recordScope: input.authority?.scope,
            sessionRouteHydration: input.sessionRouteHydration,
            entity: { kind: 'usage_summary', label: t('usage.summary.title'), summary: formatUsageCalendarPeriod({ ...page.scope.period, timeZoneOffsetMinutes: page.queryOverrides.timeZoneOffsetMinutes }) },
            detail: JSON.stringify({ scope: page.scope, layoutId: input.layoutId ?? null }),
            commands: definitions,
        };
        return { enrichment, definitions };
    }, [canChange, input.active, input.authority?.scope, input.sessionRouteHydration, page.isCurrent, page.scope, page.queryOverrides.timeZoneOffsetMinutes, input.layoutId, definitions]);
    const currentPublication = React.useRef(publication);
    React.useLayoutEffect(() => { currentPublication.current = publication; }, [publication]);
    const invoke = React.useCallback(async (command: CurrentUiContextMountedCommand | undefined): Promise<boolean> => {
        if (!canChange()) return false;
        return (await executeMountedCurrentUiContextCommand({ reader, command,
            execute: (actionId, value) => execution.execute(actionId, value) })).ok;
    }, [canChange, execution.execute, reader]);
    // Menus close before invoking their queued callback. Resolve its semantic intent
    // from the committed publication, never the retired descriptor captured at close.
    // The current-context owner retires commands when their declaration or authority changes.
    const selectLayout = React.useCallback((id: string, callerContext?: ActionExecutorContext) => callerContext?.signal?.aborted ? Promise.resolve(false)
        : invoke(currentPublication.current?.definitions.find(row => row.key === pageCommandKey('layout', id))?.command), [invoke]);
    const selectVisitMetric = React.useCallback((id: UsageAccountingMetric) =>
        invoke(currentPublication.current?.definitions.find(row => row.key === pageCommandKey('metric', id))?.command), [invoke]);
    // A foreground chooser has already admitted its command and withholds the page's
    // descriptors. Apply its intent through the same state owner with that caller;
    // asking for the hidden page command again would silently refuse the selection
    // (the phone period chooser did: USAGE-JOURNEY H "Phone Filters period selection").
    // Every chooser-driven page choice takes this one path.
    const select = React.useCallback((key: string, apply: (context?: ActionExecutorContext) => boolean | Promise<boolean>,
        context?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation): Promise<boolean> => invocation
        ? Promise.resolve(apply(context))
        : invoke(currentPublication.current?.definitions.find(row => row.key === key)?.command), [invoke]);
    const selectPeriod = React.useCallback((id: UsagePeriod, context?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation) =>
        select(pageCommandKey('period', id), caller => latest.current.page.setPeriod(id, caller), context, invocation), [select]);
    const selectCostBasis = React.useCallback((id: UsageWidgetPageScope['costBasis'], context?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation) =>
        select(pageCommandKey('cost', id), caller => latest.current.page.setScope({ costBasis: id }, caller), context, invocation), [select]);
    const selectFilter = React.useCallback((field: string, id: string, context?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation) =>
        select(pageCommandKey('filter', field, id), caller => latest.current.filterCommands?.find(row => row.field === field && row.id === id)?.invoke(caller) ?? false,
            context, invocation), [select]);
    const retryRead = React.useCallback(() => invoke(currentPublication.current?.definitions.find(row => row.key === pageCommandKey('retry', 'read'))?.command), [invoke]);
    const retryLayouts = React.useCallback(() => invoke(currentPublication.current?.definitions.find(row => row.key === pageCommandKey('retry', 'layouts'))?.command), [invoke]);
    const historyOperation = historyRead?.operation;
    const history = React.useMemo((): UsagePageHistoryFact | null => !historyRead || !historyTitle || !historyOperation ? null
        : {
        text: historyRead.text, label: historyRead.label, accessibilityLabel: historyTitle, failed: historyRead.failed,
        // The header's control runs the published command, never a second path to the Action.
        onPress: () => { void invoke(currentPublication.current?.definitions.find(row => row.key === pageCommandKey('history', historyOperation))?.command); },
    }, [historyRead?.text, historyRead?.label, historyRead?.failed, historyTitle, historyOperation, invoke]);
    return { publication: React.createElement(UsageWidgetPagePublication, { enrichment: publication?.enrichment ?? null }),
        selectLayout, selectVisitMetric, selectPeriod, selectCostBasis, selectFilter, retryRead, retryLayouts, history };
}
