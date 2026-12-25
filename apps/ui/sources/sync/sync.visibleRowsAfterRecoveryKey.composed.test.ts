import 'fake-indexeddb/auto';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';

import { standardCleanup } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { retainVisibleSessionListSurfaces } from '@/sync/domains/session/sessionSurfaceVisibility';
import { storage } from '@/sync/domains/state/storage';
import { AES256Encryption } from '@/sync/encryption/encryptor';

// Real sign-in, Sync, encryption and store; only the network transport and native platform adapters are substituted.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary(socket => { configureConnectedServerSocketBoundary(socket); });

let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
beforeAll(loadSyncSingletonForTests);
afterEach(async () => {
    await standardCleanup();
    await connection?.dispose();
    connection = undefined;
});

it('names older Sessions once the browser list shows them after a sign-in with a new recovery key', async () => {
    const accountId = 'visible-after-new-key';
    const homeId = 'srv_visible-after-new-key';
    const previousSecret = new Uint8Array(32).fill(54);
    const currentSecret = new Uint8Array(32).fill(55);
    const rotated = await createRotatedRecoveryAccountFixture({ homeId, accountId, previousSecret, currentSecret });
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
        secret: encodeBase64(currentSecret, 'base64url'), recoveryLocator: rotated.recoveryLocator,
        legacyContentKey: rotated.legacyContentKey };
    const previousRoot = deriveAccountContentRootV2(previousSecret);
    const ids = ['older-a', 'older-b', 'older-offscreen'];
    const rows = await Promise.all(ids.map(async id => {
        const dataKey = getRandomBytes(32);
        const [metadata] = await new AES256Encryption(dataKey).encrypt([{ v: 1, summary: { text: `Name of ${id}`, updatedAt: 2 } }]);
        return {
            ...createPlainSessionByIdResponseFixture(createSessionFixture({ id, active: false, metadataVersion: 2 })).session,
            encryptionMode: 'e2ee' as const, metadata: encodeBase64(metadata!),
            dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session', dataKey,
                contentRoot: previousRoot, randomBytes: getRandomBytes })),
            ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata: { v: 1, workspace: { path: '/older' } },
                material: { type: 'contentRoot', contentRoot: previousRoot },
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 2 }), randomBytes: getRandomBytes }),
        };
    }));
    let historyReads = 0;
    connection = await restoreServerAccountForTest({
        serverUrl: 'https://visible-after-new-key.example.test', serverIdentityId: homeId, credentials,
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(rotated.currentness);
            if (path === '/v1/account/profile') return Response.json({ id: accountId });
            if (path === '/v2/account/settings') return Response.json(AccountSettingsV2GetResponseSchema.parse({ content: null, version: 0 }));
            if (path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) { historyReads += 1; return Response.json(rotated.historyResponse); }
            if (path === '/v2/sessions') return Response.json({ sessions: rows, nextCursor: null, hasNext: false });
            const row = rows.find(({ id }) => path === `/v2/sessions/${id}`);
            return row ? Response.json({ session: row }) : createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    const { sync } = await import('./sync');
    const { serverId } = connection;
    const readRow = (id: string) => storage.getState().sessionListRowsByServerId[serverId]?.[id];

    // The sign-in reads the list before any row is on screen, so nobody asked for the earlier key yet.
    await sync.refreshSessions({ awaitSessionListHydration: true });
    expect(ids.map(id => readRow(id)?.metadata?.summaryText ?? null)).toEqual(ids.map(() => null));
    // Background work, such as a reminder, reads a Session nobody looks at and is refused too.
    await sync.ensureSessionVisibleForMessageRoute('older-b', { serverId, hydrateMessages: false });
    expect(readRow('older-b')?.encryptedContentAvailability).toBe('encrypted_access_needs_repair');
    const beforeShown = historyReads;

    const shown = ids.slice(0, 2).map(sessionId => ({ serverId, sessionId }));
    const release = retainVisibleSessionListSurfaces(shown);
    try {
        await sync.hydrateSessionListRows(shown);
        expect(shown.map(({ sessionId }) => readRow(sessionId))).toMatchObject(shown.map(({ sessionId }) => ({
            encryptedContentAvailability: 'ready', metadata: { summaryText: `Name of ${sessionId}` },
        })));
        // A row nobody sees keeps waiting for its own turn.
        expect(readRow('older-offscreen')?.metadata?.summaryText ?? null).toBeNull();
        const afterShown = historyReads;
        expect(afterShown - beforeShown).toBeLessThanOrEqual(shown.length);

        // Scrolling back to an opened row asks for nothing again.
        await sync.hydrateSessionListRows(shown);
        expect(historyReads).toBe(afterShown);
    } finally { release(); }
});
