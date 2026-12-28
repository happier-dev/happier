import * as React from 'react';
import { expect, it, vi } from 'vitest';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';

import { act, createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture, createMachineMetadataFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();

it('names the connecting Home beside machines from the Home that answered', async () => {
    await homes.reset();
    const activeUrl = 'https://machines-answered.test';
    const peerUrl = 'https://machines-connecting.test';
    const activeId = await homes.addHome({
        name: 'Answered Home', serverUrl: activeUrl, serverIdentityId: 'srv_machines_answered', accountId: 'alice', currentAccount: true,
    });
    const peerId = await homes.addHome({
        name: 'Connecting Home', serverUrl: peerUrl, serverIdentityId: 'srv_machines_connecting', accountId: 'bob', currentAccount: true,
    });
    const machineRow = (id: string, accountId: string, host: string) => createPlainMachineRowFixture({
        id, accountId, machine: createMachineFixture({ id, metadata: createMachineMetadataFixture({ host }) }),
    });
    homes.answer(activeId, '/v1/machines', { body: [machineRow('desk', 'alice', 'answered-computer')] });
    homes.answer(peerId, '/v1/machines', { body: [machineRow('laptop', 'bob', 'connecting-computer')] });

    const releasePeer = createDeferred<void>();
    const heldRequests = new Set<string>();
    let peerRefusesMachines = true;
    const managedPath = managedMachineActionEndpointPathV1('machines.managed.list');
    for (const homeId of [activeId, peerId]) {
        homes.answer(homeId, `POST ${managedPath}`, { body: { machines: [] } });
    }
    const { AllMachinesIndex } = await import('./AllMachinesIndex');
    const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
    const { getStorage } = await import('@/sync/domains/state/storage');
    const { t } = await import('@/text');
    const connection = await restoreServerAccountForTest({
        serverUrl: activeUrl, accountId: 'alice',
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) },
        additionalRequestOrigins: [peerUrl], configureSocket: configureConnectedServerSocketBoundary,
        request: async (url, init) => {
            const { origin, pathname } = new URL(String(url));
            if (origin === peerUrl && (pathname === '/v1/machines' || pathname === managedPath)) {
                heldRequests.add(pathname);
                await releasePeer.promise;
                if (pathname === '/v1/machines' && peerRefusesMachines) throw new TypeError('Failed to fetch');
            }
            return homes.request(url, init);
        },
    });
    try {
        await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
        expect(getStorage().getState().localSettings.machinesIndexViewV1).toBe('list');
        await homes.selectHomes([activeId, peerId]);
        startConcurrentSessionCacheSync();
        const screen = await renderScreen(<AllMachinesIndex />);
        await vi.waitFor(() => {
            expect(heldRequests.has(managedPath)).toBe(true);
            expect(screen.getTextContent()).toContain('answered-computer');
        });
        const connecting = `Connecting Home · ${t('status.connecting')}`;
        expect(screen.getTextContent()).toContain(connecting);
        expect(screen.findHostByTestId('settings.machines.unreadable.retry')).toBeNull();
        expect(screen.getTextContent()).not.toContain('connecting-computer');

        await act(async () => releasePeer.resolve());
        await vi.waitFor(() => expect(screen.findHostByTestId('settings.machines.unreadable.retry')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('settingsMachines.unreadableTitle', { home: 'Connecting Home' }));
        expect(screen.getTextContent()).toContain('answered-computer');
        expect(screen.getTextContent()).not.toContain(connecting);

        peerRefusesMachines = false;
        await screen.pressByTestIdAsync('settings.machines.unreadable.retry');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('connecting-computer'));
        expect(screen.findHostByTestId('settings.machines.unreadable.retry')).toBeNull();
    } finally {
        peerRefusesMachines = false;
        releasePeer.resolve();
        await standardCleanup();
        stopConcurrentSessionCacheSync();
        await connection.dispose();
    }
});
