import { buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';
import type { PluginWorkItemV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import { buildTriageEntryRouteSegmentV1, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { projectSessionWorkTaskPieces } from './sessionWorkTaskItems';
import type { SessionWorkDisplayV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import { describe, expect, it } from 'vitest';

import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { deriveAgentActivityEntries, NO_SESSION_AGENT_ACTIVITY_ATTENTION, toLocalAgentActivityEntry } from '@/sync/domains/session/agentActivity';
import { deriveExecutionRunSubagents } from '@/sync/domains/session/subagents/executionRuns/deriveExecutionRunSubagents';
import { groupWorkForBoard } from './workBoardEntries';
import { projectWorkTasksToSave } from './workTasksToSave';
import { projectWork, type WorkProjectionInput } from './workProjection';
import { readWorkMinutesRemaining, readWorkPace } from './workPieces';
import { groupPiecesByCause, readWorkPieceKey, selectWorkPieces, type WorkPieceRef, type WorkPieceSource } from './workPieces';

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

describe('time to go in Session Work', () => {
    it('uses the work rate from two finished Runs, and stops estimating when work stops', () => {
        const run = (id: string, state: 'succeeded' | 'running' | 'paused', start: number, finish?: number) => ({
            run: createWorkflowRunSummaryFixture({
                id, state, createdAt: new Date(start * 60_000).toISOString(),
                finishedAt: finish === undefined ? null : new Date(finish * 60_000).toISOString(),
            }),
            title: id, word: state,
        });
        const read = (sample: ReturnType<typeof run>[], paused = false, nowMs = 41 * 60_000, helperStart?: number) => {
            const input = workInput('lead', sample.map(({ run }): WorkPieceSource => ({
                ref: { kind: 'task', ownerAccountId: 'owner', taskId: run.id },
                title: run.id, workerRunId: run.id,
                classification: { state: run.state === 'succeeded' ? 'completed' : 'started' },
                ...(run.id === 'third' && helperStart !== undefined ? { workerKeys: ['session:earlier'] } : {}),
            })));
            const projection = projectWork({
                ...input,
                reportSessions: input.reportSessions.map(session => session.sessionId === 'earlier'
                    && helperStart !== undefined ? { ...session, createdAt: helperStart * 60_000 } : session),
                managedRuns: sample,
            });
            return readWorkMinutesRemaining(readWorkPace(projection, paused), nowMs);
        };
        const first = run('first', 'succeeded', 1, 21);
        const second = run('second', 'succeeded', 2, 41);
        const active = run('third', 'running', 30);
        expect(read([first, second, active])).toBe(20);
        expect(read([first, second, active], false, 41 * 60_000, -19)).toBe(30);
        expect(read([first, second, active], false, 81 * 60_000)).toBe(20);
        expect(read([first, second, active], false, 81 * 60_000 + 1)).toBeUndefined();
        expect(read([first, active])).toBeUndefined();
        expect(read([first, second])).toBeUndefined();
        expect(read([first, second, active], true)).toBeUndefined();
        expect(read([first, second, run('third', 'paused', 30)])).toBeUndefined();

        // Two finishes and one remaining piece at each pace.
        const estimate = (finish: number) => read([
            run('first', 'succeeded', 1, 8), run('second', 'succeeded', 2, finish), active,
        ], false, finish * 60_000);
        expect(estimate(15)).toBe(7);
        expect(estimate(49)).toBe(25);
        expect(estimate(119)).toBe(60);
        expect(estimate(291)).toBe(150);
    });
});

describe('failed pieces on the Work board', () => {
    it('groups five equal causes, preserves a different cause and an unknown, and drops a successful retry', () => {
        const runIds = ['first', 'second', 'third', 'fourth', 'fifth', 'different', 'unknown'];
        const sources = runIds.map((runId): WorkPieceSource => ({
            ref: { kind: 'task', ownerAccountId: 'owner', taskId: runId }, title: runId,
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

        expect(groupPiecesByCause(before).map(({ pieces }) => pieces)).toEqual([before.pieces.slice(0, 5)]);

        const after = projectWork({ ...input, managedRuns: managedRuns.map((source, index) => index === 0
            ? { ...source, run: { ...source.run, state: 'succeeded' } } : source) }, before);
        expect(after.pieces[0]?.cause).toBeUndefined();
        expect(groupPiecesByCause(after).map(({ pieces }) => pieces)).toEqual([after.pieces.slice(1, 5)]);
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
                ref: { kind: 'task', ownerAccountId: 'owner', taskId: runId }, title: runId,
                classification: { state: 'started' }, workerRunId: runId,
            }))),
            agentEntries: entries,
            readExecutionRunFailure: id => subagents.find(subagent => subagent.id === id)?.executionRunFailure,
        });
        expect(projection.pieces[2]?.cause).toBeUndefined();
        expect(groupPiecesByCause(projection).map(({ pieces }) => pieces)).toEqual([projection.pieces.slice(0, 2)]);
    });
});

describe('pieces in Session Work', () => {
    it('uses the exact Run’s authored steps on the piece it works on', () => {
        const run = createWorkflowRunSummaryFixture({ id: 'release', stepProgress: { completed: 2, total: 6 } });
        const projection = projectWork({
            ...workInput('lead', [
                { ref: { kind: 'task', ownerAccountId: 'owner', taskId: 'release' }, title: 'Release',
                    workerRunId: run.id, classification: { state: 'started' } },
                { ref: { kind: 'workflow_item', runId: run.id, path: { blockId: 'verify', scope: [] } }, title: 'Verify',
                    workerRunId: run.id, classification: { state: 'started' } },
            ]),
            managedRuns: [{ run, title: 'Release', word: 'Running' }],
        });
        expect(projection.pieces[0]).toMatchObject({
            steps: { kind: 'workflow', progress: { completed: 2, total: 6 } },
        });
        expect(projection.pieces[1]).not.toHaveProperty('steps');
    });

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

    it('uses exact Task and occurrence refs, displays a worker on each piece, and counts it once', () => {
        const verification = { kind: 'task', ownerAccountId: 'owner', taskId: 'verification' } satisfies WorkPieceRef;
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
        const occurrence = { kind: 'workflow_item', runId: 'release', path: { blockId: 'verification', scope: [] } } satisfies WorkPieceRef;
        const saved = { kind: 'task', ownerAccountId: 'one', taskId: 'verify' } as const;
        const independent = { kind: 'task', ownerAccountId: 'two', taskId: 'verify' } as const;
        const original = { ref: occurrence, title: 'Check', classification: { running: true }, workerKeys: ['session:earlier', 'session:active'] } as const;
        const before = projectWork(workInput('lead', [original]));
        const reopened = projectWork(workInput('new-lead', [
            original,
            { ref: saved, title: 'Check', classification: { state: 'completed' }, savedFrom: occurrence },
            { ref: independent, title: 'Check', classification: { state: 'unstarted', readiness: { ready: true } } },
        ]), before);
        expect(reopened.pieces.map(({ ref }) => ref)).toEqual([saved, independent]);
        expect(reopened.pieces[0]).toMatchObject({ group: 'done', workerKeys: ['session:active', 'session:earlier'] });
        expect(reopened.pieceKeyByOrigin.get(readWorkPieceKey(occurrence))).toBe(readWorkPieceKey(saved));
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

describe('outside selections in the lead’s Work', () => {
    function read(input: readonly [string, PluginWorkItemV1][], worker = working) {
        const scope = { serverId: 'home', accountId: 'reader' };
        const linkedRefs = input.map(([id]) => ({ kind: 'task' as const, pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
            qualifiedId: { serverId: scope.serverId, id } }));
        const items = new Map(linkedRefs.map((ref, index) => [buildWorkBoardItemKeyV1(ref), input[index]![1]]));
        const work = workInput('lead', projectSessionWorkTaskPieces({
            sessionId: 'lead', scope, links: [], items: { refs: linkedRefs, linkedRefs, items, complete: true, settled: true },
        }) ?? []);
        return projectWork({ ...work, reportSessions: work.reportSessions.map(report => report.sessionId === 'active'
            ? { ...report, statusFacts: worker } : report) });
    }

    function trackerEntry(entryId: string, kindId: 'issue' | 'pull-request', category: PluginWorkItemV1['category'], worker = false): [string, PluginWorkItemV1] {
        return [buildTriageEntryRouteSegmentV1({ entryId, kindId, collisionScope: 'org/repo',
            source: { pluginId: 'happier.github', localId: 'tracker' } }), {
            title: `${kindId} ${entryId}`, category, source: { tracker: 'GitHub' },
            linkedSessions: [{ serverId: 'home', sessionId: 'lead' }, ...(worker ? [{ serverId: 'home', sessionId: 'active' }] : [])],
        }];
    }

    it('counts a closed issue and merged pull request as done from tracker state alone', () => {
        const projection = read([trackerEntry('1', 'issue', 'completed'), trackerEntry('2', 'pull-request', 'completed')]);
        expect(projection.pieces.map(({ group }) => group)).toEqual(['done', 'done']);
        expect(projection.summary.ready).toEqual({ done: 2, total: 2 });
    });

    it('counts all three issues as done when their linked worker finishes one saved piece', () => {
        const issues = ['1', '2', '3'].map(id => trackerEntry(id, 'issue', 'unstarted', true));
        const saved = (state: 'started' | 'completed'): [string, PluginWorkItemV1] => ['saved', {
            title: 'One shared fix', category: state, linkedSessions: [],
            task: { address: { ownerAccountId: 'owner', taskId: 'saved' }, sourceItemId: issues[0]![0], state },
        }];
        const reopened = read([...issues, saved('completed')], settled);
        expect(reopened.pieces.map(({ ref, group }) => [ref.kind, group])).toEqual([
            ['source', 'done'], ['source', 'done'], ['task', 'done'],
        ]);
        expect(reopened.summary.ready).toEqual({ done: 3, total: 3 });
        const started = read([...issues, saved('started')]);
        expect(started.pieces.map(({ group }) => group)).toEqual(['working', 'working', 'working']);
        expect(started.summary.ready).toEqual({ done: 0, total: 3 });
        const unrelated = trackerEntry('4', 'issue', 'unstarted');
        expect(read([...issues, unrelated, saved('completed')], settled).summary.ready).toEqual({ done: 3, total: 4 });
    });

    it('shows a taken Task as stopped after its Session settles and working when it wakes', () => {
        const rows: readonly [string, PluginWorkItemV1][] = [['saved', {
            title: 'Test the till', category: 'started', linkedSessions: [],
            task: { address: { ownerAccountId: 'owner', taskId: 'saved' }, state: 'started',
                claim: { sessionId: 'active' } },
        }]];
        expect(read(rows, settled).pieces[0]?.group).toBe('stopped');
        expect(read(rows, working).pieces[0]?.group).toBe('working');
    });

    it('saves the worker title and preserves the exact issue address when the tracker cannot be opened', () => {
        const [id, issue] = trackerEntry('8', 'issue', null, true);
        const projection = read([[id, { ...issue, title: 'Issue', source: { tracker: 'GitHub', unavailable: true } }]]);
        const part = projectWorkTasksToSave({ sessionId: 'lead', projection, readRunIntent: () => undefined })
            .parts.find(candidate => candidate.workerKey === 'session:active');
        expect(part).toMatchObject({ title: 'active', about: {
            entryId: '8', kindId: 'issue', collisionScope: 'org/repo', source: { pluginId: 'happier.github', localId: 'tracker' },
        } });
    });

    it.each([2, 20])('projects %i linked issues and pull requests before a Task, and reopens from current links', count => {
        const refs = Array.from({ length: count }, (_, index): TriageEntryRefV1 => ({
            source: { pluginId: 'happier.github', localId: 'tracker' }, kindId: index % 2 ? 'pull-request' : 'issue',
            collisionScope: index < 2 ? 'org/private' : 'org/elsewhere', entryId: String(index),
        }));
        const rows = refs.map((entry, index): [string, PluginWorkItemV1] => [
            buildTriageEntryRouteSegmentV1(entry), {
                title: `Tracker title ${index}`, category: null, source: { tracker: 'GitHub' },
                linkedSessions: [{ serverId: 'home', sessionId: 'lead' }],
            },
        ]);
        expect(read(rows).pieces.map(({ ref }) => ref)).toEqual(refs.map(entryRef => ({ kind: 'source', entryRef })));
        const [issue, pull] = rows;
        const linkedToWorker: [string, PluginWorkItemV1] = [pull![0], { ...pull![1],
            linkedSessions: [...pull![1].linkedSessions, { serverId: 'home', sessionId: 'active' }] }];
        const shared: [string, PluginWorkItemV1] = ['saved', { title: 'Shared work', category: 'unstarted',
            task: { address: { ownerAccountId: 'owner', taskId: 'saved' }, sourceItemId: issue![0] }, linkedSessions: [] }];
        const denied: [string, PluginWorkItemV1] = [issue![0], { ...issue![1], title: 'GitHub',
            source: { tracker: 'GitHub', unavailable: true, reason: 'permission' } }];
        const current = [denied, linkedToWorker, ...rows.slice(2), shared];
        const shown = read(current);
        expect(shown.pieces).toHaveLength(count);
        expect(shown.pieces.find(({ ref }) => ref.kind === 'task')).toMatchObject({ title: 'Shared work', sourceUnavailable: { tracker: 'GitHub', reason: 'permission' } });
        expect(shown.pieces.find(({ ref }) => ref.kind === 'source' && ref.entryRef.entryId === '1'))
            .toMatchObject({ workerKeys: ['session:active'], group: 'working' });
        expect(read(current).pieces).toEqual(shown.pieces);
        expect(read([denied, [pull![0], { ...pull![1], linkedSessions: [{ serverId: 'home', sessionId: 'active' }] }],
            ...rows.slice(2), shared]).pieces).toHaveLength(count - 1);
    });
});
