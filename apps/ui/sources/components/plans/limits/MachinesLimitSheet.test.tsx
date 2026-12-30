import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { getStorage } from '@/sync/domains/state/storageStore';

// Modal presentation is the platform boundary; the sheet and its Machine actions stay real.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
const { ModalProvider } = await import('@/modal');
const { showMachinesLimitSheet } = await import('./MachinesLimitSheet');

afterEach(() => standardCleanup());

it('offers to replace or remove each computer that holds a place', async () => {
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://machines-limit.test',
        accountId: 'owner', currentAccount: true }], route: () => undefined });
    const serverId = homes.homes.a!.id;
    const store = getStorage();
    const previous = store.getState();
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, ['first', 'second'].map(id =>
        createHydratedPlainMachineFixture({ id, accountId: 'owner', machine: { active: true, activeAt: Date.now(), isShared: false } })));
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    try {
        await act(async () => showMachinesLimitSheet(serverId));
        for (const id of ['first', 'second']) {
            expect(screen.findByTestId(`machines-limit-sheet.replace:${id}`)).not.toBeNull();
            expect(screen.findByTestId(`machines-limit-sheet.remove:${id}`)).not.toBeNull();
        }
    } finally {
        await screen.unmount();
        await homes.dispose();
        store.setState(previous);
    }
});
