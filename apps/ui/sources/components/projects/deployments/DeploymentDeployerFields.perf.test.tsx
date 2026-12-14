import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import type { ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import type { TeamGroupV1 } from '@happier-dev/protocol/teams';
import { Item } from '@/components/ui/lists/Item';

const useTeamGroupSpy = vi.hoisted(() => vi.fn());
const useTeamGroupsSpy = vi.hoisted(() => vi.fn());
const useTeamGroupDisplayNamesSpy = vi.hoisted(() => vi.fn());

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/hooks/teams/useTeamGroups', () => ({
  useTeamGroup: (params: unknown) => useTeamGroupSpy(params),
  useTeamGroups: (params: unknown) => useTeamGroupsSpy(params),
}));
vi.mock('@/hooks/teams/useTeamGroupDisplayNames', () => ({
  useTeamGroupDisplayNames: (params: { scope: unknown; groups: readonly TeamGroupV1[] }) => useTeamGroupDisplayNamesSpy(params),
}));
vi.mock('@/hooks/teams/useTeamBinding', () => ({
  useTeamBinding: () => ({ kind: 'bound', state: { kind: 'ready', team: { name: 'Engineering' } } }),
}));
vi.mock('@/components/sharing/useShareViewerProfile', () => ({
  useShareViewerProfile: () => null,
}));
vi.mock('@/components/discussions/useDiscussionParticipantProfiles', () => ({
  useDiscussionParticipantProfiles: () => ({ accounts: new Map() }),
}));
vi.mock('@/components/settings/teams/credentials/TeamCredentialAudiencePicker', () => ({
  TeamCredentialAudiencePicker: () => null,
}));

const { DeploymentDeployerFields } = await import('./DeploymentDeployerFields');

const GROUP_ROWS: readonly TeamGroupV1[] = Object.freeze([
  { id: 'group-1', teamId: 'team-1', name: { kind: 'available', label: { v: 1, ciphertext: 'g1' } } },
  { id: 'group-2', teamId: 'team-1', name: { kind: 'available', label: { v: 1, ciphertext: 'g2' } } },
  { id: 'group-3', teamId: 'team-1', name: { kind: 'available', label: { v: 1, ciphertext: 'g3' } } },
]) as unknown as readonly TeamGroupV1[];

const OPENED_NAMES = new Map<string, string | null>([
  ['group-1', 'Platform'],
  ['group-2', 'Backend'],
  ['group-3', 'Security'],
]);

beforeEach(() => {
  useTeamGroupSpy.mockReset().mockImplementation(({ groupId }: { groupId: string }) => ({
    group: GROUP_ROWS.find(row => row.id === groupId) ?? null,
    status: 'ready',
    isCurrent: true,
    error: null,
    reload: async () => {},
  }));
  useTeamGroupsSpy.mockReset().mockReturnValue({
    rows: GROUP_ROWS,
    status: 'ready',
    isCurrent: true,
    error: null,
    hasMore: false,
    loadMore: async () => {},
    reload: async () => {},
  });
  const cache = new WeakMap<readonly TeamGroupV1[], ReadonlyMap<string, string | null>>();
  useTeamGroupDisplayNamesSpy.mockReset().mockImplementation(({ groups }: { groups: readonly TeamGroupV1[] }) => {
    let resolved = cache.get(groups);
    if (!resolved) {
      resolved = new Map(groups.map(group => [group.id, OPENED_NAMES.get(group.id) ?? null]));
      cache.set(groups, resolved);
    }
    return resolved;
  });
});

afterEach(() => standardCleanup());

it('batches direct source group names through useTeamGroups with stable groups array instead of per-group useTeamGroup', async () => {
  const scope = { serverId: 'home-1', accountId: 'acct-1' };
  const source: ProjectSourceV1 = {
    v: 1,
    id: 'src-1',
    revision: 1,
    owner: { kind: 'account', accountId: scope.accountId },
    kind: 'git',
    name: 'app',
    createdByAccountId: 'acct-1',
    owner: { kind: 'account', accountId: 'acct-1' },
    audience: [
      { principal: { kind: 'group', teamId: 'team-1', groupId: 'group-1' }, role: 'viewer' },
      { principal: { kind: 'group', teamId: 'team-1', groupId: 'group-2' }, role: 'viewer' },
      { principal: { kind: 'group', teamId: 'team-1', groupId: 'group-3' }, role: 'viewer' },
    ],
  } as unknown as ProjectSourceV1;

  const props = {
    mode: 'chosen' as const,
    disabled: false,
    onModeChange: () => {},
    principals: [{ kind: 'group' as const, teamId: 'team-1', groupId: 'group-1' }],
    scope,
    lifetime: null,
    source,
    editable: true,
    onChangePrincipals: () => {},
  };

  const screen = await renderScreen(<DeploymentDeployerFields {...props} />);
  try {
    // Zero per-group useTeamGroup point reads; one batched useTeamGroups per team.
    expect(useTeamGroupSpy).toHaveBeenCalledTimes(0);
    expect(useTeamGroupsSpy).toHaveBeenCalledTimes(1);

    // Every direct group (chosen and candidate) renders its opened display name.
    const titles = screen.findAllByType(Item).map(node => node.props.title);
    expect(titles).toContain('Platform');
    expect(titles).toContain('Backend');
    expect(titles).toContain('Security');

    // Re-rendering passes the exact same stable `groups` array reference to useTeamGroupDisplayNames.
    const firstGroupsArg = useTeamGroupDisplayNamesSpy.mock.calls[0]?.[0]?.groups;
    await screen.update(<DeploymentDeployerFields {...props} />);
    const lastGroupsArg = useTeamGroupDisplayNamesSpy.mock.calls.at(-1)?.[0]?.groups;
    expect(lastGroupsArg).toBe(firstGroupsArg);
  } finally {
    await screen.unmount();
  }
});
