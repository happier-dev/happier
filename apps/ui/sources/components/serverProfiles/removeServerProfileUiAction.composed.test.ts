import * as React from 'react';
import { Platform } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('expo-file-system', async () => (await import('@/dev/testkit/mocks/expoCoverFileSystem')).createExpoCoverFileSystemBoundary());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { storage } = await import('@/sync/domains/state/storage');
const { loadAccountSettings, loadPendingAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
const { getServerProfileById, setServerProfileIdentityForUrl, upsertServerProfileOnly } = await import('@/sync/domains/server/serverProfiles').then(async profiles => ({
    ...profiles, ...await import('@/sync/domains/server/serverRuntime') }));
const { sync } = await import('@/sync/syncEngine');
const { removeServerProfileUiAction } = await import('./removeServerProfileUiAction');

let dispose: (() => Promise<void>) | undefined;
afterEach(async () => { standardCleanup(); await dispose?.().catch(() => undefined); dispose = undefined; });

describe('forgetting the Home that is open', () => {
    it.each([['is the only one', false], ['is followed by one that does not answer', true]] as const)('leaves no waiting change behind when it %s', async (name, another) => {
        const accountId = 'open-account';
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        const page = await restoreServerAccountForTest({
            serverUrl: `https://forget-open-${another ? 'followed' : 'only'}.test`, accountId, configureSocket: configureConnectedServerSocketBoundary,
            request: async (input, init) => {
                const { pathname } = new URL(String(input));
                if (pathname.startsWith('/v1/features')) return Response.json(createRootLayoutFeaturesResponse());
                if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 1 }));
                if (pathname === '/v2/account/settings') {
                    if ((init?.method ?? 'GET').toUpperCase() !== 'GET') throw new TypeError('Failed to fetch');
                    return Response.json({ content: { t: 'plain', v: { wrapChatCodeBlocks: false } }, version: 1 });
                }
                if (pathname === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
                if (pathname === '/v2/cursor') return Response.json({ cursor: 10, changesFloor: 0 });
                if (pathname === '/v2/changes') return Response.json({ changes: [], nextCursor: 10 });
                return createEmptyAccountBootstrapHttpResponse(pathname, init);
            },
        });
        dispose = page.dispose;
        await sync.awaitBootstrapForegroundAcquisition();
        if (another) {
            const next = await upsertServerProfileOnly({ serverUrl: 'https://does-not-answer.test', name: 'Next' });
            await TokenStorage.setCredentialsForServerUrl(next.serverUrl, { serverId: next.id }, { token: createAccountTokenForTests('next-account') });
        }
        const scope = storage.getState().settingsScope!;
        const app = await renderScreen(React.createElement(AuthProvider, { initialCredentials: page.credentials, children: React.createElement(React.Fragment) }));
        await vi.waitFor(() => expect(storage.getState().settingsVersion).toBe(1), { timeout: 5_000 });
        sync.applySettings({ wrapChatCodeBlocks: true }, { expectedSettingsScope: scope });
        expect(loadAccountSettings(scope).version).toBe(1);

        await act(async () => {
            expect(await removeServerProfileUiAction({ profileId: page.home.id, serverUrl: page.home.serverUrl })).toEqual({ kind: 'completed' });
        });
        // Whatever the App still does about the Home it has left.
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 2_000)); });

        expect(getServerProfileById(page.home.id)).toBeNull();
        expect(loadPendingAccountSettings(scope)).toEqual({});
        expect(loadAccountSettings(scope).version).toBeNull();
        await app.unmount();
    });
});

