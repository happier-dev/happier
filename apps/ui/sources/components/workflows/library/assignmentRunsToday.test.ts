import { describe, expect, it } from 'vitest';
import { InternalTaskListOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { executeInternalTaskAction } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { bindTodoClaimV1, createTodoItemV1, transitionTodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';

import { linkAssignmentTasks, projectAssignmentAdmissions, projectAssignmentWork, readAssignmentPeriodStart } from './assignmentRunsToday';

const scope = { accountId: 'reader', serverId: 'home' };
const entry = { source: { pluginId: 'happier.scm.forge.github', localId: 'github-issues' }, kindId: 'issue',
    collisionScope: 'github:123', entryId: '100' };
const now = new Date(2027, 0, 1, 15);
const today = readAssignmentPeriodStart('today', now);
const week = readAssignmentPeriodStart('week', now);

function summary(id: string, at: number, state: 'succeeded' | 'running' = 'succeeded') {
    return createWorkflowRunSummaryFixture({ id, state, createdAt: new Date(at).toISOString() });
}

function linkedSummary(id: string, at: number, sessionId = id) {
    return { ...summary(id, at), assignmentLink: { entry, session: { serverId: scope.serverId, sessionId } } };
}

function admissions(...summaries: ReturnType<typeof summary>[]) {
    return projectAssignmentAdmissions(summaries.map(summary => ({ summary, metadata: null })));
}

describe('assignment admissions in the reader’s period', () => {
    it('uses admission time for the period and Task acceptance for the board and its done count', () => {
        expect(today).toBe(new Date(2027, 0, 1).getTime());
        expect(week).toBe(new Date(2026, 11, 28).getTime());
        const window = admissions(linkedSummary('review', today + 10_000), linkedSummary('done', today),
            linkedSummary('yesterday', today - 1), summary('last-week', week - 1));
        const task = createTodoItemV1({ id: 'todo-1', title: 'The issue', about: entry }, today);
        const returned = {
            ...task, state: 'ready_for_review' as const,
            lastReturned: { by: { sessionId: 'review' }, version: 1 },
        };
        const accepted = { ...task, id: 'todo-2', state: 'completed' as const, done: true, report: 'Checks recorded by the worker',
            lastReturned: { by: { sessionId: 'done' }, version: 1 } };
        const wrongIssue = { ...accepted, about: { ...entry, entryId: 'another' }, lastReturned: { by: { sessionId: 'review' }, version: 1 } };
        const older = { ...accepted, id: 'todo-3', lastReturned: { by: { sessionId: 'yesterday' }, version: 1 } };
        const inventory = { scope, todos: [wrongIssue, returned, accepted, older] };

        const daily = projectAssignmentWork(linkAssignmentTasks(window, inventory, scope.serverId, today).linked, scope.serverId);
        expect(daily.done).toBe(1);
        expect(daily.entries).toMatchObject([
            { key: 'review', title: 'The issue', group: 'ready_for_review', task: { id: 'todo-1' }, worker: { sessionId: 'review' } },
            { key: 'done', group: 'done', task: { id: 'todo-2' }, report: 'Checks recorded by the worker' },
        ]);
        const weekly = projectAssignmentWork(linkAssignmentTasks(window, inventory, scope.serverId, week).linked, scope.serverId);
        expect(weekly.done).toBe(2);
        expect(weekly.entries.map(({ key, group }) => [key, group]))
            .toEqual([['review', 'ready_for_review'], ['done', 'done'], ['yesterday', 'done']]);
    });

    it('opens the claimed worker Session when its current request needs the reader', () => {
        const session = { serverId: scope.serverId, sessionId: 'worker' };
        const window = admissions(linkedSummary('claimed', today + 1, session.sessionId));
        const task = { ...createTodoItemV1({ id: 'todo-1', title: 'The issue', about: entry }, today),
            state: 'started' as const, attemptBinding: { sessionId: session.sessionId } };
        const { linked, claimedTasks } = linkAssignmentTasks(window, { scope, todos: [task] }, scope.serverId, today);
        expect(claimedTasks).toEqual([{ id: 'claimed', sessionId: session.sessionId }]);
        const model = projectAssignmentWork(linked, scope.serverId, new Map([['claimed', 'needs_you']]));
        expect(model.entries).toMatchObject([{ key: 'claimed', group: 'needs_you', href: buildScopedSessionRouteHref(session) }]);
        expect(model.done).toBe(0);
    });

    it('counts an issue Task completed by its owner while the worker was stopped', async () => {
        const sessionId = 'stood-still';
        const window = admissions(linkedSummary('issued', today + 1, sessionId));
        const task = createTodoItemV1({ id: 'todo-stopped', title: 'Release checklist', about: entry }, today + 2);
        const claimed = bindTodoClaimV1(task, { sessionId }, today + 3);
        const completed = transitionTodoItemV1(claimed, 'completed', today + 4, { kind: 'person', accountId: scope.accountId });
        const inventory = InternalTaskListOutputSchema.parse(await executeInternalTaskAction({
            actionId: 'tasks.internal.list', input: {}, scope,
            port: {
                read: async () => ({ value: null, version: -1 }),
                list: async () => [{ key: `todo.${completed.id}`, version: 1, value: completed }],
                mutate: async () => { throw new Error('Listing Tasks cannot mutate them'); },
            },
            requireCurrent() {},
            createId: () => 'unused',
        }));
        if (inventory.status !== 'ok') throw new Error('Expected the saved Task');
        const { linked } = linkAssignmentTasks(window, inventory, scope.serverId, today);
        expect(projectAssignmentWork(linked, scope.serverId)).toMatchObject({
            done: 1,
            entries: [{ title: 'Release checklist', group: 'done', worker: { sessionId } }],
        });
    });

    it('uses the admitted issue number during loading or refusal and shows the viewer’s title when available', () => {
        const failed = createWorkflowRunSummaryFixture({ id: 'failed', state: 'failed', createdAt: new Date(today).toISOString() });
        const window = admissions(
            { ...summary('working', today + 1, 'running'), assignmentEntry: entry },
            { ...failed, assignmentEntry: { ...entry, entryId: '101' } },
        );
        const { linked } = linkAssignmentTasks(window, null, scope.serverId, today);
        expect(projectAssignmentWork(linked, scope.serverId).entries.map(row => row.title)).toEqual(['GitHub #100', 'GitHub #101']);
        const titles = new Map([['working', 'Fix the build'], ['failed', 'Fix the release']]);
        expect(projectAssignmentWork(linked, scope.serverId, undefined, titles).entries.map(row => row.title)).toEqual(['Fix the build', 'Fix the release']);
    });

    it('keeps an admission whose Task is missing or unreadable', () => {
        const window = admissions(summary('unreadable', today + 1));
        const model = projectAssignmentWork(linkAssignmentTasks(window, null, scope.serverId, today).linked, scope.serverId);
        expect(model.done).toBe(0);
        expect(model.entries).toMatchObject([{ key: 'unreadable', group: 'waiting', task: null, worker: null }]);
    });
});
