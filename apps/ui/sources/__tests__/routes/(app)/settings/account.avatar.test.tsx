import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderSettingsView, standardCleanup } from '@/dev/testkit';
import { createAccountFeaturesResponse, getRequestUrl, isFeaturesRequest } from './account.testHelpers';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import {
    getAccountSettingsRouteRouterMockRef,
    installAccountSettingsRouteModuleMocks,
} from './accountSettingsRouteTestHelpers';
import 'fake-indexeddb/auto';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const nativePickImagesMock = vi.hoisted(() => vi.fn());

vi.mock('@/utils/files/nativePickImages', () => ({
    nativePickImages: (...args: unknown[]) => nativePickImagesMock(...args),
}));
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});
installAccountSettingsRouteModuleMocks({ storageModule: (importOriginal) => importOriginal() });
installDisconnectedServerSocketBoundary();
const { storage } = await import('@/sync/domains/state/storageStore');
const { profileDefaults } = await import('@/sync/domains/profiles/profile');
const { createSecretSettingsTestHarness } = await import('@/components/settings/secrets/secretSettingsTestHarness');
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@more-tech/react-native-libsodium', () => import('libsodium-wrappers'));
vi.mock('@/platform/cryptoRandom', () => import('@/platform/cryptoRandom.node'));
vi.mock('@/platform/digest', () => import('@/platform/digest.node'));
vi.mock('@/platform/hmacSha512', () => import('@/platform/hmacSha512.node'));
vi.mock('@/platform/randomUUID', () => import('@/platform/randomUUID.node'));
await loadSyncSingletonForTests();

let account: Awaited<ReturnType<typeof createSecretSettingsTestHarness>> | undefined;
let restoreExecutor: (() => void) | undefined;
const routerMockRef = getAccountSettingsRouteRouterMockRef();

vi.mock('expo-camera', () => ({
    useCameraPermissions: () => [{ granted: true }, async () => ({ granted: true })],
    CameraView: {
        isModernBarcodeScannerAvailable: false,
        onModernBarcodeScanned: () => ({ remove: () => {} }),
        launchScanner: () => {},
        dismissScanner: async () => {},
    },
}));

type AvatarHome = {
    uploadRequests: unknown[];
    removeCount: number;
    failUpload?: number;
};

async function openAccountEditor(
    profile: Partial<typeof profileDefaults>,
    home: AvatarHome,
) {
    account = await createSecretSettingsTestHarness({ features: createAccountFeaturesResponse() });
    restoreExecutor = await installRealActionExecutorModuleLoader();
    storage.setState({ isDataReady: true, profileScope: account.scope });
    storage.getState().applyProfile({ ...profileDefaults, id: 'account-a', linkedProviders: [], ...profile });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = getRequestUrl(input);
        const path = new URL(url).pathname;
        if (url.endsWith('/health') || url.endsWith('/v1/auth/ping')) return Response.json({});
        if (isFeaturesRequest(url)) return Response.json(createAccountFeaturesResponse());
        if (path === '/v1/account/avatar' && init?.method === 'POST') {
            home.uploadRequests.push(JSON.parse(String(init.body)));
            if (home.failUpload) {
                return Response.json({ error: 'unsupported-avatar-format' }, { status: home.failUpload });
            }
            return Response.json({
                avatar: {
                    path: 'public/users/account-a/avatars/avatar-1.png',
                    url: 'https://cdn.example.test/public/users/account-a/avatars/avatar-1.png',
                    width: 512,
                    height: 512,
                    thumbhash: 'abc123',
                },
                timestamp: Date.now() + 1000,
            });
        }
        if (path === '/v1/account/avatar' && init?.method === 'DELETE') {
            home.removeCount += 1;
            return Response.json({ avatar: null, timestamp: Date.now() + 2000 });
        }
        if (path === '/v1/account/security') {
            return Response.json({
                v: 1,
                encryptionMode: 'plain',
                nativeEmail: null,
                password: { status: 'not_enrolled', revision: null },
            });
        }
        return account!.request(input, init);
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
    setRuntimeFetch(fetchMock as unknown as typeof fetch);

    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { default: AccountScreen } = await import('@/app/(app)/settings/account');
    const screen = await renderSettingsView(
        <InjectedAuthProvider credentials={account!.credentials}>
            <AccountScreen />
        </InjectedAuthProvider>,
    );
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-edit-profile')).not.toBeNull());
    await screen.pressByTestIdAsync('settings-account-edit-profile');
    return screen;
}

