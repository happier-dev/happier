import { expect, it, vi } from 'vitest';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { readStoredSessionMessages } from '@happier-dev/session-core/messages';

import { encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createServedHomeAccountToken, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { Encryption } from '@/sync/encryption/encryption';
import { readScopedAccountEncryption } from '@/sync/encryption/scopedAccountEncryption';
import { markSessionSurfaceHidden, markSessionSurfaceVisible } from '@/sync/domains/session/sessionSurfaceVisibility';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

const sessionId = 'shared-before-plain';

// A friend shared this encrypted Session before the recipient's Account left end-to-end encryption.
// The Home still delivers the recipient's own envelope; only this device can hold the key that opens it.
it.each([
    { home: 'focused', keys: 'kept' },
    { home: 'other', keys: 'kept' },
    { home: 'focused', keys: 'absent' },
] as const)('plain Account with $keys keys reads a shared encrypted Session on its $home Home', async ({ home, keys }) => {
    const secret = getRandomBytes(32);
    const dataKey = getRandomBytes(32);
    const recipient = await Encryption.create(secret);
    const envelope = encodeBase64(await recipient.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' }));
    const friend = await Encryption.create(getRandomBytes(32));
    await friend.initializeSessions(new Map([[sessionId, dataKey]]));
    const writer = friend.getSessionEncryption(sessionId);
    if (!writer) throw new Error('Fixture Session writer unavailable');
    const metadata = await writer.encryptMetadata({ path: '/friend', host: 'friend-devbox', name: 'Shared before plain' });
    const message = await writer.encryptRawRecord({ role: 'user', content: { type: 'text', text: 'shared encrypted text' } });
    const liveMessage = await writer.encryptRawRecord({ role: 'user', content: { type: 'text', text: 'pushed encrypted text' } });
    // The recipient's own message, still waiting on the older Home and kept by its upgrade.
    const waiting = await writer.encryptRawRecord({ role: 'user', content: { type: 'text', text: 'waiting encrypted text' } });
    const { displayProjectionV1: _display, ...row } = createPlainSessionByIdResponseFixture(createSessionFixture({
        id: sessionId, active: false, access: createSessionAccessFixture('view'), metadataVersion: 1, agentState: null,
    })).session;
    const session = { ...row, seq: 1, encryptionMode: 'e2ee' as const, metadataLayoutVersion: 0 as const,
        metadata, dataEncryptionKey: envelope };

    const accountId = 'plain-recipient';
    const token = createServedHomeAccountToken(accountId);
    const homes = await serveAccountHomes({
        homes: [
            { key: 'recipient', serverUrl: 'https://plain-recipient.test', accountId, accountMode: 'plain',
                credentials: keys === 'kept' ? { token, secret: encodeBase64(secret, 'base64url'), custody: 'historical' } : { token } },
            ...(home === 'other' ? [{ key: 'focus', serverUrl: 'https://plain-focus.test', accountId: 'plain-focus' }] : []),
        ],
        route: createSessionReadBatchHttpBoundary(request => {
            if (request.home === 'recipient') {
                if (request.path === `/v2/sessions/${sessionId}`) return Response.json({ session });
                if (request.path === `/v2/sessions/${sessionId}/pending`) return Response.json({ pending: [{
                    localId: 'waiting-1', content: { t: 'encrypted', c: waiting }, messageRole: 'user', status: 'queued',
                    deliveryState: 'blocked', deliveryBlockedReason: 'author_must_resend', position: 0, createdAt: 1, updatedAt: 1,
                }] });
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
        const { sync } = await import('./sync');
        const serverId = homes.homes.recipient!.id;
        let readReader: Parameters<NonNullable<NonNullable<Parameters<typeof sync.ensureSessionVisibleForMessageRoute>[1]>['onHydratedSessionReader']>>[0] = () => null;
        await sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, forceRefresh: true, hydrateMessages: false,
            onHydratedSessionReader: read => { readReader = read; } });

        const opened = storage.getState().sessions[sessionId];
        // Kept keys are history, not Account authority: the Account itself stays plain in every case.
        expect(readScopedAccountEncryption(serverId)).toBeNull();
        await sync.fetchPendingMessages(sessionId);
        const waitingMessage = storage.getState().sessionPending[sessionId]?.messages[0];
        expect(waitingMessage).toMatchObject({ localId: 'waiting-1', pendingDeliveryBlockedReason: 'author_must_resend',
            ...(keys === 'kept' ? { text: 'waiting encrypted text' } : { displayText: t('session.pendingMessages.decryptFailed') }) });
        expect(waitingMessage).not.toHaveProperty('pendingDecryption');
        if (keys === 'absent') {
            expect(opened).toMatchObject({ encryptedContentAvailability: 'encrypted_access_needs_repair', metadata: null });
            expect(readReader()).toBeNull();
            return;
        }
        expect(opened).toMatchObject({ encryptedContentAvailability: 'ready', historicalContentReadOnly: true,
            metadata: { name: 'Shared before plain', path: '/friend' } });
        markSessionSurfaceVisible(sessionId, serverId);
        const readTexts = () => readStoredSessionMessages(storage.getState(), sessionId)
            .map(item => item.kind === 'user-text' ? item.text : null);
        await sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, forceRefresh: true, awaitMessageHydration: true });
        expect(readTexts()).toEqual(['shared encrypted text']);

        // The friend keeps writing: a pushed message opens through the same reader.
        await sync.consumeSessionRealtimeUpdateForHome({ serverId, encryption: null, credentials: { token }, isCurrent: () => true,
            update: UpdateContainerSchema.parse({ id: 'live-2', seq: 2, createdAt: 2, body: { t: 'new-message', sid: sessionId, delivery: 'full',
                message: { id: 'message-2', seq: 2, localId: null, createdAt: 2, updatedAt: 2, content: { t: 'encrypted', c: liveMessage } } } }) });
        await vi.waitFor(() => expect(readTexts()).toEqual(['shared encrypted text', 'pushed encrypted text']));
        await expect(readReader()?.encryptRawRecord({ role: 'user', content: { type: 'text', text: 'new' } }))
            .rejects.toMatchObject({ code: 'encryption-material-unavailable' });
    } finally {
        markSessionSurfaceHidden(sessionId, homes.homes.recipient!.id);
        await homes.dispose();
    }
}, 30_000);
