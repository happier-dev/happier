import * as React from 'react';
import { createStore } from 'zustand/vanilla';
import type { StoreApi } from 'zustand/vanilla';
import { AccountNoticeInvestigationBoundary } from './AccountNoticeInvestigationProvider';

import type { InboxStepRun } from '@/activity/presentation/buildInboxSessionPresentation';
import { isStepResultToldByRun, isWorkflowRunAskedByItsSteps } from '@/activity/presentation/buildInboxWorkGroups';
import { useActivityOverviewSummary } from '@/activity/source/useActivityOverview';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useInboxActionOperationSummary } from '@/sync/domains/actionOperations/useActionOperations';
import { useActiveServerAccountScopeLifetime, useFriendRequestCount } from '@/sync/domains/state/storage';
import { useStorage } from '@/sync/domains/state/storageStore';
import { countInboxDiscussionItems, countInboxItems, countInboxNeedsYou } from '@/components/inbox/inboxCounts';
import { useInboxDiscussionAttention } from './useInboxDiscussionSource';
import { useInboxFriendRequestsVisible } from './useInboxFriendRequests';
import { useInboxSessionSource } from './useInboxSessionSource';
import { InboxExecutionRunSourceBoundary, useInboxExecutionRunCount, useInboxExecutionRunNeedsYouCount, useInboxExecutionRunsLoading, useInboxRunsWithOwnNotice, useInboxWorkflowRunsWithNotice } from './useInboxExecutionRunSource';
import { InboxArtifactSourceBoundary, useInboxArtifactSource, useInboxArtifactOpenCount, useInboxArtifactNeedsYouCount, useInboxArtifactRowDemand, useInboxSourceReadsAdmitted } from './useInboxArtifactSource';

import { useAutomationAttentionSource, useWorkflowAttentionSource, WorkflowAttentionSourceBoundary } from './useWorkflowAttentionSource';
import { useManagedMachineDeletionAttention } from '@/activity/source/useManagedMachineDeletionSource';
import { useInboxMachineReachability } from './useInboxMachineReachability';
import { useInboxFirstRead } from './useInboxFirstRead';
import { useInboxMachineSignInRead } from './useInboxMachineSignInItems';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { forEachActivitySummaryCandidate, readActivitySummaryFacts, areActivitySummaryFactsEqual, type ActivitySummaryFacts } from '@/activity/source/buildActivityOverviewFromSource';
import { createActivitySourceAddressTable } from '@/activity/source/activitySourceSessionAddresses';
import { useSharedActivitySourceProjection, type ActivitySourceProjectionInput } from '@/activity/source/sharedActivitySourceProjection';
import { sessionAddressKey, areSessionAddressesEqual, type SessionAddress } from '@/sync/domains/session/sessionAddress';

import { InboxAccountCausesBoundary, useInboxAccountCauses } from './useInboxAccountCauses';

export type InboxSummary = Readonly<{
    count: number | null;
    /** The "Needs you" share of `count` (`countInboxNeedsYou`): what the rail counts in amber. */
    needsYouCount: number | null;
    /** Set while a source of `needsYouCount` is read for the first time: that something waits is known, how much is not. */
    needsYouLoading?: true;
    hasContent: boolean | null;
}>;

const NO_ROWS: ArrayLike<unknown> = Object.freeze({ length: 0 });
const UNKNOWN_SUMMARY: InboxSummary = Object.freeze({ count: null, needsYouCount: null, hasContent: null });

/** The Inbox lists no row for a Run that needs only what its counted step Sessions ask, so neither does its count. */
function useWorkflowAttentionBeyondSteps(stepRuns: readonly InboxStepRun[] | undefined) {
    const attention = useWorkflowAttentionSource();
    const { serverId } = attention;
    const asking = React.useMemo(() => {
        const counts = new Map<string, number>();
        for (const run of stepRuns ?? []) {
            if (run.asks && serverId && areServerProfileIdentifiersEquivalent(run.serverId, serverId)) counts.set(run.runId, (counts.get(run.runId) ?? 0) + 1);
        }
        return [...counts];
    }, [stepRuns, serverId]);
    const covered = useStorage(state => asking.filter(([runId, count]) => isWorkflowRunAskedByItsSteps(
        state.workflowRunsById[workflowRunStoreKey(runId, state.profileScope)]?.summary, count)).map(([runId]) => runId).join('\n'));
    return React.useMemo(() => {
        if (!covered) return attention;
        const coveredIds = new Set(covered.split('\n'));
        return { ...attention, runIds: attention.runIds.filter(id => !coveredIds.has(id)) };
    }, [attention, covered]);
}

