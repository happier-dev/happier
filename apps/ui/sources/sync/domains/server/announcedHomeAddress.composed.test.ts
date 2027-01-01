import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { startPairingForHome } from '@/auth/pairing/startPairingForHome';
import { parseHomeQrInviteDeepLink } from '@/auth/pairing/pairingUrl';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { getServerFeaturesSnapshot, refreshAuthenticatedServerFeaturesSnapshot, resetServerFeaturesClientForTests, verifyHomeEndpointIdentity } from '@/sync/api/capabilities/serverFeaturesClient';
import { resetServerReachabilitySupervisors } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { resolveServerScopedTransport } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import {
    adoptHomeProfile, captureActiveServerRuntimeTarget, getActiveServerSnapshot, getSavedHomeConnectionAddress, getServerProfileById, reconcileServerProfileHomeConnectionDescriptor,
    publishActiveServerRuntimeOrigin, removeServerProfile, resetServerProfilesRuntimeForTests, setActiveServerId,
} from './serverProfiles';

installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('announced-home-address', { preserveGenerations: true });

const IDENTITY = 'srv_moving_home';
const BEFORE = 'https://home.example.test:9497';
const ANNOUNCED = 'https://home.example.test:10000';
const KEPT = 'https://home.lan.example.test';
const credentials = { token: createAccountTokenForTests('moving-account') };

const LOCAL = 'http://localhost:3005';
const PRIVATE = 'http://home.local:3005';
const descriptorAt = (address: string, revision: number, canonicalServerUrl = address): HomeConnectionDescriptorV1 => ({
    v: 1, homeServerIdentityId: IDENTITY, canonicalServerUrl, revision, endpoints: [{ kind: 'https', url: address }] });

/** Which Home answers at each address. An address that is not listed answers nobody. */
let answering: Record<string, string>;
/** The address the Home currently announces, and the revision it does so with. */
let announced: HomeConnectionDescriptorV1;
/** Holds back the answer of the announced address. */
let held: Promise<void> | null;
let asked: { origin: string; path: string; bearer: boolean }[];
let restoreStorage: () => void;

/** The App reaches the Home over the transport it selects for it, signed in, and observes what the Home announces. */
const connect = () => refreshAuthenticatedServerFeaturesSnapshot({ credentials, serverId: IDENTITY, force: true });
/** The page loads again: only what was saved is left. */
async function reload() {
    await resetServerReachabilitySupervisors();
    resetServerProfilesRuntimeForTests();
    resetServerFeaturesClientForTests();
    asked = [];
}
const questions = () => asked.filter(({ origin, bearer }) => origin === ANNOUNCED && !bearer).length;
const signedInAt = () => [...new Set(asked.filter(({ bearer }) => bearer).map(({ origin }) => origin))];
const address = () => getSavedHomeConnectionAddress({ serverIdentityId: IDENTITY, canonicalServerUrl: getServerProfileById(IDENTITY)!.canonicalServerUrl! });
const settled = () => new Promise((resolve) => setTimeout(resolve, 50));
/** The announced address has been asked, and the answer has been dealt with. */
async function announcedWasAsked() {
    await vi.waitFor(() => expect(asked.some(({ origin }) => origin === ANNOUNCED)).toBe(true));
    await settled();
}

beforeEach(async () => {
    restoreStorage = installLocalStorageMock().restore;
    resetServerFeaturesClientForTests();
    asked = [];
    held = null;
    answering = { [BEFORE]: IDENTITY, [KEPT]: IDENTITY };
    announced = descriptorAt(BEFORE, 1);
    setRuntimeFetch(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        asked.push({ origin: url.origin, path: url.pathname, bearer: headers.has('authorization') });
        if (held && url.origin === ANNOUNCED) await held;
        const home = answering[url.origin];
        if (!home) throw new TypeError('Failed to fetch');
        if (url.pathname.startsWith('/v1/features')) {
            const etag = `"${home}-${announced.revision}"`;
            if (headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: { etag } });
            const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: home }, server: { canonicalServerUrl: announced.canonicalServerUrl } } });
            tryWriteServerEnabledBitInPlace(features, 'auth.pairing.boundQrV2', true);
            return Response.json({
                ...features, homeConnectionDescriptor: { ...announced, homeServerIdentityId: home },
            }, { headers: { etag } });
        }
        if (url.pathname === '/v1/auth/pairing/start') return Response.json({ pairId: 'proxy-home-pair', expiresAt: new Date(Date.now() + 60_000).toISOString() });
        if (url.pathname === '/v1/auth/pairing/consume') return Response.json({ success: true });
        if (url.pathname === '/health' || url.pathname === '/v1/auth/ping') return Response.json({ ok: true });
        return Response.json({ error: 'refused' }, { status: 400 });
    });
    await adoptHomeProfile({ descriptor: announced, source: 'manual', descriptorAuthority: 'current_connection_observation' });
    await TokenStorage.setCredentialsForServerUrl(BEFORE, { serverId: IDENTITY }, credentials);
});
afterEach(async () => {
    await resetServerReachabilitySupervisors();
    resetRuntimeFetch();
    restoreStorage();
});

