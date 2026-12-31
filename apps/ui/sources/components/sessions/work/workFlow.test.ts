import { describe, expect, it } from 'vitest';

import { readWorkFlow } from './workFlow';
import type { WorkPiece } from './workPieces';
import { buildWorkBoardItemKeyV1, type BoardItemRefV1 } from '@happier-dev/protocol/boards/workBoardV1';
import type { PluginWorkItemV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import { buildTriageEntryRouteSegmentV1 } from '@happier-dev/triage-protocol/v1';

import { buildTriageJob, readTriageJobFlow } from '../../../../../../packages/plugins/triage/src/ui/detail/job/jobModel';
import { internalTaskRef, projectInternalTaskSessionWorkRefs, type TaskList } from '../../../../../../packages/plugins/triage/src/internalTasks/source';
import { projectSessionWorkTaskPieces } from './sessionWorkTaskItems';
import { projectWorkPieces } from './workPieces';

const piece = (key: string, phase: string, group: WorkPiece['group'] = 'waiting'): WorkPiece =>
    ({ key, title: key, group, phase: { key: phase, title: phase }, assignedKey: null, workerKeys: [], waitsFor: null, ref: { kind: 'task', ownerAccountId: 'nora', taskId: key } }) as unknown as WorkPiece;

describe('Flow of a job', () => {
    it('shows the same phase groups and readable dependencies as Tasks for a saved job', () => {
        const scope = { accountId: 'owner', serverId: 'home' };
        const task = (id: string, fields: Partial<TaskList['todos'][number]> = {}): TaskList['todos'][number] => ({
            id, title: id, done: false, state: 'unstarted', createdAt: 1, updatedAt: 1, ...fields,
        });
        const todos = [
            task('job', { group: true, savedLeadSessionId: 'lead' }), task('first', { group: true, parentId: 'job' }),
            task('second', { group: true, parentId: 'job', blockedBy: ['first'] }),
            task('done', { parentId: 'first', done: true, state: 'completed' }), task('write', { parentId: 'first' }),
            task('publish', { parentId: 'second', blockedBy: ['write', 'hidden'] }), task('loose', { parentId: 'job' }),
        ];
        const list: TaskList = { status: 'ok', scope, todos, undoneOrder: todos.map(row => row.id), completedOrder: ['done'] };
        const root = internalTaskRef('job', 'owner', 'owner');
        const job = buildTriageJob(list, root)!;
        const taskFlow = readTriageJobFlow(job);

        const linkedRefs: BoardItemRefV1[] = projectInternalTaskSessionWorkRefs(list, new Set(['lead']), []).map(ref => ({
            kind: 'task', pluginId: 'happier.triage', qualifiedId: { serverId: scope.serverId, id: buildTriageEntryRouteSegmentV1(ref) },
        }));
        const itemById = new Map(todos.map((row): [string, PluginWorkItemV1] => [
            buildTriageEntryRouteSegmentV1(internalTaskRef(row.id, 'owner', 'owner')), {
                title: row.title, category: null, linkedSessions: [],
                task: {
                    address: { ownerAccountId: 'owner', taskId: row.id }, state: row.state, group: row.group,
                    ...(row.parentId === undefined ? {} : { parent: {
                        itemId: buildTriageEntryRouteSegmentV1(internalTaskRef(row.parentId, 'owner', 'owner')), title: row.parentId,
                    } }),
                    blockedBy: row.blockedBy?.flatMap(blocker => typeof blocker === 'string'
                        ? [{ ownerAccountId: 'owner', taskId: blocker }] : []),
                },
            },
        ]));
        const items = new Map(linkedRefs.map(ref => [buildWorkBoardItemKeyV1(ref), itemById.get(ref.qualifiedId.id)!]));
        const workSources = projectSessionWorkTaskPieces({ scope, sessionId: 'lead', links: [],
            items: { refs: linkedRefs, linkedRefs, items, complete: true, settled: true } });
        const flow = readWorkFlow(projectWorkPieces(workSources, []));

        const taskTitles = new Map(job.pieces.map(item => [item.key, item.title]));
        for (const phase of job.phases) if (phase.task) taskTitles.set(phase.key, phase.task.title);
        const workGroups = flow.rows.map(row => row.map(part => [part.title, part.pieces.map(item => item.title), part.finished]));
        const taskGroups = taskFlow.rows.map(row => row.map(part => [
            part.id === null ? null : taskTitles.get(part.id), part.members.map(key => taskTitles.get(key)), part.finished,
        ]));
        expect(workGroups).toEqual(taskGroups);
        expect(workGroups).toEqual([
            [['first', ['done', 'write'], 1], [null, ['loose'], 0]], [['second', ['publish'], 0]],
        ]);
        const workTitles = new Map(flow.rows.flat().flatMap(part => part.title === null ? [] : [[part.key, part.title] as const]));
        for (const piece of flow.pieceByKey.values()) workTitles.set(piece.key, piece.title);
        const lines = (edges: typeof flow.edges, titles: ReadonlyMap<string, string>) =>
            edges.map(({ from, to }) => [titles.get(from), titles.get(to)]).sort();
        expect(lines(flow.edges, workTitles)).toEqual(lines(taskFlow.edges, taskTitles));
        expect(lines(flow.edges, workTitles)).toEqual([['first', 'second'], ['write', 'publish']]);
    });

    it('names the open piece with the most behind it, and puts a part under the parts it waits for', () => {
        const flow = readWorkFlow({
            pieces: [piece('form', 'shared', 'working'), piece('colours', 'shared', 'done'), piece('basket', 'shop'), piece('pay', 'shop'), piece('texts', 'admin'), piece('last look', 'end')],
            pieceDependencyEdges: [
                { from: 'form', to: 'basket' }, { from: 'basket', to: 'pay' }, { from: 'colours', to: 'texts' }, { from: 'colours', to: 'form' },
                { from: 'pay', to: 'last look' }, { from: 'form', to: 'last look' },
            ],
        });
        // The colours are done, so nothing waits for them any more; three wait for the form and one can start right after it.
        expect(flow.blocker).toMatchObject({ piece: { key: 'form' }, count: 3, first: 1 });
        expect(flow.rows.map(row => row.map(({ key }) => key))).toEqual([['shared'], ['shop', 'admin'], ['end']]);
        // The end waits for the shared part too, but the shop already says so.
        expect(flow.rows[2]![0]!.after).toEqual(['shop']);
    });

    it('keeps the order of the job where two parts wait for each other, and holds nothing up once all is done', () => {
        const edges = [{ from: 'a1', to: 'b1' }, { from: 'b2', to: 'a2' }];
        const read = (group: WorkPiece['group']) => readWorkFlow({ pieces: [piece('a1', 'a', group), piece('a2', 'a', group), piece('b1', 'b', group), piece('b2', 'b', group)], pieceDependencyEdges: edges });
        expect(read('waiting').rows.map(row => row.map(({ key }) => key))).toEqual([['a'], ['b']]);
        expect(read('done').blocker).toBeNull();
    });
});
