import { ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { buildEmbedParentGrantV1 } from '@happier-dev/protocol/embed';
import { createApiTokenEmbedSessionRecipientV1 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import {
    createSessionEmbedRecipientContextV1,
    PatchSessionDataKeyEnvelopeRequestV1Schema,
    SESSION_DATA_KEY_ENVELOPE_DUE_PATH_V1,
} from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { expect, it } from 'vitest';

import { DEFAULT_EMBED_DRAFT } from '@/components/settings/embeds/embedDraft';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { waitForNetworkResponseForTests } from '@/dev/testkit/mocks/runtimeFetch';

import { ACCOUNT_ID, ACCOUNT_TOKEN, jsonResponse, restoreTestAccount, syncRuntime } from './accountChangeCatchUpTestFixture';

it('resumes after retention recovery while one due read is pending and preserves a later reconnect', async () => {
    const observed: string[] = [];
    const releaseRecoveryDue = createDeferred<void>();
    let changesFloor = 0;
    let holdRecoveryDue = false;
    await restoreTestAccount({
        accountMode: 'e2ee',
        credentials: { token: ACCOUNT_TOKEN, secret: encodeBase64(new Uint8Array(32).fill(71), 'base64url') },
        connectedSocket: true,
        physicalRequest: (url, init) => {
            const request = new URL(url);
            if (request.pathname === '/v2/sessions/data-key/envelopes/due') {
                observed.push('due');
                const ready = holdRecoveryDue ? releaseRecoveryDue.promise : Promise.resolve();
                return waitForNetworkResponseForTests(ready.then(() => jsonResponse({ items: [], nextCursor: null })), init?.signal);
            }
            if (request.pathname === '/v2/cursor') {
                return Promise.resolve(jsonResponse({ cursor: changesFloor, changesFloor }));
            }
            if (request.pathname === '/v2/changes') {
                if (Number(request.searchParams.get('after')) < changesFloor) {
                    observed.push('expired');
                    return Promise.resolve(Response.json({ error: 'cursor-gone', currentCursor: changesFloor }, { status: 410 }));
                }
                return Promise.resolve(jsonResponse({ changes: [], nextCursor: changesFloor }));
            }
            return undefined;
        },
    });
    if (!syncRuntime) throw new Error('Expected restored Sync');
    const runtime = syncRuntime;
    await runtime.resumeSync('changes-catch-up');
    await waitForHomeGovernance(() => expect(observed).toEqual(['due']));

    changesFloor = 5;
    holdRecoveryDue = true;
    const recovered = Promise.all([runtime.resumeSync('changes-catch-up'), runtime.resumeSync('socket-reconnect')]);
    void recovered.catch(() => {});
    try {
        await waitForHomeGovernance(() => expect(observed).toEqual(['due', 'expired', 'due']));
        await recovered;
        await runtime.resumeSync('changes-catch-up');
        expect(observed).toEqual(['due', 'expired', 'due']);
        // This reconnect completes after recovery, while its earlier worklist is still outstanding.
        await runtime.resumeSync('socket-reconnect');
        expect(observed).toEqual(['due', 'expired', 'due']);
    } finally {
        holdRecoveryDue = false;
        releaseRecoveryDue.resolve();
    }

    await waitForHomeGovernance(() => expect(observed).toEqual(['due', 'expired', 'due', 'due']));
});

it('reads the due list once on a start with nothing to catch up on, and again after that read fails', async () => {
    let failing = true;
    let reads = 0;
    await restoreTestAccount({
        accountMode: 'e2ee',
        credentials: { token: ACCOUNT_TOKEN, secret: encodeBase64(new Uint8Array(32).fill(72), 'base64url') },
        connectedSocket: true,
        physicalRequest: url => {
            if (new URL(url).pathname !== SESSION_DATA_KEY_ENVELOPE_DUE_PATH_V1) return undefined;
            reads += 1;
            return Promise.resolve(failing ? Response.json({ error: 'internal' }, { status: 500 }) : jsonResponse({ items: [], nextCursor: null }));
        },
    });
    // Nothing in this test asks for a catch-up before the first read.
    await waitForHomeGovernance(() => expect(reads).toBe(1));
    if (!syncRuntime) throw new Error('Expected restored Sync');
    failing = false;
    await waitForHomeGovernance(async () => {
        await syncRuntime!.resumeSync('changes-catch-up');
        expect(reads).toBe(2);
    });
    await syncRuntime.resumeSync('changes-catch-up');
    expect(reads).toBe(2);
});

it('seals an Embed recipient from the signed App recovery pass after its cursor expires', async () => {
    const { Encryption } = await import('./encryption/encryption');
    const serverIdentityId = 'srv_embed_due_fixture';
    const embedTokenId = '73493223-0cea-4f4b-b70e-0725b2b42532';
    const sessionId = 'current-embed-session';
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
        let expired = false;
        await restoreTestAccount({
            serverIdentityId, accountMode: 'e2ee', connectedSocket: true,
            credentials: { token: ACCOUNT_TOKEN, secret: encodeBase64(secret, 'base64url') },
            physicalRequest: (url, init) => {
                const request = new URL(url);
                if (request.pathname === SESSION_DATA_KEY_ENVELOPE_DUE_PATH_V1) {
                    dueReads.push(changesFloor);
                    return Promise.resolve(jsonResponse({ items: expired ? [{ sessionId, recipient }] : [], nextCursor: null }));
                }
                if (request.pathname === '/v2/cursor') {
                    return Promise.resolve(jsonResponse({ cursor: changesFloor, changesFloor }));
                }
                if (request.pathname === '/v2/changes') {
                    if (Number(request.searchParams.get('after')) < changesFloor) {
                        expired = true;
                        return Promise.resolve(Response.json({ error: 'cursor-gone', currentCursor: changesFloor }, { status: 410 }));
                    }
                    return Promise.resolve(jsonResponse({ changes: [], nextCursor: changesFloor }));
                }
                if (request.pathname === `/v2/sessions/${sessionId}/data-key/envelopes` && init?.method === 'PATCH') {
                    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${ACCOUNT_TOKEN}`);
                    deliveries.push(JSON.parse(String(init.body)));
                    return Promise.resolve(jsonResponse({ appliedCount: 1 }));
                }
                return undefined;
            },
            runtimeRequest: path => path === `/v2/sessions/${sessionId}` ? jsonResponse(detail) : undefined,
        });
        if (!syncRuntime) throw new Error('Expected restored Sync');
        await syncRuntime.resumeSync('changes-catch-up');
        await waitForHomeGovernance(() => expect(dueReads).toEqual([0]));
        changesFloor = 5;
        await syncRuntime.resumeSync('socket-reconnect');
        await waitForHomeGovernance(() => expect(deliveries).toHaveLength(1));
        expect(expired).toBe(true);
        expect(dueReads).toEqual([0, 5]);
        const delivery = PatchSessionDataKeyEnvelopeRequestV1Schema.parse(deliveries[0]);
        expect(delivery.delivery).toEqual(recipient);
        if (!('encryptedDataKey' in delivery)) throw new Error('Expected exact Embed recipient material');
        const opened = openEncryptedDataKeyEnvelopeV1({
            envelope: decodeBase64(delivery.encryptedDataKey), purpose: 'session',
            recipient: embedRecipient, kem: await loadXWingDraft11(),
            context: createSessionEmbedRecipientContextV1({ serverIdentityId, accountId: ACCOUNT_ID, sessionId, tokenId: embedTokenId }),
        });
        try { expect(opened).toEqual(sessionDataKey); }
        finally { opened?.fill(0); }
    } finally {
        embedRecipient.secretKey.fill(0);
        secret.fill(0);
        sessionDataKey.fill(0);
    }
});


it('runs the shared due pass after a committed Embed scope save without waiting for a reconnect', async () => {
    const { updateCurrentAccountApiToken } = await import('./api/account/apiTokens');
    const tokenId = '8746a868-aaa3-4f91-bb19-ebf18fa36391';
    const config = DEFAULT_EMBED_DRAFT.config;
    const grant = buildEmbedParentGrantV1({ ...DEFAULT_EMBED_DRAFT.access,
        sites: ['https://embed.example'], targets: { sessions: ['selected-session'], machines: [] },
    }, config);
    const apiToken = {
        tokenId, grant, label: { content: { t: 'plain', v: 'Example embed' }, recipientEnvelope: null },
        embedConfig: config, displayPrefix: 'hap_v1_8746a868', createdAt: '2026-12-20T12:00:00.000Z',
        lastUsedAt: null, expiresAt: null, parentTokenId: null, activeChildCount: 0,
        hasEncryptionAccess: true, hasUnattendedTeamAccess: false,
    };
    const finishSave = createDeferred<void>();
    const observed: string[] = [];
    await restoreTestAccount({
        accountMode: 'e2ee', connectedSocket: true,
        credentials: { token: ACCOUNT_TOKEN, secret: encodeBase64(new Uint8Array(32).fill(84), 'base64url') },
        physicalRequest: (url, init) => {
            const path = new URL(url).pathname;
            if (path === SESSION_DATA_KEY_ENVELOPE_DUE_PATH_V1) {
                observed.push('due');
                return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
            }
            if (path === ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1 && init?.method === 'POST') {
                expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${ACCOUNT_TOKEN}`);
                expect(JSON.parse(String(init.body))).toEqual({ tokenId, grant });
                observed.push('save');
                return waitForNetworkResponseForTests(finishSave.promise.then(() => {
                    observed.push('committed');
                    return jsonResponse({ apiToken });
                }), init.signal);
            }
            return undefined;
        },
    });
    if (!syncRuntime) throw new Error('Expected restored Sync');
    await syncRuntime.resumeSync('changes-catch-up');
    await waitForHomeGovernance(() => expect(observed).toEqual(['due']));

    const pending = updateCurrentAccountApiToken({ tokenId, grant });
    void pending.catch(() => {});
    try {
        await waitForHomeGovernance(() => expect(observed).toEqual(['due', 'save']));
    } finally {
        finishSave.resolve();
    }
    await expect(pending).resolves.toEqual({ apiToken });
    await waitForHomeGovernance(() => expect(observed).toEqual(['due', 'save', 'committed', 'due']));
});
