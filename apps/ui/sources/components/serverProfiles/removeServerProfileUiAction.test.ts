import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcTypes';

// The desktop's system-task bridge is the boundary for this computer's services; off the desktop
// (every other case here) the real runtime has no local bridge and the disconnect is not applicable.
const desktopRunner = vi.hoisted(() => ({
    runner: null as unknown,
    starts: [] as string[],
    reply: { ok: true, data: { outcome: 'removed' } } as { ok: true; data: Record<string, unknown> } | { ok: false; code: string },
    subscribeError: null as string | null,
}));
const modalSpies = vi.hoisted(() => {
    const confirmMessages: Array<string | undefined> = [];
    return { alerts: [] as string[], confirmAnswers: [] as boolean[], confirmMessages, confirms: 0 };
});
vi.mock('@/components/systemTasks/systemTasksRuntime', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/systemTasks/systemTasksRuntime')>();
    return { ...actual, getSystemTasksRunner: () => (desktopRunner.runner ?? actual.getSystemTasksRunner()) as never };
});
const nativeBindings = vi.hoisted(() => ({
    active: false,
    bindings: new Map<string, string>(),
    stopEndpoint: vi.fn(async (_handle: string) => {}),
}));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    get homeClientCertificateNative() {
        return nativeBindings.active ? {
            async prepareBinding(origin: string) {
                const bindingId = nativeBindings.bindings.get(origin);
                return bindingId ? { status: 'ready', bindingId } : { status: 'unbound' };
            },
            async startEndpoint(_origin: string, bindingId: string) {
                return { handle: bindingId, port: 49_151, capability: 'local-certificate-admission' };
            },
            stopEndpoint: nativeBindings.stopEndpoint,
            async isEndpointListening() { return true; },
            async removeBinding(origin: string) {
                const previousBindingId = nativeBindings.bindings.get(origin) ?? null;
                nativeBindings.bindings.delete(origin);
                return { status: 'removed', previousBindingId };
            },
        } : null;
    },
}));
const recoveryBackup = vi.hoisted(() => ({
    confirmOptions: [] as (import('@/modal/types').ConfirmModalConfig['messageParagraphs'])[],
    savedKeys: [] as string[],
    pressSave: false,
}));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        spies: {
            alert: (title) => { modalSpies.alerts.push(title); },
            confirm: async (_title, message, options) => {
                modalSpies.confirmMessages.push(message);
                recoveryBackup.confirmOptions.push(options?.messageParagraphs);
                if (recoveryBackup.pressSave) options?.messageParagraphs?.find(paragraph => paragraph.link)?.link?.onPress();
                modalSpies.confirms += 1;
                return modalSpies.confirmAnswers.shift() ?? false;
            },
            show: config => {
                const props = config.props as { secret?: string; onSaved?: () => void } | undefined;
                if (props?.secret) recoveryBackup.savedKeys.push(props.secret);
                props?.onSaved?.();
                return 'backup';
            },
        },
    }).module;
});

afterEach(() => {
    try {
        const localStorage = (globalThis as { localStorage?: Storage }).localStorage;
        for (let index = localStorage?.length ?? 0; index > 0; index -= 1) {
            const key = localStorage?.key(index - 1);
            if (key?.includes('push-token-registration')) localStorage?.removeItem(key);
        }
    } catch {
        // Test cleanup is best-effort when a case deliberately breaks storage.
    }
    modalSpies.confirmMessages.length = 0;
    recoveryBackup.confirmOptions.length = 0;
    recoveryBackup.savedKeys.length = 0;
    recoveryBackup.pressSave = false;
    nativeBindings.active = false;
    nativeBindings.bindings.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    vi.resetModules();
});

