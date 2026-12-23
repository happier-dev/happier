import { expect, it } from 'vitest';

import { crewHomeFolderNotice } from './crewHomeFolderNotice';

const member = (rowId: string) => ({ rowId, as: 'session' as const, label: rowId, job: '' });
const crew = { name: 'Release crew', members: [member('planner'), member('builder'), member('writer')] };
const home = { crew, path: '/home/ana', homeDir: '/home/ana', picked: false };

it('says that a whole Crew would work in a home folder nobody picked', () => {
    expect(crewHomeFolderNotice(home)).toBe('Release crew: 4 agents will work in your whole home folder.');
    expect(crewHomeFolderNotice({ ...home, path: '/home/ana/' })).not.toBeNull();
});

it.each([
    ['a chosen folder', { picked: true }],
    ['a folder inside home', { path: '/home/ana/shop' }],
    ['one Session without a Crew', { crew: null }],
    ['a Machine whose home is not known', { homeDir: null }],
    ['no folder', { path: '' }],
])('says nothing for %s', (_case, change) => {
    expect(crewHomeFolderNotice({ ...home, ...change })).toBeNull();
});
