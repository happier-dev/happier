import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { InvalidateSync } from '@/utils/sessions/sync';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { UserProfileSchema } from '@/sync/domains/social/friendTypes';
import { AccountPetListResponseV1Schema } from '@happier-dev/protocol/pets/accountLibrary';

const purchaseSdk = vi.hoisted(() => ({ configure: vi.fn(), customerInfo: vi.fn(), offerings: vi.fn() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ Platform: { OS: 'ios' } }));
// RevenueCat's native SDK is the system boundary; keep its adapter and Sync owners real.
vi.mock('react-native-purchases', async importOriginal => {
    const actual = await importOriginal<typeof import('react-native-purchases')>();
    return { ...actual, default: { ...actual.default,
        configure: purchaseSdk.configure,
        setLogHandler: () => {},
        getCustomerInfo: async () => { purchaseSdk.customerInfo(); return actual.default.getCustomerInfo(); },
        getOfferings: async () => { purchaseSdk.offerings(); return actual.default.getOfferings(); },
    } };
});
vi.mock('@/config', async importOriginal => {
    const actual = await importOriginal<typeof import('@/config')>();
    return { ...actual, config: { ...actual.config, revenueCatAppleKey: 'apple-test-key' } };
});
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
let disposeHome: (() => Promise<void>) | undefined;
afterEach(async () => { await disposeHome?.(); disposeHome = undefined; });

