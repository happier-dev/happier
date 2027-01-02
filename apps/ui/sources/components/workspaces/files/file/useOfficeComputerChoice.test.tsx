import { DOCUMENT_PREVIEWS_PLUGIN_ID } from '@happier-dev/plugins-document-previews/action-ids';
import { act } from 'react-test-renderer';
import { expect, it, onTestFinished } from 'vitest';

import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { recordMachineRequestFailed, recordMachineRequestSucceeded } from '@/sync/domains/machines/reachability/machineReachability';
import { replacePluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';

import { useOfficeComputerChoice } from './useOfficeComputerChoice';

it('offers the computers that are on, never the one that is off or another Account\'s', async () => {
    const network = await installSessionOpsNetworkBoundary();
    onTestFinished(() => network.dispose());
    const { id: serverId } = await network.addHome('https://office-choice.test', 'account-a');
    const scope = { serverId, accountId: 'account-a' };
    const activeAt = Date.now();
    await publishMachineInventoryForTest(scope, [
        createMachineFixture({ id: 'away', activeAt }),
        createMachineFixture({ id: 'laptop', activeAt }),
        createMachineFixture({ id: 'desktop', activeAt }),
        createMachineFixture({ id: 'offline', active: false, activeAt: 0 }),
    ]);
    const hook = await renderHook(({ accountId }: { accountId: string | null }) =>
        useOfficeComputerChoice({ scope: accountId ? { serverId, accountId } : null, away: 'away' }),
    { initialProps: { accountId: 'account-a' as string | null } });
    try {
        await waitForHomeGovernance(() => expect(hook.getCurrent().map(computer => computer.machineId).sort())
            .toEqual(['desktop', 'laptop']));
        await hook.rerender({ accountId: null });
        expect(hook.getCurrent()).toEqual([]);
    } finally { await hook.unmount(); }
});

it('offers a computer that comes on, or answers again, while the file is open', async () => {
    const network = await installSessionOpsNetworkBoundary();
    onTestFinished(() => network.dispose());
    const { id: serverId } = await network.addHome('https://office-choice-later.test', 'account-a');
    const scope = { serverId, accountId: 'account-a' };
    await publishMachineInventoryForTest(scope, [createMachineFixture({ id: 'away', activeAt: Date.now() }),
        createMachineFixture({ id: 'later', active: false, activeAt: 0 })]);
    const hook = await renderHook(() => useOfficeComputerChoice({ scope, away: 'away' }));
    const offered = () => hook.getCurrent().map(computer => computer.machineId);
    try {
        expect(offered()).toEqual([]);
        const { storage } = await import('@/sync/domains/state/storageStore');
        const comesOn = [{ id: 'later', active: true, activeAt: Date.now() }];
        await act(async () => storage.getState().applyMachineActivityUpdates(comesOn, { sourceServerId: serverId, sourceAccountId: 'account-a' }));
        expect(offered()).toEqual(['later']);
        await act(async () => recordMachineRequestFailed({ ...scope, machineId: 'later' }));
        expect(offered()).toEqual([]);
        await act(async () => recordMachineRequestSucceeded({ ...scope, machineId: 'later' }));
        expect(offered()).toEqual(['later']);
    } finally { await hook.unmount(); }
});

it('leaves out a computer where Office files are switched off, and offers it once they are on', async () => {
    const network = await installSessionOpsNetworkBoundary();
    onTestFinished(() => network.dispose());
    const { id: serverId } = await network.addHome('https://office-choice-off.test', 'account-a');
    const scope = { serverId, accountId: 'account-a' };
    const activeAt = Date.now();
    await publishMachineInventoryForTest(scope, ['away', 'laptop', 'desktop'].map(id => createMachineFixture({ id, activeAt })));
    // The desktop has reported nothing about this plugin, so it stays a choice.
    const report = (enabled: boolean) => {
        const materializations = [{ serverIdentityId: 'home', machineId: 'laptop', materializationId: 'previews', pluginId: DOCUMENT_PREVIEWS_PLUGIN_ID,
            version: '1.0.0', sourceClass: 'bundledFirstParty' as const, portableRelease: false, uiArtifacts: [], enabled,
            trustState: enabled ? 'trusted' as const : 'untrusted' as const, observedAt: activeAt }];
        replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: enabled ? 2 : 1, intentReads: [], materializations,
            snapshots: [{ serverIdentityId: 'home', machineId: 'laptop', materializations }] } });
    };
    await act(async () => report(false));
    const hook = await renderHook(() => useOfficeComputerChoice({ scope, away: 'away' }));
    const offered = () => hook.getCurrent().map(computer => computer.machineId).sort();
    try {
        await waitForHomeGovernance(() => expect(offered()).toEqual(['desktop']));
        await act(async () => report(true));
        expect(offered()).toEqual(['desktop', 'laptop']);
    } finally { await hook.unmount(); }
});

it.each([
    { alternative: 'full', ownOnly: true, preferredMachineId: undefined, expected: ['b-alternative', 'a-restricted'] },
    { alternative: 'unknown', ownOnly: true, preferredMachineId: undefined, expected: ['b-alternative', 'a-restricted'] },
    { alternative: 'none', ownOnly: true, preferredMachineId: undefined, expected: ['a-restricted'] },
    { alternative: 'full', ownOnly: false, preferredMachineId: undefined, expected: ['a-restricted', 'b-alternative'] },
    { alternative: 'full', ownOnly: true, preferredMachineId: 'a-restricted', expected: ['b-alternative', 'a-restricted'] },
] as const)('offers $expected with a $alternative alternative, ownOnly=$ownOnly, maker=$preferredMachineId', async ({
    alternative, ownOnly, preferredMachineId, expected,
}) => {
    const network = await installSessionOpsNetworkBoundary();
    onTestFinished(() => network.dispose());
    const { id: serverId } = await network.addHome('https://office-choice-access.test', 'account-a');
    const scope = { serverId, accountId: 'account-a' };
    const activeAt = Date.now();
    await publishMachineInventoryForTest(scope, [
        createMachineFixture({ id: 'a-restricted', accessClass: 'restricted', activeAt }),
        ...(alternative === 'none' ? [] : [createMachineFixture({
            id: 'b-alternative', activeAt,
            ...(alternative === 'full' ? { accessClass: 'full' } : {}),
        })]),
    ]);
    const options = { scope, ownOnly, preferredMachineId };
    const hook = await renderHook(() => useOfficeComputerChoice(options));
    try {
        expect(hook.getCurrent().map(computer => computer.machineId)).toEqual(expected);
    } finally { await hook.unmount(); }
});
