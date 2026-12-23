import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import * as SecureStore from 'expo-secure-store';
import { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryListResponseV1Schema } from '@happier-dev/protocol/account/authoringMemory';
import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, AccountSignInsRevokeOutputSchema } from '@happier-dev/protocol/auth/accountSignIns';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { stubBrowserEventWindowForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import tweetnacl from 'tweetnacl';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { encodeBase64 } from '@/encryption/base64';
import { lastSignInMethodState, onboardingAuthHistoryState, onboardingHistoryState } from '@/sync/domains/state/onboardingUiState';

// Analytics is an external service boundary; the logout ordering contract observes it.
vi.mock('@/track', () => ({
    trackLogout: vi.fn(),
    initializeTracking: vi.fn(),
    tracking: null,
}));

const desktopEvents = new Map<string, Set<(event: { payload: unknown }) => void>>();

// Exercise the real native SDK through the OS invoke/callback boundary. Dynamic
// imports in the real Auth/Sync graph can execute outside Vitest's module mocks.
function installDesktopBoundary(handle: (command: string, args?: Record<string, unknown>) => unknown = () => undefined) {
    const callbacks = new Map<number, (event: { payload: unknown }) => void>();
    const subscriptions = new Map<number, { event: string; callback: (event: { payload: unknown }) => void }>();
    let nextId = 0;
    const unregisterListener = (_event: string, id: number) => {
        const subscription = subscriptions.get(id);
        if (subscription) desktopEvents.get(subscription.event)?.delete(subscription.callback);
        subscriptions.delete(id);
    };
    const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === 'plugin:event|listen') {
            const event = String(args?.event);
            const callback = callbacks.get(Number(args?.handler));
            if (!callback) throw new Error('Native callback is missing');
            const id = ++nextId;
            const listeners = desktopEvents.get(event) ?? new Set();
            listeners.add(callback);
            desktopEvents.set(event, listeners);
            subscriptions.set(id, { event, callback });
            return id;
        }
        if (command === 'plugin:event|unlisten') {
            unregisterListener(String(args?.event), Number(args?.eventId));
            return;
        }
        return await handle(command, args);
    });
    const internals = {
        invoke, metadata: { currentWindow: { label: 'main' } },
        transformCallback: (callback: (event: { payload: unknown }) => void) => {
            const id = ++nextId;
            callbacks.set(id, callback);
            return id;
        },
    };
    const primaryWindow = {
        location: { href: 'tauri://localhost/' },
        __TAURI_INTERNALS__: internals,
        __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener },
    };
    vi.stubGlobal('__TAURI_INTERNALS__', internals);
    vi.stubGlobal('window', primaryWindow);
    return { invoke, internals, primaryWindow };
}

// Real Auth, Home profile, connection and Sync owners over the harness network/socket boundaries.
await initializeAuthRouteRuntimeForTests();
const { AuthProvider, getCurrentAuth, setCurrentAuth } = await import('./AuthContext');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const profiles = await import('@/sync/domains/server/serverProfiles');
const connection = await import('@/sync/runtime/orchestration/connectionManager');
const { sync } = await import('@/sync/sync');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { trackLogout } = await import('@/track');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { saveExpoPushTokenGeneration } = await import('@/sync/domains/state/pushTokenRegistration');
const { accountDirectoryCredentialStorage } = await import('@/auth/accountDirectory/accountDirectoryCredentialStorage');
const storage = getStorage();

const LEGACY_SECRET = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const contentKeyPair = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(7));

function buildTokenWithSub(sub: string): string {
    return `hdr.${Buffer.from(JSON.stringify({ sub })).toString('base64')}.sig`;
}

/** The Homes' network: Sync bootstrap answers for a Plain Account, push cleanup DELETEs recorded. */
const network = {
    deletes: [] as string[],
    requests: [] as string[],
    beforeDelete: null as ((url: URL) => Promise<void>) | null,
    signOuts: [] as string[],
    beforeSignOut: null as (() => Promise<void>) | null,
    beforeAccountMode: null as (() => Promise<void>) | null,
    refreshBootstrap: null as ((headers: Headers) => Response) | null,
    accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(),
};

function installHomesNetwork(options: Readonly<{
    confirmSignOut?: boolean;
    /** The identity the machine at these addresses states about itself. */
    readIdentity?: () => string;
    migrateAccountEncryptionMode?: (init?: RequestInit) => Response;
    readAuthoringMemory?: () => Promise<Response>;
}> = {}) {
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        network.requests.push(url.href);
        const method = String(init?.method ?? 'GET').toUpperCase();
        if (method === 'DELETE' && url.pathname.startsWith('/v1/push-tokens/')) {
            network.deletes.push(url.href);
            await network.beforeDelete?.(url);
            return Response.json({ success: true });
        }
        if (url.pathname === '/health' || url.pathname === '/v1/auth/ping') return Response.json({ ok: true });
        if (options.confirmSignOut && method === 'POST' && url.pathname === ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1) {
            network.signOuts.push(url.origin);
            await network.beforeSignOut?.();
            return Response.json(AccountSignInsRevokeOutputSchema.parse({ status: 'signed_out' }));
        }
        if (url.pathname === '/v1/auth/refresh/bootstrap' && network.refreshBootstrap) {
            return network.refreshBootstrap(new Headers(init?.headers));
        }
        if (url.pathname === '/v1/account/encryption') {
            return Response.json({ mode: network.accountCurrentness.mode, updatedAt: 1 });
        }
        if (method === 'POST' && url.pathname === '/v1/account/encryption/migrate' && options.migrateAccountEncryptionMode) {
            return options.migrateAccountEncryptionMode(init);
        }
        if (url.pathname === '/v1/account/encryption/currentness') {
            const currentness = network.accountCurrentness;
            await network.beforeAccountMode?.();
            return Response.json(currentness);
        }
        if (url.pathname === '/v1/machines') return Response.json([]);
        if (url.pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
        if (url.pathname === AUTHORING_MEMORY_ROUTE_V1) {
            return options.readAuthoringMemory?.() ?? Response.json(AuthoringMemoryListResponseV1Schema.parse({ rows: [] }));
        }
        if (url.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return Response.json(createPlainProjectAccountRowListFixture());
        if (url.pathname === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ features: {
            encryption: { plaintextStorage: { enabled: true } }, e2ee: { keylessAccounts: { enabled: true } },
        }, ...(options.readIdentity ? { capabilities: { serverIdentity: { serverIdentityId: options.readIdentity() } } } : {}) }));
        return new Response('{}', { status: 404 });
    });
}

let homeSequence = 0;

/** Saved Homes with stable identities; each test gets its own so device caches never carry over. */
async function prepareHomes<const Name extends string>(...names: Name[]) {
    const sequence = homeSequence++;
    const homes = {} as Record<Name, { serverId: string; serverUrl: string }>;
    for (const name of names) {
        const profile = await profiles.upsertServerProfile({ serverUrl: `https://home-${name}-${sequence}.example.test`, name: `Home ${name}` });
        const serverId = `srv_login_home_${name}_${sequence}`;
        await profiles.setServerProfileIdentityForUrl(profile.serverUrl, serverId);
        homes[name] = { serverId, serverUrl: profile.serverUrl };
    }
    return homes;
}

async function focusHome(home: Readonly<{ serverId: string }>) {
    await profiles.setActiveServerId(home.serverId);
}

async function storeCredentials(home: Readonly<{ serverId: string; serverUrl: string }>, credentials: AuthCredentials) {
    expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.serverId }, credentials)).toBe(true);
}

async function readCredentials(home: Readonly<{ serverId: string; serverUrl: string }>) {
    return await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.serverId });
}

