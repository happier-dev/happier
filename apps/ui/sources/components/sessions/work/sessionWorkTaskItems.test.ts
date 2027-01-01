import { describe, expect, it } from 'vitest';
import { buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';

import { buildTriageEntryRouteSegmentV1, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import type { BoardItemRefV1 } from '@happier-dev/protocol/boards/workBoardV1';
import type { PluginWorkItemV1 } from '@happier-dev/protocol/plugins/contributions/workItems';

import { projectSessionOutsideEntry, readWorkSpendingJob } from './sessionWorkTaskItems';

describe('the outside issue already attached to this Session', () => {
    const issue = { source: { pluginId: 'example.issues', localId: 'shop' }, kindId: 'issue',
        collisionScope: 'shared', entryId: 'SHOP-12' } satisfies TriageEntryRefV1;
    const sourceItemId = buildTriageEntryRouteSegmentV1(issue);
    const ref = (id: string): BoardItemRefV1 => ({ kind: 'task', pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, qualifiedId: { serverId: 'home', id } });
    const direct = (sessionId: string): PluginWorkItemV1 => ({
        title: 'The issue', category: null, linkedSessions: [{ serverId: 'home', sessionId }], source: { tracker: 'shop' },
    });
    const task: PluginWorkItemV1 = { ...direct('worker'), source: undefined,
        task: { address: { ownerAccountId: 'nora', taskId: 'saved' }, sourceItemId } };
    const read = (entries: readonly (readonly [BoardItemRefV1, PluginWorkItemV1])[]) => projectSessionOutsideEntry({
        refs: [], linkedRefs: entries.map(([ref]) => ref), complete: true, settled: true,
        items: new Map(entries.map(([ref, item]) => [buildWorkBoardItemKeyV1(ref), item])),
    }, 'worker', 'home');

    it('recognizes the same outside address directly or through the linked Task', () => {
        expect(read([[ref(sourceItemId), direct('worker')]])).toEqual(issue);
        expect(read([[ref('saved'), task]])).toEqual(issue);
        expect(read([[ref(sourceItemId), direct('worker')], [ref('saved'), task]])).toEqual(issue);
    });

    it('ignores another Session and leaves an ambiguous set unselected', () => {
        expect(read([[ref(sourceItemId), direct('other')]])).toBeUndefined();
        const other = buildTriageEntryRouteSegmentV1({ ...issue, entryId: 'SHOP-13' });
        expect(read([[ref(sourceItemId), direct('worker')], [ref(other), direct('worker')]])).toBeUndefined();
    });
});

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
