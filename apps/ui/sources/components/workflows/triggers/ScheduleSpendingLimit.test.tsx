import * as React from 'react';
import { NO_TEAM_CAPABILITIES_V1, teamDirectoryQueryKeyV1 } from '@happier-dev/protocol/teams';
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { homeGovernanceProjectionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { applyHomeGovernanceProjection } from '@/sync/store/home/governance/homeGovernanceSnapshots';
import { applyTeamsDirectoryPage } from '@/sync/store/teams/teamsSnapshots';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';

import { ScheduleSpendingLimit } from './ScheduleSpendingLimit';

const push = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push } }).module);

const homeId = 'srv_limit_preset';
let homes: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
afterEach(async () => {
    await standardCleanup();
    await homes?.dispose();
    homes = undefined;
    push.mockReset();
    retireActiveServerAccountScopeLifetime();
    resetRuntimeFetch();
});

it.each([
    ['the Home, for its owner', 'home', true, (home: string) => `/settings/home/${home}/compute`],
    ['the Team, for somebody who manages it', 'team', true, (home: string) => `/settings/teams/${home}/team-1/compute`],
    ['nowhere for a person the Home page turns away', 'home', false, null],
    ['nowhere for a member the Team page turns away', 'team', false, null],
    ['nowhere where the person pays a provider', 'own', true, null],
] as const)('leads from the computer time to the limit of %s', async (_case, payer, manages, route) => {
    const preset = createPlainManagedMachinePresetFixture({ id: 'cloud', homeId, revision: 1, name: 'Cloud', owner: { kind: 'account', accountId: 'owner' },
        launch: { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'Cloud', choices: {} },
        retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' },
        ...(payer === 'own' ? {} : { funding: { kind: 'home' as const, size: 'standard' as const, ...(payer === 'team' ? { teamId: 'team-1' } : {}) } }) });
    homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://limit-preset.test', serverIdentityId: homeId, accountId: 'owner' }],
        route: request => request.path === '/v1/machines/presets/get' ? Response.json({ kind: 'found', preset }) : undefined });
    const serverId = homes.homes.a!.id;
    const scope = { serverId, accountId: 'owner' };
    const projection = homeGovernanceProjectionFixture();
    applyHomeGovernanceProjection({ scope, observedAt: 1, projection: { ...projection, capabilities: { ...projection.capabilities, manageHomeSettings: payer === 'home' && manages } } });
    applyTeamsDirectoryPage({ scope, queryKey: teamDirectoryQueryKeyV1({ v: 1, scope: 'member', archived: 'active' }), observedAt: 1,
        items: [teamSummaryFixture({ capabilities: { ...NO_TEAM_CAPABILITIES_V1, manageMembers: manages } })] });

    const screen = await renderScreen(<ScheduleSpendingLimit testID="limit" limit={null} onChange={vi.fn()}
        placement={{ kind: 'preset', homeId, presetId: 'cloud' }}
        when={{ kind: 'schedule', schedule: { repeat: 'daily', hour: 9, minute: 0, day: 1 }, expression: '0 9 * * *', timezone: null }} />);
    await screen.pressByTestIdAsync('limit.options');
    await waitForHomeGovernance(() => expect(homes!.requests.some(request => request.path === '/v1/machines/presets/get')).toBe(true));
    if (route) {
        await waitForHomeGovernance(() => expect(screen.findByTestId('limit.fact-computer-time-link')).not.toBeNull());
        await screen.pressByTestIdAsync('limit.fact-computer-time-link');
        expect(JSON.stringify(push.mock.calls[0])).toContain(route(encodeURIComponent(serverId)));
    } else {
        // The preset's answer settles within this; the cases above show it brings the link where one belongs.
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
        expect(screen.findByTestId('limit.fact-computer-time')).not.toBeNull();
        expect(screen.findByTestId('limit.fact-computer-time-link')).toBeNull();
    }
});