it('does no unseen peripheral reads on cold restore or resume and refreshes Friends and the selected Account pet on demand', async () => {
    const { default: Constants } = await import('expo-constants');
    const previousConfig = Constants.expoConfig;
    Constants.expoConfig = { ...previousConfig, name: 'test', slug: 'test', version: '1.0.0', ios: { bundleIdentifier: 'test.app' } };
    onTestFinished(() => { Constants.expoConfig = previousConfig; });
    const accountId = 'peripheral-demand';
    const requests: string[] = [];
    let friendName = 'First';
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    const restored = await restoreServerAccountForTest({ serverUrl: 'https://peripheral-demand.test', accountId,
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            requests.push(path);
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({
                features: { plans: { enabled: false }, supporter: { enabled: true }, social: { friends: { enabled: true } }, pets: { companion: { enabled: true }, sync: { enabled: true } } },
            }));
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {
                experiments: true, featureToggles: { 'social.friends': true, 'pets.companion': true, 'pets.sync': true },
                petsEnabled: true,
            } }, version: 1 });
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            if (path === '/v1/friends') return Response.json({ friends: [UserProfileSchema.parse({
                id: 'friend-1', name: friendName, firstName: friendName, lastName: null,
                username: 'friend-1', avatar: null, bio: null, publicKey: null, status: 'friend',
            })] });
            if (path === '/v1/account/pets') return Response.json(AccountPetListResponseV1Schema.parse({ ok: true, pets: [{
                accountPetId: 'account-pet-1',
                packageFormat: 'codex-compatible-atlas-v1',
                manifest: { id: 'account-blink', displayName: 'Account Blink', description: 'Account pet', spritesheetPath: 'spritesheet.webp' },
                spritesheetAssetRef: { assetId: 'asset-pet-1', mediaType: 'image/webp', digest: 'sha256:account-asset', sizeBytes: 3 },
                digest: 'sha256:account-package',
                sizeBytes: 128,
                createdAt: 1,
                updatedAt: 2,
                origin: { kind: 'manualImport' },
            }] }));
            if (path === '/v1/version') return Response.json({ update_required: true, update_url: 'https://store.test/update' });
            if (path === '/v1/artifacts') return Response.json([]);
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    disposeHome = restored.dispose;
    const { sync } = await import('./syncEngine');
    const owner = sync as unknown as { friendsSync: InvalidateSync; feedSync: InvalidateSync;
        todosSync: InvalidateSync; accountPetsSync: InvalidateSync; nativeUpdateSync: InvalidateSync };
    const queues = [owner.friendsSync, owner.feedSync, owner.todosSync, owner.accountPetsSync, owner.nativeUpdateSync];
    const settle = () => act(async () => { await Promise.all(queues.map(queue => queue.awaitQueue())); });
    await sync.awaitBootstrapForegroundAcquisition();
    await settle();
    const peripheralPaths = ['/v1/friends', '/v1/feed', '/v1/kv', '/v1/account/pets', '/v1/account/plan', '/v1/version'];
    expect(requests.filter(path => peripheralPaths.includes(path))).toEqual([]);
    await sync.resumeSync('app-foreground');
    await settle();
    expect(requests.filter(path => peripheralPaths.includes(path))).toEqual([]);
    expect(purchaseSdk.configure).not.toHaveBeenCalled();
    expect(purchaseSdk.customerInfo).not.toHaveBeenCalled();

    expect(purchaseSdk.offerings).not.toHaveBeenCalled();

    const { useNativeUpdate } = await import('@/hooks/ui/useNativeUpdate');
    const updateNotice = await renderHook(useNativeUpdate);
    try {
        await settle();
        expect(requests.filter(path => path === '/v1/version')).toHaveLength(1);
        expect(updateNotice.getCurrent()).toBe('https://store.test/update');
    } finally { await updateNotice.unmount(); }

    // A visible badge/list is real demand. Concurrent readers share one acquisition.
    const { useFriends } = await import('./store/hooks');
    const readers = [];
    for (let index = 0; index < 20; index++) readers.push(await renderHook(useFriends));
    try {
        await settle();
        expect(requests.filter(path => path === '/v1/friends')).toHaveLength(1);
        expect(readers[0]!.getCurrent()['friend-1']?.firstName).toBe('First');
        friendName = 'Changed while visible';
        owner.friendsSync.invalidate();
        await settle();
        expect(readers[0]!.getCurrent()['friend-1']?.firstName).toBe(friendName);
        expect(requests.filter(path => path === '/v1/friends')).toHaveLength(2);
    } finally {
        for (const reader of readers) await reader.unmount();
    }
    friendName = 'Changed while hidden';
    owner.friendsSync.invalidate();
    await settle();
    expect(requests.filter(path => path === '/v1/friends')).toHaveLength(2);
    const reopened = await renderHook(useFriends);
    try {
        await settle();
        expect(reopened.getCurrent()['friend-1']?.firstName).toBe(friendName);
        expect(requests.filter(path => path === '/v1/friends')).toHaveLength(3);
    } finally { await reopened.unmount(); }

    const { storage } = await import('@/sync/domains/state/storageStore');
    const { useSelectedPetPackage } = await import('@/components/pets/source/useSelectedPetPackage');
    const pet = await renderHook(useSelectedPetPackage);
    const petReads = () => requests.filter(path => path === '/v1/account/pets');
    try {
        await settle();
        expect(pet.getCurrent().source?.kind).toBe('builtIn');
        expect(petReads()).toHaveLength(0);
        await pet.unmount();

        storage.setState(state => ({
            settings: { ...state.settings, petsSelectedPetRef: { kind: 'accountPet', accountPetId: 'account-pet-1' } },
            localSettings: { ...state.localSettings, petsSelectedPetOverride: { kind: 'detectedCodexHome', sourceKey: 'local-pet' } },
        }));
        const overridden = await renderHook(useSelectedPetPackage);
        try {
            await settle();
            expect(overridden.getCurrent().fallback?.originalRef?.kind).toBe('detectedCodexHome');
            expect(petReads()).toHaveLength(0);
        } finally { await overridden.unmount(); }

        storage.setState(state => ({
            localSettings: { ...state.localSettings, petsSelectedPetOverride: { kind: 'inherit' } },
        }));
        const inherited = await renderHook(useSelectedPetPackage);
        try {
            await settle();
            expect(petReads()).toHaveLength(1);
            expect(inherited.getCurrent().source).toMatchObject({ kind: 'accountPet', accountPetId: 'account-pet-1' });
        } finally { await inherited.unmount(); }
    } finally { await pet.unmount(); }
});
