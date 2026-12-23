import { describe, expect, it } from 'vitest';
import { bindHomeDomainActionHttpRequestV1 } from '../homeDomainActionFamily.js';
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
});
