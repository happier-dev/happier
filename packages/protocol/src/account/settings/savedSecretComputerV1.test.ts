import { expect, it } from 'vitest';
import type { TeamMembersListInputV1, TeamMembersPageV1 } from '../../teams/membership.js';
import { createSavedSecretComputerV1, maySendSavedSecretToComputerV1 } from './savedSecretComputerV1.js';

const team = (teamId: string) => ({ kind: 'team' as const, teamId, name: teamId });
const secret = (accessSources: Parameters<typeof maySendSavedSecretToComputerV1>[0]['accessSources'], relationship: 'owner' | 'recipient' = 'recipient') =>
  ({ relationship, ownerAccountId: 'olivia', accessSources });
const member = (teamId: string, accountId: string, role = 'member', status = 'active') => ({ v: 1, id: `${teamId}-${accountId}`, teamId, accountId, role, status,
  account: { name: null, firstName: null, lastName: null, username: accountId, avatarUrl: null }, historyAccess: 'all_existing', management: { kind: 'native' },
  capabilities: { setRole: false, assignableRoles: [], suspend: false, reactivate: false, remove: false, setManagement: false }, joinedAt: 1 }) as TeamMembersPageV1['items'][number];

/** Theo works on Tara's computer; Olivia shared the secret. */
function tarasComputer(members: readonly TeamMembersPageV1['items'][number][] | 'unreadable') {
  const asked: TeamMembersListInputV1[] = [];
  return { asked, computer: createSavedSecretComputerV1({ accountId: 'theo', custodianAccountId: 'tara', listTeamMembers: async input => {
    asked.push(input);
    if (members === 'unreadable') throw new Error('offline');
    return { items: members.filter(({ teamId }) => teamId === input.teamId), nextCursor: null };
  } }) };
}

it('sends a secret of a Team to the computer of a member of that Team, and asks once for one start', async () => {
  const { asked, computer } = tarasComputer([member('shop', 'tara')]);
  expect(await Promise.all([secret([team('shop')]), secret([{ kind: 'account' }, team('shop')])]
    .map(one => maySendSavedSecretToComputerV1(one, computer)))).toEqual([true, true]);
  expect(asked).toEqual([{ v: 1, teamId: 'shop', filter: 'all', query: 'tara' }]);
});

it.each([
  ['is in another Team than the one the secret came through', [member('garden', 'tara')], [team('shop')], ['shop']],
  ['is only a guest of that Team', [member('shop', 'tara', 'guest')], [team('shop')], ['shop']],
  ['is suspended there', [member('shop', 'tara', 'member', 'suspended')], [team('shop')], ['shop']],
  ['can\u2019t be looked up', 'unreadable', [team('shop')], ['shop']],
  ['is in the Team, but the secret came through a group', [member('shop', 'tara')],
    [{ kind: 'group', teamId: 'shop', teamName: 'shop', groupId: 'ops', name: { kind: 'unavailable' } }], []],
  ['is in a Team, but the secret was shared with Theo alone', [member('shop', 'tara')], [{ kind: 'account' }], []],
] as const)('keeps it at home when the computer\u2019s owner %s', async (_case, members, sources, askedTeams) => {
  const { asked, computer } = tarasComputer(members);
  expect(await maySendSavedSecretToComputerV1(secret(sources as Parameters<typeof secret>[0]), computer)).toBe(false);
  expect(asked.map(({ teamId }) => teamId)).toEqual(askedTeams);
});

it('asks nothing for a secret that goes or stays anyway', async () => {
  const { asked, computer } = tarasComputer([member('shop', 'tara')]);
  expect(await maySendSavedSecretToComputerV1(secret([team('shop')], 'owner'), computer)).toBe(true);
  expect(await maySendSavedSecretToComputerV1({ ...secret([team('shop')]), ownerAccountId: 'tara' }, computer)).toBe(true);
  expect(await maySendSavedSecretToComputerV1(secret([team('shop')]), { ...computer, custodianAccountId: 'theo' })).toBe(true);
  expect(await maySendSavedSecretToComputerV1(secret([team('shop')]), undefined)).toBe(false);
  expect(asked).toEqual([]);
});
