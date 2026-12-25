import { describe, expect, it } from 'vitest';

import {
  teamInvitationRowFixture,
  teamPolicyFixture,
  teamSummaryFixture,
} from '@/dev/testkit/fixtures/teamFixtures';

import {
  resolveTeamOverviewAttention,
  teamOverviewAuthenticationSummary,
  teamOverviewGroupsSummary,
  teamOverviewInvitationsSummary,
  teamOverviewSettingsSummary,
} from './teamOverviewSummary';

const counts = {
  members: 8,
  suspendedMembers: 1,
  groups: 4,
  waitingInvitations: 2,
};

describe('Team Overview summaries', () => {
  it('says what sign-in and admission the Team has without naming the Home the page already names', () => {
    const team = teamSummaryFixture({ policy: teamPolicyFixture({ admissionMode: 'invite_only' }) });
    expect(teamOverviewAuthenticationSummary(team, [])).toBe('Home sign-in · By invitation');
    expect(teamOverviewAuthenticationSummary(team, ['Acme directory'])).toBe('Home sign-in · By invitation · Acme directory');
  });


  it('says the history default beside the session default, and changes with it', () => {
    const fromJoining = teamOverviewSettingsSummary(
      teamSummaryFixture({
        policy: teamPolicyFixture({
          defaultSessionHistoryAccess: 'from_membership',
        }),
      }),
    );
    const earlier = teamOverviewSettingsSummary(
      teamSummaryFixture({
        policy: teamPolicyFixture({
          defaultSessionHistoryAccess: 'all_existing',
        }),
      }),
    );
    expect(fromJoining).not.toBe(earlier);
    expect(fromJoining.split(' · ')).toHaveLength(2);
    expect(fromJoining.split(' · ')[0]).toBe(earlier.split(' · ')[0]);
  });

  it('adds the directory that keeps Groups in step only when one is known', () => {
    const team = teamSummaryFixture({ counts });
    const plain = teamOverviewGroupsSummary(team, []);
    const managed = teamOverviewGroupsSummary(team, ['Acme directory']);
    expect(managed.startsWith(plain)).toBe(true);
    expect(managed).toContain('Acme directory');
    expect(plain).not.toContain('Acme directory');
  });

  it('does not invent a Group count from a membership-only Home summary', () => {
    const restricted = teamSummaryFixture({ counts: { ...counts, groups: null, archivedGroups: null, waitingInvitations: null } });
    expect(teamOverviewGroupsSummary(restricted, []))
      .toBe(teamOverviewGroupsSummary(teamSummaryFixture({ counts: null }), []));
  });

  it('leads the invitations summary with an undelivered email when there is one', () => {
    const team = teamSummaryFixture({ counts });
    const quiet = teamOverviewInvitationsSummary(team, 0);
    const trouble = teamOverviewInvitationsSummary(team, 1);
    expect(trouble.endsWith(quiet)).toBe(true);
    expect(trouble).not.toBe(quiet);
  });
});

describe('resolveTeamOverviewAttention', () => {
  const failedSource = {
    id: 'source-a',
    displayName: 'Acme directory',
    failed: true,
  };
  const healthySource = {
    id: 'source-b',
    displayName: 'Contractors',
    failed: false,
  };
  const undelivered = teamInvitationRowFixture({
    id: 'inv-undelivered',
    recipientEmailMask: 's•••@gmail.com',
    lastEmailDelivery: { status: 'failed', attemptedAt: 1 },
  });
  const delivered = teamInvitationRowFixture({
    id: 'inv-delivered',
    recipientEmailMask: 'j•••@acme.dev',
    lastEmailDelivery: { status: 'sent', attemptedAt: 1 },
  });

  it('is empty while everything is healthy', () => {
    expect(
      resolveTeamOverviewAttention({
        sources: [healthySource],
        invitations: [delivered],
        now: 2,
      }),
    ).toEqual([]);
  });

  it('lists a failed directory before an undelivered invitation, each addressed to its own record', () => {
    expect(
      resolveTeamOverviewAttention({
        sources: [healthySource, failedSource],
        invitations: [delivered, undelivered],
        now: 2,
      }),
    ).toEqual([
      { kind: 'directory_failed', sourceId: 'source-a', name: 'Acme directory' },
      {
        kind: 'invitation_undelivered',
        invitationId: 'inv-undelivered',
        recipient: 's•••@gmail.com',
      },
    ]);
  });

  it('asks the billing owner first about a seat waiting for their yes, and not about one already being added', () => {
    expect(
      resolveTeamOverviewAttention({
        sources: [failedSource],
        invitations: [],
        seatRequests: [
          { id: 'seat-1', accountId: 'acc-eva', profile: { name: 'Eva', firstName: null, lastName: null, username: null, avatarUrl: null }, requestedRole: 'member', status: 'pending_approval', createdAt: '2026-12-05T09:00:00.000Z' },
          { id: 'seat-2', accountId: 'acc-jun', profile: { name: 'Jun', firstName: null, lastName: null, username: null, avatarUrl: null }, requestedRole: 'admin', status: 'pending_confirmation', createdAt: '2026-12-05T10:00:00.000Z' },
        ],
        now: 2,
      }),
    ).toEqual([
      { kind: 'seat_request', requestId: 'seat-1', accountId: 'acc-eva', requestedRole: 'member', askedAt: '2026-12-05T09:00:00.000Z' },
      { kind: 'directory_failed', sourceId: 'source-a', name: 'Acme directory' },
    ]);
  });

  it('ignores an undelivered email on an invitation that is no longer waiting', () => {
    expect(
      resolveTeamOverviewAttention({
        sources: [],
        invitations: [{ ...undelivered, state: 'revoked' }],
        now: 2,
      }),
    ).toEqual([]);
  });
});
