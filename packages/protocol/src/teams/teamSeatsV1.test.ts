import { describe, expect, it } from 'vitest';
import { getActionSpec } from '../actions/actionSpecs.js';
import { TEAM_SEAT_REQUEST_DECIDE_ACTION_ID_V1 } from './actionIdsV1.js';

import {
  TeamSeatRequestDecisionInputV1Schema,
  TeamSeatRequestDecisionResultV1Schema,
  TeamSeatsV1Schema,
} from './teamSeatsV1.js';

describe('Team seat queue contract', () => {
  it('projects pending requests and the explicit approval setting on the owner seat read', () => {
    expect(TeamSeatsV1Schema.safeParse({
      freeSeats: 0,
      paidSeats: 1,
      activeMemberCount: 1,
      activeGuestCount: 0,
      monthlyPrice: null,
      checkoutAvailable: false,
      autoApproveSeats: false,
      pendingRequests: [{
        id: 'request-1', accountId: 'account-1', requestedRole: 'member',
        profile: { name: 'Jun', firstName: null, lastName: null, username: null, avatarUrl: null },
        status: 'pending_approval', createdAt: '2026-12-06T00:00:00.000Z',
      }],
    }).success).toBe(true);
  });

  it('accepts only an exact owner decision on one request', () => {
    expect(TeamSeatRequestDecisionInputV1Schema.safeParse({
      v: 1, teamId: 'team-1', requestId: 'request-1', decision: 'approve',
    }).success).toBe(true);
    expect(TeamSeatRequestDecisionInputV1Schema.safeParse({
      v: 1, teamId: 'team-1', requestId: 'request-1', decision: 'approve',
      accountId: 'other-account',
    }).success).toBe(false);
    expect(TeamSeatRequestDecisionResultV1Schema.safeParse({
      requestId: 'request-1', status: 'pending_confirmation',
    }).success).toBe(true);
    expect(getActionSpec(TEAM_SEAT_REQUEST_DECIDE_ACTION_ID_V1)).toMatchObject({
      serverTransport: { path: '/v1/teams/seats/requests/decide', method: 'POST' },
      surfaces: { mcp: true, agent: true },
    });
  });
});
