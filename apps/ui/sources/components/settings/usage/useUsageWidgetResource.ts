import { USAGE_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import * as React from 'react';
import { Platform } from 'react-native';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PluginUiResourceSnapshot } from '@happier-dev/plugin-ui/hostApi';
import { getUsageQueryKey, type UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { ServerAccountScopeLifetime, ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { captureUiUsageQueryAccountContext, decodeUsageQueryResource, getUsageQueryResourceStore, isUsageQueryResourceAuthorityLost, resolveUiUsageQueryAccountContext, type UsageQueryAccountContext, type UsageQueryResourceEntry } from '@/sync/api/account/usageQueryResource';
import { getUsagePeriodDefinition } from '@/sync/api/account/usagePeriods';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';
import type { UsageWidgetQueryPlan } from './usageWidgetQueries';

export type UsageWidgetResource = Readonly<{ entry: UsageQueryResourceEntry | null; lifetime: ServerAccountScopeLifetime | null; plan: UsageWidgetQueryPlan }>;
export type UsageWidgetQueryIdentity = Readonly<{ query: UsageQuery; authority: ServerAccountScope }>;
/** A body selects its consumed facts and source facets; shared Resource authority and transport lifecycle stay intact. */
export type UsageWidgetSliceProjection = (slice: UsageQueryResultSlice, previous: UsageQueryResultSlice | undefined) => UsageQueryResultSlice;
const identitySlice: UsageWidgetSliceProjection = slice => slice;
/**
 * Whether Usage keeps its facts current: its tab is shown and so is the window. A minimized window reads nothing.
 * Not on iOS: these readers also feed the Home Screen widgets, which a person sees while the App is behind.
 */
export function useUsageReadsShown(): boolean {
    const viewed = useHostActivelyViewed();
    return useLayoutPresentationActive() && (viewed || Platform.OS === 'ios');
}
/** Presented bodies and page chrome share one live admission. Retained hidden views lend no demand. */
export function useUsageWidgetResourceSubscription(entry: UsageQueryResourceEntry | null) {
    const presented = useUsageReadsShown();
    return React.useCallback((listener: () => void) => presented ? entry?.subscribe(listener, true) ?? (() => {}) : () => {},
        [entry, presented]);
}
/** The visual lane consumes these facts directly; no widget computes accounting or source state. */
export type UsageWidgetBodyModel = Readonly<{
    requestedQuery: UsageWidgetQueryIdentity | null; shownQuery: UsageWidgetQueryIdentity | null;
    slice: UsageQueryResultSlice | null; pending: boolean; error: PluginUiResourceSnapshot['error'] | null;
    /** Only for a reader that says it (the iOS Home Screen widgets). A body on screen shows its sources' own state. */
    freshness?: PluginUiResourceSnapshot['freshness']; updatingPreviousPeriod: boolean;
    /** The shown facts' own read is in flight. Another source still outstanding is that source's state, not this. */
    refreshing: boolean;
    refresh(callerContext?: ActionExecutorContext, options?: { failedOnly: true }): Promise<ActionExecuteResult | void>;
}>;

/** Page and body recovery use the settled Resource read that supplied the rendered facts. */
export async function retryUsageWidgetResource(
    entry: UsageQueryResourceEntry | null,
    lifetime: ServerAccountScopeLifetime | null,
    options: Parameters<UsageQueryResourceEntry['refresh']>[0],
    select = (slices: readonly UsageQueryResultSlice[]) => slices,
): Promise<ActionExecuteResult> {
    const failure = (errorCode: string, { details, failureCause, requestId, effectAttempted }:
        Pick<ActionExecuteFailure, 'details' | 'failureCause' | 'requestId' | 'effectAttempted'> = {}): ActionExecuteFailure => ({
        ok: false, errorCode, error: errorCode,
        ...(details === undefined ? {} : { details }),
        ...(failureCause === undefined ? {} : { failureCause }),
        ...(requestId === undefined ? {} : { requestId }),
        ...(effectAttempted === undefined ? {} : { effectAttempted }),
    });
    if (!entry || !lifetime?.isCurrent()) return failure('action_account_scope_changed');
    const read = await entry.refresh(options);
    if (!lifetime.isCurrent()) return failure('action_account_scope_changed');
    if (read.error) return failure(read.error.code ?? 'usage_query_failed', read.error);
    if (!read.value) return { ok: true, result: { status: 'unchanged' } };
    const slices = select(decodeUsageQueryResource(read.value).results);
    const failed = slices.flatMap(slice => slice.sources)
        .find(source => source.status !== 'unsupported' && source.errorCode);
    return failed?.errorCode ? failure(failed.errorCode, failed) : { ok: true, result: { status: 'refreshed' } };
}
const EMPTY_SNAPSHOT: PluginUiResourceSnapshot = Object.freeze({ freshness: 'unknown', pending: 'idle', subscription: 'ended' });
type UsageWidgetBodySnapshot = Readonly<Pick<PluginUiResourceSnapshot, 'error'> & {
    freshness: PluginUiResourceSnapshot['freshness'] | undefined;
    pending: boolean; readActivity: boolean;
    current: boolean; authorityLost: boolean; presentationReady: boolean; slice: UsageQueryResultSlice | undefined;
    row: UsageWidgetQueryRow | undefined;
    identity: UsageWidgetQueryIdentity | null;
    retained: UsageWidgetPrior | null;
    periodContinuity: Readonly<{ sameMeaning: boolean; changed: boolean }>;
}>;
type UsageWidgetPrior = Readonly<{ instanceId: string; key: string; identity: UsageWidgetQueryIdentity;
    slice: UsageQueryResultSlice; lifetime: ServerAccountScopeLifetime }>;
type UsageWidgetQueryRow = Readonly<{ query?: UsageQuery; key?: string }>;
const NO_QUERY_ROWS: readonly UsageWidgetQueryRow[] = Object.freeze([]);
const acceptsEverySlice = () => true;
const selectBodySnapshot = (snapshot: UsageWidgetBodySnapshot) => snapshot;

function getPeriodAdjustedUsageQueryKey(previous: UsageQuery, query: UsageQuery): string {
    const followsPeriodGranularity = typeof previous.period.relative === 'string' && typeof query.period.relative === 'string'
        && previous.granularity === getUsagePeriodDefinition(previous.period.relative).granularity
        && query.granularity === getUsagePeriodDefinition(query.period.relative).granularity;
    return getUsageQueryKey({ ...previous, period: query.period,
        // Opening exact Details adds evidence demand without replacing the shown facts or disclosure.
        includeQuotaExactHistory: query.includeQuotaExactHistory,
        ...(followsPeriodGranularity ? { granularity: query.granularity } : {}) });
}

function useFocusedUsageWidgetAccountContext(credentials: AuthCredentials | null) {
    const lifetime = useActiveServerAccountScopeLifetime(credentials !== null);
    return React.useMemo(() => lifetime && credentials ? captureUiUsageQueryAccountContext(credentials) : null,
        [lifetime, credentials]);
}

/** Reuse the qualified Usage reader's credential owner for a Session destination. */
export function useUsageWidgetAccountContext(credentials: AuthCredentials | null,
    authority?: ServerAccountScopeLifetime | null): UsageQueryAccountContext | null {
    const activeContext = useFocusedUsageWidgetAccountContext(authority === undefined ? credentials : null);
    const [qualified, setQualified] = React.useState<Readonly<{
        authority: ServerAccountScopeLifetime; context: UsageQueryAccountContext;
    }> | null>(null);
    React.useEffect(() => {
        if (!authority?.isCurrent()) return;
        let mounted = true;
        void resolveUiUsageQueryAccountContext(authority.scope).then(context => {
            if (mounted && authority.isCurrent() && context?.accountLifetime.isCurrent()) {
                setQualified({ authority, context });
            }
        }, () => {});
        return () => { mounted = false; };
    }, [authority]);
    if (authority === undefined) return activeContext;
    return authority?.isCurrent() && qualified?.authority === authority && qualified.context.accountLifetime.isCurrent()
        ? qualified.context : null;
}

/** One canonical batch Resource per mounted page; bodies select its already decoded slices. */
export function useUsageWidgetResource(input: Readonly<{
    credentials: AuthCredentials | null; enabled: boolean; plan: UsageWidgetQueryPlan;
    /** A page shares one admitted reader between its batch and history. */
    accountContext?: UsageQueryAccountContext | null;
    /** A mounted dashboard owns admitted reads while viewport membership changes. */
    retainPendingDemand?: boolean;
    callerContext?: ActionExecutorContext;
    /** Existing page selection identity; unrelated later plan changes are UI observations. */
    callerQuery?: UsageQuery;
}>): UsageWidgetResource {
    const presented = useUsageReadsShown();
    const activeContext = useFocusedUsageWidgetAccountContext(input.enabled && input.accountContext === undefined ? input.credentials : null);
    const candidate = input.accountContext === undefined ? activeContext : input.accountContext;
    const context = input.enabled && candidate?.accountLifetime.isCurrent()
        && areServerAccountScopesEqual(input.plan.scope, candidate.accountLifetime.scope) ? candidate : null;
    const consumedOrigin = React.useRef<UsageQuery | ActionExecutorContext | undefined>(undefined);
    const entry = React.useMemo(() => {
        if (!context || !input.plan.input) return null;
        const origin = input.callerQuery ?? input.callerContext;
        const callerContext = origin && origin !== consumedOrigin.current ? input.callerContext : undefined;
        const acquired = getUsageQueryResourceStore(context).getEntry({ hostRead: USAGE_QUERY_ACTION_ID_V1, input: projectNativeJsonValueForTransport(input.plan.input) }, callerContext);
        if (!callerContext) return acquired;
        return Object.freeze({ ...acquired, subscribe(listener: () => void, live: boolean) {
            consumedOrigin.current = origin;
            return acquired.subscribe(listener, live);
        } });
    }, [context, input.plan.batchKey, input.callerContext, input.callerQuery]);
    const [admitted] = React.useState(() => ({ current: new Map<UsageWidgetQueryPlan['batchKey'], () => void>() }));
    React.useLayoutEffect(() => () => {
        for (const release of admitted.current.values()) release();
        admitted.current.clear();
    }, [context, presented]);
    React.useLayoutEffect(() => {
        if (!entry || !input.retainPendingDemand || !presented) return;
        // Retain cold or pending demand until it settles. A settled static
        // subscription starts a read before the live watch can reuse admission.
        const snapshot = entry.getSnapshot();
        if (snapshot.value !== undefined && snapshot.pending === 'idle') return;
        let retired = false;
        let unsubscribe = () => {};
        const key = input.plan.batchKey;
        const release = () => {
            unsubscribe();
            if (admitted.current.get(key) === release) admitted.current.delete(key);
        };
        const settle = () => { if (retired && entry.getSnapshot().pending === 'idle') release(); };
        // Retain admitted work across visible widget changes; leaving releases page demand.
        unsubscribe = entry.subscribe(settle, false);
        const previous = admitted.current.get(key);
        admitted.current.set(key, release);
        // Transfer this page's demand after subscribing, so revisiting a pending
        // Resource cannot cancel its admitted read or retain another borrower.
        previous?.();
        return () => { retired = true; settle(); };
    }, [entry, input.retainPendingDemand, input.plan.batchKey, presented]);
    return React.useMemo(() => ({ entry, lifetime: context?.accountLifetime ?? null, plan: input.plan }),
        [entry, context, input.plan]);
}
export function useUsageWidgetBodyModel(resource: UsageWidgetResource, instanceId: string,
    projectSlice: UsageWidgetSliceProjection = identitySlice): UsageWidgetBodyModel {
    const row = resource.plan.widgets.get(instanceId);
    const rows = React.useMemo(() => row ? [row] : NO_QUERY_ROWS, [row]);
    return useUsageWidgetQueryModelSelection(resource, instanceId, rows, acceptsEverySlice, projectSlice,
        selectBodySnapshot, Object.is, undefined, true).model;
}

/** Bodies and page choices share the same query identity and period continuity. */
export function useUsageWidgetQueryModel(resource: Pick<UsageWidgetResource, 'entry' | 'lifetime'> | null, instanceId: string,
    rows: readonly UsageWidgetQueryRow[], acceptsSlice: (slice: UsageQueryResultSlice) => boolean = acceptsEverySlice,
    projectSlice: UsageWidgetSliceProjection = identitySlice): UsageWidgetBodyModel {
    return useUsageWidgetQueryModelSelection(resource, instanceId, rows, acceptsSlice, projectSlice,
        selectBodySnapshot, Object.is).model;
}

/** Select the shown query's consumed facts before React, sharing the body's period and authority owner. */
export function useUsageWidgetQuerySliceSelection<T>(resource: UsageWidgetResource | null, instanceId: string,
    rows: readonly UsageWidgetQueryRow[], selectSlice: (slice: UsageQueryResultSlice | null, pending: boolean) => T,
    equal: (left: T, right: T) => boolean, acceptsSlice: (slice: UsageQueryResultSlice) => boolean = acceptsEverySlice,
    hasSettledRead?: (slice: UsageQueryResultSlice) => boolean): T {
    const select = React.useCallback((snapshot: UsageWidgetBodySnapshot) =>
        selectSlice(snapshot.slice ?? snapshot.retained?.slice ?? null, snapshot.pending && !snapshot.error
            && !snapshot.authorityLost), [selectSlice]);
    return useUsageWidgetQueryModelSelection(resource, instanceId, rows, acceptsSlice, identitySlice, select, equal, hasSettledRead).selection;
}

/** Select readable costs and settled accounting together, keeping each query's period continuity. */
export function useUsageWidgetQuerySliceWithAnswer<T>(
    resource: UsageWidgetResource | null, rows: readonly UsageWidgetQueryRow[],
    select: (slice: UsageQueryResultSlice | null, answered: boolean) => T, equal: (left: T, right: T) => boolean,
    acceptsSlice: (slice: UsageQueryResultSlice) => boolean, acceptsAnswer: (slice: UsageQueryResultSlice) => boolean,
): T {
    const readSlice = useUsageWidgetQuerySnapshot(resource, 'cost-basis', rows, acceptsSlice, identitySlice);
    const readAnswer = useUsageWidgetQuerySnapshot(resource, 'cost-basis-answer', rows, acceptsAnswer, identitySlice);
    const read = React.useCallback(() => {
        const slice = readSlice();
        const answer = readAnswer();
        return select(slice.slice ?? slice.retained?.slice ?? null, (answer.slice ?? answer.retained?.slice) !== undefined);
    }, [readSlice, readAnswer, select]);
    return useUsageWidgetSelectedSnapshot(resource?.entry ?? null, read, equal);
}

function useUsageWidgetQuerySnapshot(resource: Pick<UsageWidgetResource, 'entry' | 'lifetime'> | null, instanceId: string,
    rows: readonly UsageWidgetQueryRow[], acceptsSlice: (slice: UsageQueryResultSlice) => boolean,
    projectSlice: UsageWidgetSliceProjection, hasSettledRead?: (slice: UsageQueryResultSlice) => boolean, readsFreshness = false,
): () => UsageWidgetBodySnapshot {
    const entry = resource?.entry ?? null;
    const lifetime = resource?.lifetime ?? null;
    const prior = React.useRef<UsageWidgetPrior | null>(null);
    const queryIdentity = React.useRef<Readonly<{ key: string; lifetime: ServerAccountScopeLifetime;
        value: UsageWidgetQueryIdentity }> | null>(null);
    const getSnapshot = React.useMemo(() => {
        let previous: UsageWidgetBodySnapshot | undefined;
        let lastInput: Readonly<{ snapshot: PluginUiResourceSnapshot; presentationReady: boolean;
            scopeCurrent: boolean; allowancePending: boolean }> | undefined;
        const readsAllowance = rows.some(row => row.query?.includeAccounting === false);
        const singleRow = rows.length === 1 ? rows[0] : undefined;
        let rowByKey: Map<string, UsageWidgetQueryRow> | undefined;
        if (rows.length > 1) {
            rowByKey = new Map();
            for (const candidate of rows) {
                if (candidate.key !== undefined && !rowByKey.has(candidate.key)) rowByKey.set(candidate.key, candidate);
            }
        }
        return (): UsageWidgetBodySnapshot => {
            const snapshot = entry?.getSnapshot() ?? EMPTY_SNAPSHOT;
            const presentationReady = entry?.isPresentationReady() !== false;
            const scopeCurrent = lifetime?.isCurrent() === true;
            const allowancePending = readsAllowance && entry?.isAllowanceReadPending() === true;
            // Readiness and scope can change independently of the Resource value.
            if (previous && lastInput?.snapshot === snapshot && lastInput.presentationReady === presentationReady
                && lastInput.scopeCurrent === scopeCurrent && lastInput.allowancePending === allowancePending) return previous;
            const authorityLost = isUsageQueryResourceAuthorityLost(snapshot);
            const slices = presentationReady && scopeCurrent && !authorityLost && snapshot.value
                ? decodeUsageQueryResource(snapshot.value).results : [];
            const matchedSlice = slices.find(value => acceptsSlice(value)
                && (singleRow !== undefined ? singleRow.key === value.key : rowByKey?.has(value.key) === true));
            const projectedSlice = matchedSlice && projectSlice(matchedSlice, previous?.slice);
            // Available facts pick their own query. While acquiring a period, only
            // a still-present query with the same meaning may retain its facts.
            const priorForInstance = prior.current?.instanceId === instanceId ? prior.current : undefined;
            const priorQuery = priorForInstance?.identity.query;
            const projectedKey = projectedSlice?.key;
            const row = (projectedKey !== undefined
                ? (singleRow !== undefined ? (singleRow.key === projectedKey ? singleRow : undefined) : rowByKey?.get(projectedKey))
                : undefined)
                ?? (priorForInstance !== undefined
                    ? (singleRow !== undefined
                        ? (singleRow.key === priorForInstance.key ? singleRow : undefined)
                        : rowByKey?.get(priorForInstance.key))
                    : undefined)
                ?? rows.find(candidate => priorQuery && candidate.query
                    && getPeriodAdjustedUsageQueryKey(priorQuery, candidate.query) === candidate.key)
                ?? rows[0];
            const query = row?.query;
            const key = row?.key;
            const current = scopeCurrent && query !== undefined && key !== undefined;
            // Source-only progress belongs to page chrome until this body has facts.
            const slice = projectedSlice?.pending && !projectedSlice.accounting && !projectedSlice.quota?.length
                && !projectedSlice.sources.some(source => source.asOfMs !== undefined || source.status === 'error')
                ? undefined : projectedSlice;
            const allowanceReadPending = query?.includeAccounting === false && allowancePending;
            // Select the shown facts' own acquisition, rather than the batch's
            // lifecycle representation. Before progress, preserve immediate
            // refresh activity; presentation below gates it on shown facts.
            const shownReadPending = query?.includeAccounting === false ? allowanceReadPending : !slice
                || slice.sources.some(source => source.source === 'accounting' && source.status === 'pending')
                || slice.comparison?.source.status === 'pending';
            // An unchanged answer keeps its displayed freshness while the Resource
            // retries another source. Real read activity and failures still update it.
            const retainedFreshness = !shownReadPending && snapshot.pending !== 'idle'
                && snapshot.subscription === 'live' && !snapshot.error && slice !== undefined && previous?.slice === slice
                ? previous.freshness : undefined;
            // Reopening a retained answer moves it from stale to fresh with nothing new to draw.
            const freshness = !readsFreshness ? undefined : slice?.sources.some(source => source.errorCode || source.status === 'stale') ? 'stale'
                : retainedFreshness ?? snapshot.freshness;
            const readActivity = current && snapshot.pending !== 'idle' && shownReadPending;
            const pending = current && (!presentationReady || slice?.pending === true || readActivity || !slice && snapshot.pending !== 'idle')
                && !(hasSettledRead && slices.some(value => value.key === key && hasSettledRead(value)));
            lastInput = { snapshot, presentationReady, scopeCurrent, allowancePending };
            // The Resource retains unchanged slice references. Select before React
            // renders so sibling progress cannot repeat this body's model work.
            if (previous && previous.slice === slice && previous.current === current && previous.authorityLost === authorityLost
                && previous.presentationReady === presentationReady
                && previous.pending === pending && previous.readActivity === readActivity
                && previous.freshness === freshness && previous.error === snapshot.error && previous.row === row) {
                return previous;
            }
            if (current && query && key && lifetime && (queryIdentity.current?.key !== key || queryIdentity.current.lifetime !== lifetime))
                queryIdentity.current = { key, lifetime, value: { query, authority: lifetime.scope } };
            const identity = current ? queryIdentity.current?.value ?? null : null;
            const priorValue = prior.current;
            const sameKey = priorValue?.instanceId === instanceId && key !== undefined && priorValue.key === key;
            const sameMeaning = sameKey || (query !== undefined && priorValue?.instanceId === instanceId
                && getPeriodAdjustedUsageQueryKey(priorValue.identity.query, query) === key);
            const periodContinuity = { sameMeaning, changed: sameMeaning && !sameKey };
            const retained = current && !authorityLost && priorValue?.lifetime === lifetime && sameMeaning ? priorValue : null;
            previous = { row, slice, current, authorityLost, presentationReady, pending, readActivity, freshness, error: snapshot.error,
                identity, retained, periodContinuity };
            return previous;
        };
    }, [entry, lifetime, rows, acceptsSlice, projectSlice, instanceId, hasSettledRead, readsFreshness]);
    const { current, authorityLost, slice, identity, periodContinuity, row } = getSnapshot();
    const priorKey = row?.key;
    // This is a mounted presentation continuity ref, not a second query cache or source of facts.
    React.useEffect(() => {
        if (!current || authorityLost) { prior.current = null; return; }
        if (slice && identity && lifetime && priorKey !== undefined) prior.current = { instanceId, key: priorKey, identity, slice, lifetime };
        else if (!periodContinuity.sameMeaning) prior.current = null;
    }, [current, authorityLost, slice, identity, lifetime, instanceId, priorKey, periodContinuity.sameMeaning]);
    return getSnapshot;
}

function useUsageWidgetSelectedSnapshot<T>(entry: UsageQueryResourceEntry | null, read: () => T,
    equal: (left: T, right: T) => boolean): T {
    const subscribe = useUsageWidgetResourceSubscription(entry);
    const getSnapshot = React.useMemo(() => {
        let previous: { value: T } | undefined;
        return () => {
            const value = read();
            if (previous && equal(previous.value, value)) return previous.value;
            previous = { value };
            return value;
        };
    }, [read, equal]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function useUsageWidgetQueryModelSelection<T>(resource: Pick<UsageWidgetResource, 'entry' | 'lifetime'> | null, instanceId: string,
    rows: readonly UsageWidgetQueryRow[], acceptsSlice: (slice: UsageQueryResultSlice) => boolean,
    projectSlice: UsageWidgetSliceProjection, select: (snapshot: UsageWidgetBodySnapshot) => T,
    equal: (left: T, right: T) => boolean,
    hasSettledRead?: (slice: UsageQueryResultSlice) => boolean, readsFreshness = false): Readonly<{ model: UsageWidgetBodyModel; selection: T }> {
    const entry = resource?.entry ?? null;
    const lifetime = resource?.lifetime ?? null;
    const getSnapshot = useUsageWidgetQuerySnapshot(resource, instanceId, rows, acceptsSlice, projectSlice, hasSettledRead, readsFreshness);
    const read = React.useCallback(() => select(getSnapshot()), [getSnapshot, select]);
    const selection = useUsageWidgetSelectedSnapshot(entry, read, equal);
    const snapshot = getSnapshot();
    const { current, slice, identity, retained, periodContinuity } = snapshot;
    const shownSlice = slice ?? retained?.slice ?? null;
    const sourceError = slice?.sources.find(source => source.errorCode);
    const error = React.useMemo(() => snapshot.error ?? (sourceError
        ? { code: sourceError.errorCode!, message: sourceError.errorCode! } : null), [snapshot.error, sourceError]);
    const refresh = React.useCallback((callerContext?: ActionExecutorContext, options?: { failedOnly: true }) =>
        retryUsageWidgetResource(entry, lifetime, { callerContext, failedOnly: options?.failedOnly },
            slices => slices.flatMap(value => acceptsSlice(value) && rows.some(row => row.key === value.key)
                ? [projectSlice(value, undefined)] : [])), [entry, lifetime, acceptsSlice, rows, projectSlice]);
    // The batch may still be reading private detail or allowance after accounting
    // settles. Those sources keep their own pending state; they do not re-read
    // the already shown accounting. Before the first progress snapshot, retain
    // the entry's activity so an actual refresh is still visible immediately.
    // A quota-only body has no A response that can end its refresh indicator.
    const requestedQuery = current ? identity : null;
    const shownQuery = slice ? identity : retained?.identity ?? null;
    const modelError = current ? error : null;
    const updatingPreviousPeriod = !slice && retained !== null && periodContinuity.changed;
    const refreshing = shownSlice !== null && snapshot.readActivity;
    const model = React.useMemo<UsageWidgetBodyModel>(() => ({
        requestedQuery, shownQuery, slice: shownSlice, pending: snapshot.pending,
        error: modelError, freshness: snapshot.freshness, updatingPreviousPeriod, refreshing, refresh,
    }), [requestedQuery, shownQuery, shownSlice, snapshot.pending, modelError, snapshot.freshness, updatingPreviousPeriod, refreshing, refresh]);
    return { selection, model };
}
