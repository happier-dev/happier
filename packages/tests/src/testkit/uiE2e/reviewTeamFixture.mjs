import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fromRepo } from './retainedReviewBed.mjs';

export async function createReviewTeam(owner, member) {
  const { TeamInvitationTokenV1Schema, verifyTeamInvitationTargetBindingV1 } =
    await fromRepo('packages/protocol/src/teams/invitation.ts');
  const governance = await owner.action('home.governance.eligibility.get', {});
  assert.equal(governance.teamsEnabled, true);
  let create = owner.action;
  if (!governance.createTeam) {
    assert.ok(owner.issuerAction, 'Managed Home needs --team-issuer-target with --team-issuer-account, or --team-issuer-cli-home');
    const issuer = await owner.issuerAction('home.governance.eligibility.get', {});
    assert.equal(issuer.createTeamForChosenAccount, true);
    create = owner.issuerAction;
  }
  const created = await create('teams.create', { v: 1, name: `Disposable Review Team ${randomUUID()}`,
    requestKey: randomUUID(), ...(create !== owner.action ? { initialOwnerAccountId: owner.accountId } : {}) });
  const teamId = created.teamId ?? created.id;
  assert.ok(teamId);
  owner.dispose(() => owner.action('teams.archive', { v: 1, teamId }));
  const team = await owner.action('teams.get', { v: 1, teamId });
  assert.equal(team.viewerRole, 'owner');
  const invite = await owner.action('teams.invitations.create', {
    v: 1, teamId, role: 'member', historyAccess: 'all_existing', recipientEmail: null, requestKey: randomUUID(),
  });
  const link = new URL(invite.joinUrl);
  const token = TeamInvitationTokenV1Schema.parse(link.pathname.split('/').at(-1));
  assert.ok(verifyTeamInvitationTargetBindingV1({ token, homeTarget: link.searchParams.get('target'),
    binding: link.searchParams.get('targetBinding') }));
  await member.action('teams.invitations.accept', { v: 1, token });
  assert.equal((await member.action('teams.get', { v: 1, teamId })).viewerRole, 'member');
  return teamId;
}
