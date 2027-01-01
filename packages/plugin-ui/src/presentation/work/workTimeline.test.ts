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

  it('folds helpers put under a lead with whoever it began, and claims no beginner for them', () => {
    const put = (key: string, underKey: string, startedAtMs: number) => ({ ...branch(key, 'lead', startedAtMs), starterKey: null, underKey });
    const many = (count: number, name: string, make: (key: string, at: number) => ReturnType<typeof branch> | ReturnType<typeof put>) =>
      Array.from({ length: count }, (_, at) => make(`${name}-${at}`, at));
    const folded = (branches: HappierWorkTimelineInput<string>['branches']) => buildHappierWorkTimeline({ ...job([]), branches,
      fold: { columns: 13, apart: new Set(['screen-3']) } }).lines.map(({ key, members, startFromKey }) => [key, members.length, startFromKey]);
    const leads = [put('screens', 'lead', 1), put('looks', 'lead', 2), put('texts', 'lead', 3)];
    expect(folded([...leads, ...many(33, 'screen', (key, at) => put(key, 'screens', 10 + at)), ...many(14, 'look', (key, at) => put(key, 'looks', 50 + at)),
      ...many(53, 'text', (key, at) => put(key, 'texts', 70 + at))])).toEqual([
      ['screens', 1, null], ['looks', 1, null], ['texts', 1, null], ['screen-0', 32, null], ['screen-3', 1, null], ['look-0', 14, null], ['text-0', 53, null],
    ]);
    // Some it began itself, some were put under it: one line, begun by nobody in particular.
    expect(folded([...many(20, 'own', (key, at) => branch(key, 'lead', 10 + at)), ...many(20, 'put', (key, at) => put(key, 'lead', 40 + at))]))
      .toEqual([['own-0', 40, null]]);
    expect(folded(many(20, 'own', (key, at) => branch(key, 'lead', 10 + at)))).toEqual([['own-0', 20, 'lead']]);
  });
});