export function useInboxSummary(): InboxSummary {
    const activity = useActivityOverviewSummary();
    const accountCauses = useInboxAccountCauses();
    const sessionSource = useInboxSessionSource();
    const artifactSource = useInboxArtifactSource();
    // The rail badge is waiting for nothing at launch: its own reads start once the destination is usable.
    // A surface that presents the summary demands it, and an open Inbox reads through its own model.
    const usable = useInboxSourceReadsAdmitted();
    const activeServerId = useStorage(state => state.profileScope?.serverId ?? null);
    const serverId = usable ? activeServerId : null;
    const lifetime = useActiveServerAccountScopeLifetime();
    const machineDeletionEntries = useManagedMachineDeletionAttention(serverId);
    const machineReachabilityEntries = useInboxMachineReachability(captureActiveServerAccountScopeLifetime());
    const { items: machineSignInItems, phase: machineSignInPhase } = useInboxMachineSignInRead(usable ? lifetime : null);
    const openApprovalCount = useInboxArtifactOpenCount();
    const artifactNeedsYouCount = useInboxArtifactNeedsYouCount();
    const friendRequestsVisible = useInboxFriendRequestsVisible();
    const friendRequestCount = useFriendRequestCount(usable && friendRequestsVisible);
    const actionOperations = useInboxActionOperationSummary(useInboxRunsWithOwnNotice());
    // Workflow attention is 03's window membership, less the Runs whose step Sessions are already counted for them.
    const workflowAttention = useWorkflowAttentionBeyondSteps(activity.stepRuns);
    const executionRuns = useInboxExecutionRunCount();
    const executionRunNeedsYouCount = useInboxExecutionRunNeedsYouCount();
    const executionRunsLoading = useInboxExecutionRunsLoading();
    const automationAttention = useAutomationAttentionSource();
    const workflowRunsWithNotice = useInboxWorkflowRunsWithNotice();
    const stepResultsToldByRuns = React.useMemo(() => activity.stepRuns?.filter(step =>
        isStepResultToldByRun(step, [workflowAttention, automationAttention, workflowRunsWithNotice])).length ?? 0,
    [activity.stepRuns, workflowAttention, automationAttention, workflowRunsWithNotice]);
    const discussionAttention = useInboxDiscussionAttention(serverId);
    const discussionCount = React.useMemo(() => countInboxDiscussionItems(discussionAttention.source), [discussionAttention.source]);
    const discussionNeedsYouCount = React.useMemo(() => countInboxDiscussionItems(discussionAttention.source, 'needs_you'), [discussionAttention.source]);
    const visibleFriendRequestCount = friendRequestsVisible ? friendRequestCount : 0;
    // The one Inbox count formula, fed from the always-mounted narrow projections; an open Inbox
    // feeds the same formula from its model, so the badge, popover and page agree.
    const count = countInboxItems({
        sessions: activity.inboxContentCount - stepResultsToldByRuns - accountCauses.coveredUpdates,
        accounts: accountCauses.rows.length,
        workflowRuns: workflowAttention.runIds.length,
        executionRuns,
        automationRuns: automationAttention.runIds.length,
        approvalsAndNotices: openApprovalCount,
        operations: actionOperations.count,
        friendRequests: visibleFriendRequestCount,
        discussions: discussionCount,
        machines: machineDeletionEntries.length + machineReachabilityEntries.length + machineSignInItems.length,
    });

    // The same "Needs you" formula the open Inbox uses, fed lengths from the narrow projections.
    const needsYouCount = countInboxNeedsYou({
        sessionPresentation: { sessionsNeedingAttention: { length: activity.inboxNeedsYouCount - accountCauses.coveredNeedsYou }, readySessions: NO_ROWS },
        workflowAttention, automationAttention,
        executionRunNeedsYouCount,
        discussionNeedsYouCount,
        openApprovals: { length: artifactNeedsYouCount }, openUsageNotices: NO_ROWS,
        actionOperationEntries: { length: actionOperations.count },
        machineDeletionEntries, machineSignInItems, friendRequests: NO_ROWS, sharedCauses: accountCauses.rows,
    });

    const needsYouLoading = useInboxFirstRead(sessionSource.loading || artifactSource.phase === 'loading' || executionRunsLoading
        || machineSignInPhase === 'reading'
        || [workflowAttention, automationAttention].some(attention => attention.available && attention.phase === 'loading')
        || (discussionAttention.attention?.status === 'loading' && discussionAttention.attention.nextCursor === null));
    // What is counted stands also when a source failed or holds more; only an Inbox read in full says that nothing waits.
    const answered = !sessionSource.loading && !sessionSource.retry
        && artifactSource.phase === 'current';
    const hasArtifactAnswer = !needsYouLoading || artifactSource.phase !== 'loading' || artifactSource.hasOtherHomeApprovals === true;
    return React.useMemo(() => hasArtifactAnswer ? {
        count: count > 0 || answered ? count : null,
        needsYouCount: needsYouCount > 0 || answered ? needsYouCount : null,
        ...(needsYouLoading ? { needsYouLoading } : {}),
        hasContent: count > 0 || (answered ? false : null),
    } : UNKNOWN_SUMMARY, [count, needsYouCount, needsYouLoading, hasArtifactAnswer, answered]);
}

