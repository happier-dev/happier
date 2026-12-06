import { Platform } from 'react-native';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AccountPlanQuotaV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import type { TeamSeatsV1 } from '@happier-dev/protocol/teams';

import { teamSeatsOverviewSummary, teamUsageOverviewSummary } from './teamPlanOverviewSummary';

const seats = (paidSeats: number, members: number): TeamSeatsV1 => ({
  freeSeats: 3,
  paidSeats,
  members: Array.from({ length: members }, (_, index) => ({
    accountId: `acc-${index}`,
    profile: { username: null, firstName: null, lastName: null, avatarUrl: null },
  })) as unknown as TeamSeatsV1['members'],
  monthlyPrice: { amountMinor: 2400, currency: 'usd' },
  checkoutAvailable: true,
  autoApproveSeats: false,
  pendingRequests: [],
});

const quota = (meters: AccountPlanQuotaV1['meters']): AccountPlanQuotaV1 =>
  ({ period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z', meters }) as AccountPlanQuotaV1;

describe('Team plan overview summaries', () => {
  const platformOS = Platform.OS;
  beforeEach(() => { Platform.OS = 'web'; });
  afterEach(() => { Platform.OS = platformOS; });

  it('states the seats and what they cost a month on a paid Team', () => {
    expect(teamSeatsOverviewSummary(seats(6, 8), 'en')).toBe('6 seats · one per member · $144 a month');
  });

  it('shows no price in a native app, where the Team is not bought', () => {
    Platform.OS = 'ios';
    expect(teamSeatsOverviewSummary(seats(6, 8), 'en')).toBe('6 seats · one per member');
  });

  it('counts people against the free places on Team Free', () => {
    expect(teamSeatsOverviewSummary(seats(0, 2), 'en')).toBe('Team Free · 2 of 3 people');
  });

  it('names the meter nearest its limit once it passes 80%, else only when the month resets', () => {
    const hot = quota([
      { metric: 'analytics_events', used: 100, baseLimit: 1000, granted: 0, limit: 1000, remaining: 900 },
      { metric: 'voice_seconds', used: 870, baseLimit: 1000, granted: 0, limit: 1000, remaining: 130 },
    ]);
    expect(teamUsageOverviewSummary(hot, 'en')).toEqual({ warn: 'Voice minutes at 87%', resets: 'Resets Jan 1' });
    const calm = quota([{ metric: 'analytics_events', used: 10, baseLimit: null, granted: 0, limit: null, remaining: null }]);
    expect(teamUsageOverviewSummary(calm, 'en')).toEqual({ warn: null, resets: 'Resets Jan 1' });
  });
});
