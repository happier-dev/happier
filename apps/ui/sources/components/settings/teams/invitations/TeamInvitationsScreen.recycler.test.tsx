// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDeferred, teamCapabilitiesFixture, teamInvitationRowFixture, teamSummaryFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createWebListDomHarness } from '@/dev/testkit/legend/webListDomHarness';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

installSettingsViewCommonModuleMocks({
    storage: 'real',
    reactNative: () => vi.importActual('react-native-web'),
});
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock();
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
vi.doUnmock('@/sync/domains/state/storage');
const { TeamInvitationsScreen } = await import('./TeamInvitationsScreen');
const list = createWebListDomHarness({ rowSelector: '[data-testid^="team-invitations-row:"]', rowHeight: 100 });
let locks: ReturnType<typeof installWebLockManagerMock>;
beforeEach(() => { locks = installWebLockManagerMock(); });
afterEach(async () => { await harness.reset(); locks.restore(); vi.restoreAllMocks(); });

it('updates the mounted invitation and shows refusal after reloading the same roster', async () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const serverId = await harness.addHome({ name: 'Home', serverUrl: 'https://invitations.test', accountId: 'account-ada', teamsEnabled: true });
    await harness.selectHomes([serverId]);
    harness.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({
        capabilities: teamCapabilitiesFixture({ manageInvitations: true }),
    }) });
    const row = teamInvitationRowFixture({ recipientEmailMask: 's•••@example.com',
        expiresAt: now + 31_536_000_000, lastEmailDelivery: { status: 'failed', attemptedAt: 1 },
    });
    const roster = '/v1/teams/invitations/list';
    const reissue = '/v1/teams/invitations/reissue';
    harness.answer(serverId, roster, { body: { items: [row], nextCursor: null, emailDelivery: 'available', linkDelivery: 'available' } });
    const response = createDeferred<void>();
    harness.answer(serverId, reissue, { status: 403, body: { error: 'team_forbidden' }, respondAfter: response.promise });
    await act(async () => list.root.render(<div id="virtualized-list-host" style={{ height: 400, display: 'flex', flexDirection: 'column' }}>
        <TeamInvitationsScreen serverId={serverId} teamId="team-1" />
    </div>));
    const control = () => list.container.querySelector<HTMLElement>('[data-testid="team-invitations-send-again:invitation-1"]');
    const disabled = () => control()?.getAttribute('aria-disabled') === 'true' || control()?.hasAttribute('disabled');
    await vi.waitFor(async () => {
        await list.flush();
        expect(control(), JSON.stringify({
            text: list.container.textContent,
            ids: [...list.container.querySelectorAll('[data-testid]')].map((node) => node.getAttribute('data-testid')).slice(0, 20),
            teamReads: harness.requestsFor('/v1/teams/get').length,
        })).not.toBeNull();
    });
    const first = control();
    const before = harness.requestsFor(roster).length;
    try {
        await act(async () => { control()!.click(); });
        await vi.waitFor(async () => {
            await list.flush();
            expect(harness.requestsFor(reissue)).toHaveLength(1);
        });
        expect(disabled()).toBe(true);
    } finally { await act(async () => response.resolve()); }
    await vi.waitFor(() => expect(harness.requestsFor(roster).length).toBeGreaterThan(before));
    expect(control()).toBe(first);
    expect(disabled()).toBe(false);
    await vi.waitFor(() => expect(list.container.textContent).toContain('teams.errors.forbidden'));
    await act(async () => { control()!.click(); });
    await vi.waitFor(() => expect(harness.requestsFor(reissue)).toHaveLength(2));
});
