// @vitest-environment jsdom
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS, TokenStorage, type AuthCredentials, type PendingExternalAuth } from '@/auth/storage/tokenStorage';
import { setServerUrl, getServerUrl } from '@/sync/domains/server/serverConfig';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import {
    adoptHomeProfile,
    getActiveServerId,
    getActiveServerUrl,
    getDeviceDefaultServerId,
    getTabActiveServerId,
    listServerProfiles,
    resetServerProfilesRuntimeForTests,
    resolveServerProfileScopeId,
    setActiveServerId,
    setServerProfileIdentityForUrl,
    upsertServerProfile,
} from '@/sync/domains/server/serverProfiles';
import type { HappierWebRuntimeConfig } from '@/sync/runtime/webRuntimeConfig';
import { scopedStorageId } from '@/utils/system/storageScope';
import { encodeBase64 } from '@/encryption/base64';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { TERMINAL_CONNECT_WEB_BOOTSTRAP_STORAGE_KEY } from '@/utils/path/terminalConnectWebBootstrap';
import { resolveBootCredentials } from './resolveBootCredentials';
import { buildSessionDetailsHref, serializeSessionPaneUrlState } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { buildWorkspaceFileLink } from '@/utils/url/sessionFileDeepLink';

installTokenStorageWebPlatformMocks();
const runtime = await vi.hoisted(async () => {
    const { installLocalStorageMock, installWebLockManagerMock } = await import('@/auth/storage/tokenStorage.web.testHelpers');
    const storage = installLocalStorageMock();
    const locks = installWebLockManagerMock();
    const backend = globalThis.localStorage;
    // Real DOM-dependent imports evaluate before cases; retain the complete jsdom document.
    const document = globalThis.document;
    const navigator = globalThis.navigator;
    const browserWindow = globalThis.window;
    const sessionValues = new Map<string, string>();
    const sessionStorage: Storage = {
        get length() { return sessionValues.size; },
        clear: () => sessionValues.clear(),
        getItem: (key) => sessionValues.get(key) ?? null,
        key: (index) => [...sessionValues.keys()][index] ?? null,
        removeItem: (key) => { sessionValues.delete(key); },
        setItem: (key, value) => { sessionValues.set(key, value); },
    };
    const window: {
        location: URL;
        performance: { getEntriesByType: ReturnType<typeof vi.fn<(entryType: string) => { type: NavigationTimingType }[]>> };
        localStorage: Storage;
        sessionStorage: Storage;
        history: { replaceState: ReturnType<typeof vi.fn> };
        addEventListener: Window['addEventListener'];
        removeEventListener: Window['removeEventListener'];
        dispatchEvent: Window['dispatchEvent'];
        __HAPPIER_WEB_RUNTIME_CONFIG__?: HappierWebRuntimeConfig;
        __TAURI_INTERNALS__?: { invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
    } = {
        location: new URL('https://app.example.test/'),
        performance: { getEntriesByType: vi.fn() },
        localStorage: backend,
        sessionStorage,
        history: { replaceState: vi.fn() },
        addEventListener: browserWindow.addEventListener.bind(browserWindow),
        removeEventListener: browserWindow.removeEventListener.bind(browserWindow),
        dispatchEvent: browserWindow.dispatchEvent.bind(browserWindow),
    };
    // The actual owners first evaluate in this ordinary web realm, not an embed realm.
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', document);
    vi.stubGlobal('sessionStorage', sessionStorage);
    return {
        storage, locks, backend, navigator, window, document, sessionStorage, sessionValues,
        secureValues: new Map<string, string>(),
        invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
        // Desktop hosts pass the CLI's access.key JSON through unread; the UI decodes it.
        bootCredentials: null as unknown,
        refuseCredentialWrite: false,
        onCredentialWrite: undefined as (() => void) | undefined,
    };
});

// Key-bearing fixtures are confined to the explicitly key-bearing credential cases.
const legacySecret = encodeBase64(new Uint8Array(32).fill(1));
const stackCredentials = {
    token: 'stack-token',
    encryption: {
        publicKey: encodeBase64(new Uint8Array(32).fill(2)),
        machineKey: encodeBase64(new Uint8Array(32).fill(3)),
    },
} satisfies AuthCredentials;
const stackUrl = 'http://127.0.0.1:3009';

function stubWebRuntime(href: string): void {
    runtime.window.location = new URL(href);
}

function stubWebNavigation(type: NavigationTimingType): void {
    runtime.window.performance.getEntriesByType.mockImplementation((entryType) => (
        entryType === 'navigation' ? [{ type }] : []
    ));
}

function enableStackDesktop(credentials: typeof runtime.bootCredentials = stackCredentials): void {
    runtime.window.__HAPPIER_WEB_RUNTIME_CONFIG__ = { serverUrl: stackUrl, serverContext: 'stack' };
    runtime.bootCredentials = credentials;
    runtime.window.__TAURI_INTERNALS__ = { invoke: runtime.invoke };
}

function enableStackWeb(): void {
    runtime.window.__HAPPIER_WEB_RUNTIME_CONFIG__ = { serverUrl: stackUrl, serverContext: 'stack' };
}

async function saveHomeCredentials(serverUrl: string, credentials: AuthCredentials) {
    const profile = await upsertServerProfile({ serverUrl, source: 'manual' });
    expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: profile.id }, credentials)).toBe(true);
    return profile;
}

async function retainHome(serverUrl: string, credentials: AuthCredentials) {
    await setServerUrl(serverUrl);
    expect(await TokenStorage.setCredentials(credentials)).toBe(true);
    const { serverId, serverUrl: selectedServerUrl } = getActiveServerSnapshot();
    return { serverId, serverUrl: selectedServerUrl };
}

async function markFirstKeyCustody(target: { serverId: string; serverUrl: string }) {
    const createdAt = Date.now();
    // Same bounded persisted continuation shape as the storage owner's rejected-bearer keeper.
    const pending = {
        provider: 'github', proof: 'boot-proof', secret: legacySecret, returnTo: '/', ...target,
        accountEncryptionFirstKey: {
            accountId: 'boot-account', requestDigest: `aemrb1_${'A'.repeat(43)}`,
            requestJson: '{"fixture":"boot-custody"}', createdAt,
            expiresAt: createdAt + ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS,
            pending: 'boot-migration', migrationSubmissionAttempted: true,
        },
    } satisfies PendingExternalAuth;
    expect(await TokenStorage.setPendingExternalAuth(pending, target)).toBe(true);
    expect(await TokenStorage.readPendingExternalAuthStateForServerUrl(target.serverUrl, { serverId: target.serverId }))
        .toEqual({ value: pending, serverMismatch: false });
    return pending;
}

async function expectStoredCredentials(serverUrl: string, credentials: AuthCredentials | null) {
    const profile = listServerProfiles().find((candidate) => candidate.serverUrl === serverUrl);
    expect(profile).toBeDefined();
    expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: profile!.id })).toEqual(credentials);
}

