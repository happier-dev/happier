import { expect, it } from 'vitest';

import { leadStepAgents } from './leadStepAgents';

const ids = (agents: readonly { id: string }[]) => agents.map(({ id }) => id).join('');
const ready = (names: string) => [...names].map(id => ({ id }));
const absent = (names: string) => [...names].map(id => ({ id, sectionLabel: 'Not on this machine yet' }));

it.each([
    ['names the first five and keeps the rest one step away', ready('abcdefgh'), [], 'abcde', 'fgh'],
    ['keeps the plan’s and the chosen Agent in the menu, in their places', ready('abcdefgh'), ['g', 'h'], 'abcgh', 'def'],
    ['never hides a single Agent behind a row', ready('abcdef'), [], 'abcdef', ''],
    ['keeps Agents that can’t start here behind the row', [...ready('ab'), ...absent('xy')], [null], 'ab', 'xy'],
    ['shows the plan’s Agent also when it can’t start here', [...ready('ab'), ...absent('xy')], ['y'], 'aby', 'x'],
])('%s', (_name, options, named, leading, more) => {
    const split = leadStepAgents(options, named);
    expect([ids(split.leading), ids(split.more)]).toEqual([leading, more]);
});
