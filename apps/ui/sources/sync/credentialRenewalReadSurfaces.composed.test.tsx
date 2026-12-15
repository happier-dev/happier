import React from 'react';
import 'fake-indexeddb/auto';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { buildHomeHubArtifactIdV1 } from '@happier-dev/protocol/home';

import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storage';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Appearance: { getColorScheme: () => 'light' },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-status-bar', () => ({ setStatusBarStyle: vi.fn() }));
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { useHomeHubArtifactLayout } = await import('@/components/hub/layout/useHomeHubArtifactLayout');
const { useWorkBoardReadState } = await import('@/components/boards/model/useWorkBoards');
const { captureAccountSettingsRequest } = await import('@/sync/api/account/accountSettingsRequest');
const originalState = storage.getState();
const originalAxiosAdapter = axios.defaults.adapter;

afterEach(() => {
    standardCleanup();
    storage.setState(originalState, true);
    axios.defaults.adapter = originalAxiosAdapter;
    vi.unstubAllGlobals();
});

function bearer(jti: string): string {
    const claims = {
        sub: 'account-a',
        sid: 'read-surfaces-sign-in',
        provenance: { v: 1, kind: 'account', authority: 'present_user' },
        jti,
        tokenEpoch: 0,
        exp: 4_102_444_800,
    };
    return `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
}

async function withRenewal(run: (fixture: Readonly<{
    account: Awaited<ReturnType<typeof createSecretSettingsTestHarness>>;
    wrapper: (props: React.PropsWithChildren) => React.ReactElement;
    renewedReads: (match: (url: URL) => boolean) => readonly boolean[];
}>) => Promise<void>): Promise<void> {
    const serverUrl = `https://renewed-read-${crypto.randomUUID()}.example.test`;
    const account = await createSecretSettingsTestHarness({ serverUrl, token: bearer('before') });
    const renewed = { ...account.credentials, token: bearer('after') };
    try {
        const lifetime = captureActiveServerAccountScopeLifetime();
        expect(lifetime?.isCurrent()).toBe(true);
        expect(renewed.token === account.credentials.token).toBe(false);
        expect(resolveAuthCredentialsScopeKey(renewed) === resolveAuthCredentialsScopeKey(account.credentials)).toBe(true);
        await expect(TokenStorage.setCredentialsForServerUrl(serverUrl, account.scope, renewed)).resolves.toBe(true);
        expect(lifetime?.isCurrent()).toBe(true);
        storage.setState({ isDataReady: true });
        account.request.mockClear();
        await run({
            account,
            wrapper: ({ children }) => <InjectedAuthProvider credentials={account.credentials}>{children}</InjectedAuthProvider>,
            renewedReads: match => account.request.mock.calls.flatMap(([input, init]) => {
                if ((init?.method ?? 'GET') !== 'GET' || !match(new URL(String(input)))) return [];
                return [new Headers(init?.headers).get('authorization') === `Bearer ${renewed.token}`];
            }),
        });
    } finally {
        standardCleanup();
        await account.dispose();
    }
}

it('reads the Home layout with the renewed bearer while the rendered credential catches up', async () => {
    await withRenewal(async ({ account, wrapper, renewedReads }) => {
        const view = await renderHook(useHomeHubArtifactLayout, { wrapper });
        await vi.waitFor(() => expect(view.getCurrent().status).not.toBe('loading'));
        const layoutPath = `/v1/artifacts/${buildHomeHubArtifactIdV1(account.scope.accountId)}`;
        expect({ status: view.getCurrent().status, reads: renewedReads(url => url.pathname === layoutPath) })
            .toEqual({ status: 'ready', reads: [true] });
    });
});

it('reads the Work Boards inventory with the renewed bearer while the rendered credential catches up', async () => {
    await withRenewal(async ({ wrapper, renewedReads }) => {
        const view = await renderHook(() => useWorkBoardReadState(), { wrapper });
        await vi.waitFor(() => expect(view.getCurrent().status).not.toBe('loading'));
        const reads = renewedReads(url => url.pathname === '/v1/artifacts' && url.searchParams.get('kind') === 'work_board');
        expect({ status: view.getCurrent().status, reads }).toEqual({ status: 'ready', reads: [true] });
    });
});

it('dispatches an Account Settings read with the renewed bearer after capturing the rendered intent', async () => {
    await withRenewal(async ({ account, renewedReads }) => {
        const captured = await captureAccountSettingsRequest({ credentials: account.credentials, settingsScope: account.scope });
        const path = '/v2/account/settings';
        try {
            const response = await captured?.request(path);
            expect({ status: response?.status, reads: renewedReads(url => url.pathname === path) })
                .toEqual({ status: 200, reads: [true] });
        } finally {
            captured?.dispose();
        }
    });
});
