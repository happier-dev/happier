import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';

vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/serverAccountConnectionHarness'))
    .createSocketIoClientBoundary(importOriginal));

import {
    getActiveServerSnapshot,
    listServerProfiles,
    resolveSavedServerProfileByUrl,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';

import { resolveHomeDisplayNameForRelayUrl as readHomeNameForRelay } from '@/components/settings/server/homeDisplayName';

import { openHomeFromTrayRow } from './trayHome';
import { getAppliedActiveServerId, getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/connectionManager';

await initializeAuthRouteRuntimeForTests();

/** Seeds the saved Homes at the persistence boundary (the test MMKV), the only way two can share an address. */
async function seedSavedHomes(servers: Record<string, ServerProfile>, activeServerId: string) {
    await seedPersistedHomeProfilesForTests({ profiles: Object.values(servers), activeServerId });
}

const home = (id: string, serverUrl: string, extra: Partial<ServerProfile> = {}): ServerProfile =>
    ({ id, name: id, serverUrl, createdAt: 1, updatedAt: 1, lastUsedAt: 1, ...extra });

const homeUrl = 'https://home.example.test';
const entered = 'https://saved.example.test';
const relay = 'https://relay.example.test';
const identity = 'srv_same_home';

const descriptor = (serverIdentityId: string, canonicalServerUrl: string, address: string) => ({
    v: 1 as const,
    homeServerIdentityId: serverIdentityId,
    canonicalServerUrl,
    revision: 1,
    endpoints: [{ kind: 'https' as const, url: address }],
});

const savedHome = () => home(identity, entered, {
    serverIdentityId: identity,
    canonicalServerUrl: entered,
    homeConnectionDescriptor: descriptor(identity, entered, relay),
});

function serveHome(address: string, serverIdentityId: string, canonicalServerUrl = address, onRequest?: (url: URL) => void) {
    setRuntimeFetch(async (input) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        onRequest?.(url);
        if (url.origin !== address) throw new TypeError('Failed to fetch');
        if (url.pathname === '/health' || url.pathname === '/v1/auth/ping') return Response.json({ ok: true });
        if (url.pathname !== '/v1/features') return new Response(null, { status: 404 });
        return Response.json({
            ...createRootLayoutFeaturesResponse({ capabilities: {
                serverIdentity: { serverIdentityId },
                server: { canonicalServerUrl },
            } }),
            homeConnectionDescriptor: descriptor(serverIdentityId, canonicalServerUrl, address),
        });
    });
}

describe('openHomeFromTrayRow', () => {
    const refreshAuth = vi.fn(async () => {});

    beforeEach(() => {
        refreshAuth.mockClear();
        setRuntimeFetch(async () => { throw new TypeError('Failed to fetch'); });
    });

    afterEach(resetRuntimeFetch);

    it.each(['reachable', 'offline'] as const)('switches to the exact saved address without probing before focus when the Home is %s', async (availability) => {
        const address = 'https://work.example.test';
        await seedSavedHomes({ home: home('home', homeUrl), work: home('work', address) }, 'home');
        const requestsBeforeSwitch: string[] = [];
        const recordRequest = (url: URL) => {
            if (getActiveServerSnapshot().serverId !== 'work') requestsBeforeSwitch.push(url.href);
        };
        if (availability === 'reachable') {
            serveHome(address, 'srv_work', address, recordRequest);
        } else {
            setRuntimeFetch(async (input) => {
                recordRequest(new URL(input instanceof Request ? input.url : String(input)));
                throw new TypeError('Failed to fetch');
            });
        }

        await expect(openHomeFromTrayRow(`${address}/`, refreshAuth)).resolves.toBe('opened');

        expect(requestsBeforeSwitch).toEqual([]);
        expect(getActiveServerSnapshot().serverId).toBe('work');
        expect(getAppliedActiveServerId()).toBe('work');
        expect(refreshAuth).toHaveBeenCalled();
        expect(readHomeNameForRelay(address)).toBe('work');
    });

    it('registers a reachable new Home with its identity before switching', async () => {
        const address = 'https://new.example.test';
        const identity = 'srv_new_home';
        await seedSavedHomes({ home: home('home', homeUrl) }, 'home');
        serveHome(address, identity);

        await expect(openHomeFromTrayRow(address, refreshAuth)).resolves.toBe('opened');

        const saved = listServerProfiles().find((profile) => profile.serverUrl === address);
        expect(saved).toMatchObject({ serverIdentityId: identity });
        expect(getAppliedActiveServerId()).toBe(identity);
    });

    it('registers and opens an unsaved Home while its address is offline', async () => {
        const address = 'https://offline.example.test';
        await seedSavedHomes({ home: home('home', homeUrl) }, 'home');

        await expect(openHomeFromTrayRow(address, refreshAuth)).resolves.toBe('opened');

        const saved = listServerProfiles().find((profile) => profile.serverUrl === address);
        expect(saved).toMatchObject({ serverUrl: address, source: 'url' });
        expect(saved?.serverIdentityId).toBeFalsy();
        expect(getActiveServerSnapshot().serverId).toBe(saved?.id);
    });

    it('opens the saved Home and reads through its second address when only that address answers', async () => {
        await seedSavedHomes({ home: home('home', homeUrl), [identity]: savedHome() }, 'home');
        serveHome(relay, identity, entered);

        await expect(openHomeFromTrayRow(relay, refreshAuth)).resolves.toBe('opened');

        const selected = getActiveServerSnapshot();
        const features = await getServerFeaturesSnapshot({ serverId: selected.serverId, force: true });
        expect(features).toMatchObject({ status: 'ready' });
        expect(selected.serverId).toBe(identity);
        expect(getAppliedActiveServerId()).toBe(identity);
        expect(listServerProfiles()).toHaveLength(2);
        expect(listServerProfiles().find((profile) => profile.id === identity)).toMatchObject({
            serverIdentityId: identity,
            serverUrl: entered,
            homeConnectionDescriptor: savedHome().homeConnectionDescriptor,
        });
    });

    it('opens the saved Home at its saved address when its announced endpoint offers a new main address', async () => {
        await seedSavedHomes({ home: home('home', homeUrl), [identity]: savedHome() }, 'home');
        serveHome(relay, identity, 'https://new-main.example.test');

        await expect(openHomeFromTrayRow(relay, refreshAuth)).resolves.toBe('opened');

        expect(getActiveServerSnapshot()).toMatchObject({ serverId: identity, serverUrl: entered });
        expect(getAppliedActiveServerId()).toBe(identity);
        expect(listServerProfiles()).toHaveLength(2);
        expect(listServerProfiles().find((profile) => profile.id === identity)).toMatchObject({
            serverIdentityId: identity,
            serverUrl: entered,
            canonicalServerUrl: entered,
            homeConnectionDescriptor: savedHome().homeConnectionDescriptor,
        });
        expect(listServerProfiles().find((profile) => profile.id === identity)?.addressSelection).toBeUndefined();
    });

    it('returns the chooser outcome when admission declines a new address claiming a saved Home', async () => {
        const unlistedAddress = 'https://unlisted.example.test';
        await seedSavedHomes({ home: home('home', homeUrl), [identity]: savedHome() }, 'home');
        const before = listServerProfiles();
        serveHome(unlistedAddress, identity, entered);

        await expect(openHomeFromTrayRow(unlistedAddress, refreshAuth)).resolves.toBe('ambiguous');

        expect(listServerProfiles()).toEqual(before);
        expect(getActiveServerSnapshot().serverId).toBe('home');
        expect(refreshAuth).not.toHaveBeenCalled();
    });

    it('refuses a second address that answers as a different Home before saving or switching', async () => {
        await seedSavedHomes({ home: home('home', homeUrl), [identity]: savedHome() }, 'home');
        const before = listServerProfiles();
        serveHome(relay, 'srv_different_home');

        await expect(openHomeFromTrayRow(relay, refreshAuth)).resolves.toMatchObject({ kind: 'identity_mismatch' });

        expect(listServerProfiles()).toEqual(before);
        expect(getActiveServerSnapshot().serverId).toBe('home');
        expect(refreshAuth).not.toHaveBeenCalled();
    });

    it('opens the exact saved entry when an older tray Open already saved a second entry at the relay', async () => {
        await seedSavedHomes({ home: home('home', homeUrl), [identity]: savedHome(), duplicate: home('duplicate', relay) }, 'home');
        const original = listServerProfiles().find((profile) => profile.id === identity);

        await expect(openHomeFromTrayRow(relay, refreshAuth)).resolves.toBe('opened');

        expect(getActiveServerSnapshot().serverId).toBe('duplicate');
        expect(listServerProfiles()).toHaveLength(3);
        expect(listServerProfiles().find((profile) => profile.id === identity)).toEqual(original);
        expect(listServerProfiles().find((profile) => profile.id === 'duplicate')?.serverIdentityId).toBeFalsy();
    });

    it('does not open a Home when two saved Homes announce the same endpoint', async () => {
        const otherIdentity = 'srv_other_home';
        const otherAddress = 'https://other.example.test';
        await seedSavedHomes({
            home: home('home', homeUrl),
            [identity]: savedHome(),
            [otherIdentity]: home(otherIdentity, otherAddress, {
                serverIdentityId: otherIdentity,
                homeConnectionDescriptor: descriptor(otherIdentity, otherAddress, relay),
            }),
        }, 'home');

        await expect(openHomeFromTrayRow(relay, refreshAuth)).resolves.toBe('ambiguous');

        expect(getActiveServerSnapshot().serverId).toBe('home');
        expect(refreshAuth).not.toHaveBeenCalled();
    });

    it('picks nothing and names nothing when two saved Homes share that address', async () => {
        await seedSavedHomes({
            home: home('home', 'https://home.example.test'),
            first: home('first', 'https://shared.example.test', { serverIdentityId: 'srv_first', canonicalServerUrl: 'https://shared.example.test' }),
            second: home('second', 'https://shared.example.test', { serverIdentityId: 'srv_second', canonicalServerUrl: 'https://shared.example.test' }),
        }, 'home');
        expect(resolveSavedServerProfileByUrl('https://shared.example.test').kind).toBe('ambiguous');
        const applied = getAppliedActiveServerSnapshot();

        await expect(openHomeFromTrayRow('https://shared.example.test', refreshAuth)).resolves.toBe('ambiguous');

        expect(getActiveServerSnapshot().serverId).toBe('home');
        expect(getAppliedActiveServerSnapshot()).toBe(applied);
        expect(readHomeNameForRelay('https://shared.example.test')).toBeNull();
    });
});
