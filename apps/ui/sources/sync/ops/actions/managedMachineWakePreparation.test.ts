import { afterEach, expect, it } from 'vitest';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { standardCleanup } from '@/dev/testkit';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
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

it('leaves the decision to the Home when the Machine is no longer on this Account\'s list', async () => {
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://removed-machine.test',
        serverIdentityId: 'srv_removed_machine', accountId: 'guest' }], route: request => request.path === '/v1/machines/read-batch'
            ? createMachineReadBatchResponseFixture(request.body, () => null) : undefined });
    const account = await captureLazyActionAccountContext(homes.homes.a!.id);
    try {
        // Nothing is left to wake, so the prepared Action is sent and the Home answers it.
        expect(await createUiManagedMachineWakeReads(account).readMachineTarget('shared-machine', {}))
            .toEqual({ reachable: false, managedMachineRef: null });
    } finally { account.dispose(); await homes.dispose(); }
});
