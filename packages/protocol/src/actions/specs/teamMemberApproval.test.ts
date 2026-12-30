import { getActionSpec } from '../actionSpecs.js';
import { describe, expect, it } from 'vitest';
import { createActionExecutor, type ActionExecutorDeps } from '../actionExecutor.js';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '../../approvals/approvalRequestV1.js';
import { NO_TEAM_CAPABILITIES_V1 } from '../../teams/capabilities.js';
import { writeTeamSeatPurchaseTermsV1 } from '../../teams/teamSeatsV1.js';
import { TeamSummaryV1Schema } from '../../teams/projections.js';

const input = { v: 1, teamId: 'team-product', accountId: 'account-grace', role: 'member',
  historyAccess: 'from_membership' } as const;
const team = TeamSummaryV1Schema.parse({ id: input.teamId, name: 'Product Team', description: null, logo: null,
  archivedAt: null, recovery: null, viewerRole: 'admin', capabilities: NO_TEAM_CAPABILITIES_V1,
  counts: null, admission: { historyChoice: { admin: 'choice', member: 'choice', guest: 'hidden' } },
  policy: { v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
    defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only', authenticationPolicy: null } });

describe('Team member seat charge in the question', () => {
  const terms = { subscriptionId: 'displayed-plan', currency: 'usd', monthlyMinor: 2400, dueNowMinor: 1200 };
  const purchase = writeTeamSeatPurchaseTermsV1(terms);
  const seats = { freeSeats: 0, paidSeats: 3, activeMemberCount: 4, activeGuestCount: 1, checkoutAvailable: false,
    monthlyPrice: { amountMinor: 2400, currency: 'usd' }, nextSeatDueNowMinor: 1200, nextSeatPurchase: purchase, autoApproveSeats: false, pendingRequests: [] };
  const billingActions = { portalAvailable: true, cancellationAvailable: false, cancellationPending: false, cancellationScheduled: true };
  const invitation = { v: 1, teamId: input.teamId, role: 'member', historyAccess: 'from_membership', recipientEmail: null, requestKey: 'invite' };
  it.each([
    { say: 'what an invited person will cost, not a charge today', action: 'teams.invitations.create', input: { ...invitation, approveSeat: true }, seats, expected: ['$24 a month', 'charged when they join unless a paid seat is free'], never: ['today', 'renews', 'set to end'] },
    { say: 'that an invitation to an ending plan is asked about again', action: 'teams.invitations.create', input: { ...invitation, approveSeat: true }, seats: { ...seats, billingActions }, expected: ['$24 a month', 'set to end', 'asked again when they join'], never: ['charged when', 'today', 'renews'] },
    { say: 'that a Home without quoted invitation terms cannot take a purchase approval', action: 'teams.invitations.create',
      input: { ...invitation, approveSeat: true, purchaseShown: 'caller-plan' }, seats: { ...seats, nextSeatPurchase: 'displayed-plan' },
      expected: ["price couldn't be read"], never: ['charged when'] },
    { say: 'no price for an invitation that waits for an owner', action: 'teams.invitations.create', input: invitation, seats, expected: [], never: ['$'] },
    { say: 'the price today and each month', input: { ...input, approveSeat: true, renewalShown: true, purchaseShown: 'caller-plan' }, seats, expected: ['$24 a month', 'about $12 today'], never: ['renews'] },
    { say: 'that an ending plan renews again', input: { ...input, approveSeat: true }, seats: { ...seats, billingActions }, expected: ['$24 a month', 'renews again'], never: [] },
    { say: 'that a paid seat is free', input: { ...input, approveSeat: true, purchaseShown: 'caller-plan' }, seats: { ...seats, nextSeatDueNowMinor: 0, nextSeatPurchase: undefined }, expected: ['$24 a month', 'nothing today'], never: ['renews'] },
    { say: 'the price and renewed plan when approving a waiting request', action: 'teams.seatRequests.decide',
      input: { v: 1, teamId: input.teamId, requestId: 'seat-1', decision: 'approve' },
      seats: { ...seats, billingActions, pendingRequests: [{ id: 'seat-1', accountId: input.accountId,
        profile: { name: 'Grace', firstName: null, lastName: null, username: null, avatarUrl: null },
        requestedRole: 'member', status: 'pending_approval', createdAt: '2026-12-05T09:00:00.000Z' }] },
      expected: ['$24 a month', 'about $12 today', 'renews again'], never: [] },
    { say: 'no price for a guest', input: { ...input, role: 'guest', approveSeat: true }, seats, expected: [], never: ['$'] },
    { say: 'no price while the seat waits for an owner', input, seats, expected: [], never: ['$'] },
    { say: 'no price for someone who may not decide seats', input: { ...input, approveSeat: true }, seats: null, expected: [], never: ['$', 'price'] },
    { say: 'that the price could not be read', input: { ...input, approveSeat: true, purchaseShown: 'caller-plan' }, seats: 'unreadable', expected: ["price couldn't be read"], never: ['$'] },
    { say: 'that the Home names no price', input: { ...input, approveSeat: true }, seats: { ...seats, monthlyPrice: null }, expected: ["price couldn't be read"], never: ['$'] },
  ])('says $say', async scenario => {
    const stored: ApprovalRequest[] = [];
    const deps = {
      homeDomainAction: async request => request.actionId === 'teams.get' ? team
        : request.actionId === 'teams.seats.get' && scenario.seats === 'unreadable'
          ? { ok: false, errorCode: 'server_unreachable', error: 'server_unreachable' }
        : request.actionId === 'teams.seats.get' && scenario.seats ? scenario.seats
          // This person has no name yet, and the price is still named.
          : { ok: false, errorCode: 'team_forbidden', error: 'team_forbidden' },
      approvalsCreate: async ({ request }) => {
        stored.push(ApprovalRequestV2Schema.parse(request));
        return { artifactId: 'member-approval' };
      },
    } satisfies Pick<ActionExecutorDeps, 'homeDomainAction' | 'approvalsCreate'>;
    await createActionExecutor(deps).execute(scenario.action ?? 'teams.members.add', scenario.input, {
      surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' },
      serverId: 'exact-home', runtimeAccountId: 'manager', actionRequestId: `add-${scenario.say}`,
    });
    expect(stored).toHaveLength(1);
    for (const part of scenario.expected) expect(stored[0]?.summary).toContain(part);
    for (const part of scenario.never) expect(stored[0]?.summary).not.toContain(part);
    // The approved yes renews an ending plan only when this question said so.
    const args = stored[0] && 'actionArgs' in stored[0] ? stored[0].actionArgs : null;
    expect(args).toMatchObject({ teamId: input.teamId });
    expect((args as { renewalShown?: boolean }).renewalShown).toBe((scenario.expected as string[]).includes('renews again') || undefined);
    expect((args as { purchaseShown?: string }).purchaseShown).toBe(
      (scenario.expected as string[]).some(part => part === 'about $12 today' || part === 'renews again')
        ? purchase
        : (scenario.expected as string[]).includes('charged when they join unless a paid seat is free')
          ? writeTeamSeatPurchaseTermsV1({ ...terms, dueNowMinor: terms.monthlyMinor }) : undefined,
    );
    if (scenario.action === 'teams.invitations.create') {
      expect((args as { approveSeat?: boolean }).approveSeat).toBe(
        (scenario.expected as string[]).includes('charged when they join unless a paid seat is free') || undefined,
      );
    }
  });
});

it.each(['agent', 'cli', 'mcp'] as const)('binds the %s request to the price the person is asked to approve', async surface => {
  const seatActions = { ...input, approveSeat: true, purchaseShown: 'caller-plan' };
  const stored: ApprovalRequest[] = [];
  const deps = {
    homeDomainAction: async request => request.actionId === 'teams.get' ? team
      : request.actionId === 'teams.seats.get' ? {
        freeSeats: 0, paidSeats: 2, activeMemberCount: 2, activeGuestCount: 0,
        checkoutAvailable: false, autoApproveSeats: false, pendingRequests: [],
        monthlyPrice: { amountMinor: 2400, currency: 'usd' },
        nextSeatDueNowMinor: 1200, nextSeatPurchase: 'shown-plan',
      } : { ok: false, errorCode: 'team_forbidden', error: 'team_forbidden' },
    approvalsCreate: async ({ request }) => {
      stored.push(ApprovalRequestV2Schema.parse(request));
      return { artifactId: 'priced-seat' };
    },
  } satisfies Pick<ActionExecutorDeps, 'homeDomainAction' | 'approvalsCreate'>;
  const result = await createActionExecutor(deps).execute('teams.members.add', seatActions, {
    surface, authority: 'account_automation', actionCaller: { kind: 'host' },
    serverId: 'exact-home', runtimeAccountId: 'owner', actionRequestId: 'add-paid-seat',
  });
  expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
  expect(stored).toMatchObject([{ summary: expect.stringContaining('about $12 today'),
    actionArgs: { ...seatActions, purchaseShown: 'shown-plan' } }]);
});

describe('Team member approval identity', () => {
  it.each(['matched', 'different-account', 'unavailable', 'transport-failed'] as const)(
    'captures only the named operands returned by the exact Team-scoped reader: %s', async scenario => {
      const stored: ApprovalRequest[] = [];
      const reads: Array<{ actionId: string; input: unknown; serverId: string | undefined }> = [];
      // Only the Home transport and approval persistence boundaries are replaced.
      const deps = {
        homeDomainAction: async request => {
          reads.push({ actionId: request.actionId, input: request.input, serverId: request.context.serverId });
          if (request.actionId === 'teams.get') {
            if (scenario === 'transport-failed') throw new Error('home-unavailable');
            return getActionSpec('teams.get').inputSchema?.safeParse(request.input).success ? team : null;
          }
          if (request.actionId === 'home.accounts.search') return scenario === 'unavailable'
            ? { ok: false, errorCode: 'home_governance_forbidden', error: 'home_governance_forbidden' }
            : { accounts: [{ accountId: scenario === 'matched' ? input.accountId : 'another-account',
              profile: { name: 'Grace', firstName: null, lastName: null, username: null, avatarUrl: null }, eligible: true }] };
          throw new Error(`unexpected_effect:${request.actionId}`);
        },
        approvalsCreate: async ({ request }) => {
          stored.push(ApprovalRequestV2Schema.parse(request));
          return { artifactId: 'member-approval' };
        },
      } satisfies Pick<ActionExecutorDeps, 'homeDomainAction' | 'approvalsCreate'>;
      const result = await createActionExecutor(deps).execute('teams.members.add', input, {
        surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' },
        serverId: 'exact-home', runtimeAccountId: 'manager', actionRequestId: 'add-grace',
      });
      expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      expect(stored).toHaveLength(1);
      expect(stored[0]?.actionArgs).toEqual(input);
      if (scenario === 'matched') {
        expect(stored[0]?.summary).toContain('Grace');
        expect(stored[0]?.summary).toContain('Product Team');
      } else {
        expect(stored[0]?.summary).not.toContain('Grace');
      }
      // One exact Team read and one exact Account picker read, with no mutation before consent.
      expect(reads).toEqual([
        { actionId: 'teams.get', input: { v: 1, teamId: input.teamId }, serverId: 'exact-home' },
        { actionId: 'home.accounts.search', input: { query: input.accountId,
          scope: { kind: 'team', teamId: input.teamId } }, serverId: 'exact-home' },
      ]);
    });
});
