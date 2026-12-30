import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_TEAM_MEMBERSHIP_CAPABILITIES_V1 } from '@happier-dev/protocol/teams';
import { act } from 'react-test-renderer';

import {
  accountDisplayProfileFixture,
  collectRenderedTestIds,
  renderScreen,
  standardCleanup,
  teamCapabilitiesFixture,
  teamMembershipFixture,
  teamSummaryFixture,
} from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installSettingsViewCommonModuleMocks({
  storage: 'real',
  router: async () => ({
    useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
    useNavigation: () => ({ setOptions: vi.fn() }),
    useLocalSearchParams: () => ({}),
  }),
});

const { Platform } = await import('react-native');
vi.mock('@/components/appShell/panes/details/detailsPaneAvailability', () => ({ useDetailsPaneAvailable: () => false }));
vi.mock('@legendapp/list/react-native', async () => {
  const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
  return createLegendListModuleMock({ renderItemLimit: 8 });
});
vi.mock('expo-router/build/react-navigation/native/index', async () => {
  const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
  return createReactNavigationNativeMock();
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');
const { TeamOverviewScreen } = await import('./TeamOverviewScreen');
const { TeamUsageScreen } = await import('./plan/TeamUsageScreen');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');

const SEATS_PATH = '/v1/teams/billing/seats';
const USAGE_PATH = '/v1/teams/usage';
const PORTAL_PATH = '/v1/teams/team-1/billing/portal';
const ROSTER_PATH = '/v1/teams/members/list';

const owner = teamMembershipFixture({ id: 'm-nora', accountId: 'account-nora', role: 'owner', account: accountDisplayProfileFixture('Nora') });
const guest = teamMembershipFixture({
  id: 'm-eva', accountId: 'account-eva', role: 'guest', account: accountDisplayProfileFixture('Eva'),
  capabilities: { ...NO_TEAM_MEMBERSHIP_CAPABILITIES_V1, setRole: true },
});

function seats(overrides: Record<string, unknown> = {}) {
  return {
    freeSeats: 3,
    paidSeats: 6,
    nextBillSeatCount: 5,
    activeMemberCount: 7,
    activeGuestCount: 1,
    monthlyPrice: { amountMinor: 2400, currency: 'usd' },
    checkoutAvailable: true,
    autoApproveSeats: false,
    pendingRequests: [
      { id: 'seat-1', accountId: 'account-jun', requestedRole: 'member', status: 'pending_approval', createdAt: '2026-12-05T09:00:00.000Z', profile: accountDisplayProfileFixture('Jun') },
    ],
    ...overrides,
  };
}

async function home(
  capabilities: Parameters<typeof teamCapabilitiesFixture>[0],
  paidPlansEnabled = true,
  counts: Parameters<typeof teamSummaryFixture>[0] extends infer O ? O extends { counts?: infer C } ? C : never : never = null,
) {
  const serverId = await harness.addHome({
    name: 'Happier Cloud', serverUrl: 'https://cloud.example', accountId: 'account-nora', teamsEnabled: true, plansEnabled: true, paidPlansEnabled,
  });
  await harness.selectHomes([serverId]);
  harness.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture(capabilities), counts }) });
  harness.answer(serverId, ROSTER_PATH, { body: { items: [owner, guest], nextCursor: null } });
  return serverId;
}

const ids = (screen: Awaited<ReturnType<typeof renderScreen>>) => collectRenderedTestIds(screen.tree.toJSON());
const platformOS = Platform.OS;

beforeEach(async () => {
  resetTeamsSnapshotsForTests();
  resetTeamsDirectoryEngineForTests();
  resetTeamActionClientForTests();
  await harness.reset();
  await harness.selectHomes([]);
  Platform.OS = 'web';
});
afterEach(() => {
  Platform.OS = platformOS;
  standardCleanup();
});

