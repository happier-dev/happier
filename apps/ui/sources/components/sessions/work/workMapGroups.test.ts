import { describe, expect, it } from 'vitest';

import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';

import { LOOSE_GROUP_KEY, readWorkMapGroups } from './workMapGroups';
import type { WorkPieceSource } from './workPieces';
import { projectWork } from './workProjection';

const NOW = 1_700_000_000_000;

/** Each `[id, whom it reports to]`, at work. */
function work(
    rows: readonly (readonly [id: string, manager: string])[],
    pieceSources?: readonly WorkPieceSource[],
) {
    return projectWork({
        pieceSources, sessionId: 'lead', workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(), agentEntries: [],
        reportSessions: rows.map(([sessionId, managerSessionId]) => ({
            sessionId, managerSessionId, createdAt: NOW, title: sessionId, agentId: 'claude', facts: [], atMs: NOW, stalled: false, archived: false,
            statusFacts: readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
                id: sessionId, active: true, activeAt: NOW, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: NOW,
            }), NOW),
        })),
        describeAgentStatus: ({ status }) => status, describeProgress: () => '',
    });
}
const group = (projection: ReturnType<typeof work>) => readWorkMapGroups(projection)?.map(({ key, agents }) => [key, agents.map(({ item }) => item.title)]);

describe('readWorkMapGroups', () => {
    it('puts everybody under the lead’s own agent they work for, however deep, and the rest together', () => {
        expect(group(work([
            ['screens', 'lead'], ['tests', 'lead'], ['alone', 'lead'],
            ['cart', 'screens'], ['card', 'cart'], ['menu', 'screens'], ['look', 'tests'],
        ]))).toEqual([['session:screens', ['cart', 'card', 'menu']], ['session:tests', ['look']], [LOOSE_GROUP_KEY, ['alone']]]);
    });

    it('uses the job’s piece order for agents in a part and keeps other agents in report order', () => {
        const phase = { key: 'build', title: 'Build' };
        const projection = work([
            ['build', 'lead'], ['second-free', 'build'], ['test', 'build'], ['compile', 'build'],
            ['first-free', 'build'], ['alone', 'lead'], ['ship', 'lead'],
        ], [
            { ref: { kind: 'task', ownerAccountId: 'account', taskId: 'compile' }, title: 'Compile', classification: { running: true }, workerKeys: ['session:compile'], phase },
            { ref: { kind: 'task', ownerAccountId: 'account', taskId: 'test' }, title: 'Test', classification: { state: 'unstarted' }, assignedKey: 'session:test', phase },
        ]);
        const build = readWorkMapGroups(projection)?.find(({ key }) => key === 'session:build');
        expect(build?.agents.map(({ item, part }) => [item.title, part?.key ?? null])).toEqual([
            ['compile', 'build'], ['test', 'build'], ['second-free', null], ['first-free', null],
        ]);
    });

    it('keeps a card for each of a few agents, and draws many that nobody else leads as one group', () => {
        expect(group(work([['screens', 'lead'], ['cart', 'screens']]))).toBeUndefined();
        const many = Array.from({ length: 20 }, (_, index) => [`helper-${index}`, 'lead'] as const);
        expect(group(work(many.slice(0, 9)))).toBeUndefined();
        expect(group(work(many))).toEqual([[LOOSE_GROUP_KEY, many.map(([id]) => id)]]);
    });
});