describe('resolveBootCredentials', () => {
    it.each([
        '2026-12-05T11-43-17-542Z-dbw-desktop-b3a7c904-f2-console',
        '2026-12-05T11-43-17-542Z-dbw-desktop-b3a7c904-f6-statement-console',
    ])('reads DBW browser fixture credentials with storage scope %s', async (storageScope) => {
        const { buildCredentialsAuthBootstrapStorageSnapshot } = await import('../../../../packages/tests/src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot');
        // The F6 fixture passes the complete run id plus its case name to Metro.
        vi.stubEnv('EXPO_PUBLIC_HAPPY_STORAGE_SCOPE', storageScope);
        const serverUrl = 'http://127.0.0.1:53288';
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'dbw-account' })).toString('base64url')}.signature`, secret: legacySecret };
        const snapshot = buildCredentialsAuthBootstrapStorageSnapshot({ serverUrl, credentials,
            serverIdentityId: 'srv_dbw_boot', storageScope });
        for (const [key, value] of Object.entries(snapshot.localStorage)) runtime.backend.setItem(key, value);
        for (const [key, value] of Object.entries(snapshot.sessionStorage)) runtime.sessionStorage.setItem(key, value);
        resetServerProfilesRuntimeForTests();
        stubWebRuntime(`http://localhost:19364/terminal/connect#key=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&server=${encodeURIComponent(serverUrl)}`);
        expect(await resolveBootCredentials('web')).toEqual(credentials);
    });
    it('preserves the exact Home, Account and SCM review when a destination Session is retargeted', async () => {
        const { desktopSessionTargetForDestination } = await import('@/desktop/window/appWindowBoot');
        const target = { kind: 'session', params: { id: 'next-session', serverId: 'other-home',
            ...serializeSessionPaneUrlState({ details: { kind: 'scmReview', comparison: { kind: 'workingTree' }, view: 'walkthrough' } }) } };
        expect(desktopSessionTargetForDestination(target, { serverId: 'home-a', accountId: 'alice' })).toEqual({
            kind: 'session', sessionId: 'next-session', serverId: 'other-home', accountId: 'alice',
            destination: { kind: 'scmReview', comparison: { kind: 'workingTree' }, view: 'walkthrough' },
        });
    });
    beforeEach(() => {
        // Shared UI setup resets DOM globals; reattach the same pre-evaluation backend and realm.
        vi.stubGlobal('window', runtime.window);
        vi.stubGlobal('document', runtime.document);
        vi.stubGlobal('navigator', runtime.navigator);
        vi.stubGlobal('localStorage', runtime.backend);
        vi.stubGlobal('sessionStorage', runtime.sessionStorage);
        vi.stubGlobal('__TAURI_INTERNALS__', undefined);
        runtime.storage.store.clear();
        runtime.sessionValues.clear();
        runtime.secureValues.clear();
        runtime.window.location = new URL('https://app.example.test/');
        stubWebNavigation('navigate');
        runtime.window.__HAPPIER_WEB_RUNTIME_CONFIG__ = undefined;
        runtime.window.__TAURI_INTERNALS__ = undefined;
        runtime.window.history.replaceState.mockClear();
        runtime.bootCredentials = null;
        runtime.refuseCredentialWrite = false;
        runtime.onCredentialWrite = undefined;
        runtime.invoke.mockReset();
        // Genuine desktop SDK transport preserves native-first secret custody beneath the owner.
        runtime.invoke.mockImplementation(async (command, args) => {
            if (command === 'desktop_read_stack_boot_credentials') return runtime.bootCredentials;
            if (command === 'desktop_app_windows_teardown') return null;
            if (command === 'desktop_app_windows_auth_changed') return null;
            if (command === 'desktop_app_window_ready') return null;
            const key = args?.key;
            if (typeof key !== 'string') throw new Error(`Missing desktop storage key: ${command}`);
            if (command === 'desktop_secure_storage_read') return runtime.secureValues.get(key) ?? null;
            if (command === 'desktop_secure_storage_remove') { runtime.secureValues.delete(key); return null; }
            if (command === 'desktop_secure_storage_write' && typeof args?.value === 'string') {
                if (key.startsWith('auth_credentials')) {
                    runtime.onCredentialWrite?.();
                    if (runtime.refuseCredentialWrite) throw new Error('OS credential write refused');
                }
                runtime.secureValues.set(key, args.value);
                return null;
            }
            throw new Error(`Unexpected desktop command: ${command}`);
        });
        resetServerProfilesRuntimeForTests();
    });

    afterEach(() => vi.unstubAllEnvs());
    afterAll(() => {
        runtime.locks.restore();
        runtime.storage.restore();
        vi.unstubAllGlobals();
    });

    describe('ordinary browser boot with a preset device Home', () => {
        const credentials = { token: createAccountTokenForTests('browser-account') };
        const otherUrl = 'https://other.example.test';
        const presetUrl = 'https://preset.example.test';

        beforeEach(() => {
            vi.stubEnv('EXPO_PUBLIC_HAPPIER_SERVER_URL', presetUrl);
            resetServerProfilesRuntimeForTests();
            expect(getActiveServerSnapshot().isSelectionExplicit).toBe(false);
        });

        async function openNewTab() {
            runtime.sessionStorage.clear();
            resetServerProfilesRuntimeForTests();
            stubWebRuntime('https://app.example.test/');
            return await resolveBootCredentials('web');
        }

        it('restores the only saved sign-in in a new tab and preserves the device default', async () => {
            const preset = getActiveServerSnapshot();
            const other = await saveHomeCredentials(otherUrl, credentials);
            await setActiveServerId(other.id, { scope: 'tab' });
            const deviceStorage = new Map(runtime.storage.store);

            expect(await openNewTab()).toEqual(credentials);
            expect(getTabActiveServerId()).toBe(other.id);
            expect(getDeviceDefaultServerId()).toBe(preset.serverId);
            expect(runtime.storage.store).toEqual(deviceStorage);
        });

        it('keeps the signed-in preset after another Home signs in through a link', async () => {
            const preset = getActiveServerSnapshot();
            const presetCredentials = { token: createAccountTokenForTests('preset-account') };
            expect(await TokenStorage.setCredentialsForServerUrl(preset.serverUrl, { serverId: preset.serverId }, presetCredentials)).toBe(true);
            const other = await saveHomeCredentials(otherUrl, credentials);
            stubWebRuntime(`https://app.example.test/?server=${encodeURIComponent(otherUrl)}`);
            expect(await resolveBootCredentials('web')).toEqual(credentials);
            expect(getActiveServerSnapshot().serverId).toBe(other.id);

            const credentialReads = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl');
            try {
                expect(await openNewTab()).toEqual(presetCredentials);
                expect(getActiveServerSnapshot().serverId).toBe(preset.serverId);
                expect(credentialReads).toHaveBeenCalledOnce();
            } finally { credentialReads.mockRestore(); }
        });

        it('keeps the preset when the page is served by that Home', async () => {
            stubWebRuntime(presetUrl);
            const preset = getActiveServerSnapshot();
            expect(preset.serverUrl).toBe(presetUrl);
            expect(preset.isSelectionExplicit).toBe(true);
            await saveHomeCredentials(otherUrl, credentials);

            expect(await resolveBootCredentials('web')).toBeNull();
            expect(getActiveServerSnapshot().serverId).toBe(preset.serverId);
        });

        it('keeps the preset on its OAuth callback while sign-in is pending', async () => {
            const preset = getActiveServerSnapshot();
            const target = { serverId: preset.serverId, serverUrl: preset.serverUrl };
            expect(await TokenStorage.setPendingExternalAuth({
                provider: 'github', proof: 'boot-proof', returnTo: '/', ...target,
            }, target)).toBe(true);
            await saveHomeCredentials(otherUrl, credentials);
            stubWebRuntime('https://app.example.test/oauth/github');

            expect(await resolveBootCredentials('web')).toBeNull();
            expect(getActiveServerSnapshot().serverId).toBe(preset.serverId);
        });

        it('keeps the preset for a public share without a Home override', async () => {
            const preset = getActiveServerSnapshot();
            await saveHomeCredentials(otherUrl, credentials);
            stubWebRuntime('https://app.example.test/share/x');

            expect(await resolveBootCredentials('web')).toBeNull();
            expect(getActiveServerSnapshot().serverId).toBe(preset.serverId);
        });

        it('keeps a device default the person selected even when it is signed out', async () => {
            const chosen = await upsertServerProfile({ serverUrl: 'https://chosen.example.test', source: 'manual' });
            await setActiveServerId(chosen.id, { scope: 'device' });
            await saveHomeCredentials(otherUrl, credentials);

            expect(await openNewTab()).toBeNull();
            expect(getActiveServerSnapshot().serverId).toBe(chosen.id);
        });

        it('keeps a Home fixed by organization policy', async () => {
            const managedUrl = 'https://managed.example.test';
            const desktopWindow = {
                ...runtime.window,
                location: new URL('https://app.example.test/desktop/app-window'),
                __TAURI_INTERNALS__: { invoke: runtime.invoke },
            };
            vi.stubGlobal('window', desktopWindow);
            await saveHomeCredentials(otherUrl, credentials);
            desktopWindow.__HAPPIER_WEB_RUNTIME_CONFIG__ = {
                organizationPolicyJson: JSON.stringify({
                    schemaVersion: 1, organization: 'Example', home: { url: managedUrl, locked: true },
                }),
            };

            expect(await resolveBootCredentials('web')).toBeNull();
            expect(getActiveServerSnapshot().serverUrl).toBe(managedUrl);
        });

        it('keeps the preset when more than one other Home is signed in', async () => {
            const preset = getActiveServerSnapshot();
            await saveHomeCredentials(otherUrl, credentials);
            await saveHomeCredentials('https://third.example.test', { token: createAccountTokenForTests('third-account') });

            expect(await openNewTab()).toBeNull();
            expect(getActiveServerSnapshot().serverId).toBe(preset.serverId);
        });

        it.each(['navigate', 'reload', 'back_forward'] as const)('keeps a tab’s own choice on %s', async (navigation) => {
            await saveHomeCredentials(otherUrl, credentials);
            const tabHome = await upsertServerProfile({ serverUrl: 'https://tab.example.test', source: 'manual' });
            await setActiveServerId(tabHome.id, { scope: 'tab' });
            stubWebNavigation(navigation);
            resetServerProfilesRuntimeForTests();

            expect(await resolveBootCredentials('web')).toBeNull();
            expect(getActiveServerSnapshot().serverId).toBe(tabHome.id);
        });

        it('keeps the Home explicitly addressed by ?server= even when it is signed out', async () => {
            await saveHomeCredentials(otherUrl, credentials);
            const addressed = await upsertServerProfile({ serverUrl: 'https://addressed.example.test', source: 'manual' });
            stubWebRuntime(`https://app.example.test/?server=${encodeURIComponent(addressed.serverUrl)}`);

            expect(await resolveBootCredentials('web')).toBeNull();
            expect(getActiveServerSnapshot().serverId).toBe(addressed.id);
        });

        it('counts an expired stored sign-in the same way as an ordinary boot at that Home', async () => {
            const preset = getActiveServerSnapshot();
            const expired = { token: createAccountTokenForTests('expired-account', { expiresAtSeconds: 1 }) };
            const other = await saveHomeCredentials(otherUrl, expired);
            await setActiveServerId(other.id, { scope: 'tab' });
            expect(await resolveBootCredentials('web')).toEqual(expired);
            expect(await openNewTab()).toEqual(expired);
            expect(getActiveServerSnapshot().serverId).toBe(other.id);

            await saveHomeCredentials('https://third.example.test', credentials);
            expect(await openNewTab()).toBeNull();
            expect(getActiveServerSnapshot().serverId).toBe(preset.serverId);

            await setActiveServerId(other.id, { scope: 'tab' });
            expect(await TokenStorage.removeCredentialsForServerUrl(otherUrl, { serverId: other.id })).toBe(true);
            expect(await resolveBootCredentials('web')).toBeNull();
            expect(getActiveServerSnapshot().serverId).toBe(other.id);
        });

        it('runs the unscoped first-key guard once per implicit boot scan (linear in N at 2 and 20 profiles) while keeping pending-enrolment, explicit-Home, and two-eligible controls', async () => {
            const preset = getActiveServerSnapshot();
            const signedIn = await saveHomeCredentials(otherUrl, credentials);

            const countGuards = async () => {
                const unscopedSpy = vi.spyOn(TokenStorage, 'readPendingExternalAuthState');
                const scopedSpy = vi.spyOn(TokenStorage, 'readPendingExternalAuthStateForServerUrl');
                try {
                    const result = await openNewTab();
                    return {
                        result,
                        unscopedCalls: unscopedSpy.mock.calls.length,
                        scopedCalls: scopedSpy.mock.calls.length,
                    };
                } finally {
                    unscopedSpy.mockRestore();
                    scopedSpy.mockRestore();
                }
            };

            // N = 2 profiles (preset + 1 signed-in Home): restores the signed-in Home with 1 unscoped + 5 scoped calls
            // (2 profile scans in unscoped guard + 1 target guard + 2 candidate rejection-classification reads).
            const at2 = await countGuards();
            expect(at2.result).toEqual(credentials);
            expect(getTabActiveServerId()).toBe(signedIn.id);
            expect({ unscoped: at2.unscopedCalls, scoped: at2.scopedCalls }).toEqual({ unscoped: 1, scoped: 5 });

            // Grow to N = 20 saved profiles (preset + 1 signed-in + 18 signed-out): stays linear (1 unscoped, 41 scoped — not 19 / 401!).
            for (let i = 0; i < 18; i++) {
                await upsertServerProfile({ serverUrl: `https://extra-${i}.example.test`, source: 'manual' });
            }
            const at20 = await countGuards();
            expect(at20.result).toEqual(credentials);
            expect(getTabActiveServerId()).toBe(signedIn.id);
            expect({ unscoped: at20.unscopedCalls, scoped: at20.scopedCalls }).toEqual({ unscoped: 1, scoped: 41 });

            // Addressed web destination fallback (both destination & foreground signed out, 1 fallback signed in at end of N=20):
            // also runs the unscoped guard once for the fallback loop (2 total: 1 for destination admission + 1 for fallback scan).
            const addressedDestination = listServerProfiles().find(p => p.serverUrl === 'https://extra-17.example.test')!;
            runtime.sessionStorage.clear();
            resetServerProfilesRuntimeForTests();
            stubWebRuntime(`https://app.example.test/session/reading-session?serverId=${addressedDestination.id}`);
            const unscopedAddressedSpy = vi.spyOn(TokenStorage, 'readPendingExternalAuthState');
            const scopedAddressedSpy = vi.spyOn(TokenStorage, 'readPendingExternalAuthStateForServerUrl');
            try {
                const addressedFallback = await resolveBootCredentials('web');
                expect(addressedFallback).toEqual(credentials);
                expect(getTabActiveServerId()).toBe(signedIn.id);
                expect(unscopedAddressedSpy.mock.calls.length).toBe(2);
                expect(scopedAddressedSpy.mock.calls.length).toBeLessThanOrEqual(60);
            } finally {
                unscopedAddressedSpy.mockRestore();
                scopedAddressedSpy.mockRestore();
            }

            // Pending first-key enrollment on another profile blocks implicit adoption and stays on preset.
            const pendingUrl = 'https://extra-5.example.test';
            const pendingProfile = listServerProfiles().find(p => p.serverUrl === pendingUrl)!;
            await markFirstKeyCustody({ serverId: pendingProfile.id, serverUrl: pendingUrl });
            const whilePending = await countGuards();
            expect(whilePending.result).toBeNull();
            expect(getActiveServerSnapshot().serverId).toBe(preset.serverId);
            expect(whilePending.unscopedCalls).toBe(1);
            expect(await TokenStorage.clearPendingExternalAuth({ serverId: pendingProfile.id, serverUrl: pendingUrl })).toBe(true);

            // Two eligible signed-in Homes: stays on preset without adopting either.
            await saveHomeCredentials('https://extra-0.example.test', { token: createAccountTokenForTests('second-eligible') });
            const twoEligible = await countGuards();
            expect(twoEligible.result).toBeNull();
            expect(getActiveServerSnapshot().serverId).toBe(preset.serverId);
            expect(twoEligible.unscopedCalls).toBe(1);

            // Explicit Home A selected: does not run the implicit scan at all.
            await setActiveServerId(preset.serverId, { scope: 'device' });
            const explicitA = await countGuards();
            expect(explicitA.result).toBeNull();
            expect(getActiveServerSnapshot().serverId).toBe(preset.serverId);
            expect(explicitA.unscopedCalls).toBe(0);
            expect(explicitA.scopedCalls).toBe(0);
        });
    });

    it('prefers server-scoped credentials when the web URL selects a saved Home', async () => {
        const retained = { token: 'other-token' };
        await retainHome('https://other.example.test', retained);
        const target = await saveHomeCredentials('http://localhost:24731', { token: 'stack-token', secret: legacySecret });
        const deviceDefaultBefore = getDeviceDefaultServerId();
        stubWebRuntime('http://happier.example.test/?server=http%3A%2F%2Flocalhost%3A24731');
        await expect(resolveBootCredentials('web')).resolves.toEqual({ token: 'stack-token', secret: legacySecret });
        expect(getActiveServerSnapshot().serverId).toBe(target.id);
        expect(getServerUrl()).toBe('http://localhost:24731');
        expect(getDeviceDefaultServerId()).toBe(deviceDefaultBefore);
        await expectStoredCredentials('https://other.example.test', retained);
    });

    it('restores canonical identity credentials when a remembered alias selects the Home at cold boot', async () => {
        const canonicalServerUrl = 'https://canonical.example.test';
        const enteredUrl = 'https://alias.example.test';
        const serverIdentityId = 'srv_boot_alias';
        const credentials = { token: 'alias-home-token' };
        const profile = await adoptHomeProfile({
            descriptor: { serverUrl: canonicalServerUrl, canonicalServerUrl, homeServerIdentityId: serverIdentityId },
            source: 'manual',
            addressSelection: { serverIdentityId, canonicalServerUrl, enteredUrl, useCanonical: false },
        });
        await TokenStorage.setCredentialsForServerUrl(canonicalServerUrl, { serverId: serverIdentityId }, credentials);
        stubWebRuntime(`https://app.example.test/?server=${encodeURIComponent(enteredUrl)}`);
        expect(await resolveBootCredentials('web')).toEqual(credentials);
        expect(getActiveServerSnapshot()).toMatchObject({ serverId: serverIdentityId, serverUrl: canonicalServerUrl });
        expect(listServerProfiles().find(candidate => candidate.id === profile.id)?.serverUrl).toBe(canonicalServerUrl);
    });

    it('leaves an unknown web Home address pending without restoring the retained Home credentials', async () => {
        const credentials = { token: 'retained-token' };
        const retained = await retainHome('https://retained.example.test', credentials);
        stubWebRuntime('https://app.example.test/?server=https%3A%2F%2Fnew.example.test');
        await expect(resolveBootCredentials('web')).resolves.toBeNull();
        expect(getActiveServerSnapshot()).toMatchObject({ serverId: '', serverUrl: '' });
        expect(getDeviceDefaultServerId()).toBe(retained.serverId);
        expect(listServerProfiles().some((profile) => profile.serverUrl === 'https://new.example.test')).toBe(false);
        expect(runtime.window.location.search).toContain('new.example.test');
        await expect(TokenStorage.getCredentialsForServerUrl(retained.serverUrl, { serverId: retained.serverId })).resolves.toEqual(credentials);
        stubWebRuntime('https://app.example.test/');
        expect(getServerUrl()).toBe('https://retained.example.test');
    });

    it('preserves current custody without restoring another Home while a web override is pending', async () => {
        const retained = await retainHome('https://retained.example.test', { token: 'retained-token' });
        await saveHomeCredentials('http://localhost:24731', { token: 'target-token' });
        const pending = await markFirstKeyCustody(retained);
        stubWebRuntime('http://happier.example.test/?server=http%3A%2F%2Flocalhost%3A24731');
        await expect(resolveBootCredentials('web')).resolves.toBeNull();
        expect(getActiveServerSnapshot()).toMatchObject({ serverId: '', serverUrl: '' });
        expect(getDeviceDefaultServerId()).toBe(retained.serverId);
        await expectStoredCredentials('http://localhost:24731', { token: 'target-token' });
        expect((await TokenStorage.readPendingExternalAuthStateForServerUrl(retained.serverUrl, { serverId: retained.serverId })).value).toEqual(pending);
    });

    it('restores the runtime-configured Home on a direct stack web route instead of another retained Home', async () => {
        stubWebRuntime('http://happier-agent-qa-embed.localhost:3021/dev/homes-journeys?only=continuation-choose');
        enableStackWeb();
        const retainedCredentials = { token: 'retained-home-token' };
        const stackScopedCredentials = { token: 'stack-home-token' };
        await retainHome('https://other.example.test', retainedCredentials);
        const target = await saveHomeCredentials(stackUrl, stackScopedCredentials);
        const deviceDefaultBefore = getDeviceDefaultServerId();

        await expect(resolveBootCredentials('web')).resolves.toEqual(stackScopedCredentials);

        expect(getActiveServerSnapshot()).toMatchObject({
            serverId: target.id,
            serverUrl: stackUrl,
        });
        expect(getDeviceDefaultServerId()).toBe(deviceDefaultBefore);
        await expectStoredCredentials('https://other.example.test', retainedCredentials);
    });

    it.each(['walkthrough', 'files'] as const)('restores the saved destination Home from a real %s link before the stack default', async (surface) => {
        enableStackWeb();
        await retainHome(stackUrl, { token: 'stack-home-token' });
        const destinationCredentials = { token: 'destination-home-token' };
        const target = await saveHomeCredentials('https://reading.example.test', destinationCredentials);
        const identified = await setServerProfileIdentityForUrl(target.serverUrl, 'srv_reading_home');
        if (!identified) throw new Error('Expected the saved destination Home');
        const destinationServerId = resolveServerProfileScopeId(identified);
        const deviceDefaultBefore = getDeviceDefaultServerId();
        const href = surface === 'walkthrough'
            ? buildSessionDetailsHref({
                sessionId: 'reading-session',
                serverId: destinationServerId,
                details: { kind: 'scmReview', comparison: { kind: 'turnCheckpoint', turnId: 'turn-1' }, view: 'walkthrough' },
            })
            : buildWorkspaceFileLink({ target: { kind: 'session', sessionId: 'reading-session', serverId: destinationServerId }, path: 'src/removed.ts' });
        stubWebRuntime(new URL(href, 'https://app.example.test').href);

        await expect(resolveBootCredentials('web')).resolves.toEqual(destinationCredentials);
        expect(getActiveServerSnapshot()).toMatchObject({ serverId: destinationServerId, serverUrl: target.serverUrl });
        expect(getDeviceDefaultServerId()).toBe(deviceDefaultBefore);
        expect(runtime.window.location.search).toContain(`serverId=${destinationServerId}`);
    });

    it.each([
        { path: '/inbox/approvals/reading-approval', navigation: 'reload', switched: false },
        { path: '/session/reading-session', navigation: 'reload', switched: true },
        { path: '/projects/reading-project', navigation: 'reload', switched: true },
        { path: '/session/reading-session', navigation: 'back_forward', switched: true },
    ] as const)('keeps the foreground Home on $navigation of $path', async ({ path, navigation, switched }) => {
        const foregroundCredentials = { token: 'foreground-home-token' };
        const destination = await saveHomeCredentials('https://reading.example.test', { token: 'destination-home-token' });
        const foreground = await retainHome('https://foreground.example.test', foregroundCredentials);
        if (switched) {
            await setActiveServerId(destination.id, { scope: 'device' });
            await setActiveServerId(foreground.serverId, { scope: 'tab' });
        }
        const href = `https://app.example.test${path}?serverId=${destination.id}`;
        stubWebRuntime(href);
        stubWebNavigation(navigation);
        resetServerProfilesRuntimeForTests();

        await expect(resolveBootCredentials('web')).resolves.toEqual(foregroundCredentials);
        expect(getActiveServerSnapshot().serverId).toBe(foreground.serverId);
        expect(runtime.window.location.href).toBe(href);
        if (!switched) {
            await setActiveServerId(destination.id, { scope: 'device' });
            expect(getActiveServerSnapshot().serverId).toBe(destination.id);
        }
    });

    it('chooses the destination on a new link and retains that Home when the tab reloads', async () => {
        const foreground = await retainHome('https://foreground.example.test', { token: 'foreground-home-token' });
        const destinationCredentials = { token: 'destination-home-token' };
        const destination = await saveHomeCredentials('https://reading.example.test', destinationCredentials);
        const href = `https://app.example.test/session/reading-session?serverId=${destination.id}`;
        stubWebRuntime(href);

        await expect(resolveBootCredentials('web')).resolves.toEqual(destinationCredentials);
        expect(getActiveServerSnapshot().serverId).toBe(destination.id);
        expect(getDeviceDefaultServerId()).toBe(foreground.serverId);

        stubWebNavigation('reload');
        resetServerProfilesRuntimeForTests();
        expect(getActiveServerSnapshot().serverId).toBe(destination.id);
        await expect(resolveBootCredentials('web')).resolves.toEqual(destinationCredentials);
        expect(getActiveServerSnapshot().serverId).toBe(destination.id);
    });

    it('falls back to the addressed Home on reload when the foreground Home is signed out', async () => {
        await setServerUrl('https://foreground.example.test');
        const destinationCredentials = { token: 'destination-home-token' };
        const destination = await saveHomeCredentials('https://reading.example.test', destinationCredentials);
        stubWebRuntime(`https://app.example.test/session/reading-session?serverId=${destination.id}`);
        stubWebNavigation('reload');

        await expect(resolveBootCredentials('web')).resolves.toEqual(destinationCredentials);
        expect(getActiveServerSnapshot().serverId).toBe(destination.id);
    });

    it.each(['/session/reading-session', '/projects/reading-project'] as const)(
        'keeps the signed-in Home when %s addresses a saved signed-out Home', async (path) => {
            const credentials = { token: 'retained-home-token' };
            const retained = await retainHome('https://retained.example.test', credentials);
            const destination = await upsertServerProfile({ serverUrl: 'https://reading.example.test', source: 'manual' });
            stubWebRuntime(`https://app.example.test${path}?serverId=${destination.id}`);

            await expect(resolveBootCredentials('web')).resolves.toEqual(credentials);
            expect(getActiveServerSnapshot().serverId).toBe(retained.serverId);
            expect(runtime.window.location.searchParams.get('serverId')).toBe(destination.id);
        },
    );

    it('restores a signed-in Home when the selected and addressed Homes are both signed out', async () => {
        await setServerUrl('https://selected.example.test');
        const credentials = { token: 'other-home-token' };
        const signedIn = await saveHomeCredentials('https://retained.example.test', credentials);
        const destination = await upsertServerProfile({ serverUrl: 'https://reading.example.test', source: 'manual' });
        stubWebRuntime(`https://app.example.test/session/reading-session?serverId=${destination.id}`);

        await expect(resolveBootCredentials('web')).resolves.toEqual(credentials);
        expect(getActiveServerSnapshot().serverId).toBe(signedIn.id);
        expect(runtime.window.location.searchParams.get('serverId')).toBe(destination.id);
    });

    it('selects the addressed saved Home for Welcome when no Home is signed in', async () => {
        await setServerUrl('https://selected.example.test');
        const destination = await upsertServerProfile({ serverUrl: 'https://reading.example.test', source: 'manual' });
        stubWebRuntime(`https://app.example.test/session/reading-session?serverId=${destination.id}`);

        await expect(resolveBootCredentials('web')).resolves.toBeNull();
        expect(getActiveServerSnapshot().serverId).toBe(destination.id);
        expect(runtime.window.location.searchParams.get('serverId')).toBe(destination.id);
    });

    it('keeps an explicit global Home URL ahead of the destination Home when booting', async () => {
        enableStackWeb();
        await retainHome(stackUrl, { token: 'stack-home-token' });
        const destination = await saveHomeCredentials('https://reading.example.test', { token: 'destination-home-token' });
        stubWebRuntime(`https://app.example.test/session/reading-session?serverId=${destination.id}&server=${encodeURIComponent(stackUrl)}`);

        await expect(resolveBootCredentials('web')).resolves.toEqual({ token: 'stack-home-token' });
        expect(getActiveServerSnapshot().serverUrl).toBe(stackUrl);
    });

    it('does not restore an unrelated Home for an unknown explicit destination Home', async () => {
        enableStackWeb();
        await retainHome(stackUrl, { token: 'stack-home-token' });
        const selectedBefore = getActiveServerSnapshot();
        stubWebRuntime('https://app.example.test/session/reading-session?serverId=unknown-home');

        await expect(resolveBootCredentials('web')).resolves.toBeNull();
        expect(getActiveServerSnapshot().serverId).toBe(selectedBefore.serverId);
    });

    it('does not restore an unrelated Home when first-key custody blocks the destination Home', async () => {
        enableStackWeb();
        const selectedBefore = await retainHome(stackUrl, { token: 'stack-home-token' });
        const destination = await saveHomeCredentials('https://reading.example.test', { token: 'destination-home-token' });
        await markFirstKeyCustody({ serverId: destination.id, serverUrl: destination.serverUrl });
        stubWebRuntime(`https://app.example.test/session/reading-session?serverId=${destination.id}`);

        await expect(resolveBootCredentials('web')).resolves.toBeNull();
        expect(getActiveServerSnapshot().serverId).toBe(selectedBefore.serverId);
    });

    it('keeps the addressed cold Home when focus changes during the vault read', async () => {
        const original = { token: 'original-boot-token' };
        const target = await retainHome('https://boot-original.example.test', original);
        const successor = await saveHomeCredentials('https://boot-successor.example.test', { token: 'successor-boot-token' });
        const read = runtime.storage.getItemMock.getMockImplementation()!;
        let movedFocus: Promise<void> | undefined;
        runtime.storage.getItemMock.mockImplementation(key => {
            const value = read(key);
            if (!movedFocus && key.startsWith('auth_credentials') && value?.includes(original.token)) {
                // A tab focus update needs no vault mutation. Change it while the
                // real TokenStorage owner is reading the original credential.
                movedFocus = setActiveServerId(successor.id, { scope: 'tab' });
            }
            return value;
        });

        try {
            const boot = await resolveBootCredentials('web');
            expect(movedFocus).toBeDefined();
            await movedFocus;
            expect(getActiveServerSnapshot().serverId).toBe(successor.id);
            expect(boot).toBeNull();
        } finally {
            runtime.storage.getItemMock.mockImplementation(read);
        }
        await expectStoredCredentials(target.serverUrl, original);
        await expect(resolveBootCredentials('web')).resolves.toEqual({ token: 'successor-boot-token' });
    });

    it('does not adopt the exact first-key bearer rejected before reload', async () => {
        const target = await retainHome('https://retained.example.test', { token: 'rejected-token' });
        const pending = await markFirstKeyCustody(target);
        expect((await TokenStorage.markPendingExternalAuthFirstKeyRejectedCredential({ expected: pending, ...target, token: 'rejected-token' })).kind).toBe('recorded');
        resetServerProfilesRuntimeForTests();
        await expect(resolveBootCredentials('web')).resolves.toBeNull();
        expect(await TokenStorage.getCredentials()).toEqual({ token: 'rejected-token' });
        const persisted = (await TokenStorage.readPendingExternalAuthState()).value;
        expect(persisted?.accountEncryptionFirstKey?.rejectedCredentialTokenDigest).toBeDefined();
        expect(JSON.stringify(persisted)).not.toContain('rejected-token');
    });

    it('adopts a replacement bearer when the first-key rejection classifier allows it', async () => {
        const target = await retainHome('https://retained.example.test', { token: 'rejected-token' });
        const pending = await markFirstKeyCustody(target);
        expect((await TokenStorage.markPendingExternalAuthFirstKeyRejectedCredential({ expected: pending, ...target, token: 'rejected-token' })).kind).toBe('recorded');
        expect(await TokenStorage.setCredentials({ token: 'replacement-token' })).toBe(true);
        resetServerProfilesRuntimeForTests();
        await expect(resolveBootCredentials('web')).resolves.toEqual({ token: 'replacement-token' });
        expect((await TokenStorage.readPendingExternalAuthState()).value?.accountEncryptionFirstKey?.rejectedCredentialTokenDigest).toBeDefined();
        expect(getServerUrl()).toBe(target.serverUrl);
    });

    it('falls back to stack-owned desktop boot credentials when a stack Tauri app has no persisted UI credentials yet', async () => {
        stubWebRuntime('http://localhost:8081/');
        enableStackDesktop();
        await expect(resolveBootCredentials('web')).resolves.toEqual(stackCredentials);
        await expectStoredCredentials(stackUrl, stackCredentials);
        expect(runtime.invoke).toHaveBeenCalledWith('desktop_read_stack_boot_credentials', undefined);
        expect([...runtime.storage.store.values()].join('')).not.toContain(stackCredentials.token);
        expect([...runtime.secureValues.values()].join('')).toContain(stackCredentials.token);
    });

    it.each([
        { keyFile: 'obsolete', writer: 'local', contents: stackCredentials },
        { keyFile: 'missing', writer: 'local', contents: null },
        { keyFile: 'missing', writer: 'another window', contents: null },
    ])('preserves the $writer sign-in committed while the desktop fallback reads a $keyFile access.key', async ({ keyFile, writer, contents }) => {
        stubWebRuntime('http://localhost:8081/');
        enableStackDesktop(contents);
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        const invoke = runtime.invoke.getMockImplementation()!;
        let primaryCredentialKey: string | undefined;
        runtime.invoke.mockImplementation(async (command, args) => {
            const key = args?.key;
            if (command === 'desktop_secure_storage_read' && typeof key === 'string' && key.startsWith('auth_credentials')) {
                primaryCredentialKey ??= key;
            }
            if (command === 'desktop_read_stack_boot_credentials') {
                entered.resolve();
                await release.promise;
            }
            return await invoke(command, args);
        });
        const boot = resolveBootCredentials('web');
        try {
            await Promise.race([
                entered.promise,
                boot.then(() => { throw new Error('Boot completed without reading the native access key'); }),
            ]);
            const successor = { token: `desktop-successor-${keyFile}-${writer.replace(' ', '-')}` };
            const { serverId, serverUrl } = getActiveServerSnapshot();
            if (writer === 'local') {
                expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, successor)).toBe(true);
            } else {
                // Commit to the shared keychain before this realm hears the other window's notice.
                if (!primaryCredentialKey) throw new Error('Boot did not read the addressed vault');
                await invoke('desktop_secure_storage_write', { key: primaryCredentialKey, value: JSON.stringify(successor) });
            }
            release.resolve();
            await expect(boot).resolves.toEqual(successor);
            await expectStoredCredentials(serverUrl, successor);
        } finally {
            release.resolve();
            await boot.catch(() => undefined);
        }
    });

    it('persists token-only stack desktop boot credentials without fabricating account encryption material', async () => {
        stubWebRuntime('http://localhost:8081/');
        enableStackDesktop({ token: 'stack-token-only', encryption: null });
        await expect(resolveBootCredentials('web')).resolves.toEqual({ token: 'stack-token-only' });
        await expectStoredCredentials(stackUrl, { token: 'stack-token-only' });
        const credentialBytes = [...runtime.secureValues.entries()].filter(([key]) => key.startsWith('auth_credentials')).map(([, value]) => JSON.parse(value));
        expect(credentialBytes).toEqual([{ token: 'stack-token-only' }]);
    });

    it('adopts the legacy secret a stack Home access.key carries', async () => {
        stubWebRuntime('http://localhost:8081/');
        // Same shape as the CLI's writeCredentialsLegacy: standard base64 secret beside the bearer.
        const cliLegacy = { secret: encodeBase64(new Uint8Array(32).fill(0xfb)), token: 'stack-legacy-token' };
        enableStackDesktop(cliLegacy);
        await expect(resolveBootCredentials('web')).resolves.toEqual({ token: 'stack-legacy-token', secret: cliLegacy.secret });
        await expectStoredCredentials(stackUrl, { token: 'stack-legacy-token', secret: cliLegacy.secret });
    });

    it.each([
        ['keys the CLI marked historical', { ...stackCredentials, custody: 'historical' }],
        ['a half-filled key pair', { token: 'stack-token', encryption: { publicKey: stackCredentials.encryption.publicKey } }],
        ['a token-less key file', { encryption: stackCredentials.encryption }],
        ['no key file', null],
    ])('settles to ordinary sign-in for %s', async (_case, hostValue) => {
        stubWebRuntime('http://localhost:8081/');
        enableStackDesktop(hostValue);
        await expect(resolveBootCredentials('web')).resolves.toBeNull();
        expect(runtime.invoke).toHaveBeenCalledWith('desktop_read_stack_boot_credentials', undefined);
        await expectStoredCredentials(stackUrl, null);
    });

    it('does not adopt imported desktop credentials when marked first-key custody refuses replacement', async () => {
        stubWebRuntime('http://localhost:8081/');
        enableStackDesktop({ token: 'replacement-token', encryption: null });
        const retained = await retainHome('https://retained.example.test', { token: 'retained-token' });
        const target = await upsertServerProfile({ serverUrl: stackUrl, source: 'stack-env' });
        const pending = await markFirstKeyCustody({ serverId: target.id, serverUrl: 'http://localhost:3009' });
        await expect(resolveBootCredentials('web')).resolves.toEqual({ token: 'retained-token' });
        expect(getActiveServerSnapshot().serverId).toBe(retained.serverId);
        await expectStoredCredentials(stackUrl, null);
        expect((await TokenStorage.readPendingExternalAuthStateForServerUrl(stackUrl, { serverId: target.id })).value).toEqual(pending);
        expect(runtime.invoke).not.toHaveBeenCalledWith('desktop_read_stack_boot_credentials', undefined);
    });

    it('does not adopt imported desktop credentials when credential persistence is refused', async () => {
        stubWebRuntime('http://localhost:8081/');
        enableStackDesktop({ token: 'replacement-token', encryption: null });
        runtime.refuseCredentialWrite = true;
        await expect(resolveBootCredentials('web')).resolves.toBeNull();
        expect(getServerUrl()).toBe(stackUrl);
        await expectStoredCredentials(stackUrl, null);
        expect(runtime.invoke).toHaveBeenCalledWith('desktop_read_stack_boot_credentials', undefined);
        expect([...runtime.secureValues.values()].join('')).not.toContain('replacement-token');
        expect([...runtime.storage.store.values()].join('')).not.toContain('replacement-token');
    });

    it('activates the stack runtime server before persisting desktop boot credentials without an explicit override', async () => {
        stubWebRuntime('http://localhost:8081/');
        enableStackDesktop();
        await retainHome('https://other.example.test', { token: 'other-token' });
        const credentialWriteHomes: string[] = [];
        runtime.onCredentialWrite = () => { credentialWriteHomes.push(getServerUrl()); };
        await expect(resolveBootCredentials('web')).resolves.toEqual(stackCredentials);
        expect(credentialWriteHomes).toEqual([stackUrl]);
        expect(getServerUrl()).toBe(stackUrl);
        await expectStoredCredentials(stackUrl, stackCredentials);
        await expectStoredCredentials('https://other.example.test', { token: 'other-token' });
    });

    it('prefers stack-runtime scoped credentials over unrelated active-server credentials in stack Tauri mode', async () => {
        stubWebRuntime('http://localhost:8081/');
        enableStackDesktop();
        await retainHome('https://other.example.test', { token: 'other-token', secret: legacySecret });
        const stored = { token: 'stored-stack-token', secret: legacySecret };
        await saveHomeCredentials(stackUrl, stored);
        await expect(resolveBootCredentials('web')).resolves.toEqual(stored);
        expect(getServerUrl()).toBe(stackUrl);
        expect(runtime.invoke).not.toHaveBeenCalledWith('desktop_read_stack_boot_credentials', undefined);
        await expectStoredCredentials('https://other.example.test', { token: 'other-token', secret: legacySecret });
        await expectStoredCredentials(stackUrl, stored);
    });

    it('keeps the current server and credentials when active custody blocks stack runtime activation', async () => {
        stubWebRuntime('http://localhost:8081/');
        enableStackDesktop();
        const retained = await retainHome('https://retained.example.test', { token: 'retained-token' });
        await saveHomeCredentials(stackUrl, { token: 'stored-stack-token' });
        const pending = await markFirstKeyCustody(retained);
        await expect(resolveBootCredentials('web')).resolves.toEqual({ token: 'retained-token' });
        expect(getActiveServerSnapshot().serverId).toBe(retained.serverId);
        expect((await TokenStorage.readPendingExternalAuthState()).value).toEqual(pending);
        expect(runtime.invoke).not.toHaveBeenCalledWith('desktop_read_stack_boot_credentials', undefined);
        await expectStoredCredentials(stackUrl, { token: 'stored-stack-token' });
    });

    it('falls back to stack-owned desktop boot credentials when the active stack server is selected but no server-scoped UI credentials exist yet', async () => {
        stubWebRuntime('http://localhost:8081/?server=http%3A%2F%2F127.0.0.1%3A3009');
        enableStackDesktop();
        const target = await upsertServerProfile({ serverUrl: stackUrl, source: 'stack-env' });
        await expect(resolveBootCredentials('web')).resolves.toEqual(stackCredentials);
        expect(getActiveServerSnapshot().serverId).toBe(target.id);
        await expectStoredCredentials(stackUrl, stackCredentials);
        expect(runtime.invoke).toHaveBeenCalledWith('desktop_read_stack_boot_credentials', undefined);
    });

    it.each([
        { stored: null },
        { stored: { token: 'stored-home-account' } },
    ])('selects the saved desktop Home through a stack alias with vault entry $stored', async ({ stored }) => {
        const canonicalServerUrl = 'https://canonical.example.test';
        const serverIdentityId = 'srv_stack_boot_alias';
        stubWebRuntime('http://localhost:8081/');
        const profile = await adoptHomeProfile({
            descriptor: { serverUrl: canonicalServerUrl, canonicalServerUrl, homeServerIdentityId: serverIdentityId },
            source: 'manual',
            addressSelection: { serverIdentityId, canonicalServerUrl, enteredUrl: stackUrl, useCanonical: false },
        });
        enableStackDesktop();
        if (stored) {
            expect(await TokenStorage.setCredentialsForServerUrl(canonicalServerUrl, { serverId: profile.id }, stored)).toBe(true);
        }

        await expect(resolveBootCredentials('web')).resolves.toEqual(stored);
        expect(getActiveServerSnapshot()).toMatchObject({ serverId: serverIdentityId, serverUrl: canonicalServerUrl });
        expect(runtime.invoke).not.toHaveBeenCalledWith('desktop_read_stack_boot_credentials', undefined);
    });

    it('keeps the active signed-in Home when two saved identities share the local stack URL', async () => {
        stubWebRuntime('http://localhost:8081/');
        const previous = await adoptHomeProfile({
            descriptor: { serverUrl: stackUrl, canonicalServerUrl: stackUrl, homeServerIdentityId: 'srv_previous_local' },
            source: 'manual',
        });
        const activeIdentity = 'srv_active_local';
        const active = await adoptHomeProfile({
            descriptor: { serverUrl: stackUrl, canonicalServerUrl: stackUrl, homeServerIdentityId: activeIdentity },
            source: 'manual',
        });
        enableStackDesktop();
        const activeCredentials = { token: 'active-home-account' };
        expect(await TokenStorage.setCredentialsForServerUrl(stackUrl, { serverId: previous.id }, { token: 'previous-home-account' })).toBe(true);
        expect(await TokenStorage.setCredentialsForServerUrl(stackUrl, { serverId: active.id }, activeCredentials)).toBe(true);
        await setActiveServerId(active.id);
        const savedIds = () => listServerProfiles().filter(profile => profile.serverUrl === stackUrl).map(profile => profile.id).sort();
        expect(savedIds()).toEqual([active.id, previous.id].sort());

        await expect(resolveBootCredentials('web')).resolves.toEqual(activeCredentials);
        expect(getActiveServerSnapshot()).toMatchObject({ serverId: activeIdentity, serverUrl: stackUrl });
        expect(savedIds()).toEqual([active.id, previous.id].sort());
        expect(runtime.invoke).not.toHaveBeenCalledWith('desktop_read_stack_boot_credentials', undefined);
    });

    it('does not reuse stack desktop boot credentials for a different boot server URL', async () => {
        stubWebRuntime('http://localhost:8081/?server=http%3A%2F%2F127.0.0.1%3A3010');
        enableStackDesktop();
        const differentUrl = 'http://127.0.0.1:3010';
        const target = await upsertServerProfile({ serverUrl: differentUrl, source: 'manual' });
        await expect(resolveBootCredentials('web')).resolves.toBeNull();
        expect(getActiveServerSnapshot().serverId).toBe(target.id);
        await expectStoredCredentials(differentUrl, null);
        expect(runtime.invoke).not.toHaveBeenCalledWith('desktop_read_stack_boot_credentials', undefined);
        expect([...runtime.secureValues.values()].join('')).not.toContain(stackCredentials.token);
    });

    it('keeps the retained Home when a computer link names another saved one', async () => {
        stubWebRuntime('http://happier.example.test/terminal/connect');
        runtime.sessionStorage.setItem(TERMINAL_CONNECT_WEB_BOOTSTRAP_STORAGE_KEY, '#key=abc123&server=http%3A%2F%2Flocalhost%3A24731');
        await retainHome('https://other.example.test', { token: 'other-token' });
        await saveHomeCredentials('http://localhost:24731', { token: 'hash-token', secret: legacySecret });
        await expect(resolveBootCredentials('web')).resolves.toEqual({ token: 'other-token' });
        expect(getServerUrl()).toBe('https://other.example.test');
        await expectStoredCredentials('http://localhost:24731', { token: 'hash-token', secret: legacySecret });
    });

    it('preserves the explicit active server id when equivalent server profiles already exist for the boot URL', async () => {
        const storageScope = 'resolve_boot_equivalent';
        vi.stubEnv('EXPO_PUBLIC_HAPPY_STORAGE_SCOPE', storageScope);
        stubWebRuntime('http://happier.example.test/?server=http%3A%2F%2F127.0.0.1%3A3009');
        runtime.backend.setItem(`${scopedStorageId('server-profiles', storageScope)}:server-state-v1`, JSON.stringify({
            activeServerIdIsExplicit: true, activeServerId: 'manual-id', servers: {
                'stack-id': { id: 'stack-id', name: 'Stack Seeded', serverUrl: 'http://localhost:3009', createdAt: 100, updatedAt: 200, lastUsedAt: 0, source: 'stack-env' },
                'manual-id': { id: 'manual-id', name: 'Manual Active', serverUrl: stackUrl, createdAt: 150, updatedAt: 250, lastUsedAt: 999, source: 'manual' },
            },
        }));
        resetServerProfilesRuntimeForTests();
        expect(getActiveServerSnapshot().serverId).toBe('manual-id');
        const credentials = { token: 'stored-stack-token', secret: legacySecret };
        expect(await TokenStorage.setCredentialsForServerUrl(stackUrl, { serverId: 'manual-id' }, credentials)).toBe(true);
        await expect(resolveBootCredentials('web')).resolves.toEqual(credentials);
        expect(getActiveServerSnapshot().serverId).toBe('manual-id');
        expect(await TokenStorage.getCredentialsForServerUrl(stackUrl, { serverId: 'manual-id' })).toEqual(credentials);
    });

    it('does not rewrite an equivalent stack relay profile url when terminal-connect boot uses another loopback alias', async () => {
        const storageScope = 'resolve_boot_stack_alias';
        vi.stubEnv('EXPO_PUBLIC_HAPPY_STORAGE_SCOPE', storageScope);
        stubWebRuntime('http://happier-stack.localhost:24541/terminal/connect#key=abc123&server=http%3A%2F%2Flocalhost%3A24541');
        const namedUrl = 'http://happier-stack.localhost:24541';
        runtime.backend.setItem(`${scopedStorageId('server-profiles', storageScope)}:server-state-v1`, JSON.stringify({
            activeServerIdIsExplicit: true, activeServerId: 'stack-id', servers: {
                'stack-id': { id: 'stack-id', name: 'Stack Seeded', serverUrl: namedUrl, createdAt: 100, updatedAt: 200, lastUsedAt: 300, source: 'stack-env' },
            },
        }));
        resetServerProfilesRuntimeForTests();
        const credentials = { token: 'stored-stack-token', secret: legacySecret };
        expect(await TokenStorage.setCredentialsForServerUrl(namedUrl, { serverId: 'stack-id' }, credentials)).toBe(true);
        await expect(resolveBootCredentials('web')).resolves.toEqual(credentials);
        expect(getActiveServerId()).toBe('stack-id');
        expect(getActiveServerUrl()).toBe(namedUrl);
        expect(await TokenStorage.getCredentialsForServerUrl('http://localhost:24541', { serverId: 'stack-id' })).toEqual(credentials);
    });

    it('boots a destination in its saved Home and Account without changing the main device Home', async () => {
        enableStackDesktop();
        const main = await retainHome(stackUrl, { token: 'main-token' });
        const credentials = { token: `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'window-account' })))}.signature` };
        const target = await saveHomeCredentials('https://window-home.example.test', credentials);
        const { resolveDesktopAppWindowBootCredentials } = await import('@/desktop/window/appWindowBoot');
        const original = runtime.invoke.getMockImplementation()!;
        runtime.invoke.mockImplementation(async (command, args) => command === 'desktop_app_window_read'
            ? { windowId: 'window-a', accountId: 'window-account', homeId: target.id, layoutId: 'layout-a', selectedAddress: { kind: 'session', sessionId: 'session-a' } }
            : original(command, args));
        stubWebRuntime('http://localhost:8081/desktop/window');

        await expect(resolveDesktopAppWindowBootCredentials('web')).resolves.toEqual(credentials);
        expect(getActiveServerId()).toBe(target.id);
        expect(getDeviceDefaultServerId()).toBe(main.serverId);
        expect(runtime.invoke.mock.calls.filter(([command]) => command === 'desktop_app_window_read')).toHaveLength(1);

        // A restored record is context, never authority to borrow a different Account's bearer.
        expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.id }, {
            token: `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'next-account' })))}.signature`,
        })).toBe(true);
        await expect(resolveDesktopAppWindowBootCredentials('web')).resolves.toBeNull();
        expect(runtime.invoke).toHaveBeenCalledWith('desktop_app_window_ready', { failure: 'metadata_unavailable' });
    });

    it.each([null, { invalid: true }])('settles hidden destination boot when native metadata is unavailable (%j)', async metadata => {
        enableStackDesktop();
        const original = runtime.invoke.getMockImplementation()!;
        runtime.invoke.mockImplementation(async (command, args) => command === 'desktop_app_window_read' ? metadata : original(command, args));
        const { resolveDesktopAppWindowBootCredentials } = await import('@/desktop/window/appWindowBoot');
        await expect(resolveDesktopAppWindowBootCredentials('web')).resolves.toBeNull();
        expect(runtime.invoke).toHaveBeenCalledWith('desktop_app_window_ready', { failure: 'metadata_unavailable' });
    });

    it('does not reimport desktop access.key after observed sign-out', async () => {
        stubWebRuntime('http://localhost:8081/');
        enableStackDesktop();
        const original = { token: 'desktop-signed-out-token' };
        await saveHomeCredentials(stackUrl, original);
        expect(await resolveBootCredentials('web')).toEqual(original);
        const { serverId, serverUrl } = getActiveServerSnapshot();
        expect(await TokenStorage.removeCredentialsForServerUrl(serverUrl, { serverId })).toBe(true);

        await expect(resolveBootCredentials('web')).resolves.toBeNull();
        expect(runtime.invoke).not.toHaveBeenCalledWith('desktop_read_stack_boot_credentials', undefined);
        await expectStoredCredentials(serverUrl, null);
    });

    it('settles the hidden destination when authoritative draft storage fails before its route can mount', async () => {
        enableStackDesktop();
        const { runDesktopAppWindowBootSequence } = await import('@/desktop/window/appWindowBoot');
        const failure = new Error('Draft storage failed with private retained content');
        let painted = false;
        await expect(runDesktopAppWindowBootSequence({
            loadFonts: async () => {}, sodiumReady: Promise.resolve(), resolveCredentials: async () => null,
            prepareWarmCache: async () => {}, prepareSessionDrafts: async () => { throw failure; },
            prepareTranslations: async () => {}, restoreSync: null, onReady: () => { painted = true; },
        })).rejects.toBe(failure);
        expect(painted).toBe(false);
        expect(runtime.invoke.mock.calls).toEqual([['desktop_app_window_ready', { failure: 'presentation_unavailable' }]]);
    });
});
