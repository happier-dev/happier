import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { readStoredSessionMessages } from '@happier-dev/session-core/messages';

import { AuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createServedHomeAccountToken, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { markSessionSurfaceVisible, resetSessionSurfaceVisibilityForTests } from '@/sync/domains/session/sessionSurfaceVisibility';
import { storage } from '@/sync/domains/state/storage';
import { Encryption } from '@/sync/encryption/encryption';
import { readScopedAccountEncryption } from '@/sync/encryption/scopedAccountEncryption';
import { SecretKeyLoginForm } from './SecretKeyLoginForm';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    spies: { confirm: vi.fn(async (..._args: unknown[]) => true) },
}).module);

let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
afterEach(async () => { resetSessionSurfaceVisibilityForTests(); await screen?.unmount(); screen = undefined; });

// The person replaced the recovery key, turned encryption off, and signs in on a new device with the key they kept.
it('opens a chat from before the key replacement after a recovery-key sign-in on an Account without encryption', async () => {
    const sessionId = 'before-key-replacement';
    const accountId = 'replaced-then-plain';
    const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
    const serverUrl = 'https://replaced-then-plain.test';
    const previousSecret = getRandomBytes(32);
    const currentSecret = getRandomBytes(32);
    const rotated = await createRotatedRecoveryAccountFixture({ homeId, accountId, previousSecret, currentSecret });

    const dataKey = getRandomBytes(32);
    const writer = await Encryption.create(previousSecret);
    await writer.initializeSessions(new Map([[sessionId, dataKey]]));
    const sealed = writer.getSessionEncryption(sessionId);
    if (!sealed) throw new Error('Fixture Session writer unavailable');
    const { displayProjectionV1: _display, ...row } = createPlainSessionByIdResponseFixture(createSessionFixture({
        id: sessionId, active: false, access: createSessionAccessFixture('view'), metadataVersion: 1, agentState: null,
    })).session;
    const session = { ...row, seq: 1, encryptionMode: 'e2ee' as const, metadataLayoutVersion: 0 as const,
        metadata: await sealed.encryptMetadata({ path: '/old', host: 'devbox', name: 'Before the replacement' }),
        dataEncryptionKey: encodeBase64(await writer.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' })) };
    const message = await sealed.encryptRawRecord({ role: 'user', content: { type: 'text', text: 'old encrypted text' } });

    const token = createServedHomeAccountToken(accountId);
    const homes = await serveAccountHomes({
        homes: [
            { key: 'signIn', serverUrl, serverIdentityId: homeId, accountId, accountMode: 'plain', credentials: { token } },
            { key: 'focus', serverUrl: 'https://replaced-focus.test', accountId: 'focus-account' },
        ],
        route: createSessionReadBatchHttpBoundary(request => {
            if (request.home === 'signIn') {
                if (request.path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ capabilities: {
                    auth: { keyChallenge: { v2: true } }, serverIdentity: { serverIdentityId: homeId }, server: { canonicalServerUrl: serverUrl } } }));
                if (request.path === '/v1/auth/challenge') return Response.json({ challengeId: 'challenge', nonce: 'nonce',
                    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: serverUrl, serverIdentityId: homeId } });
                if (request.path === '/v1/auth') return Response.json({ token });
                if (request.path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) return Response.json(rotated.historyResponse);
                if (request.path === `/v2/sessions/${sessionId}`) return Response.json({ session });
                if (request.path === `/v1/sessions/${sessionId}/messages`) return Response.json({
                    messages: [{ id: 'message-1', seq: 1, localId: null, content: { t: 'encrypted', c: message }, createdAt: 1, updatedAt: 1 }],
                    hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
                });
            }
            return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method, headers: request.headers,
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) }) ?? undefined;
        }).handle,
    });
    try {
        const { id: serverId, serverUrl: homeUrl } = homes.homes.signIn!;
        const onAuthenticated = vi.fn();
        const focusCredentials = await TokenStorage.getCredentialsForServerUrl(homes.homes.focus!.serverUrl, { serverId: homes.homes.focus!.id });
        screen = await renderScreen(<AuthProvider initialCredentials={focusCredentials}>
            <SecretKeyLoginForm target={{ endpointUrl: homeUrl, canonicalServerUrl: homeUrl, serverId, serverIdentityId: homeId,
                requireKeyChallengeV2: true }} onAuthenticated={onAuthenticated} />
        </AuthProvider>);
        await act(async () => { screen!.changeTextByTestId('restore-manual-secret-input', formatRecoveryKey(currentSecret, rotated.locator)); });
        await screen.pressByTestIdAsync('restore-manual-submit');
        await vi.waitFor(() => expect(onAuthenticated).toHaveBeenCalledOnce());
        expect(await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId })).toEqual({ token,
            secret: encodeBase64(currentSecret, 'base64url'), recoveryLocator: rotated.recoveryLocator, custody: 'historical' });

        const { sync } = await import('@/sync/sync');
        // Key history is read only for a chat that someone has open.
        markSessionSurfaceVisible(sessionId, serverId);
        let readReader: Parameters<NonNullable<NonNullable<Parameters<typeof sync.ensureSessionVisibleForMessageRoute>[1]>['onHydratedSessionReader']>>[0] = () => null;
        await sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, forceRefresh: true, hydrateMessages: false,
            onHydratedSessionReader: read => { readReader = read; } });

        expect(storage.getState().sessions[sessionId]).toMatchObject({ encryptedContentAvailability: 'ready', historicalContentReadOnly: true,
            metadata: { name: 'Before the replacement', path: '/old' } });
        await sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, forceRefresh: true, awaitMessageHydration: true });
        expect(readStoredSessionMessages(storage.getState(), sessionId).map(item => item.kind === 'user-text' ? item.text : null))
            .toEqual(['old encrypted text']);
        // The kept key reads. The Account stays without encryption, and nothing new is sealed.
        expect(readScopedAccountEncryption(serverId)).toBeNull();
        await expect(readReader()?.encryptRawRecord({ role: 'user', content: { type: 'text', text: 'new' } }))
            .rejects.toMatchObject({ code: 'encryption-material-unavailable' });
    } finally {
        await screen?.unmount();
        screen = undefined;
        await homes.dispose();
    }
}, 30_000);
