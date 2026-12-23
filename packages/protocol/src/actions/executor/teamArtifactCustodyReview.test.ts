import { describe, expect, it } from 'vitest';
import { bindHomeDomainActionHttpRequestV1 } from '../homeDomainActionFamily.js';
import { NO_TEAM_MEMBERSHIP_CAPABILITIES_V1, TeamMembershipV1Schema } from '../../teams/membership.js';
import { prepareApprovalRequest } from './approvalPreparation.js';
import type { ActionExecutorDeps } from './types.js';

const context = { surface: 'agent', serverId: 'home' } as const;
const items = [{ artifactId: 'artifact-1', teamId: 'team-1', kind: null }];

describe('encrypted Team items in an offboarding review', () => {
  const prepare = async (answer: () => Promise<unknown>) => {
    const reads: unknown[] = [];
    const deps: ActionExecutorDeps = { homeDomainAction: async request => {
      // The real binder refuses an input this read does not declare.
      const { path, method } = bindHomeDomainActionHttpRequestV1(request.actionId, request.input);
      reads.push([method, path]);
      return await answer();
    } };
    const input = { v: 1, teamId: 'team-1', sourceId: 'source-1' };
    const prepared = await prepareApprovalRequest({ deps, actionId: 'teams.directory.sources.remove', input, actionArgs: input, context });
    return { reads, prepared };
  };
  const preflight = { v: 1, status: 'allowed', sourceId: 'source-1', sourceLabel: 'Okta', impact: { teamMembershipsRemoved: 1, groupMembershipsRemoved: 0,
    groupContributionsRemoved: 0, directoryCreatedGroupsRetained: 0, nativeMembershipsPreserved: 0, nativeGroupContributionsPreserved: 0 } };

  it('names what a directory removal locks, stays silent when nothing locks, and says when it could not check', async () => {
    const stranded = await prepare(async () => ({ ...preflight, teamArtifactCustodyLoss: items }));
    expect(stranded.reads).toEqual([['GET', '/v1/teams/team-1/directory-sources/source-1/removal-impact']]);
    expect(stranded.prepared).toMatchObject({ preview: { teamArtifactCustody: { status: 'known', items } } });
    expect((await prepare(async () => preflight)).prepared).not.toHaveProperty('preview.teamArtifactCustody');
    expect((await prepare(async () => { throw new Error('offline'); })).prepared)
      .toMatchObject({ preview: { teamArtifactCustody: { status: 'unavailable' } } });
  });

  it.each([
    { name: 'removing another member', actionId: 'teams.members.remove' as const, extra: {}, asks: true },
    { name: 'suspending another member', actionId: 'teams.members.suspend' as const, extra: {}, asks: true },
    { name: 'taking the admin role away', actionId: 'teams.members.role.set' as const, extra: { role: 'member' }, asks: true },
    { name: 'keeping a managing role', actionId: 'teams.members.role.set' as const, extra: { role: 'owner' }, asks: false },
  ])('warns a manager what $name locks', async ({ actionId, extra, asks }) => {
    const reads: unknown[] = [];
    const deps: ActionExecutorDeps = { homeDomainAction: async request => {
      const { path, body } = bindHomeDomainActionHttpRequestV1(request.actionId, request.input);
      reads.push([path, body]);
      return TeamMembershipV1Schema.parse({ v: 1, id: 'membership-1', teamId: 'team-1', accountId: 'leaving', role: 'admin', status: 'active', joinedAt: 1,
        account: { firstName: 'Ada', lastName: null, username: null, avatarUrl: null }, historyAccess: 'all_existing',
        management: { kind: 'native' }, capabilities: NO_TEAM_MEMBERSHIP_CAPABILITIES_V1, teamArtifactCustodyLoss: items });
    } };
    const input = { v: 1, teamId: 'team-1', membershipId: 'membership-1', ...extra };
    const prepared = await prepareApprovalRequest({ deps, actionId, input, actionArgs: input, context });
    const read = ['/v1/teams/members/get', { v: 1, teamId: 'team-1', membershipId: 'membership-1', includeOffboardingImpact: true }];
    if (asks) {
      expect(reads).toContainEqual(read);
      expect(prepared).toMatchObject({ preview: { teamArtifactCustody: { status: 'known', items } } });
    } else {
      expect(reads).not.toContainEqual(read);
      expect(prepared).not.toHaveProperty('preview.teamArtifactCustody');
    }
  });
});