describe('forgetting the open Home before it ever answered', () => {
    const silent = (init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        const abort = () => reject(new DOMException('Aborted', 'AbortError'));
        if (init?.signal?.aborted) abort();
        else init?.signal?.addEventListener('abort', abort, { once: true });
    });
    it.each([
        ['accepts-and-never-answers', true, true, false],
        ['accepts-and-never-answers', true, true, true],
        ['answers-probes-only', true, false, true],
        ['cannot-be-reached', false, true, true],
    ] as const)('finishes when it %s', async (name, hangs, ownsProbes, holdsKey) => {
        const page = await restoreServerAccountForTest({
            serverUrl: `https://forget-${name}${holdsKey ? '-keyed' : ''}.test`, accountId: 'open-account', retainFailedColdRestore: true,
            ...(holdsKey ? { credentials: { token: createAccountTokenForTests('open-account'), secret: Buffer.alloc(32, 7).toString('base64url') } } : {}),
            ...(ownsProbes ? { requestOwnsReachabilityProbes: true as const } : {}),
            request: async (_input, init) => {
                if (hangs) return await silent(init);
                throw new TypeError('Failed to fetch');
            },
        });
        const app = await renderScreen(React.createElement(AuthProvider, { initialCredentials: page.credentials, children: React.createElement(React.Fragment) }));
        await act(async () => {
            expect(await removeServerProfileUiAction({ profileId: page.home.id, serverUrl: page.home.serverUrl })).toEqual({ kind: 'completed' });
        });
        expect(getServerProfileById(page.home.id)).toBeNull();
        await app.unmount();
    });

    it('removes another Home while the open one does not answer', async () => {
        const page = await restoreServerAccountForTest({
            serverUrl: 'https://open-and-silent.test', accountId: 'open-account', retainFailedColdRestore: true, requestOwnsReachabilityProbes: true,
            credentials: { token: createAccountTokenForTests('open-account'), secret: Buffer.alloc(32, 7).toString('base64url') },
            request: async (_input, init) => await silent(init),
        });
        const app = await renderScreen(React.createElement(AuthProvider, { initialCredentials: page.credentials, children: React.createElement(React.Fragment) }));
        const other = await upsertServerProfileOnly({ serverUrl: 'https://another-home.test', name: 'Another' });
        await TokenStorage.setCredentialsForServerUrl(other.serverUrl, { serverId: other.id }, { token: createAccountTokenForTests('other-account') });
        const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        void switchConnectionToActiveServer().catch(() => undefined);
        await act(async () => {
            expect(await removeServerProfileUiAction({ profileId: other.id, serverUrl: other.serverUrl })).toEqual({ kind: 'completed' });
        });
        expect(getServerProfileById(other.id)).toBeNull();
        expect(getServerProfileById(page.home.id)).not.toBeNull();
        await app.unmount();
    });

    it('forgets a signed-in Home and its legacy covers while the other Home keeps its files', async () => {
        const keep = await upsertServerProfileOnly({ serverUrl: 'https://kept-cover-home.test', name: 'Kept' });
        const forgotten = await upsertServerProfileOnly({ serverUrl: 'https://forgotten-cover-home.test', name: 'Forgotten' });
        const identity = 'srv_forgotten_cover_home';
        await setServerProfileIdentityForUrl(forgotten.serverUrl, identity);
        const accountId = 'cover-account';
        const credentials = { token: createAccountTokenForTests(accountId) };
        await TokenStorage.setCredentialsForServerUrl(forgotten.serverUrl, { serverId: identity }, credentials);
        await TokenStorage.setCredentialsForServerUrl(keep.serverUrl, { serverId: keep.id }, credentials);
        const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { ...descriptor, value: 'ios' });
        try {
            await (await import('@/sync/domains/state/warmCacheEncryptionKey')).prepareWarmCacheEncryptionKey();
            const { createNativeAccountCoverFiles } = await import('@/sync/runtime/files/nativeCacheFileSink');
            const [current, legacy, other] = [identity, forgotten.id, keep.id].map(serverId =>
                createNativeAccountCoverFiles({ serverId, accountId }));
            const address = { artifactId: 'private-work', revision: '1', theme: 'light' } as const;
            const signal = new AbortController().signal;
            for (const files of [current!, legacy!, other!]) {
                await files.write(address, 'iVBORw0KGgo=', signal);
                expect(await files.read(address, signal)).toBeTruthy();
            }
            expect(await removeServerProfileUiAction({
                profileId: forgotten.id, serverUrl: forgotten.serverUrl,
            })).toEqual({ kind: 'completed' });
            expect(await current!.read(address, signal)).toBeNull();
            expect(await legacy!.read(address, signal)).toBeNull();
            expect(await other!.read(address, signal)).toBeTruthy();
            expect(await TokenStorage.getCredentialsForServerUrl(keep.serverUrl, { serverId: keep.id })).toEqual(credentials);
        } finally {
            Object.defineProperty(Platform, 'OS', descriptor);
        }
    });
});
