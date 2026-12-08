import { describe, expect, it } from 'vitest';

import { TeamSeatsV1Schema } from './teamSeatsV1.js';

describe('Team owner seat read', () => {
  it('carries the pending queue and explicit approval setting', () => {
    expect(TeamSeatsV1Schema.safeParse({
      freeSeats: 0, paidSeats: 1, activeMemberCount: 1, activeGuestCount: 0,
      monthlyPrice: null, checkoutAvailable: false,
      autoApproveSeats: false,
      pendingRequests: [{ id: 'request-1', accountId: 'account-1', requestedRole: 'member',
        profile: { name: 'Jun', firstName: null, lastName: null, username: null, avatarUrl: null },
        status: 'pending_approval', createdAt: '2026-12-06T00:00:00.000Z' }],
    }).success).toBe(true);
  });
});
