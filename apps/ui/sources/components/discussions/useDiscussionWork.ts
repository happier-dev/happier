import { InternalTaskListOutputSchema, type InternalTaskListOutput } from '@happier-dev/protocol/actions/internalTaskActions';
import { INTERNAL_TASK_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { readApprovalArtifactHeaderListFactsV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { matchesOwnApprovalRequestArtifactIdV1 } from '@happier-dev/protocol/approvals/creation';
import type { DiscussionAddressV1 } from '@happier-dev/protocol/discussions';
import { isDiscussionPostActionIdV1 } from '@happier-dev/protocol/discussions/actionIds';
import { deriveDiscussionTaskReturnLocalIdV1 } from '@happier-dev/protocol/discussions/content';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { registerActivePluginAccountDataChangeWatch } from '@/sync/api/plugins/data/pluginCollectionChangeWatch';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { useSessionDisplayNameProjections, useStorage } from '@/sync/domains/state/storage';
import { useSessionApprovalArtifactDiscovery } from '@/sync/store/hooks';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { useDiscussionSessionLabelProjection } from './discussionSessionLabel';
import { useDiscussionManagedWorkflowRuns } from './useDiscussionManagedWorkflowRuns';

type TaskInventory = Extract<InternalTaskListOutput, { status: 'ok' }>;
type Task = TaskInventory['todos'][number];
type WorkTarget = Readonly<{
    discussion: DiscussionAddressV1 | null;
    accountLifetime: ServerAccountScopeLifetime;
    enabled: boolean;
}>;

type LinkedTask = Readonly<{
    entry: TriageEntryRefV1;
    title: string;
    state: Task['state'];
    readiness: Task['readiness'];
    mine: boolean;
    createdAt: number;
    /** How many messages its notes quote. */
    fromMessages: number;
    sessionIds: readonly string[];
    workerRun: { sessionId: string; runId: string } | null;
    latestReturn: { sessionId: string; requestId: string } | null;
}>;
type TaskRead = { status: 'idle' | 'loading' | 'ready' | 'unavailable'; tasks: readonly LinkedTask[] };
const EMPTY_TASKS: readonly LinkedTask[] = Object.freeze([]);
const IDLE: TaskRead = { status: 'idle', tasks: EMPTY_TASKS };
const LOADING: TaskRead = { status: 'loading', tasks: EMPTY_TASKS };
const UNAVAILABLE: TaskRead = { status: 'unavailable', tasks: EMPTY_TASKS };

function linkedSessionIds(task: Task, ownerAccountId: string, scope: TaskInventory['scope']): string[] {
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

function projectLinkedTasks(inventory: TaskInventory, discussionId: string, serverId: string): readonly LinkedTask[] {
    const { accountId } = inventory.scope;
    return inventory.todos.flatMap(task => {
        if (task.discussion?.discussionId !== discussionId
            || !areServerProfileIdentifiersEquivalent(task.discussion.serverId, serverId)) return [];
        const owner = task.ownerAccountId ?? accountId;
        const worker = task.attemptBinding ?? task.runLink;
        const mine = (task.createdBy ?? owner) === accountId;
        const returned = task.lastReturned;
        return [{
            entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(task.id, owner === accountId ? undefined : owner) },
            title: task.title,
            state: task.state,
            readiness: task.readiness,
            mine,
            latestReturn: mine && returned && returned.version > 0 ? {
                sessionId: returned.by.sessionId,
                requestId: deriveDiscussionTaskReturnLocalIdV1({
                    ownerAccountId: owner, taskId: task.id, expectedVersion: returned.version - 1,
                }),
            } : null,
            createdAt: task.createdAt,
            fromMessages: countQuotedMessages(task.notes),
            sessionIds: linkedSessionIds(task, owner, inventory.scope),
            workerRun: owner === accountId && worker?.runId ? { sessionId: worker.sessionId, runId: worker.runId } : null,
        }];
    });
}

/** Read the captured Account's admitted Task inventory once, then follow its content-free pushes. */
export function useDiscussionLinkedTasks({ discussion, accountLifetime, enabled }: WorkTarget): TaskRead {
    const usable = enabled && discussion !== null && accountLifetime.isCurrent()
        && areServerProfileIdentifiersEquivalent(discussion.serverId, accountLifetime.scope.serverId);
    const discussionId = usable ? discussion.discussionId : null;
    const serverId = usable ? discussion.serverId : null;
    const [snapshot, setSnapshot] = React.useState<{
        lifetime: ServerAccountScopeLifetime;
        discussionId: string;
        read: TaskRead;
    } | null>(null);
    React.useEffect(() => {
        if (discussionId === null || serverId === null || !accountLifetime.isCurrent()) return;
        const controller = new AbortController();
        const { signal } = controller;
        const lifetime = accountLifetime;
        const execute = scopedHomeActionExecutor(lifetime.scope);
        let reading = false;
        let pending = false;
        const current = () => !signal.aborted && lifetime.isCurrent();
        const commit = (read: TaskRead) => {
            if (current()) setSnapshot({ lifetime, discussionId, read });
        };
        const refresh = async () => {
            pending = true;
            if (reading || !current()) return;
            reading = true;
            try {
                while (pending && current()) {
                    pending = false;
                    try {
                        const answer = await execute(INTERNAL_TASK_LIST_ACTION_ID_V1, {}, { surface: 'ui', authority: 'present_user', signal });
                        if (pending) continue;
                        const result = answer.ok ? InternalTaskListOutputSchema.safeParse(answer.result) : null;
                        commit(result?.success && result.data.status === 'ok'
                            ? { status: 'ready', tasks: projectLinkedTasks(result.data, discussionId, serverId) } : UNAVAILABLE);
                    } catch {
                        if (!pending) commit(UNAVAILABLE);
                    }
                }
            } finally {
                reading = false;
            }
        };
        const watch = registerActivePluginAccountDataChangeWatch({ pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
            selection: { kind: 'internalTasks' }, lifetime, onInvalidated: () => { void refresh(); } });
        const retirement = lifetime.onRetire(() => {
            controller.abort();
            setSnapshot(null);
        });
        commit(LOADING);
        void refresh();
        return () => {
            controller.abort();
            retirement.dispose();
            watch.dispose();
        };
    }, [accountLifetime, discussionId, serverId]);
    if (discussionId === null) return IDLE;
    return snapshot?.lifetime === accountLifetime && snapshot.discussionId === discussionId ? snapshot.read : LOADING;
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
export function useDiscussionWork(input: WorkTarget & Readonly<{ demanded?: boolean; companionPresented?: boolean }>) {
    const { discussion, accountLifetime, enabled } = input;
    const linked = useDiscussionLinkedTasks(input);
    const resultKept = useKeptTaskReturns(linked.tasks, discussion?.discussionId ?? null, accountLifetime.scope);
    const managedRuns = useDiscussionManagedWorkflowRuns(input);
    const serverId = accountLifetime.scope.serverId;
    const sessionIds = React.useMemo(() => [...new Set(linked.tasks.flatMap(task => task.sessionIds))], [linked.tasks]);
    const addresses = React.useMemo(() => sessionIds.map(sessionId => ({ serverId, sessionId })), [serverId, sessionIds]);
    useSessionContentDemand(addresses, { tag: 'discussion.work.sessions', hydrate: 'unsettled', contentDemand: 'list-display' });
    const titles = useSessionDisplayNameProjections(addresses, useDiscussionSessionLabelProjection(true));
    const tasks = React.useMemo(() => {
        const admittedSessions = new Map(addresses.flatMap((address, index) => {
            const title = titles[index];
            return title == null ? [] : [[address.sessionId, { address, title }] as const];
        }));
        return linked.tasks.map(({ sessionIds: ids, workerRun, latestReturn: _latestReturn, ...task }, index) => ({
            ...task,
            resultKept: resultKept[index] === true,
            sessions: ids.flatMap(id => {
                const session = admittedSessions.get(id);
                return session ? [{ ...session, runId: workerRun?.sessionId === id ? workerRun.runId : null }] : [];
            }),
        }));
    }, [addresses, linked.tasks, resultKept, titles]);
    return { tasks, status: linked.status, workflowRuns: enabled && discussion ? managedRuns.runs : [], managedRuns };
}
