import type { SessionWorkDisplayV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import { describe, expect, it } from 'vitest';

import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { deriveAgentActivityEntries, NO_SESSION_AGENT_ACTIVITY_ATTENTION, toLocalAgentActivityEntry } from '@/sync/domains/session/agentActivity';
import { deriveExecutionRunSubagents } from '@/sync/domains/session/subagents/executionRuns/deriveExecutionRunSubagents';
import { groupWorkForBoard } from './workBoardEntries';
import { projectWork, type WorkProjectionInput } from './workProjection';
import { groupPiecesByFailure, readWorkPieceKey, selectWorkPieces, type WorkPieceRef, type WorkPieceSource } from './workPieces';

const now = 100;
const working = readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
    active: true, activeAt: now, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now,
}), now);
const settled = readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
    active: true, activeAt: now, latestTurnStatus: 'completed', latestTurnStatusObservedAt: now,
}), now);

function workInput(sessionId: string, sources: readonly WorkPieceSource[]): WorkProjectionInput {
    return {
        sessionId,
        reportSessions: ([['earlier', settled], ['active', working], ['reader', settled]] as const).map(([key, statusFacts]) => ({
            sessionId: String(key), managerSessionId: sessionId, title: String(key), agentId: null,
            facts: [], statusFacts, stalled: false, archived: false,
        })),
        agentEntries: [],
        workflowHeadlineRuns: [],
        managedRuns: [],
        ownTriggerRunIds: new Set<string>(),
        describeAgentStatus: (entry) => entry.status,
        describeProgress: ({ completed, total }) => `${completed} of ${total}`,
        pieceSources: sources,
    };
}

describe('failed pieces on the Work board', () => {
    it('groups five equal causes, preserves a different cause and an unknown, and drops a successful retry', () => {
        const runIds = ['first', 'second', 'third', 'fourth', 'fifth', 'different', 'unknown'];
        const sources = runIds.map((runId): WorkPieceSource => ({
            ref: { kind: 'assignment', runId, name: runId }, title: runId,
            classification: { state: 'started' }, workerRunId: runId,
        }));
        const managedRuns = runIds.map((id, index) => ({
            run: createWorkflowRunSummaryFixture({
                id, state: 'failed', workflowCustodyState: 'settled',
                errorCode: index < 5 ? 'workspace_unavailable' : index === 5 ? 'invalid_input' : null,
            }), title: id, word: 'Failed',
        }));
        const input = { ...workInput('lead', sources), managedRuns };
        const before = projectWork(input);
        expect(before.pieces.map(({ group }) => group)).toEqual(runIds.map(() => 'failed'));
        const sharedKey = before.pieces[0]?.cause?.key;
        expect(sharedKey).toBeTruthy();
        expect(before.pieces.slice(0, 5).map(piece => piece.cause?.key)).toEqual(runIds.slice(0, 5).map(() => sharedKey));
        expect(before.pieces[5]?.cause?.key).toBeTruthy();
        expect(before.pieces[5]?.cause?.key).not.toBe(sharedKey);
        expect(before.pieces[6]?.cause).toBeUndefined();

        expect(groupPiecesByFailure(before.pieces).map(({ pieces }) => pieces)).toEqual([before.pieces.slice(0, 5)]);

        const after = projectWork({ ...input, managedRuns: managedRuns.map((source, index) => index === 0
            ? { ...source, run: { ...source.run, state: 'succeeded' } } : source) }, before);
        expect(after.pieces[0]?.cause).toBeUndefined();
        expect(groupPiecesByFailure(after.pieces).map(({ pieces }) => pieces)).toEqual([after.pieces.slice(1, 5)]);
    });

    it('uses the listed Execution Run error code even when its diagnostic message differs', () => {
        const runIds = ['first', 'second', 'unknown'];
        const subagents = deriveExecutionRunSubagents({ messages: [], activeExecutionRuns: runIds.map((runId, index) => ({
            runId, status: 'failed', intent: 'agent', runClass: 'bounded',
            ...(index < 2 ? { error: { code: 'workspace_unavailable', message: runId } } : {}),
        })) });
        const { entries } = deriveAgentActivityEntries({ headline: null, local: subagents.map(subagent => toLocalAgentActivityEntry({ subagent })) });
        const projection = projectWork({
            ...workInput('lead', runIds.map(runId => ({
                ref: { kind: 'assignment', runId, name: runId }, title: runId,
                classification: { state: 'started' }, workerRunId: runId,
            }))),
            agentEntries: entries,
            readExecutionRunFailure: id => subagents.find(subagent => subagent.id === id)?.executionRunFailure,
        });
        expect(projection.pieces[2]?.cause).toBeUndefined();
        expect(groupPiecesByFailure(projection.pieces).map(({ pieces }) => pieces)).toEqual([projection.pieces.slice(0, 2)]);
    });
});

