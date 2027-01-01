import * as React from 'react';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { createSessionProjectKeyResolverV1, projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { InboxSessionPresentation } from '@/activity/presentation/buildInboxSessionPresentation';
import type { InboxWorkItem } from '@/activity/presentation/buildInboxWorkGroups';
import { resolveApprovalHomeServerId } from '@/components/approvals/approvalHomeServerId';
import { classifyInboxExecutionRunEntry, readInboxExecutionRunOnceDeliveries, type InboxExecutionRun } from '@/components/inbox/inboxItems';
import { resolveExecutionRunStatusPresentation } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import { readInboxSessionRowTime } from '@/components/inbox/workGroups/InboxWorkItemRow';
import { compareNewestFirst, isAnswerable, orderNeedsYou } from '@/components/work/status/waitingWorkOrder';
import { isWorkStatusFailure, isWorkStatusNeedsYou, resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import { workflowRunPresentedFailureAt, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { useInboxPendingRequests } from '@/hooks/inbox/useInboxPendingRequests';
import { useInboxWorkProjectionWhen } from '@/hooks/inbox/useInboxWorkProjection';
import { readApprovalArtifactAutomationOrigin, readWorkflowPublicationApprovalRunId } from '@/sync/domains/artifacts/approvalArtifactAdmission';
import { createProjectSessionListMatcher } from '@/sync/domains/session/listing/projectSessionList';
import { readSessionListRowForServerId, readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { admitProjectWorkspaceCensusForSubject } from '@/sync/domains/workspaces/projectWorkspaceCensusAdmission';
import { createProjectGroupIdentityKeyResolver } from '@/sync/domains/workspaces/projectGroupDisplay';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';

export type ProjectSinceYouWereHereRow = InboxWorkItem | InboxExecutionRun;

const EMPTY_ROWS: readonly ProjectSinceYouWereHereRow[] = Object.freeze([]);
const EMPTY_GROUPS = { needsYou: EMPTY_ROWS, didntWork: EMPTY_ROWS };
const EMPTY_SESSIONS: InboxSessionPresentation = {
    sessionsNeedingAttention: [], readySessions: [], markAllReadTargets: [], pendingRequestHydrationTargets: [],
};

/** Render under InboxWorkProjectionBoundary with the same presentation flag. */
export function useProjectSinceYouWereHere({ workspaceRef, enabled }: Readonly<{ workspaceRef: WorkspaceRefV1; enabled: boolean }>) {
    const projection = useInboxWorkProjectionWhen(enabled);
    const project = React.useMemo(() => projectWorkspaceRefV1(workspaceRef), [workspaceRef]);
    const home = resolveServerProfileScopeIdForIdentifier(project.serverId);
    const focusedViewer = projection?.profileScope;
    const isFocusedHome = !!focusedViewer && areServerProfileIdentifiersEquivalent(focusedViewer.serverId, home);
    const viewer = isFocusedHome ? focusedViewer : projection?.source.audienceScopes?.get(home) ?? null;
    const workspaceRefs = projection?.source.workspaceRefsV1;
    const census = React.useMemo(() => isFocusedHome && workspaceRefs?.some(ref => ref.id === workspaceRef.id)
        ? workspaceRefs : [workspaceRef], [isFocusedHome, workspaceRefs, workspaceRef]);
    const matchSession = React.useMemo(() => createProjectSessionListMatcher({
        project, viewer, workspaceRefs: census, includeNonUserFacing: true,
    }), [project, viewer, census]);
    const rowsByHome = projection?.source.sessionListRowsByServerId;
    const belongsToProject = React.useCallback(({ serverId, sessionId }: SessionAddress) =>
        matchSession(readSessionListRowForServerId(rowsByHome, serverId, sessionId) ?? undefined, serverId) === 'match',
    [matchSession, rowsByHome]);
    const homeRows = readSessionListRowsForServerId(rowsByHome, home);
    const sessionIds = React.useMemo(() => Object.values(homeRows ?? {})
        .filter(row => matchSession(row, home) === 'match')
        .map(row => row.id)
        .sort(), [home, homeRows, matchSession]);
    const sessionPresentation = projection?.sessionPresentation;
    const projectSessions = React.useMemo<InboxSessionPresentation>(() => {
        if (!sessionPresentation) return EMPTY_SESSIONS;
        const sessionsNeedingAttention = sessionPresentation.sessionsNeedingAttention.filter(({ candidate }) =>
            candidate.address && matchSession(candidate.presentationSource?.row
                ?? readSessionListRowForServerId(rowsByHome, candidate.address.serverId, candidate.address.sessionId)
                ?? undefined, candidate.address.serverId) === 'match');
        const addresses = new Set(sessionsNeedingAttention.flatMap(({ candidate }) =>
            candidate.address ? [sessionAddressKey(candidate.address)] : []));
        return { ...EMPTY_SESSIONS, sessionsNeedingAttention, pendingRequestHydrationTargets:
            sessionPresentation.pendingRequestHydrationTargets.filter(address => addresses.has(sessionAddressKey(address))) };
    }, [sessionPresentation, matchSession, rowsByHome]);
    const sessions = useInboxPendingRequests(projectSessions, enabled, projection?.order);

    const groups = React.useMemo(() => {
        if (!projection) return EMPTY_GROUPS;
        const needsYou: { row: ProjectSinceYouWereHereRow; answerable: boolean; at: number }[] = [];
        const failures: { row: ProjectSinceYouWereHereRow; at: number; representedByRunKey?: string }[] = [];
        const failedRunKeys = new Set<string>();
        const sessionEntries = new Map(sessions.sessionsNeedingAttention.map(entry => [entry.candidate.address
            ? sessionAddressKey(entry.candidate.address) : null, entry]));
        const projectGroupKey = createProjectGroupIdentityKeyResolver();
        const projectKey = projectGroupKey(project);
        const resolveRunProject = createSessionProjectKeyResolverV1(census, workspaceRefResolutionContextV1());
        const runBelongsToProject = (summary: WorkflowRunSummaryV1, serverId: string | null | undefined) => {
            if (!serverId || !areServerProfileIdentifiersEquivalent(serverId, project.serverId)) return false;
            const admitted = admitProjectWorkspaceCensusForSubject({
                subject: { kind: 'run', ownerAccountId: summary.ownerAccountId },
                rowServerId: serverId, censusServerId: viewer?.serverId, viewerAccountId: viewer?.accountId,
                workspaceRefs: census, sessionProjectKeyResolver: resolveRunProject,
            });
            if (!admitted.admitted) return false;
            const { where, origin, automationScopeSessionId } = summary;
            const placement = where && admitted.sessionProjectKeyResolver?.({
                machineId: where.machineId, path: where.directory, workspaceId: where.workspaceRefId,
            }, serverId);
            if (placement?.kind === 'resolved') return projectGroupKey(placement.projectKey) === projectKey;
            const sessionId = automationScopeSessionId ?? origin.originSessionId;
            return !!sessionId && belongsToProject({ serverId, sessionId });
        };
        const approvalRuns = new Map([...projection.approvalWorkflowRuns, ...projection.automationRuns]
            .map(({ id, summary }) => [id, summary]));
        const items = projection.workGroups.flatMap(group => group.items);
        for (const item of items) {
            if (item.kind === 'session') {
                const address = item.entry.candidate.address;
                const entry = address && sessionEntries.get(sessionAddressKey(address));
                if (!entry) continue;
                const row = entry === item.entry ? item : { ...item, entry };
                const { candidate } = entry;
                if (isWorkStatusNeedsYou(candidate.workStatus)) {
                    needsYou.push({ row, answerable: isAnswerable(candidate.workStatus), at: readInboxSessionRowTime(entry) });
                }
                if (!item.failureSeenInRun && isWorkStatusFailure(candidate.workStatus) && candidate.personalAttention.reasons.includes('failed')) {
                    failures.push({ row, at: candidate.session.latestTurnStatusObservedAt ?? candidate.session.updatedAt,
                        representedByRunKey: item.failureRepresentedByRunKey });
                }
            } else if (item.kind === 'approval') {
                const { source } = item.approval;
                const serverId = resolveApprovalHomeServerId(source, item.artifact.sourceServerId ?? viewer?.serverId);
                const runId = readWorkflowPublicationApprovalRunId(item.artifact)
                    ?? readApprovalArtifactAutomationOrigin(item.artifact)?.runId;
                const originRun = runId ? approvalRuns.get(runId) : undefined;
                if ((serverId && source.sessionId && belongsToProject({ serverId, sessionId: source.sessionId }))
                    || (originRun && serverId && areServerProfileIdentifiersEquivalent(serverId, focusedViewer?.serverId)
                        && runBelongsToProject(originRun, serverId))) {
                    needsYou.push({ row: item, answerable: true, at: item.artifact.createdAt });
                }
            } else if (item.kind === 'workflow_run' || item.kind === 'automation_run') {
                const { summary } = item.row;
                const serverId = (item.kind === 'workflow_run' ? projection.workflowAttention : projection.automationAttention).serverId;
                if (!summary || !runBelongsToProject(summary, serverId)) continue;
                const status = resolveWorkStatusTone({ kind: 'workflow_run', facts: readWorkflowRunWorkStatusFacts(summary) });
                // A Run whose step failed can stay open for a retry: it has no end yet, but it has its failure.
                const at = Date.parse(workflowRunPresentedFailureAt(summary) ?? summary.finishedAt ?? summary.createdAt);
                if (isWorkStatusNeedsYou(status)) needsYou.push({ row: item, answerable: isAnswerable(status), at });
                if (summary.failureUnseen && status.failedOutcome !== false) {
                    failedRunKeys.add(item.key);
                    failures.push({ row: item, at });
                }
            }
        }
        for (const row of projection.executionRuns.entries) {
            const { serverId, sessionId } = row.address;
            if (!sessionId || !belongsToProject({ serverId, sessionId })) continue;
            const type = classifyInboxExecutionRunEntry(row);
            const { workStatus } = resolveExecutionRunStatusPresentation(row.run);
            if ((type === 'approval' || type === 'decision') && isWorkStatusNeedsYou(workStatus)) {
                needsYou.push({ row, answerable: isAnswerable(workStatus), at: row.run.finishedAtMs ?? row.run.startedAtMs });
            }
            if (isWorkStatusFailure(workStatus) && readInboxExecutionRunOnceDeliveries(row)
                .some(delivery => delivery.event.kind === 'failed_or_stopped')) {
                failures.push({ row, at: row.run.finishedAtMs ?? row.run.startedAtMs });
            }
        }
        const didntWork = failures
            .filter(({ representedByRunKey }) => !representedByRunKey || !failedRunKeys.has(representedByRunKey))
            .sort((a, b) => compareNewestFirst(a.at, b.at))
            .map(({ row }) => row);
        return { needsYou: orderNeedsYou(needsYou), didntWork };
    }, [projection, project, sessions, census, viewer, focusedViewer?.serverId, belongsToProject]);

    const failed = React.useMemo(() => ({
        sessions: projection?.retrySessionList,
        approvals: projection?.artifactSource.phase === 'failed' || projection?.artifactSource.phase === 'partial'
            ? projection.artifactSource.retry : undefined,
        workflowRuns: projection?.workflowAttention.refreshFailed ? projection.workflowAttention.retry : undefined,
        automationRuns: projection?.automationAttention.refreshFailed ? projection.automationAttention.retry : undefined,
        executionRuns: projection?.executionRuns.failed ? projection.executionRuns.retry : undefined,
    }), [projection?.retrySessionList, projection?.artifactSource, projection?.workflowAttention, projection?.automationAttention, projection?.executionRuns]);
    const failedSources = React.useMemo(() => Object.entries(failed).flatMap(([source, retry]) => retry ? [source] : []), [failed]);
    const retry = React.useCallback(() => {
        for (const readAgain of Object.values(failed)) readAgain?.();
    }, [failed]);
    return { ...groups, belongsToProject, sessionIds, loading: enabled && (projection === null || projection.membership.isLoading), failedSources, retry };
}
