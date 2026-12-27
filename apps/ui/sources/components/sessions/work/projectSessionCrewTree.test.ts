import { describe, expect, it } from 'vitest';

import type { SessionCrewRowV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { projectSessionCrewTree } from './projectSessionCrewTree';
import type { WorkItem, WorkStateGroups } from './workProjection';

function row(rowId: string, as: SessionCrewRowV1['as'], parentRowId?: string): SessionCrewRowV1 {
    return { rowId, as, parentRowId, job: 'Read the release diff', label: rowId };
}

function item(key: string, kind: 'session' | 'background_run', parentKey: string | null = null): WorkItem {
    return {
        key, kind, parentKey, title: 'Review', agentId: null, level: 0, facts: [], progress: null,
        status: { state: 'working', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' },
        open: kind === 'session'
            ? { kind: 'session', sessionId: key }
            : { kind: 'agent_activity', entryId: key, subagentId: null, runId: key },
    };
}

describe('projectSessionCrewTree', () => {
    it('keeps actionable attention in Needs you, places its status in the tree and keeps unmatched Runs visible', () => {
        const needsAnswer = item('review-run', 'background_run');
        const builder = item('builder-session', 'session');
        const ordinaryRun = item('ordinary-run', 'background_run');
        const nested = item('nested-session', 'session', builder.key);
        const unrelated = item('unrelated-session', 'session', 'unrelated-parent');
        const groups: WorkStateGroups = {
            needsYou: [needsAnswer], working: [builder, nested, ordinaryRun, unrelated], recent: [], archived: [],
        };
        const tree = projectSessionCrewTree({
            rows: [row('reviewer', 'subagent'), row('builder', 'session'), row('nested-review', 'session', 'builder'),
                row('planner', 'session')],
            rowIdByItemKey: new Map([
                [needsAnswer.key, 'reviewer'], [builder.key, 'builder'], [nested.key, 'nested-review'],
                [unrelated.key, 'nested-review'],
            ]),
            groups,
        });
        expect(tree.groups.needsYou).toBe(groups.needsYou);
        expect(tree.groups.working).toEqual([ordinaryRun, unrelated]);
        expect(tree.roots[0]?.starts).toEqual([{ item: needsAnswer, statusOnly: true }]);
        expect(tree.roots[1]?.children[0]?.starts).toEqual([{ item: nested, statusOnly: false }]);
        expect(tree.roots[2]?.starts).toEqual([]);
    });

    it('keeps a native helper under its Crew Run and out of the flat roster', () => {
        const run = item('review-run', 'background_run');
        const helper: WorkItem = { ...item('helper', 'background_run', run.key), kind: 'agent' };
        const tree = projectSessionCrewTree({
            rows: [row('reviewer', 'subagent')],
            rowIdByItemKey: new Map([[run.key, 'reviewer']]),
            groups: { needsYou: [run, helper], working: [], recent: [], archived: [] },
        });
        expect(tree.roots[0]?.starts[0]).toMatchObject({ item: run, statusOnly: true, runHelpers: [helper] });
        expect(tree.groups.needsYou).toEqual([run]);
    });

    it('retains each start when the same admitted row is started more than once', () => {
        const first = item('first', 'background_run');
        const second = item('second', 'background_run');
        const tree = projectSessionCrewTree({
            rows: [row('reviewer', 'subagent')],
            rowIdByItemKey: new Map([[first.key, 'reviewer'], [second.key, 'reviewer']]),
            groups: { needsYou: [], working: [second], recent: [first], archived: [] },
        });
        expect(tree.roots[0]?.starts.map(start => start.item.key)).toEqual(['second', 'first']);
        expect(tree.groups.working).toEqual([]);
        expect(tree.groups.recent).toEqual([]);
    });

    it('shows a member as started when it runs inside the lead, as on a shared computer', () => {
        const run = item('reader-run', 'background_run');
        const tree = projectSessionCrewTree({
            rows: [row('reader', 'session')],
            rowIdByItemKey: new Map([[run.key, 'reader']]),
            groups: { needsYou: [], working: [run], recent: [], archived: [] },
        });
        expect(tree.roots[0]?.starts).toEqual([{ item: run, statusOnly: false }]);
        expect(tree.groups.working).toEqual([]);
    });
});