describe('Team overview on a Home that sells plans', () => {
  it.each(['web', 'ios', 'android'] as const)('shows a waiting seat and plan usage on %s, with Review reserved for web', async (platform) => {
    Platform.OS = platform;
    const serverId = await home({ viewRoster: true, manageMembers: true, manageOwners: true });
    harness.answer(serverId, SEATS_PATH, { body: seats() });
    harness.answer(serverId, USAGE_PATH, { body: {
      quota: { period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z',
        meters: [{ metric: 'voice_seconds', used: 3200, baseLimit: 3600, granted: 0, limit: 3600, remaining: 400 }] },
      members: [],
    } });
    const screen = await renderScreen(<AppPaneProvider><TeamOverviewScreen serverId={serverId} teamId="team-1" /></AppPaneProvider>);

    await vi.waitFor(() => expect(ids(screen)).toContain('team-overview-attention-seat:seat-1'));
    expect(ids(screen)).toEqual(expect.arrayContaining(['team-overview-plan-seats', 'team-overview-usage']));
    const text = JSON.stringify(screen.tree.toJSON());
    if (platform === 'web') {
      expect(ids(screen)).toContain('team-overview-attention-seat-review:seat-1');
      expect(text).toContain('teams.billing.overviewSeats(count=6,total=$120)');
      expect(text).toContain('teams.billing.attentionBody(role=teams.billing.asMember,price=$24)');
    } else {
      expect(ids(screen)).not.toContain('team-overview-attention-seat-review:seat-1');
      expect(text).not.toContain('$120');
    }
    expect(text).toContain('teams.usage.overviewNear');
    expect(ids(screen)).not.toContain('team-overview-usage-notice');
    await screen.unmount();
  });

  it('shows a pending request without a monthly increase when a prepaid seat is available', async () => {
    const serverId = await home({ viewRoster: true, manageMembers: true, manageOwners: true });
    harness.answer(serverId, SEATS_PATH, { body: seats({
      activeMemberCount: 6, nextBillSeatCount: undefined, nextSeatDueNowMinor: 0, nextSeatBuysSeat: false,
    }) });
    const screen = await renderScreen(<AppPaneProvider><TeamOverviewScreen serverId={serverId} teamId="team-1" /></AppPaneProvider>);

    await vi.waitFor(() => expect(ids(screen)).toContain('team-overview-attention-seat:seat-1'));
    expect(screen.getTextContent()).toContain('teams.billing.attentionBody(role=teams.billing.asMember,price=null)');
    await screen.unmount();
  });

  it.each(['web', 'ios'] as const)('tells the owner on %s that the last payment failed, with the billing portal on the web', async (platform) => {
    Platform.OS = platform;
    const serverId = await home({ viewRoster: true, manageMembers: true, manageOwners: true });
    const billingActions = { portalAvailable: true, cancellationAvailable: true, cancellationPending: false, cancellationScheduled: false, paymentOverdue: true };
    harness.answer(serverId, SEATS_PATH, { body: seats({ pendingRequests: [], billingActions }) });
    harness.answer(serverId, PORTAL_PATH, { status: 502, body: { error: 'provider_unavailable' } });
    const screen = await renderScreen(<AppPaneProvider><TeamOverviewScreen serverId={serverId} teamId="team-1" /></AppPaneProvider>);

    await vi.waitFor(() => expect(ids(screen)).toContain('team-overview-attention-payment'));
    expect(screen.getTextContent()).toContain('teams.billing.paymentOverdueTitle');
    if (platform === 'web') {
      await screen.pressByTestIdAsync('team-overview-attention-payment-portal');
      await vi.waitFor(() => expect(harness.requestsFor(PORTAL_PATH)).toHaveLength(1));
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('teams.billing.portalFailed'));
    } else {
      expect(ids(screen)).not.toContain('team-overview-attention-payment-portal');
    }
    await screen.unmount();
  });

  it('keeps Seats and Usage on a Team that is still being set up (lab ts2Overview-A)', async () => {
    const serverId = await home(
      { viewRoster: true, manageMembers: true, manageOwners: true, manageInvitations: true },
      true,
      { members: 1, suspendedMembers: 0, groups: 0, waitingInvitations: 0 },
    );
    harness.answer(serverId, SEATS_PATH, { body: seats({ paidSeats: 0, pendingRequests: [] }) });
    harness.answer(serverId, USAGE_PATH, { body: {
      quota: { period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z', meters: [] }, members: [],
    } });
    const screen = await renderScreen(<AppPaneProvider><TeamOverviewScreen serverId={serverId} teamId="team-1" /></AppPaneProvider>);

    await vi.waitFor(() => expect(harness.requestsFor(USAGE_PATH)).toHaveLength(1));
    expect(ids(screen)).toEqual(expect.arrayContaining(['team-overview-plan-seats', 'team-overview-usage']));
    await screen.unmount();
  });

  it('reads no seats or use for a member, and tells them admins can see their plan use', async () => {
    const serverId = await home({ viewRoster: true });
    const screen = await renderScreen(<AppPaneProvider><TeamOverviewScreen serverId={serverId} teamId="team-1" /></AppPaneProvider>);

    await vi.waitFor(() => expect(ids(screen)).toContain('team-overview-usage-notice'));
    expect(ids(screen)).not.toContain('team-overview-plan-seats');
    expect(ids(screen)).not.toContain('team-overview-usage');
    expect(harness.requestsFor(SEATS_PATH)).toHaveLength(0);
    expect(harness.requestsFor(USAGE_PATH)).toHaveLength(0);
    await screen.unmount();
  });

  it('keeps Usage and skips Seats on a Home that only shows plan limits', async () => {
    const serverId = await home({ viewRoster: true, manageMembers: true, manageOwners: true }, false);
    harness.answer(serverId, USAGE_PATH, { body: {
      quota: { period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z', meters: [] }, members: [],
    } });
    const screen = await renderScreen(<AppPaneProvider><TeamOverviewScreen serverId={serverId} teamId="team-1" /></AppPaneProvider>);

    await vi.waitFor(() => expect(harness.requestsFor(USAGE_PATH)).toHaveLength(1));
    expect(ids(screen)).toContain('team-overview-usage');
    expect(ids(screen)).not.toContain('team-overview-plan-seats');
    expect(harness.requestsFor(SEATS_PATH)).toHaveLength(0);
    await screen.unmount();
  });

  it('shows the hours on the Team’s own providers apart from the plan’s, most first', async () => {
    const serverId = await home({ viewRoster: true, manageMembers: true, manageOwners: true });
    harness.answer(serverId, ROSTER_PATH, { body: { items: [owner, guest], nextCursor: null } });
    harness.answer(serverId, USAGE_PATH, { body: {
      quota: { period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z', meters: [] },
      members: [{ accountId: 'account-nora', meters: [], teamProviderStandardHoursThisMonth: 4 }, { accountId: 'account-eva', meters: [], teamProviderStandardHoursThisMonth: 31.5 }],
    } });
    const screen = await renderScreen(<AppPaneProvider><TeamUsageScreen serverId={serverId} teamId="team-1" /></AppPaneProvider>);

    await vi.waitFor(() => expect(ids(screen)).toContain('team-usage-provider-hours'));
    const said = screen.getTextContent();
    expect(said.indexOf('cloudComputers.hours(hours=31.5)')).toBeGreaterThan(-1);
    expect(said.indexOf('cloudComputers.hours(hours=4)')).toBeGreaterThan(said.indexOf('cloudComputers.hours(hours=31.5)'));
    await screen.unmount();
  });

  it('says nobody used the plan yet instead of drawing a header-only By member table', async () => {
    const serverId = await home({ viewRoster: true, manageMembers: true, manageOwners: true });
    harness.answer(serverId, ROSTER_PATH, { body: { items: [owner], nextCursor: null } });
    harness.answer(serverId, USAGE_PATH, { body: {
      quota: { period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z', meters: [] }, members: [],
    } });
    const screen = await renderScreen(<AppPaneProvider><TeamUsageScreen serverId={serverId} teamId="team-1" /></AppPaneProvider>);

    await vi.waitFor(() => expect(ids(screen)).toContain('team-usage-members-empty'));
    expect(ids(screen)).not.toContain('team-usage-table');
    await screen.unmount();
  });
});
