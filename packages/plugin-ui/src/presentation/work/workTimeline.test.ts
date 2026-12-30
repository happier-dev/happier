import { describe, expect, it } from 'vitest';

import { buildHappierWorkTimeline, focusHappierWorkTimeline, type HappierWorkTimelineEvent, type HappierWorkTimelineInput } from './workTimeline.js';

const branch = (key: string, starterKey: string, startedAtMs: number) => ({ key, title: key, agentId: null, starterKey, startedAtMs, end: { kind: 'ongoing' as const } });
const said = (key: string, atMs: number, senderKey: string, recipientKey: string): HappierWorkTimelineEvent<string> => ({ kind: 'exchange', key, atMs, senderKey, recipientKey, open: key });
const job = (events: readonly HappierWorkTimelineEvent<string>[]): HappierWorkTimelineInput<string> => ({
  lead: { key: 'lead', title: 'Lead', agentId: null, startedAtMs: 0 },
  branches: [branch('page', 'lead', 1), branch('email', 'lead', 2), branch('codes', 'lead', 3), branch('small', 'page', 4)],
  events,
});

describe('focusHappierWorkTimeline', () => {
  it('folds what the others did between themselves where it happened, and keeps what has to do with those that are drawn', () => {
    const focused = focusHappierWorkTimeline(job([
      said('1', 10, 'lead', 'email'), said('2', 11, 'codes', 'email'), said('3', 12, 'email', 'page'), said('4', 13, 'lead', 'codes'),
      { kind: 'person_step', key: '5', atMs: 14, branchKey: 'email', step: 'input' },
    ]), new Set(['lead', 'page', 'small']));
    expect(focused.branches.map(({ key }) => key)).toEqual(['page', 'small']);
    expect(focused.events.filter(({ kind }) => kind !== 'others').map(({ key }) => key)).toEqual(['3', '5']);
    expect(focused.events.flatMap(event => event.kind === 'others' ? [[event.atMs, event.items.map(({ key }) => key)]] : [])).toEqual([
      [2, ['start:email', 'start:codes']], [10, ['event:1', 'event:2']], [13, ['event:4']],
    ]);
  });

  it('gives each of a group its own line when it stands open', () => {
    const together = Array.from({ length: 8 }, (_, at) => branch(`fix-${at}`, 'lead', 5));
    const input = { ...job([]), branches: together };
    expect(buildHappierWorkTimeline(input).lines).toHaveLength(1);
    expect(buildHappierWorkTimeline({ ...input, separate: true }).lines).toHaveLength(8);
  });
});