function randomScope(): string {
    return `test_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

// Transform the real graph during collection; cases still reload it after setting their scope.
await import('./removeServerProfileUiAction');
await import('@/components/systemTasks/createSystemTaskRunner');
vi.resetModules();

describe('removeServerProfileUiAction', () => {
    it('names the key held for the Home being removed and leaves the Homes intact on Cancel', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const localStorage = installLocalStorageMock();
        try {
            const { upsertServerProfile, getServerProfileById, setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
            const { TokenStorage, deriveRecoveryContentKey } = await import('@/auth/storage/tokenStorage');
            const { t } = await import('@/text');
            const { confirmForgetServerProfile } = await import('./removeServerProfileUiAction');
            const recoveryHome = await upsertServerProfile({ serverUrl: 'https://recovery.example.test', name: 'Recovery Home' });
            const pairedHome = await upsertServerProfile({ serverUrl: 'https://paired.example.test', name: 'Paired Home' });
            const plainHome = await upsertServerProfile({ serverUrl: 'https://plain.example.test', name: 'Plain Home' });
            await setActiveServerId(plainHome.id, { scope: 'device' });
            const accountSecret = new Uint8Array(32).fill(5);
            await TokenStorage.setCredentialsForServerUrl(recoveryHome.serverUrl, { serverId: recoveryHome.id }, {
                token: 'recovery-account', secret: Buffer.from(accountSecret).toString('base64url'),
            });
            await TokenStorage.setCredentialsForServerUrl(pairedHome.serverUrl, { serverId: pairedHome.id }, {
                token: 'paired-account', encryption: deriveRecoveryContentKey(accountSecret),
            });
            await TokenStorage.setCredentialsForServerUrl(plainHome.serverUrl, { serverId: plainHome.id }, { token: 'plain-account' });
            const recoveryKeyLoss = t('settingsAccount.deviceSignIns.logoutRemovesRecoveryKey');
            const deviceKeyLoss = t('settingsAccount.deviceSignIns.logoutRemovesDeviceKey');
            for (const [home, keyLoss] of [[recoveryHome, recoveryKeyLoss], [pairedHome, deviceKeyLoss], [plainHome, undefined]] as const) {
                modalSpies.confirmAnswers.push(false);
                expect(await confirmForgetServerProfile(home)).toBe(false);
                const question = modalSpies.confirmMessages.at(-1);
                expect(question).toContain(t('server.removeServerConfirm', { name: home.name }));
                expect([recoveryKeyLoss, deviceKeyLoss].filter(sentence => question?.includes(sentence))).toEqual(keyLoss ? [keyLoss] : []);
                const save = recoveryBackup.confirmOptions.at(-1)?.find(paragraph => paragraph.link)?.link;
                expect(save?.label).toBe(home === recoveryHome ? t('settingsOverview.saveRecoveryKeyTitle') : undefined);
                expect(Boolean(getServerProfileById(home.id))).toBe(true);
                expect(Boolean(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id }))).toBe(true);
            }
            expect(recoveryBackup.savedKeys).toEqual([]);
            recoveryBackup.pressSave = true;
            expect(await confirmForgetServerProfile(recoveryHome)).toBe(false);
            await vi.waitFor(() => expect(recoveryBackup.savedKeys).toEqual([Buffer.from(accountSecret).toString('base64url')]));
            expect(Boolean(getServerProfileById(recoveryHome.id))).toBe(true);
        } finally {
            localStorage.restore();
        }
    });

    it('clears server-scoped credentials before removing the profile', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const localStorageHandle = installLocalStorageMock();

        const profiles = await import('@/sync/domains/server/serverProfiles');
        const profile = await profiles.upsertServerProfile({
            serverUrl: 'https://server-a.example.test',
            name: 'Server A',
        });
        await profiles.setActiveServerId(profile.id, { scope: 'device' });

        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        await expect(TokenStorage.setCredentials({ token: 'token-a', secret: 'secret-a' })).resolves.toBe(true);
        await expect(TokenStorage.getCredentialsForServerUrl(profile.serverUrl)).resolves.toEqual({
            token: 'token-a',
            secret: 'secret-a',
        });

        const { removeServerProfileUiAction } = await import('./removeServerProfileUiAction');
        await removeServerProfileUiAction({ profileId: profile.id, serverUrl: profile.serverUrl });

        const readded = await profiles.upsertServerProfile({ serverUrl: profile.serverUrl, name: 'Server A (again)' });
        expect(readded.id).toBe(profile.id);
        await expect(TokenStorage.getCredentialsForServerUrl(profile.serverUrl)).resolves.toBeNull();

        localStorageHandle.restore();
    });

    it('withdraws the profile before announcing the sign-in, so no reader asks a forgotten Home again', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const localStorageHandle = installLocalStorageMock();
        const requested: string[] = [];
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
            requested.push(String(input));
            return Response.json({ features: {}, capabilities: {} });
        }));
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const serverIdentityId = 'srv_forgotten_home_identity';
        const serverUrl = 'https://forgotten.example.test';
        const home = await profiles.adoptHomeProfile({
            descriptor: { serverUrl, canonicalServerUrl: serverUrl, homeServerIdentityId: serverIdentityId },
            source: 'manual',
        });
        expect(home.id).not.toBe(serverIdentityId);
        await profiles.setActiveServerId(home.id, { scope: 'device' });
        const { TokenStorage, subscribeHomeCredentialMutations } = await import('@/auth/storage/tokenStorage');
        await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: home.id }, { token: 'token-a', secret: 'secret-a' });
        const features = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const prime = () => features.primeServerFeaturesSnapshot({
            serverId: home.id, snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse({}) },
        });
        prime();
        expect(features.getCachedServerFeaturesSnapshot({ serverId: home.id })).not.toBeNull();

        const announced: { profilePublished: boolean; sameHome: boolean }[] = [];
        const reads: Promise<unknown>[] = [];
        const stopMutations = subscribeHomeCredentialMutations((event) => {
            announced.push({
                profilePublished: profiles.getServerProfileById(home.id) !== null,
                // Everything kept for the Home under its local id still belongs to the Home being withdrawn.
                sameHome: profiles.areServerProfileIdentifiersEquivalent(event.serverId, home.id),
            });
        });
        // A mounted reader reads again whenever its cached answer is withdrawn.
        const stopReader = features.subscribeServerFeaturesSnapshot((invalidated) => {
            if (invalidated) reads.push(features.getServerFeaturesSnapshot({ serverId: home.id }).catch(() => null));
        });
        try {
            const { removeServerProfileUiAction } = await import('./removeServerProfileUiAction');
            requested.length = 0;
            await removeServerProfileUiAction({ profileId: home.id, serverUrl });
            await Promise.all(reads);

            expect(announced).toEqual([{ profilePublished: false, sameHome: true }]);
            expect(requested.filter((url) => url.startsWith(serverUrl) && url.includes('/v1/features'))).toEqual([]);
            expect(features.getCachedServerFeaturesSnapshot({ serverId: home.id })?.status).not.toBe('ready');
        } finally {
            stopMutations();
            stopReader();
            vi.unstubAllGlobals();
            localStorageHandle.restore();
        }
    });

    it.each(['unused', 'saved again', 'choosing a replacement', 'waiting for a hanging gateway'] as const)('returns before push cleanup and settles certificate cleanup when the Home is %s', async (afterForget) => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const localStorageHandle = installLocalStorageMock();
        const origin = 'https://removed.example.test';
        nativeBindings.active = true;
        nativeBindings.bindings.set(origin, 'removed-certificate');
        let releaseCleanup!: () => void;
        const cleanupGate = new Promise<void>((resolve) => { releaseCleanup = resolve; });
        const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            if (init?.method === 'DELETE') {
                const isLastToken = String(input).includes('%5Blast%5D');
                if (afterForget === 'waiting for a hanging gateway') {
                    const signal = init.signal;
                    const pending = new Promise<void>((resolve, reject) => {
                        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
                        void cleanupGate.then(resolve);
                    });
                    if (isLastToken) {
                        // This request delivers headers but its response body stalls.
                        return new Response(new ReadableStream({
                            start(controller) {
                                void pending.then(() => controller.close(), error => controller.error(error));
                            },
                        }), { status: 200 });
                    }
                    await pending;
                } else {
                    await cleanupGate;
                }
                if (isLastToken) return Response.json({}, { status: 500 });
            }
            return Response.json({ success: true });
        });
        vi.stubGlobal('fetch', fetchSpy);

        const profiles = await import('@/sync/domains/server/serverProfiles');
        const removedProfile = await profiles.upsertServerProfile({
            serverUrl: origin,
            name: 'Removed',
        });
        const retainedProfile = await profiles.upsertServerProfile({
            serverUrl: 'https://retained.example.test',
            name: 'Retained',
        });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        await TokenStorage.setCredentialsForServerUrl(
            removedProfile.serverUrl,
            { serverId: removedProfile.id },
            { token: 'removed-token', secret: 'removed-secret' },
        );
        await TokenStorage.setCredentialsForServerUrl(
            retainedProfile.serverUrl,
            { serverId: retainedProfile.id },
            { token: 'retained-token', secret: 'retained-secret' },
        );
        const { saveExpoPushTokenGeneration } = await import('@/sync/domains/state/pushTokenRegistration');
        saveExpoPushTokenGeneration({
            current: 'ExponentPushToken[current]',
            cleanupPending: 'ExponentPushToken[last]',
        });

        const { removeServerProfileUiAction } = await import('./removeServerProfileUiAction');
        let removalSettled = false;
        if (afterForget === 'waiting for a hanging gateway') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const removal = removeServerProfileUiAction({
            profileId: removedProfile.id,
            serverUrl: removedProfile.serverUrl,
        }).then((result) => {
            removalSettled = true;
            return result;
        });
        try {
            try {
                await vi.waitFor(() => expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(2));
                expect(profiles.getServerProfileById(removedProfile.id)).toBeNull();
                expect(profiles.getServerProfileById(retainedProfile.id)).not.toBeNull();
                await expect(TokenStorage.getCredentialsForServerUrl(
                    removedProfile.serverUrl,
                    { serverId: removedProfile.id },
                )).resolves.toBeNull();
                await expect(TokenStorage.getCredentialsForServerUrl(
                    retainedProfile.serverUrl,
                    { serverId: retainedProfile.id },
                )).resolves.toMatchObject({ token: 'retained-token' });

                await vi.waitFor(() => expect(removalSettled).toBe(true));
                expect(nativeBindings.bindings.get(origin)).toBe('removed-certificate');
                if (afterForget === 'saved again') {
                    await profiles.upsertServerProfile({ serverUrl: origin, name: 'Saved again' });
                } else if (afterForget === 'choosing a replacement') {
                    nativeBindings.bindings.set(origin, 'replacement-certificate');
                } else if (afterForget === 'waiting for a hanging gateway') {
                    await vi.advanceTimersByTimeAsync(DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS);
                    const deletes = fetchSpy.mock.calls.filter(([, init]) => init?.method === 'DELETE');
                    expect(deletes.map(([, init]) => init?.signal?.aborted)).toEqual([true, true]);
                    expect(nativeBindings.bindings.has(origin)).toBe(false);
                }
            } finally {
                releaseCleanup();
                await removal;
            }

            const deleteCalls = fetchSpy.mock.calls.filter(([, init]) => init?.method === 'DELETE');
            expect(deleteCalls).toHaveLength(2);
            expect(new Set(deleteCalls.map(([url]) => String(url)))).toEqual(new Set([
                'http://127.0.0.1:49151/v1/push-tokens/ExponentPushToken%5Bcurrent%5D',
                'http://127.0.0.1:49151/v1/push-tokens/ExponentPushToken%5Blast%5D',
            ]));
            for (const [, init] of deleteCalls) {
                const headers = new Headers(init?.headers);
                expect(headers.get('Authorization')).toBe('Bearer removed-token');
                expect(headers.get('x-happier-home-client-certificate-admission')).toBe('local-certificate-admission');
            }

            await vi.waitFor(() => expect(nativeBindings.stopEndpoint).toHaveBeenCalledWith('removed-certificate'));
            if (afterForget === 'saved again') {
                expect(nativeBindings.bindings.get(origin)).toBe('removed-certificate');
            } else if (afterForget === 'choosing a replacement') {
                expect(profiles.getServerProfileById(removedProfile.id)).toBeNull();
                expect(nativeBindings.bindings.get(origin)).toBe('replacement-certificate');
            } else {
                await vi.waitFor(() => expect(nativeBindings.bindings.has(origin)).toBe(false));
            }
        } finally {
            if (afterForget === 'waiting for a hanging gateway') vi.useRealTimers();
            localStorageHandle.restore();
        }
    });

    it('releases the HTTPS origin association only when its last saved Home is forgotten', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const localStorage = installLocalStorageMock();
        nativeBindings.active = true;
        const origin = 'https://shared.example.test:8443';
        const control = 'https://shared.example.test:9443';
        nativeBindings.bindings.set(origin, 'shared');
        nativeBindings.bindings.set(control, 'independent');
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const first = await profiles.upsertServerProfile({ serverUrl: `${origin}/one`, name: 'One' });
        // A raw upsert coalesces addresses on the same origin. Adopt the second
        // Home with its own canonical address and the shared gateway it kept.
        const canonicalServerUrl = 'https://second-home.example.test';
        const serverIdentityId = 'srv_shared_gateway_second_home';
        const second = await profiles.adoptHomeProfile({
            descriptor: { serverUrl: canonicalServerUrl, canonicalServerUrl, homeServerIdentityId: serverIdentityId },
            addressSelection: { enteredUrl: `${origin}/two`, canonicalServerUrl, serverIdentityId, useCanonical: false },
            source: 'manual',
        });
        await profiles.upsertServerProfile({ serverUrl: control, name: 'Other port' });
        const { removeServerProfileUiAction } = await import('./removeServerProfileUiAction');

        try {
            await removeServerProfileUiAction({ profileId: first.id, serverUrl: first.serverUrl });
            expect(nativeBindings.bindings).toEqual(new Map([[origin, 'shared'], [control, 'independent']]));
            await removeServerProfileUiAction({ profileId: second.id, serverUrl: second.serverUrl });
            expect(nativeBindings.bindings).toEqual(new Map([[control, 'independent']]));
        } finally {
            localStorage.restore();
        }
    });

    it.each([
        { startWithMain: false, otherBinding: 'none' },
        { startWithMain: false, otherBinding: 'none', usesHttpMain: true },
        { startWithMain: false, otherBinding: 'shared' },
        { startWithMain: true, otherBinding: 'none' },
        { startWithMain: true, otherBinding: 'shared' },
        { startWithMain: true, otherBinding: 'replacement' },
    ] as const)('retires only the displaced certificate after Replace and Forget ($startWithMain, $otherBinding, HTTP main=$usesHttpMain)', async (scenario) => {
        const { startWithMain, otherBinding } = scenario;
        const usesHttpMain = 'usesHttpMain' in scenario;
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const localStorage = installLocalStorageMock();
        nativeBindings.active = true;
        const alternateOrigin = 'https://gateway.example.test:8443';
        const mainOrigin = 'https://gateway.example.test:9443';
        const otherOrigin = 'https://gateway.example.test:10443';
        const alternate = alternateOrigin + '/home';
        const main = usesHttpMain ? 'http://127.0.0.1:3005' : mainOrigin + '/home';
        const oldAddress = startWithMain ? main : alternate;
        const nextAddress = startWithMain ? alternate : mainOrigin + '/home';
        const oldOrigin = new URL(oldAddress).origin;
        const nextOrigin = new URL(nextAddress).origin;
        const serverIdentityId = 'srv_replaced_certificate_address';
        const { adoptHomeProfile, getServerProfileById, subscribeServerProfiles } = await import('@/sync/domains/server/serverProfiles');
        const { resolveHomeConnectionAddress } = await import('@/sync/domains/server/homeAddressSelection');
        const { prepareHomeAtAddress, connectHomeAtAddress } = await import('@/sync/ops/home/connectHomeAtAddress');
        const { removeServerProfileUiAction } = await import('./removeServerProfileUiAction');
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            server: { canonicalServerUrl: main },
            serverIdentity: { serverIdentityId },
        } });
        vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL) => {
            const path = new URL(String(url)).pathname;
            if (path.endsWith('/health')) return Response.json({ status: 'ok' });
            if (path.endsWith('/v1/features')) return Response.json(features);
            return new Response(null, { status: 404 });
        }));
        let unsubscribe: (() => void) | undefined;
        try {
            const saved = await adoptHomeProfile({
                descriptor: { serverUrl: main, canonicalServerUrl: main, homeServerIdentityId: serverIdentityId },
                ...(!startWithMain ? { addressSelection: { enteredUrl: alternate, canonicalServerUrl: main, serverIdentityId, useCanonical: false } } : {}),
                source: 'manual',
            });
            if (otherBinding === 'shared') {
                const otherMain = 'https://other-home.example.test';
                const otherId = 'srv_shares_displaced_certificate_origin';
                await adoptHomeProfile({
                    descriptor: { serverUrl: otherMain, canonicalServerUrl: otherMain, homeServerIdentityId: otherId },
                    addressSelection: { enteredUrl: oldOrigin + '/another-home', canonicalServerUrl: otherMain, serverIdentityId: otherId, useCanonical: false },
                    source: 'manual',
                });
            }
            nativeBindings.bindings.set(oldOrigin, 'old');
            nativeBindings.bindings.set(nextOrigin, 'next');
            nativeBindings.bindings.set(otherOrigin, 'unrelated');
            expect(resolveHomeConnectionAddress(saved)).toBe(oldAddress);
            const confirmCanonicalUrl = vi.fn(async () => true);
            const input = { serverUrl: nextAddress, source: 'manual' as const, confirmCanonicalUrl };
            const prepared = await prepareHomeAtAddress(input);
            if (prepared.kind !== 'prepared') throw new Error('expected a prepared address replacement');
            const cancelled = new AbortController();
            cancelled.abort();
            await expect(prepared.save(cancelled.signal)).rejects.toMatchObject({ name: 'AbortError' });
            expect(nativeBindings.bindings.get(oldOrigin)).toBe('old');

            if (otherBinding === 'replacement') {
                // Simulate the native store replacing the binding as the new address is published.
                unsubscribe = subscribeServerProfiles(() => {
                    const current = getServerProfileById(saved.id);
                    if (current && resolveHomeConnectionAddress(current) === nextAddress) {
                        nativeBindings.bindings.set(oldOrigin, 'replacement');
                    }
                });
            }
            confirmCanonicalUrl.mockClear();
            const replaced = await connectHomeAtAddress(input);
            if (startWithMain) {
                expect(confirmCanonicalUrl).toHaveBeenCalledWith({ previousUrl: oldAddress, nextUrl: nextAddress });
            }
            if (replaced.kind !== 'connected') throw new Error('expected a saved address replacement');
            expect(replaced.profile.id).toBe(saved.id);
            expect(resolveHomeConnectionAddress(replaced.profile)).toBe(nextAddress);
            expect(nativeBindings.bindings.get(nextOrigin)).toBe('next');
            const remaining = new Map([[otherOrigin, 'unrelated']]);
            if (otherBinding === 'shared') remaining.set(oldOrigin, 'old');
            if (otherBinding === 'replacement') remaining.set(oldOrigin, 'replacement');
            await removeServerProfileUiAction({ profileId: replaced.profile.id, serverUrl: replaced.profile.serverUrl });
            expect(nativeBindings.bindings).toEqual(remaining);
        } finally {
            unsubscribe?.();
            localStorage.restore();
        }
    });

    it('releases the entered and canonical origins after their last saved reference', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const localStorage = installLocalStorageMock();
        nativeBindings.active = true;
        const enteredOrigin = 'https://gateway.example.test:8443';
        const canonicalOrigin = 'https://gateway.example.test:9443';
        const otherOrigin = 'https://gateway.example.test:10443';
        nativeBindings.bindings.set(enteredOrigin, 'entered');
        nativeBindings.bindings.set(canonicalOrigin, 'canonical');
        nativeBindings.bindings.set(otherOrigin, 'unrelated');
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const enteredHome = await profiles.upsertServerProfile({ serverUrl: `${enteredOrigin}/first`, name: 'First' });
        const enteredUrl = `${enteredOrigin}/second`;
        const canonicalServerUrl = `${canonicalOrigin}/second`;
        const serverIdentityId = 'srv_retained_certificate_entry';
        const canonicalHome = await profiles.adoptHomeProfile({
            descriptor: { serverUrl: canonicalServerUrl, canonicalServerUrl, homeServerIdentityId: serverIdentityId },
            addressSelection: { enteredUrl, canonicalServerUrl, serverIdentityId, useCanonical: true },
            source: 'manual',
        });
        const { removeServerProfileUiAction } = await import('./removeServerProfileUiAction');

        try {
            await removeServerProfileUiAction({ profileId: enteredHome.id, serverUrl: enteredHome.serverUrl });
            expect(nativeBindings.bindings.get(enteredOrigin)).toBe('entered');
            await removeServerProfileUiAction({ profileId: canonicalHome.id, serverUrl: canonicalHome.serverUrl });
            expect(nativeBindings.bindings).toEqual(new Map([[otherOrigin, 'unrelated']]));
        } finally {
            localStorage.restore();
        }
    });

    it('is idempotent when the same target removal is repeated', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const localStorageHandle = installLocalStorageMock();

        const profiles = await import('@/sync/domains/server/serverProfiles');
        const profile = await profiles.upsertServerProfile({
            serverUrl: 'https://repeat-removal.example.test',
            name: 'Repeat removal',
        });
        const { removeServerProfileUiAction } = await import('./removeServerProfileUiAction');

        await expect(removeServerProfileUiAction({
            profileId: profile.id,
            serverUrl: profile.serverUrl,
        })).resolves.toEqual({ kind: 'completed' });
        await expect(removeServerProfileUiAction({
            profileId: profile.id,
            serverUrl: profile.serverUrl,
        })).resolves.toEqual({ kind: 'completed' });

        expect(profiles.getServerProfileById(profile.id)).toBeNull();
        localStorageHandle.restore();
    });

    it('blocks marked nonactive server removal before credentials or the profile are mutated', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const localStorageHandle = installLocalStorageMock();

        const profiles = await import('@/sync/domains/server/serverProfiles');
        const targetProfile = await profiles.upsertServerProfile({
            serverUrl: 'https://marked.example.test',
            name: 'Marked',
        });
        const activeProfile = await profiles.upsertServerProfile({
            serverUrl: 'https://active.example.test',
            name: 'Active',
        });
        await profiles.setActiveServerId(targetProfile.id, { scope: 'device' });

        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        await expect(TokenStorage.setCredentials({
            token: 'marked-token',
            secret: 'marked-secret',
        })).resolves.toBe(true);
        const createdAt = Date.now();
        await expect(TokenStorage.setPendingExternalAuth({
            provider: 'github',
            proof: 'proof',
            secret: 'marked-secret',
            serverId: targetProfile.id,
            serverUrl: targetProfile.serverUrl,
            returnTo: '/settings/account',
            accountEncryptionFirstKey: {
                accountId: 'account-1',
                requestDigest: `aemrb1_${'A'.repeat(43)}`,
                requestJson: '{"toMode":"e2ee"}',
                createdAt,
                expiresAt: createdAt + 10 * 60 * 1000,
                pending: 'oauth-pending',
                migrationSubmissionAttempted: true,
            },
        })).resolves.toBe(true);
        await profiles.setActiveServerId(activeProfile.id, { scope: 'device' });

        const { removeServerProfileUiAction } = await import('./removeServerProfileUiAction');
        const result = await removeServerProfileUiAction({
            profileId: targetProfile.id,
            serverUrl: targetProfile.serverUrl,
        });

        expect(result).toMatchObject({
            kind: 'finish_encryption_setup',
        });
        expect(profiles.getServerProfileById(targetProfile.id)).not.toBeNull();
        await expect(TokenStorage.getCredentialsForServerUrl(
            targetProfile.serverUrl,
            { serverId: targetProfile.id },
        )).resolves.toEqual({
            token: 'marked-token',
            secret: 'marked-secret',
        });

        localStorageHandle.restore();
    });

    it('does not remove the profile when target credential deletion fails', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const localStorageHandle = installLocalStorageMock();

        const profiles = await import('@/sync/domains/server/serverProfiles');
        const profile = await profiles.upsertServerProfile({
            serverUrl: 'https://delete-failure.example.test',
            name: 'Delete failure',
        });
        await profiles.setActiveServerId(profile.id, { scope: 'device' });

        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        vi.spyOn(TokenStorage, 'removeCredentialsForServerUrl')
            .mockResolvedValue(false);

        const { removeServerProfileUiAction } = await import('./removeServerProfileUiAction');
        await expect(removeServerProfileUiAction({
            profileId: profile.id,
            serverUrl: profile.serverUrl,
        })).rejects.toThrow('Failed to remove server credentials');

        expect(profiles.getServerProfileById(profile.id)).not.toBeNull();
        localStorageHandle.restore();
    });

});

describe('removeServerProfileUiAction — this computer stops serving the Home first (R15 c, R13C-P3-5)', () => {
    async function setUp() {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const localStorageHandle = installLocalStorageMock();
        const { createSystemTaskRunner } = await import('@/components/systemTasks/createSystemTaskRunner');
        desktopRunner.starts = [];
        modalSpies.alerts = [];
        modalSpies.confirmAnswers = [];
        modalSpies.confirms = 0;
        desktopRunner.subscribeError = null;
        desktopRunner.runner = createSystemTaskRunner({
            mode: 'tauri',
            bridge: {
                async start(spec) {
                    desktopRunner.starts.push(spec.kind);
                    return `task_${desktopRunner.starts.length}`;
                },
                async subscribe(taskId, listenerSet) {
                    if (desktopRunner.subscribeError) throw new Error(desktopRunner.subscribeError);
                    const reply = desktopRunner.reply;
                    setTimeout(() => listenerSet.onResult(reply.ok
                        ? { protocolVersion: 1, taskId, ok: true, data: reply.data as never }
                        : { protocolVersion: 1, taskId, ok: false, error: { code: reply.code, message: 'failed' } }), 0);
                    return () => {};
                },
                async cancel() {},
                async respond() {},
            },
        });
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const home = await profiles.upsertServerProfile({ serverUrl: 'https://company.example.test', name: 'Company' });
        const { removeServerProfileUiAction } = await import('./removeServerProfileUiAction');
        const remove = (extra: Record<string, unknown> = {}) =>
            removeServerProfileUiAction({ profileId: home.id, serverUrl: home.serverUrl, ...extra });
        const stillSaved = () => profiles.getServerProfileById(home.id) !== null;
        return { remove, stillSaved, restore: () => { desktopRunner.runner = null; localStorageHandle.restore(); } };
    }

    it('uninstalls this computer\'s service for the Home before forgetting it, on every removal path', async () => {
        const t = await setUp();
        desktopRunner.reply = { ok: true, data: { outcome: 'removed' } };
        await expect(t.remove()).resolves.toEqual({ kind: 'completed' });
        expect(desktopRunner.starts).toEqual(['daemon.service.relay.disconnect.v1']);
        expect(t.stillSaved()).toBe(false);
        t.restore();
    });

    it('keeps the Home when its service could not be uninstalled, or forgets it when the person removes it anyway', async () => {
        const t = await setUp();
        desktopRunner.reply = { ok: false, code: 'service_uninstall_failed' };
        modalSpies.confirmAnswers = [false];
        await expect(t.remove()).resolves.toEqual({ kind: 'kept' });
        expect(t.stillSaved()).toBe(true);
        modalSpies.confirmAnswers = [true];
        await expect(t.remove()).resolves.toEqual({ kind: 'completed' });
        expect(modalSpies.confirms).toBe(2);
        expect(t.stillSaved()).toBe(false);
        t.restore();
    });

    it('asks before removing anyway when this computer\'s services could not be read', async () => {
        const t = await setUp();
        desktopRunner.reply = { ok: false, code: 'service_inventory_unavailable' };
        modalSpies.confirmAnswers = [false];
        await expect(t.remove()).resolves.toEqual({ kind: 'kept' });
        expect(t.stillSaved()).toBe(true);
        modalSpies.confirmAnswers = [true];
        await expect(t.remove()).resolves.toEqual({ kind: 'completed' });
        expect(modalSpies.confirms).toBe(2);
        expect(t.stillSaved()).toBe(false);
        t.restore();
    });

    it('leaves a service the user installed, says so, and still forgets the Home', async () => {
        const t = await setUp();
        desktopRunner.reply = { ok: true, data: { outcome: 'user_owned', label: 'happier-daemon.company' } };
        await expect(t.remove()).resolves.toEqual({ kind: 'completed' });
        expect(modalSpies.alerts).toHaveLength(1);
        t.restore();
    });

    it('does not disconnect twice for the caller that already did (the Personal Home erase)', async () => {
        const t = await setUp();
        await expect(t.remove({ thisComputer: 'disconnected' })).resolves.toEqual({ kind: 'completed' });
        expect(desktopRunner.starts).toEqual([]);
        t.restore();
    });

    it('asks before removing anyway when the disconnect broke off after it started, or no bridge existed', async () => {
        const t = await setUp();
        // The task started on this computer, then the connection to it failed: it may have uninstalled.
        desktopRunner.subscribeError = 'channel closed';
        modalSpies.confirmAnswers = [false];
        await expect(t.remove()).resolves.toEqual({ kind: 'kept' });
        expect(modalSpies.confirms).toBe(1);
        // No bridge at all: nothing was attempted, so the person may remove it anyway.
        desktopRunner.subscribeError = 'system_tasks_unavailable';
        modalSpies.confirmAnswers = [false];
        await expect(t.remove()).resolves.toEqual({ kind: 'kept' });
        expect(modalSpies.confirms).toBe(2);
        t.restore();
    });

    it('removes the saved settings of every Account of the forgotten Home and keeps those of the others', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const localStorageHandle = installLocalStorageMock();
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const [forgotten, retained] = [await profiles.upsertServerProfile({ serverUrl: 'https://forgotten.example.test', name: 'Forgotten' }),
            await profiles.upsertServerProfile({ serverUrl: 'https://kept.example.test', name: 'Kept' })];
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const persistence = await import('@/sync/domains/state/accountSettingsPersistence');
        const accounts = [forgotten, forgotten, retained].map((profile, index) => (
            { serverId: profiles.resolveServerProfileScopeId(profile), accountId: `account-${index}` }));
        for (const account of accounts) {
            persistence.saveAccountSettings(account, settingsParse({ wrapChatCodeBlocks: true }), 3);
            persistence.savePendingAccountSettings(account, { wrapChatCodeBlocks: true });
        }

        const { removeServerProfileUiAction } = await import('./removeServerProfileUiAction');
        await removeServerProfileUiAction({ profileId: forgotten.id, serverUrl: forgotten.serverUrl });

        expect(accounts.map(account => persistence.loadAccountSettings(account).version)).toEqual([null, null, 3]);
        expect(accounts.map(account => persistence.loadPendingAccountSettings(account))).toEqual([{}, {}, { wrapChatCodeBlocks: true }]);
        localStorageHandle.restore();
    });

    it('removes saved settings filed under an earlier id of the forgotten Home, and none of another Home', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const localStorageHandle = installLocalStorageMock();
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const earlier = [await profiles.upsertServerProfile({ serverUrl: 'https://renamed.example.test', name: 'Renamed' }),
            await profiles.upsertServerProfile({ serverUrl: 'https://neighbour.example.test', name: 'Neighbour' })];
        await profiles.setServerProfileIdentityForUrl(earlier[0]!.serverUrl, 'srv_renamed_home');
        await profiles.setServerProfileIdentityForUrl(earlier[1]!.serverUrl, 'srv_neighbour_home');
        const forgotten = profiles.getServerProfileById('srv_renamed_home')!;
        // Otherwise the case below would only repeat the current id.
        expect(profiles.resolveServerProfileScopeId(forgotten)).toBe('srv_renamed_home');
        expect(earlier[0]!.id).not.toBe('srv_renamed_home');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const persistence = await import('@/sync/domains/state/accountSettingsPersistence');
        const accounts = [earlier[0]!.id, 'srv_renamed_home', earlier[1]!.id, 'srv_neighbour_home']
            .map(serverId => ({ serverId, accountId: 'account-a' }));
        for (const account of accounts) {
            persistence.saveAccountSettings(account, settingsParse({ wrapChatCodeBlocks: true }), 3);
            persistence.savePendingAccountSettings(account, { wrapChatCodeBlocks: true });
        }

        const { removeServerProfileUiAction } = await import('./removeServerProfileUiAction');
        await removeServerProfileUiAction({ profileId: forgotten.id, serverUrl: forgotten.serverUrl });

        expect(accounts.map(account => persistence.loadAccountSettings(account).version)).toEqual([null, null, 3, 3]);
        expect(accounts.map(account => persistence.loadPendingAccountSettings(account))).toEqual([{}, {}, { wrapChatCodeBlocks: true }, { wrapChatCodeBlocks: true }]);
        localStorageHandle.restore();
    });

    it('forgets the Home, says that data stayed on this device, and offers to remove it again', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const localStorageHandle = installLocalStorageMock();
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const profile = await profiles.upsertServerProfile({ serverUrl: 'https://kept-data.example.test', name: 'Kept data' });
        const { lastSignInMethodState } = await import('@/sync/domains/state/onboardingUiState');
        lastSignInMethodState.set('method', 'key_challenge');
        const stored = await import('@/sync/domains/state/forgetStoredAccounts');
        // The browser refuses its database when the Home is forgotten and at the first retry.
        const forget = vi.spyOn(stored, 'forgetStoredAccounts')
            .mockRejectedValueOnce(new Error('QuotaExceededError')).mockRejectedValueOnce(new Error('QuotaExceededError'));
        modalSpies.confirms = 0;
        modalSpies.confirmAnswers = [true, true];

        const { removeServerProfileUiAction } = await import('./removeServerProfileUiAction');
        await expect(removeServerProfileUiAction({ profileId: profile.id, serverUrl: profile.serverUrl })).resolves.toEqual({ kind: 'completed' });

        await vi.waitFor(() => expect(forget).toHaveBeenCalledTimes(3));
        expect(modalSpies.confirms).toBe(2);
        expect(new Set(forget.mock.calls.map(([accounts]) => JSON.stringify(accounts.homeIds))).size).toBe(1);
        expect(profiles.getServerProfileById(profile.id)).toBeNull();
        expect(lastSignInMethodState.read('method') ?? undefined).toBeUndefined();
        localStorageHandle.restore();
    });
});
