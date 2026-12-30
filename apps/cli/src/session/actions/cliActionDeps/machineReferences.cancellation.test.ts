import axios from 'axios';
import { expect, it } from 'vitest';

import { managedMachineActionEndpointPathV1, ManagedGetOutputV1Schema, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';

import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createCliManagedMachineReferences } from './machineReferences';

it('cancels the pending automation request and starts no later census page', async () => {
    const home = 'http://127.0.0.1:49123';
    const credentials = { token: 'fixture', encryption: null };
    const machineRead = ManagedGetOutputV1Schema.parse({
        id: 'managed', homeId: 'srv_home', custodianAccountId: 'owner',
        controller: { machineId: 'controller', installationId: 'installation' },
        launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
        allocation: 'bound', creationState: 'active',
        resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
        enrolledMachineId: 'guest', desired: 'start', desiredWhen: 'now', intentRevision: 1,
        retention: { kind: 'unused', afterMs: 60_000, effect: 'delete' }, wakeOnAcceptedMessage: false,
    });
    const machine = unwrapManagedMachineReadV1(machineRead);
    const readReferences = createCliManagedMachineReferences({ credentials }, {
        machineReferenceServerUrl: home,
        projectHomeId: machine.homeId,
        projectAccountAdmission: async () => null,
        roleArtifactStore: createCredentialedAccountArtifactStore(credentials),
    });
    const controller = new AbortController();
    const reason = new Error('Census cancelled');
    const pageStarted = Promise.withResolvers<void>();
    const finishPage = Promise.withResolvers<void>();
    const requestedPages: (string | null)[] = [];
    let requestAborted = false;
    const originalAdapter = axios.defaults.adapter;
    // Replace the Home HTTP transport. The CLI request, pagination and census all remain real.
    axios.defaults.adapter = async config => {
        const url = new URL(config.url ?? '', home);
        const response = { status: 200, statusText: 'OK', headers: {}, config };
        if (url.pathname === managedMachineActionEndpointPathV1('machines.managed.get')) return { ...response, data: machineRead };
        if (url.pathname !== '/v3/automations') return { ...response, status: 404, data: {} };
        const cursor = url.searchParams.get('cursor');
        requestedPages.push(cursor);
        if (cursor === null) {
            const onAbort = () => {
                requestAborted = true;
                finishPage.reject(reason);
            };
            config.signal?.addEventListener?.('abort', onAbort, { once: true });
            pageStarted.resolve();
            try {
                await finishPage.promise;
            } finally {
                config.signal?.removeEventListener?.('abort', onAbort);
            }
        }
        return { ...response, data: { automations: [], nextCursor: cursor === null ? 'following-page' : null } };
    };
    const result = readReferences({
        input: { homeId: machine.homeId, managedId: machine.id },
        context: { surface: 'cli' },
        signal: controller.signal,
    });
    const observed = result.then(value => value, (error: unknown) => error);
    try {
        expect(await Promise.race([pageStarted.promise, observed])).toBeUndefined();
        controller.abort(reason);
        expect(requestAborted).toBe(true);
        expect(await observed).toBe(reason);
        expect(requestedPages).toEqual([null]);
    } finally {
        finishPage.resolve();
        await observed;
        axios.defaults.adapter = originalAdapter;
    }
});
