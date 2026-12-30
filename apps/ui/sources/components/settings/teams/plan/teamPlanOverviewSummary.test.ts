import { Platform } from 'react-native';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AccountPlanQuotaV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import type { TeamSeatsV1 } from '@happier-dev/protocol/teams';

import type { TeamUsageResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import {
  teamMemberUsageLine,
  teamProviderHoursByMember,
  teamPlanMembers,
  teamSeatsOverviewSummary,
  teamUsageMemberMetrics,
  teamUsageOverviewSummary,
} from './teamPlanOverviewSummary';

const seats = (paidSeats: number, members: number): TeamSeatsV1 => ({
  freeSeats: 3,
  paidSeats,
  activeMemberCount: members,
  activeGuestCount: 0,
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
    expect(teamSeatsOverviewSummary({ ...seats(6, 6), nextBillSeatCount: 6 }, 'en')).toBe('6 seats · one per member · $144 a month');
    expect(teamSeatsOverviewSummary(seats(6, 6), 'en')).toBe('6 seats · one per member');
    expect(teamSeatsOverviewSummary({ ...seats(3, 2), nextBillSeatCount: 3 }, 'en')).toBe('3 seats · one per member · $72 a month');
    expect(teamSeatsOverviewSummary({ ...seats(3, 2), nextBillSeatCount: 2 }, 'en')).toBe('3 seats · one per member · $48 a month');
  });

  it('shows no price in a native app, where the Team is not bought', () => {
    Platform.OS = 'ios';
    expect(teamSeatsOverviewSummary(seats(6, 8), 'en')).toBe('6 seats · one per member');
  });

  it('counts people against the free places on Team Free', () => {
    expect(teamSeatsOverviewSummary(seats(0, 2), 'en')).toBe('Team Free · 2 of 3 people');
    // After a paid plan ends everyone stays, so more people can be here than Team Free admits.
    expect(teamSeatsOverviewSummary(seats(0, 6), 'en')).toBe('Team Free · 6 people, 3 included');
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

describe('Team use by member', () => {
  const pool = (metric: AccountPlanQuotaV1['meters'][number]['metric'], used: number, limit: number) =>
    ({ metric, used, baseLimit: limit, granted: 0, limit, remaining: limit - used });
  const usage: TeamUsageResponseV1 = {
    quota: quota([pool('voice_seconds', 1800, 3600), pool('hosted_ingress_events', 3900, 25000), pool('analytics_events', 0, 250000)]),
    members: [
      { accountId: 'chloe', meters: [
        { metric: 'voice_seconds', reserved: 0, settled: 1800 },
        { metric: 'hosted_ingress_events', reserved: 100, settled: 3800 },
      ] },
      { accountId: 'omar', meters: [] },
    ],
  };

  it('lists the pooled meters someone used, in the pool’s order', () => {
    expect(teamUsageMemberMetrics(usage, 'en')).toEqual(['hosted_ingress_events', 'voice_seconds']);
  });

  it('says one member’s month in the same figures the by-member table shows', () => {
    expect(teamMemberUsageLine(usage, 'chloe', 'en')).toBe('Inbound events 3,900 · Voice minutes 30');
  });

  it('adds each member’s cloud computer hours after the pool, also for somebody who used nothing else', () => {
    const cloud: TeamUsageResponseV1 = { ...usage, members: [...usage.members,
      { accountId: 'jun', meters: [{ metric: 'sandbox_credits', reserved: 0, settled: 12_480 }] }] };
    expect(teamUsageMemberMetrics(cloud, 'en')).toEqual(['hosted_ingress_events', 'voice_seconds', 'sandbox_credits']);
    expect(teamMemberUsageLine(cloud, 'jun', 'en')).toBe('Cloud computers 12.5 h');
    expect(teamMemberUsageLine(cloud, 'chloe', 'en')).toBe('Inbound events 3,900 · Voice minutes 30');
  });

  it('keeps the hours on the Team’s own providers apart from the plan’s', () => {
    const own: TeamUsageResponseV1 = { ...usage, members: [...usage.members,
      { accountId: 'jun', meters: [{ metric: 'sandbox_credits', reserved: 0, settled: 2_000 }], teamProviderStandardHoursThisMonth: 3.25 },
      { accountId: 'lea', meters: [], teamProviderStandardHoursThisMonth: 40 }] };
    expect(teamProviderHoursByMember(own)).toEqual([{ accountId: 'lea', hours: 40 }, { accountId: 'jun', hours: 3.25 }]);
    expect(teamProviderHoursByMember(usage)).toEqual([]);
    // Only on the Team's provider: no row of zeros among the people who used the plan.
    expect(teamPlanMembers(own).map(({ accountId }) => accountId)).toEqual(['chloe', 'omar', 'jun']);
    expect(teamMemberUsageLine(own, 'jun', 'en')).toBe('Cloud computers 2 h · On the Team’s own providers 3.3 h');
    expect(teamMemberUsageLine(own, 'lea', 'en')).toBe('On the Team’s own providers 40 h');
  });

  it('says so when a member used none of the pool', () => {
    expect(teamMemberUsageLine(usage, 'omar', 'en')).toBe('No use of the Team plan this month');
    expect(teamMemberUsageLine(usage, 'nobody', 'en')).toBe('No use of the Team plan this month');
  });
});