describe('a Home that announces another address', () => {
    it('keeps the active loopback transport when the same Home renames or clears its public address', async () => {
        await removeServerProfile(getServerProfileById(IDENTITY)!.id);
        answering = { [LOCAL]: IDENTITY, [BEFORE]: IDENTITY, [ANNOUNCED]: IDENTITY };
        announced = descriptorAt(BEFORE, 1, LOCAL);
        const connectAtLoopback = () => refreshAuthenticatedServerFeaturesSnapshot({ credentials, serverId: IDENTITY, force: true,
            scopedTransport: { canonicalServerUrl: LOCAL, runtimeOrigin: LOCAL, carrier: 'https', release: async () => {} },
        });
        const profile = await adoptHomeProfile({ descriptor: { serverUrl: LOCAL, homeServerIdentityId: IDENTITY }, source: 'manual' });
        await setActiveServerId(profile.id);
        await TokenStorage.setCredentialsForServerUrl(LOCAL, { serverId: IDENTITY }, credentials);
        expect(await connectAtLoopback()).toMatchObject({ status: 'ready' });
        expect(getServerProfileById(IDENTITY)?.homeConnectionDescriptor).toEqual(announced);
        const target = captureActiveServerRuntimeTarget();
        expect(publishActiveServerRuntimeOrigin({ target, leaseId: 'loopback-home', runtimeOrigin: LOCAL, carrier: 'https' })).toBe(true);
        const connected = getActiveServerSnapshot();

        for (const published of [descriptorAt(ANNOUNCED, 2, LOCAL), descriptorAt(BEFORE, 3, LOCAL),
            descriptorAt(LOCAL, 4)]) {
            announced = published;
            expect(await connectAtLoopback()).toMatchObject({ status: 'ready' });
            await vi.waitFor(() => expect(getServerProfileById(IDENTITY)?.homeConnectionDescriptor).toEqual(published));
            expect(captureActiveServerRuntimeTarget()).toEqual(target);
            expect(getActiveServerSnapshot()).toMatchObject({ generation: connected.generation, runtimeOrigin: LOCAL });
        }
        expect(signedInAt()).toEqual([LOCAL]);
    });

    it('saves and refreshes the exact record behind an HTTPS proxy, then makes an invite over that proxy', async () => {
        await removeServerProfile(getServerProfileById(IDENTITY)!.id);
        const profile = await adoptHomeProfile({ descriptor: { serverUrl: BEFORE, homeServerIdentityId: IDENTITY }, source: 'manual' });
        await setActiveServerId(profile.id);
        await TokenStorage.removeCredentialsForServerUrl(BEFORE, { serverId: IDENTITY });
        announced = { ...descriptorAt(PRIVATE, 1), endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }] };
        answering[PRIVATE] = IDENTITY;

        expect(await getServerFeaturesSnapshot({ serverId: IDENTITY, force: true })).toMatchObject({ status: 'ready' });
        expect(getServerProfileById(IDENTITY)?.homeConnectionDescriptor).toBeUndefined();
        expect(signedInAt()).toEqual([]);
        await TokenStorage.setCredentialsForServerUrl(BEFORE, { serverId: IDENTITY }, credentials);
        expect(await connect()).toMatchObject({ status: 'ready' });
        expect(getServerProfileById(IDENTITY)).toMatchObject({
            homeConnectionDescriptor: announced,
            addressSelection: { enteredUrl: BEFORE, canonicalServerUrl: PRIVATE, useCanonical: false },
        });

        await reload();
        announced = { ...announced, revision: 2 };
        const scopedTransport = await resolveServerScopedTransport({ profile: getServerProfileById(IDENTITY)!, credentials });
        try {
            expect(await refreshAuthenticatedServerFeaturesSnapshot({ credentials, serverId: IDENTITY, force: true, scopedTransport }))
                .toMatchObject({ status: 'ready' });
        } finally {
            await scopedTransport.release();
        }
        expect(getServerProfileById(IDENTITY)?.homeConnectionDescriptor).toEqual(announced);
        expect(address()).toBe(BEFORE);

        const pairing = await startPairingForHome({ signal: new AbortController().signal });
        try {
            expect(pairing).toMatchObject({ kind: 'started' });
            if (pairing.kind !== 'started') throw new Error('Expected an invite');
            expect(parseHomeQrInviteDeepLink(pairing.link)?.invite).toMatchObject({
                direction: 'trusted_home_displays', pairId: 'proxy-home-pair', home: announced,
            });
            expect(asked.filter(({ path }) => path === '/v1/auth/pairing/start')).toEqual([
                { origin: BEFORE, path: '/v1/auth/pairing/start', bearer: true },
            ]);
        } finally {
            if (pairing.kind === 'started') await pairing.cancel();
        }
        expect(signedInAt()).toEqual([BEFORE]);
        expect(asked.some(({ origin }) => origin === PRIVATE)).toBe(false);
    });

    it('establishes an advisory-only private Home over its saved HTTPS selection', async () => {
        await removeServerProfile(getServerProfileById(IDENTITY)!.id);
        const advisory = descriptorAt(PRIVATE, 99);
        const profile = await adoptHomeProfile({
            descriptor: advisory,
            source: 'account-directory',
            descriptorAuthority: 'advisory',
            addressSelection: { serverIdentityId: IDENTITY, enteredUrl: BEFORE, canonicalServerUrl: PRIVATE, useCanonical: false },
        });
        expect(profile.descriptorProvenance).toBe('advisory-only');
        announced = descriptorAt(PRIVATE, 1);
        answering[PRIVATE] = IDENTITY;

        expect(await reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: BEFORE, observedServerIdentityId: IDENTITY, descriptor: announced,
        })).toMatchObject({ kind: 'applied' });
        expect(getServerProfileById(IDENTITY)?.descriptorProvenance).toBeUndefined();
        expect(getServerProfileById(IDENTITY)?.homeConnectionDescriptor).toEqual(announced);
        expect(address()).toBe(BEFORE);
        expect(asked.some(({ origin }) => origin === PRIVATE)).toBe(false);
    });

    it('keeps an established HTTPS record against an exact announcement, a link and the Account directory', async () => {
        const previous = getServerProfileById(IDENTITY)?.homeConnectionDescriptor;
        announced = descriptorAt(PRIVATE, 2);
        answering[PRIVATE] = IDENTITY;

        await connect();
        for (const source of ['qr', 'account-directory'] as const) {
            await adoptHomeProfile({ descriptor: announced, source, descriptorAuthority: 'advisory' });
        }

        expect(getServerProfileById(IDENTITY)?.homeConnectionDescriptor).toEqual(previous);
        expect(address()).toBe(BEFORE);
        expect(asked.some(({ origin }) => origin === PRIVATE)).toBe(false);
    });

    it('stays at the address that works while nobody answers at the announced one, also after a reload', async () => {
        announced = descriptorAt(ANNOUNCED, 2);
        await connect();
        await settled();
        await reload();
        await connect();
        expect(signedInAt()).toEqual([BEFORE]);
        expect(address()).toBe(BEFORE);
    });

    it('stays there when another Home answers at the announced address', async () => {
        announced = descriptorAt(ANNOUNCED, 2);
        answering[ANNOUNCED] = 'srv_somebody_else';
        await connect();
        await settled();
        await reload();
        await connect();
        expect(signedInAt()).toEqual([BEFORE]);
        expect(address()).toBe(BEFORE);
    });

    it('moves once the announced address answers as this Home, and needs the old one no longer', async () => {
        announced = descriptorAt(ANNOUNCED, 2);
        answering[ANNOUNCED] = IDENTITY;
        await connect();
        await vi.waitFor(() => expect(address()).toBe(ANNOUNCED));
        delete answering[BEFORE];
        await reload();
        await connect();
        expect(signedInAt()).toEqual([ANNOUNCED]);
    });

    it.each(['the same run', 'a reload'] as const)('moves at a later observation in %s when the announced address only answers later', async (later) => {
        announced = descriptorAt(ANNOUNCED, 2);
        await connect();
        await announcedWasAsked();
        expect(address()).toBe(BEFORE);
        answering[ANNOUNCED] = IDENTITY;
        if (later === 'a reload') {
            await reload();
            await connect();
        } else {
            // The refusal of the announced address has gone stale by the time of an ordinary later read.
            vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 60_000);
            try {
                expect(await connect()).toMatchObject({ status: 'ready' });
                await vi.waitFor(() => expect(address()).toBe(ANNOUNCED));
            } finally {
                vi.mocked(Date.now).mockRestore();
            }
        }
        await vi.waitFor(() => expect(address()).toBe(ANNOUNCED));
    });

    it.each([
        ['connected at another address', async () => {
            await adoptHomeProfile({ descriptor: descriptorAt(KEPT, 2), source: 'manual', descriptorAuthority: 'current_connection_observation' });
        }],
        ['chose another address', async () => {
            await adoptHomeProfile({ descriptor: { serverUrl: BEFORE, canonicalServerUrl: BEFORE, homeServerIdentityId: IDENTITY }, source: 'manual',
                addressSelection: { serverIdentityId: IDENTITY, enteredUrl: KEPT, canonicalServerUrl: BEFORE, useCanonical: false } });
        }],
        ['forgot the Home and added it again', async () => {
            await removeServerProfile(getServerProfileById(IDENTITY)!.id);
            await adoptHomeProfile({ descriptor: descriptorAt(BEFORE, 1), source: 'manual', descriptorAuthority: 'current_connection_observation' });
        }],
    ] as const)('drops an announcement whose address answers after the person %s', async (_what, change) => {
        let release!: () => void;
        held = new Promise((resolve) => { release = resolve; });
        announced = descriptorAt(ANNOUNCED, 3);
        answering[ANNOUNCED] = IDENTITY;
        await connect();
        await announcedWasAsked();
        await change();
        const chosen = getServerProfileById(IDENTITY);
        release();
        await settled();
        expect(getServerProfileById(IDENTITY)).toEqual(chosen);
    });

    it('asks the announced address itself, one question per observation and never two at once, whatever it answered before', async () => {
        answering[ANNOUNCED] = IDENTITY;
        expect(await verifyHomeEndpointIdentity({ canonicalServerUrl: ANNOUNCED, runtimeOrigin: ANNOUNCED, serverIdentityId: IDENTITY }))
            .toMatchObject({ kind: 'verified' });
        delete answering[ANNOUNCED];
        asked = [];
        let release!: () => void;
        held = new Promise((resolve) => { release = resolve; });
        announced = descriptorAt(ANNOUNCED, 2);
        await connect();
        await settled();
        expect(address()).toBe(BEFORE);
        await connect();
        await settled();
        expect(questions()).toBe(1);
        release();
        await settled();
        await settled();
        expect(address()).toBe(BEFORE);
        expect(questions()).toBe(2);
    });

    it('stays when the Home announces an address of its own computer and otherwise only the direct route', async () => {
        announced = { ...descriptorAt(LOCAL, 2), endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }] };
        await connect();
        await settled();
        await reload();
        await connect();
        expect(signedInAt()).toEqual([BEFORE]);
        expect(address()).toBe(BEFORE);
    });

    it('asks a changed public address too while the main address stays the same', async () => {
        await adoptHomeProfile({ descriptor: descriptorAt(BEFORE, 2), source: 'manual', descriptorAuthority: 'current_connection_observation' });
        announced = descriptorAt(ANNOUNCED, 3, BEFORE);
        await connect();
        await settled();
        await reload();
        await connect();
        expect(signedInAt()).toEqual([BEFORE]);
        await settled();
        answering[ANNOUNCED] = IDENTITY;
        await reload();
        await connect();
        await vi.waitFor(() => expect(getServerProfileById(IDENTITY)?.homeConnectionDescriptor).toEqual(announced));
        await reload();
        await connect();
        expect(signedInAt()).toEqual([ANNOUNCED]);
    });

    it('keeps the address the person chose, without asking the announced one', async () => {
        await adoptHomeProfile({ descriptor: { serverUrl: BEFORE, canonicalServerUrl: BEFORE, homeServerIdentityId: IDENTITY }, source: 'manual',
            addressSelection: { serverIdentityId: IDENTITY, enteredUrl: KEPT, canonicalServerUrl: BEFORE, useCanonical: false } });
        announced = descriptorAt(ANNOUNCED, 2);
        await connect();
        await vi.waitFor(() => expect(getServerProfileById(IDENTITY)).toMatchObject({ canonicalServerUrl: ANNOUNCED }));
        expect(address()).toBe(KEPT);
        await reload();
        await connect();
        expect(signedInAt()).toEqual([KEPT]);
        expect(asked.filter(({ origin }) => origin === ANNOUNCED)).toEqual([]);
    });

    it('follows the announcement at once when this device reaches the Home directly', async () => {
        const descriptor = { ...descriptorAt(ANNOUNCED, 2), endpoints: [{ kind: 'iroh' as const, endpointId: 'a'.repeat(64) }] };
        expect(await reconcileServerProfileHomeConnectionDescriptor({ serverUrl: BEFORE, observedServerIdentityId: IDENTITY, descriptor,
            observation: 'exact', reachedDirectly: true })).toMatchObject({ kind: 'applied', profile: { canonicalServerUrl: ANNOUNCED } });
        expect(asked).toEqual([]);
    });
});