async function markFirstKeyCustody(home: Readonly<{ serverId: string; serverUrl: string }>, accountId: string) {
    await expect(TokenStorage.setPendingExternalAuth({
        provider: 'github',
        proof: 'proof',
        secret: 'secret',
        serverId: home.serverId,
        serverUrl: home.serverUrl,
        accountEncryptionFirstKey: {
            accountId,
            requestDigest: `aemrb1_${'A'.repeat(43)}`,
            requestJson: '{}',
            pending: 'pending',
            createdAt: Date.now(),
            expiresAt: Date.now() + 60_000,
            migrationSubmissionAttempted: true,
        },
    }, { serverUrl: home.serverUrl, serverId: home.serverId })).resolves.toBe(true);
}

function pushTokenDeletes(...homes: ReadonlyArray<Readonly<{ serverUrl: string }>>): string[] {
    const origins = homes.map(home => new URL(home.serverUrl).origin);
    return network.deletes.filter(url => origins.includes(new URL(url).origin)).sort();
}

function pushTokenDeleteUrls(home: Readonly<{ serverUrl: string }>, tokens: readonly string[]): string[] {
    return tokens.map(token => `${home.serverUrl}/v1/push-tokens/${encodeURIComponent(token)}`);
}

function countCurrentnessReads(home: Readonly<{ serverUrl: string }>): number {
    return network.requests.filter(url => url === `${home.serverUrl}/v1/account/encryption/currentness`).length;
}

async function mountAuth(initialCredentials: AuthCredentials | null) {
    return await renderScreen(<AuthProvider initialCredentials={initialCredentials}><></></AuthProvider>);
}