const InboxSummaryContext = React.createContext<StoreApi<InboxSummary> | null>(null);

/** Standalone specimens and surfaces use the same summary producer as the app shell. */
export function InboxSummaryBoundary(props: Readonly<{ children: React.ReactNode }>) {
    return React.useContext(InboxSummaryContext) ? <>{props.children}</> : <InboxSummaryProvider>{props.children}</InboxSummaryProvider>;
}

/** The excluded Session's own canonical summary fact, without mounting Inbox row details. */
export function useInboxSessionNeedsYou(address: SessionAddress | null, presented = true): boolean {
    const serverId = address?.serverId;
    const sessionId = address?.sessionId;
    const createProjector = React.useMemo(() => () => {
        const target = serverId && sessionId ? { serverId, sessionId } : null;
        let nowMs = Date.now();
        const table = createActivitySourceAddressTable<ActivitySummaryFacts>({ includeWarmSourceWhenNotReady: true,
            classify: (source, addresses) => {
                const facts = new Map<string, ActivitySummaryFacts>();
                if (!target || addresses && !addresses.some(address => areSessionAddressesEqual(address, target))) return facts;
                forEachActivitySummaryCandidate({ source, nowMs, includeWarmSourceWhenNotReady: true, addresses: [target] }, visited => {
                    facts.set(sessionAddressKey(visited.entry.address), readActivitySummaryFacts(visited, nowMs));
                });
                return facts;
            }, isSame: areActivitySummaryFactsEqual });
        let published = { needsYou: false, nextAttentionBoundaryMs: null as number | null };
        return { project: ({ source, nowMs: at, state }: ActivitySourceProjectionInput) => {
            nowMs = at;
            table.update(source, state);
            const facts = target ? table.entries().get(sessionAddressKey(target)) : undefined;
            const needsYou = facts?.inboxNeedsYou ?? false;
            const nextAttentionBoundaryMs = facts?.nextAttentionBoundaryMs ?? null;
            if (published.needsYou !== needsYou || published.nextAttentionBoundaryMs !== nextAttentionBoundaryMs) published = { needsYou, nextAttentionBoundaryMs };
            return published;
        }, observeUnchangedSource: (state: Parameters<typeof table.observeUnchangedSource>[0]) => table.observeUnchangedSource(state) };
    }, [serverId, sessionId]);
    return useSharedActivitySourceProjection(createProjector, (_previous, next) => next, { presented, changeDetection: 'identity' }).needsYou;
}

function InboxSummaryContextProvider(props: Readonly<{ children: React.ReactNode }>) {
    const summary = useInboxSummary();
    const [store] = React.useState(() => createStore<InboxSummary>(() => summary));
    React.useLayoutEffect(() => { store.setState(summary, true); }, [store, summary]);
    return (
        <InboxSummaryContext.Provider value={store}>
            {props.children}
        </InboxSummaryContext.Provider>
    );
}

/** The app shell's one Inbox summary owner; it also mounts the one workflow attention loader. */
export function InboxSummaryProvider(props: Readonly<{ children: React.ReactNode }>) {
    return (
        <AccountNoticeInvestigationBoundary><InboxArtifactSourceBoundary><WorkflowAttentionSourceBoundary>
            <InboxExecutionRunSourceBoundary><InboxAccountCausesBoundary><InboxSummaryContextProvider>{props.children}</InboxSummaryContextProvider></InboxAccountCausesBoundary></InboxExecutionRunSourceBoundary>
        </WorkflowAttentionSourceBoundary></InboxArtifactSourceBoundary></AccountNoticeInvestigationBoundary>
    );
}

const subscribeNothing = () => () => {};

export function useSharedInboxSummary(presented = true, options?: Readonly<{ exactArtifactCounts: boolean }>): InboxSummary {
    const layoutPresented = useLayoutPresentationActive();
    // Presenting exact counts demands the rows, which also admits the summary's own reads at once.
    useInboxArtifactRowDemand(presented && layoutPresented && options?.exactArtifactCounts === true);
    const store = React.useContext(InboxSummaryContext);
    if (!store) throw new Error('useSharedInboxSummary must be rendered under InboxSummaryProvider');
    const held = React.useRef(store.getState());
    const read = React.useCallback(() => presented ? store.getState() : held.current, [store, presented]);
    const summary = React.useSyncExternalStore(presented ? store.subscribe : subscribeNothing, read, read);
    if (presented) held.current = summary;
    return summary;
}
