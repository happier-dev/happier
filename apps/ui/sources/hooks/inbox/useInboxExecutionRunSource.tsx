import * as React from 'react';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { OtherAccountFollowV1, PersonalRunFollowOnceOccurrenceV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { followDeliveryMuteScopeKeyV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { readAccountSessionFollowRelations } from '@/sync/api/session/sessionFollowApi';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { isAccountFollowConfigurationChangeRelevant } from '@/components/sessions/follow/sessionFollowAccountChange';
import { subscribeSessionRunningExecutionRunRoster } from '@/hooks/session/useSessionRunningExecutionRuns';
import { readRunningExecutionRunRosterSnapshot, refreshRunningExecutionRunRoster } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { useExecutionRunHeaders } from '@/hooks/session/useExecutionRunHeaders';
import { classifyInboxExecutionRun, classifyInboxExecutionRunEntry, readInboxExecutionRunOnceDeliveries, type InboxExecutionRun } from '@/components/inbox/inboxItems';
import { inboxItemView } from '@/components/inbox/inboxItemProjection';
import { detachedRunInboxAttentionTypes, personalRunFollowSelectsInbox, writePersonalRunFollow, type RunWorkNotificationSource } from '@/sync/ops/actions/personalRunFollow';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { exactWorkflowRunWindowId } from '@/sync/domains/workflows/workflowRunListActions';
import { useInboxSourceReadsAdmitted } from './useInboxArtifactSource';
import { useInboxWorkflowOccurrenceRunIds, useWorkflowAttentionSource } from './useWorkflowAttentionSource';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { NO_RUNS_WITH_OWN_NOTICE, type RunsWithOwnNotice } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { actionOperationAddress, normalizeActionOperationServerId } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import type { InboxListedRuns } from '@/activity/presentation/buildInboxWorkGroups';
import type { ActivityNonSessionSource } from '@/activity/source/activityAttentionSourceTypes';

type RunFollow = OtherAccountFollowV1 & Readonly<{ source: RunWorkNotificationSource }>;
type Source = Readonly<{
    entries: readonly InboxExecutionRun[];
    workflowFollows: readonly RunFollow[];
    activityWork?: ActivityNonSessionSource;
    loading: boolean;
    failed: boolean;
    count: number;
    needsYouCount: number;
    /** Their Home, then each Run whose ending the person's own Follow tells, as one stable string. */
    ownNoticeRuns: string;
    /** Their Home, then each counted Workflow Run that has a row only for a delivered one-time notice, in the same form. */
    workflowRunsWithNotice: string;
    markOpened: (source: RunWorkNotificationSource) => Promise<void>;
    /** Read again only what failed: the Follow census, failed Run headers, the Workflow window, Session rosters. */
    retry: () => void;
}>;
const EMPTY_ENTRIES: readonly InboxExecutionRun[] = Object.freeze([]);
const EMPTY_FOLLOWS: readonly RunFollow[] = Object.freeze([]);
const EMPTY_DELIVERIES: readonly PersonalRunFollowOnceOccurrenceV1[] = Object.freeze([]);
const EMPTY_SOURCE: Source = Object.freeze({ entries: EMPTY_ENTRIES, workflowFollows: EMPTY_FOLLOWS,
    loading: false, failed: false, count: 0, needsYouCount: 0, ownNoticeRuns: '', workflowRunsWithNotice: '', markOpened: async () => {}, retry: () => {} });
const SourceContext = React.createContext<(Source & Readonly<{ acquireDetails: () => () => void }>) | null>(null);
const CountContext = React.createContext(0);
const NeedsYouCountContext = React.createContext(0);
const LoadingContext = React.createContext(false);
const RunsWithOwnNoticeContext = React.createContext(NO_RUNS_WITH_OWN_NOTICE);
const NO_LISTED_RUNS: InboxListedRuns = Object.freeze({ serverId: null, runIds: Object.freeze([]) });
const WorkflowRunsWithNoticeContext = React.createContext(NO_LISTED_RUNS);
const sourceKey = (source: RunWorkNotificationSource) => followDeliveryMuteScopeKeyV1({ kind: 'source', source });
const hasRunInterest = (follow: OtherAccountFollowV1) => follow.following && follow.persistent
    || Boolean(follow.once?.length || follow.onceDeliveries?.length);

function areRunFollowsEqual(previous: readonly RunFollow[], next: readonly RunFollow[]): boolean {
    if (previous === next) return true;
    if (previous.length !== next.length) return false;
    for (let index = 0; index < previous.length; index += 1) {
        if (!sameStrictJsonValue(previous[index], next[index], { omitUndefinedObjectMembers: true })) return false;
    }
    return true;
}

function onceDeliveryRefreshKey(delivery: PersonalRunFollowOnceOccurrenceV1): string {
    const { original, event } = delivery;
    const eventKey = event.kind === 'needs_you' ? `${event.kind}:${event.type}` : event.kind;
    if ('terminalEventId' in original) {
        return `t:${eventKey}:${original.terminalEventId.length}:${original.terminalEventId}`;
    }
    if ('permissionRequests' in original) {
        return `p:${eventKey}:${original.permissionRequests.map(req => `${req.requestId.length}:${req.requestId}@${req.createdAt}`).join(',')}`;
    }
    if ('output' in original) {
        const { outputRef, revision, state } = original.output;
        const outputKind = outputRef.kind === 'scm_diff_summary' ? outputRef.output : '';
        return `o:${eventKey}:${outputRef.kind}:${outputKind}:${outputRef.comparisonId.length}:${outputRef.comparisonId}:${outputRef.resultId.length}:${outputRef.resultId}:${revision}:${state}`;
    }
    return `w:${eventKey}:${original.revision}`;
}

function buildOnceDeliveriesRefreshKey(deliveries: readonly PersonalRunFollowOnceOccurrenceV1[] | undefined): string {
    if (!deliveries?.length) return '';
    if (deliveries.length === 1) return onceDeliveryRefreshKey(deliveries[0]!);
    return deliveries.map(onceDeliveryRefreshKey).join('\n');
}

function areInboxExecutionRunEntriesEqual(previous: readonly InboxExecutionRun[], next: readonly InboxExecutionRun[]): boolean {
    if (previous === next) return true;
    if (previous.length !== next.length) return false;
    for (let index = 0; index < previous.length; index += 1) {
        const left = previous[index]!;
        const right = next[index]!;
        if (left === right) continue;
        if (left.persistent !== right.persistent
            || left.unavailable !== right.unavailable
            || left.address.serverId !== right.address.serverId
            || left.address.sessionId !== right.address.sessionId
            || left.address.machineId !== right.address.machineId
            || (left.run !== right.run && !sameStrictJsonValue(left.run, right.run, { omitUndefinedObjectMembers: true }))
            || ((left.onceDeliveries ?? EMPTY_DELIVERIES) !== (right.onceDeliveries ?? EMPTY_DELIVERIES)
                && !sameStrictJsonValue(left.onceDeliveries ?? EMPTY_DELIVERIES, right.onceDeliveries ?? EMPTY_DELIVERIES, { omitUndefinedObjectMembers: true }))) {
            return false;
        }
    }
    return true;
}

/** Follow supplies interest/receipts; demanded source headers and existing rosters supply live facts. */
function useCreateSource(detailsDemanded: boolean): Source {
    const lifetime = useActiveServerAccountScopeLifetime();
    const scope = lifetime?.scope;
    const enabled = useFeatureEnabled('sessions.following', { scopeKind: 'spawn', serverId: scope?.serverId ?? '' });
    const readsAdmitted = useInboxSourceReadsAdmitted();
    const workflowAttention = useWorkflowAttentionSource();
    const workflowActivityAvailable = workflowAttention.available && !workflowAttention.holdsOnly;
    const occurrenceRunIds = useInboxWorkflowOccurrenceRunIds();
    const [census, setCensus] = React.useState<Readonly<{
        lifetime: typeof lifetime; follows: readonly RunFollow[]; loading: boolean; failed: boolean;
    }> | null>(null);
    const censusRef = React.useRef(census);
    censusRef.current = census;
    const refreshCensusRef = React.useRef<(() => void) | null>(null);
    React.useEffect(() => {
        if (!readsAdmitted || !enabled || !lifetime?.isCurrent()) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        let running = false;
        let dirty = false;
        const refresh = async () => {
            if (running) { dirty = true; return; }
            running = true;
            try {
                do {
                    dirty = false;
                    // Revalidating a settled census keeps it current: only a first or failed read is loading.
                    setCensus(previous => previous?.lifetime === lifetime && !previous.loading && !previous.failed ? previous
                        : { lifetime, follows: previous?.lifetime === lifetime ? previous.follows : EMPTY_FOLLOWS, loading: true, failed: false });
                    const follows: RunFollow[] = [];
                    let cursor: string | undefined;
                    do {
                        const result = await readAccountSessionFollowRelations(lifetime.scope,
                            { sourceKinds: ['execution_run', 'workflow_run'], ...(cursor ? { cursor } : {}) }, controller.signal);
                        if (controller.signal.aborted || !lifetime.isCurrent()) return;
                        if (result.kind !== 'ok') throw new Error('unavailable');
                        for (const follow of result.value.follows) {
                            if ('source' in follow && (follow.source.kind === 'execution_run' || follow.source.kind === 'workflow_run')
                                && hasRunInterest(follow)) {
                                follows.push({ ...follow, source: follow.source });
                            }
                        }
                        cursor = result.value.continuation;
                    } while (cursor);
                    setCensus(previous => ({ lifetime,
                        follows: previous?.lifetime === lifetime && areRunFollowsEqual(previous.follows, follows) ? previous.follows : follows,
                        loading: false, failed: false }));
                } while (dirty && !controller.signal.aborted && lifetime.isCurrent());
            } catch {
                if (!controller.signal.aborted && lifetime.isCurrent()) setCensus(previous => ({ lifetime,
                    follows: previous?.lifetime === lifetime ? previous.follows : EMPTY_FOLLOWS, loading: false, failed: true }));
            } finally { running = false; }
        };
        const unsubscribe = subscribeHomeAccountChange(event => {
            if (lifetime.isCurrent() && areServerProfileIdentifiersEquivalent(event.serverId, lifetime.scope.serverId)
                && isAccountFollowConfigurationChangeRelevant(event)) void refresh();
        }, { reconnect: { readNotCurrent: () => {
            const current = censusRef.current;
            return current?.lifetime !== lifetime || current.loading || current.failed;
        } } });
        refreshCensusRef.current = () => { void refresh(); };
        void refresh();
        return () => { refreshCensusRef.current = null; controller.abort(); retirement.dispose(); unsubscribe(); };
    }, [readsAdmitted, enabled, lifetime]);
    const follows = enabled && lifetime?.isCurrent() && census?.lifetime === lifetime ? census.follows : null;
    const workflowFollows = React.useMemo(() => workflowActivityAvailable
        ? follows?.filter(follow => follow.source.kind === 'workflow_run' && follow.onceDeliveries?.length) ?? EMPTY_FOLLOWS : EMPTY_FOLLOWS,
    [follows, workflowActivityAvailable]);
    const activityFollows = React.useMemo(() => workflowActivityAvailable && detailsDemanded
        ? new Map((follows ?? EMPTY_FOLLOWS).flatMap(follow => follow.source.kind === 'workflow_run'
            && ((follow.following && follow.persistent) || follow.onceDeliveries?.length) ? [[follow.source.runId, follow] as const] : []))
        : null, [workflowActivityAvailable, detailsDemanded, follows]);
    const publishSource = React.useRef<() => void>(() => {});
    const sessionAddresses = React.useMemo(() => {
        const addresses = new Map<string, SessionAddress>();
        for (const follow of follows ?? []) {
            if (lifetime && follow.source.kind === 'execution_run' && 'sessionId' in follow.source && follow.following && follow.persistent) {
                const address = { serverId: lifetime.scope.serverId, sessionId: follow.source.sessionId };
                addresses.set(sessionAddressKey(address), address);
            }
        }
        return addresses;
    }, [follows, lifetime]);
    const sessionAddressKeys = React.useMemo(
        () => sessionAddresses.size === 0 ? '' : [...sessionAddresses.keys()].sort().join('\n'),
        [sessionAddresses],
    );
    React.useEffect(() => {
        if (!lifetime?.isCurrent()) return;
        const disposables = [...sessionAddresses.values()].map(address => subscribeSessionRunningExecutionRunRoster(address,
            () => publishSource.current()));
        const dispose = () => { for (const unsubscribe of disposables) unsubscribe(); };
        const retirement = lifetime.onRetire(dispose);
        return () => { retirement.dispose(); dispose(); };
    }, [lifetime, sessionAddressKeys]);
    const executionFollows = React.useMemo(() => follows?.filter(follow => follow.source.kind === 'execution_run') ?? EMPTY_FOLLOWS, [follows]);
    const headerReferences = React.useMemo(() => executionFollows.flatMap(follow => follow.source.kind !== 'execution_run' ? [] : [{
        source: follow.source, refreshKey: buildOnceDeliveriesRefreshKey(follow.onceDeliveries),
        demanded: Boolean('machineId' in follow.source && (personalRunFollowSelectsInbox(follow, 'update')
            || detachedRunInboxAttentionTypes.some(type => personalRunFollowSelectsInbox(follow, type)))
            || follow.onceDeliveries?.some(delivery => delivery.event.kind === 'needs_you')
            || detailsDemanded && follow.onceDeliveries?.length),
    }]), [executionFollows, detailsDemanded]);
    const headerReads = useExecutionRunHeaders(lifetime, headerReferences);
    React.useEffect(() => publishSource.current(), [headerReads.revision]);
    const workflowWindowId = React.useMemo(() => exactWorkflowRunWindowId(activityFollows
        ? [...activityFollows.keys()] : workflowFollows.map(follow => follow.source.runId)), [activityFollows, workflowFollows]);
    const workflowWindow = useWorkflowRunWindow(workflowWindowId, { enabled: (activityFollows?.size ?? workflowFollows.length) > 0,
        demanded: detailsDemanded, readMode: 'complete' });
    const workflowFailed = React.useCallback((runId: string) => workflowWindow.status === 'failed'
        || workflowWindow.knownAt !== null && !workflowWindow.runIds.includes(runId), [workflowWindow.status, workflowWindow.knownAt, workflowWindow.runIds]);
    const [projection, setProjection] = React.useState<Readonly<{
        follows: typeof follows; entries: readonly InboxExecutionRun[]; loading: boolean; failed: boolean;
    }> | null>(null);
    React.useEffect(() => {
        if (!follows || !lifetime?.isCurrent()) return;
        const addresses = sessionAddresses;
        const publish = () => {
            if (!lifetime.isCurrent()) return;
            const entries: InboxExecutionRun[] = [];
            const rosters = new Map([...addresses].map(([key, address]) => [key, readRunningExecutionRunRosterSnapshot(address)]));
            for (const follow of executionFollows) {
                if (follow.source.kind !== 'execution_run') continue;
                const header = headerReads.owner?.read(follow.source);
                const sourceFailed = header?.failed ?? false;
                const address = 'sessionId' in follow.source
                    ? { serverId: lifetime.scope.serverId, sessionId: follow.source.sessionId }
                    : { serverId: lifetime.scope.serverId, machineId: follow.source.machineId };
                const run = header?.run ?? (!sourceFailed && address.sessionId !== undefined
                    ? rosters.get(sessionAddressKey({ serverId: address.serverId, sessionId: address.sessionId }))?.runs.find(run => run.runId === follow.source.runId) : undefined);
                if (!run) continue;
                const classification = classifyInboxExecutionRun(run);
                const persistent = 'machineId' in follow.source
                    ? classification !== null && personalRunFollowSelectsInbox(follow, classification)
                    : follow.following && follow.persistent;
                const entry = { address, run, unavailable: header?.unavailable, persistent,
                    onceDeliveries: follow.onceDeliveries ?? EMPTY_DELIVERIES };
                const deliveries = readInboxExecutionRunOnceDeliveries(entry);
                // A source outage cannot erase a delivered, already-readable terminal notice.
                // Keep its Account-scoped header, not stale live activity or actionable requests.
                if (sourceFailed && (run.status === 'running'
                    || !deliveries.some(delivery => delivery.event.kind !== 'needs_you'))) continue;
                if (entry.persistent && classification || deliveries.length) entries.push(entry);
            }
            const loading = detailsDemanded && workflowFollows.length > 0 && workflowWindow.status === 'loading'
                || headerReferences.some(reference => reference.demanded && headerReads.owner?.read(reference.source).loading)
                || [...rosters.values()].some(roster => roster.loading);
            const failed = workflowFollows.some(follow => workflowFailed(follow.source.runId))
                || headerReferences.some(reference => headerReads.owner?.read(reference.source).failed)
                || [...rosters.values()].some(roster => roster.failed);
            setProjection(previous => {
                const unchangedEntries = previous !== null && previous.follows === follows
                    && areInboxExecutionRunEntriesEqual(previous.entries, entries);
                if (unchangedEntries && previous.loading === loading && previous.failed === failed) return previous;
                return { follows, entries: unchangedEntries ? previous.entries : entries, loading, failed };
            });
        };
        publishSource.current = publish;
        const retirement = lifetime.onRetire(() => setProjection(null));
        publish();
        return () => { retirement.dispose(); };
    }, [follows, lifetime, detailsDemanded, workflowFollows, workflowWindow.status, workflowFailed, headerReferences, headerReads.owner]);
    const markOpened = React.useCallback(async (source: RunWorkNotificationSource) => {
        if (!lifetime?.isCurrent()) throw createActionExecuteFailureError({ ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' });
        const result = await writePersonalRunFollow(source, { clearOnceDeliveries: true }, lifetime);
        if (!result.ok) throw createActionExecuteFailureError(result);
        // A one-time notice leaves no Follow behind: what the person just read must not return as a failed start.
        if (source.kind === 'execution_run') actionOperationStore.markTerminalSeen(actionOperationAddress(lifetime.scope.serverId, source.runId));
        setCensus(previous => !lifetime.isCurrent() || previous?.lifetime !== lifetime ? previous : { ...previous,
            follows: previous.follows.flatMap(follow => sourceKey(follow.source) !== sourceKey(source) ? [follow]
                : hasRunInterest(result.follow) ? [{ ...result.follow, source }] : []) });
    }, [lifetime]);
    // Stable identity: a Retry press reads the latest sub-sources without re-keying the source on every render.
    const retry = useEventCallback(() => {
        if (!lifetime?.isCurrent()) return;
        const current = censusRef.current;
        if (current?.lifetime === lifetime && current.failed) refreshCensusRef.current?.();
        headerReads.owner?.retryFailed();
        if (workflowFollows.some(follow => workflowFailed(follow.source.runId))) workflowWindow.retry();
        for (const address of sessionAddresses.values()) {
            if (readRunningExecutionRunRosterSnapshot(address).failed) refreshRunningExecutionRunRoster(address);
        }
    });
    return React.useMemo(() => {
        if (!enabled || !lifetime?.isCurrent()) return EMPTY_SOURCE;
        const entries = follows && projection?.follows === follows ? projection.entries : EMPTY_ENTRIES;
        const countable = new Set(entries.map(entry => sourceKey({ kind: 'execution_run', runId: entry.run.runId,
            ...(entry.address.sessionId !== undefined ? { sessionId: entry.address.sessionId } : { machineId: entry.address.machineId }) })));
        const workflowRunIds: string[] = [];
        for (const follow of follows ?? []) {
            if (follow.source.kind === 'execution_run') {
                const header = headerReads.owner?.read(follow.source);
                if (header?.failed || header?.unavailable) continue;
            } else if (workflowFailed(follow.source.runId)) continue;
            if (follow.source.kind === 'execution_run' && follow.onceDeliveries?.some(delivery => delivery.event.kind !== 'needs_you')) countable.add(sourceKey(follow.source));
            if (workflowActivityAvailable && follow.source.kind === 'workflow_run' && !workflowAttention.runIds.includes(follow.source.runId)
                && !occurrenceRunIds.has(follow.source.runId)
                && follow.onceDeliveries?.some(delivery => delivery.event.kind !== 'needs_you')) {
                countable.add(sourceKey(follow.source));
                workflowRunIds.push(follow.source.runId);
            }
        }
        // Whoever follows a Run hears its ending from that Follow. A delivered notice whose Run can't be read is no row here.
        const ownNoticeRuns = [lifetime.scope.serverId, ...(follows ?? EMPTY_FOLLOWS).flatMap(follow => follow.source.kind !== 'execution_run'
            || follow.onceDeliveries?.some(delivery => delivery.event.kind !== 'needs_you') && !countable.has(sourceKey(follow.source)) ? []
            : [follow.source.runId])].join('\n');
        const availableWorkflowFollows = workflowFollows.filter(follow => !workflowFailed(follow.source.runId));
        const needsYouCount = entries.filter(entry => {
            const type = classifyInboxExecutionRunEntry(entry);
            return type !== null && inboxItemView(type) === 'needs_you';
        }).length;
        return { entries, workflowFollows: availableWorkflowFollows, count: countable.size, needsYouCount, ownNoticeRuns,
            workflowRunsWithNotice: [lifetime.scope.serverId, ...workflowRunIds].join('\n'), markOpened, retry,
            ...(detailsDemanded && (activityFollows || entries.length) ? { activityWork: {
                scope: lifetime.scope, executionRuns: entries,
                ...(activityFollows && { workflowRuns: workflowWindow.rows, workflowFollows: activityFollows }),
            } } : {}),
            loading: census?.lifetime !== lifetime || census.loading || Boolean(follows && (projection?.follows !== follows || projection.loading)),
            failed: census?.lifetime === lifetime && (census.failed || Boolean(projection?.follows === follows && projection.failed)) };
    }, [enabled, lifetime, follows, projection, census, workflowFollows, workflowActivityAvailable, workflowAttention.runIds, occurrenceRunIds, markOpened, retry, headerReads, workflowFailed, activityFollows, workflowWindow.rows, detailsDemanded]);
}

function SourceProvider(props: Readonly<{ children: React.ReactNode }>) {
    const [details, setDetails] = React.useState(0);
    const source = useCreateSource(details > 0);
    const acquireDetails = React.useCallback(() => {
        setDetails(value => value + 1);
        return () => setDetails(value => value - 1);
    }, []);
    const value = React.useMemo(() => ({ ...source, acquireDetails }), [source, acquireDetails]);
    const { ownNoticeRuns } = source;
    const runsWithOwnNotice = React.useMemo((): RunsWithOwnNotice => {
        const [serverId, ...runIds] = ownNoticeRuns.split('\n');
        return runIds.length ? { serverId: normalizeActionOperationServerId(serverId), runIds: new Set(runIds) } : NO_RUNS_WITH_OWN_NOTICE;
    }, [ownNoticeRuns]);
    const { workflowRunsWithNotice } = source;
    const listedWorkflowRuns = React.useMemo((): InboxListedRuns => {
        const [serverId, ...runIds] = workflowRunsWithNotice.split('\n');
        return serverId && runIds.length ? { serverId, runIds } : NO_LISTED_RUNS;
    }, [workflowRunsWithNotice]);
    return <CountContext.Provider value={source.count}><NeedsYouCountContext.Provider value={source.needsYouCount}><LoadingContext.Provider value={source.loading}>
        <RunsWithOwnNoticeContext.Provider value={runsWithOwnNotice}>
            <WorkflowRunsWithNoticeContext.Provider value={listedWorkflowRuns}>
                <SourceContext.Provider value={value}>{props.children}</SourceContext.Provider>
            </WorkflowRunsWithNoticeContext.Provider>
        </RunsWithOwnNoticeContext.Provider>
    </LoadingContext.Provider></NeedsYouCountContext.Provider></CountContext.Provider>;
}

export function InboxExecutionRunSourceBoundary(props: Readonly<{ children: React.ReactNode }>) {
    const existing = React.useContext(SourceContext);
    return existing ? <>{props.children}</> : <SourceProvider>{props.children}</SourceProvider>;
}
export function useInboxExecutionRunSource(active = true): Source {
    const source = React.useContext(SourceContext);
    React.useEffect(() => active ? source?.acquireDetails() : undefined, [active, source?.acquireDetails]);
    return active ? source ?? EMPTY_SOURCE : EMPTY_SOURCE;
}
export function useInboxExecutionRunCount(): number { return React.useContext(CountContext); }
/** The Runs whose failure stands in their own row, so the operation that started one gives no second row or count. */
export function useInboxRunsWithOwnNotice(): RunsWithOwnNotice { return React.useContext(RunsWithOwnNoticeContext); }
/** The Workflow Runs listed for a delivered one-time notice, outside the attention window. */
export function useInboxWorkflowRunsWithNotice(): InboxListedRuns { return React.useContext(WorkflowRunsWithNoticeContext); }
export function useInboxExecutionRunNeedsYouCount(): number { return React.useContext(NeedsYouCountContext); }
export function useInboxExecutionRunsLoading(): boolean { return React.useContext(LoadingContext); }
