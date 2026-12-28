import * as React from 'react';
import { expect, it, vi } from 'vitest';
import { MachineReadBatchRequestV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';

import { renderScreen } from '@/dev/testkit';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();

it('refreshes only the addressed Machine when retrying a checkout on another Home', async () => {
    await homes.reset();
    const activeUrl = 'https://checkout-active.test';
    const checkoutUrl = 'https://checkout-addressed.test';
    const activeServerId = 'srv_checkout_active';
    const checkoutServerId = 'srv_checkout_addressed';
    const activeProfileId = await homes.addHome({
        name: 'Active Home', serverUrl: activeUrl, serverIdentityId: activeServerId, accountId: 'alice', currentAccount: true,
    });
    const checkoutProfileId = await homes.addHome({
        name: 'Checkout Home', serverUrl: checkoutUrl, serverIdentityId: checkoutServerId, accountId: 'bob', currentAccount: true,
    });
    const machineId = 'shared-machine-id';
    const offline = createMachineFixture({ id: machineId, active: false, activeAt: Date.now() - 3 * 60 * 60 * 1000 });
    homes.answer(activeProfileId, '/v1/machines', { body: [createPlainMachineRowFixture({ id: machineId, accountId: 'alice' })] });
    homes.answer(checkoutProfileId, '/v1/machines', { body: [createPlainMachineRowFixture({ id: machineId, accountId: 'bob', machine: offline })] });
    homes.answer(checkoutProfileId, `/v1/machines/${machineId}`, { body: {
        machine: createPlainMachineRowFixture({ id: machineId, accountId: 'bob' }),
    } });

    const { CheckoutReachabilityLine } = await import('./checkoutReachability');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
    const { storage } = await import('@/sync/domains/state/storage');
    const connection = await restoreServerAccountForTest({
        serverUrl: activeUrl, accountId: 'alice',
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) },
        additionalRequestOrigins: [checkoutUrl], configureSocket: configureConnectedServerSocketBoundary,
        request: homes.request,
    });
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true));
        await homes.selectHomes([activeProfileId, checkoutProfileId]);
        startConcurrentSessionCacheSync();
        screen = await renderScreen(<CheckoutReachabilityLine scope={{ serverId: checkoutServerId, machineId }} testID="checkout" />);
        await vi.waitFor(() => expect(screen?.findByTestId('checkout-action')).toBeTruthy());
        expect(getActiveServerSnapshot().serverId).toBe(activeServerId);
        const requestsBeforeRetry = homes.requests.length;

        await screen.pressByTestIdAsync('checkout-action');

        const readRequests = () => homes.requests.slice(requestsBeforeRetry)
            .filter(request => request.path.split('?')[0]?.startsWith('/v1/machines'));
        await vi.waitFor(() => expect(readRequests()).not.toHaveLength(0));
        const reads = readRequests();
        expect(reads.map(request => request.serverUrl)).toEqual([checkoutUrl]);
        expect(MachineReadBatchRequestV1Schema.parse(reads[0]?.input).machineIds).toEqual([machineId]);
        await vi.waitFor(() => expect(storage.getState().machineListByServerId[checkoutServerId]?.find(machine => machine.id === machineId)?.active)
            .toBe(true));
        expect(getActiveServerSnapshot().serverId).toBe(activeServerId);
    } finally {
        await screen?.unmount();
        stopConcurrentSessionCacheSync();
        await connection.dispose();
        await homes.reset();
    }
});
