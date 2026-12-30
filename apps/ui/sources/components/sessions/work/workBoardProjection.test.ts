import { describe, expect, it } from 'vitest';

import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { createSessionAccessFixture, createSessionListRenderableSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import {
    NO_SESSION_AGENT_ACTIVITY_ATTENTION,
    type AgentActivityEntry,
} from '@/sync/domains/session/agentActivity';
import { projectWork, type WorkProjectionInput } from './workProjection';
import { groupWorkForBoard } from './workBoardEntries';

function agent(id: string, status: AgentActivityEntry['status']): AgentActivityEntry {
    return {
        id, status, title: id, kind: 'subagent', metaDetail: null, startedAtMs: null, endedAtMs: null,
        provenance: 'local', detailState: 'loaded', parentId: null, runId: null, sidechainId: null,
        subagentId: id, attentionKinds: NO_SESSION_AGENT_ACTIVITY_ATTENTION,
    };
}

function workInput(agentEntries: readonly AgentActivityEntry[]): WorkProjectionInput {
    return {
        sessionId: 'lead', reportSessions: [], agentEntries, workflowHeadlineRuns: [], managedRuns: [],
        ownTriggerRunIds: new Set<string>(), describeAgentStatus: (entry) => entry.status,
        describeProgress: ({ completed, total }) => `${completed} of ${total}`,
    };
}

describe('Session Work Board projection', () => {
    it('uses the work owner’s outcome and separates a human question from waiting for another worker', () => {
        const work = projectWork(workInput([
            agent('question', 'waiting'), agent('dependency', 'blocked'), agent('live', 'running'),
            agent('queued', 'queued'), agent('done', 'succeeded'), agent('failed', 'failed'),
            agent('canceled', 'cancelled'), agent('unknown', 'unknown'),
        ]));
        expect(groupWorkForBoard(work).map(({ item, group }) => {
            if (!item) throw new Error('Expected an individual Work item');
            return [item.title, group];
        })).toEqual([
            ['question', 'needs_you'], ['dependency', 'waiting'], ['live', 'working'], ['queued', 'waiting'],
            ['done', 'done'], ['failed', 'failed'], ['canceled', 'stopped'], ['unknown', 'waiting'],
        ]);
    });

    it('retains the unchanged rows when an observed result changes', () => {
        const initial = projectWork(workInput([
            agent('one', 'running'), agent('two', 'running'), agent('three', 'blocked'),
        ]));
        const first = groupWorkForBoard(initial);
        const updated = projectWork(workInput([
            agent('one', 'running'), agent('two', 'succeeded'), agent('three', 'blocked'),
        ]), initial);
        const next = groupWorkForBoard(updated, 'everything', first);
        expect(next[0]).toBe(first[0]);
        expect(next[2]).toBe(first[2]);
        expect(next[1]).toMatchObject({ item: updated.agents[1], group: 'done' });
        expect(next[1]).not.toBe(first[1]);
        expect(groupWorkForBoard(updated, 'everything', next)).toBe(next);
    });

    it('counts a Session that came back as done, also before anybody read it', () => {
        const now = 100;
        const report = (sessionId: string, unread: boolean) => ({
            sessionId, managerSessionId: 'lead', title: sessionId, agentId: null, facts: [], stalled: false, archived: false,
            statusFacts: readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
                id: sessionId, active: true, activeAt: now, latestTurnStatus: 'completed', latestTurnStatusObservedAt: now,
                ...(unread ? { viewer: createSessionViewerFixture({ attention: { needsAttention: true, reasons: ['unread'], primary: 'unread', presentation: 'full' } }) } : {}),
            }), now),
        });
        const work = projectWork({ ...workInput([]), reportSessions: [report('unread', true), report('read', false)] });
        expect(work.sessions.map(({ status }) => status.state)).toContain('unread');
        expect(groupWorkForBoard(work).map(({ group }) => group)).toEqual(['done', 'done']);
    });

    it('keeps an archived Session off the Board and uses the Run owner’s failures and review state', () => {
        const now = 100;
        const statusFacts = readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
            active: true, activeAt: now, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now,
        }), now);
        const runningReport = {
            sessionId: 'live', managerSessionId: 'lead', title: 'Live', agentId: null,
            facts: [], statusFacts, stalled: false, archived: false,
        };
        const input = {
            ...workInput([{ ...agent('background', 'timedOut'), kind: 'execution_run', runId: 'background' }]),
            reportSessions: [runningReport, { ...runningReport, sessionId: 'archived', archived: true }],
            managedRuns: [
                { run: createWorkflowRunSummaryFixture({ id: 'fails-inside', state: 'succeeded', hasFailedSteps: true }),
                    title: 'Partial', word: 'Done' },
                { run: createWorkflowRunSummaryFixture({ id: 'review', state: 'waiting_for_review' }),
                    title: 'Review', word: 'Review' },
            ],
        };
        expect(groupWorkForBoard(projectWork(input)).map(({ key, group }) => [key, group])).toEqual([
            ['session:live', 'working'], ['run:fails-inside', 'failed'], ['run:review', 'ready_for_review'], ['agent:background', 'failed'],
        ]);
    });

    it('places a held Workflow or current Session question in Needs you even beside failure news', () => {
        const now = 100;
        const failedReport = (id: string, waitingForAnswer: boolean) => ({
            sessionId: id, managerSessionId: 'lead', title: id, agentId: null,
            facts: [], stalled: false, archived: false,
            statusFacts: readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
                id, active: true, activeAt: now, latestTurnStatus: 'failed', latestTurnStatusObservedAt: now,
                viewer: createSessionViewerFixture({ attention: { needsAttention: true,
                    primary: 'failed', reasons: waitingForAnswer ? ['failed', 'user_action_required'] : ['failed'], presentation: 'full',
                } }),
                ...(waitingForAnswer ? {
                    hasPendingUserActionRequests: true,
                    pendingRequestObservedAt: now,
                    currentRequestRef: { kind: 'question', requestId: 'current', turnId: 'next-turn' },
                } : {}),
            }), now),
        });
        const work = projectWork({
            ...workInput([]),
            reportSessions: [failedReport('only-failure', false), failedReport('with-question', true)],
            managedRuns: [{
                run: createWorkflowRunSummaryFixture({ id: 'held', state: 'waiting_for_review',
                    heldStep: { invocationId: 'current-invocation', label: 'Review changes' } }),
                title: 'Held', word: 'Review',
            }],
        });
        expect(groupWorkForBoard(work).map(({ key, group }) => [key, group])).toEqual([
            ['session:only-failure', 'failed'], ['session:with-question', 'needs_you'], ['run:held', 'needs_you'],
        ]);
    });

    it('shows a Session’s current turn and owner wait when an earlier attempt failed', () => {
        const now = 100;
        const running = readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
            id: 'retry', active: true, activeAt: now, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now,
        }), now);
        const earlierFailure = { ownerState: 'failed', createdAt: now - 1 } as const;
        const retry = { sessionId: 'retry', managerSessionId: 'lead', title: 'Retry', agentId: null,
            facts: [], statusFacts: { ...running, latestWorkerUpdate: earlierFailure }, stalled: false, archived: false };
        const ownerWait = readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
            id: 'owner-wait', active: true, activeAt: now, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now,
            presence: 'online', hasPendingPermissionRequests: true, pendingRequestObservedAt: now, access: createSessionAccessFixture('edit'),
        }), now);
        const waiting = { ...retry, sessionId: 'owner-wait', title: 'Waiting',
            statusFacts: { ...ownerWait, latestWorkerUpdate: earlierFailure } };
        const work = projectWork({ ...workInput([]), reportSessions: [retry, waiting] });
        expect(groupWorkForBoard(work).map(({ key, group }) => [key, group])).toEqual([
            ['session:retry', 'working'], ['session:owner-wait', 'waiting'],
        ]);
    });
});
