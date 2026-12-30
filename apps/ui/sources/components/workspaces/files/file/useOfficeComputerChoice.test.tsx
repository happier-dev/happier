import { expect, it, onTestFinished } from 'vitest';

import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { renderHook } from '@/dev/testkit/hooks/renderHook';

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