describe('Settings → Account (avatar)', () => {
    afterEach(async () => {
        standardCleanup();
        nativePickImagesMock.mockReset();
        await account?.dispose();
        account = undefined;
        restoreExecutor?.();
        restoreExecutor = undefined;
        resetRuntimeFetch();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        routerMockRef.current?.spies.replace.mockReset();
    });

    it('keeps the provider avatar preview without offering to remove it', async () => {
        const linkedAvatarUrl = 'https://cdn.example.test/provider-avatar.png';
        const home: AvatarHome = { uploadRequests: [], removeCount: 0 };
        const screen = await openAccountEditor({ avatar: null, linkedProviders: [{
            id: 'github', displayName: 'Ada', login: 'ada', avatarUrl: linkedAvatarUrl, profileUrl: null, showOnProfile: true,
        }] }, home);
        expect(screen.findAll(node => node.props?.imageUrl === linkedAvatarUrl).length).toBeGreaterThan(0);
        expect(screen.findByTestId('settings-account-avatar-remove')).toBeNull();
    });

    it('previews a picked image without uploading, uploads on confirm, and removes cleanly', async () => {
        const home: AvatarHome = { uploadRequests: [], removeCount: 0 };
        const screen = await openAccountEditor({ name: 'Ada', avatar: null }, home);

        const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
        nativePickImagesMock.mockResolvedValueOnce([{
            kind: 'web',
            file: {
                type: 'image/png',
                arrayBuffer: async () => pngBytes.buffer,
            },
        }]);

        await screen.pressByTestIdAsync('settings-account-avatar-set');
        await vi.waitFor(() => expect(screen.findByTestId('settings-account-avatar-use')).not.toBeNull());
        // Picking never uploads before explicit confirmation.
        expect(home.uploadRequests).toHaveLength(0);

        await screen.pressByTestIdAsync('settings-account-avatar-use');
        await vi.waitFor(() => expect(home.uploadRequests).toHaveLength(1));
        await vi.waitFor(() => expect(storage.getState().profile.avatar?.url)
            .toBe('https://cdn.example.test/public/users/account-a/avatars/avatar-1.png'));

        // Remove button appears once avatar is set, and DELETE clears it.
        await vi.waitFor(() => expect(screen.findByTestId('settings-account-avatar-remove')).not.toBeNull());
        await screen.pressByTestIdAsync('settings-account-avatar-remove');
        await vi.waitFor(() => expect(home.removeCount).toBe(1));
        await vi.waitFor(() => expect(storage.getState().profile.avatar).toBeNull());
    });

    it('shows a clear format refusal for unsupported picked files without sending a request', async () => {
        const home: AvatarHome = { uploadRequests: [], removeCount: 0 };
        const screen = await openAccountEditor({ name: 'Ada', avatar: null }, home);

        nativePickImagesMock.mockResolvedValueOnce([{
            kind: 'web',
            file: {
                type: 'image/svg+xml',
                arrayBuffer: async () => new Uint8Array([60, 115, 118, 103, 62]).buffer,
            },
        }]);

        await screen.pressByTestIdAsync('settings-account-avatar-set');
        await vi.waitFor(() => {
            expect(screen.getTextContent()).toMatch(/PNG, JPEG, WEBP/i);
        });
        expect(home.uploadRequests).toHaveLength(0);
    });
});
