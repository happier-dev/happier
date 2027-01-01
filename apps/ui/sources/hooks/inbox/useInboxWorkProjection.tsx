import * as React from 'react';
import { buildTaskAddressKeyV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { readTodoReturnAcceptanceV1 } from '@happier-dev/protocol/todos/todoLinkedTaskV1';
import { projectTriageTaskReturnMergeV1, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { shallow } from 'zustand/shallow';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { isSessionAwarenessContentReadableV1 } from '@happier-dev/protocol/sessions/awareness/availability';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import type { SessionAttentionStanding } from '@happier-dev/protocol/sessions/organization/standings';
import { useActivityOverview } from '@/activity/source/useActivityOverview';
import { useActivityBoundaryRefresh } from '@/activity/source/useActivityBoundaryRefresh';
import { useActivityFollowCandidatesDemand } from '@/activity/source/activityPersonalSessionMembership';
import { useActivityAttentionSource } from '@/activity/source/useActivityAttentionSource';
import { readActivitySourceAttentionMessages } from '@/activity/source/buildActivityOverviewFromSource';
import { buildInboxSessionPresentation, classifyInboxSessionCandidate, inboxSessionCandidateNeedsRequestDetails, type InboxSessionAttentionEntry } from '@/activity/presentation/buildInboxSessionPresentation';
import { buildInboxWorkGroups, isInboxSessionFailureWithoutRequest, withoutStepResultsToldByRuns, type InboxTaskReturn, type InboxWorkGroup } from '@/activity/presentation/buildInboxWorkGroups';
import { readWorkflowPublicationApprovalRunId } from '@/sync/domains/artifacts/approvalArtifactAdmission';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { retryAccountTaskInventory, useAccountTaskInventory } from '@/sync/ops/actions/accountTaskInventory';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readSessionWorkflowStepRunId } from '@/components/sessions/work/readSessionWorkflowStepRunId';
import { readSessionWorkStalled } from '@/components/work/status/sessionWorkStatusFacts';
import { useSetting } from '@/sync/store/hooks';
import { useStorage } from '@/sync/domains/state/storageStore';
import { EMPTY_STORAGE_SCOPE, type StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { Session } from '@/sync/domains/state/storageTypes';
import { resolveWorkflowRunRows, workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { useWorkflowRunRows, useSessionOrganizationProjections, useMachineDisplayById } from '@/sync/domains/state/storage';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { buildSessionOrganizationLabelKey, buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { readSessionSnooze } from '@/sync/domains/session/organization/readSessionSnooze';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { buildSessionOrganizationListViewState } from '@/sync/domains/session/organization/viewState';
import { projectSessionWorkspaceColors } from '@/sync/domains/session/organization/projectWorkspaceColors';
import { readSessionAppearanceWorkspaceKey } from '@/sync/domains/session/organization/appearanceWorkspaceKey';
import { createEffectiveSessionAppearanceColorsSelector } from '@/sync/store/selectors/sessionAppearance';
import type { SessionAppearanceColor } from '@/sync/domains/session/organization/appearanceColor';
import { useInboxPluginSessionRows } from './useInboxPluginSessionRows';
import { useInboxPendingRequests } from './useInboxPendingRequests';
import { useInboxSessionSource } from './useInboxSessionSource';
import { InboxPluginDeclarationDemand } from './InboxPluginDeclarationDemand';
import { InboxExecutionRunSourceBoundary, useInboxExecutionRunSource } from './useInboxExecutionRunSource';
import { InboxArtifactSourceBoundary, useInboxOtherHomeApprovals, useInboxArtifactRowDemand, useInboxArtifactSource } from './useInboxArtifactSource';
import type { WorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { useFullWorkflowAttentionSource, useAutomationAttentionSource, useInboxWorkflowOccurrenceRunIds, WorkflowAttentionSourceBoundary } from './useWorkflowAttentionSource';

/**
 * A worker whose machine went offline with its turn in flight (ORC O7). The Session facts owner's
 * stalled fact, which the Work tab counts too; outstanding reports never make a worker stalled.
 */
function isStalledWorker(session: Session, nowMs: number): boolean {
    if (!readSessionManagerSessionIdV1(session) || typeof session.archivedAt === 'number') return false;
    return readSessionWorkStalled(session, nowMs);
}

const EMPTY_SESSIONS: readonly Session[] = Object.freeze([]);
const EMPTY_APPEARANCE_SCOPE: StorageSubscriptionScope = Object.freeze({});
const EMPTY_SNOOZED: readonly Readonly<{ session: Session; remindAt: number }>[] = Object.freeze([]);
const EMPTY_APPEARANCE_TARGETS: readonly Readonly<{
    serverId: string;
    sessionId: string;
    workspaceKey: string | null;
    workspaceColor: SessionAppearanceColor | null | undefined;
}>[] = Object.freeze([]);
const readOriginRunId = ({ candidate }: InboxSessionAttentionEntry) => readSessionWorkflowStepRunId(candidate.session);
const EMPTY_STANDINGS: Readonly<Record<string, SessionAttentionStanding>> = Object.freeze({});

export function deriveInboxStalledSessions(
    sessionsById: Readonly<Record<string, Session>>,
    nowMs: number,
    previous?: readonly Session[],
): readonly Session[] {
    let stalled: Session[] | null = null;
    for (const id in sessionsById) {
        if (!Object.prototype.hasOwnProperty.call(sessionsById, id)) continue;
        const session = sessionsById[id];
        if (!session || !isStalledWorker(session, nowMs)) continue;
        if (stalled === null) stalled = [session];
        else stalled.push(session);
    }
    if (stalled === null) return EMPTY_SESSIONS;
    if (previous && previous.length === stalled.length && stalled.every((session, index) => session === previous[index])) {
        return previous;
    }
    return stalled;
}

export function deriveInboxSnoozedSessions(
    sessionsById: Readonly<Record<string, Session>>,
    attentionStandings: Readonly<Record<string, SessionAttentionStanding>>,
    nowMs: number,
    previous?: readonly Readonly<{ session: Session; remindAt: number }>[],
): readonly Readonly<{ session: Session; remindAt: number }>[] {
    let hasActiveReminder = false;
    for (const key in attentionStandings) {
        if (!Object.prototype.hasOwnProperty.call(attentionStandings, key)) continue;
        const standing = attentionStandings[key];
        if (typeof standing?.remindAt === 'number' && standing.remindAt > nowMs) {
            hasActiveReminder = true;
            break;
        }
    }
    if (!hasActiveReminder) return EMPTY_SNOOZED;
    let snoozed: Array<{ session: Session; remindAt: number }> | null = null;
    for (const id in sessionsById) {
        if (!Object.prototype.hasOwnProperty.call(sessionsById, id)) continue;
        const session = sessionsById[id];
        if (!session) continue;
        const remindAt = readSessionSnooze(attentionStandings, { serverId: session.serverId ?? '', sessionId: session.id }, nowMs);
        if (remindAt !== null) {
            const entry = { session, remindAt };
            if (snoozed === null) snoozed = [entry];
            else snoozed.push(entry);
        }
    }
    if (snoozed === null) return EMPTY_SNOOZED;
    if (
        previous
        && previous.length === snoozed.length
        && snoozed.every((entry, index) => entry.session === previous[index]!.session && entry.remindAt === previous[index]!.remindAt)
    ) {
        return previous;
    }
    return snoozed;
}
const NO_TASK_RETURNS: readonly InboxTaskReturn[] = Object.freeze([]);

function useInboxTaskReturns(profileScope: ServerAccountScope | null, enabled: boolean) {
    // The Home holds the Tasks: when the plugin list cannot be read they are read all the same, or the returns would be
    // missing from an Inbox that says nothing waits.
    const lifetime = useAppShellPluginUiProjection(({ pluginUiProjection, phase, accountLifetime }) =>
        (pluginUiProjection ? pluginUiProjection.installedPackagesById[TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1]?.enabled === true
            : phase === 'unavailable') ? accountLifetime : null, enabled);
    const binding = enabled && areServerAccountScopesEqual(profileScope, lifetime?.scope) ? lifetime : null;
    const read = useAccountTaskInventory(binding);
    const failed = read.status === 'unavailable';
    const retry = React.useMemo(() => binding && failed ? () => retryAccountTaskInventory(binding) : undefined, [binding, failed]);
    const inventory = 'inventory' in read ? read.inventory : null;
    const tasksByAddress = React.useMemo(() => inventory ? new Map(inventory.todos.map(todo => [
        buildTaskAddressKeyV1({ ownerAccountId: todo.ownerAccountId ?? inventory.scope.accountId, taskId: todo.id }), todo,
    ])) : undefined, [inventory]);
    const retained = React.useRef(NO_TASK_RETURNS);
    const rows = React.useMemo(() => {
        if (!inventory || !tasksByAddress) return retained.current = NO_TASK_RETURNS;
        const { serverId, accountId } = inventory.scope;
        const next: InboxTaskReturn[] = [];
        const jobOf = (todo: (typeof inventory.todos)[number]) => {
            const above = (child: typeof todo) => child.parentId === undefined ? undefined
                : tasksByAddress.get(buildTaskAddressKeyV1({ ownerAccountId: child.ownerAccountId ?? accountId, taskId: child.parentId }));
            let job = above(todo);
            for (let higher = job; higher; higher = above(higher)) job = higher;
            return job?.title;
        };
        for (const todo of inventory.todos) {
            const { state, about, lastReturned, ownerAccountId, ownerDisplayName, title } = todo;
            if (state !== 'ready_for_review' || !about || !lastReturned) continue;
            const sharedOwner = ownerAccountId === accountId ? undefined : ownerAccountId;
            const accepts = readTodoReturnAcceptanceV1(todo)?.asked === true;
            const needsReview = hasResourceAccessLevelV1(todo.access ?? null, 'edit')
                && (accepts || projectTriageTaskReturnMergeV1(todo) !== null);
            const job = jobOf(todo);
            next.push({
                serverId, issue: about, task: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(todo.id, sharedOwner) },
                title, ...(sharedOwner === undefined ? {} : { owner: ownerDisplayName ?? null }),
                ...(todo.version === lastReturned.version ? { at: todo.updatedAt } : {}),
                worker: lastReturned.by.sessionId, ...(todo.report ? { report: todo.report } : {}), ...(job === undefined ? {} : { job }),
                needsReview, ...(needsReview && !accepts ? { merges: true as const } : {}),
            });
        }
        return retained.current = retainDeep(retained.current, next);
    }, [inventory, tasksByAddress]);
    return { rows, tasksByAddress, loading: read.status === 'loading', failed, retry };
}

function useCreateInboxWorkProjection(waitForInitialResourceCoverage: boolean, readPendingRequests: boolean) {
    const order = useSetting('inboxShowFirst');
    const presented = useLayoutPresentationActive();
    const readsDetails = presented || waitForInitialResourceCoverage;
    const { overview } = useActivityOverview();
    const profileScope = useStorage(state => state.profileScope);
    const detailAddresses = React.useMemo(() => overview.candidates.flatMap(candidate => {
        const serverId = candidate.address?.serverId ?? candidate.serverId;
        if (!serverId) return [];
        const addresses: SessionAddress[] = [];
        const classification = classifyInboxSessionCandidate(candidate);
        const canShowAddressedInput = profileScope && areServerProfileIdentifiersEquivalent(serverId, profileScope.serverId)
            && classification.section !== null && candidate.session.latestTurnAuthorityInput
            && isSessionAwarenessContentReadableV1(candidate.awareness.encryption);
        if (canShowAddressedInput || inboxSessionCandidateNeedsRequestDetails(candidate, classification)) {
            addresses.push({ serverId, sessionId: candidate.sessionId });
        }
        const managerSessionId = readSessionManagerSessionIdV1(candidate.presentationSource?.relations ?? candidate.session);
        if (managerSessionId) addresses.push({ serverId, sessionId: managerSessionId });
        return addresses;
    }), [overview.candidates, profileScope]);
    // Request rows, addressed inputs and worker headlines read the admitted, retained transcript.
    // The Activity source keeps unrelated transcript arrivals outside this projection.
    const source = useActivityAttentionSource({ detailAddresses });
    // The full grouping census serves a presented Inbox or an explicit Action read.
    useInboxArtifactRowDemand(readsDetails);
    const focusedApprovals = useStorage(state => state.artifactListedOpenApprovals);
    const otherHomeApprovals = useInboxOtherHomeApprovals();
    const openApprovalEntries = React.useMemo(() => [...Object.values(focusedApprovals), ...otherHomeApprovals],
        [focusedApprovals, otherHomeApprovals]);
    const artifactSource = useInboxArtifactSource();
    const pluginSessionInbox = useInboxPluginSessionRows(waitForInitialResourceCoverage);
    const { rows: taskReturns, tasksByAddress, loading: taskReturnsLoading, failed: taskReturnsFailed, retry: retryTaskReturns } =
        useInboxTaskReturns(profileScope, readsDetails);
    const executionRuns = useInboxExecutionRunSource(readsDetails);
    const { workflowAttention, workflowRunIdsWithOccurrence, workflowRunIdsWithApproval } = useFullWorkflowAttentionSource(readsDetails);
    const occurrenceRunIds = useInboxWorkflowOccurrenceRunIds();
    const workflowRunOnceDeliveries = React.useMemo(() => new Map(executionRuns.workflowFollows.map(follow =>
        [follow.source.runId, follow.onceDeliveries ?? []] as const)), [executionRuns.workflowFollows]);
    const workflowRunIds = React.useMemo(() => [...new Set([
        ...workflowAttention.runIds, ...workflowRunIdsWithApproval, ...[...workflowRunOnceDeliveries.keys()].filter(id => !occurrenceRunIds.has(id)),
    ])], [workflowAttention.runIds, workflowRunIdsWithApproval, workflowRunOnceDeliveries, occurrenceRunIds]);
    const loadedWorkflowRuns = useWorkflowRunRows(workflowRunIds);
    const approvalWorkflowRuns = React.useMemo(() => loadedWorkflowRuns.filter(row => workflowRunIdsWithApproval.has(row.id)),
        [loadedWorkflowRuns, workflowRunIdsWithApproval]);
    const workflowRuns = React.useMemo(() => {
        const attentionRunIdSet = new Set(workflowAttention.runIds);
        return loadedWorkflowRuns.filter(row => attentionRunIdSet.has(row.id)
            || workflowRunOnceDeliveries.get(row.id)?.some(delivery => delivery.event.kind !== 'needs_you')
            || row.summary?.attentionRequired === true && workflowRunOnceDeliveries.has(row.id));
    }, [loadedWorkflowRuns, workflowAttention.runIds, workflowRunOnceDeliveries]);
    const automationAttention = useAutomationAttentionSource();
    const automationRuns = useWorkflowRunRows(automationAttention.runIds);
    const attentionStandings = useStorage((state) => state.sessionOrganizationAttentionStandingsBySessionKey) ?? EMPTY_STANDINGS;
    const appearanceHomes = React.useMemo(() => [...new Set(overview.candidates.flatMap(candidate => {
        const home = candidate.address?.serverId ?? candidate.serverId;
        return home ? [home] : [];
    }))], [overview.candidates]);
    const appearanceOrganizations = useSessionOrganizationProjections(appearanceHomes);
    const selectAppearanceTargets = React.useMemo(() => {
        let previousMachines: Parameters<typeof projectSessionWorkspaceColors>[0]['machines'];
        let previousTargets: readonly Readonly<{ serverId: string; sessionId: string; workspaceKey: string | null; workspaceColor: SessionAppearanceColor | null | undefined }>[] | undefined;
        return (machines: Parameters<typeof projectSessionWorkspaceColors>[0]['machines']) => {
            if (overview.candidates.length === 0) return EMPTY_APPEARANCE_TARGETS;
            if (previousTargets && machines === previousMachines) return previousTargets;
            const workspaceColorsByServerId = new Map(appearanceHomes.map(serverId => {
                const view = buildSessionOrganizationListViewState({ serverId, projection: appearanceOrganizations[serverId] ?? null });
                return [serverId, projectSessionWorkspaceColors({ workspaceColors: view.workspaceColorsV1,
                    workspaceRefs: source.workspaceRefsV1 ?? [], censusServerId: serverId === source.activeServerId ? serverId : undefined, machines })] as const;
            }));
            const candidateSessionIds = new Set<string>();
            for (const candidate of overview.candidates) candidateSessionIds.add(candidate.sessionId);
            const indexed = new Map<string, Extract<NonNullable<(typeof source.sessionListIndexByServerId)[string]>[number], { type: 'session' }>>();
            for (const serverId in source.sessionListIndexByServerId) {
                if (!Object.prototype.hasOwnProperty.call(source.sessionListIndexByServerId, serverId)) continue;
                const items = source.sessionListIndexByServerId[serverId];
                if (!items) continue;
                for (let i = 0; i < items.length; i += 1) {
                    const item = items[i]!;
                    if (item.type === 'session' && candidateSessionIds.has(item.sessionId)) {
                        indexed.set(sessionAddressKey({ serverId, sessionId: item.sessionId }), item);
                    }
                }
            }
            const targets = overview.candidates.flatMap(candidate => {
                const serverId = candidate.address?.serverId ?? candidate.serverId;
                if (!serverId) return [];
                const item = indexed.get(sessionAddressKey({ serverId, sessionId: candidate.sessionId }));
                const workspaceKey = readSessionAppearanceWorkspaceKey(item ?? (candidate.session.projectKey ? {
                    projectKey: { serverId, projectKey: candidate.session.projectKey },
                } : {}));
                return [{ serverId, sessionId: candidate.sessionId, workspaceKey,
                    workspaceColor: workspaceKey ? workspaceColorsByServerId.get(serverId)?.[workspaceKey] : null }];
            });
            previousMachines = machines;
            previousTargets = targets;
            return targets;
        };
    }, [appearanceHomes, appearanceOrganizations, overview.candidates, source.sessionListIndexByServerId, source.workspaceRefsV1, source.activeServerId]);
    const appearanceTargets = useMachineDisplayById(selectAppearanceTargets);
    const appearanceColorsScope = React.useMemo<StorageSubscriptionScope>(() => {
        if (appearanceTargets.length === 0) return EMPTY_APPEARANCE_SCOPE;
        const sessionKeys = new Set<string>();
        const labelKeys = new Set<string>();
        for (const target of appearanceTargets) {
            sessionKeys.add(buildSessionOrganizationSessionKey(target.serverId, target.sessionId));
            if (target.workspaceKey) {
                labelKeys.add(buildSessionOrganizationLabelKey({
                    serverId: target.serverId,
                    labelKind: 'workspace',
                    scopeKey: target.workspaceKey,
                }));
            }
        }
        return {
            sessionOrganizationAppearancesBySessionKey: [...sessionKeys],
            sessionOrganizationLabelsByLabelKey: [...labelKeys],
        };
    }, [appearanceTargets]);
    const selectAppearanceColors = React.useMemo(() => createEffectiveSessionAppearanceColorsSelector(appearanceTargets), [appearanceTargets]);
    const appearanceColorsBySessionKey = useStorage(selectAppearanceColors, appearanceColorsScope);
    const baseSessionPresentation = React.useMemo(
        () => buildInboxSessionPresentation({
            order,
            appearanceColorsBySessionKey,
            overview,
            resolveMessages: (candidate) => readActivitySourceAttentionMessages(source, candidate.address),
        }),
        [order, overview, source.sessionMessagesById, source.sessionsById, appearanceColorsBySessionKey],
    );
    const sessionPresentation = useInboxPendingRequests(baseSessionPresentation, readPendingRequests && presented, order);

    const stepRunIds = React.useMemo(() => {
        if (!profileScope) return [];
        const ids = new Set<string>();
        for (const entry of sessionPresentation.sessionsNeedingAttention) {
            const { candidate } = entry;
            if (!areServerProfileIdentifiersEquivalent(candidate.address?.serverId ?? candidate.serverId, profileScope.serverId)
                || !isInboxSessionFailureWithoutRequest(entry)) continue;
            const id = readOriginRunId(entry);
            if (id) ids.add(id);
        }
        return [...ids];
    }, [profileScope, sessionPresentation.sessionsNeedingAttention]);
    const stepRunScope = React.useMemo<StorageSubscriptionScope>(() => profileScope && stepRunIds.length > 0
        ? { workflowRunsById: stepRunIds.map(id => workflowRunStoreKey(id, profileScope)) } : EMPTY_STORAGE_SCOPE,
    [profileScope, stepRunIds]);
    // Read retained bodies only. A missing Run must not turn a step failure into a detail fetch.
    const retainedStepRunRows = useStorage(state => resolveWorkflowRunRows(state.workflowRunsById, stepRunIds, profileScope),
        stepRunScope, shallow);

    const sessionsById = source.sessionsById;
    const resolveInboxSession = React.useCallback((sessionId: string, serverId?: string | null) => {
        const home = serverId ?? profileScope?.serverId;
        const row = readSessionListRowForServerId(source.sessionListRowsByServerId, home, sessionId);
        if (row) return row;
        const hydrated = sessionsById[sessionId];
        return hydrated && areServerProfileIdentifiersEquivalent(hydrated.serverId, home) ? hydrated : null;
    }, [source.sessionListRowsByServerId, profileScope?.serverId, sessionsById]);
    const landings = React.useMemo(() => pluginSessionInbox.rows.flatMap(({ row }) => {
        if (row.landing?.state !== 'open') return [];
        const standing = attentionStandings[buildSessionOrganizationSessionKey(row.session.serverId, row.session.sessionId)];
        if (standing?.standing === false) return [];
        const session = resolveInboxSession(row.session.sessionId, row.session.serverId);
        if (!session?.serverId || !areServerProfileIdentifiersEquivalent(session.serverId, row.session.serverId)
            || typeof session.archivedAt === 'number') return [];
        return [{ session, link: row.landing }];
    }), [pluginSessionInbox.rows, attentionStandings, resolveInboxSession]);
    const previousStalledSessions = React.useRef<readonly Session[]>(EMPTY_SESSIONS);
    const stalledSessions = React.useMemo(() => {
        const next = deriveInboxStalledSessions(sessionsById, Date.now(), previousStalledSessions.current);
        previousStalledSessions.current = next;
        return next;
    }, [sessionsById]);
    const previousSnoozed = React.useRef<readonly Readonly<{ session: Session; remindAt: number }>[]>(EMPTY_SNOOZED);
    const [snoozeClock, refreshSnoozed] = React.useReducer((revision: number) => revision + 1, 0);
    const snoozed = React.useMemo(() => {
        const next = deriveInboxSnoozedSessions(sessionsById, attentionStandings, Date.now(), previousSnoozed.current);
        previousSnoozed.current = next;
        return next;
    }, [attentionStandings, sessionsById, snoozeClock]);
    const nextSnoozeBoundary = React.useMemo(() => snoozed.reduce<number | null>(
        (earliest, { remindAt }) => earliest === null ? remindAt : Math.min(earliest, remindAt), null,
    ), [snoozed]);
    useActivityBoundaryRefresh(nextSnoozeBoundary, refreshSnoozed);
    const previousWorkGroups = React.useRef<readonly InboxWorkGroup[]>([]);
    const workGroups = React.useMemo(() => {
        const next = buildInboxWorkGroups({
        order,
        accountServerId: profileScope?.serverId,
        sessionEntries: sessionPresentation.sessionsNeedingAttention,
        workflowRuns,
        workflowServerId: workflowAttention.serverId,
        automationRuns,
        automationServerId: automationAttention.serverId,
        retainedStepRuns: profileScope ? { scope: profileScope, rows: retainedStepRunRows } : undefined,
        openApprovals: openApprovalEntries,
        stalledSessions,
        landings,
        taskReturns,
        snoozed,
        resolveSession: resolveInboxSession,
        resolveOriginRunId: readOriginRunId,
        }, previousWorkGroups.current);
        previousWorkGroups.current = next;
        return next;
    }, [order, profileScope, retainedStepRunRows, automationAttention.serverId, automationRuns, openApprovalEntries, sessionPresentation.sessionsNeedingAttention, resolveInboxSession, landings, taskReturns, snoozed, stalledSessions, workflowRuns, workflowAttention.serverId]);

    const listedSessionPresentation = React.useMemo(() => withoutStepResultsToldByRuns(sessionPresentation, workGroups,
        { workflowServerId: workflowAttention.serverId, automationServerId: automationAttention.serverId }),
    [sessionPresentation, workGroups, workflowAttention.serverId, automationAttention.serverId]);

    const { loading: sessionListLoading, retry: retrySessionList, sessionListHasMore } = useInboxSessionSource();
    const membershipLoading = artifactSource.phase === 'loading' || executionRuns.loading
        || sessionListLoading
        || (!source.isDataReady && overview.candidates.length === 0)
        || (workflowAttention.available && workflowAttention.phase === 'loading')
        || (automationAttention.available && automationAttention.phase === 'loading') || pluginSessionInbox.loading || taskReturnsLoading;
    // A source that failed or was read only in part can leave out work that still needs the person.
    const membershipComplete = !membershipLoading && !retrySessionList && !sessionListHasMore
        && artifactSource.phase === 'current' && !executionRuns.failed && !pluginSessionInbox.failed && !taskReturnsFailed
        && [workflowAttention, automationAttention].every(attention => !attention.available
            || (attention.phase === 'loaded' && !attention.refreshFailed && !attention.hasMore));
    const { refreshFailed: runReadFailed, failure: runFailure, retry: retryRuns } = workflowAttention;
    const failedRunRead = React.useMemo(() => runReadFailed
        ? { status: 'failed' as const, failure: runFailure ?? null, retry: retryRuns } : undefined, [runReadFailed, runFailure, retryRuns]);
    const previousMembership = React.useRef<InboxWorkMembership | null>(null);
    const membership = React.useMemo(() => {
        const refs: InboxWorkMembership['refs'][number][] = [];
        const seenWorkflowRunIds = new Set<string>();
        for (const group of workGroups) for (const item of group.items) {
            if (item.kind === 'session' && item.standsForRun && item.foldedUnderRunId) {
                seenWorkflowRunIds.add(item.foldedUnderRunId);
                refs.push({ kind: 'workflow_run', runId: item.foldedUnderRunId });
            }
            if (item.kind === 'session' && item.entry.candidate.address) refs.push({ kind: 'session', address: item.entry.candidate.address });
            else if (item.kind === 'workflow_run') {
                seenWorkflowRunIds.add(item.runId);
                refs.push({ kind: 'workflow_run', runId: item.runId });
            }
            // Boards keep the native Run membership when Inbox displays it as an occurrence.
            else if (item.kind === 'automation_run' && workflowRunIdsWithOccurrence.has(item.row.id)) {
                seenWorkflowRunIds.add(item.row.id);
                refs.push({ kind: 'workflow_run', runId: item.row.id });
            }
            // A Run listed as the open approval it waits on keeps its native Run membership too (R21-D2).
            else if (item.kind === 'approval') {
                const runId = readWorkflowPublicationApprovalRunId(item.artifact);
                if (typeof runId === 'string' && workflowRunIdsWithApproval.has(runId) && !seenWorkflowRunIds.has(runId)) {
                    seenWorkflowRunIds.add(runId);
                    refs.push({ kind: 'workflow_run', runId });
                }
            }
        }
        const previous = previousMembership.current;
        const retained = refs.map((ref, index) => {
            const old = previous?.refs[index];
            return old && (ref.kind === 'session' && old.kind === 'session'
                ? sessionAddressKey(ref.address) === sessionAddressKey(old.address)
                : ref.kind === 'workflow_run' && old.kind === 'workflow_run' && ref.runId === old.runId) ? old : ref;
        });
        const stableRefs = previous && retained.length === previous.refs.length
            && retained.every((ref, index) => ref === previous.refs[index]) ? previous.refs : retained;
        const next = previous && stableRefs === previous.refs && membershipLoading === previous.isLoading
            && membershipComplete === previous.isComplete && failedRunRead === previous.failedRunRead
            ? previous : { refs: stableRefs, isLoading: membershipLoading, isComplete: membershipComplete, failedRunRead };
        previousMembership.current = next;
        return next;
    }, [workGroups, membershipLoading, membershipComplete, failedRunRead, workflowRunIdsWithOccurrence, workflowRunIdsWithApproval]);
    return React.useMemo(() => ({ order, source, overview, openApprovalEntries, artifactSource, profileScope,
        pluginSessionInbox, tasksByAddress, taskReturnsLoading, taskReturnsFailed, retryTaskReturns, executionRuns, workflowAttention, workflowRunOnceDeliveries, automationAttention,
        automationRuns, approvalWorkflowRuns, attentionStandings, sessionsById, sessionPresentation: listedSessionPresentation, workGroups, membership, sessionListLoading, retrySessionList, sessionListHasMore }),
    [order, source, overview, openApprovalEntries, artifactSource, profileScope, pluginSessionInbox, tasksByAddress, taskReturnsLoading, taskReturnsFailed, retryTaskReturns, executionRuns,
        workflowAttention, workflowRunOnceDeliveries, automationAttention, automationRuns, approvalWorkflowRuns, attentionStandings,
        sessionsById, listedSessionPresentation, workGroups, membership, sessionListLoading, retrySessionList, sessionListHasMore]);
}

export type InboxWorkMembership = Readonly<{
    refs: readonly (Readonly<{ kind: 'session'; address: SessionAddress }> | Readonly<{ kind: 'workflow_run'; runId: string }>)[];
    isLoading: boolean;
    /** Every source answered in full: work missing from `refs` does not need the person. */
    isComplete: boolean;
    /** The Runs' last read failed: `refs` can miss Runs that need the person. */
    failedRunRead?: Readonly<{ status: 'failed'; failure: WorkflowRunWindow['failure']; retry: () => void }>;
}>;
type InboxWorkProjection = ReturnType<typeof useCreateInboxWorkProjection>;
type ProjectionStore = StoreApi<InboxWorkProjection | null>;
const ProjectionContext = React.createContext<ProjectionStore | null>(null);

/** The same grouping producer serves membership readers and the full Inbox; detail rows are demand-local. */
export function InboxWorkProjectionBoundary(props: Readonly<{
    children: React.ReactNode;
    enabled?: boolean;
    waitForInitialResourceCoverage?: boolean;
    readPendingRequests?: boolean;
}>) {
    const enabled = props.enabled ?? true;
    useActivityFollowCandidatesDemand(enabled);
    const existing = React.useContext(ProjectionContext);
    const [store] = React.useState(() => createStore<InboxWorkProjection | null>(() => null));
    return <ProjectionContext.Provider value={existing ?? store}>
        {enabled && !existing ? <><InboxPluginDeclarationDemand /><InboxArtifactSourceBoundary><WorkflowAttentionSourceBoundary>
            <InboxExecutionRunSourceBoundary><ProjectionPublisher store={store} readPendingRequests={props.readPendingRequests === true}
                waitForInitialResourceCoverage={props.waitForInitialResourceCoverage === true} /></InboxExecutionRunSourceBoundary>
        </WorkflowAttentionSourceBoundary></InboxArtifactSourceBoundary></> : null}
        {props.children}
    </ProjectionContext.Provider>;
}

function ProjectionPublisher({ store, waitForInitialResourceCoverage, readPendingRequests }: Readonly<{
    store: ProjectionStore;
    waitForInitialResourceCoverage: boolean;
    readPendingRequests: boolean;
}>) {
    // Grouping reads header list facts; each mounted approval row reads its own body (ApprovalInboxCard).
    const projection = useCreateInboxWorkProjection(waitForInitialResourceCoverage, readPendingRequests);
    React.useLayoutEffect(() => { store.setState(projection, true); }, [store, projection]);
    React.useLayoutEffect(() => () => { store.setState(null, true); }, [store]);
    return null;
}

const selectMembership = (projection: InboxWorkProjection | null) => projection?.membership ?? null;
const subscribeNothing = () => () => {};
const readNothing = () => null;

export function useInboxWorkProjection() {
    return useInboxWorkProjectionWhen(true);
}

export function useInboxWorkProjectionWhen(enabled: boolean) {
    const store = enabled ? React.use(ProjectionContext) : null;
    if (enabled && !store) throw new Error('useInboxWorkProjection requires InboxWorkProjectionBoundary');
    return React.useSyncExternalStore(store?.subscribe ?? subscribeNothing, store?.getState ?? readNothing, readNothing);
}

/** Key-scoped work membership: unrelated row, friend or notice presentation never wakes this reader. */
export function useInboxWorkMembershipWhen(enabled: boolean): InboxWorkMembership | null {
    const store = enabled ? React.use(ProjectionContext) : null;
    const read = React.useCallback(() => store ? selectMembership(store.getState()) : null, [store]);
    return React.useSyncExternalStore(store?.subscribe ?? subscribeNothing, store ? read : readNothing, readNothing);
}
