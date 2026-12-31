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
import { t } from '@/text';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';

import { ScheduleSpendingLimit, type ScheduleLimit } from './ScheduleSpendingLimit';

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

it('says what the saved schedule used this month, read once per Options open', async () => {
    const path = '/v3/automations/workflow/triggers/selected/spending-usage';
    let answer: () => Response = () => Response.json({ amount: { units: '2140000', scale: 0 }, bound: 'at_least' });
    homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://schedule-usage.test', accountId: 'owner' }],
        route: request => request.path === path ? answer() : undefined });
    const usageRequests = () => homes!.requests.filter(request => request.path.endsWith('/spending-usage'));
    const savedLimit = { basis: 'tokens', unit: 'total_tokens', amount: '4000000', response: 'pause',
        period: { kind: 'month', timeZoneOffsetMinutes: 840 } } satisfies ScheduleLimit;
    const when = { kind: 'schedule', schedule: { repeat: 'daily', hour: 9, minute: 0, day: 1 },
        expression: '0 9 * * *', timezone: null } as const;
    const rows = (limit: ScheduleLimit | null) => <>
        <ScheduleSpendingLimit testID="selected" when={when} limit={limit} onChange={vi.fn()}
            usageSource={{ automationId: 'workflow', triggerId: 'selected', savedLimit }} />
        <ScheduleSpendingLimit testID="sibling" when={when} limit={savedLimit} onChange={vi.fn()}
            usageSource={{ automationId: 'workflow', triggerId: 'sibling', savedLimit }} />
    </>;
    // The amount is moved and not saved yet: what was used compares with the one on screen.
    const screen = await renderScreen(rows({ ...savedLimit, amount: '5000000' }));
    const said = () => screen.findByTestId('selected-limit-used')?.props.children;
    expect(usageRequests()).toHaveLength(0);
    await screen.pressByTestIdAsync('selected.options');
    const of = t('stayInCharge.usedOf', { used: '2.14 million', limit: '5 million' });
    await waitForHomeGovernance(() => expect(said()).toBe(t('stayInCharge.limitUsedAtLeast', { amount: t('stayInCharge.limitUsedTokens', { amount: of }) })));
    expect(usageRequests()).toHaveLength(1);
    expect(usageRequests()[0]).toMatchObject({ accountId: 'owner', method: 'GET', path });
    expect(Object.fromEntries(usageRequests()[0]!.url.searchParams)).toEqual({ basis: 'tokens', timeZoneOffsetMinutes: '840' });

    // Closed and opened again reads again; an answer that doesn't come is said, never shown as nothing used.
    answer = () => new Response('', { status: 503 });
    await screen.pressByTestIdAsync('selected.options');
    expect(usageRequests()).toHaveLength(1);
    await screen.pressByTestIdAsync('selected.options');
    await waitForHomeGovernance(() => expect(said()).toBe(t('stayInCharge.limitUsedUnread')));

    // An amount that may not be exact says itself what that means, so the general sentence isn't said a second time.
    const notCounted = t('stayInCharge.limitMonthlyNotCounted');
    expect(screen.getTextContent()).toContain(notCounted);
    answer = () => Response.json({ amount: { units: '2140000', scale: 0 }, bound: 'partial' });
    await screen.pressByTestIdAsync('selected.options');
    await screen.pressByTestIdAsync('selected.options');
    await waitForHomeGovernance(() => expect(said()).toBe(t('stayInCharge.limitUsedPartial', { amount: t('stayInCharge.limitUsedTokens', { amount: of }) })));
    expect(screen.findByTestId('selected-limit-not-counted')).toBeNull();

    // Tokens say nothing about a limit in money.
    await screen.update(rows({ ...savedLimit, basis: 'money_billed', unit: 'cost_usd', amount: '5' }));
    expect(screen.findByTestId('selected-limit-used')).toBeNull();
});
