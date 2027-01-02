import { readApprovalArtifactHeaderListFactsV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { matchesOwnApprovalRequestArtifactIdV1 } from '@happier-dev/protocol/approvals/creation';
import type { DiscussionAddressV1 } from '@happier-dev/protocol/discussions';
import { isDiscussionPostActionIdV1 } from '@happier-dev/protocol/discussions/actionIds';
import { deriveDiscussionTaskReturnLocalIdV1 } from '@happier-dev/protocol/discussions/content';
import { hasTodoEarlierWorkV1, readTodoClaimedSessionIdV1, readTodoResponsibleAccountIdV1, selectTodoStatusSessionsV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { useSessionDisplayNameProjections, useStorage } from '@/sync/domains/state/storage';
import { useSessionApprovalArtifactDiscovery } from '@/sync/store/hooks';
import { useAccountTaskInventory, type AccountTaskInventory } from '@/sync/ops/actions/accountTaskInventory';
import { useDiscussionSessionLabelProjection } from './discussionSessionLabel';
import { useDiscussionManagedWorkflowRuns } from './useDiscussionManagedWorkflowRuns';

type Task = AccountTaskInventory['todos'][number];
type WorkTarget = Readonly<{
    discussion: DiscussionAddressV1 | null;
    accountLifetime: ServerAccountScopeLifetime;
    enabled: boolean;
}>;

type LinkedTask = Readonly<{
    entry: TriageEntryRefV1;
    title: string;
    state: Task['state'];
    mine: boolean;
    /** The person who has it, where no agent does. */
    responsibleAccountId: string | undefined;
    createdAt: number;
    /** How many messages its notes quote. */
    fromMessages: number;
    sessionIds: readonly string[];
    claimedSessionId: string | null | undefined;
    hasEarlierWork: boolean;
    savedJobLeadSessionId: string | undefined;
    workerRun: { sessionId: string; runId: string } | null;
    latestReturn: { sessionId: string; requestId: string } | null;
}>;
type TaskRead = { status: 'idle' | 'loading' | 'ready' | 'unavailable'; tasks: readonly LinkedTask[] };
const EMPTY_TASKS: readonly LinkedTask[] = Object.freeze([]);

function linkedSessionIds(task: Task, ownerAccountId: string, scope: AccountTaskInventory['scope']): string[] {
    const ids = new Set<string>();
    for (const [id, link] of Object.entries(task.linkedSessions ?? {})) {
        if (link.session) {
            if (link.session.accountId === scope.accountId
                && areServerProfileIdentifiersEquivalent(link.session.serverId, scope.serverId)) ids.add(link.session.sessionId);
        } else if (ownerAccountId === scope.accountId) {
            ids.add(id);
        }
    }
    const workerId = task.attemptBinding?.sessionId ?? task.runLink?.sessionId;
    if (workerId && ownerAccountId === scope.accountId) ids.add(workerId);
    return [...ids];
}

/** Make a task writes each message as a quote that opens with its author in bold; the person may have taken some out. */
export function countQuotedMessages(notes: string | undefined): number {
    return (notes ?? '').split(/\n{2,}/u).filter(block => /^> \*\*.+\*\*$/u.test(block.split('\n', 1)[0]!)).length;
}

function projectLinkedTasks(inventory: AccountTaskInventory, discussionId: string, serverId: string): readonly LinkedTask[] {
    const { accountId } = inventory.scope;
    return inventory.todos.flatMap(task => {
        if (task.discussion?.discussionId !== discussionId
            || !areServerProfileIdentifiersEquivalent(task.discussion.serverId, serverId)) return [];
        const owner = task.ownerAccountId ?? accountId;
        const claimedSessionId = readTodoClaimedSessionIdV1(task);
        const sessionIds = linkedSessionIds(task, owner, inventory.scope);
        const worker = task.attemptBinding ?? task.runLink;
        const mine = (task.createdBy ?? owner) === accountId;
        const returned = task.lastReturned;
        return [{
            entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(task.id, owner === accountId ? undefined : owner) },
            title: task.title,
            state: task.state,
            mine,
            latestReturn: mine && returned && returned.version > 0 ? {
                sessionId: returned.by.sessionId,
                requestId: deriveDiscussionTaskReturnLocalIdV1({
                    ownerAccountId: owner, taskId: task.id, expectedVersion: returned.version - 1,
                }),
            } : null,
            responsibleAccountId: readTodoResponsibleAccountIdV1(task) ?? undefined,
            createdAt: task.createdAt,
            fromMessages: countQuotedMessages(task.notes),
            sessionIds,
            claimedSessionId: claimedSessionId === undefined || owner === accountId || sessionIds.includes(claimedSessionId) ? claimedSessionId : null,
            hasEarlierWork: hasTodoEarlierWorkV1(task),
            savedJobLeadSessionId: task.group === true ? task.savedLeadSessionId : undefined,
            workerRun: owner === accountId && worker?.runId ? { sessionId: worker.sessionId, runId: worker.runId } : null,
        }];
    });
}

export function useDiscussionLinkedTasks({ discussion, accountLifetime, enabled }: WorkTarget): TaskRead {
    const usable = enabled && discussion !== null && accountLifetime.isCurrent()
        && areServerProfileIdentifiersEquivalent(discussion.serverId, accountLifetime.scope.serverId);
    const discussionId = usable ? discussion.discussionId : null;
    const serverId = usable ? discussion.serverId : null;
    const read = useAccountTaskInventory(usable ? accountLifetime : null);
    return React.useMemo(() => 'inventory' in read && read.inventory && discussionId !== null && serverId !== null
        ? { status: read.status, tasks: projectLinkedTasks(read.inventory, discussionId, serverId) }
        : { status: read.status, tasks: EMPTY_TASKS }, [read, discussionId, serverId]);
}

/** The shared inventory discovers settled headers on reopen and follows approval pushes. */
function useKeptTaskReturns(tasks: readonly LinkedTask[], discussionId: string | null, scope: ServerAccountScope) {
    const sessionIds = React.useMemo(() => [...new Set(tasks.flatMap(({ latestReturn }) =>
        latestReturn ? [latestReturn.sessionId] : []))], [tasks]);
    useSessionApprovalArtifactDiscovery(discussionId === null ? null : scope.serverId, sessionIds);
    const subscription = React.useMemo(() => ({ profileScope: true as const, artifactApprovalArtifactsBySessionId: sessionIds }), [sessionIds]);
    const approvalRows = useStorage(useShallow(state => areServerAccountScopesEqual(state.profileScope, scope)
        ? sessionIds.map(id => state.artifactApprovalArtifactsBySessionId[id]) : []), subscription);
    return React.useMemo(() => {
        const rejectedBySession = new Map(sessionIds.map((sessionId, index) => [sessionId,
            Object.values(approvalRows[index] ?? {}).flatMap(artifact => {
                const { header } = artifact;
                if (artifact.access !== 'owner' || artifact.ownerAccountId !== scope.accountId || !artifact.sourceServerId
                    || !areServerProfileIdentifiersEquivalent(artifact.sourceServerId, scope.serverId)
                    || header?.approvalStatus !== 'rejected' || typeof header.actionId !== 'string'
                    || !isDiscussionPostActionIdV1(header.actionId)) return [];
                const facts = readApprovalArtifactHeaderListFactsV1(header);
                return facts?.discussionDraftReview && facts.discussionId === discussionId ? [{ id: artifact.id, header }] : [];
            }),
        ] as const));
        return tasks.map(({ latestReturn }) => latestReturn !== null
            && rejectedBySession.get(latestReturn.sessionId)?.some(({ id, header }) =>
                matchesOwnApprovalRequestArtifactIdV1(id, header, scope.accountId, latestReturn.requestId)) === true);
    }, [approvalRows, discussionId, scope, sessionIds, tasks]);
}

/** One mounted reader supplies the thread and its Details. */
const EMPTY_SESSION_ADDRESSES: readonly SessionAddress[] = [];

export function useDiscussionWork(input: WorkTarget & Readonly<{
    detailsPresented: boolean;
    demanded?: boolean;
    companionPresented?: boolean;
}>) {
    const { discussion, accountLifetime, enabled, detailsPresented } = input;
    const linked = useDiscussionLinkedTasks(input);
    const resultKept = useKeptTaskReturns(linked.tasks, discussion?.discussionId ?? null, accountLifetime.scope);
    const managedRuns = useDiscussionManagedWorkflowRuns(input);
    const serverId = accountLifetime.scope.serverId;
    const addresses = React.useMemo(() => {
        if (!enabled || !detailsPresented) return EMPTY_SESSION_ADDRESSES;
        const sessionIds = new Set(linked.tasks.flatMap(task => task.savedJobLeadSessionId === undefined
            ? task.sessionIds : [...task.sessionIds, task.savedJobLeadSessionId]));
        return Array.from(sessionIds, sessionId => ({ serverId, sessionId }));
    }, [detailsPresented, enabled, linked.tasks, serverId]);
    useSessionContentDemand(addresses, { tag: 'discussion.work.sessions', hydrate: 'unsettled', contentDemand: 'list-display' });
    const titles = useSessionDisplayNameProjections(addresses, useDiscussionSessionLabelProjection(true));
    const tasks = React.useMemo(() => {
        const admittedSessions = new Map(addresses.flatMap((address, index) => {
            const title = titles[index];
            return title == null ? [] : [[address.sessionId, { address, title }] as const];
        }));
        return linked.tasks.map(({ sessionIds: ids, workerRun, latestReturn: _latestReturn, claimedSessionId, hasEarlierWork, savedJobLeadSessionId, ...task }, index) => {
            const sessions = ids.flatMap(id => {
                const session = admittedSessions.get(id);
                return session ? [{ ...session, runId: workerRun?.sessionId === id ? workerRun.runId : null }] : [];
            });
            const claimed = typeof claimedSessionId === 'string' ? admittedSessions.get(claimedSessionId) ?? null : claimedSessionId;
            const lead = savedJobLeadSessionId === undefined ? undefined : admittedSessions.get(savedJobLeadSessionId) ?? null;
            const statusSessionAddress = selectTodoStatusSessionsV1(claimed, () => sessions, hasEarlierWork, lead)[0]?.address ?? null;
            return { ...task, resultKept: resultKept[index] === true, sessions, statusSessionAddress, ...(claimed ? { claimedSessionId: claimed.address.sessionId } : {}) };
        });
    }, [addresses, linked.tasks, resultKept, titles]);
    return { tasks, status: linked.status, workflowRuns: enabled && discussion ? managedRuns.runs : [], managedRuns };
}
