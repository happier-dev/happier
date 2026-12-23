import { ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { buildEmbedParentGrantV1 } from '@happier-dev/protocol/embed';
import { createApiTokenEmbedSessionRecipientV1 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SESSION_DATA_KEY_ENVELOPE_DUE_PATH_V1 } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { expect, it } from 'vitest';

import { DEFAULT_EMBED_DRAFT } from '@/components/settings/embeds/embedDraft';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';

import { ACCOUNT_TOKEN, jsonResponse, restoreTestAccount, syncRuntime } from './accountChangeCatchUpTestFixture';

// The Home names every recipient on its due list. Until the App can prove a person chose them, it sends no key by itself.
it('sends no Session key by itself when the Home lists a private Session for a recipient', async () => {
    const { updateCurrentAccountApiToken } = await import('./api/account/apiTokens');
    const { Encryption } = await import('./encryption/encryption');
    const serverIdentityId = 'srv_embed_due_fixture';
    const embedTokenId = '73493223-0cea-4f4b-b70e-0725b2b42532';
    const sessionId = 'current-embed-session';
    const config = DEFAULT_EMBED_DRAFT.config;
    const grant = buildEmbedParentGrantV1({ ...DEFAULT_EMBED_DRAFT.access,
        sites: ['https://embed.example'], targets: { sessions: [sessionId], machines: [] },
    }, config);
    const apiToken = {
        tokenId: embedTokenId, grant, label: { content: { t: 'plain', v: 'Example embed' }, recipientEnvelope: null },
        embedConfig: config, displayPrefix: 'hap_v1_73493223', createdAt: '2026-12-20T12:00:00.000Z',
        lastUsedAt: null, expiresAt: null, parentTokenId: null, activeChildCount: 0,
        hasEncryptionAccess: true, hasUnattendedTeamAccess: false,
    };
    const secret = new Uint8Array(32).fill(81);
    const sessionDataKey = new Uint8Array(32).fill(82);
    const embedRecipient = await createApiTokenEmbedSessionRecipientV1(new Uint8Array(32).fill(83));
    try {
        const writer = await Encryption.create(secret);
        await writer.initializeSessions(new Map([[sessionId, sessionDataKey]]));
        const content = writer.getSessionEncryption(sessionId)!;
        const detail = V2SessionByIdResponseSchema.parse({ session: {
            ...createPlainSessionCurrentProjectionRecordFixture({ id: sessionId }),
            encryptionMode: 'e2ee', metadataLayoutVersion: 1, agentState: null,
            metadata: await content.encryptRaw({ v: 1 }),
            ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                ownerMetadata: { v: 1 },
                material: { type: 'legacy', secret },
                randomBytes: length => new Uint8Array(length).fill(85),
            }),
            dataEncryptionKey: encodeBase64(await writer.encryptEncryptionKey(sessionDataKey, { suite: 'self', purpose: 'session' })),
        } });
        const recipient = {
            kind: 'embed', embedTokenId, recipientPublicKey: encodeBase64(embedRecipient.publicKey, 'base64url'),
        } as const;
        let changesFloor = 0;
        const dueReads: number[] = [];
        const deliveries: unknown[] = [];
        await restoreTestAccount({
            serverIdentityId, accountMode: 'e2ee', connectedSocket: true,
            credentials: { token: ACCOUNT_TOKEN, secret: encodeBase64(secret, 'base64url') },
            physicalRequest: (url, init) => {
                const request = new URL(url);
                if (request.pathname === SESSION_DATA_KEY_ENVELOPE_DUE_PATH_V1) {
                    dueReads.push(changesFloor);
                    return Promise.resolve(jsonResponse({ items: [{ sessionId, recipient }], nextCursor: null }));
                }
                if (request.pathname === '/v2/cursor') {
                    return Promise.resolve(jsonResponse({ cursor: changesFloor, changesFloor }));
                }
                if (request.pathname === '/v2/changes') {
                    if (Number(request.searchParams.get('after')) < changesFloor) {
                        return Promise.resolve(Response.json({ error: 'cursor-gone', currentCursor: changesFloor }, { status: 410 }));
                    }
                    return Promise.resolve(jsonResponse({ changes: [], nextCursor: changesFloor }));
                }
                if (request.pathname === `/v2/sessions/${sessionId}/data-key/envelopes` && init?.method === 'PATCH') {
                    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${ACCOUNT_TOKEN}`);
                    deliveries.push(JSON.parse(String(init.body)));
                    return Promise.resolve(jsonResponse({ appliedCount: 1 }));
                }
                if (request.pathname === ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1 && init?.method === 'POST') {
                    return Promise.resolve(jsonResponse({ apiToken }));
                }
                return undefined;
            },
            runtimeRequest: path => path === `/v2/sessions/${sessionId}` ? jsonResponse(detail) : undefined,
        });
        if (!syncRuntime) throw new Error('Expected restored Sync');
        await syncRuntime.resumeSync('changes-catch-up');
        changesFloor = 5;
        await syncRuntime.resumeSync('socket-reconnect');
        await expect(updateCurrentAccountApiToken({ tokenId: embedTokenId, grant })).resolves.toEqual({ apiToken });
        await flushHookEffects({ cycles: 20, turns: 5 });
        expect.soft(deliveries).toEqual([]);
        expect(dueReads).toEqual([]);
    } finally {
        embedRecipient.secretKey.fill(0);
        secret.fill(0);
        sessionDataKey.fill(0);
    }
});
