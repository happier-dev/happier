import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { expect, it, vi } from 'vitest';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { createConcurrentCacheNetworkHarness } from '@/dev/testkit/harness/concurrentCacheNetworkHarness';
import { createLightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { createAuthenticatedFakeSocket } from '../../../../../server/sources/app/api/testkit/socketHarness';
import { currentAccountStoredContentCompatibilityHeaders, qualifyCurrentAccountStoredContentSocket } from '../../../../../server/sources/app/api/testkit/accountStoredContentCompatibility';
import { changesRoutes } from '../../../../../server/sources/app/api/routes/changes/changesRoutes';
import { registerAccountProfileRoute } from '../../../../../server/sources/app/api/routes/account/registerAccountProfileRoute';
import { observeMachineAliveFromSocket } from '../../../../../server/sources/app/api/socket/machineUpdateHandler';
import { eventRouter } from '../../../../../server/sources/app/events/connectionEventRouter';
import type { ClientConnection } from '../../../../../server/sources/app/events/eventPayloadTypes';
import { registerManagedMachineRoutes } from '../../../../../server/sources/app/machines/managed/managedRoutes';
import { db } from '../../../../../server/sources/storage/db';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

it('keeps a listening App quiet for unchanged guest presence and reads the real activity edge once', async () => {
    const homeId = `srv_${'d'.repeat(32)}`;
    const database = await createLightSqliteHarness({ tempDirPrefix: 'happier-quiet-managed-guest-', initAuth: true, initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: homeId } });
    const harness = await createConcurrentCacheNetworkHarness('managed-guest-quiet');
    const app = createAuthenticatedTestApp();
    const accountId = harness.homeA.accountId;
    const getPath = '/v1/machines/managed/actions/get';
    const headers = { 'x-test-user-id': accountId, ...currentAccountStoredContentCompatibilityHeaders };
    const activeReads = new Set<Promise<Response>>();
    let connection: ClientConnection | undefined;
    let disposeReader: (() => void) | undefined;
    try {
        await harness.reset();
        await harness.profiles.setServerProfileIdentityForUrl(harness.homeA.serverUrl, homeId);
        await db.account.create({ data: { id: accountId, encryptionMode: 'plain' } });
        const installationId = randomUUID();
        const guest = await db.machine.create({ data: {
            id: randomUUID(), accountId, installationId, active: true,
            metadata: encodePlainMachineStoredContent({ host: 'guest', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/guest', happyHomeDir: '/home/guest/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        } });
        const managed = await db.managedMachine.create({ data: {
            homeId, custodianAccountId: accountId, enrolledMachineId: guest.id, admittedActionRequestId: randomUUID(),
            allocation: 'bound', creationState: 'active', desired: 'start', intentRevision: 1, retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: false, admittedInput: {},
            launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
        } });
        const publisher = createAuthenticatedFakeSocket({ data: { clientType: 'machine-scoped',
            machineId: guest.id, verifiedMachineInstallationId: installationId } });
        qualifyCurrentAccountStoredContentSocket(publisher);
        const report = (managedActivity: { kind: 'busy' } | { kind: 'idle'; since: number }, managedActivityChanged?: true) =>
            observeMachineAliveFromSocket({ userId: accountId, socket: publisher as unknown as Socket,
                timestamp: Date.now(), continuingBeat: true, managedActivity, managedActivityChanged });
        await report({ kind: 'busy' });
        changesRoutes(app);
        registerAccountProfileRoute(app);
        registerManagedMachineRoutes(app);
        await app.ready();

        const appGets: number[] = [];
        harness.setResponder(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== harness.homeA.serverUrl || !['/v2/changes', '/v2/cursor', '/v1/account/profile', getPath].includes(url.pathname)) {
                return null;
            }
            const read = (async () => {
                const requestHeaders = new Headers(init?.headers);
                const response = await app.inject({ method: url.pathname === getPath ? 'POST' : 'GET', url: url.pathname + url.search,
                    headers: { ...Object.fromEntries(requestHeaders), ...headers },
                    ...(url.pathname === getPath && typeof init?.body === 'string' ? { payload: init.body } : {}) });
                if (url.pathname === getPath) appGets.push(response.statusCode);
                return new Response(response.body || null, { status: response.statusCode, headers: response.headers as Record<string, string> });
            })();
            activeReads.add(read);
            try { return await read; } finally { activeReads.delete(read); }
        });
        await harness.startFocused();
        const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
        const sync = getSyncSingleton();
        await sync.resumeSync('socket-reconnect');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { retainManagedMachineInventory } = await import('@/components/settings/machines/managed/useManagedMachineInventory');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('App Account scope did not start');
        const reader = retainManagedMachineInventory(lifetime, () => {}, { managedId: managed.id });
        disposeReader = reader.dispose;
        await vi.waitFor(() => expect(reader.getMachine(managed.id)?.id).toBe(managed.id));
        expect(appGets).toEqual([200]);
        harness.httpRequests.length = 0;
        appGets.length = 0;

        let wakes = 0;
        const listener = createAuthenticatedFakeSocket({ data: { authAuthority: 'present_user' }, emit: (_event, payload) => {
            if (payload.body?.t === 'account-change' && payload.body.entityIds?.includes(managed.id)) {
                wakes++;
                harness.socket(harness.homeA).trigger('update', payload);
            }
        } });
        qualifyCurrentAccountStoredContentSocket(listener);
        connection = { connectionType: 'user-scoped', userId: accountId, socket: listener as unknown as Socket };
        eventRouter.addConnection(accountId, connection);
        const seq = async () => (await db.account.findUniqueOrThrow({ where: { id: accountId } })).seq;
        const before = await seq();
        for (let i = 0; i < 8; i++) {
            await report({ kind: 'busy' }, true);
            // Join any App refresh caused by a wake before delivering the next report.
            if (wakes > appGets.length) await vi.waitFor(() => expect(appGets).toHaveLength(wakes));
        }
        const quiet = { marks: await seq() - before, wakes, feedReads: harness.requests('/v2/changes').length, managedReads: appGets.length };
        await report({ kind: 'idle', since: Date.now() }, true);
        await vi.waitFor(() => expect(appGets).toHaveLength(quiet.managedReads + 1));
        expect(appGets.every(status => status === 200)).toBe(true);
        expect({ quiet, changed: { marks: await seq() - before - quiet.marks, wakes: wakes - quiet.wakes,
            feedReads: harness.requests('/v2/changes').length - quiet.feedReads, managedReads: appGets.length - quiet.managedReads } })
            .toEqual({ quiet: { marks: 0, wakes: 0, feedReads: 0, managedReads: 0 },
                changed: { marks: 1, wakes: 1, feedReads: 1, managedReads: 1 } });
    } finally {
        if (connection) eventRouter.removeConnection(accountId, connection);
        disposeReader?.();
        await harness.dispose();
        await Promise.allSettled([...activeReads]);
        await app.close();
        await database.close();
    }
}, 180_000);