describe('pieces in Session Work', () => {
    it('does not present a saved job’s settled helper as Done during or after an incomplete Task read', () => {
        const input = workInput('lead', []);
        expect(groupWorkForBoard(projectWork(input)).find(row => row.key === 'session:earlier')?.group).toBe('done');
        const pending = projectWork({ ...input, savedTaskPiecesRead: 'loading' });
        expect(groupWorkForBoard(pending).find(row => row.key === 'session:earlier')?.group).toBeUndefined();
        expect(groupWorkForBoard(pending).find(row => row.key === 'session:active')?.group).toBe('working');

        const review = projectWork({ ...input, pieceSources: [{
            ref: { kind: 'task', ownerAccountId: 'owner', taskId: 'review' }, title: 'Review',
            classification: { state: 'ready_for_review' }, workerKeys: ['session:earlier'],
        }] }, pending);
        expect(groupWorkForBoard(review).map(row => row.group)).toContain('ready_for_review');
        const reread = projectWork({ ...input, savedTaskPiecesRead: 'loading' }, review);
        expect(reread.pieces).toBe(review.pieces);
        expect(reread.savedTaskPiecesRead).toBeUndefined();

        const failed = projectWork({ ...input, savedTaskPiecesRead: 'failed' }, review);
        expect(failed.pieces).toBe(review.pieces);
        expect(failed.savedTaskPiecesRead).toBe('failed');
        const coldFailure = projectWork({ ...input, savedTaskPiecesRead: 'failed' }, pending);
        expect(groupWorkForBoard(coldFailure).find(row => row.key === 'session:earlier')).toBeUndefined();
    });

    it('uses exact assignment and occurrence refs, displays a worker on each piece, and counts it once', () => {
        const verification = { kind: 'assignment', sessionId: 'earlier', name: 'verification' } as const;
        const shipping = { kind: 'workflow_item', runId: 'release', path: { blockId: 'ship', scope: [] } } satisfies WorkPieceRef;
        const projection = projectWork(workInput('lead', [
            { ref: verification, title: 'Release', classification: { state: 'canceled' }, workerKeys: ['session:earlier'] },
            { ref: shipping, title: 'Release', classification: { running: true }, workerKeys: ['session:earlier', 'session:active', 'session:active', 'session:outside'] },
        ]));
        expect(projection.pieces.map(({ group, workerKeys }) => [group, workerKeys])).toEqual([
            ['canceled', ['session:earlier']],
            ['working', ['session:active', 'session:earlier']],
        ]);
        const everything = selectWorkPieces(projection, 'everything');
        expect(everything.entries).toEqual([...projection.pieces, projection.sessions[2]]);
        const agents = selectWorkPieces(projection, 'agents');
        expect(agents.entries.map(({ key }) => key)).toEqual(['session:earlier', 'session:active', 'session:reader']);
        expect(agents.agentCount).toBe(3);
        expect(agents.headlineCount).toBe(2);
        expect(projection.piecesByWorkerKey.get('session:earlier')).toEqual(projection.pieces);
        expect(selectWorkPieces(projection, 'work').entries).toBe(projection.pieces);
        expect(projection.summary.ready).toEqual({ done: 0, total: 2 });
    });

    it('follows a retained origin through a Task conversion and a lead change, without folding independent same-title Tasks', () => {
        const assignment = { kind: 'assignment', sessionId: 'earlier', name: 'verification' } as const;
        const saved = { kind: 'task', ownerAccountId: 'one', taskId: 'verify' } as const;
        const independent = { kind: 'task', ownerAccountId: 'two', taskId: 'verify' } as const;
        const original = { ref: assignment, title: 'Check', classification: { running: true }, workerKeys: ['session:earlier', 'session:active'] } as const;
        const before = projectWork(workInput('lead', [original]));
        const reopened = projectWork(workInput('new-lead', [
            original,
            { ref: saved, title: 'Check', classification: { state: 'completed' }, savedFrom: assignment },
            { ref: independent, title: 'Check', classification: { state: 'unstarted', readiness: { ready: true } } },
        ]), before);
        expect(reopened.pieces.map(({ ref }) => ref)).toEqual([saved, independent]);
        expect(reopened.pieces[0]).toMatchObject({ group: 'done', workerKeys: ['session:active', 'session:earlier'] });
        expect(reopened.pieceKeyByOrigin.get(readWorkPieceKey(assignment))).toBe(readWorkPieceKey(saved));
        expect(reopened.pieces[1]?.workerKeys).toEqual([]);
    });

    it('lists a worker’s pieces from done over begun to not begun, whatever order the job keeps', () => {
        const piece = (title: string, state: 'completed' | 'started' | 'unstarted'): WorkPieceSource => ({
            ref: { kind: 'task', ownerAccountId: 'owner', taskId: title }, title, classification: { state }, workerKeys: ['session:active'],
        });
        const projection = projectWork(workInput('lead', [piece('later', 'unstarted'), piece('now', 'started'), piece('first', 'completed')]));
        expect(projection.pieces.map(({ title }) => title)).toEqual(['later', 'now', 'first']);
        expect(projection.piecesByWorkerKey.get('session:active')?.map(({ title }) => title)).toEqual(['first', 'now', 'later']);
    });

    it('changes only the affected card, its worker index, and the group counts among 240 pieces', () => {
        const sources: WorkPieceSource[] = Array.from({ length: 240 }, (_, index) => ({
            ref: { kind: 'task', ownerAccountId: 'owner', taskId: `task-${index}` },
            title: `Task ${index}`, classification: { running: true },
            workerKeys: [index % 2 === 0 ? 'session:active' : 'session:earlier'],
        }));
        const first = projectWork(workInput('lead', sources));
        const changed = sources.map((source, index) => index === 120 ? { ...source, classification: { state: 'completed' } } as const : source);
        const next = projectWork(workInput('lead', changed), first);
        expect(next.pieces.filter((piece, index) => first.pieces[index] !== piece)).toEqual([next.pieces[120]]);
        expect(next.piecesByWorkerKey.get('session:earlier')).toBe(first.piecesByWorkerKey.get('session:earlier'));
        expect(next.piecesByWorkerKey.get('session:active')?.[0]).toBe(next.pieces[120]);
        expect(next.sessions).toBe(first.sessions);
        expect(next.pieceCounts).toEqual({ working: 239, done: 1 });
        expect(selectWorkPieces(next, 'everything').defaultView).toBe('board');
        expect(projectWork(workInput('lead', changed), next)).toBe(next);
    });

    it('does not count old settled helpers as measured progress and keeps an unknown input capability absent', () => {
        const input = workInput('lead', []);
        const workDisplay = {
            v: 1, hasActiveGoal: false,
            primaryItem: { id: 'check', kind: 'todo', status: 'active', title: 'Check the route' },
            taskProgress: { done: 1, total: 3 },
        } satisfies SessionWorkDisplayV1;
        const statusFacts = readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
            active: true, activeAt: now, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now,
            workDisplay,
        }), now);
        const endedStatusFacts = readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
            active: true, activeAt: now, latestTurnStatus: 'completed', latestTurnStatusObservedAt: now,
            workDisplay,
        }), now);
        const agent = {
            id: 'local', kind: 'subagent', status: 'running', title: 'Local', metaDetail: null,
            startedAtMs: null, endedAtMs: null, provenance: 'local', detailState: 'loaded', parentId: null,
            runId: null, sidechainId: null, subagentId: 'one-shot', attentionKinds: NO_SESSION_AGENT_ACTIVITY_ATTENTION,
        } as const;
        const projection = projectWork({
            ...input,
            reportSessions: input.reportSessions.map((report) => ({
                ...report, statusFacts: report.sessionId === 'active' ? statusFacts : endedStatusFacts,
            })),
            agentEntries: [agent, { ...agent, id: 'headline', subagentId: null, provenance: 'headline' }],
            readAgentTakesMessages: (entryId: string) => entryId === 'local' ? false : undefined,
            managedRuns: [{ run: createWorkflowRunSummaryFixture({ id: 'workflow', state: 'running' }), title: 'Workflow', word: 'Running' }],
        });
        expect(projection.summary.ready).toBeUndefined();
        expect.soft(projection.sessions[1]?.steps).toEqual({ done: 1, total: 3, now: 'Check the route' });
        expect(projection.sessions[0]?.steps).toBeUndefined();
        expect.soft(projection.agents[0]?.takesMessages).toBe(false);
        expect(projection.agents[1]?.takesMessages).toBeUndefined();
        expect(selectWorkPieces(projection, 'agents').entries).toEqual([...projection.sessions, ...projection.agents]);
    });
});