describe('AuthContext.login', () => {
    beforeEach(async () => {
        await connection.disconnectActiveServerConnection();
        network.deletes = [];
        network.requests = [];
        network.beforeDelete = null;
        network.signOuts = [];
        network.beforeSignOut = null;
        network.beforeAccountMode = null;
        network.refreshBootstrap = null;
        network.accountCurrentness = createPlainAccountEncryptionCurrentnessFixture();
        installHomesNetwork();
        setCurrentAuth(null);
        vi.mocked(trackLogout).mockClear();
    });

    afterEach(async () => {
        await standardCleanup();
        await connection.disconnectActiveServerConnection();
        vi.restoreAllMocks();
        setCurrentAuth(null);
        vi.unstubAllGlobals();
        desktopEvents.clear();
    });

    it('stores a refresh credential after a new keyless sign-in applies the Home', async () => {
        const { refresh: home } = await prepareHomes('refresh');
        await focusHome(home);
        const issue = (generation: number) => `hdr.${Buffer.from(JSON.stringify({ sub: 'account-a', sid: 'sign-in-a',
            generation, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.sig`;
        const old = issue(0);
        const next = issue(1);
        let bootstrapAuthorization: string | null = null;
        network.refreshBootstrap = headers => {
            bootstrapAuthorization = headers.get('Authorization');
            return Response.json({ token: next, refreshCredential: 'hpr1.sign-in-a.secret' });
        };
        const screen = await mountAuth(null);
        try {
            await act(async () => {
                await expect(getCurrentAuth()!.loginWithCredentials({ token: old })).resolves.toEqual({ kind: 'completed' });
            });
            await vi.waitFor(async () => {
                expect(bootstrapAuthorization).toBe(`Bearer ${old}`);
                await expect(readCredentials(home)).resolves.toMatchObject({ token: next,
                    refreshCredential: 'hpr1.sign-in-a.secret' });
            });
        } finally {
            await screen.unmount();
        }
    });

    it('keeps non-selected Home requests at zero across explicit web bootstrap and sign-in with a historical descriptor endpoint', async () => {
        const { entry: selected, retained } = await prepareHomes('entry', 'retained');
        await focusHome(retained);
        const historicalUrl = 'https://historical-entry.example.test';
        await profiles.adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: selected.serverId,
                canonicalServerUrl: selected.serverUrl, revision: 1,
                endpoints: [{ kind: 'https', url: historicalUrl }] },
            source: 'manual',
        });
        const location = { href: `https://app.example.test/?server=${encodeURIComponent(selected.serverUrl)}` };
        vi.stubGlobal('document', {});
        vi.stubGlobal('window', { location, history: { state: null,
            replaceState: (_state: unknown, _title: string, relativeUrl: string) => {
                location.href = new URL(relativeUrl, location.href).href;
            } } });
        const { bootstrapActiveServerFromWebLocation, commitWebServerUrlOverride } = await import('@/sync/domains/server/url/bootstrapActiveServerFromWebLocation');
        await bootstrapActiveServerFromWebLocation({ scope: 'tab' });
        const sockets: string[] = [];
        installDisconnectedServerSocketBoundary((_socket, url) => {
            if (typeof url === 'string') sockets.push(new URL(url).origin);
        });
        const screen = await mountAuth(null);
        try {
            await act(async () => {
                await commitWebServerUrlOverride({ action: { kind: 'refresh_auth', serverUrl: selected.serverUrl },
                    switchServer: async () => { throw new Error('already bootstrapped'); },
                    refreshAuth: () => getCurrentAuth()!.refreshFromActiveServer() });
                await expect(getCurrentAuth()!.loginWithCredentials({ token: buildTokenWithSub('entry-account') }))
                    .resolves.toEqual({ kind: 'completed' });
            });
            expect(network.requests.length).toBeGreaterThan(0);
            expect(network.requests.filter((url) => new URL(url).origin !== selected.serverUrl)).toEqual([]);
            expect(sockets.filter((origin) => origin !== selected.serverUrl)).toEqual([]);
            const { resolveWizardAuthReturnToRoute } = await import('@/components/onboarding/state/wizardResume');
            expect(resolveWizardAuthReturnToRoute()).toBe(`/?server=${encodeURIComponent(selected.serverUrl)}`);
            expect(profiles.getActiveServerSnapshot()).toMatchObject({ serverId: selected.serverId,
                serverUrl: selected.serverUrl, runtimeOrigin: selected.serverUrl });
        } finally {
            installDisconnectedServerSocketBoundary();
            await screen.unmount();
        }
    });

    it('closes outgoing Account windows after logout guards and before removing only the addressed Home credential', async () => {
        const { a, b } = await prepareHomes('a', 'b');
        const outgoing = { token: buildTokenWithSub('desktop-outgoing') };
        const other = { token: buildTokenWithSub('desktop-outgoing') };
        await storeCredentials(a, outgoing);
        await storeCredentials(b, other);
        await focusHome(a);
        const directoryTarget = { endpoint: 'https://desktop-accounts.example.test', serverIdentityId: 'desktop-directory' };
        await accountDirectoryCredentialStorage.set(directoryTarget, { token: buildTokenWithSub('directory-owner') });
        const order: string[] = [];
        const { invoke } = installDesktopBoundary(async (command, args) => {
            if (command !== 'desktop_app_windows_teardown') return;
            expect(args).toEqual({ scopes: [{ serverId: a.serverId, accountId: 'desktop-outgoing' }] });
            order.push('teardown');
        });
        const screen = await mountAuth(outgoing);
        try {
            await act(async () => {
                await getCurrentAuth()!.logout({
                    target: a, expectedCredentials: outgoing,
                    beforeMutation: () => { order.push('guarded-effect'); },
                });
            });
            expect(order).toEqual(['guarded-effect', 'teardown']);
            expect(invoke.mock.calls.filter(([command]) => command === 'desktop_app_windows_teardown')).toHaveLength(1);
            expect(await readCredentials(a)).toBeNull();
            expect(await readCredentials(b)).toEqual(other);
            expect(await accountDirectoryCredentialStorage.get(directoryTarget)).toEqual({ token: buildTokenWithSub('directory-owner') });
        } finally { await screen.unmount(); }
    });

    it('closes replaced Account windows once before publishing the new credential, with no teardown for token refresh or Home navigation', async () => {
        const { a, b } = await prepareHomes('a', 'b');
        const outgoing = { token: buildTokenWithSub('desktop-account-a') };
        const incoming = { token: buildTokenWithSub('desktop-account-b') };
        await storeCredentials(a, outgoing);
        await storeCredentials(b, { token: buildTokenWithSub('desktop-home-b') });
        await focusHome(a);
        const { invoke } = installDesktopBoundary(async (command, args) => {
            if (command !== 'desktop_app_windows_teardown') return;
            expect(args).toEqual({ scopes: [{ serverId: a.serverId, accountId: 'desktop-account-a' }] });
            expect(getCurrentAuth()?.credentials).toEqual(outgoing);
        });
        const screen = await mountAuth(outgoing);
        try {
            await act(async () => { await getCurrentAuth()!.loginWithCredentials(incoming); });
            expect(invoke.mock.calls.filter(([command]) => command === 'desktop_app_windows_teardown')).toHaveLength(1);
            expect(await readCredentials(a)).toEqual(incoming);
            invoke.mockClear();
            await act(async () => { await getCurrentAuth()!.loginWithCredentials({ token: `${incoming.token}-refreshed` }); });
            await act(async () => { await focusHome(b); await getCurrentAuth()!.refreshFromActiveServer(); });
            expect(invoke.mock.calls.filter(([command]) => command === 'desktop_app_windows_teardown')).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('leaves Account windows interactive when the pre-mutation logout guard cancels', async () => {
        const { home } = await prepareHomes('home');
        const credentials = { token: buildTokenWithSub('desktop-cancelled') };
        await storeCredentials(home, credentials);
        await focusHome(home);
        const { invoke } = installDesktopBoundary();
        const screen = await mountAuth(credentials);
        try {
            await expect(getCurrentAuth()!.logout({ beforeMutation: () => { throw new Error('cancelled'); } })).rejects.toThrow('cancelled');
            expect(invoke.mock.calls.filter(([command]) => command === 'desktop_app_windows_teardown')).toHaveLength(0);
            expect(await readCredentials(home)).toEqual(credentials);
        } finally { await screen.unmount(); }
    });

    it('retires every forgotten Account once in one native lifecycle operation for all-credentials logout', async () => {
        const { a, b, c } = await prepareHomes('a', 'b', 'c');
        const outgoing = { token: buildTokenWithSub('desktop-forget-all-a') };
        await storeCredentials(a, outgoing);
        await storeCredentials(b, { token: buildTokenWithSub('desktop-forget-all-b') });
        await storeCredentials(c, outgoing);
        await focusHome(a);
        const { invoke } = installDesktopBoundary();
        const screen = await mountAuth(outgoing);
        try {
            await act(async () => { await getCurrentAuth()!.logout({ scope: 'all-credentials' }); });
            const teardownCalls = invoke.mock.calls.filter(([command]) => command === 'desktop_app_windows_teardown');
            expect(teardownCalls).toHaveLength(1);
            expect(teardownCalls[0]?.[1]?.scopes).toEqual(expect.arrayContaining([
                { serverId: a.serverId, accountId: 'desktop-forget-all-a' },
                { serverId: b.serverId, accountId: 'desktop-forget-all-b' },
                { serverId: c.serverId, accountId: 'desktop-forget-all-a' },
            ]));
            expect(await readCredentials(a)).toBeNull();
            expect(await readCredentials(b)).toBeNull();
            expect(await readCredentials(c)).toBeNull();
        } finally { await screen.unmount(); }
    });

    it('refreshes stale primary auth from persisted credentials when native completes an Account teardown', async () => {
        const { home } = await prepareHomes('home');
        const outgoing = { token: buildTokenWithSub('desktop-stale-primary') };
        await storeCredentials(home, outgoing);
        await focusHome(home);
        await connection.switchConnectionToActiveServer();
        installDesktopBoundary();
        const screen = await mountAuth(outgoing);
        try {
            expect(getCurrentAuth()?.credentials).toEqual(outgoing);
            expect(sync.getCredentials()).toEqual(outgoing);
            await vi.waitFor(() => expect(desktopEvents.get('desktopAppWindow://account-teardown')?.size).toBe(1));
            // The other realm commits the persisted mutation before broadcasting it to the mounted primary.
            await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.serverId });
            await act(async () => {
                for (const listener of desktopEvents.get('desktopAppWindow://account-teardown') ?? []) {
                    listener({ payload: { sourceWindowLabel: 'destination_other', mutations: [
                        { kind: 'credentials_removed', serverId: home.serverId, serverUrl: home.serverUrl },
                    ] } });
                }
                await vi.waitFor(() => expect(sync.getCredentials()).toBeNull());
            });
            expect(getCurrentAuth()?.credentials).toBeNull();
        } finally { await screen.unmount(); }
    });

    it('routes secondary logout to the primary admitted mutation without sending a bearer or losing its guard ordering', async () => {
        const { home } = await prepareHomes('home');
        const outgoing = { token: buildTokenWithSub('desktop-secondary-account') };
        await storeCredentials(home, outgoing);
        await focusHome(home);
        await connection.switchConnectionToActiveServer();
        const order: string[] = [];
        const { invoke, internals, primaryWindow } = installDesktopBoundary(async (command, args) => {
            if (command === 'desktop_app_windows_teardown') order.push('teardown');
            if (command === 'desktop_app_windows_auth_changed') {
                // Native emit returns without awaiting renderer credential readers.
                // The committed persisted outcome is asserted after logout settles below.
                order.push('committed');
                for (const listener of desktopEvents.get('desktopAppWindow://account-teardown') ?? []) {
                    listener({ payload: { sourceWindowLabel: 'main', mutations: args?.mutations } });
                }
            }
            const event = command === 'desktop_window_emit_action' ? 'desktopWindow://action'
                : command === 'desktop_window_emit_action_result' ? 'desktopWindow://action-result' : null;
            if (event) {
                expect(JSON.stringify(args?.payload)).not.toContain(outgoing.token);
                for (const listener of desktopEvents.get(event) ?? []) listener({ payload: args?.payload });
            }
        });
        const primary = await mountAuth(outgoing);
        let secondary: Awaited<ReturnType<typeof mountAuth>> | undefined;
        try {
            await vi.waitFor(() => expect(desktopEvents.get('desktopWindow://action')?.size).toBe(1));
            internals.metadata.currentWindow.label = 'destination_test';
            vi.stubGlobal('window', { ...primaryWindow, location: { href: 'tauri://localhost/desktop/window?id=test' } });
            secondary = await mountAuth(outgoing);
            await act(async () => {
                await getCurrentAuth()!.logout({ beforeMutation: () => { order.push('guarded-effect'); } });
            });
            expect(order).toEqual(['guarded-effect', 'teardown', 'committed']);
            expect(invoke.mock.calls.filter(([command]) => command === 'desktop_window_emit_action')).toHaveLength(1);
            expect(invoke.mock.calls.filter(([command]) => command === 'desktop_app_windows_teardown')).toHaveLength(1);
            expect(await readCredentials(home)).toBeNull();
            // The primary owner, rather than only the originating secondary, retired its auth.
            expect(getCurrentAuth()?.credentials).toBeNull();
            internals.metadata.currentWindow.label = 'main';
            vi.stubGlobal('window', primaryWindow);
            await secondary.unmount();
            secondary = undefined;
            expect(sync.getCredentials()).toBeNull();
        } finally { await secondary?.unmount(); await primary.unmount(); }
    });

    it('keeps the session authenticated while a login-triggered server refresh is still rebinding credentials', async () => {
        const { home } = await prepareHomes('home');
        await focusHome(home);
        const previousState = storage.getState();
        onboardingAuthHistoryState.set('completed', false);
        storage.setState(state => ({ settings: settingsParse({ ...state.settings,
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } } }) }));
        // Hold the login-triggered rebind inside its Sync bootstrap.
        const rebindStarted = createDeferred<void>();
        const releaseRebind = createDeferred<void>();
        network.beforeAccountMode = async () => {
            rebindStarted.resolve();
            await releaseRebind.promise;
        };
        const credentials = { token: buildTokenWithSub('server-test'), secret: LEGACY_SECRET };
        network.accountCurrentness = createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
        const screen = await mountAuth(null);
        let refresh: Promise<void> | undefined;
        try {
            const auth = getCurrentAuth()!;
            const device = (await import('@/sync/domains/state/persistenceStorage')).getPersistenceStorage();
            const localWrites = vi.spyOn(device, 'set');
            await act(async () => {
                await expect(auth.login(credentials.token, credentials.secret)).resolves.toEqual({ kind: 'completed' });
                await rebindStarted.promise;
            });
            expect(getCurrentAuth()).toMatchObject({ isAuthenticated: true, credentials });
            // The device remembers a completed sign-in even when the UI settings Action surface is disabled.
            expect(device.getString('ui-state:onboarding-auth-history-v1:completed')).toBe('true');
            expect(localWrites.mock.calls.filter(([key]) => key === 'local-settings')).toHaveLength(0);
            localWrites.mockRestore();

            // A refresh issued while the rebind is in flight settles with it and keeps the session.
            refresh = auth.refreshFromActiveServer();
            expect(getCurrentAuth()?.isAuthenticated).toBe(true);
            await act(async () => {
                releaseRebind.resolve();
                await refresh;
            });
            expect(getCurrentAuth()).toMatchObject({ isAuthenticated: true, credentials });
        } finally {
            releaseRebind.resolve();
            await act(async () => { await refresh?.catch(() => undefined); });
            await screen.unmount();
            storage.setState(previousState, true);
        }
    });

    it('shares the sign-in Settings and Project rows read, then takes fresh storage authority after a mode change', async () => {
        const { currentness: home } = await prepareHomes('currentness');
        await focusHome(home);
        const accountId = 'bootstrap-currentness';
        const credentials = { token: buildTokenWithSub(accountId) };
        const plain = createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 0 });
        // The mode change installs Account encryption material. This sign-in only has a bearer.
        const encrypted = {
            ...createAccountEncryptionCurrentnessFixtureForCredentials({ ...credentials, secret: LEGACY_SECRET }),
            version: 2, updatedAt: 2, settingsVersion: 1,
        };
        const bootstrapStarted = createDeferred<void>();
        const releaseBootstrap = createDeferred<void>();
        network.accountCurrentness = plain;
        network.beforeAccountMode = async () => {
            if (network.accountCurrentness !== plain) return;
            bootstrapStarted.resolve();
            await releaseBootstrap.promise;
        };
        const { AccountEncryptionMigrateRequestSchema, migrateAccountEncryptionMode } = await import('@/sync/api/account/apiAccountEncryptionMigrate');
        const empty = { action: 'assert_empty' } as const;
        const migration = AccountEncryptionMigrateRequestSchema.parse({
            toMode: 'e2ee', expectedAccountVersion: plain.version, expectedSettingsVersion: 0,
            expectedSigningKeyFingerprint: null, expectedContentKeyFingerprint: null,
            settingsContent: { t: 'encrypted', c: 'fixture-ciphertext' },
            keyProof: { v: 1, publicKey: 'fixture-key', signature: 'fixture-signature',
                contentPublicKey: 'fixture-content-key', contentPublicKeySig: 'fixture-content-signature' },
            connectedServices: empty, automations: empty, machines: empty, todos: empty,
            artifacts: empty, sessions: empty, reviewComments: empty, sessionOrganization: empty, pets: empty,
        });
        installHomesNetwork({ migrateAccountEncryptionMode: init => {
            expect(JSON.parse(String(init?.body))).toEqual(migration);
            network.accountCurrentness = encrypted;
            return Response.json({ success: true, mode: 'e2ee', accountVersion: 2, settingsVersion: 1 });
        } });
        const screen = await mountAuth(null);
        let projectRefresh: ReturnType<typeof sync.refreshProjectAccountRows> | undefined;
        try {
            await act(async () => {
                await expect(getCurrentAuth()!.loginWithCredentials(credentials)).resolves.toEqual({ kind: 'completed' });
                await bootstrapStarted.promise;
            });
            // Exercise the applied Home's real Project reader while Sync still
            // awaits the Settings observation. Each uses the incumbent Account.
            await act(async () => { projectRefresh = sync.refreshProjectAccountRows(); });
            expect.soft(countCurrentnessReads(home)).toBe(1);

            const { fetchAccountEncryptionIdentity } = await import('@/sync/api/account/apiAccountEncryptionMode');
            const { createUiProjectAccountRowsCodec } = await import('@/sync/api/account/apiProjectAccountRows');
            const { createServerFetchForActiveServer } = await import('@/sync/http/client');
            const { apiSocket } = await import('@/sync/api/session/apiSocket');
            const { serverUrl: endpoint, serverId, generation } = profiles.getActiveServerSnapshot();
            const readTransport = apiSocket.createReadTransportForActiveServer({ endpoint, serverId, generation });
            expect(readTransport).toBeDefined();
            const request = createServerFetchForActiveServer({ serverId, generation }, { credentials });
            await expect(migrateAccountEncryptionMode(credentials, migration, { target: home, retry: 'none' }))
                .resolves.toMatchObject({ mode: 'e2ee' });
            const beforeFreshAuthority = countCurrentnessReads(home);
            const codec = createUiProjectAccountRowsCodec(credentials, {
                request, readTransport, serverId: home.serverId, assertCurrent: () => {},
            });
            // The committed E2EE mode cannot produce a write cipher for this
            // keyless device, even though its earlier Plain read is still held.
            await expect(codec.resolveWriteCipher()).rejects.toMatchObject({ reason: 'encryption-material-unavailable' });
            expect(countCurrentnessReads(home) - beforeFreshAuthority).toBe(1);

            const beforeNewIdentity = countCurrentnessReads(home);
            await expect(fetchAccountEncryptionIdentity(credentials, { request, readTransport, usage: 'identity' }))
                .resolves.toMatchObject({ mode: 'e2ee' });
            expect(countCurrentnessReads(home) - beforeNewIdentity).toBe(1);

            releaseBootstrap.resolve();
            await expect(projectRefresh).resolves.toEqual({ status: 'ready' });
        } finally {
            releaseBootstrap.resolve();
            await projectRefresh?.catch(() => undefined);
            await screen.unmount();
        }
    });

    it('serves the boot currentness read to Project rows and recent paths used by New Session', async () => {
        // Home only launches Project rows on reader demand. The mounted paths
        // reader asks for Authoring Memory independently of that demand.
        stubBrowserEventWindowForTests('http://localhost/');
        const { ['authoring-currentness']: home } = await prepareHomes('authoring-currentness');
        await focusHome(home);
        network.accountCurrentness = createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 0 });
        const memoryListStarted = createDeferred<void>();
        const releaseMemoryList = createDeferred<void>();
        const recentPaths = [{ machineId: 'machine-for-new-session', path: '/recent-repo' }];
        installHomesNetwork({ readAuthoringMemory: async () => {
            memoryListStarted.resolve();
            await releaseMemoryList.promise;
            return Response.json(AuthoringMemoryListResponseV1Schema.parse({ rows: [{
                key: 'recentMachinePaths', revision: 1, content: { t: 'plain', v: recentPaths },
            }] }));
        } });
        const { useAuthoringMemoryField } = await import('@/sync/domains/state/storage');
        let visiblePaths: ReturnType<typeof useAuthoringMemoryField<'recentMachinePaths'>> = [];
        function RecentPathsReader() {
            visiblePaths = useAuthoringMemoryField('recentMachinePaths');
            return null;
        }
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><RecentPathsReader /></AuthProvider>);
        try {
            await act(async () => {
                await expect(getCurrentAuth()!.loginWithCredentials({ token: buildTokenWithSub('authoring-currentness') }))
                    .resolves.toEqual({ kind: 'completed' });
            });
            await memoryListStarted.promise;
            // The Account read that opened this sign-in still serves both readers while the first socket connects.
            await act(async () => { await expect(sync.refreshProjectAccountRows()).resolves.toEqual({ status: 'ready' }); });
            await act(async () => { releaseMemoryList.resolve(); });
            await vi.waitFor(() => expect(visiblePaths).toEqual(recentPaths));
            expect(countCurrentnessReads(home)).toBe(1);
        } finally {
            releaseMemoryList.resolve();
            await screen.unmount();
        }
    });

    it('stores an exact-target Home credential without replacing the newly focused Home auth projection', async () => {
        const { a: homeA, b: homeB } = await prepareHomes('a', 'b');
        const homeACredentials = { token: buildTokenWithSub('home-a') };
        const homeBCredentials = { token: buildTokenWithSub('home-b') };
        await storeCredentials(homeB, homeBCredentials);
        await focusHome(homeB);
        await connection.switchConnectionToActiveServer();
        const screen = await mountAuth(homeBCredentials);

        try {
            await act(async () => {
                await expect(getCurrentAuth()!.loginWithCredentials(homeACredentials, { target: homeA }))
                    .resolves.toEqual({ kind: 'completed' });
            });

            await expect(readCredentials(homeA)).resolves.toEqual(homeACredentials);
            expect(getCurrentAuth()).toMatchObject({ isAuthenticated: true, credentials: homeBCredentials });
            // The focused connection still runs Home B's Account.
            expect(connection.getAppliedActiveServerId()).toBe(homeB.serverId);
            expect(sync.getCredentials()).toEqual(homeBCredentials);
        } finally {
            await screen.unmount();
        }
    });

    it('does not publish exact-target credentials after focus changes before they are applied', async () => {
        const { a: homeA, b: homeB } = await prepareHomes('a', 'b');
        const homeACredentials = { token: buildTokenWithSub('home-a') };
        await focusHome(homeA);
        const screen = await mountAuth(null);
        const writeStarted = createDeferred<void>();
        const releaseWrite = createDeferred<void>();
        const deleteSecureStore = SecureStore.deleteItemAsync;
        let held = false;
        // Hold the sign-in after its save, where it clears Home A's sign-out intent: focus moves to Home B during that await.
        vi.spyOn(SecureStore, 'deleteItemAsync').mockImplementation(async key => {
            if (!held && key.includes('home_deliberate_sign_out')) {
                held = true;
                writeStarted.resolve();
                await releaseWrite.promise;
            }
            return await deleteSecureStore(key);
        });
        let login: Promise<unknown> | undefined;
        try {
            await act(async () => {
                login = getCurrentAuth()!.loginWithCredentials(homeACredentials, { target: homeA, signInMethodId: 'email_password' });
                void login.catch(() => undefined);
                await writeStarted.promise;
                await focusHome(homeB);
                await connection.switchConnectionToActiveServer();
            });
            await act(async () => {
                releaseWrite.resolve();
                await expect(login).resolves.toEqual({ kind: 'completed' });
            });

            await expect(readCredentials(homeA)).resolves.toEqual(homeACredentials);
            expect(getCurrentAuth()).toMatchObject({ isAuthenticated: false, credentials: null });
            expect(connection.getAppliedActiveServerId()).toBe(homeB.serverId);
            expect(sync.getCredentials()).toBeNull();
        } finally {
            releaseWrite.resolve();
            await act(async () => { await login?.catch(() => undefined); });
            await screen.unmount();
        }
    });

    it('clears stale auth state when the active server changes during a login-triggered rebind', async () => {
        const { first, second } = await prepareHomes('first', 'second');
        const credentials = { token: buildTokenWithSub('server-test'), secret: LEGACY_SECRET };
        network.accountCurrentness = createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
        await focusHome(first);
        const screen = await mountAuth(null);

        try {
            const auth = getCurrentAuth()!;
            await act(async () => {
                await auth.login(credentials.token, credentials.secret);
            });
            expect(getCurrentAuth()?.isAuthenticated).toBe(true);

            await focusHome(second);
            await act(async () => {
                await auth.refreshFromActiveServer();
            });

            expect(getCurrentAuth()?.isAuthenticated).toBe(false);
            expect(getCurrentAuth()?.credentials).toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it.each([
        { name: 'a legacy secret', historical: { secret: encodeBase64(new Uint8Array(32).fill(8), 'base64url') } },
        { name: 'an E2EE content key pair', historical: { encryption: {
            publicKey: encodeBase64(contentKeyPair.publicKey),
            machineKey: encodeBase64(contentKeyPair.secretKey),
        } } },
    ])('retains historical keys ($name) during same-Account refresh until confirmed Forget discards them', async ({ historical }) => {
        const { home } = await prepareHomes('home');
        await focusHome(home);
        const token = buildTokenWithSub('server-test');
        const initialCredentials = { token, ...historical } as AuthCredentials;
        await storeCredentials(home, initialCredentials);
        const screen = await mountAuth(initialCredentials);

        try {
            const auth = getCurrentAuth()!;
            await act(async () => {
                await expect(auth.loginWithCredentials({ token })).resolves.toEqual({ kind: 'completed' });
            });
            await expect(readCredentials(home)).resolves.toEqual(initialCredentials);
            expect(getCurrentAuth()).toMatchObject({ isAuthenticated: true, credentials: initialCredentials });

            await act(async () => {
                await expect(auth.loginWithCredentials({ token }, { discardHistoricalEncryption: true }))
                    .resolves.toEqual({ kind: 'completed' });
            });
            await expect(readCredentials(home)).resolves.toEqual({ token });
            expect(getCurrentAuth()).toMatchObject({ isAuthenticated: true, credentials: { token } });
        } finally {
            await screen.unmount();
        }
    });

    it.each(['browser', 'desktop'] as const)('asks before a sign-in removes the key saved on this device, and shows it only to the same Account (%s)', async host => {
        if (host === 'desktop') installDesktopBoundary(createDesktopSecureStorageBoundary().invoke);
        const { Modal } = await import('@/modal');
        const { t } = await import('@/text');
        const { home } = await prepareHomes('home');
        await focusHome(home);
        const saved = { token: buildTokenWithSub('server-test'), secret: LEGACY_SECRET };
        const paired = { token: saved.token, encryption: {
            publicKey: encodeBase64(contentKeyPair.publicKey), machineKey: encodeBase64(contentKeyPair.secretKey) } };
        const other = { token: buildTokenWithSub('another-account') };
        await storeCredentials(home, saved);
        const steps: string[] = [];
        const messages: string[] = [];
        let answer = false;
        const show = vi.spyOn(Modal, 'show').mockImplementation(config => {
            const { secret, onDefer } = config.props as { secret: string; onDefer: () => void };
            steps.push(`offered ${secret}`);
            onDefer();
            return 'key-copy';
        });
        const confirm = vi.spyOn(Modal, 'confirm').mockImplementation(async (title, message) => {
            steps.push(title);
            messages.push(message ?? '');
            return title === t('settingsAccount.showRecoveryKey') || answer;
        });
        const screen = await mountAuth(null);
        const signIn = async (credentials: AuthCredentials) => {
            steps.length = 0;
            let result: unknown;
            await act(async () => { result = await getCurrentAuth()!.loginWithCredentials(credentials, { target: home }); });
            return result;
        };
        const question = t('settingsAccount.accountKeyReplacement.title');
        try {
            // The same Account with nothing to lose: its key simply stays.
            await expect(signIn({ token: saved.token })).resolves.toEqual({ kind: 'completed' });
            expect(steps).toEqual([]);
            await expect(readCredentials(home)).resolves.toMatchObject(saved);

            // Whoever signs in to another Account may not own this key: nothing offers to show it.
            await expect(signIn(other)).resolves.toEqual({ kind: 'kept' });
            expect(steps).toEqual([question]);
            expect(messages.at(-1)).toContain(t('settingsAccount.accountKeyReplacement.saveLater'));
            await expect(readCredentials(home)).resolves.toMatchObject(saved);

            // The same Account's paired-device key can't stand in for its recovery key.
            await expect(signIn(paired)).resolves.toEqual({ kind: 'kept' });
            expect(steps).toEqual([t('settingsAccount.showRecoveryKey'), `offered ${LEGACY_SECRET}`, question]);
            expect(messages.at(-1)).not.toContain(t('settingsAccount.accountKeyReplacement.saveLater'));
            await expect(readCredentials(home)).resolves.toMatchObject(saved);

            answer = true;
            await expect(signIn(other)).resolves.toEqual({ kind: 'completed' });
            expect(steps).toEqual([question]);
            await expect(readCredentials(home)).resolves.toEqual(other);
        } finally {
            show.mockRestore();
            confirm.mockRestore();
            await screen.unmount();
        }
    });

    it('closes an open dialog when the Account signs out, and leaves one open while signing in', async () => {
        const { Modal } = await import('@/modal/ModalManager');
        const { home } = await prepareHomes('home');
        await focusHome(home);
        const dialogs = new Set<string>();
        const release = Modal.registerProvider({ isRoot: true, showModal: () => { dialogs.add('open'); return 'open'; },
            hideModal: id => { dialogs.delete(id); }, hideAllModals: () => { dialogs.clear(); }, updateCustomModalProps: () => {} });
        const screen = await mountAuth(null);
        try {
            Modal.show({ component: () => null });
            await act(async () => { await getCurrentAuth()!.loginWithCredentials({ token: buildTokenWithSub('server-test') }); });
            expect(dialogs.size).toBe(1);
            await act(async () => { await getCurrentAuth()!.logout({ localOnly: true }); });
            expect(getCurrentAuth()?.isAuthenticated).toBe(false);
            expect(dialogs.size).toBe(0);
        } finally {
            release();
            await screen.unmount();
        }
    });

    it('remembers how this device last signed in, keeps it across logout, and leaves it for credential replacements', async () => {
        const { clearPersistence } = await import('@/sync/domains/state/persistence');
        await clearPersistence();
        const { home } = await prepareHomes('home');
        await focusHome(home);
        const credentials = { token: buildTokenWithSub('server-test'), secret: LEGACY_SECRET };
        network.accountCurrentness = createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
        const screen = await mountAuth(null);
        try {
            expect(lastSignInMethodState.read('method') ?? null).toBeNull();
            await act(async () => {
                await expect(getCurrentAuth()!.loginWithCredentials(credentials, { signInMethodId: 'email_password' }))
                    .resolves.toEqual({ kind: 'completed' });
            });
            expect(lastSignInMethodState.read('method')).toBe('email_password');

            // A credential replacement that is not a sign-in says nothing about how the person signs in.
            await act(async () => {
                await getCurrentAuth()!.loginWithCredentials(credentials);
            });
            expect(lastSignInMethodState.read('method')).toBe('email_password');

            await act(async () => {
                await getCurrentAuth()!.logout();
            });
            expect(lastSignInMethodState.read('method')).toBe('email_password');
        } finally {
            await screen.unmount();
            await clearPersistence();
        }
    });

    it('keeps the mobile brand hero dismissed after logout', async () => {
        const seenAt = 1_789_222_000_000;
        const { clearPersistence } = await import('@/sync/domains/state/persistence');
        await clearPersistence();
        onboardingHistoryState.set('brandHeroSeenAt', seenAt);
        onboardingAuthHistoryState.set('completed', true);
        const { home } = await prepareHomes('home');
        await focusHome(home);
        const credentials = { token: buildTokenWithSub('server-test'), secret: LEGACY_SECRET };
        network.accountCurrentness = createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
        await storeCredentials(home, credentials);
        const screen = await mountAuth(credentials);

        try {
            await act(async () => {
                await getCurrentAuth()!.logout();
            });

            expect(onboardingHistoryState.read('brandHeroSeenAt')).toBe(seenAt);
            expect(onboardingAuthHistoryState.read('completed')).toBe(true);
            expect(getCurrentAuth()).toMatchObject({ isAuthenticated: false, credentials: null });
        } finally {
            await screen.unmount();
            await clearPersistence();
        }
    });

    it('blocks logout before any auth mutation while marked first-key custody is active', async () => {
        const { home } = await prepareHomes('home');
        await focusHome(home);
        const token = buildTokenWithSub('server-test');
        await storeCredentials(home, { token });
        await connection.switchConnectionToActiveServer();
        await markFirstKeyCustody(home, 'server-test');
        await expect(TokenStorage.readPendingExternalAuthState()).resolves.toMatchObject({
            serverMismatch: false,
            value: { accountEncryptionFirstKey: { migrationSubmissionAttempted: true } },
        });
        const { abandonAccountEncryptionFirstKeyExternalAuth } = await import(
            '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth'
        );
        let recovery: Parameters<typeof abandonAccountEncryptionFirstKeyExternalAuth>[0] | null = null;
        const screen = await mountAuth({ token });

        try {
            const beforeMutation = vi.fn();
            const result = await getCurrentAuth()!.logout({ beforeMutation });

            expect(result).toMatchObject({ kind: 'finish_encryption_setup' });
            expect(beforeMutation).not.toHaveBeenCalled();
            expect(trackLogout).not.toHaveBeenCalled();
            await expect(readCredentials(home)).resolves.toEqual({ token });
            expect(getCurrentAuth()?.isAuthenticated).toBe(true);
            // The focused connection was not retired either.
            expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(true);
            expect(sync.getCredentials()).toEqual({ token });
            if (result.kind !== 'finish_encryption_setup') throw new Error('Expected first-key custody recovery');
            recovery = result.recovery;
        } finally {
            if (recovery) {
                await expect(abandonAccountEncryptionFirstKeyExternalAuth(recovery)).resolves.toEqual({ kind: 'abandoned' });
                await expect(TokenStorage.readPendingExternalAuthState()).resolves.toEqual({ value: null, serverMismatch: false });
            }
            await screen.unmount();
        }
    });

    it('does not mutate auth state when the authorized pre-mutation callback fails', async () => {
        const { home } = await prepareHomes('home');
        await focusHome(home);
        const token = buildTokenWithSub('server-test');
        await storeCredentials(home, { token });
        await connection.switchConnectionToActiveServer();
        const screen = await mountAuth({ token });

        try {
            await expect(getCurrentAuth()!.logout({
                beforeMutation: () => {
                    throw new Error('navigation failed');
                },
            })).rejects.toThrow('navigation failed');

            expect(trackLogout).not.toHaveBeenCalled();
            await expect(readCredentials(home)).resolves.toEqual({ token });
            expect(getCurrentAuth()?.isAuthenticated).toBe(true);
            expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(true);
            expect(sync.getCredentials()).toEqual({ token });
        } finally {
            await screen.unmount();
        }
    });

    it('awaits an authorized asynchronous pre-mutation callback immediately before deleting local credentials', async () => {
        installHomesNetwork({ confirmSignOut: true });
        const { home } = await prepareHomes('home');
        await focusHome(home);
        const token = buildTokenWithSub('server-test');
        await storeCredentials(home, { token });
        const release = createDeferred<void>();
        const beforeMutation = vi.fn(async () => await release.promise);
        const screen = await mountAuth({ token });

        try {
            let result: unknown;
            const logout = getCurrentAuth()!.logout({ beforeMutation }).then(value => { result = value; });
            await vi.waitFor(() => expect(beforeMutation).toHaveBeenCalledTimes(1));

            await expect(readCredentials(home)).resolves.toEqual({ token });
            expect(getCurrentAuth()?.isAuthenticated).toBe(true);
            expect(trackLogout).not.toHaveBeenCalled();

            await act(async () => {
                release.resolve();
                await logout;
            });
            expect(result).toEqual({ kind: 'completed' });
            expect(beforeMutation).toHaveBeenCalledTimes(1);
            expect(trackLogout).toHaveBeenCalledTimes(1);
            await expect(readCredentials(home)).resolves.toBeNull();
            expect(getCurrentAuth()?.isAuthenticated).toBe(false);
        } finally {
            release.resolve();
            await screen.unmount();
        }
    });

    it('removes focused Home credentials and updates local auth before the Home ends its sign-in', async () => {
        installHomesNetwork({ confirmSignOut: true });
        const { home } = await prepareHomes('home');
        await focusHome(home);
        const homeCredentials = { token: buildTokenWithSub('home-a') };
        await storeCredentials(home, homeCredentials);
        saveExpoPushTokenGeneration({ current: 'ExponentPushToken[current]', cleanupPending: null });
        const cleanup = createDeferred<void>();
        network.beforeSignOut = async () => await cleanup.promise;
        const screen = await mountAuth(homeCredentials);
        let logoutPromise: Promise<unknown> | undefined;
        let logoutSettled = false;
        try {
            await act(async () => {
                logoutPromise = getCurrentAuth()!.logout().then((result) => {
                    logoutSettled = true;
                    return result;
                });
                await vi.waitFor(() => expect(network.signOuts).toEqual([home.serverUrl]));
            });

            await expect(readCredentials(home)).resolves.toBeNull();
            await vi.waitFor(() => expect(getCurrentAuth()).toMatchObject({ isAuthenticated: false, credentials: null }));
            expect(logoutSettled, 'its result still waits for the Home').toBe(false);
            cleanup.resolve();
            await act(async () => { await expect(logoutPromise).resolves.toEqual({ kind: 'completed' }); });
        } finally {
            cleanup.resolve();
            await act(async () => { await logoutPromise; });
            await screen.unmount();
        }
    });

    it('signs a phone out while its Home is down', async () => {
        const { home } = await prepareHomes('home');
        await focusHome(home);
        const homeCredentials = { token: buildTokenWithSub('home-a') };
        await storeCredentials(home, homeCredentials);
        saveExpoPushTokenGeneration({ current: 'ExponentPushToken[current]', cleanupPending: null });
        const screen = await mountAuth(homeCredentials);
        setRuntimeFetch(async () => { throw new TypeError('Network request failed'); });
        let logout: Promise<unknown> | undefined;
        try {
            await act(async () => { logout = getCurrentAuth()!.logout(); void logout.catch(() => undefined); });
            await vi.waitFor(async () => { await expect(readCredentials(home)).resolves.toBeNull(); });
            await vi.waitFor(() => expect(getCurrentAuth()).toMatchObject({ isAuthenticated: false, credentials: null }));
            await act(async () => { await expect(logout).resolves.toEqual({ kind: 'completed', homeSignOut: 'unconfirmed' }); });
            // Nothing waits for the Home: a late withdrawal could take the registration of the next sign-in.
            installHomesNetwork();
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 500)); });
            expect(pushTokenDeletes(home)).toEqual([]);
        } finally {
            installHomesNetwork();
            await screen.unmount();
        }
    });

    it.each(['the Home', 'another machine'] as const)('ends the sign-in at a plain-HTTP address only while the Home answers there: %s', async (answers) => {
        const serverId = `srv_plain_http_${homeSequence++}`;
        const serverUrl = `http://${serverId.replaceAll('_', '-')}.example.test`;
        let identity = serverId;
        installHomesNetwork({ confirmSignOut: true, readIdentity: () => identity });
        await profiles.adoptHomeProfile({ source: 'url',
            descriptor: { serverUrl, canonicalServerUrl: serverUrl, homeServerIdentityId: serverId } });
        const home = { serverId, serverUrl };
        const homeCredentials = { token: buildTokenWithSub('plain-http') };
        await storeCredentials(home, homeCredentials);
        await focusHome(home);
        await connection.switchConnectionToActiveServer();
        const screen = await mountAuth(homeCredentials);
        try {
            // Another machine has the address by the time the person signs out.
            if (answers === 'another machine') identity = 'srv_another_machine';
            await act(async () => {
                await expect(getCurrentAuth()!.logout()).resolves.toEqual(answers === 'the Home'
                    ? { kind: 'completed' } : { kind: 'completed', homeSignOut: 'unconfirmed' });
            });
            expect(network.signOuts).toEqual(answers === 'the Home' ? [serverUrl] : []);
            await expect(readCredentials(home)).resolves.toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it('retires the focused Sync identity before logout resolves', async () => {
        const { home } = await prepareHomes('home');
        await focusHome(home);
        const homeCredentials = { token: buildTokenWithSub('home-a') };
        await storeCredentials(home, homeCredentials);
        await connection.switchConnectionToActiveServer();
        expect(sync.getCredentials()).toEqual(homeCredentials);
        const screen = await mountAuth(homeCredentials);
        let syncCredentialsWhenLogoutResolved: unknown = 'unobserved';
        try {
            await act(async () => {
                await getCurrentAuth()!.logout();
                syncCredentialsWhenLogoutResolved = sync.getCredentials();
            });
            expect(syncCredentialsWhenLogoutResolved).toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it('keeps the newly focused Home and Account Service credentials when an earlier Home logout resumes', async () => {
        // These Homes can't end one sign-in, so the push registration is withdrawn by its token.
        const { a: homeA, b: homeB } = await prepareHomes('a', 'b');
        const homeACredentials = { token: buildTokenWithSub('home-a') };
        const homeBCredentials = { token: buildTokenWithSub('home-b') };
        await focusHome(homeA);
        await expect(TokenStorage.clearPendingExternalAuth()).resolves.toBe(true);
        await storeCredentials(homeA, homeACredentials);
        await storeCredentials(homeB, homeBCredentials);
        saveExpoPushTokenGeneration({ current: 'ExponentPushToken[current]', cleanupPending: 'ExponentPushToken[last]' });
        const directoryTarget = { endpoint: 'https://accounts.example.test', serverIdentityId: 'account-service-a' };
        await accountDirectoryCredentialStorage.set(directoryTarget, { token: 'account-service-token' });
        // Home A's best-effort push cleanup is unavailable; that must not fail its logout.
        network.beforeDelete = async (url) => {
            if (url.origin === new URL(homeA.serverUrl).origin) throw new Error('home a cleanup unavailable');
        };

        const resumeLogout = createDeferred<void>();
        const beforeMutation = vi.fn(async () => await resumeLogout.promise);
        const screen = await mountAuth(homeACredentials);
        try {
            const homeALogout = getCurrentAuth()!.logout({ beforeMutation });
            await vi.waitFor(() => expect(beforeMutation).toHaveBeenCalledTimes(1));

            await focusHome(homeB);
            await act(async () => {
                await getCurrentAuth()!.refreshFromActiveServer();
            });
            expect(getCurrentAuth()).toMatchObject({ isAuthenticated: true, credentials: homeBCredentials });

            await act(async () => {
                resumeLogout.resolve();
                await expect(homeALogout).resolves.toEqual({ kind: 'completed', homeSignOut: 'unconfirmed' });
            });

            expect(getCurrentAuth()).toMatchObject({ isAuthenticated: true, credentials: homeBCredentials });
            // The resumed Home A logout did not retire Home B's focused connection.
            expect(connection.getAppliedActiveServerId()).toBe(homeB.serverId);
            expect(sync.getCredentials()).toEqual(homeBCredentials);
            await expect(readCredentials(homeA)).resolves.toBeNull();
            await expect(readCredentials(homeB)).resolves.toEqual(homeBCredentials);
            await expect(accountDirectoryCredentialStorage.get(directoryTarget)).resolves.toMatchObject({ token: 'account-service-token' });
            await vi.waitFor(() => expect(pushTokenDeletes(homeA, homeB)).toEqual(
                pushTokenDeleteUrls(homeA, ['ExponentPushToken[current]', 'ExponentPushToken[last]']).sort(),
            ));
        } finally {
            resumeLogout.resolve();
            await screen.unmount();
        }
    });

    it('explicitly forgets all Home and Account Service credentials without removing Home profiles', async () => {
        installHomesNetwork({ confirmSignOut: true });
        const { a: homeA, b: homeB } = await prepareHomes('a', 'b');
        await focusHome(homeA);
        const homeACredentials = { token: buildTokenWithSub('home-a') };
        await storeCredentials(homeA, homeACredentials);
        await storeCredentials(homeB, { token: buildTokenWithSub('home-b') });
        saveExpoPushTokenGeneration({ current: 'ExponentPushToken[current]', cleanupPending: 'ExponentPushToken[last]' });
        const directoryTarget = { endpoint: 'https://accounts.example.test', serverIdentityId: 'account-service-a' };
        await accountDirectoryCredentialStorage.set(directoryTarget, { token: 'account-service-token' });
        await TokenStorage.setPendingAccountDirectoryAuth({
            credentialTarget: 'account_directory',
            entryIntent: { kind: 'enter', target: { kind: 'automatic' } },
            ...directoryTarget,
            canonicalServerUrl: directoryTarget.endpoint,
            provider: 'github',
            purpose: 'account_directory',
            pending: 'pending-account-service-auth',
            createdAt: Date.now() - 100,
            expiresAt: Date.now() + 10_000,
        });

        const screen = await mountAuth(homeACredentials);
        try {
            await act(async () => {
                await expect(getCurrentAuth()!.logout({ scope: 'all-credentials' })).resolves.toEqual({ kind: 'completed' });
            });

            await expect(readCredentials(homeA)).resolves.toBeNull();
            await expect(readCredentials(homeB)).resolves.toBeNull();
            await expect(accountDirectoryCredentialStorage.get(directoryTarget)).resolves.toBeNull();
            await expect(TokenStorage.getPendingAccountDirectoryAuth(directoryTarget)).resolves.toBeNull();
            expect(getCurrentAuth()).toMatchObject({ isAuthenticated: false, credentials: null });
            expect(profiles.listServerProfiles().map(profile => profile.serverUrl)).toEqual(
                expect.arrayContaining([homeA.serverUrl, homeB.serverUrl]),
            );
            // Each Home deletes the push registrations of the sign-in it ends.
            expect([...network.signOuts].sort()).toEqual([homeA.serverUrl, homeB.serverUrl].sort());
            expect(pushTokenDeletes(homeA, homeB)).toEqual([]);
        } finally {
            await screen.unmount();
        }
    });

    it('forgets local credentials before concurrently isolating per-Home push cleanup failures', async () => {
        const { a: homeA, b: homeB } = await prepareHomes('a', 'b');
        await focusHome(homeA);
        const homeACredentials = { token: buildTokenWithSub('home-a') };
        await storeCredentials(homeA, homeACredentials);
        await storeCredentials(homeB, { token: buildTokenWithSub('home-b') });
        saveExpoPushTokenGeneration({ current: 'ExponentPushToken[current]', cleanupPending: null });
        const cleanup = createDeferred<void>();
        network.beforeDelete = async (url) => {
            await cleanup.promise;
            if (url.origin === new URL(homeA.serverUrl).origin) throw new Error('Home A is offline');
        };

        const screen = await mountAuth(homeACredentials);
        let logoutPromise: Promise<unknown> | undefined;
        let logoutSettled = false;
        try {
            await act(async () => {
                logoutPromise = getCurrentAuth()!.logout({ scope: 'all-credentials' }).then((result) => {
                    logoutSettled = true;
                    return result;
                });
                await vi.waitFor(() => expect(pushTokenDeletes(homeA, homeB)).toEqual([
                    ...pushTokenDeleteUrls(homeA, ['ExponentPushToken[current]']),
                    ...pushTokenDeleteUrls(homeB, ['ExponentPushToken[current]']),
                ].sort()));
            });

            await expect(readCredentials(homeA)).resolves.toBeNull();
            await expect(readCredentials(homeB)).resolves.toBeNull();
            await vi.waitFor(() => expect(getCurrentAuth()).toMatchObject({ isAuthenticated: false, credentials: null }));
            expect(logoutSettled, 'its result still waits for the Home').toBe(false);
            cleanup.resolve();
            await act(async () => { await expect(logoutPromise).resolves.toEqual({ kind: 'completed', homeSignOut: 'unconfirmed' }); });
        } finally {
            cleanup.resolve();
            await act(async () => { await logoutPromise; });
            await screen.unmount();
        }
    });

    it('blocks different-token replacement and unproven same-token keyed replacement', async () => {
        const { home } = await prepareHomes('home');
        await focusHome(home);
        const token = buildTokenWithSub('server-test');
        await storeCredentials(home, { token });
        await markFirstKeyCustody(home, 'account-test');
        await expect(TokenStorage.readPendingExternalAuthState()).resolves.toMatchObject({
            serverMismatch: false,
            value: { accountEncryptionFirstKey: { migrationSubmissionAttempted: true } },
        });
        const screen = await mountAuth({ token });

        try {
            const auth = getCurrentAuth()!;
            await expect(auth.loginWithCredentials({ token: 'different-token' }))
                .resolves.toMatchObject({ kind: 'finish_encryption_setup' });
            await expect(readCredentials(home)).resolves.toEqual({ token });

            await expect(auth.loginWithCredentials({ token, secret: 'recovered-secret' }))
                .resolves.toMatchObject({ kind: 'finish_encryption_setup' });
            await expect(readCredentials(home)).resolves.toEqual({ token });
        } finally {
            await screen.unmount();
        }
    });

    it('scopes the first-key custody guard to the Homes a logout actually mutates', async () => {
        installHomesNetwork({ confirmSignOut: true });
        const { a: homeA, b: homeB } = await prepareHomes('a', 'b');
        await focusHome(homeB);
        const homeACredentials = { token: buildTokenWithSub('home-a') };
        const homeBCredentials = { token: buildTokenWithSub('home-b') };
        await storeCredentials(homeA, homeACredentials);
        await storeCredentials(homeB, homeBCredentials);
        // First-key setup was attempted, and is retained, on Home A only; Home B is focused.
        await markFirstKeyCustody(homeA, 'account-home-a');
        const screen = await mountAuth(homeBCredentials);
        try {
            // Forgetting every credential would delete Home A's: it is guarded and mutates nothing.
            await expect(getCurrentAuth()!.logout({ scope: 'all-credentials' }))
                .resolves.toMatchObject({ kind: 'finish_encryption_setup' });
            await expect(readCredentials(homeB)).resolves.toEqual(homeBCredentials);
            await expect(readCredentials(homeA)).resolves.toEqual(homeACredentials);

            // Logging out of focused Home B deletes nothing on Home A.
            await act(async () => {
                await expect(getCurrentAuth()!.logout()).resolves.toEqual({ kind: 'completed' });
            });
            await expect(readCredentials(homeB)).resolves.toBeNull();
            await expect(readCredentials(homeA)).resolves.toEqual(homeACredentials);
            await expect(TokenStorage.readPendingExternalAuthStateForServerUrl(homeA.serverUrl, { serverId: homeA.serverId }))
                .resolves.toMatchObject({ value: { accountEncryptionFirstKey: { migrationSubmissionAttempted: true } } });

            // Home A's custody still guards an all-credentials logout afterwards.
            await expect(getCurrentAuth()!.logout({ scope: 'all-credentials' }))
                .resolves.toMatchObject({ kind: 'finish_encryption_setup' });
            await expect(readCredentials(homeA)).resolves.toEqual(homeACredentials);
        } finally {
            await screen.unmount();
        }
    });
});
