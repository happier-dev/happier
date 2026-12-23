import { afterEach, expect, it } from 'vitest';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { captureLazyActionAccountContext } from './actionAccountContext';
import { createUiManagedMachineWakeReads } from './managedMachineWakePreparation';

afterEach(async () => { await standardCleanup(); });

it.each(['Machine', 'managed Machine'] as const)('names the unreachable Home when a wake cannot read its %s', async read => {
    let offline = false;
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://offline-wake.test',
        serverIdentityId: 'srv_offline_wake', accountId: 'wake-owner' }], route: () => {
            // What the browser's fetch rejects with once the network is gone.
            if (offline) throw new TypeError('Failed to fetch');
            return undefined;
        } });
    const account = await captureLazyActionAccountContext(homes.homes.a!.id);
    try {
        offline = true;
        // The supervisor's boundary snapshot, as the App holds it once it knows it is offline.
        storage.getState().setEndpointConnectivity({ status: 'offline', reason: null, attempt: 0,
            nextRetryAt: null, lastConnectedAt: null, lastDisconnectedAt: null, lastErrorMessage: null });
        const reads = createUiManagedMachineWakeReads(account);
        const result = read === 'Machine' ? await reads.readMachineTarget('machine-1', {})
            : await reads.readManagedMachine({ homeId: 'srv_offline_wake', managedId: 'managed-1' }, {});
        expect(result).toMatchObject({ ok: false, errorCode: 'server_unreachable' });
    } finally { account.dispose(); await homes.dispose(); }
});
