import { describe, expect, it } from 'vitest';

import { readWorkFlow } from './workFlow';
import type { WorkPiece } from './workPieces';

const piece = (key: string, phase: string, group: WorkPiece['group'] = 'waiting'): WorkPiece =>
    ({ key, title: key, group, phase: { key: phase, title: phase }, assignedKey: null, workerKeys: [], waitsFor: null, ref: { kind: 'task', ownerAccountId: 'nora', taskId: key } }) as unknown as WorkPiece;

describe('Flow of a job', () => {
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
