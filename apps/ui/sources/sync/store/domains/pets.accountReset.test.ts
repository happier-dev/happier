import { expect, it } from 'vitest';

import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

installDisconnectedServerSocketBoundary();
const { storage } = await import('@/sync/domains/state/storageStore');
const { sync } = await import('@/sync/syncEngine');

it('shows no pet of the previous Account after signing out and keeps the pets stored on this device', async () => {
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://pets-reset.test', serverIdentityId: 'srv_pets-reset' });
    const local = { 'device-pet': { sourceKey: 'device-pet' } } as unknown as ReturnType<typeof storage.getState>['localPetSourcesBySourceKey'];
    const pet = { accountPetId: 'pet-a', displayName: 'Copper' } as unknown as ReturnType<typeof storage.getState>['accountPetsById'][string];
    storage.setState({ accountPetsById: { 'pet-a': pet }, accountPetsStatus: 'ready', localPetSourcesBySourceKey: local });
    try {
        sync.disconnectServer();

        expect(storage.getState().accountPetsById).toEqual({});
        // The next Account's list is still to come: its own pet is waited for, not called missing.
        expect(storage.getState().accountPetsStatus).toBe('pending');
        expect(storage.getState().localPetSourcesBySourceKey).toBe(local);
    } finally {
        await connection.dispose();
    }
});
