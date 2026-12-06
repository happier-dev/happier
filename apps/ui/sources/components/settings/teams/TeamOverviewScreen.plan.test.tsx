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
vi.mock('@react-navigation/native', async () => {
  const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
  return createReactNavigationNativeMock();
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');
const { TeamOverviewScreen } = await import('./TeamOverviewScreen');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');

const SEATS_PATH = '/v1/teams/billing/seats';
const USAGE_PATH = '/v1/teams/usage';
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
    members: [
      { accountId: 'account-nora', profile: accountDisplayProfileFixture('Nora') },
      { accountId: 'account-eva', profile: accountDisplayProfileFixture('Eva') },
    ],
    monthlyPrice: { amountMinor: 2400, currency: 'usd' },
    checkoutAvailable: true,
    autoApproveSeats: false,
    pendingRequests: [
      { id: 'seat-1', accountId: 'account-jun', requestedRole: 'member', status: 'pending_approval', createdAt: '2026-12-05T09:00:00.000Z' },
    ],
    ...overrides,
  };
}

async function home(capabilities: Parameters<typeof teamCapabilitiesFixture>[0]) {
  const serverId = await harness.addHome({
    name: 'Happier Cloud', serverUrl: 'https://cloud.example', accountId: 'account-nora', teamsEnabled: true, plansEnabled: true,
  });
  await harness.selectHomes([serverId]);
  harness.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture(capabilities) }) });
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
  it('gives the billing owner Seats and Usage with their values, and asks them first about a waiting seat', async () => {
    const serverId = await home({ viewRoster: true, manageMembers: true, manageOwners: true });
    harness.answer(serverId, SEATS_PATH, { body: seats() });
    harness.answer(serverId, USAGE_PATH, { body: {
      quota: { period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z',
        meters: [{ metric: 'voice_seconds', used: 3200, baseLimit: 3600, granted: 0, limit: 3600, remaining: 400 }] },
      members: [],
    } });
    const screen = await renderScreen(<AppPaneProvider><TeamOverviewScreen serverId={serverId} teamId="team-1" /></AppPaneProvider>);

    await vi.waitFor(() => expect(ids(screen)).toContain('team-overview-attention-seat-review:seat-1'));
    expect(ids(screen)).toEqual(expect.arrayContaining(['team-overview-plan-seats', 'team-overview-usage']));
    const text = JSON.stringify(screen.tree.toJSON());
    expect(text).toContain('teams.billing.overviewSeats(count=6,total=$144)');
    expect(text).toContain('teams.usage.overviewNear');
    expect(ids(screen)).not.toContain('team-overview-usage-notice');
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
});
