import { resolvePieceGroup, type PieceGroup } from '@happier-dev/plugin-ui/presentation';
import { resolveTodoStateV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { sameTriageEntryReference, type TriageEntryRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { createWorkflowRunRoute } from '@happier-dev/protocol/workflows/workflowRunRouteV1';
import { buildTriageEntryPageV1, INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/triage-protocol/v1';

import { BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION } from '@/agents/registry/generatedBundledPluginEntries';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugins-scm-github/connected-account-service';
import { tLoose } from '@/text';

import type { ClaimedTask } from '@/components/work/status/useClaimedTaskGroups';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { readWorkItemGroupInput } from '@/components/sessions/work/workBoardProjection';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import type { WorkflowRunListRow } from '@/sync/store/domains/workflowRuns';
import type { AccountTaskInventory } from '@/sync/ops/actions/accountTaskInventory';

type Worker = Readonly<{ serverId: string; sessionId: string }>;
type Assignment = Readonly<{ entry: TriageEntryRefV1; session: Worker }>;
type Run = NonNullable<WorkflowRunListRow['summary']>;
type Task = AccountTaskInventory['todos'][number];
type Admission = Readonly<{
    run: Run;
    at: number;
    metadata: WorkflowRunListRow['metadata'];
    assignment: Assignment | null;
}>;

export type AssignmentWorkPeriod = 'today' | 'week';
export type AssignmentWorkEntry = Readonly<{
    key: string;
    run: Run;
    task: Task | null;
    worker: Worker | null;
    report: string | null;
    group: PieceGroup;
    title: string;
    at: number;
    href: string;
}>;

export function readAssignmentPeriodStart(period: AssignmentWorkPeriod, now: Date): number {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    if (period === 'week') start.setDate(start.getDate() - (start.getDay() + 6) % 7);
    return start.getTime();
}

export function projectAssignmentAdmissions(rows: readonly Pick<WorkflowRunListRow, 'summary' | 'metadata'>[]): readonly Admission[] {
    const admissions = new Map<string, Admission>();
    for (const { summary: run, metadata } of rows) {
        if (run && !admissions.has(run.id)) {
            admissions.set(run.id, { run, at: Date.parse(run.createdAt), metadata, assignment: run.assignmentLink ?? null });
        }
    }
    return [...admissions.values()].sort((a, b) => b.at - a.at);
}

const sessionKey = ({ serverId, sessionId }: Worker) => JSON.stringify([serverId, sessionId]);

export function linkAssignmentTasks(
    admissions: readonly Admission[],
    inventory: AccountTaskInventory | null,
    serverId: string,
    start: number,
) {
    const tasksBySession = new Map<string, Task[]>();
    for (const task of inventory?.todos ?? []) {
        if (!task.about || task.group) continue;
        const sessions = [
            task.attemptBinding?.sessionId,
            // Manual completion drops the active claim but keeps its Session assignee.
            resolveTodoStateV1(task) === 'completed' && task.hadEarlierWorker && task.assignee?.kind === 'session'
                ? task.assignee.sessionId : undefined,
            task.lastReturned?.by.sessionId,
            ...(task.returnAcceptances?.map(({ attempt }) => attempt.sessionId) ?? []),
        ].flatMap(id => id ? [sessionKey({ serverId, sessionId: id })] : []);
        for (const [id, link] of Object.entries(task.linkedSessions ?? {})) {
            sessions.push(sessionKey({ serverId: link.session?.serverId ?? serverId, sessionId: link.session?.sessionId ?? id }));
        }
        for (const key of new Set(sessions)) {
            const found = tasksBySession.get(key);
            if (found) found.push(task);
            else tasksBySession.set(key, [task]);
        }
    }

    const claimedTasks: ClaimedTask[] = [];
    const linked = admissions.filter(({ at }) => at >= start).map(admission => {
        const { assignment } = admission;
        const task = assignment === null ? null : tasksBySession.get(sessionKey(assignment.session))
            ?.find(task => task.about && sameTriageEntryReference(assignment.entry, task.about)) ?? null;
        const claim = task?.attemptBinding;
        if (task && claim && resolveTodoStateV1(task) === 'started') {
            claimedTasks.push({ id: admission.run.id, sessionId: claim.sessionId,
                ...(task.hold === undefined ? {} : { readiness: { ready: false, reason: 'on_hold' } }) });
        }
        return { ...admission, task };
    });
    return { linked, claimedTasks };
}

function assignmentIssueLabel(run: Run, titles?: ReadonlyMap<string, string>): string | undefined {
    const entry = run.assignmentEntry;
    if (!entry) return undefined;
    const pluginId = entry.source.pluginId;
    const displayName = BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION[pluginId]?.displayName;
    const tracker = displayName ? resolvePluginLocalizedStringV2Text(displayName,
        typeof displayName === 'string' ? undefined : tLoose(displayName.key)) : pluginId;
    const issue = run.assignmentIssueIdentifier ?? (pluginId === GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId ? `#${entry.entryId}` : entry.entryId);
    return titles?.get(run.id) ?? `${tracker} ${issue}`;
}

export function projectAssignmentWork(
    linked: ReturnType<typeof linkAssignmentTasks>['linked'],
    serverId: string,
    claimedGroups?: ReadonlyMap<string, PieceGroup>,
    issueTitles?: ReadonlyMap<string, string>,
): Readonly<{ entries: readonly AssignmentWorkEntry[]; done: number }> {
    let done = 0;
    const entries = linked.map(({ run, at, metadata, assignment, task }): AssignmentWorkEntry => {
        const status = resolveWorkStatusTone({ kind: 'workflow_run', facts: readWorkflowRunWorkStatusFacts(run) });
        const runFacts = readWorkItemGroupInput({ kind: 'workflow_run', status });
        // The handoff can finish long before the issue's Task is accepted.
        const claimGroup = claimedGroups?.get(run.id);
        const group = claimGroup ?? resolvePieceGroup(task ? { state: resolveTodoStateV1(task), held: task.hold !== undefined }
            : run.state === 'succeeded' && runFacts.state === 'completed' ? {} : runFacts) ?? 'waiting';
        if (group === 'done') done += 1;
        const workerSessionId = task?.attemptBinding?.sessionId ?? task?.lastReturned?.by.sessionId;
        const worker = workerSessionId ? { serverId, sessionId: workerSessionId } : assignment?.session ?? null;
        const href = claimGroup === 'needs_you' && worker ? buildScopedSessionRouteHref(worker)
            : task ? buildPluginAppPageRoutePath(buildTriageEntryPageV1({ source: INTERNAL_TASK_SOURCE_V1,
                ...internalTaskLocalRefV1(task.id, task.ownerAccountId) }))
                : createWorkflowRunRoute(run.id, serverId);
        return {
            key: run.id,
            run, task, group, at,
            worker,
            report: task?.report ?? null,
            title: task?.title ?? assignmentIssueLabel(run, issueTitles) ?? formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(metadata), run.state),
            href,
        };
    });
    return { entries, done };
}
