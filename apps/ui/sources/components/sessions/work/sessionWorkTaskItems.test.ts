import { describe, expect, it } from 'vitest';
import { buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';

import { readWorkSpendingJob } from './sessionWorkTaskItems';

const limit = { amount: '12000000', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'ask' } as const;

function read(tasks: Readonly<Record<string, object>>, complete = true) {
    const linkedRefs = Object.keys(tasks).map(id => ({ kind: 'task', pluginId: 'happier.triage', qualifiedId: { serverId: 'home', id } }) as const);
    const items = new Map(linkedRefs.map(ref => [buildWorkBoardItemKeyV1(ref), { title: ref.qualifiedId.id,
        task: { address: { ownerAccountId: 'nora', taskId: ref.qualifiedId.id }, ...tasks[ref.qualifiedId.id] } }]));
    return readWorkSpendingJob({ sessionId: 'lead', scope: { serverId: 'home', accountId: 'nora' },
        items: { refs: linkedRefs, linkedRefs, items, complete, settled: complete } } as unknown as Parameters<typeof readWorkSpendingJob>[0]);
}
const led = { group: true, savedTaskHandover: { leadSessionId: 'lead', expectedVersion: 3 } };

describe('the limit of the saved job a chat leads', () => {
    it('is asked for only when it is known that the chat leads no saved job', () => {
        expect(read({}, false)).toBeUndefined();
        expect(read({ piece: {}, other: { savedTaskHandover: { leadSessionId: 'somebody', expectedVersion: 1 }, workSpendingLimit: limit } })).toBeNull();
        expect(read({ job: led }, false)).toMatchObject({ address: { taskId: 'job' }, limit: null, reached: false, held: false });
    });

    it('offers no limit for work saved as a single Task, which has nothing beneath it to hold back', () => {
        expect(read({ alone: { savedTaskHandover: led.savedTaskHandover } })).toBeUndefined();
    });

    it('holds new work only through its own hold, not one a person set', () => {
        const job = (task: object) => read({ first: led, job: { ...led, workSpendingLimit: limit, ...task } });
        expect(job({ address: { ownerAccountId: 'sam', taskId: 'job' } })).toMatchObject({ mine: false, limit });
        expect(job({})).toMatchObject({ address: { taskId: 'job' }, mine: true, limit, reached: false, held: false });
        expect(job({ workSpendingLimitReachedAt: 4, hold: { at: 4, by: { kind: 'person', accountId: 'nora' } } })).toMatchObject({ reached: true, held: true });
        expect(job({ workSpendingLimitReachedAt: 4 })).toMatchObject({ reached: true, held: false });
        expect(job({ workSpendingLimitReachedAt: 4, hold: { at: 9, by: { kind: 'person', accountId: 'nora' } } })).toMatchObject({ reached: true, held: false });
    });
});
